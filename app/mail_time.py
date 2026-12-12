"""SQLite expressions for MailAI's mix of local wall times and offset timestamps."""


def local_timestamp(column, *, day=False):
    # Use SQL expressions from application code only. Bind filter values separately.
    fn = "date" if day else "datetime"
    zoned = f"length({column})>10 AND (upper(substr({column},-1))='Z' OR substr({column},-6,1) IN ('+','-'))"
    return f"CASE WHEN {zoned} THEN {fn}({column},'localtime') ELSE {fn}({column}) END"


MAIL_DATE = "coalesce(nullif(date,''),created_at)"
LOCAL_DAY = local_timestamp(MAIL_DATE, day=True)
