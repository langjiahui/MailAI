"""Non-secret UI preferences, independent of a WebView's changing HTTP port."""
import re
import sqlite3
import sys
import logging
from contextlib import closing
from .paths import USER_DIR

PREFERENCE_PATH = USER_DIR / "ui-preferences.sqlite3"
KEYS = {
    'mailai.productivity.preferences.v1',
    "mailai.preferences.theme.v1", "mailai.preferences.showServerFolders.v1",
    "mailai.attachments.view.v1",
    "mailai-language", "mailai-density", "mailai-mail-list-view", "mailai-mail-list-avatars", "mailai-link-threads", "mailai-mail-table-columns", "mailai.workspace.tablePaneSizes.v1", "mailai-font-scale",
    "mailai-companion-motion", "mailai-companion-sound", "mailai-companion-chatter",
    "mailai-assistant-floating",
    "mailai-assistant-layout-v1", "mailai.workspace.paneSizes.v1", "mailai.workspace.sidebarCompact.v1",
    "mailai.assistant.dockWidth.v1",
    "mailai-companion-position-v1",
    "mailai-browsing-account", "mailai.sidebar.accountOrder.v1", "mailai.onboarding.v2",
}


def allowed(key):
    return isinstance(key, str) and len(key) <= 240 and (
        key in KEYS or re.fullmatch(r"(?:alias:|collapsed:|mailai-secretary-focus:)[\w.-]*", key)
    )


def connection():
    PREFERENCE_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(PREFERENCE_PATH, timeout=5)
    conn.execute("CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT)")
    return conn


def load():
    with closing(connection()) as conn:
        return dict(conn.execute("SELECT key,value FROM preferences"))


def save(key, value):
    if not allowed(key):
        raise ValueError("不支持的界面偏好设置")
    save_many({key: value})


def save_many(preferences):
    if not isinstance(preferences, dict) or not preferences or any(
        not allowed(key) or (value is not None and (not isinstance(value, str) or len(value) > 16384))
        for key, value in preferences.items()
    ):
        raise ValueError("不支持的界面偏好设置")
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("SELECT count(*) FROM preferences").fetchone()[0] + len(preferences) > 512:
            existing = {key for key, in conn.execute("SELECT key FROM preferences")}
            if len(existing | preferences.keys()) > 512:
                raise ValueError("界面偏好数量超出限制")
        # Null tombstones prevent an old origin's cache resurrecting a reset.
        conn.executemany("INSERT OR REPLACE INTO preferences VALUES (?,?)", preferences.items())
    if 'mailai-language' in preferences:
        for name in ('app.desktop', 'app.windows_desktop'):
            runtime = getattr(sys.modules.get(name), '_runtime', None)
            if runtime is not None and hasattr(runtime, 'refresh_language'):
                try:
                    runtime.refresh_language()
                except Exception:
                    logging.getLogger(__name__).exception('Native language refresh failed')
