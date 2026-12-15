"""Short-lived local codes. Never index extracted values or put them in URLs."""

import re
from datetime import datetime, timedelta

from . import db, mail_assistant
from .conversation_changes import own_text

_LABEL = r"(?:验证码|动态(?:码|口令)|校验码|一次性(?:密码|口令)|安全码|登录码|\b(?:otp|(?:one[- ]time|security|login|verification|authentication|sign[- ]in|confirmation)\s*(?:code|password|passcode|pin))\b)"
_TOKEN = r"(?<![a-z0-9])((?:[a-z0-9]{4,8}|\d{3}[ -]\d{3}))(?![a-z0-9])"
_PATTERNS = (
    re.compile(_LABEL + r"(?:\s|[为是您:：,，。#【\[（(<*\-]|\bis\b){0,18}" + _TOKEN, re.I),
    re.compile(_TOKEN + r"\s*(?:是您?的?|为您?的?|is (?:your|the))\s*(?:[\w.\-]{1,24}\s+)?" + _LABEL, re.I),
)
_LIFETIME = re.compile(r"(\d{1,3})\s*(秒|分钟|分|minutes?|mins?|seconds?|secs?)", re.I)


def codes(text):
    for pattern in _PATTERNS:
        for match in pattern.finditer(text):
            value = match[1]
            if any(c.isdigit() for c in value):
                yield value


def mask(text):
    for pattern in _PATTERNS:

        def replace(match):
            if not any(c.isdigit() for c in match[1]):
                return match[0]
            start, end = match.start(1) - match.start(), match.end(1) - match.start()
            return match[0][:start] + "[OTP]" + match[0][end:]

        text = pattern.sub(replace, text)
    return text


def extract(row):
    text = (row.get("subject") or "")[:512] + "\n" + own_text(row)
    candidates = {re.sub(r"[ -]", "", v) for v in codes(text)}
    if len(candidates) != 1:
        return None
    duration = 300
    if m := _LIFETIME.search(text):
        duration = min(1800, int(m[1]) * (1 if m[2].lower().startswith(("s", "秒")) else 60))
    return candidates.pop(), duration


def recent(now=None):
    now = now or datetime.now()
    prefs = mail_assistant.preferences()
    if prefs["notifications"] in ("off", "high_risk"):
        return []
    favorites = (
        {r["email"].lower() for r in db.search_contacts("", 300, True)}
        if prefs["notifications"] == "important"
        else set()
    )
    with db.conn() as c:
        rows = c.execute(
            """SELECT id,from_addr,subject,priority,thread_id,reviewed,score,verdict,substr(body_text,1,6000) body_text,
            substr(body_html,1,12000) body_html,date,created_at FROM emails
            WHERE status='inbox' AND remote_missing=0 AND is_local_archive=0 AND processing_complete=1
            AND verdict='clean' AND coalesce(score,0)<35 AND coalesce(feedback,'')!='fn'
            AND pending_action='' AND arrival_kind='new' AND created_at>=?
            ORDER BY id DESC LIMIT 50""",
            ((now - timedelta(minutes=31)).isoformat(),),
        ).fetchall()
    found = {}
    for item in rows:
        row = dict(item)
        if not mail_assistant.notification_allowed(row, prefs, favorites):
            continue
        value = extract(row)
        if not value or not row["from_addr"]:
            continue
        try:
            sent = datetime.fromisoformat(row["date"] or row["created_at"]).astimezone().replace(tzinfo=None)
            received = datetime.fromisoformat(row["created_at"]).astimezone().replace(tzinfo=None)
        except (ValueError, OverflowError, OSError):
            continue
        if sent > now + timedelta(minutes=2):
            continue
        key = row["from_addr"].casefold()
        if key not in found or sent > found[key][0]:
            found[key] = (sent, row["id"], min(sent, received) + timedelta(seconds=value[1]), value[0])
    return [
        dict(email_id=i, sender=sender, expires=int(expires.timestamp() * 1000), code=code)
        for sender, (_, i, expires, code) in found.items()
        if expires > now
    ]
