"""SQLite expressions for MailAI's mix of local wall times and offset timestamps."""


from datetime import datetime
from email.utils import parsedate_to_datetime


def local_day(value):
    """Return the machine-local date for an instant, leaving naive wall times local."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        stamp = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            stamp = parsedate_to_datetime(text)
        except (TypeError, ValueError, OverflowError, IndexError):
            return None
    try:
        return (stamp.astimezone() if stamp.tzinfo else stamp).date()
    except (OverflowError, ValueError, OSError):
        return None


def local_timestamp(column, *, day=False):
    # Use SQL expressions from application code only. Bind filter values separately.
    fn = "date" if day else "datetime"
    zoned = f"length({column})>10 AND (upper(substr({column},-1))='Z' OR substr({column},-6,1) IN ('+','-'))"
    return f"CASE WHEN {zoned} THEN {fn}({column},'localtime') ELSE {fn}({column}) END"


MAIL_DATE = "coalesce(nullif(date,''),created_at)"
LOCAL_DAY = local_timestamp(MAIL_DATE, day=True)
