// List previews must stay local, conservative, and scoped to one account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const checkbox = {checked:false};
const env = vm.createContext({
  window:{}, document:{getElementById:()=>checkbox,body:{dataset:{mailListView:'cards'}}},
  fmtDate:()=>'', mailaiT:()=>null, getRiskLabel:score=>({class:score?'warn':'success'}),
  mailaiText:s=>s, esc:s=>String(s).replaceAll('<','&lt;').replaceAll('"','&quot;'),
  currentFilter:{}, specialMailbox:null, selectedMailIds:new Set(), mailSelectionExplicit:false,
  mailboxNavigationRevision:1, pendingUnifiedRead:null, selectedEmailId:null, selectedEmailAccountId:'',
});
for (const file of ['i18n-catalog.js','inbox-insights.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/web/static',file),'utf8'),env);
}
const {excerpt,preview,group,disclosure,senders} = env.window.mailaiInbox;
const body='请核对下周二的交付时间和验收人，周五前回复。';
assert.equal(excerpt(body).key,'周五前回复');
assert.equal(excerpt(body).rest,'核对下周二的交付时间和验收人');
assert.equal(excerpt('Please submit by Friday.').key,'by Friday');
for (const source of ['请在周五前提交。更正：本次提交已取消。','请在周五前回复。更正：改到下周一。','上周五已确认。',
  '上周五的会议纪要请查收。','Please reply by Friday. Correction: no response needed.']) {
  assert.equal(excerpt(source),null,source);
}
assert.equal(excerpt('请周三前回复。更正：请周五前回复。').key,'周五前');
assert.equal(excerpt('请周三前回复。\n> 已取消').key,'周三前');
const long='开头'+'正文'.repeat(8000)+'。请于3月4日提交发票。'+'附件'.repeat(9000)+'末尾更正';
const focus=env.window.mailaiInbox.referenceText(long);
assert(focus.startsWith('开头') && focus.includes('3月4日') && focus.endsWith('末尾更正') && focus.length<=24000);
assert.equal(env.window.mailaiInbox.referenceText(long.slice(0,21000)),long.slice(0,21000));
for (const source of ['请在周五前回复？','周三评审，周四交付。','周五的会议已取消。','无需在周五前回复。','已收到。\n> 请明天确认','Can you confirm today?', 'OK\nFrom: Bob\nPlease reply today.', 'x'.repeat(20000)+body]) {
  assert.equal(excerpt(source),null);
}
const row = {status:'inbox',score:0,verdict:'clean',snippet:body,thread_id:'<linked@test>',_account_id:'work'};
assert.match(preview(row),/周五前回复/);
assert.doesNotMatch(preview({...row,snippet:'请周五前提交<img src="x">。'}),/<img/);
for (const attrs of [{score:25},{pending_action:'delete'},{verdict:'suspicious'},{status:'trash'},
  {direction:'outgoing'},{arrival_kind:'history'},{is_local_archive:1},{recommended_status:'spam'}]) {
  assert.equal(preview({...row,...attrs}),'');
}
const messages = [1,2,3,4].map(id=>({...row,id,from_addr:id+'@test',from_name:'<name>'+id,
  attachments:id===4?[]:[{name:'list.csv'},...(id===2?[]:[{name:'delivery.csv'}])]}));
const newer={...row,id:28,snippet:'更正：已取消。',date:'2026-11-10T00:00:00Z'};
const prior={...row,id:29,date:'2026-11-01T00:00:00Z'};
group([prior,newer]);
assert.equal(preview(prior),'','A newer correction overrides an older high ID even with grouping off');
assert.match(preview({...prior,_account_id:'other'}),/周五前回复/);
group([prior,{...newer,verdict:'suspicious'}]);
assert.match(preview(prior),/周五前回复/);
const input=[...messages,{...row,id:1,_account_id:'home'}, {...row,id:5,verdict:'suspicious'},
  {...row,id:6,is_local_archive:1}, {...row,id:7,thread_id:null}];
assert.equal(group(input),input);
checkbox.checked=true;
let result=group(input);
assert.equal(result.length,5);
assert.equal(result[0]._linked.count,4);
assert.match(result[0]._linked.summary,/<name>2.*delivery.csv/);
assert.doesNotMatch(senders(result[0]._linked),/<name>/);
assert.match(disclosure(result[0]),/aria-expanded="false"/);
assert.equal(messages[0]._linked,undefined);
env.selectedEmailId=2;
assert(group(input).some(r=>r.id===2 && r._linked),'Keep the active reader in the group');
const interleaved=[{...messages[0], date:'2026-10-21'}, {...messages[1],thread_id:'<another>',id:7}, {...messages[1],date:'2026-09-17'}];
const anchored=group(interleaved);
assert.equal(anchored[0].id,2);
assert.equal(anchored[0]._linked.anchorDate,'2026-10-21');
assert.equal(anchored[1].id,7);
env.selectedMailIds.add(3);
assert.equal(group(input),input);
env.selectedMailIds.clear();
env.currentFilter.search='test';
assert.equal(group(input),input);
env.currentFilter.search='';
env.document.body.dataset.mailListView='table';
assert.equal(group(input),input);
console.log('PASS local cues, escaped content, archive and risk guards, grouped selection and account isolation');
