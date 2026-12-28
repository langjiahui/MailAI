"""Account-scoped, resumable imports of exported EML/MBOX mail. No network I/O."""
from __future__ import annotations

import hashlib
import csv
import errno
import json
import logging
from array import array
import struct
import os
import re
import shutil
import threading
import time
import unicodedata
import uuid
from email import policy
from email.parser import BytesParser
from pathlib import Path, PurePosixPath

from . import config, db, parser
from .account_guard import start_account_thread

log = logging.getLogger(__name__)
MAX_SOURCE_SIZE = 10 * 1024**3  # MBOX is streamed; this is not a per-message limit.
MAX_MESSAGE_SIZE = 64 * 1024**2  # Eager parsing threshold, not an import limit.
MAX_LARGE_MESSAGE_SIZE = 256 * 1024**2
DISK_RESERVE = 64 * 1024**2
MAX_FILES = 20_000
MAX_MESSAGES = 200_000
_lock = threading.RLock()
_active = set()
# Tokens are random and updates run under _lock. Avoid reading job.json for
# every message or every MiB of a large MBOX while this process owns the job.
_running = {}


class Paused(Exception):
    pass


class SourceLimit(Exception):
    pass


class UploadMismatch(ValueError):
    """A resumed file is different; it must never be skipped as invalid mail."""


class UploadBusy(ValueError):
    """The previous request still owns this batch's writer."""


def _root():
    return _account_root(config.DB_PATH)


def _account_root(db_path):
    owner = hashlib.sha256(os.path.realpath(db_path).encode()).hexdigest()[:24]
    return Path(config.DATA_DIR) / 'mail-client-imports' / owner


def discard_account(db_path):
    root = _account_root(db_path)
    parent = root.parent.resolve()
    if os.path.commonpath([str(parent), os.path.realpath(config.DATA_DIR)]) != os.path.realpath(config.DATA_DIR):
        raise ValueError('导入暂存目录路径不安全，已停止清空')
    with _lock:
        if any(Path(path).parent == root for path in _active):
            raise ValueError('此邮箱仍在导入邮件，请暂停后再清空')
        if root.is_symlink():
            root.unlink()
        elif root.exists():
            shutil.rmtree(root)


def _path(token):
    if not re.fullmatch(r'[0-9a-f]{32}', token):
        raise ValueError('导入记录不存在，请重新选择文件')
    return _root() / token


def _read(token, *, directory=None):
    try:
        return json.loads(((directory or _path(token)) / 'job.json').read_text('utf-8'))
    except FileNotFoundError:
        raise ValueError('此邮箱没有这条导入记录，请重新选择文件') from None


def _write(job, *, directory=None):
    path = (directory or _path(job['token'])) / 'job.json'
    partial = path.with_suffix('.part')
    with partial.open('w', encoding='utf-8') as output:
        output.write(json.dumps(job, ensure_ascii=False))
        if job['state'] in ('completed', 'ready') or (job['phase'] == 'import' and job.get('processed') == 0):
            output.flush()
            os.fsync(output.fileno())
    os.replace(partial, path)
    if job['token'] in _running:
        _running[job['token']] = job['cancel']


def _update(token, **fields):
    with _lock:
        job = _read(token)
        job.update(fields, updated_at=time.time())
        _write(job)
        return job


def _public(job):
    result = {k: v for k, v in job.items() if k != 'sources'}
    # Old batches may contain advice for the retired large-message switch.
    result['errors'] = [{**row, 'advice':failure_advice(row['reason'])} for row in job.get('errors', [])]
    return result


def status(token, progress_only=False):
    with _lock:
        job = _read(token)
        if job['state'] in ('scanning', 'importing', 'uploading') and str(_path(token)) not in _active:
            job.update(state='paused', error='上次操作已中断。点击继续即可，已导入邮件会保留。')
            if job['phase'] == 'upload':
                job.update(state='collecting', error='上次文件添加未完成，请重新选择文件。')
            _write(job)
        if progress_only:
            # The collapsed progress line does not need message previews, errors,
            # folder lists or filenames. Keep polling independent of batch size.
            return {k: job[k] for k in ('token','state','found','imported','failed') if k in job}
        return _public(job)


def history():
    root = _root()
    if not root.exists():
        return []
    paths = sorted(root.glob('*/job.json'), key=lambda p: p.stat().st_mtime, reverse=True)[:10]
    return [status(p.parent.name) for p in paths]


def report(token):
    """Build a bounded-memory, account-scoped CSV from all recorded issues."""
    with _lock:
        job = _read(token)
        if str(_path(token)) in _active:
            raise ValueError('请先等待扫描或导入完成，再下载问题清单')
        target = _path(token) / 'issues.csv'
        partial = target.with_suffix('.part')
        def cell(value):
            text = str(value or '')
            # Exported filenames/subjects are untrusted spreadsheet cells.
            return "'" + text if text.lstrip().startswith(('=', '+', '-', '@')) or text.startswith(('\t', '\r', '\n')) else text
        try:
            with partial.open('w', encoding='utf-8-sig', newline='') as output:
                writer = csv.writer(output)
                writer.writerow(['阶段', '类型', '文件或邮件', '原因', '归档名称', '处理建议'])
                for phase, label in (('scan', '扫描'), ('import', '导入')):
                    path = _path(token) / (phase + '-issues.jsonl')
                    if not path.exists():
                        continue
                    with path.open(encoding='utf-8') as source:
                        for line in source:
                            issue = json.loads(line)
                            kind = '请核对' if issue.get('kind') == 'warning' else '已跳过' if issue.get('kind') == 'skipped' else '未导入'
                            writer.writerow([label, kind, cell(issue['file']), cell(issue['reason']), cell(job['label']),
                                             cell(failure_advice(issue['reason']))])
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)
        return str(target)


def retry_files(token):
    """All failed source names, including issues beyond the 30-row preview."""
    with _lock:
        job = _read(token)
        if str(_path(token)) in _active or job['state'] not in ('ready', 'completed', 'failed'):
            raise ValueError('请先等待扫描或导入完成，再重试问题文件')
        names = set()
        for phase in ('scan', 'import'):
            path = _path(token) / (phase + '-issues.jsonl')
            if path.exists():
                with path.open(encoding='utf-8') as stream:
                    for line in stream:
                        issue = json.loads(line)
                        if issue.get('kind') != 'warning':
                            names.add(re.sub(r' · 第 \d+ 封$', '', issue['file']))
        return sorted(names)


def failure_advice(reason):
    """Actionable help, also included in exported reports for later re-import."""
    if re.search(r'64\s*MB|256\s*MB|超过当前|1\s*GB|10\s*GB|超过.*封|超过.*文件', reason, re.I):
        return '大附件已自动分块处理。单封邮件最多 256 MB，单个 MBOX 最多 10 GB；超过时请在原客户端分开导出，保留完整原件，再补导对应文件。'
    if re.search(r'为空|空文件', reason):
        return '此文件没有邮件内容。请在原客户端打开邮件，下载完整正文和附件后重新导出；确认文件大小不为 0，再单独导入。'
    if re.search(r'找不到|不存在|读取失败', reason):
        return '请确认源文件仍在原位置且可读取，云盘文件需先下载到本机。若暂存文件已丢失，请重新选择原文件建立新批次；已导入邮件会自动去重。'
    if re.search(r'磁盘|权限|暂存|保存|写入', reason):
        return '请检查 MailAI 数据目录所在磁盘的剩余空间和写入权限，并确认源文件可读取。处理后重试；已成功导入的邮件会保留。'
    if re.search(r'传输|连接|fetch|network|中断', reason, re.I):
        return '请确认 MailAI 服务仍在运行，源文件未被移动或删除；云盘文件需先下载到本机。可点击继续添加重试，仍失败时先跳过，稍后单独导入。'
    if re.search(r'顺序|不一致|变化', reason):
        return '恢复任务时请选择原批次文件并保持原顺序。若已修改文件，请新建导入批次；已有邮件会自动去重。'
    if re.search(r'路径', reason):
        return '请将文件复制到本机普通目录，缩短文件名及目录层级，避免特殊路径字符后重新选择。'
    if re.search(r'原文不完整|同标识', reason):
        return '请先核对本机已有的同一邮件，补齐原文和附件后再试；系统会跳过无法确认内容的同标识邮件，避免误建重复记录。'
    return '请用原邮件客户端打开此文件并确认正文和附件完整，再重新导出为 EML 或 MBOX；不要仅修改文件扩展名。可先导入其他文件，修复后将此文件单独补导。'


def file_error(exc):
    if isinstance(exc, FileNotFoundError):
        return '找不到源文件或暂存文件，可能已移动或被清理'
    if isinstance(exc, PermissionError):
        return '没有读取文件或写入暂存目录的权限'
    if exc.errno == errno.ENOSPC:
        return '磁盘剩余空间不足，无法保存邮件文件'
    return '文件读取或保存失败，请检查磁盘空间和访问权限'


def _record_issue(stream, preview, file, reason, kind='failed'):
    issue = dict(file=file, reason=reason, kind=kind, advice=failure_advice(reason))
    stream.write(json.dumps(issue, ensure_ascii=False) + '\n')
    stream.flush()
    if len(preview) < 30:
        preview.append(issue)


def destination_for(folder, destination='auto'):
    if destination != 'auto':
        return destination
    # Match entire path components, never substrings such as 'sent invoices'.
    for component in reversed(PurePosixPath(folder).parts):
        component = component.strip().casefold()
        if component in ('inbox', '收件箱', '收件匣'):
            return 'inbox'
        if component in ('sent', 'sent items', 'sent messages', '已发送', '已发送邮件', '已发邮件', '发件箱', '寄件備份'):
            return 'sent'
    return 'local_archive'


def issues(token, offset=0, limit=30):
    with _lock:
        _read(token)
        rows, total = [], 0
        for phase in ('scan', 'import'):
            path = _path(token) / (phase + '-issues.jsonl')
            if not path.exists():
                continue
            with path.open(encoding='utf-8') as stream:
                for line in stream:
                    row = json.loads(line)
                    if offset <= total < offset + limit:
                        row['source'] = re.sub(r' · 第 \d+ 封$', '', row['file'])
                        row['advice'] = failure_advice(row['reason'])
                        rows.append(row)
                    total += 1
        return dict(items=rows, total=total)


def organize(token):
    # Explicit repair of a previous batch. User-moved/deleted mail is untouched.
    with _lock:
        job = _read(token)
        if job['state'] != 'completed' or str(_path(token)) in _active:
            raise ValueError('请先等待导入完成，再整理文件夹')
        changed = 0
        prefix = 'LOCAL_IMPORT/' + job['label'] + '/'
        with db.conn() as c:
            c.execute('BEGIN IMMEDIATE')
            rows = c.execute('''SELECT e.id,e.folder FROM emails e JOIN mail_client_fingerprints f ON f.email_id=e.id
                WHERE f.batch_token=? AND e.is_local_archive=1 AND e.remote_missing=0
                AND e.status='local_archive' AND e.pending_action='' AND e.cleanup_hold='' ''', (token,)).fetchall()
            for row in rows:
                if not row['folder'].startswith(prefix):
                    continue
                target = destination_for(row['folder'][len(prefix):])
                if target != 'local_archive':
                    c.execute('UPDATE emails SET status=? WHERE id=?', (target, row['id']))
                    changed += 1
        db.add_audit_log(None, 'client_import_organize', actor='user', reason='按导出文件夹整理本地邮件', meta={'token':token, 'changed':changed})
        folders = [{**row, 'destination':destination_for(row['name'])} for row in job.get('folders', [])]
        return _public(_update(token, destination='auto', organized=changed, folders=folders))


def create(label='Foxmail 导入', expected_files=0, large_messages=False, destination='local_archive', auto_import=False):
    if destination not in ('auto', 'inbox', 'sent', 'local_archive'):
        raise ValueError('请选择有效的导入位置')
    label = str(label).strip()
    if not label or len(label) > 80 or any(ch in label for ch in '/\\\x00'):
        raise ValueError('请输入不超过 80 字的归档名称，不要包含斜杠')
    if not 0 <= expected_files <= MAX_FILES:
        raise ValueError('一批最多添加 20000 个文件，请分批导入')
    with _lock:
        for job in history():
            if job['state'] in ('scanning', 'importing', 'uploading'):
                raise ValueError('此邮箱正在导入，请先等待或暂停当前任务')
        token = uuid.uuid4().hex
        directory = _path(token)
        (directory / 'sources').mkdir(parents=True, mode=0o700)
        (directory / 'messages').mkdir(mode=0o700)
        job = dict(token=token, label=label, state='collecting', phase='upload',
                   # Accept the legacy option, but sizing is automatic now.
                   large_messages=True, destination=destination, auto_import=bool(auto_import),
                   created_at=time.time(), updated_at=time.time(), bytes=0,
                   files=0, expected_files=expected_files, processed=0, total=0, found=0, new=0, duplicates=0,
                   imported=0, failed=0, errors=[], samples=[], issue_count=0, folders=[],
                   current_source='', source_processed=0, source_total=0, cancel=False, error='')
        _write(job)
        return _public(job)


def ensure_space(directory, size=0):
    """Reserve room for staging and the final original, before copying data."""
    if shutil.disk_usage(directory).free < size + DISK_RESERVE:
        raise OSError(errno.ENOSPC, '磁盘剩余空间不足')


def begin_upload(token, name, index=None):
    writer, _ = prepare_upload(token, name, index, replay_skips=False)
    return writer


def prepare_upload(token, name, index, *, replay_skips=True):
    """Check the ordinal and claim one writer using the same job snapshot."""
    directory = _path(token)
    with _lock:
        job = _read(token, directory=directory)
        if str(directory) in _active:
            raise UploadBusy('文件仍在结束传输，请稍候再继续添加；已保存的文件会保留。')
        if job['state'] != 'collecting' or job['phase'] != 'upload':
            raise ValueError('当前任务不能添加文件，请先完成或重新选择')
        if index is not None and not 0 <= index <= job['files']:
            raise ValueError('文件添加顺序不一致，请重新选择原批次文件后继续')
        if replay_skips and index is not None and index < job['files']:
            source = json.loads((directory / 'sources' / f'{index:08d}.json').read_text('utf-8'))
            if source.get('skipped'):
                if source['name'] != str(name).replace('\\', '/'):
                    raise ValueError('所选文件与此批次已添加的文件不一致，请选择原批次文件或重新开始')
                return None, _public(job)
        path = _upload_name(name)
        if index is None or index == job['files']:
            if job['files'] >= MAX_FILES:
                raise ValueError('一批最多添加 20000 个文件，请分批导入')
            if job['expected_files'] and job['files'] >= job['expected_files']:
                raise ValueError('所选文件与此批次已添加的文件不一致，请选择原批次文件或重新开始')
        key = uuid.uuid4().hex + path.suffix.lower()
        job.update(state='uploading', updated_at=time.time())
        _write(job, directory=directory)
        _active.add(str(directory))
        return (key, directory / 'sources' / key, str(path)), job


def _upload_name(name):
    path = PurePosixPath(str(name).replace('\\', '/'))
    if (not str(name) or len(str(name)) > 1024 or path.is_absolute() or
            '..' in path.parts or any(':' in p or '\x00' in p for p in path.parts)):
        raise ValueError('文件路径无效，请选择 Foxmail 导出的邮件文件')
    if path.suffix.lower() not in ('.eml', '.mbox'):
        raise ValueError('请选择邮件文件（.eml 或 .mbox），不能直接导入 Foxmail 数据库')
    return path


def finish_upload(token, key, name, size, index=None, digest=None):
    directory = _path(token)
    with _lock:
        job = _read(token, directory=directory)
        if not size:
            raise ValueError('文件为空，请在 Foxmail 中重新导出后再选择')
        index = job['files'] if index is None else index
        sources = directory / 'sources'
        source_path = sources / key
        if digest is None:
            with source_path.open('rb') as stream:
                hasher = hashlib.sha256()
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    hasher.update(chunk)
                digest = hasher.hexdigest()
        meta = sources / f'{index:08d}.json'
        if index < job['files']:
            previous = json.loads(meta.read_text('utf-8'))
            previous_digest = previous.get('digest')
            if not previous_digest:  # Batches created before resumable uploads.
                with (sources / previous['key']).open('rb') as stream:
                    hasher = hashlib.sha256()
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                        hasher.update(chunk)
                    previous_digest = hasher.hexdigest()
            if (previous['name'], previous['size'], previous_digest) != (name, size, digest):
                raise UploadMismatch('所选文件与此批次已添加的文件不一致，请选择原批次文件或重新开始')
            source_path.unlink(missing_ok=True)
            job.update(state='collecting')
            _write(job, directory=directory)
            return _public(job)
        if index != job['files']:
            raise ValueError('文件添加顺序不一致，请重试')
        limit = MAX_LARGE_MESSAGE_SIZE if source_path.suffix == '.eml' else MAX_SOURCE_SIZE
        if size > limit:
            raise ValueError(f'文件大小超过 {limit // 1024**2} MB，请在原客户端分开导出')
        # Store each source separately: progress updates must stay constant-size
        # even for a directory containing thousands of individual EML files.
        meta.write_text(json.dumps(dict(key=key, name=name, size=size, digest=digest), ensure_ascii=False), 'utf-8')
        job.update(files=job['files'] + 1, bytes=job['bytes'] + size, state='collecting')
        _write(job, directory=directory)
        return _public(job)


def end_upload(token, *, committed=False):
    with _lock:
        _active.discard(str(_path(token)))
        # A successful finish already saved the collecting state and receipt.
        if not committed:
            job = _read(token)
            if job['state'] == 'uploading':
                job.update(state='collecting', updated_at=time.time())
                _write(job)


def skip_upload(token, index, name, reason=''):
    """Persist a user-approved skip at a stable ordinal; retries are idempotent."""
    name = str(name).replace('\\', '/')
    if not name or len(name) > 4096 or not 0 <= index < MAX_FILES:
        raise ValueError('跳过的文件信息无效，请重新选择文件')
    with _lock:
        job = _read(token)
        if job['state'] != 'collecting' or job['phase'] != 'upload' or str(_path(token)) in _active:
            raise ValueError('请先等待当前文件添加结束，再跳过失败文件')
        if index > job['files'] or (job['expected_files'] and index >= job['expected_files']):
            raise ValueError('文件添加顺序不一致，请重试')
        meta = _path(token) / 'sources' / f'{index:08d}.json'
        if index < job['files']:
            previous = json.loads(meta.read_text('utf-8'))
            if previous['name'] != name:
                raise ValueError('所选文件与此批次已添加的文件不一致，请选择原批次文件或重新开始')
            # A lost upload response may have looked like a failure. Keep that
            # successfully saved file instead of turning it into a skipped one.
            return _public(job)
        issue = dict(name=name, skipped=True, reason=str(reason)[:500], size=0)
        meta.write_text(json.dumps(issue, ensure_ascii=False), 'utf-8')
        job.update(files=job['files'] + 1, skipped_files=job.get('skipped_files', 0) + 1,
                   error='', updated_at=time.time())
        _write(job)
        return _public(job)


def _cancelled(token):
    with _lock:
        return _running[token] if token in _running else _read(token)['cancel']


def _check(token):
    if _cancelled(token):
        raise Paused()


def pause(token):
    with _lock:
        job = _read(token)
        if job['state'] in ('scanning', 'importing'):
            _update(token, cancel=True)
        return status(token)


def discard(token):
    with _lock:
        if str(_path(token)) in _active:
            raise ValueError('请先暂停当前任务，再重新选择文件')
        shutil.rmtree(_path(token), ignore_errors=False)
        return {'ok': True}


def start(token, phase):
    with _lock:
        job = _read(token)
        if str(_path(token)) in _active:
            return _public(job)  # Double clicks never start a second writer.
        if phase == 'scan':
            if job.get('expected_files') and job['files'] != job['expected_files']:
                raise ValueError('文件添加未完成，请重新选择整批文件后再扫描')
            if (job['state'] not in ('collecting', 'paused', 'failed') or not job['files'] or
                    job['phase'] == 'import'):
                raise ValueError('请先选择邮件文件')
        elif phase == 'import':
            if (not (job['state'] == 'ready' or job['state'] in ('paused', 'failed') and job['phase'] == 'import') or
                    not (_path(token) / 'plan.jsonl').exists()):
                raise ValueError('请先扫描文件并查看结果')
        else:
            raise ValueError('导入操作无效')
        _active.add(str(_path(token)))
        _update(token, phase=phase, state='scanning' if phase == 'scan' else 'importing', cancel=False, error='')
        try:
            start_account_thread(lambda: _run(token, phase), name='mailai-client-import')
        except BaseException:
            _active.discard(str(_path(token)))
            _update(token, state='failed', error='无法启动导入任务，请重试')
            raise
        return _public(_read(token))


def _run(token, phase):
    outcome = None
    try:
        with _lock:
            _running[token] = _read(token)['cancel']
        if phase == 'scan':
            outcome = scan(token)
            if _read(token).get('auto_import'):
                # Persist the continuation before cleanup. Reopening the UI or
                # restarting the app will resume from the saved import plan.
                with _lock:
                    _check(token)
                    _update(token, **{**outcome, 'phase':'import', 'state':'importing', 'error':''})
                phase = 'import'
        if phase == 'import':
            _check(token)
            # The plan and staged originals are sufficient for safe retries.
            # Release upload copies before producing final originals so peak
            # space is two copies rather than three.
            shutil.rmtree(_path(token) / 'sources', ignore_errors=True)
            outcome = execute(token)
    except Paused:
        outcome = dict(state='paused', error='')
    except SourceLimit as exc:
        outcome = dict(state='failed', error=str(exc))
    except OSError as exc:
        outcome = dict(state='failed', error=file_error(exc))
    except Exception:
        log.exception('Client mail import failed')
        outcome = dict(state='failed', error='导入暂时停止。请检查磁盘空间和文件是否可读，再点击继续。')
    finally:
        with _lock:
            _running.pop(token, None)
            directory = _path(token)
            _active.discard(str(directory))
            if outcome:
                published = _update(token, **outcome)
                clean = published['state'] == 'completed' or (published['state'] == 'ready' and not published['new'])
            else:
                clean = False
        # Never delete retry inputs before the terminal state is durable.
        if clean:
            for name in ('sources', 'messages'):
                shutil.rmtree(directory / name, ignore_errors=True)


def signature(raw, streamed=None):
    # The email package can raise RecursionError/IndexError for malformed MIME
    # or headers before parse_message gets a chance to reject them. Isolate
    # those files just like other invalid mail, including during dedup/retry.
    try:
        return _signature(raw, streamed)
    except (MemoryError, OSError, ValueError):
        raise
    except Exception as exc:
        raise ValueError('邮件内容无法解析，请重新导出此邮件') from exc


def _signature(raw, streamed=None):
    """Ignore transport headers/line endings, but retain identity and all MIME parts.

    A reused Message-ID with changed body/attachments is deliberately not merged.
    """
    if isinstance(raw, Path):
        if raw.stat().st_size > MAX_LARGE_MESSAGE_SIZE:
            raise ValueError('单封邮件超过 256 MB，请单独处理此邮件')
        if raw.stat().st_size > MAX_MESSAGE_SIZE:
            from .mail_import_mime import project
            projected, replacements, raw_digest = project(raw)
            _, digest, message_id = signature(projected, replacements)
            return raw_digest, digest, message_id
        raw = raw.read_bytes()
    if not raw:
        raise ValueError('文件为空，请在 Foxmail 中重新导出后再选择')
    if len(raw) > MAX_MESSAGE_SIZE:
        raise ValueError('单封邮件超过 64 MB，请在 Foxmail 中单独检查')
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    if not msg.keys() or not any(msg.get(k) for k in ('From', 'To', 'Subject', 'Message-ID')):
        raise ValueError('未找到有效邮件内容，请重新从 Foxmail 导出')
    clean = lambda s: unicodedata.normalize('NFC', str(s or '').replace('\r\n', '\n').strip())
    headers = [clean(msg.get(k)) for k in ('Message-ID', 'From', 'To', 'Cc', 'Date', 'Subject')]
    parts = []
    for part in msg.walk():
        if part.is_multipart():
            # A forwarded mail is multipart in Python's model: preserve its
            # attachment identity and each embedded message's own headers too.
            parts.append(['container', part.get_content_type(), clean(part.get_filename()),
                          clean(part.get('Content-ID')), clean(part.get('Content-Disposition')),
                          [clean(part.get(k)) for k in ('Message-ID', 'From', 'To', 'Date', 'Subject')]])
            continue
        payload = part.get_payload(decode=True) or b''
        if (part.get_content_maintype() == 'text' and part.get_content_disposition() != 'attachment'
                and not part.get_filename()):
            # Equivalent exported CRLF/LF text is the same mail; binary attachments
            # remain byte exact, including inline images and forwarded messages.
            payload = parser._decoded_text_part(part).replace('\r\n', '\n').rstrip('\n').encode('utf-8')
        parts.append([part.get_content_type(), clean(part.get_filename()),
                      clean(part.get('Content-ID')), part.get_content_disposition(),
                      [clean(part.get(k)) for k in ('Message-ID', 'From', 'To', 'Date', 'Subject')],
                      (streamed or {}).get(part.get('X-MailAI-Stream-Part'), {}).get('digest') or hashlib.sha256(payload).hexdigest()])
    digest = hashlib.sha256(json.dumps([headers, parts], ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    return hashlib.sha256(raw).hexdigest(), digest, clean(msg.get('Message-ID'))


def _table(c):
    c.execute('''CREATE TABLE IF NOT EXISTS mail_client_fingerprints (
        email_id INTEGER PRIMARY KEY, raw_digest TEXT, digest TEXT, raw_path TEXT,
        size INTEGER, mtime INTEGER, batch_token TEXT DEFAULT '')''')
    c.execute('CREATE INDEX IF NOT EXISTS idx_client_digest ON mail_client_fingerprints(digest)')
    c.execute('CREATE INDEX IF NOT EXISTS idx_client_raw_digest ON mail_client_fingerprints(raw_digest)')
    # Both lookups run for every imported mail. Without these indexes a large
    # import repeatedly scans the growing emails table (quadratic work).
    c.execute('CREATE INDEX IF NOT EXISTS idx_client_email_uid ON emails(uid)')
    c.execute('CREATE INDEX IF NOT EXISTS idx_client_email_message ON emails(message_id) WHERE remote_missing=0')
    c.execute("CREATE INDEX IF NOT EXISTS idx_client_normalized_id ON emails(trim(coalesce(message_id,''))) WHERE remote_missing=0")
    c.execute('CREATE INDEX IF NOT EXISTS idx_client_batch ON mail_client_fingerprints(batch_token)')


def _candidate(c, token, message_id, raw_digest, digest):
    """The canonical digest includes Message-ID. Probe only matching rows.

    A digest hit covers previously imported records with normalized IDs.
    An identity hit covers uncached originals, including mail received after
    the last import. A matching ID alone never merges different bodies.
    """
    unknown = False
    query_id, version = message_id, None
    if not message_id:
        # Without a Message-ID, an index probe for "" can cover the whole
        # mailbox. Build the missing fingerprints once per read generation.
        # Our own inserts include a fingerprint in the same transaction.
        c.execute("CREATE TEMP TABLE IF NOT EXISTS checked_anonymous(version INTEGER PRIMARY KEY)")
        version = c.execute("PRAGMA data_version").fetchone()[0]
        if c.execute("SELECT 1 FROM checked_anonymous WHERE version=?", (version,)).fetchone():
            query_id, version = None, None
    rows = c.execute("""SELECT e.id,e.raw_path,e.message_id,f.raw_path AS cached_path,
                        f.size,f.mtime,f.raw_digest,f.digest FROM emails e NOT INDEXED
                        LEFT JOIN mail_client_fingerprints f ON f.email_id=e.id
                        WHERE e.remote_missing=0 AND e.id IN (
                          SELECT id FROM emails WHERE remote_missing=0 AND trim(coalesce(message_id,''))=?
                          UNION SELECT email_id FROM mail_client_fingerprints WHERE digest=?
                          UNION SELECT email_id FROM mail_client_fingerprints WHERE raw_digest=?
                        )""", (query_id, digest, raw_digest))
    for row in rows:
        _check(token)
        path = row['raw_path'] or ''
        try:
            stat = os.stat(path)
            if stat.st_size > MAX_LARGE_MESSAGE_SIZE:
                raise ValueError('oversized')
            if (row['cached_path'], row['size'], row['mtime']) == (path, stat.st_size, stat.st_mtime_ns):
                raw_id, content_id = row['raw_digest'], row['digest']
            else:
                raw_id, content_id, _ = signature(Path(path))
                with c:
                    c.execute("""INSERT INTO mail_client_fingerprints(email_id,raw_digest,digest,raw_path,size,mtime)
                        VALUES(?,?,?,?,?,?) ON CONFLICT(email_id) DO UPDATE SET
                        raw_digest=excluded.raw_digest,digest=excluded.digest,raw_path=excluded.raw_path,
                        size=excluded.size,mtime=excluded.mtime""",
                        (row['id'], raw_id, content_id, path, stat.st_size, stat.st_mtime_ns))
            if raw_id == raw_digest or content_id == digest:
                return True, False
        except (OSError, ValueError, UnicodeError):
            if message_id and message_id == (row['message_id'] or '').strip():
                unknown = True
    if version is not None:
        with c:
            c.execute("INSERT OR IGNORE INTO checked_anonymous VALUES(?)", (version,))
    return unknown, unknown


def _mbox_offsets(path, directory):
    """Bounded, resumable From-line index, including separators across chunks."""
    token = directory.name
    index = path.with_suffix('.offsets')
    info = path.stat()
    offsets = array('Q')
    position = 0
    if index.exists() and index.stat().st_size <= 56 + 8 * MAX_MESSAGES:
        record = index.read_bytes()
        if (len(record) >= 56 and len(record) % 8 == 0 and
                hashlib.sha256(record[32:]).digest() == record[:32]):
            size, stamp, saved = struct.unpack_from('>QQQ', record, 32)
            if (size, stamp) == (info.st_size, info.st_mtime_ns) and saved <= size:
                position = saved
                offsets.frombytes(record[56:])

    def checkpoint():
        data = struct.pack('>QQQ', info.st_size, info.st_mtime_ns, position) + offsets.tobytes()
        part = index.with_suffix('.offsets.part')
        part.write_bytes(hashlib.sha256(data).digest() + data)
        os.replace(part, index)

    if position != info.st_size:
        last = position
        with path.open('rb') as stream:
            stream.seek(position)
            try:
                while position < info.st_size:
                    _check(token)
                    block = stream.read(1024 * 1024 + 5)
                    if not block:
                        raise OSError('MBOX changed during scan')
                    # Look ahead five bytes for a separator at the block edge.
                    length = min(len(block), 1024 * 1024)
                    if not position and block.startswith(b'From '):
                        offsets.append(0)
                    at = block.find(b'\nFrom ')
                    while 0 <= at < length:
                        offsets.append(position + at + 1)
                        if len(offsets) > MAX_MESSAGES:
                            raise ValueError('邮件文件包含超过 200000 封邮件，请在 Foxmail 中分批导出')
                        at = block.find(b'\nFrom ', at + 6)
                    position += length
                    stream.seek(position)
                    if position - last >= 32 * 1024**2:
                        checkpoint()
                        last = position
                        _update(token, message=f"正在读取文件 {position * 100 // info.st_size}%")
            except Paused:
                checkpoint()
                raise
        checkpoint()
    if not offsets:
        raise ValueError('邮件文件中没有找到邮件，请重新导出')
    offsets.append(info.st_size)
    return offsets


def _messages(source, directory, skip=0):
    path = directory / 'sources' / source['key']
    if path.suffix == '.eml':
        if not skip:
            yield source['name'], path, 1
        return
    offsets = _mbox_offsets(path, directory)
    scratch = directory / 'mbox-message.part'
    total = len(offsets) - 1
    try:
        with path.open('rb') as stream:
            for i in range(skip, total):
                _check(directory.name)
                start, end = offsets[i], offsets[i + 1]
                stream.seek(max(start, end - 4))
                tail = stream.read(min(4, end - start))
                if tail.endswith(b'\r\n\r\n'):
                    end -= 2
                elif tail.endswith(b'\n\n'):
                    end -= 1
                stream.seek(start)
                while stream.tell() < end:
                    _check(directory.name)
                    line = stream.readline(min(65536, end - stream.tell()))
                    if not line or line.endswith(b'\n'):
                        break
                remaining = min(MAX_LARGE_MESSAGE_SIZE + 1, end - stream.tell())
                if remaining <= min(1024 ** 2, MAX_MESSAGE_SIZE):
                    raw = stream.read(remaining)
                    if len(raw) != remaining:
                        raise OSError('MBOX changed during scan')
                    yield f"{source['name']} · 第 {i + 1} 封", raw, total
                    continue
                ensure_space(directory, remaining)
                with scratch.open('wb') as output:
                    while remaining > 0:
                        _check(directory.name)
                        chunk = stream.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise OSError('MBOX changed during scan')
                        output.write(chunk)
                        remaining -= len(chunk)
                yield f"{source['name']} · 第 {i + 1} 封", scratch, total
    finally:
        scratch.unlink(missing_ok=True)


def _sources(token, job, start=0):
    sources = _path(token) / 'sources'
    for i in range(start, job['files']):
        yield json.loads((sources / f'{i:08d}.json').read_text('utf-8'))


def _parse_exported(raw):
    try:
        if isinstance(raw, Path):
            if raw.stat().st_size > MAX_MESSAGE_SIZE:
                from .mail_import_mime import project
                projected, replacements, _ = project(raw)
                parsed = parser.parse_message(0, projected, save_raw=False)
                # Unique placeholder payloads preserve attachment ordering even
                # when forwarded mails contain identical filenames.
                visible = parser._visible_attachments(projected)
                for attachment, original in zip(parsed['attachments'], visible):
                    marker = parser._attachment_payload(original).decode('ascii', errors='replace')
                    if marker in replacements:
                        attachment['size'] = replacements[marker]['size']
                return parsed
            raw = raw.read_bytes()
        return parser.parse_message(0, raw, save_raw=False)
    except (MemoryError, OSError, ValueError):
        raise
    except Exception as exc:
        # A malformed MIME record must not stop all other exported messages.
        raise ValueError('邮件内容无法解析，请重新导出此邮件') from exc


def _identify(c, token, raw, seen, last):
    """Cheap exact-byte matches precede MIME normalization and parsing."""
    size = len(raw) if isinstance(raw, bytes) else raw.stat().st_size
    if size > MAX_LARGE_MESSAGE_SIZE:
        limit = MAX_LARGE_MESSAGE_SIZE
        raise ValueError(f"邮件大小 {size / 1024**2:.1f} MB，超过当前 {limit // 1024**2} MB 限制")
    if isinstance(raw, Path) and size <= min(1024 ** 2, MAX_MESSAGE_SIZE):
        raw = raw.read_bytes()
    if isinstance(raw, bytes):
        key = hashlib.sha256(raw).hexdigest()
        # A bounded recent set saves redundant MIME work on repeated exports.
        if key in last:
            return raw, None, False
        prior = c.execute("""SELECT f.* FROM mail_client_fingerprints f
                             WHERE f.raw_digest=? AND EXISTS (
                               SELECT 1 FROM emails e WHERE e.id=f.email_id AND e.remote_missing=0)
                             LIMIT 1""", (key,)).fetchone()
        if prior and _intact(c, prior, prior):
            return raw, None, False
    raw_digest, digest, message_id = signature(raw)
    duplicate, unknown = ((True, False) if bytes.fromhex(digest) in seen else
                          _candidate(c, token, message_id, raw_digest, digest))
    return raw, None if duplicate else (raw_digest, digest, message_id), unknown


def scan(token):
    job, directory = _read(token), _path(token)
    marker = directory / 'scan-position.json'
    plan_path = directory / 'plan.jsonl'
    issue_path = directory / 'scan-issues.jsonl'
    counters = dict(found=0, new=0, duplicates=0, failed=0)
    samples, errors, folder_counts = [], [], {}
    issue_count = first = skip = 0
    seen, recent = set(), set()
    if marker.is_file():
        saved = json.loads(marker.read_text('utf-8'))
        for path, length in ((plan_path, saved['plan']), (issue_path, saved['issues'])):
            if path.stat().st_size < length:
                raise ValueError('导入记录不完整，请重新选择文件')
            with path.open('r+b') as stream:
                stream.truncate(length)
        with plan_path.open(encoding='utf-8') as stream:
            for index, line in enumerate(stream):
                if index % 100 == 0:
                    _check(token)
                item = json.loads(line)
                seen.add(bytes.fromhex(item['digest']))
                folder = item['folder']
                folder_counts[folder] = folder_counts.get(folder, 0) + 1
        counters, samples, errors = saved['counts'], saved['samples'], saved['errors']
        issue_count, first, skip = saved['count'], saved['index'], saved['skip']
    else:
        shutil.rmtree(directory / 'messages', ignore_errors=True)
        (directory / 'messages').mkdir(mode=0o700)
        plan_path.write_bytes(b'')
        issue_path.write_bytes(b'')
    _update(token, **counters, samples=samples, errors=errors, processed=first,
            folders=[], issue_count=issue_count, current_source='', source_processed=skip, source_total=0,
            total=job['files'], message='正在核对已有邮件，随后扫描所选文件')
    with db.conn() as c, plan_path.open('a', encoding='utf-8') as plan, issue_path.open('a', encoding='utf-8') as issues:
        _table(c)

        def checkpoint(index, consumed=0):
            plan.flush()
            issues.flush()
            data = dict(plan=plan.tell(), issues=issues.tell(), counts=counters, samples=samples,
                        errors=errors, count=issue_count, index=index, skip=consumed)
            part = marker.with_suffix('.part')
            try:
                part.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
                os.replace(part, marker)
            except OSError as error:
                raise SourceLimit(file_error(error)) from error

        for index, source in enumerate(_sources(token, job, first), first):
            _check(token)
            if source.get('skipped'):
                counters['failed'] += 1
                issue_count += 1
                reason = '已单独跳过此文件，可修复后另行导入'
                if source.get('reason'):
                    reason += '：' + source['reason']
                _record_issue(issues, errors, source['name'], reason, 'skipped')
                if (index + 1) % 25 == 0 or index + 1 == job['files']:
                    checkpoint(index + 1)
                    _update(token, **counters, errors=errors, issue_count=issue_count,
                            processed=index + 1, current_source=source['name'])
                continue
            if index % 25 == 0 or source['key'].endswith('.mbox'):
                _update(token, processed=index, current_source=source['name'], source_processed=0,
                        source_total=0, message=f"正在读取文件 {index + 1} / {job['files']}")
            source_processed = skip if index == first else 0
            source_total = 0
            try:
                for name, raw, source_total in _messages(source, directory, source_processed):
                    _check(token)
                    counters['found'] += 1
                    source_processed += 1
                    if counters['found'] > MAX_MESSAGES:
                        raise SourceLimit('一批最多导入 200000 封邮件，请点击「重新选择」并分批导入。')
                    try:
                        raw, identity, unknown = _identify(c, token, raw, seen, recent)
                        if identity is None:
                            counters['duplicates'] += 1
                            if unknown:
                                issue_count += 1
                                _record_issue(issues, errors, name, '本机已有同标识邮件，但原文不完整，已跳过以免重复', 'warning')
                        else:
                            raw_digest, digest, message_id = identity
                            parsed = _parse_exported(raw)
                            key = f"{counters['new']:08d}.eml"
                            try:
                                target = directory / 'messages' / key
                                if isinstance(raw, bytes):
                                    ensure_space(directory, len(raw))
                                    target.write_bytes(raw)
                                elif raw.name == 'mbox-message.part':
                                    os.replace(raw, target)
                                else:
                                    ensure_space(directory, raw.stat().st_size)
                                    shutil.copyfile(raw, target)
                            except OSError as exc:
                                if exc.errno == errno.ENOSPC:
                                    raise
                                raise RuntimeError('暂存邮件失败，请检查磁盘空间') from exc
                            folder = str(PurePosixPath(source['name']).parent)
                            if source['key'].endswith('.mbox'):
                                folder = str(PurePosixPath(folder) / PurePosixPath(source['name']).stem)
                            if folder == '.':
                                folder = ''
                            item = dict(key=key, raw_digest=raw_digest, digest=digest, message_id=message_id,
                                        folder=folder, source=name, subject=parsed['subject'], date=parsed['date'], from_addr=parsed['from_addr'])
                            try:
                                plan.write(json.dumps(item, ensure_ascii=False) + '\n')
                            except OSError as exc:
                                raise RuntimeError('暂存邮件清单失败，请检查磁盘空间') from exc
                            seen.add(bytes.fromhex(digest))
                            if len(recent) >= 1024:
                                recent.clear()
                            recent.add(raw_digest)
                            folder_counts[folder] = folder_counts.get(folder, 0) + 1
                            counters['new'] += 1
                            if len(samples) < 20:
                                samples.append({k: str(item[k])[:1024] for k in ('folder', 'subject', 'date', 'from_addr')})
                    except (ValueError, UnicodeError, KeyError, TypeError) as exc:
                        counters['failed'] += 1
                        issue_count += 1
                        reason = str(exc) if isinstance(exc, ValueError) and not isinstance(exc, UnicodeError) else '邮件内容无法解析，请重新导出此邮件'
                        _record_issue(issues, errors, name, reason)
                    if source_processed % 100 == 0 or _cancelled(token):
                        checkpoint(index, source_processed)
                    # Duplicates also advance the visible MBOX heartbeat.
                    if (source_processed == 1 and index % 25 == 0) or source_processed % 25 == 0:
                        _update(token, **counters, errors=errors, issue_count=issue_count,
                                source_processed=source_processed, source_total=source_total,
                                message=f"正在扫描文件 {index + 1} / {job['files']} · 已识别 {counters['found']} 封")
            except (OSError, ValueError) as exc:
                if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                    raise
                counters['failed'] += 1
                issue_count += 1
                _record_issue(issues, errors, source['name'], str(exc) if isinstance(exc, ValueError) else file_error(exc))
            if index % 25 == 0 or index + 1 == job['files'] or source['key'].endswith('.mbox'):
                checkpoint(index + 1)
                _update(token, **counters, samples=samples, errors=errors, issue_count=issue_count,
                        processed=index + 1, source_processed=source_processed, source_total=source_total,
                        message=f"正在扫描文件 {index + 1} / {job['files']} · 已识别 {counters['found']} 封")
    _check(token)
    folders = sorted(folder_counts.items(), key=lambda item: (-item[1], item[0]))
    return dict(state='ready', scan_failed=counters['failed'], scan_duplicates=counters['duplicates'],
                scan_errors=errors, scan_issue_count=issue_count, issue_count=issue_count,
                folders=[dict(name=name, count=count, destination=destination_for(name, job.get('destination', 'local_archive'))) for name, count in folders[:30]], folder_count=len(folders),
                current_source='', message='扫描完成，请核对结果后开始导入')


def _duplicate(c, item):
    # Start at the two fingerprint indexes. A join can walk all live emails
    # via the mail list index on every miss, making the whole import quadratic.
    return c.execute('''SELECT f.* FROM mail_client_fingerprints f
        WHERE (f.digest=? OR f.raw_digest=?) AND EXISTS (
            SELECT 1 FROM emails e WHERE e.id=f.email_id AND e.remote_missing=0
        ) LIMIT 1''', (item['digest'], item['raw_digest'])).fetchone()


def _intact(c, row, item):
    if not row['digest'] or row['digest'] != item['digest'] or not row['raw_path']:
        return False
    current = c.execute('SELECT raw_path FROM emails WHERE id=?', (row['email_id'],)).fetchone()
    if not current or current['raw_path'] != row['raw_path']:
        return False
    try:
        stat = os.stat(row['raw_path'])
    except OSError:
        return False
    return stat.st_size == row['size'] and stat.st_mtime_ns == row['mtime']


def _claim_insert(c, token, item):
    """Check late arrivals outside the SQLite writer lease.

    On return without a match the caller owns BEGIN IMMEDIATE. A mail sync
    committing during MIME verification invalidates that check, so retry.
    """
    for _ in range(5):
        version = c.execute("PRAGMA data_version").fetchone()[0]
        duplicate = _duplicate(c, item)
        if duplicate and _intact(c, duplicate, item):
            return 'owned' if duplicate['batch_token'] == token else 'duplicate'
        matched, incomplete = _candidate(c, token, item['message_id'], item['raw_digest'], item['digest'])
        if matched:
            if incomplete:
                raise ValueError('原始邮件不可用或已变化，请重新打开邮件。')
            verified = _duplicate(c, item)
            return 'owned' if verified and verified['batch_token'] == token else 'duplicate'
        if duplicate and duplicate['batch_token'] == token:
            # An earlier commit no longer has its original. Never silently
            # duplicate or overwrite that row, and retain staged retry data.
            raise ValueError('原始邮件不可用或已变化，请重新打开邮件。')
        c.execute('BEGIN IMMEDIATE')
        if c.execute('PRAGMA data_version').fetchone()[0] == version:
            return None
        c.rollback()
    raise ValueError('导入期间邮箱持续变化，请稍后重试')


def _insert(c, job, item, raw):
    token = job['token']
    folder = 'LOCAL_IMPORT/' + job['label'] + ('/' + item['folder'] if item['folder'] else '')
    directory = Path(config.RAW_DIR) / 'client-import'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = directory / (uuid.uuid4().hex + '.eml')
    # Copy before the transaction; failure cannot leave a row with missing content.
    try:
        ensure_space(directory, raw.stat().st_size if isinstance(raw, Path) else len(raw))
        shutil.copyfile(raw, target) if isinstance(raw, Path) else target.write_bytes(raw)
        # Verify the exact bytes that will be stored. Their canonical MIME
        # identity was computed during scan, so don't parse the MIME twice.
        with target.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != item['raw_digest']:
                raise ValueError('文件内容发生变化，请重新选择')
        parsed = _parse_exported(target)
        # Share the connection, never the transaction. Commit the original,
        # tags and fingerprint together before reporting success or pausing.
        with c:
            duplicate = _claim_insert(c, token, item)
            if duplicate:
                return duplicate
            uid = c.execute('SELECT MIN(COALESCE((SELECT MIN(uid) FROM emails),0),0)-1').fetchone()[0]
            record = {k: parsed[k] for k in ('message_id','in_reply_to','references_header','thread_id','subject','from_addr','from_name','to_addr','cc_addr','recipient_names','date','snippet','body_text','body_html','urls','attachments')}
            for key in ('recipient_names', 'urls', 'attachments'):
                record[key] = json.dumps(record[key], ensure_ascii=False)
            record.update(uid=uid, folder=folder, status=destination_for(item['folder'], job.get('destination', 'local_archive')), is_local_archive=1,
                          is_read=1, arrival_kind='history', notification_sent=1, processing_complete=1,
                          raw_path=str(target), created_at=time.strftime('%Y-%m-%dT%H:%M:%S'),
                          action_mode='observe', action_reason='从其他邮件客户端导入，仅保存在本机',
                          verdict='unreviewed', review_source='client_import', summary=parsed['snippet'])
            keys = list(record)
            cursor = c.execute(f"INSERT INTO emails({','.join(keys)}) VALUES({','.join('?' for _ in keys)})", [record[k] for k in keys])
            from .db.mail_tags import apply_to_email
            apply_to_email(c, cursor.lastrowid, record)
            stat = target.stat()
            c.execute('INSERT INTO mail_client_fingerprints VALUES(?,?,?,?,?,?,?)',
                      (cursor.lastrowid, item['raw_digest'], item['digest'], str(target), stat.st_size, stat.st_mtime_ns, token))
        target = None
        return 'imported'
    finally:
        if target is not None:
            target.unlink(missing_ok=True)


def execute(token):
    job = _read(token)
    with db.conn() as c:
        _table(c)
        imported = c.execute('''SELECT COUNT(*) FROM mail_client_fingerprints f
            JOIN emails e ON e.id=f.email_id WHERE f.batch_token=?''', (token,)).fetchone()[0]
    duplicates, failed, errors = job.get('scan_duplicates', 0), job.get('scan_failed', 0), job.get('scan_errors', [])[:30]
    issue_count = job.get('scan_issue_count', len(errors))
    _update(token, imported=imported, duplicates=duplicates, failed=failed, errors=errors,
            issue_count=issue_count, processed=0, total=job['new'], current_source='',
            message='正在核对新增邮件，随后逐封保存')
    directory = _path(token)
    resuming = imported > 0
    processed = 0
    pending = None
    last_update = time.monotonic()
    # Opening, checkpointing and closing the mailbox (and checking its
    # notification outbox) once per message dominates small MBOX imports.
    with (db.conn() as c, (directory / 'plan.jsonl').open(encoding='utf-8') as plan,
          (directory / 'import-issues.jsonl').open('w', encoding='utf-8') as issues):
        try:
            for processed, line in enumerate(plan, 1):
                if _cancelled(token):
                    break
                item = json.loads(line)
                source = item.get('source') or item['subject']
                try:
                    raw = directory / 'messages' / item['key']
                    # A committed fingerprint and its original are the retry
                    # receipt, even if the last progress write was interrupted.
                    committed = _duplicate(c, item) if resuming else None
                    if committed and _intact(c, committed, item):
                        result = 'owned' if committed['batch_token'] == token else 'duplicate'
                    else:
                        result = _insert(c, job, item, raw)
                    imported += int(result == 'imported')
                    duplicates += int(result == 'duplicate')
                except (OSError, ValueError, UnicodeError) as exc:
                    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                        raise
                    failed += 1
                    issue_count += 1
                    reason = file_error(exc) if isinstance(exc, OSError) else '邮件内容无法解析，请重新导出此邮件' if isinstance(exc, UnicodeError) else str(exc)
                    _record_issue(issues, errors, source, reason)
                pending = dict(imported=imported, duplicates=duplicates, failed=failed, errors=errors,
                               issue_count=issue_count, current_source=source, processed=processed,
                               message=f"正在导入：{processed} / {job['new']} · 已新增 {imported} 封")
                if processed % 25 == 0 or time.monotonic() - last_update >= 0.25:
                    _update(token, **pending)
                    pending = None
                    last_update = time.monotonic()
        finally:
            # Only the progress file is coalesced. Flush the last committed
            # prefix on pause, disk failure and normal completion alike.
            if pending:
                _update(token, **pending)
    _check(token)
    if processed != job['new']:
        raise SourceLimit('导入记录不完整，请重新选择文件')
    retry = failed > job.get('scan_failed', 0)
    db.add_audit_log(None, 'client_mail_import', actor='user', reason='导入旧邮件，仅保存在本机',
                     meta={'token': token, 'imported': imported, 'duplicates': duplicates, 'failed': failed})
    return dict(state='failed' if retry else 'completed',
                current_source='',
                error='部分邮件未能写入。请检查磁盘空间，再点击继续重试；已导入邮件会保留。' if retry else '',
                message='导入完成。旧邮件已保存在此邮箱的本地文件夹中。')
