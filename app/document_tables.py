"""Measure source columns consistently across native office exports."""
import re
import unicodedata


def width(value):
    return sum(2 if unicodedata.east_asian_width(c) in 'WF' else 1 for c in str(value))


def number(value):
    if type(value) in (int, float):
        return value
    if re.fullmatch(r'-?(?:0|[1-9]\d{0,13})(?:\.\d+)?', str(value)):
        return float(value) if '.' in value else int(value)
    return None


def column(headers, *names):
    return next((i for name in names for i, col in enumerate(headers) if col == name), None)


def progress_columns(headers):
    cols = [re.sub(r'\s+', '', h) for h in headers]
    return (column(cols, '总共数量', '总数量', '总数', '合计数量'),
            column(cols, '完成数量', '已完成数量', '已完成'),
            column(cols, '未完成数量', '未完成'))


def discrepancies(headers, rows):
    indexes = progress_columns(headers)
    checks = {}
    if None not in indexes:
        for k, row in enumerate(rows, 1):
            a, b, c = [number(row[j]) for j in indexes]
            if None not in (a, b, c) and abs(a-b-c) > 1e-7:
                checks[k] = f'第 {k} 行合计为 {b+c}，表中总数为 {a}'
    return checks


def layout(headers, rows):
    """Weight prose more heavily than short numeric fields, preserving a minimum for each column."""
    weights, numeric = [], []
    for j, label in enumerate(headers):
        values = [r[j] for r in rows if r[j] != '']
        numeric.append(bool(values) and all(number(v) is not None for v in values))
        longest = max(map(width, values), default=0)
        weights.append(max(5, min(18, width(label)) + 1, min(32, longest)))
    total = sum(weights)
    return [.35 / len(headers) + .65 * w / total for w in weights], numeric
