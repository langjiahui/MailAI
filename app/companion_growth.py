"""Client-wide XiaoYou growth, with transactional mailbox award outboxes."""
import hashlib
import json
import logging
import time
import sqlite3
from contextlib import contextmanager, closing
from pathlib import Path
from datetime import datetime, timedelta
from uuid import uuid4

from . import db, config

log = logging.getLogger(__name__)
STAGES = (0, 240, 1200, 3600, 9000, 20000, 50000)
# count limit, units per award, XP, stamps. Seconds stay in seconds in storage.
RULES = {
    'active': (1800, 60, 1, 0), 'reading': (1200, 30, 1, 0),
    'click': (40, 5, 0, 0), 'read': (20, 1, 5, 3),
    'received': (20, 1, 2, 1), 'sent': (10, 1, 10, 5),
    'tool': (10, 1, 6, 3), 'learn': (5, 1, 5, 3),
    'task': (10, 1, 12, 6), 'pat': (5, 1, 2, 0),
}
QUESTS = {
    'reader': ('read', 3, 15, 8),
    'finisher': ('task', 1, 15, 8),
    'helper': ('tool', 2, 15, 8),
    'student': ('learn', 1, 10, 5),
}
ITEMS = {
    'scarf': {'slot': 'accessory', 'cost': 80, 'stage': 1},
    'sky': {'slot': 'palette', 'cost': 120, 'stage': 1},
    'peach': {'slot': 'palette', 'cost': 120, 'stage': 1},
    'cap': {'slot': 'accessory', 'cost': 180, 'stage': 2},
    'satchel': {'slot': 'accessory', 'cost': 220, 'stage': 3},
    'sparkles': {'slot': 'effect', 'cost': 240, 'stage': 3},
    'orbit': {'slot': 'effect', 'cost': 380, 'stage': 4},
    'wings': {'slot': 'accessory', 'cost': 600, 'stage': 5},
    'aurora': {'slot': 'effect', 'cost': 800, 'stage': 6},
    'midnight': {'slot': 'palette', 'cost': 120, 'stage': 1},
    'jacket': {'slot': 'accessory', 'cost': 180, 'stage': 2},
    'visor': {'slot': 'accessory', 'cost': 240, 'stage': 3},
    'armor': {'slot': 'accessory', 'cost': 380, 'stage': 4},
    'lightning': {'slot': 'effect', 'cost': 480, 'stage': 4},
    'mech_wings': {'slot': 'accessory', 'cost': 700, 'stage': 5},
    'star_crest': {'slot': 'accessory', 'cost': 320, 'stage': 4},
    'linen_beret': {'slot': 'accessory', 'cost': 100, 'stage': 1},
    'bronze_frames': {'slot': 'accessory', 'cost': 110, 'stage': 1},
    'silver_frames': {'slot': 'accessory', 'cost': 160, 'stage': 2},
    'ribbon': {'slot': 'accessory', 'cost': 90, 'stage': 1},
    'pendant': {'slot': 'accessory', 'cost': 150, 'stage': 2},
    'raincoat': {'slot': 'accessory', 'cost': 190, 'stage': 2},
    'canvas_bag': {'slot': 'accessory', 'cost': 130, 'stage': 1},
    'field_case': {'slot': 'accessory', 'cost': 180, 'stage': 2},
    'leaf_cape': {'slot': 'accessory', 'cost': 240, 'stage': 3},
    'theme_monochrome': {'slot': 'theme', 'cost': 300, 'stage': 1},
    'theme_baowu': {'slot': 'theme', 'cost': 480, 'stage': 1},
    'stamp_edge': {'slot': 'frame', 'cost': 80, 'stage': 1},
    'letterpress': {'slot': 'typeface', 'cost': 120, 'stage': 1},
    'ink_ripple': {'slot': 'pointer', 'cost': 100, 'stage': 1},
    'berry': {'slot': 'consumable', 'cost': 120, 'stage': 1, 'xp': 80},
}

# Keep the public accessory category and legacy gift IDs. Equipment is now
# resolved by physical attachment, so collecting a set also allows wearing it.
OUTFIT_SLOTS = {
    'cap': 'head', 'star_crest': 'head', 'linen_beret': 'head',
    'visor': 'face', 'bronze_frames': 'face', 'silver_frames': 'face',
    'scarf': 'neck', 'ribbon': 'neck', 'pendant': 'neck',
    'jacket': 'body', 'armor': 'body', 'raincoat': 'body',
    'satchel': 'bag', 'canvas_bag': 'bag', 'field_case': 'bag',
    'wings': 'back', 'mech_wings': 'back', 'leaf_cape': 'back',
}
PHYSICAL_SLOTS = ('head', 'face', 'neck', 'body', 'bag', 'back')
WARDROBE_SLOTS = (*PHYSICAL_SLOTS, 'palette', 'effect')
LEGACY_ATTACHMENTS = {'head': 'visor', 'body': 'satchel'}
LEGACY_WARDROBE_SLOTS = set(WARDROBE_SLOTS) - {'face', 'bag'}
COLLECTIONS = {
    'post': ('cap', 'scarf', 'satchel'),
    'cloud': ('visor', 'jacket', 'wings'),
    'star': ('star_crest', 'armor', 'mech_wings', 'midnight'),
}


def _outfit(raw):
    """Read old outfits in their current slots without rewriting a read transaction."""
    equipped = json.loads(raw) if isinstance(raw, str) else dict(raw)
    for slot, item in LEGACY_ATTACHMENTS.items():
        if equipped.get(slot) == item:
            equipped.pop(slot)
            equipped.setdefault(OUTFIT_SLOTS[item], item)
    legacy = equipped.get('accessory')
    if legacy in OUTFIT_SLOTS and not any(slot in equipped for slot in PHYSICAL_SLOTS):
        equipped[OUTFIT_SLOTS[legacy]] = legacy
    return equipped


def _wear(equipped, item_id):
    slot = OUTFIT_SLOTS.get(item_id, ITEMS[item_id]['slot'])
    equipped[slot] = item_id
    if item_id in OUTFIT_SLOTS:
        equipped['accessory'] = item_id  # Older clients still see the last accessory.


def _remove(equipped, slot):
    if slot == 'accessory':
        slot = OUTFIT_SLOTS.get(equipped.get('accessory'), slot)
    removed = equipped.pop(slot, None)
    if removed == equipped.get('accessory'):
        remaining = [equipped[s] for s in PHYSICAL_SLOTS if equipped.get(s)]
        if remaining:
            equipped['accessory'] = remaining[-1]
        else:
            equipped.pop('accessory', None)


def initialize(c, *, mailbox=True):
    legacy = bool(c.execute("SELECT 1 FROM sqlite_master WHERE name='companion_profile'").fetchone())
    c.executescript('''
        CREATE TABLE IF NOT EXISTS companion_profile (
            id INTEGER PRIMARY KEY CHECK(id=1), xp INTEGER NOT NULL DEFAULT 0,
            stamps INTEGER NOT NULL DEFAULT 0, earned INTEGER NOT NULL DEFAULT 0,
            streak INTEGER NOT NULL DEFAULT 0, last_day TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1, last_tick REAL NOT NULL DEFAULT 0,
            equipped TEXT NOT NULL DEFAULT '{}', style TEXT NOT NULL DEFAULT 'nature',
            cleanup_day TEXT NOT NULL DEFAULT ''
        );
        INSERT OR IGNORE INTO companion_profile(id) VALUES(1);
        CREATE TABLE IF NOT EXISTS companion_days (
            day TEXT PRIMARY KEY, counts TEXT NOT NULL DEFAULT '{}',
            quests TEXT NOT NULL DEFAULT '[]', xp INTEGER NOT NULL DEFAULT 0,
            stamps INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS companion_events (
            key TEXT PRIMARY KEY, day TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_companion_events_day ON companion_events(day);
        CREATE TABLE IF NOT EXISTS companion_reading (
            day TEXT NOT NULL, email_id INTEGER NOT NULL, seconds INTEGER NOT NULL,
            PRIMARY KEY(day,email_id)
        );
        CREATE TABLE IF NOT EXISTS companion_purchases (
            token TEXT PRIMARY KEY, item TEXT NOT NULL, cost INTEGER NOT NULL,
            xp INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS companion_inventory (
            item TEXT PRIMARY KEY, acquired_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS companion_gifts (
            id TEXT PRIMARY KEY, code TEXT NOT NULL, title TEXT NOT NULL,
            items TEXT NOT NULL, recipient TEXT NOT NULL, claimed_at TEXT NOT NULL
        );
    ''')
    columns = {r['name'] for r in c.execute('PRAGMA table_info(companion_profile)')}
    for name, default in (('style', 'nature'), ('cleanup_day', '')):
        if name not in columns:
            c.execute(f"ALTER TABLE companion_profile ADD COLUMN {name} TEXT NOT NULL DEFAULT '{default}'")
    if not mailbox:
        # Only the shared client store owns the album. One row per stage.
        c.execute('''CREATE TABLE IF NOT EXISTS companion_milestones (
            stage INTEGER PRIMARY KEY, day TEXT NOT NULL, style TEXT, outfit TEXT
        )''')
        return
    c.execute('CREATE TABLE IF NOT EXISTS companion_source (id TEXT PRIMARY KEY, namespace TEXT NOT NULL)')
    if not c.execute('SELECT 1 FROM companion_source').fetchone():
        generation = uuid4().hex
        source_id = _source_id(config.DB_PATH) if legacy else 'mail:' + generation
        namespace = _namespace() if legacy else _namespace() + ':' + generation
        c.execute('INSERT INTO companion_source VALUES(?,?)', (source_id, namespace))
    c.execute('''CREATE TABLE IF NOT EXISTS companion_award_outbox (
        token TEXT PRIMARY KEY, kind TEXT NOT NULL, event_key TEXT NOT NULL,
        namespace TEXT NOT NULL, created_at TEXT NOT NULL)''')


def _source_id(path):
    return 'mail:' + hashlib.sha256(str(Path(path).resolve()).encode()).hexdigest()


def _namespace(path=None):
    from .account_context import current
    account = current.get()
    scoped = path is None
    path = Path(path or config.DB_PATH).resolve()
    if path.is_file():
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)) as source:
            if source.execute("SELECT 1 FROM sqlite_master WHERE name='companion_source'").fetchone():
                identity = source.execute('SELECT namespace FROM companion_source').fetchone()
                if identity:
                    return identity[0]
    if scoped and account and account.get('ACCOUNT_ID'):
        return account['ACCOUNT_ID']
    try:
        registry = json.loads((Path(config.DATA_DIR) / 'account_registry.json').read_text(encoding='utf-8'))
        for account_id, entry in registry.get('accounts', {}).items():
            if entry.get('db_path') and Path(entry['db_path']).resolve() == path:
                return account_id
    except (OSError, ValueError):
        pass
    return path.parent.name if path.parent.parent.name == 'accounts' else _source_id(path)


def store_path():
    """Managed accounts share the user root; standalone databases use their data folder."""
    root, mail = Path(config.DATA_DIR).resolve(), Path(config.DB_PATH).resolve()
    if not mail.is_relative_to(root):
        root = mail.parent
    return root / 'companion.sqlite3'


def _sources():
    root = store_path().parent
    return sorted({Path(config.DB_PATH).resolve(), root / 'mailai.db', *root.glob('accounts/*/mailai.db')})


def _merge(c, source, namespace, *, additive=True):
    """Preserve already earned balances; union permanent unlocks and receipts."""
    profile = dict(source.execute('SELECT * FROM companion_profile WHERE id=1').fetchone())
    current = _profile(c)
    operation = 'xp=xp+?,stamps=stamps+?,earned=earned+?' if additive else 'xp=MAX(xp,?),stamps=MAX(stamps,?),earned=MAX(earned,?)'
    c.execute('UPDATE companion_profile SET ' + operation + ' WHERE id=1',
              (profile['xp'], profile['stamps'], profile['earned']))
    # Empty legacy profiles must not replace the current appearance/preferences.
    if profile['xp'] or profile['earned'] or profile['equipped'] != '{}' or not profile['enabled'] or profile.get('style', 'nature') != 'nature':
        if (profile.get('last_tick', 0), profile['last_day']) >= (current['last_tick'], current['last_day']):
            c.execute('UPDATE companion_profile SET style=?,equipped=?,enabled=?,last_tick=? WHERE id=1',
                      (profile.get('style', 'nature'), profile['equipped'], profile['enabled'],
                       profile['last_tick']))
    if profile['last_day'] > current['last_day'] or (profile['last_day'] == current['last_day'] and profile['streak'] > current['streak']):
        c.execute('UPDATE companion_profile SET last_day=?,streak=? WHERE id=1', (profile['last_day'], profile['streak']))
    for source_row in source.execute('SELECT * FROM companion_days'):
        row = _day(c, source_row['day'])
        for metric, value in json.loads(source_row['counts']).items():
            previous = row['counts'].get(metric, 0)
            row['counts'][metric] = previous + value if additive else max(previous, value)
        row['quests'] = sorted(set(row['quests']) | set(json.loads(source_row['quests'])))
        row['xp'] = row['xp'] + source_row['xp'] if additive else max(row['xp'], source_row['xp'])
        row['stamps'] = row['stamps'] + source_row['stamps'] if additive else max(row['stamps'], source_row['stamps'])
        _save_day(c, row)
    for row in source.execute('SELECT * FROM companion_events'):
        key = row['key'] if row['key'].startswith(('tick:', 'learn:', 'pat:')) or not namespace else namespace + ':' + row['key']
        c.execute('INSERT OR IGNORE INTO companion_events VALUES(?,?)', (key, row['day']))
        if namespace and row['key'].startswith('tool:'):
            # Legacy tool hashes cannot reveal which ones were daily office tools.
            # Preserve a shared alias as well as the mailbox-specific assistant key.
            c.execute('INSERT OR IGNORE INTO companion_events VALUES(?,?)', (row['key'], row['day']))
    for row in source.execute('SELECT * FROM companion_reading'):
        mail_id = f"{namespace}:{row['email_id']}" if namespace else row['email_id']
        c.execute('INSERT OR IGNORE INTO companion_reading VALUES(?,?,?)', (row['day'], mail_id, row['seconds']))
    for row in source.execute('SELECT * FROM companion_purchases'):
        c.execute('INSERT OR IGNORE INTO companion_purchases VALUES(?,?,?,?,?)', tuple(row))
    for row in source.execute('SELECT * FROM companion_inventory'):
        c.execute('INSERT OR IGNORE INTO companion_inventory VALUES(?,?)', tuple(row))
    if not additive and source.execute("SELECT 1 FROM sqlite_master WHERE name='companion_gifts'").fetchone():
        from . import companion_gifts as gifts
        for row in source.execute('SELECT * FROM companion_gifts'):
            payload, code = gifts.verify(row['code'])
            # A portable backup can already contain receipts merged from another client.
            # Preserve their signed original recipient; new claims still enforce binding.
            gifts._receipt(c, payload, code)
            c.execute('INSERT OR IGNORE INTO companion_gifts VALUES(?,?,?,?,?,?)',
                      (payload['kid'] + ':' + payload['id'], code, payload['title'], json.dumps(payload['items']),
                       payload['recipient'], row['claimed_at']))


def _migrate(c):
    for path in _sources():
        if not path.is_file() or path == store_path():
            continue
        # Read only. Never update the source mailbox during migration.
        source = None
        c.execute('SAVEPOINT companion_migration')
        try:
            source = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)
            source.row_factory = sqlite3.Row
            source.execute('BEGIN')
            if not source.execute("SELECT 1 FROM sqlite_master WHERE name='companion_profile'").fetchone():
                continue
            identity = source.execute('SELECT * FROM companion_source').fetchone() if source.execute(
                "SELECT 1 FROM sqlite_master WHERE name='companion_source'").fetchone() else None
            source_id = identity['id'] if identity else _source_id(path)
            if c.execute('SELECT 1 FROM companion_imports WHERE id=?', (source_id,)).fetchone():
                continue
            _merge(c, source, identity['namespace'] if identity else _namespace(path))
            c.execute('INSERT INTO companion_imports VALUES(?)', (source_id,))
        except (sqlite3.DatabaseError, ValueError, TypeError, KeyError):
            c.execute('ROLLBACK TO companion_migration')
            log.exception('旧邮箱的小邮记录暂时无法迁移，原始记录保留，稍后重试')
        finally:
            c.execute('RELEASE companion_migration')
            if source is not None:
                source.close()


@contextmanager
def connection(*, migrate=True):
    path = store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(path, timeout=15)
    c.row_factory = sqlite3.Row
    try:
        initialize(c, mailbox=False)
        c.execute('CREATE TABLE IF NOT EXISTS companion_imports (id TEXT PRIMARY KEY)')
        c.execute('CREATE TABLE IF NOT EXISTS companion_client (id TEXT PRIMARY KEY)')
        if not c.execute('SELECT 1 FROM companion_client').fetchone():
            c.execute('INSERT INTO companion_client VALUES(?)', (uuid4().hex,))
        c.commit()
        c.execute('BEGIN IMMEDIATE')
        if migrate:
            _migrate(c)
            _backfill_album(c)
        c.commit()
        yield c
        c.commit()
    except BaseException:
        c.rollback()
        raise
    finally:
        c.close()


def drain_outbox(path):
    """Called after mail commits. Receipt survives a crash before outbox deletion."""
    try:
        with closing(sqlite3.connect(path, timeout=2)) as source, source:
            source.row_factory = sqlite3.Row
            if not source.execute("SELECT 1 FROM sqlite_master WHERE name='companion_award_outbox'").fetchone():
                return
            rows = source.execute('SELECT * FROM companion_award_outbox ORDER BY rowid LIMIT 100').fetchall()
            if not rows:
                return
            with connection() as c:
                c.execute('BEGIN IMMEDIATE')
                for row in rows:
                    receipt = 'outbox:' + row['token']
                    if c.execute('SELECT 1 FROM companion_events WHERE key=?', (receipt,)).fetchone():
                        continue
                    _award(c, row['kind'], key=row['event_key'], namespace=row['namespace'],
                           now=datetime.fromisoformat(row['created_at']))
                    c.execute('INSERT INTO companion_events VALUES(?,?)', (receipt, row['created_at'][:10]))
            source.executemany('DELETE FROM companion_award_outbox WHERE token=?', [(row['token'],) for row in rows])
    except Exception:
        log.exception('小邮成长记录暂时不可用，已保留待重试记录')


def export_store(target):
    snapshot()  # Include committed mailbox awards before taking a backup.
    with connection() as source, closing(sqlite3.connect(target)) as destination:
        source.backup(destination)


def import_store(path):
    """Merge a portable client backup once, without rolling back this client's progress."""
    source = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)
    source.row_factory = sqlite3.Row
    try:
        source.execute('BEGIN')
        if source.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('小邮备份数据库校验失败')
        source_id = source.execute('SELECT id FROM companion_client').fetchone()['id']
        with connection(migrate=False) as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute('SELECT 1 FROM companion_client WHERE id=?', (source_id,)).fetchone() or c.execute(
                    'SELECT 1 FROM companion_imports WHERE id=?', ('client:' + source_id,)).fetchone():
                return
            # A client backup is a snapshot, not a new source of earned rewards.
            # Keep the higher progress when importing onto an existing client.
            current = _profile(c)
            pristine = (not current['xp'] and not current['earned'] and current['equipped'] == '{}'
                        and not c.execute('SELECT 1 FROM companion_inventory').fetchone()
                        and not c.execute('SELECT 1 FROM companion_gifts').fetchone())
            _merge(c, source, '', additive=False)
            if source.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companion_milestones'").fetchone():
                for row in source.execute('SELECT stage, day, style, outfit FROM companion_milestones'):
                    if row['stage'] not in range(1, len(STAGES) + 1) or row['style'] not in (None, 'ranger', 'nature'):
                        continue
                    look = json.loads(row['outfit']) if row['outfit'] else None
                    if look is not None and (not isinstance(look, dict) or any(
                            k not in WARDROBE_SLOTS or not isinstance(v, str) or v not in ITEMS or
                            OUTFIT_SLOTS.get(v, ITEMS[v]['slot']) != k for k, v in look.items())):
                        continue
                    c.execute('INSERT OR IGNORE INTO companion_milestones VALUES(?,?,?,?)',
                              (row['stage'], datetime.fromisoformat(row['day']).date().isoformat(),
                               row['style'], row['outfit']))
            if pristine:
                # A restored empty client keeps the original gift recipient identity.
                if len(source_id) != 32 or any(ch not in '0123456789abcdef' for ch in source_id):
                    raise ValueError('小邮备份领取编号无效')
                c.execute('DELETE FROM companion_client')
                c.execute('INSERT INTO companion_client VALUES(?)', (source_id,))
            c.execute('INSERT INTO companion_imports VALUES(?)', ('client:' + source_id,))
            c.executemany('INSERT OR IGNORE INTO companion_imports VALUES(?)',
                          [(row['id'],) for row in source.execute('SELECT id FROM companion_imports')])
    finally:
        source.close()


def _now():
    return datetime.now().astimezone()


def _profile(c):
    return dict(c.execute('SELECT * FROM companion_profile WHERE id=1').fetchone())


def _day(c, day):
    c.execute('INSERT OR IGNORE INTO companion_days(day) VALUES(?)', (day,))
    row = dict(c.execute('SELECT * FROM companion_days WHERE day=?', (day,)).fetchone())
    row['counts'], row['quests'] = json.loads(row['counts']), json.loads(row['quests'])
    return row


def _backfill_album(c):
    # Old day totals can establish dates, never the character or its clothing.
    # Skip imported balances with incomplete or overlapping day histories.
    if not c.execute("INSERT OR IGNORE INTO companion_imports(id) VALUES('album:dates:v1')").rowcount:
        return
    total = c.execute('SELECT SUM(xp) FROM companion_days').fetchone()[0]
    if not total or total != _profile(c)['xp']:
        return
    running = 0
    for day, earned in c.execute('SELECT day,xp FROM companion_days WHERE xp>0 ORDER BY day'):
        for stage, floor in enumerate(STAGES, 1):
            if running < max(1, floor) <= running + earned:
                c.execute('INSERT OR IGNORE INTO companion_milestones(stage,day) VALUES(?,?)', (stage, day))
        running += earned
        if running >= STAGES[-1]:
            break


def _credit(c, row, xp, stamps):
    if xp > 0:
        profile = _profile(c)
        for stage, floor in enumerate(STAGES, 1):
            if profile['xp'] < max(1, floor) <= profile['xp'] + xp:
                worn = _outfit(profile['equipped'])
                look = {slot: worn[slot] for slot in WARDROBE_SLOTS if worn.get(slot)}
                c.execute('INSERT OR IGNORE INTO companion_milestones(stage,day,style,outfit) VALUES(?,?,?,?)',
                          (stage, row['day'], profile['style'], json.dumps(look)))
    c.execute('UPDATE companion_profile SET xp=xp+?,stamps=stamps+?,earned=earned+? WHERE id=1',
              (xp, stamps, stamps))
    row['xp'] += xp
    row['stamps'] += stamps


def _save_day(c, row):
    c.execute('UPDATE companion_days SET counts=?,quests=?,xp=?,stamps=? WHERE day=?',
              (json.dumps(row['counts']), json.dumps(row['quests']), row['xp'], row['stamps'], row['day']))


def _award(c, kind, amount=1, *, key='', now=None, namespace=None):
    """Caller owns write transaction. Dedup keys are hashed and never contain content."""
    if kind not in RULES:
        raise ValueError('未知成长行为')
    profile = _profile(c)
    if not profile['enabled']:
        return False
    now = now or _now()
    day = now.date().isoformat()
    if key:
        shared = kind in ('learn', 'pat') or (kind == 'tool' and ':productivity:' in key)
        namespace = '' if shared else (_namespace() if namespace is None else namespace)
        legacy = kind + ':' + hashlib.sha256(f'{kind}:{key}'.encode()).hexdigest()
        if namespace and c.execute('SELECT 1 FROM companion_events WHERE key=?', (namespace + ':' + legacy,)).fetchone():
            return False
        digest = kind + ':' + hashlib.sha256(f'{kind}:{namespace}:{key}'.encode()).hexdigest() if namespace else legacy
        if not c.execute('INSERT OR IGNORE INTO companion_events VALUES(?,?)', (digest, day)).rowcount:
            return False
    row = _day(c, day)
    counts = row['counts']
    cap, unit, xp, stamps = RULES[kind]
    before = counts.get(kind, 0)
    after = before + max(0, int(amount))
    if after == before:
        return False
    # Incoming mail and pats grow the pet without claiming a workday streak.
    if kind not in ('received', 'pat') and profile['last_day'] < day:
        yesterday = (now.date() - timedelta(days=1)).isoformat()
        streak = profile['streak'] + 1 if profile['last_day'] == yesterday else 1
        c.execute('UPDATE companion_profile SET streak=?,last_day=? WHERE id=1', (streak, day))
        _credit(c, row, 10, 5)
        if streak % 7 == 0:
            _credit(c, row, 30, 20)
    counts[kind] = after
    earned_units = min(cap, after) // unit - min(cap, before) // unit
    _credit(c, row, earned_units * xp, earned_units * stamps)
    for quest, (metric, target, bonus_xp, bonus_stamps) in QUESTS.items():
        if kind != 'pat' and quest not in row['quests'] and counts.get(metric, 0) >= target:
            row['quests'].append(quest)
            _credit(c, row, bonus_xp, bonus_stamps)
    _save_day(c, row)
    return True


def record(kind, *, key='', now=None):
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        return _award(c, kind, key=key, now=now)


def safe_record(kind, *, key='', connection=None):
    """Optional growth must never prevent receiving, sending or assistant work."""
    try:
        if connection is not None:
            if store_path().is_file():
                try:
                    with closing(sqlite3.connect(store_path(), timeout=2)) as preferences:
                        preference = preferences.execute('SELECT enabled FROM companion_profile WHERE id=1').fetchone()
                        if preference and not preference[0]:
                            return
                except sqlite3.DatabaseError:
                    # Another request may still be creating the client store.
                    # Keep a committed mail reward queued until it is ready.
                    log.debug('小邮客户端存储尚未准备好，成长记录进入待入账队列')
            if not connection.in_transaction:
                connection.execute('BEGIN')
            # Roll back partial optional awards without touching the mail transaction.
            connection.execute('SAVEPOINT companion_award')
            try:
                identity = connection.execute('SELECT namespace FROM companion_source').fetchone() if connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='companion_source'").fetchone() else None
                connection.execute('INSERT OR IGNORE INTO companion_award_outbox VALUES(?,?,?,?,?)',
                                   (uuid4().hex, kind, key, identity[0] if identity else _namespace(), _now().isoformat()))
            except Exception:
                connection.execute('ROLLBACK TO companion_award')
                raise
            finally:
                connection.execute('RELEASE companion_award')
        else:
            record(kind, key=key)
    except Exception:
        log.exception('小邮成长记录暂时不可用')


def _snapshot(c, now=None):
    now = now or _now()
    profile = _profile(c)
    stage = sum(profile['xp'] >= value for value in STAGES)
    today = c.execute('SELECT * FROM companion_days WHERE day=?', (now.date().isoformat(),)).fetchone()
    counts = json.loads(today['counts']) if today else {}
    completed = json.loads(today['quests']) if today else []
    acquired = {r['item']: r['acquired_at'] for r in c.execute('SELECT item,acquired_at FROM companion_inventory')}
    inventory = set(acquired)
    last = profile['last_day']
    streak = profile['streak'] if last in (now.date().isoformat(), (now.date()-timedelta(days=1)).isoformat()) else 0
    from .companion_gifts import recipient_code
    return {
        'scope': 'client',
        'claim_code': recipient_code(c.execute('SELECT id FROM companion_client ORDER BY rowid LIMIT 1').fetchone()['id']),
        'gifts': [{'id': r['id'], 'title': r['title'], 'items': json.loads(r['items']), 'claimed_at': r['claimed_at']} for r in
                  c.execute('SELECT id,title,items,claimed_at FROM companion_gifts ORDER BY rowid DESC LIMIT 20')],
        'xp': profile['xp'], 'stamps': profile['stamps'], 'earned': profile['earned'],
        'enabled': bool(profile['enabled']), 'stage': stage, 'stage_floor': STAGES[stage-1],
        'next_stage_xp': STAGES[stage] if stage < len(STAGES) else None,
        'streak': streak, 'day': now.date().isoformat(), 'style': profile['style'], 'equipped': _outfit(profile['equipped']),
        'collections': [{'id': name, 'items': list(items), 'owned': sum(item in inventory for item in items),
                         'complete': all(item in inventory for item in items),
                         'completed_at': max(acquired[item] for item in items) if all(item in inventory for item in items) else None}
                        for name, items in COLLECTIONS.items()],
        'today': {'counts': counts, 'xp': today['xp'] if today else 0, 'stamps': today['stamps'] if today else 0},
        'rules': {kind: {'cap': cap, 'unit': unit, 'xp': xp, 'stamps': stamps} for kind, (cap, unit, xp, stamps) in RULES.items()},
        'quests': [{'id': quest, 'metric': metric, 'target': target, 'xp': xp, 'stamps': stamps,
                    'progress': min(target, counts.get(metric, 0)), 'complete': quest in completed}
                   for quest, (metric, target, xp, stamps) in QUESTS.items()],
        'items': [{'id': name, **item, 'equip_slot': OUTFIT_SLOTS.get(name, item['slot']), 'owned': name in inventory} for name, item in ITEMS.items()],
        'stages': list(STAGES),
        'milestones': [{'stage': r['stage'], 'day': r['day'], 'style': r['style'],
                        'look': json.loads(r['outfit']) if r['outfit'] else None}
                       for r in c.execute('SELECT * FROM companion_milestones WHERE stage<=? ORDER BY stage', (stage,))],
        'history': [{'day': r['day'], 'xp': r['xp'], 'stamps': r['stamps']} for r in
                    c.execute('SELECT day,xp,stamps FROM companion_days ORDER BY day DESC LIMIT 14')],
        'berry_today': counts.get('berry', 0),
        'purchases': [dict(r) for r in c.execute(
            'SELECT item,cost,xp,created_at FROM companion_purchases WHERE cost>0 ORDER BY rowid DESC LIMIT 20')],
    }


def snapshot():
    for path in _sources():
        if path.is_file():
            drain_outbox(str(path))
    with connection() as c:
        c.execute('BEGIN')  # Keep profile, balance and inventory in one consistent read view.
        return _snapshot(c)


def pat(token):
    """Credit one gesture across all windows without resetting the activity clock."""
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        now = _now()
        cap, _, xp, _ = RULES['pat']
        # Check before inserting the receipt so continued petting after the
        # daily limit cannot grow the journal. A retry may cross midnight.
        today = c.execute('SELECT counts FROM companion_days WHERE day=?', (now.date().isoformat(),)).fetchone()
        available = not today or json.loads(today['counts']).get('pat', 0) < cap
        credited = available and _award(c, 'pat', key=token, now=now)
        return {**_snapshot(c, now), 'pat_xp': xp if credited else 0}


def heartbeat(token, active=0, reading=0, clicks=0, email_id=None, learn=''):
    """One client batch, safe to retry. Wall time bounds concurrent-tab timers."""
    valid_email = False
    if reading and email_id:
        with db.conn() as mail:
            valid_email = bool(mail.execute('SELECT 1 FROM emails WHERE id=?', (email_id,)).fetchone())
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        profile = _profile(c)
        if not profile['enabled']:
            return _snapshot(c)
        day = _now().date().isoformat()
        if not c.execute('INSERT OR IGNORE INTO companion_events VALUES(?,?)', ('tick:' + token, day)).rowcount:
            return _snapshot(c)
        if profile['cleanup_day'] != day:
            c.execute("DELETE FROM companion_events WHERE day<? AND key LIKE 'tick:%'",
                      ((_now().date()-timedelta(days=2)).isoformat(),))
            cutoff = (_now().date()-timedelta(days=30)).isoformat()
            c.execute('DELETE FROM companion_reading WHERE day<?', (cutoff,))
            c.execute("DELETE FROM companion_events WHERE day<? AND (key LIKE 'read:%' OR key LIKE 'learn:%' OR key LIKE 'pat:%')", (cutoff,))
            c.execute('UPDATE companion_profile SET cleanup_day=? WHERE id=1', (day,))
        tick = time.time()
        # First report is delayed by the frontend's 10s timer; subsequent reports
        # share a server clock across tabs. Never backfill idle or offline time.
        elapsed = max(0, min(30, int(tick - profile['last_tick']))) if profile['last_tick'] else 10
        active = min(active, elapsed)
        c.execute('UPDATE companion_profile SET last_tick=? WHERE id=1', (tick,))
        if active:
            _award(c, 'active', active)
        if clicks:
            _award(c, 'click', min(clicks, 10))
        if reading and active and valid_email:
            reading_id = f'{_namespace()}:{email_id}'
            reading = min(reading, active)
            _award(c, 'reading', reading)
            observed = c.execute('SELECT seconds FROM companion_reading WHERE day=? AND email_id=?',
                                 (day, reading_id)).fetchone()
            seconds = min(8, (observed['seconds'] if observed else 0) + reading)
            if not observed or observed['seconds'] < 8:
                c.execute('INSERT INTO companion_reading VALUES(?,?,?) ON CONFLICT(day,email_id) DO UPDATE SET seconds=excluded.seconds',
                          (day, reading_id, seconds))
            if seconds >= 8:
                _award(c, 'read', key=f'{day}:{email_id}')
        if learn:
            _award(c, 'learn', key=f'{day}:{learn}')
        return _snapshot(c)


def _purchase_receipt(c, item_id, token):
    row = c.execute('SELECT item,cost,xp,created_at FROM companion_purchases WHERE token=?', (token,)).fetchone()
    if not row:
        return None
    if row['item'] != item_id:
        raise ValueError('兑换请求与道具不一致')
    return dict(row)


def purchase_status(item_id, token):
    """Look up a specific client receipt without importing, awarding or redeeming."""
    if not token or item_id not in ITEMS:
        raise ValueError('兑换请求与道具不一致')
    with closing(sqlite3.connect(store_path().resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as c:
        c.row_factory = sqlite3.Row
        c.execute('BEGIN')
        return {'receipt': _purchase_receipt(c, item_id, token), 'stamps': _profile(c)['stamps']}


def purchase(item_id, token='', include_receipt=False):
    item = ITEMS.get(item_id)
    if not item:
        raise ValueError('道具不存在')
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        token = token or uuid4().hex
        def result():
            snapshot = _snapshot(c)
            if include_receipt:
                snapshot['receipt'] = _purchase_receipt(c, item_id, token)
            return snapshot

        if _purchase_receipt(c, item_id, token):
            return result()
        profile = _profile(c)
        stage = sum(profile['xp'] >= value for value in STAGES)
        if stage < item['stage']:
            raise ValueError('达到对应成长阶段后即可兑换')
        if item['slot'] != 'consumable' and c.execute('SELECT 1 FROM companion_inventory WHERE item=?', (item_id,)).fetchone():
            c.execute('INSERT INTO companion_purchases VALUES(?,?,0,0,?)', (token, item_id, _now().isoformat()))
            return result()
        row = _day(c, _now().date().isoformat())
        if item['slot'] == 'consumable' and row['counts'].get('berry', 0) >= 3:
            raise ValueError('成长莓每天最多使用 3 次')
        if profile['stamps'] < item['cost']:
            raise ValueError('邮票积分不足，完成日常活动即可积累')
        c.execute('UPDATE companion_profile SET stamps=stamps-? WHERE id=1', (item['cost'],))
        if item['slot'] == 'consumable':
            row['counts']['berry'] = row['counts'].get('berry', 0) + 1
            _credit(c, row, item['xp'], 0)
            _save_day(c, row)
        else:
            c.execute('INSERT INTO companion_inventory VALUES(?,?)', (item_id, _now().isoformat()))
            equipped = _outfit(profile['equipped'])
            _wear(equipped, item_id)
            c.execute('UPDATE companion_profile SET equipped=? WHERE id=1', (json.dumps(equipped),))
        c.execute('INSERT INTO companion_purchases VALUES(?,?,?,?,?)',
                  (token, item_id, item['cost'], item.get('xp', 0), _now().isoformat()))
        return result()


def equip(slot, item_id):
    if slot not in (*WARDROBE_SLOTS, 'accessory', 'theme', 'frame', 'typeface', 'pointer'):
        raise ValueError('装扮位置无效')
    if item_id and LEGACY_ATTACHMENTS.get(slot) == item_id:
        slot = OUTFIT_SLOTS[item_id]
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        if item_id and (item_id not in ITEMS or slot not in (ITEMS[item_id]['slot'], OUTFIT_SLOTS.get(item_id)) or not c.execute(
                'SELECT 1 FROM companion_inventory WHERE item=?', (item_id,)).fetchone()):
            raise ValueError('请先兑换此装扮')
        equipped = _outfit(_profile(c)['equipped'])
        if item_id:
            _wear(equipped, item_id)
        else:
            _remove(equipped, slot)
        c.execute('UPDATE companion_profile SET equipped=? WHERE id=1', (json.dumps(equipped),))
        return _snapshot(c)


def _restore_look(look):
    if set(look) == LEGACY_WARDROBE_SLOTS:
        equipped = _outfit(look)
        return {slot: equipped.get(slot, '') for slot in WARDROBE_SLOTS}
    if set(look) != set(WARDROBE_SLOTS):
        raise ValueError('装扮位置无效')
    return look


def restore_outfit(look, expected):
    """Undo appearance atomically, without refunding purchases or overwriting a newer look."""
    look, expected = _restore_look(look), _restore_look(expected)
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        equipped = _outfit(_profile(c)['equipped'])
        current = {slot: equipped.get(slot, '') for slot in WARDROBE_SLOTS}
        if current == look:
            return _snapshot(c)  # Safe retry after a committed response was lost.
        if current != expected:
            raise ValueError('装扮已在其他窗口更改，请刷新后重新选择')
        inventory = {row['item'] for row in c.execute('SELECT item FROM companion_inventory')}
        for slot, item_id in look.items():
            if item_id and (item_id not in inventory or item_id not in ITEMS or
                            OUTFIT_SLOTS.get(item_id, ITEMS[item_id]['slot']) != slot):
                raise ValueError('请先兑换此装扮')
        # Keep workspace theme and unrelated preferences; normalize the legacy
        # accessory alias together with the physical outfit in one transaction.
        for slot in (*WARDROBE_SLOTS, 'accessory'):
            equipped.pop(slot, None)
        for slot in WARDROBE_SLOTS:
            if look[slot]:
                _wear(equipped, look[slot])
        c.execute('UPDATE companion_profile SET equipped=? WHERE id=1', (json.dumps(equipped),))
        return _snapshot(c)


def equip_collection(collection_id):
    items = COLLECTIONS.get(collection_id)
    if not items:
        raise ValueError('套系不存在')
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        inventory = {r['item'] for r in c.execute('SELECT item FROM companion_inventory')}
        owned = [item for item in items if item in inventory]
        if not owned:
            raise ValueError('请先收藏此套系中的装扮')
        equipped = _outfit(_profile(c)['equipped'])
        # Replace the outfit as one transaction; missing pieces remain empty,
        # instead of leaving a misleading mixture of two different sets.
        for slot in (*WARDROBE_SLOTS, 'accessory'):
            equipped.pop(slot, None)
        for item in owned:
            _wear(equipped, item)
        c.execute('UPDATE companion_profile SET equipped=? WHERE id=1', (json.dumps(equipped),))
        return _snapshot(c)


def set_enabled(enabled):
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute('UPDATE companion_profile SET enabled=?,last_tick=? WHERE id=1', (int(enabled), time.time()))
        return _snapshot(c)


def set_style(style):
    if style not in ('nature', 'ranger'):
        raise ValueError('形象路线无效')
    with connection() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute('UPDATE companion_profile SET style=? WHERE id=1', (style,))
        return _snapshot(c)
