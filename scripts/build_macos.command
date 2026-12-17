#!/bin/zsh
set -e
# 任何一步失败时打印行号与磁盘状态（CI 曾出现无输出的静默失败，难定位）。
trap 'ec=$?; echo "构建失败：第 $LINENO 行退出码 $ec" >&2; df -h . >&2; ls -lh dist >&2 2>/dev/null; exit $ec' ERR
cd "${0:A:h}/.."

# 唯一版本号可防止 LaunchServices 把构建目录、挂载盘与正式安装目录里的
# 同标识应用误认为同一个临时副本。
export MAILAI_RELEASE_VERSION="${MAILAI_RELEASE_VERSION:-1.$(date +%Y%m%d).$(date +%H%M)}"
export MAILAI_BUILD_VERSION="${MAILAI_BUILD_VERSION:-$(date +%Y%m%d).$(date +%H%M%S)}"
NOTARIZE_ENABLED=0
if [[ -n "${MAILAI_NOTARY_PROFILE:-}${MAILAI_NOTARY_KEY_BASE64:-}${MAILAI_NOTARY_KEY_ID:-}${MAILAI_NOTARY_ISSUER:-}" ]]; then
  if [[ -z "${MAILAI_SIGN_IDENTITY:-}" ]]; then
    echo "公证需要配置应用的 Developer ID 签名身份。" >&2
    exit 1
  fi
  NOTARIZE_ENABLED=1
  # Keep API credentials out of build tools, dependency installers and tests.
  typeset +x MAILAI_NOTARY_KEY_BASE64 MAILAI_NOTARY_KEY_ID MAILAI_NOTARY_ISSUER MAILAI_NOTARY_PROFILE
fi

notarize() {
  (
    export MAILAI_NOTARY_KEY_BASE64 MAILAI_NOTARY_KEY_ID MAILAI_NOTARY_ISSUER MAILAI_NOTARY_PROFILE
    .venv-build/bin/python scripts/notarize_macos.py "$@"
  )
}

PYTHON_BIN="${MAILAI_BUILD_PYTHON:-}"
if [[ -z "$PYTHON_BIN" ]]; then
  for candidate in python3.12 python3.13; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PYTHON_BIN="$(command -v "$candidate")"
      break
    fi
  done
fi
if [[ -z "$PYTHON_BIN" ]]; then
  echo "构建失败：MailAI macOS 稳定版需要 Python 3.12 或 3.13（不再使用 Python 3.14）。"
  echo "也可以通过 MAILAI_BUILD_PYTHON=/完整路径/python3.12 指定解释器。"
  exit 1
fi
PYTHON_VERSION="$($PYTHON_BIN -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
if [[ "$PYTHON_VERSION" != "3.12" && "$PYTHON_VERSION" != "3.13" ]]; then
  echo "构建失败：当前解释器为 Python $PYTHON_VERSION，仅支持 3.12 或 3.13。"
  exit 1
fi
build_arch="$("$PYTHON_BIN" -c 'import platform; print(platform.machine())')"
case "$build_arch" in
  arm64)  mac_suffix=arm64; app_zip=dist/MailAI-macOS.zip ;;
  x86_64) mac_suffix=x64; app_zip=dist/MailAI-macOS-x64.zip ;;
  *) echo "不支持的 macOS 构建架构：$build_arch" >&2; exit 1 ;;
esac
if [[ "$build_arch" != "$(uname -m)" || "$build_arch" != "${MAILAI_MACOS_BUILD_ARCH:-$build_arch}" ]]; then
  echo "Python、运行环境和目标架构必须一致" >&2
  exit 1
fi
export MAILAI_MACOS_BUILD_ARCH="$build_arch"

dmg="dist/MailAI-macOS-${mac_suffix}.dmg"

# 避免旧 App 和中间产物混入本次打包，保留另外一种架构的安装包。
rm -rf "dist/MailAI" "dist/MailAI.app" "dist/MailAI 2.app"
rm -f "dist/.DS_Store" "$app_zip" "$dmg"
rm -rf .venv-build
"$PYTHON_BIN" -m venv .venv-build
.venv-build/bin/python -m pip install -q --upgrade pip
.venv-build/bin/python -m pip install -q -r requirements-build.txt
npm ci --ignore-scripts --no-audit --no-fund
.venv-build/bin/python scripts/check_release.py
.venv-build/bin/python scripts/prepare_bundle_config.py "$@"
zsh scripts/prepare_macos_icon.command
if [[ -n "${MAILAI_SIGN_IDENTITY:-}" && "${MAILAI_SIGNING_MODE:-developer-id}" == "developer-id" ]]; then
  export MAILAI_SIGNING_MODE=developer-id
  .venv-build/bin/python scripts/build_macos_credential_agent.py
  .venv-build/bin/python scripts/verify_macos_credential_agent.py
fi
.venv-build/bin/pyinstaller --noconfirm --clean MailAI.spec
test "$(lipo -archs dist/MailAI.app/Contents/MacOS/MailAI)" = "$build_arch"
.venv-build/bin/python scripts/smoke_macos_app.py dist/MailAI.app
rm -f mailai.defaults.env

# Release builds require a persistent identity; local unsigned previews remain possible.
if [[ -n "${MAILAI_SIGN_IDENTITY:-}" ]]; then
  .venv-build/bin/python scripts/macos_signing.py dist/MailAI.app
  if [[ "${MAILAI_SIGNING_MODE:-}" == "self-signed" ]]; then
    .venv-build/bin/python scripts/verify_macos_signing_upgrade.py --reference-app dist/MailAI.app
    .venv-build/bin/python scripts/build_macos_credential_agent.py --probes-only
    .venv-build/bin/python scripts/verify_macos_credential_agent.py
  fi
  .venv-build/bin/python scripts/smoke_macos_app.py dist/MailAI.app --verify-keychain-query
elif [[ "${CI:-}" == "1" ]]; then
  echo "发布构建缺少固定签名身份，拒绝回退到临时签名。" >&2
  exit 1
fi

ditto -c -k --sequesterRsrc --keepParent dist/MailAI.app "$app_zip"
if [[ "$NOTARIZE_ENABLED" == 1 ]]; then
  notarize "$app_zip" dist/MailAI.app
  # Include the stapled application in both the portable archive and installer.
  rm -f "$app_zip"
  ditto -c -k --sequesterRsrc --keepParent dist/MailAI.app "$app_zip"
fi
echo "打包 zip 完成"

.venv-build/bin/dmgbuild -s scripts/dmg/settings.py MailAI "$dmg"
if [[ -n "${MAILAI_SIGN_IDENTITY:-}" && "${MAILAI_SIGNING_MODE:-developer-id}" != "self-signed" ]]; then
  codesign --force --timestamp --sign "$MAILAI_SIGN_IDENTITY" "$dmg"
  codesign --verify --strict "$dmg"
fi
notarize "$dmg" "$dmg"
.venv-build/bin/python scripts/verify_macos_dmg.py "$dmg"
rm -rf "dist/MailAI" "dist/MailAI.app"
echo "构建完成：$dmg、$app_zip"
