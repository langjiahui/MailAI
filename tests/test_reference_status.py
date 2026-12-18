import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.reference_status import resolve


def test_saved_references():
    c = sqlite3.connect(':memory:')
    c.execute('create table emails(id integer primary key, message_id, remote_missing, status, from_addr, subject, date)')
    c.executemany("insert into emails values(?,?,?,?,'sender','subject','date')", [
        (1,'a',1,'inbox'), (2,'a',0,'trash'), (3,'b',1,'inbox'), (4,'b',0,'inbox'),
        (5,'c',1,'inbox'), (6,'c',0,'inbox'), (7,'c',0,'inbox')])
    before = c.total_changes
    refs = resolve(c, [1, 2, 3, 4, 5, 8])
    assert refs[1] == refs[2] == {'id': 2, 'state': 'trash'}
    assert refs[3] == refs[4] == {'id': 4, 'state': 'available'}
    assert refs[5] == refs[8] == {'id': None, 'state': 'missing'}
    assert c.total_changes == before
    c.close()


if __name__ == '__main__':
    test_saved_references()
