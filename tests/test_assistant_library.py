"""Offline test for search, independent copies, reference resolution and recovery."""
import asyncio
import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_library as lib, db, assistant_continuity, native_documents
from app.agent import script_runner
from app.account_context import use
from app.web.routes import assistant
from app.web.schemas import AssistantRequest
from fastapi import HTTPException


def exercise():
    cid = db.create_assistant_conversation('旧记录')
    user = db.add_assistant_message(cid, 'user', '采购 %_ABC')
    mid = db.add_assistant_message(cid, 'assistant', '摘要\n' * 500 + '重要条款\n含税价格',
                                   harness_meta={'tool_steps':[dict(title='不应搜到')], 'document_plan':{'title':'私有计划'}})
    outputs = script_runner.store_documents([('审核清单', 'txt', '交付期限\n周四'.encode())])
    file_mid = db.add_assistant_message(cid, 'assistant', '文件已生成',
                                        harness_meta={'artifacts':[dict(kind='skill_files',files=outputs)]})
    with db.conn() as c:
        c.execute("UPDATE assistant_conversations SET updated_at='2020-01-01' WHERE id=?", (cid,))
    for i in range(65):
        other = db.create_assistant_conversation('新记录')
        db.add_assistant_message(other, 'user', '批量测试')
    assert not any(item['id']==cid for item in db.list_assistant_conversations())
    assert lib.search('%_abc')['items'][0]['mid'] == user
    assert lib.search('重要条款')['items'][0]['mid'] == mid
    assert lib.search('审核清单','files')['items'][0]['mid'] == file_mid
    assert not lib.search('不应搜到')['items'] and not lib.search('私有计划')['items']
    assert len(lib.search('旧记录')['items']) == 1
    assert lib.search('批量测试', offset=30)['more']
    assert len(lib.search('批量测试', offset=60)['items']) == 5
    star = lib.save_message('favorite', mid)
    assert not lib.save_message('favorite', mid)['created']
    kept = lib.save_message('library', mid)['id']
    assert lib.set_project(kept, '项目甲')
    assert lib.search('项目甲')['items'][0]['id'] == kept
    oid = outputs[0]['id']
    try:
        lib.save_message('library', user, oid)
        raise AssertionError('file must belong to message')
    except ValueError:
        pass
    file_id = lib.save_message('library', file_mid, oid)['id']
    receipt_mid = db.add_assistant_message(cid, 'assistant', '脚本已确认',
        harness_meta={'artifacts':[dict(kind='script_approval',id='approved')]})
    with db.conn() as c:
        c.execute("""INSERT INTO skill_script_approvals
                  (id,name,digest,script,args,email_ids,state,created,evidence)
                  VALUES ('approved','demo','demo','hidden.sh','[]','[]','done','',?)""",
                  (json.dumps(dict(outputs=[oid])),))
    assert {r['mid'] for r in lib.search('审核清单','files')['items'] if r['kind']=='files'} == {file_mid,receipt_mid}
    assert not lib.search('hidden.sh')['items']
    with db.conn() as c:
        c.execute('DELETE FROM skill_script_outputs')
    assert lib.download(file_id)[2].decode().endswith('周四')
    files = [r for r in lib.search('审核清单','files')['items'] if r['kind']=='files']
    assert len(files)==1 and files[0]['expired']
    assert assistant.api_assistant_conversation(cid)['messages'][2]['artifacts'][0]['files'][0]['expired']
    assert '周四' in lib.detail(file_id)['content']
    extra = lib.import_file('清单.txt', '交付期限\n周三'.encode())['id']
    long_file = lib.import_file('长文件.txt', ('正文' * 9000 + '结尾的重要证据').encode())['id']
    assert lib.search('结尾的重要证据', 'library')['items'][0]['id'] == long_file
    diff = lib.compare(file_id, extra)
    assert diff['added'] == diff['removed'] == 1
    assert '+周三' in diff['lines'] and '-周四' in diff['lines']
    refs = [dict(source='message', id=user),dict(source='item',id=file_id)]
    request = AssistantRequest(question='整理这两份资料生成 Word',library_refs=refs)
    assert [item['text'] for item in lib.materials(request.library_refs)] == ['采购 %_ABC','交付期限\n周四']
    with patch.object(native_documents.client,'available',return_value=True), \
         patch.object(native_documents.documents,'_answer', return_value=json.dumps(
             dict(title='项目甲',sections=[dict(heading='交付',paragraphs=['周四'])]))) as model:
        response = assistant.api_assistant_ask_stream(request)
        async def read():
            return [json.loads(line) async for line in response.body_iterator]
        events = asyncio.run(read())
        assert events[-1]['type']=='done' and any(e['type']=='artifact' for e in events), events
        assert len([e for e in events if e['type']=='plan'])==4
        prompt = str(model.call_args.args[0])
        assert '周四' in prompt and '采购 %_ABC' in prompt and '重要条款' not in prompt
    fresh = db.create_assistant_conversation('测试恢复')
    qid = db.add_assistant_message(fresh, 'user','生成 Word')
    assistant_continuity.Checkpoint(fresh, qid, request)
    checkpoint = assistant_continuity.checkpoints()[0]
    assert not checkpoint['changed'] and len(checkpoint['library_refs'])==2
    assert db.delete_assistant_conversation(cid)
    assert assistant_continuity.checkpoints()[0]['changed']
    assert not lib.detail(kept)['mid'] and '重要条款' in lib.detail(kept)['content']
    assert lib.remove(star['id']) and not lib.detail(star['id']) and lib.detail(kept)
    try:
        assistant.api_assistant_ask(request)
        raise AssertionError('missing reference must block the request')
    except HTTPException as exc:
        assert exc.status_code == 400


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as directory:
        for account in ['one','two']:
            with use(dict(ACCOUNT_ID=account, DB_PATH=str(Path(directory)/(account+'.db')), IMAP_USER=account+'@example.test')):
                db.init_db()
                if account=='one':
                    exercise()
                else:
                    assert not lib.search()['items'] and not lib.detail(1)
    print('PASS mailbox search, independent copies, project, file comparison, multi-reference and recovery')
