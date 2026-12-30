#!/usr/bin/env python3
"""前端打包：把 frontend/sources.txt 和 frontend/styles.txt 分别拼成单个 bundle.js 与 bundle.css。

设计约定：
- 纯 Python 标准库实现，离线可用，输出完全确定（同样输入永远同样字节）；
- JS 拼接语义与原来的多个 <script> 标签完全一致（共享全局作用域）；
- CSS 保持原有层叠顺序和选择器权重，统一处理指针操作触发的焦点样式，
  把首屏 70 次本地样式请求合并为 1 次；
- 产物 app/web/static/bundle.js 与 app/web/static/bundle.css 需要提交；
  index.html 中的 ?v= 缓存版本号由内容哈希生成，本脚本同时负责回写；
- scripts/check_release.py 用 --check 校验产物新鲜度，防止改了源码忘打包。
"""
import argparse
import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "web" / "static"
JS_MANIFEST = ROOT / "frontend" / "sources.txt"
CSS_MANIFEST = ROOT / "frontend" / "styles.txt"
JS_BUNDLE = STATIC / "bundle.js"
CSS_BUNDLE = STATIC / "bundle.css"
INDEX = STATIC / "index.html"

JS_PROLOGUE = """/* MailAI frontend bundle. 由 scripts/build_frontend.py 生成，请勿手改。
 * 源文件与顺序见 frontend/sources.txt；全局命名空间兼容入口为 window.MailAI。
 */
window.MailAI = window.MailAI || {};
"""

CSS_PROLOGUE = """/* MailAI frontend stylesheet bundle. 由 scripts/build_frontend.py 生成，请勿手改。
 * 源文件与层叠顺序见 frontend/styles.txt。
 */
"""


def read_manifest(path: Path, label: str) -> list[str]:
    names = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            names.append(line)
    if not names:
        raise SystemExit(f"{label} 为空")
    return names


def build_js() -> tuple[str, str]:
    parts = [JS_PROLOGUE]
    for name in read_manifest(JS_MANIFEST, "frontend/sources.txt"):
        path = STATIC / name
        if not path.is_file():
            raise SystemExit(f"脚本清单中的源文件不存在: {name}")
        text = path.read_text(encoding="utf-8")
        parts.append(f"\n/* ---- {name} ---- */\n{text}\n;")
    bundle = "".join(parts)
    digest = hashlib.sha256(bundle.encode("utf-8")).hexdigest()[:12]
    return bundle, digest


# Guard the focused control itself, including inside :is(), :has() and
# :not(). :where() adds no specificity, so hover, expanded and selected
# states still cascade normally. Leave strings, comments and :focus-within
# alone (the latter also controls editor layout and keyboard reachability).
FOCUS_TOKEN = re.compile(r'''/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(:focus(?:-visible)?)(?![\w-])''', re.S)


def scope_focus_styles(css: str) -> str:
    return FOCUS_TOKEN.sub(
        lambda match: match[0] + (':where(:not([data-pointer-focus]))' if match[1] else ''), css
    )


def build_css() -> tuple[str, str]:
    parts = [CSS_PROLOGUE]
    for name in read_manifest(CSS_MANIFEST, "frontend/styles.txt"):
        path = STATIC / name
        if not path.is_file():
            raise SystemExit(f"样式清单中的源文件不存在: {name}")
        text = scope_focus_styles(path.read_text(encoding="utf-8"))
        parts.append(f'\n/* ---- {name} ---- */\nmailai-sheet[data-s="{name}"]{{--s:0}}\n{text}\n')
    bundle = "".join(parts)
    digest = hashlib.sha256(bundle.encode("utf-8")).hexdigest()[:12]
    return bundle, digest


def render_index(html: str, js_digest: str, css_digest: str) -> str:
    js_tag = f'  <script src="/static/bundle.js?v={js_digest}"></script>\n'
    js_bundle_pattern = re.compile(r'[ \t]*<script src="/static/bundle\.js\?v=[^"]*"></script>\n?')
    if js_bundle_pattern.search(html):
        html, count = js_bundle_pattern.subn(js_tag, html)
        if count != 1:
            raise SystemExit("index.html 中出现多个 bundle.js 标签")
    else:
        js_pattern = re.compile(r'(?:[ \t]*<script src="/static/(?!bundle\.js)[^"]+\.js\?v=[^"]*"></script>\n?)+')
        html, count = js_pattern.subn(js_tag, html, count=1)
        if count != 1:
            raise SystemExit("index.html 中未找到连续的静态脚本标签块")

    css_tag = f'  <link rel="stylesheet" href="/static/bundle.css?v={css_digest}" />\n'
    css_bundle_pattern = re.compile(r'[ \t]*<link rel="stylesheet" href="/static/bundle\.css\?v=[^"]*"\s*/?>\n?')
    if css_bundle_pattern.search(html):
        html, count = css_bundle_pattern.subn(css_tag, html)
        if count != 1:
            raise SystemExit("index.html 中出现多个 bundle.css 标签")
    else:
        css_any = re.compile(r'[ \t]*<link\s+rel="stylesheet"\s+href="/static/[^"]+\.css(?:\?[^"]*)?"\s*/?>\n?')
        matches = list(css_any.finditer(html))
        if not matches:
            raise SystemExit("index.html 中未找到静态样式表标签")
        # Remove all individual stylesheet tags and place the single bundle.css tag at the final block position.
        last_start = matches[-1].start()
        prefix = css_any.sub("", html[:last_start])
        suffix = css_any.sub("", html[last_start:])
        html = prefix + css_tag + suffix

    return html


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true",
                        help="只校验 bundle.js、bundle.css 与 index.html 是最新的，不写文件")
    args = parser.parse_args()

    js_bundle, js_digest = build_js()
    css_bundle, css_digest = build_css()
    expected_index = render_index(INDEX.read_text(encoding="utf-8"), js_digest, css_digest)

    if args.check:
        stale = []
        if not JS_BUNDLE.is_file() or JS_BUNDLE.read_text(encoding="utf-8") != js_bundle:
            stale.append("app/web/static/bundle.js")
        if not CSS_BUNDLE.is_file() or CSS_BUNDLE.read_text(encoding="utf-8") != css_bundle:
            stale.append("app/web/static/bundle.css")
        if INDEX.read_text(encoding="utf-8") != expected_index:
            stale.append("app/web/static/index.html (bundle 标签)")
        if stale:
            print("前端产物过期: " + ", ".join(stale))
            print("请运行 python scripts/build_frontend.py 重新打包")
            return 1
        print(f"Frontend bundles up to date (js={js_digest}, css={css_digest})")
        return 0

    JS_BUNDLE.write_text(js_bundle, encoding="utf-8")
    CSS_BUNDLE.write_text(css_bundle, encoding="utf-8")
    INDEX.write_text(expected_index, encoding="utf-8")
    print(f"Wrote {JS_BUNDLE.relative_to(ROOT)} ({len(js_bundle)} chars, v={js_digest}) and "
          f"{CSS_BUNDLE.relative_to(ROOT)} ({len(css_bundle)} chars, v={css_digest})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
