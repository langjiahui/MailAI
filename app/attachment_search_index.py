"""Account-local, bounded attachment indexing for the mailbox assistant."""
from __future__ import annotations

from datetime import datetime
import hashlib
import io
import json
from pathlib import Path
import re
import sqlite3
import stat
import time
import zipfile

from . import db, document_query, parser, spreadsheet_query
from .mail_time import local_timestamp
from .preview_worker import preview_isolated

MAX_INDEX_CHARS = 150_000
MAX_FILE = 10 * 1024 * 1024
MAX_BATCH = 20 * 1024 * 1024
MAX_RAW = 40 * 1024 * 1024
INDEXABLE_FORMATS = (
    spreadsheet_query.SPREADSHEET_FORMATS
    | document_query.RICH_DOC_FORMATS
    | {"txt", "md", "markdown", "json", "xml", "html", "htm", "log", "yaml", "yml"}
)
_VISIBLE = """e.remote_missing=0 AND e.status NOT IN ('trash','spam','quarantine')
              AND coalesce(e.pending_action,'') NOT LIKE 'trash%'"""


def ensure_schema(connection=None) -> None:
    """A restore/merge can be the first use of this index on a machine."""
    if connection is None:
        with db.conn(notify=False) as c:
            ensure_schema(c)
        return
    c = connection
    c.execute("""
        CREATE TABLE IF NOT EXISTS attachment_fulltext_index (
            email_id INTEGER NOT NULL,
            attachment_index INTEGER NOT NULL,
            digest TEXT NOT NULL,
            name TEXT NOT NULL,
            body TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            partial INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (email_id, attachment_index)
        )
    """)
    if not any(row[1] == "partial" for row in c.execute("PRAGMA table_info(attachment_fulltext_index)")):
        c.execute("ALTER TABLE attachment_fulltext_index ADD COLUMN partial INTEGER NOT NULL DEFAULT 1")
    # Keep the scan queue separate from attachment text. Empty messages must
    # advance the queue too, and a partial backup must not depend on raw paths.
    c.execute("""
        CREATE TABLE IF NOT EXISTS attachment_index_scan (
            email_id INTEGER PRIMARY KEY,
            stamp TEXT NOT NULL,
            checked_at INTEGER NOT NULL,
            complete INTEGER NOT NULL
        )
    """)
    c.execute("""
        CREATE TRIGGER IF NOT EXISTS attachment_fulltext_email_delete
        AFTER DELETE ON emails BEGIN
            DELETE FROM attachment_fulltext_index WHERE email_id=OLD.id;
        END
    """)
    c.execute("""
        CREATE TRIGGER IF NOT EXISTS attachment_scan_email_delete
        AFTER DELETE ON emails BEGIN
            DELETE FROM attachment_index_scan WHERE email_id=OLD.id;
        END
    """)
    c.execute("""
        CREATE TRIGGER IF NOT EXISTS attachment_fulltext_metadata_change
        AFTER UPDATE OF attachments ON emails WHEN OLD.attachments IS NOT NEW.attachments BEGIN
            DELETE FROM attachment_fulltext_index WHERE email_id=OLD.id;
            DELETE FROM attachment_index_scan WHERE email_id=OLD.id;
        END
    """)
    try:
        c.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS attachment_fts USING fts5(
                email_id UNINDEXED, attachment_index UNINDEXED, name, body, tokenize='unicode61'
            )
        """)
    except sqlite3.OperationalError as exc:
        if "no such module" not in str(exc):
            raise
        return  # Literal search works on builds without FTS5.
    if not c.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='attachment_fts_add'").fetchone():
        # Earlier caches allocated unrelated FTS rowids. Align them once so
        # refreshing/deleting one attachment does not rescan the whole index.
        c.execute("SAVEPOINT attachment_fts_setup")
        try:
            c.execute("DELETE FROM attachment_fts")
            c.execute("""
                INSERT INTO attachment_fts(rowid,email_id,attachment_index,name,body)
                SELECT rowid,email_id,attachment_index,name,body FROM attachment_fulltext_index WHERE body<>''
            """)
            c.execute("""
                CREATE TRIGGER IF NOT EXISTS attachment_fts_add
                AFTER INSERT ON attachment_fulltext_index WHEN NEW.body<>'' BEGIN
                    INSERT INTO attachment_fts(rowid,email_id,attachment_index,name,body)
                    VALUES(NEW.rowid, NEW.email_id, NEW.attachment_index, NEW.name, NEW.body);
                END
            """)
            c.execute("""
                CREATE TRIGGER IF NOT EXISTS attachment_fts_remove
                AFTER DELETE ON attachment_fulltext_index BEGIN
                    DELETE FROM attachment_fts WHERE rowid=OLD.rowid;
                END
            """)
        except Exception:
            c.execute("ROLLBACK TO attachment_fts_setup")
            raise
        finally:
            c.execute("RELEASE attachment_fts_setup")


def _workbook_text(name, raw, content_type):
    # Consume original rows, including headers, using exactly the same cell
    # normalization as direct queries. Do not index a formatted results page.
    out = io.StringIO()
    title = None
    row_count = 0

    def write_row(sheet, _row_num, cells):
        nonlocal title, row_count
        if sheet != title:
            title = sheet
            row_count = 0
            out.write(f"[{title}]\n")
        row_count += 1
        if row_count > spreadsheet_query.MAX_ROWS_PER_SHEET:
            return False
        if cells:
            out.write(" ".join(str(value).strip() for value in cells.values()) + "\n")
        return out.tell() < MAX_INDEX_CHARS

    if spreadsheet_query.file_ext(name) == "xlsx":
        info = spreadsheet_query._scan_xlsx(raw, [], row_consumer=write_row)
    else:
        info = spreadsheet_query._scan_xls(raw, name, content_type, [], row_consumer=write_row)
    limited = (not info or info["scanned_sheets"] < info["total_sheets"]
               or any(s.get("cells_truncated") for s in info["sheets"]))
    return out.getvalue()[:MAX_INDEX_CHARS], limited


def _pdf_text(raw):
    from pypdf import PdfReader, filters

    for key in ("ZLIB_MAX_OUTPUT_LENGTH", "LZW_MAX_OUTPUT_LENGTH", "RUN_LENGTH_MAX_OUTPUT_LENGTH",
                "JBIG2_MAX_OUTPUT_LENGTH"):
        setattr(filters, key, 8 * 1024 * 1024)
    reader = PdfReader(io.BytesIO(raw), strict=True)
    if reader.is_encrypted:
        return "", True
    out = io.StringIO()
    limited = len(reader.pages) > document_query.MAX_PDF_PAGES
    for idx, page in enumerate(reader.pages[:document_query.MAX_PDF_PAGES], 1):
        text = (page.extract_text() or "").strip()
        if not text:
            limited = True
            continue
        out.write(f"[P{idx}] {text[:MAX_INDEX_CHARS]}\n")
        if out.tell() >= MAX_INDEX_CHARS:
            limited = True
            break
    return out.getvalue()[:MAX_INDEX_CHARS], limited


def _zip_text(raw):
    """Expand one bounded layer, preserving each member name next to its text."""
    from .assistant_archives import _entries

    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        document_query._check_zip_bounds(
            archive, max_entries=document_query.MAX_ZIP_ENTRIES, max_expanded=document_query.MAX_ZIP_EXPANDED
        )
    out = io.StringIO()
    seen = set()
    partial = False
    for path, size, directory, error, blocks in _entries(raw, "zip"):
        path = path.replace("\\", "/").removeprefix("./")
        if directory or path.startswith("__MACOSX/") or path.rsplit("/", 1)[-1] == ".DS_Store":
            continue
        ext = spreadsheet_query.file_ext(path)
        if (error or not 0 < size <= MAX_FILE or ext == "zip" or ext not in INDEXABLE_FORMATS
                or len(path) > 240 or ":" in path or path in seen
                or re.search(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", path)
                or any(p in ("", ".", "..") for p in path.split("/"))):
            partial = True
            continue
        if len(seen) >= 12 or out.tell() >= MAX_INDEX_CHARS:
            partial = True
            break
        seen.add(path)
        try:
            text, limited = _index_text(path, b"".join(blocks()))
        except Exception:
            partial = True
            continue
        partial |= limited or not text
        if text:
            out.write(f"【{path}】\n{text}\n")
    return out.getvalue()[:MAX_INDEX_CHARS], partial or out.tell() > MAX_INDEX_CHARS


def _index_text(name: str, raw: bytes, content_type: str = "") -> tuple[str, bool]:
    ext = spreadsheet_query.file_ext(name)
    if not raw or len(raw) > MAX_FILE:
        return "", True
    if ext in ("xls", "xlsx"):
        return _workbook_text(name, raw, content_type)
    if ext == "pdf":
        return _pdf_text(raw)
    if ext == "zip":
        return _zip_text(raw)
    if ext in document_query.RICH_DOC_FORMATS:
        result = document_query.extract_document_text(name, raw, max_chars=MAX_INDEX_CHARS)
        return result["text"], bool(result["truncated"])
    # CSV/TSV already contain the original text, including columns that would
    # be dropped by the result renderer and rows outside its first/last pages.
    encodings = ("utf-16",) if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else ("utf-8-sig", "gb18030")
    for encoding in encodings:
        try:
            text = raw.decode(encoding)
        except UnicodeError:
            continue
        if "\x00" not in text:
            return text[:MAX_INDEX_CHARS], len(text) > MAX_INDEX_CHARS
    return "", True


def _index_batch_worker(output, items, _options):
    try:
        results = []
        for item in items:
            try:
                text, partial = _index_text(item["name"], item["payload"], item["content_type"])
            except Exception:
                text, partial = "", True
            results.append(dict(email_id=item["email_id"], attachment_index=item["attachment_index"],
                                digest=item["digest"], name=item["name"], body=text, partial=partial))
        output.send({"kind": "index_batch", "items": results})
    finally:
        output.close()


def _mail_filter(scope, after, before):
    clauses = [_VISIBLE]
    params = []
    if scope is not None:
        clauses.append("e.id IN (SELECT value FROM json_each(?))")
        params.append(json.dumps(sorted(set(int(i) for i in scope))))
    stamp = local_timestamp("coalesce(nullif(e.date,''),e.created_at)", day=True)
    for op, value in ((">=", after), ("<=", before)):
        if value:
            clauses.append(f"({stamp}){op}?")
            params.append(str(value)[:10])
    return " AND ".join(clauses), params


def attachment_filter_sql(filename, excluded, *, metadata=False, pending=False):
    """Apply the same selection to mail candidates, coverage and cached hits."""
    if not excluded and not filename.strip():
        return "", []
    key = "e.id,f.key" if metadata else "a.email_id,a.attachment_index"
    name = "coalesce(json_extract(f.value,'$.name'), json_extract(f.value,'$.filename'), '')" if metadata else "a.name"
    conditions = []
    params = []
    if excluded:
        conditions.append(f"""({key}) NOT IN
            (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))""")
        params.append(json.dumps([[int(eid), int(i)] for eid, indexes in excluded.items() for i in indexes]))
    if filename.strip():
        conditions.append(f"instr(lower({name}),?)>0")
        params.append(filename.strip().lower())
    if not metadata:
        return " AND " + " AND ".join(conditions), params
    if pending:
        conditions.append("""NOT EXISTS (SELECT 1 FROM attachment_fulltext_index a
                         WHERE a.email_id=e.id AND a.attachment_index=f.key)""")
    # Unknown metadata still needs a MIME check. For known attachments apply
    # the filter before the bounded mail window, including on cached searches.
    return f""" AND CASE WHEN NOT json_valid(e.attachments) THEN 1
                  WHEN json_array_length(e.attachments)=0 THEN 1
                  ELSE EXISTS (SELECT 1 FROM json_each(e.attachments) f
                               WHERE f.type='object' AND {" AND ".join(conditions)}) END""", params


def _stamp(path):
    try:
        info = path.stat()
        if info.st_size <= MAX_RAW and stat.S_ISREG(info.st_mode):
            return f"{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
    except OSError:
        pass
    return ""


def _attachment_names(path, metadata):
    try:
        items = json.loads(metadata or "[]")
    except (ValueError, TypeError):
        items = []
    if isinstance(items, list) and items:
        return [str(item.get("name") or item.get("filename") or "") if isinstance(item, dict) else ""
                for item in items]
    # Some older imports have no metadata. Rebuild names in download order,
    # without decoding each file to determine its size before exclusions.
    try:
        with path.open("rb") as handle:
            raw = handle.read(MAX_RAW + 1)
        if len(raw) <= MAX_RAW:
            return [item.get("filename") or "" for item in parser._visible_attachments(raw)]
    except Exception:
        pass
    return None


def _commit_scan(seen, results) -> int:
    """Do not resurrect deleted, replaced or newly hidden mail after a worker returns."""
    if not seen:
        return 0
    now = datetime.now().isoformat(timespec="seconds")
    checked_at = time.time_ns()
    saved = 0
    with db.conn(notify=False) as c:
        c.execute("BEGIN IMMEDIATE")
        for eid, (row, stamp, complete) in seen.items():
            current = c.execute(f"""
                SELECT e.raw_path,e.attachments,s.stamp,s.complete FROM emails e
                LEFT JOIN attachment_index_scan s ON s.email_id=e.id
                WHERE e.id=? AND {_VISIBLE}
            """, (eid,)).fetchone()
            if (not current or current["raw_path"] != row["raw_path"] or current["attachments"] != row["attachments"]
                    or _stamp(Path(current["raw_path"])) != stamp):
                continue
            if current["stamp"] != stamp and (stamp or current["stamp"]):
                c.execute("DELETE FROM attachment_fulltext_index WHERE email_id=?", (eid,))
            elif stamp and current["complete"]:
                complete = True
            for item in results:
                if item["email_id"] != eid:
                    continue
                idx = item["attachment_index"]
                c.execute("DELETE FROM attachment_fulltext_index WHERE email_id=? AND attachment_index=?", (eid, idx))
                c.execute("""
                    INSERT INTO attachment_fulltext_index(email_id,attachment_index,digest,name,body,updated_at,partial)
                    VALUES(?,?,?,?,?,?,?)
                """, (eid, idx, item["digest"], item["name"], item["body"], now, int(item["partial"])))
                saved += bool(item["body"])
            c.execute("INSERT OR REPLACE INTO attachment_index_scan VALUES(?,?,?,?)",
                      (eid, stamp, checked_at, int(complete)))
    return saved


def warm_attachments(
    *,
    scope: list[int] | None = None,
    filename: str = "",
    after: str = "",
    before: str = "",
    max_emails: int = 12,
    max_files: int = 16,
    excluded: dict[int, list[int]] | None = None,
) -> int:
    """Advance a bounded scan, including past empty or previously indexed messages."""
    ensure_schema()
    if max_emails <= 0 or max_files <= 0 or scope == []:
        return 0
    excluded = excluded or {}
    where, params = _mail_filter(scope, after, before)
    file_filter, file_params = attachment_filter_sql(filename, excluded, metadata=True)
    fn_low = str(filename or "").strip().casefold()
    max_files = min(max_files, 16)
    with db.conn(notify=False) as c:
        rows = c.execute(f"""
            SELECT e.id,e.raw_path,e.attachments,s.stamp,s.complete FROM emails e
            LEFT JOIN attachment_index_scan s ON s.email_id=e.id
            WHERE {where} {file_filter} AND coalesce(e.raw_path,'')<>''
            ORDER BY coalesce(s.checked_at,0),
                     CASE WHEN coalesce(e.attachments,'') IN ('','[]') THEN 1 ELSE 0 END,
                     e.date DESC, e.id DESC LIMIT ?
        """, [*params, *file_params, min(max_emails * 3, 80)]).fetchall()
        existing = {
            (r["email_id"], r["attachment_index"]): r["name"]
            for r in c.execute("""
                SELECT email_id,attachment_index,name FROM attachment_fulltext_index
                WHERE email_id IN (SELECT value FROM json_each(?))
            """, (json.dumps([r["id"] for r in rows]),))
        }

    queued = []
    seen = {}
    total_bytes = touched = 0
    for row in rows:
        if touched >= max_emails or len(queued) >= max_files or total_bytes >= MAX_BATCH:
            break
        eid = row["id"]
        path = Path(row["raw_path"])
        stamp = _stamp(path)
        unchanged = stamp and stamp == row["stamp"]
        if not stamp or (unchanged and row["complete"]):
            seen[eid] = (row, stamp, bool(unchanged))
            continue
        names = _attachment_names(path, row["attachments"])
        if names is None:
            seen[eid] = (row, stamp, False)
            continue
        skip = set(excluded.get(eid) or ())
        start = len(queued)
        complete = True
        for idx, name in enumerate(names):
            if spreadsheet_query.file_ext(name) not in INDEXABLE_FORMATS:
                continue
            if unchanged and existing.get((eid, idx)) == name[:240]:
                continue
            if idx in skip or (fn_low and fn_low not in name.casefold()):
                complete = False
                continue
            if len(queued) >= max_files or total_bytes >= MAX_BATCH:
                complete = False
                break
            att = parser.extract_attachment(str(path), idx) or {}
            raw = att.get("payload") or b""
            if len(raw) > MAX_FILE:
                # Record a failed extraction within the same per-call file
                # budget. Later siblings can then advance on the next search.
                raw = b""
            if total_bytes + len(raw) > MAX_BATCH:
                complete = False
                break
            queued.append(dict(email_id=eid, attachment_index=idx, digest=hashlib.sha256(raw).hexdigest(),
                               name=str(att.get("name") or name)[:240], content_type=att.get("content_type") or "",
                               payload=raw))
            total_bytes += len(raw)
        touched += len(queued) > start
        seen[eid] = (row, stamp, complete)

    results = []
    if queued:
        output = preview_isolated(queued, {}, timeout=25, worker=_index_batch_worker, wait=5)
        if output.get("kind") != "index_batch":
            # A slow or damaged attachment must not pin the scan queue.
            for item in queued:
                eid = item["email_id"]
                row, stamp, _ = seen[eid]
                seen[eid] = (row, stamp, False)
        else:
            results = output["items"]
    return _commit_scan(seen, results)


def search_mailbox_attachments(
    query: str,
    *,
    scope: list[int] | None = None,
    filename: str = "",
    after: str = "",
    before: str = "",
    limit: int = 12,
    warm_limit: int = 12,
    excluded: dict[int, list[int]] | None = None,
) -> dict:
    """Search only in-scope indexed files and disclose outstanding coverage."""
    clean_q = str(query or "").strip()[:120]
    terms = [t for t in re.split(r"[\s,，;；、]+", clean_q) if t][:6]
    if not terms:
        raise ValueError("请提供至少一个检索关键词")
    excluded = excluded or {}
    warmed = warm_attachments(scope=scope, filename=filename, after=after, before=before,
                              max_emails=max(0, warm_limit), max_files=min(16, warm_limit * 2), excluded=excluded)
    mail_where, mail_params = _mail_filter(scope, after, before)
    file_filter, file_params = attachment_filter_sql(filename, excluded)
    pending_filter, pending_params = attachment_filter_sql(filename, excluded, metadata=True, pending=True)
    where, params = mail_where + file_filter, [*mail_params, *file_params]
    join = """attachment_fulltext_index a JOIN emails e ON e.id=a.email_id
              LEFT JOIN attachment_index_scan s ON s.email_id=e.id"""
    fields = """a.email_id,a.attachment_index,a.name,a.body,a.partial,
                e.subject,e.from_name,e.from_addr,e.date,e.raw_path,s.stamp"""
    candidates = {}
    capped = False

    with db.conn(notify=False) as c:
        pending = c.execute(f"""
            SELECT count(*) FROM emails e LEFT JOIN attachment_index_scan s ON s.email_id=e.id
            WHERE {mail_where} {pending_filter} AND coalesce(e.raw_path,'')<>'' AND coalesce(s.complete,0)=0
        """, [*mail_params, *pending_params]).fetchone()[0]
        indexed, partial, unreadable = c.execute(f"""
            SELECT count(nullif(a.body,'')),count(CASE WHEN a.partial AND a.body<>'' THEN 1 END),
                   count(CASE WHEN a.body='' THEN 1 END)
            FROM {join} WHERE {where}
        """, params).fetchone()

        def collect(clause, values):
            nonlocal capped
            rows = c.execute(f"""
                SELECT {fields} FROM {join} WHERE {where} AND ({clause})
                ORDER BY e.date DESC,e.id DESC,a.attachment_index LIMIT 61
            """, [*params, *values])
            for i, row in enumerate(rows):
                if i == 60:
                    capped = True
                    break
                candidates[(row["email_id"], row["attachment_index"])] = row

        # FTS5 handles word/token searches. A literal pass additionally catches
        # CJK substrings and partial codes, including literal LIKE wildcards.
        tokens = [t for t in terms if re.search(r"[A-Za-z0-9]{2,}", t)]
        if tokens and c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attachment_fts'").fetchone():
            match = " OR ".join('"' + t.replace('"', '""') + '"' for t in tokens)
            try:
                collect("a.rowid IN (SELECT rowid FROM attachment_fts WHERE attachment_fts MATCH ?)", [match])
            except sqlite3.OperationalError:
                pass
        collect(" OR ".join("instr(lower(a.body),?)>0" for _ in terms), [t.lower() for t in terms])

    hits = []
    stale = 0
    for (eid, idx), row in candidates.items():
        if row["raw_path"] and row["stamp"]:
            if _stamp(Path(row["raw_path"])) != row["stamp"]:
                stale += 1
                continue
        body = row["body"]
        excerpts = document_query._match_excerpts(body, terms, max_excerpts=3, radius=90)
        if not excerpts:
            continue
        compact = spreadsheet_query._compact(body)
        hits.append({
            "score": sum(spreadsheet_query._compact(t) in compact for t in terms),
            "date": str(row["date"] or "")[:35],
            "email_id": eid,
            "attachment_index": idx,
            "filename": str(row["name"] or "")[:200],
            "subject": str(row["subject"] or "（无主题）")[:180],
            "from_name": str(row["from_name"] or row["from_addr"] or "")[:100],
            "partial": bool(row["partial"]),
            "excerpts": excerpts,
        })

    hits.sort(key=lambda h: (h["score"], h["date"], h["email_id"]), reverse=True)
    lim = max(1, min(int(limit), 20))
    trimmed = [{k: v for k, v in h.items() if k != "score"} for h in hits[:lim]]
    notes = [f"在所选范围内检索了 {indexed} 份已索引附件，本次补充 {warmed} 份。"]
    if pending:
        notes.append(f"有 {pending} 封邮件尚未完成索引。")
    if partial:
        notes.append(f"{partial} 份附件仅索引部分内容，每份最多 {MAX_INDEX_CHARS} 字符。")
    if unreadable or stale:
        notes.append(f"{unreadable + stale} 份附件未能提取文字或原件发生变化。")
    if capped:
        notes.append("候选数量达到上限，命中数仅为本次核实的数量。")
    notes.append("未索引、未支持的格式和超过 10 MB 的附件不在检索范围内，未命中不代表原件中不存在。")
    return {
        "query": clean_q,
        "indexed_files": indexed,
        "warmed_files": warmed,
        "pending_emails": pending,
        "partial_files": partial,
        "coverage_incomplete": bool(pending or partial or unreadable or stale or capped),
        "total_hits": len(hits),
        "returned": len(trimmed),
        "truncated": capped or len(hits) > len(trimmed),
        "items": trimmed,
        "note": "".join(notes),
    }
