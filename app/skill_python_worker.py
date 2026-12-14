"""Headless Python script entrypoint for packaged (PyInstaller) and source builds.

Invoked via `MailAI --mailai-skill-python <script.py> [args...]` before `run.py`
imports FastAPI, uvicorn, pywebview, AppKit, or mailbox configuration, preventing
child script runs from launching a second MailAI GUI window.
"""

from __future__ import annotations

import os
from pathlib import Path
import runpy
import socket
import sys

# Static import hints so PyInstaller's modulegraph bundles every stdlib and
# Office/PDF/chart submodule used by curated and third-party skill scripts.
if False:  # pragma: no cover
    import csv  # noqa: F401
    import html  # noqa: F401
    import math  # noqa: F401
    import docx  # noqa: F401
    import openpyxl  # noqa: F401
    import openpyxl.chart  # noqa: F401
    import openpyxl.styles  # noqa: F401
    import PIL  # noqa: F401
    import pptx  # noqa: F401
    import pptx.chart.data  # noqa: F401
    import pptx.dml.color  # noqa: F401
    import pptx.enum.chart  # noqa: F401
    import pptx.util  # noqa: F401
    import pypdf  # noqa: F401
    import reportlab.lib.colors  # noqa: F401
    import reportlab.lib.pagesizes  # noqa: F401
    import reportlab.lib.styles  # noqa: F401
    import reportlab.pdfbase.cidfonts  # noqa: F401
    import reportlab.platypus  # noqa: F401


def _blocked_network(*_args, **_kwargs):
    raise PermissionError(
        "Offline skill sandbox: network access is disabled (enable in Skill Details if needed)"
    )


def run_entry(argv: list[str]) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            try:
                reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
            except Exception:
                pass
    if not argv:
        sys.stderr.write("Missing skill script path\n")
        return 2
    if os.environ.get("MAILAI_OFFLINE_SANDBOX") == "1":
        socket.socket.connect = _blocked_network  # type: ignore[method-assign]
        socket.socket.connect_ex = _blocked_network  # type: ignore[method-assign]
        socket.create_connection = _blocked_network  # type: ignore[assignment]

    script_path = str(Path(argv[0]).resolve())
    script_dir = str(Path(script_path).parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    sys.argv = [script_path, *argv[1:]]
    try:
        runpy.run_path(script_path, run_name="__main__")
        return 0
    except SystemExit as exc:
        code = exc.code
        if code is None:
            return 0
        if isinstance(code, int):
            return code
        sys.stderr.write(f"{code}\n")
        return 1
