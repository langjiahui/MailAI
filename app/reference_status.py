"""Read-only resolution of saved mail references within one account."""


def resolve(connection, ids):
    ids = list(dict.fromkeys(ids))
    result = {i: {'state': 'missing', 'id': None} for i in ids}
    if not ids:
        return result
    marks = ','.join('?' for _ in ids)
    rows = connection.execute(f"""
        SELECT old.id, live.id, live.status FROM emails old
        JOIN emails live ON live.remote_missing=0 AND live.id=old.id
        WHERE old.id IN ({marks})
        UNION ALL
        SELECT old.id, live.id, live.status FROM emails old
        JOIN emails live ON live.message_id=old.message_id AND live.remote_missing=0
          AND live.from_addr=old.from_addr AND live.subject=old.subject AND live.date=old.date
        WHERE old.id IN ({marks}) AND old.remote_missing=1 AND trim(old.message_id)<>''
    """, ids + ids)
    seen = set()
    for original, current, status in rows:
        if original in seen:
            result[original] = {'state': 'missing', 'id': None}
            continue
        seen.add(original)
        result[original] = {'state': 'trash' if status == 'trash' else 'available', 'id': current}
    return result
