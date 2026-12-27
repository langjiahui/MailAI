"""A saved reply must retain headers and attachment payloads after reopening."""
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import config, db
from app.web.server import DraftRequest, api_draft, api_save_draft
from fastapi import HTTPException


def check_attachment_reuse(root):
    first = {'filename': 'same.bin', 'data_base64': 'YWJj', 'size': 3}
    second = dict(first, data_base64='eHl6')

    def save(files, draft_id=None, revision=None):
        return api_save_draft(DraftRequest(subject='Changed title', id=draft_id,
                                           expected_revision=revision, attachments=files))

    def reject(*args):
        try:
            save(*args)
        except HTTPException as error:
            assert error.status_code == 409
        else:
            raise AssertionError('An invalid attachment reference must not overwrite a draft')

    with patch.object(config, 'DB_PATH', os.path.join(root, 'first.db')):
        db.init_db()
        created = save([first, second])
        ident = created['id']
        left, right = [{'draft_file_ref': ref} for ref in created['attachment_refs']]
        assert api_draft(ident)['attachment_refs'] == created['attachment_refs']
        assert api_draft(ident)['attachments'] == [first, second]
        assert db.list_drafts()[0]['attachments'] == [{'filename': 'same.bin', 'size': 3}] * 2
        reject([left])
        reject([left], ident)
        reject([left, left], ident, 1)
        reject([{**left, 'filename': 'changed.bin'}], ident, 1)
        reject([{**left, 'data_base64': 'Zm9v'}], ident, 1)
        other = save([second])
        reject([left], other['id'], 1)
        with patch.object(config, 'DB_PATH', os.path.join(root, 'second.db')):
            db.init_db()
            assert save([second])['id'] == ident
            reject([left], ident, 1)
            assert db.get_draft(ident)['attachments'] == [second]
        assert save([right, left], ident, 1)['attachment_refs'] == created['attachment_refs'][::-1]
        reject([left], ident, 1)
        assert db.get_sent_attachment(ident, 0, draft=True)['payload'] == b'xyz'
        assert save([left, first], ident, 2)['revision'] == 3
        reject([right], ident, 3)
        db.init_db()
        assert db.get_draft(ident)['attachments'] == [first, first]
        db.complete_sent_draft(ident)
        db.delete_draft(other['id'])
        with db.conn() as c:
            assert c.execute('SELECT count(*) FROM draft_attachment_files').fetchone()[0] == 0
            legacy = c.execute('INSERT INTO drafts(attachments_json) VALUES(?)',
                               (json.dumps([first]),)).lastrowid
        # Legacy drafts keep their bytes inline until the next explicit save.
        assert api_draft(legacy)['attachments'] == [first]
        restored = save([first], legacy, 1)
        assert restored['attachment_refs'][0]
        assert db.get_draft(legacy)['attachments'] == [first]
        save([], legacy, 2)
        assert db.get_draft(legacy)['attachments'] == []
        with db.conn() as c:
            assert c.execute('SELECT count(*) FROM draft_attachment_files').fetchone()[0] == 0


def main():
    with tempfile.TemporaryDirectory() as root, patch.object(config, 'DB_PATH', os.path.join(root, 'mail.db')):
        db.init_db()
        payload = DraftRequest(to_addr='person@example.com', mode='reply_all',
                               in_reply_to='<parent@example.com>', references='<root@example.com> <parent@example.com>',
                               attachments=[{'filename': 'example.txt', 'data_base64': 'SGVsbG8='}])
        draft_id = db.save_draft(payload.model_dump())
        for row in (db.get_draft(draft_id),):
            assert row['in_reply_to'] == payload.in_reply_to
            assert row['references'] == payload.references
            assert row['attachments'] == payload.attachments
        listed = db.list_drafts()[0]
        assert listed['in_reply_to'] == payload.in_reply_to
        assert listed['references'] == payload.references
        assert listed['attachments'] == [{'filename': 'example.txt'}]
        assert 'attachments_json' not in listed
        payload.subject = 'Updated subject'
        assert db.save_draft(payload.model_dump(), draft_id) == draft_id
        assert len(db.list_drafts()) == 1
        assert db.get_draft(draft_id)['references'] == payload.references
        db.init_db()  # Migration remains idempotent.
        check_attachment_reuse(root)
    print('Reply draft thread headers, update identity and attachment persistence passed')


if __name__ == '__main__':
    main()
