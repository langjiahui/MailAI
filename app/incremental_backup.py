"""Bounded local backup generations. Only immutable mail originals are shared."""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import zipfile

# Automatic publication, deletion, rotation and dependency reads share a lease.
lock = threading.RLock()
FULL_EVERY = 3
INDEX = 'mail-index.json'
CHUNK = 1024**2


def is_delta(path):
    return str(path).endswith(('-delta-auto.zip','-delta-manual.zip'))


def manual_points(folder, account):
    return [p for p in Path(folder).glob(f'MailAI-{account}-*-manual.zip')
            if p.is_file() and not p.is_symlink()]


def _point(path):
    """Legacy automatic ZIPs have no index and are never used as bases."""
    with zipfile.ZipFile(path) as z:
        if INDEX not in z.namelist():
            if is_delta(path):
                raise ValueError('增量备份索引缺失')
            return 0, {}
        manifest = json.loads(z.read('manifest.json'))
        raw = z.read(INDEX)
        if hashlib.sha256(raw).hexdigest() != manifest.get('index_sha256'):
            raise ValueError('增量备份索引校验失败')
        index = json.loads(raw)
        generation = manifest['generation']
        if not isinstance(index, dict) or not isinstance(generation, int) or not 0 <= generation < FULL_EVERY:
            raise ValueError('增量备份索引无效')
        for member, (digest, owner) in index.items():
            if (not member.startswith('raw/') or '..' in member.split('/') or chr(92) in member
                    or ':' in member or not re.fullmatch('[0-9a-f]{64}', digest)
                    or owner and not _valid_owner(path, owner)):
                raise ValueError('增量备份引用无效')
        return generation, index


def _valid_owner(point, name):
    prefix = point.name.split('-', 2)[1]
    family = 'auto' if point.name.endswith('-auto.zip') else 'manual'
    return re.fullmatch(r'MailAI-' + re.escape(prefix) + r'-\d{8}-\d{6}-\d{6}(?:-delta)?-' + family + r'\.zip', name)


def _resolve(point, owner):
    if not owner:
        return point
    if not _valid_owner(point, owner):
        raise ValueError('增量备份引用无效')
    path = point.parent / owner
    if not path.exists():
        path = path.with_name(path.name + '.base')
    if path.is_symlink() or not path.is_file():
        raise ValueError('增量备份依赖缺失，请选择其他备份')
    return path


def _reader(stack, opened, point, owner):
    if owner not in opened:
        opened[owner] = stack.enter_context(zipfile.ZipFile(_resolve(point, owner)))
    return opened[owner]


def _digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def plan(points):
    if not points:
        return 0, {}
    previous = max(points, key=lambda p: p.name)
    try:
        generation, index = _point(previous)
        if not index or generation + 1 >= FULL_EVERY:
            return 0, {}
        return generation + 1, {key:(digest, owner or previous.name) for key,(digest,owner) in index.items()}
    except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile):
        # A damaged generation must not prevent a new independent snapshot.
        return 0, {}


class Capture:
    def __init__(self, target, previous, stack):
        self.point = Path(target)
        self.previous, self.stack = previous, stack
        self.opened, self.index = {}, {}

    def reuse(self, path, member):
        if member not in self.previous:
            return False
        expected, owner = self.previous[member]
        with open(path, 'rb') as stream:
            if _digest(stream) != expected:
                return False
        # Never depend on an unverified old copy, even if size and mtime match.
        try:
            with _reader(self.stack, self.opened, self.point, owner).open(member) as saved:
                if _digest(saved) != expected:
                    return False
        except (KeyError, OSError, ValueError, zipfile.BadZipFile):
            return False
        self.index[member] = (expected, owner)
        return True

    def write(self, archive, path, member, size):
        digest = hashlib.sha256()
        with open(path, 'rb') as src, archive.open(member, 'w', force_zip64=size >= zipfile.ZIP64_LIMIT) as dst:
            for chunk in iter(lambda: src.read(CHUNK), b''):
                digest.update(chunk)
                dst.write(chunk)
        self.index[member] = (digest.hexdigest(), '')

    def finish(self, archive, manifest):
        data = json.dumps(self.index, ensure_ascii=False, separators=(',', ':')).encode()
        archive.writestr(INDEX, data)
        manifest['index_sha256'] = hashlib.sha256(data).hexdigest()
        manifest['reused'] = sum(bool(owner) for _,owner in self.index.values())


def _dependencies(points):
    owners = set()
    for path in points:
        if is_delta(path):
            _, index = _point(path)
            owners.update(owner for _, owner in index.values() if owner)
    return owners


def remove(point, points, *, rotate=False):
    """Keep private bases only while a visible restore point needs them."""
    refs = _dependencies(p for p in points if p != point)
    if point.name in refs:
        if not rotate:
            raise ValueError('仍有增量备份依赖此备份，请先删除相关增量备份')
        target = point.with_name(point.name + '.base')
        if target.exists() or target.is_symlink():
            raise ValueError('备份依赖文件已存在')
        os.replace(point, target)
    else:
        point.unlink()
    if not point.name.endswith('-auto.zip'):
        return
    prefix = point.name.split('-', 2)[1]
    for base in point.parent.glob(f'MailAI-{prefix}-*-auto.zip.base'):
        owner = base.name[:-5]
        if _valid_owner(point, owner) and owner not in refs:
            base.unlink(missing_ok=True)


@contextmanager
def standalone(source):
    """Always give restore and Save As an independent, legacy-readable ZIP."""
    point = Path(source)
    if not is_delta(point):
        yield point
        return
    from .system_settings import _reserve_storage
    with tempfile.TemporaryDirectory(dir=point.parent) as tmp:
        output = Path(tmp) / (point.name.rsplit('-delta-', 1)[0] + '-full.zip')
        with lock, ExitStack() as stack:
            generation, index = _point(point)
            if not generation:
                raise ValueError('增量备份索引无效')
            opened = {}
            current = _reader(stack, opened, point, '')
            manifest = json.loads(current.read('manifest.json'))
            manifest.update(version=2)
            for key in ('generation', 'index_sha256', 'reused'):
                manifest.pop(key, None)
            with zipfile.ZipFile(output, 'x', zipfile.ZIP_DEFLATED, compresslevel=1) as merged:
                merged.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False))
                budget = 0
                for name in ('mailai.db', 'companion.sqlite3', *index):
                    digest, owner = index.get(name, ('', ''))
                    archive = _reader(stack, opened, point, owner)
                    try:
                        info = archive.getinfo(name)
                    except KeyError as exc:
                        raise ValueError('增量备份缺少原文') from exc
                    if budget < info.file_size:
                        _reserve_storage((tmp, info.file_size))
                        budget = max(info.file_size, 32 * CHUNK)
                    budget -= info.file_size
                    h = hashlib.sha256()
                    with archive.open(name) as src, merged.open(name, 'w', force_zip64=info.file_size >= zipfile.ZIP64_LIMIT) as dst:
                        for chunk in iter(lambda: src.read(CHUNK), b''):
                            h.update(chunk)
                            dst.write(chunk)
                    if digest and h.hexdigest() != digest:
                        raise ValueError('增量备份原文校验失败')
        yield output
