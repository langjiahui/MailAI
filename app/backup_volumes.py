"""Transport wrapper around a complete (optionally encrypted) v3 byte stream."""
import hashlib
import os
from pathlib import Path
import shutil
import struct
import tempfile
import uuid

MAGIC = b'MAILAIP1'
# group id, ordinal (one based), count, logical size, payload size, encrypted, SHA-256
HEADER = struct.Struct('>8s16sIIQQB32s')
VOLUME_SIZE = 2 * 1024**3
MAX_PARTS = 4096
MAX_TOTAL = 101 * 1024**3
MAX_TRANSFER = MAX_TOTAL + HEADER.size * MAX_PARTS
INVALID = '迁移分卷缺失、重复或损坏，请重新选择同一组的所有分卷'


def _decode(header):
    if len(header) != HEADER.size:
        raise ValueError(INVALID)
    magic, group, index, count, total, size, encrypted, digest = HEADER.unpack(header)
    if (magic != MAGIC or not 1 <= index <= count or not 2 <= count <= MAX_PARTS
            or not 0 < size < total <= MAX_TOTAL or encrypted not in (0, 1)):
        raise ValueError(INVALID)
    return (group, count, total, encrypted), index, size, digest


def publish(source, target, limit, encrypted):
    """Publish all volumes together. A failed split leaves no visible subset."""
    from .system_settings import _reserve_storage
    size = os.path.getsize(source)
    if size <= limit:
        os.replace(source, target)
        return []
    capacity = limit - HEADER.size
    if capacity <= 0 or size > MAX_TOTAL or size > capacity * MAX_PARTS:
        raise ValueError('迁移包超过支持的大小，请分时间段导出')
    count = (size + capacity - 1) // capacity
    target = Path(target)
    _reserve_storage((target.parent, size + count * HEADER.size))
    group = uuid.uuid4().bytes
    result = []
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.volumes-') as tmp, open(source, 'rb') as src:
        folder = Path(tmp, 'ready')
        folder.mkdir(mode=0o700)
        for i in range(1, count + 1):
            name = f'{target.stem}.part{i:04d}-of-{count:04d}.mailai-backup'
            part = folder / name
            length = min(capacity, size - src.tell())
            digest = hashlib.sha256()
            with part.open('xb') as output:
                os.chmod(part, 0o600)
                output.write(bytes(HEADER.size))
                left = length
                while left:
                    data = src.read(min(left, 1024**2))
                    if not data:
                        raise ValueError(INVALID)
                    output.write(data)
                    digest.update(data)
                    left -= len(data)
                output.seek(0)
                output.write(HEADER.pack(MAGIC, group, i, count, size, length, int(encrypted), digest.digest()))
                output.flush()
                os.fsync(output.fileno())
            result.append(dict(filename=name, size=part.stat().st_size, index=i))
        os.replace(folder, target)
    return result


def parts(folder):
    folder = Path(folder)
    if not folder.is_dir():
        return []
    expected = None
    result, total = {}, 0
    for path in folder.iterdir():
        if path.is_symlink() or not path.is_file():
            raise ValueError(INVALID)
        with path.open('rb') as stream:
            key, i, size, _ = _decode(stream.read(HEADER.size))
        if i in result or (expected and expected != key) or path.stat().st_size != size + HEADER.size:
            raise ValueError(INVALID)
        expected = key
        total += size
        result[i] = dict(filename=path.name, size=size+HEADER.size, index=i)
    if not expected or expected[1] != len(result) or total != expected[2]:
        raise ValueError(INVALID)
    return [result[i] for i in range(1, len(result)+1)]


class Receiver:
    """Remove transport headers while streaming. No second upload-sized buffer."""
    def __init__(self, output):
        self.output = output
        self.pending = bytearray()
        self.group = None
        self.index = self.written = self.left = 0

    def write(self, chunk):
        view = memoryview(chunk)
        while view:
            if not self.left:
                n = min(HEADER.size - len(self.pending), len(view))
                self.pending.extend(view[:n])
                view = view[n:]
                if len(self.pending) < HEADER.size:
                    return
                key, i, length, self.expected = _decode(self.pending)
                if (self.group and self.group != key) or i != self.index + 1 or self.written + length > key[2]:
                    raise ValueError(INVALID)
                self.group, self.index, self.left = key, i, length
                self.digest = hashlib.sha256()
                self.pending.clear()
            data = view[:self.left]
            self.digest.update(data)
            self.output.write(data)
            self.left -= len(data)
            self.written += len(data)
            view = view[len(data):]
            if not self.left and self.digest.digest() != self.expected:
                raise ValueError(INVALID)

    def finish(self):
        if (not self.group or self.pending or self.left or self.index != self.group[1]
                or self.written != self.group[2]):
            raise ValueError(INVALID)
        self.output.flush()


def assemble(folder, temp_dir):
    from .system_settings import _reserve_storage
    items = parts(folder)
    _reserve_storage((temp_dir, sum(item['size'] for item in items)))
    source = Path(temp_dir, 'assembled.mailai-backup')
    with source.open('xb') as out:
        writer = Receiver(out)
        for item in items:
            with Path(folder, item['filename']).open('rb') as stream:
                shutil.copyfileobj(stream, writer, 1024**2)
        writer.finish()
    return str(source)


def save_as(folder, destination):
    """Copy to a new folder only. Never merge with an older exported set."""
    folder = Path(folder)
    target = Path(destination, folder.stem)
    if target.exists() or target.is_symlink():
        raise ValueError('目标目录已存在，请选择其他位置')
    items = parts(folder)
    from .system_settings import _reserve_storage
    _reserve_storage((destination, sum(item['size'] for item in items)))
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        staged = Path(tmp, 'ready')
        staged.mkdir(mode=0o700)
        for item in items:
            name = item['filename']
            shutil.copyfile(folder / name, staged / name)
            with (staged / name).open('rb') as stream:
                _, _, _, digest = _decode(stream.read(HEADER.size))
                if hashlib.file_digest(stream, 'sha256').digest() != digest:
                    raise ValueError(INVALID)
        os.rename(staged, target)
    return dict(ok=True, path=str(target), retained=True, count=len(items))
