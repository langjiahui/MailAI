"""Linux AppImage 打包链路的静态守卫：脚本、spec 与工作流保持一致。"""
import sys
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from app.update_mirror import installer_names


def main():
    script = (ROOT / "scripts" / "build_linux_appimage.sh").read_text(encoding="utf-8")
    spec = (ROOT / "MailAI.linux.spec").read_text(encoding="utf-8")
    workflow = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")

    # 打包脚本：门禁 → PyInstaller → 冒烟 → AppDir → appimagetool → 校验和
    for needle in ["check_release.py", "MailAI.linux.spec", "MAILAI_HOME", "AppRun",
                   "appimagetool", "write_sha256.py", "MailAI-Linux-x64.AppImage",
                   "mailai.desktop"]:
        assert needle in script, f"build_linux_appimage.sh 缺少 {needle}"
    assert "set -euo pipefail" in script
    # 冒烟在打包之前：先验证 onedir 能启动再产出 AppImage
    assert script.index("curl -fsS") < script.index("APPDIR=dist/MailAI-AppDir")

    # spec：与 macOS spec 同样的数据载荷；排除桌面壳以免拉入 pywebview
    for needle in ["('app/web/static', 'app/web/static')", "('VERSION', '.')",
                   "'app.desktop'", "'app.windows_desktop'", "'webview'"]:
        assert needle in spec, f"MailAI.linux.spec 缺少 {needle}"
    assert "BUNDLE(" not in spec, "Linux 构建不得使用 macOS BUNDLE"

    # 工作流：linux-x64 任务产出 AppImage，发布任务依赖它
    assert "linux-x64:" in workflow
    assert "bash scripts/build_linux_appimage.sh" in workflow
    assert "dist/MailAI-Linux-x64.AppImage" in workflow
    publish_needs = re.search(r"(?m)^  publish:\n    needs: \[([^\]]+)\]", workflow)
    assert publish_needs, "发布任务必须声明构建和质量检查依赖"
    dependencies = {name.strip() for name in publish_needs.group(1).split(",")}
    assert {"windows-x64", "macos", "linux-x64", "quality"} <= dependencies
    assert '--commit "$GITHUB_SHA"' in workflow, "质量门禁必须匹配发布提交"

    # 更新清单覆盖 Linux 资产
    assert installer_names("4.9.0")["linux-x64"] == "MailAI-Linux-x64.AppImage"
    assert installer_names("4.9.0")["macos-x64"] == "MailAI-macOS-x64.pkg"
    assert "macos-x64" not in installer_names("4.8.4")
    assert "runner: macos-15-intel" in workflow and "name: release-macos-x64" in workflow

    # Windows 签名可选，macOS 缺少证书时必须中止
    assert 'if [ -z "$MACOS_CERTIFICATE" ]' in workflow
    assert "Developer ID Application certificate required" in workflow
    assert "scripts/import_macos_self_signing.py --developer-id" in workflow
    assert "steps.windows-cert.outputs.enabled == 'true'" in workflow

    print("✅ Linux AppImage 打包链路与可选签名挂钩守卫通过")


if __name__ == "__main__":
    main()
