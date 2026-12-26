const i18nContext = require('./helpers/i18n.cjs');
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../app/web/static/productivity.js'),'utf8');
const start=code.indexOf('  window.mailaiProductivityQuery =');
const end=code.indexOf('  window.mailaiProductivityTags =',start);
const context={window:{},specialMailbox:'',mailboxNavigationRevision:1,owner:()=> 'a',updateWorkflowRows:()=>{},labels:{reply:'待回复'},state:{navigation:1,view:'reply',conversations:false,senders:new Map()}};
vm.createContext(i18nContext(context));vm.runInContext(code.slice(start,end),context);
const rows=[{id:1,_account_id:'a',thread_id:'thread',handle_state:'reply',priority:'低',from_addr:'vip@example.test'},{id:2,_account_id:'a',thread_id:'thread',handle_state:'done'},{id:1,_account_id:'b',thread_id:'thread',handle_state:'waiting',priority:'高'}];
assert.equal(context.window.mailaiProductivityFilter(rows).length,1);
assert.equal(context.window.mailaiProductivityTitle('所有收件箱'),'所有收件箱 · 待回复');
context.state.view='all';context.state.conversations=true;
const grouped=context.window.mailaiProductivityList(rows);
assert.equal(grouped.length,2,'Same thread IDs in separate accounts cannot merge');assert.equal(grouped[0]._conversationCount,2);
context.state.view='focus';context.state.senders.set('a:vip@example.test','focus');assert.equal(context.window.mailaiProductivityFilter(rows).length,2);
rows[0].focus_override='other';assert.equal(context.window.mailaiProductivityFilter(rows).length,1);
context.specialMailbox='drafts';assert.equal(context.window.mailaiProductivityFilter(rows).length,3);assert.equal(context.window.mailaiProductivityList(rows).length,3);
const app=fs.readFileSync(path.join(__dirname,'../app/web/static/app.js'),'utf8');
assert(app.indexOf('list = window.mailaiProductivityFilter')<app.indexOf('const riskRows ='),'Facets and counts must use the filtered rows');
assert(app.includes('send_at:payload.send_at')||app.includes("send_at:payload.send_at || ''"));
console.log('PASS productivity UI: filtered counts, account-scoped conversations, VIP overrides and special mailboxes');

// Run the real merge on two accounts sharing a message ID, with no network.
function workflowFixture(view='all'){
  const state={view,revision:0,workflow:new Map(),senders:new Map(),loadedAccounts:new Set()};
  const fixture={
    state,owner:()=>'a',unifiedMailbox:true,_systemConfig:{accounts:[{id:'a'},{id:'b'}]},
    allEmails:['a','b'].map(_account_id=>({_account_id,id:1,handle_state:'unhandled',snoozed_until:'',followup_at:'',focus_override:''})),
    specialMailbox:'',currentFilter:{search:''},selectedEmailDetail:null,renders:0,
    window:{mailaiMailboxStore:{supports:()=>true,rendered:()=>fixture.renders++}},
    api:async()=>({items:[],senders:[{address:'vip@example.test',choice:'focus'}]}),
  };
  vm.runInNewContext(code.slice(code.indexOf('  function updateWorkflowRows()'),start),fixture);
  return fixture;
}
async function checkStartupWorkflow(){
  const initial=workflowFixture();
  await initial.loadWorkflow();
  assert.equal(initial.renders,0,'matching startup data must not repaint the mailbox');
  assert.equal(initial.state.senders.get('a:vip@example.test'),'focus','sender rules must still be cached');

  const changed=workflowFixture();
  const reply={id:1,handle_state:'reply',snoozed_until:'',followup_at:'',focus_override:''};
  changed.api=async(_url,{accountId})=>({items:accountId==='b'?[reply]:[]});
  await changed.loadWorkflow();
  assert.equal(changed.renders,1,'a real startup change must reach the list');
  assert.deepEqual(changed.allEmails.map(row=>row.handle_state),['unhandled','reply']);
  changed.allEmails[1].handle_state='done';
  reply.handle_state='done';
  await changed.loadWorkflow();
  assert.equal(changed.renders,2,'later confirmations must repaint even after an optimistic row edit');

  const focused=workflowFixture('focus');
  await focused.loadWorkflow();
  assert.equal(focused.renders,1,'sender-only changes must refresh the focused view');

  const partial=workflowFixture();
  partial.allEmails[1].handle_state='reply';
  partial.console={warn(){}};
  partial.api=async(_url,{accountId})=>{
    if(accountId==='b')throw new Error('offline');
    return {items:[]};
  };
  await partial.loadWorkflow();
  assert.equal(partial.allEmails[1].handle_state,'reply','an unavailable account keeps its last known state');
  console.log('PASS workflow startup: unchanged list, changed rows, sender rules and partial responses');
}
checkStartupWorkflow().catch(error=>{console.error(error);process.exitCode=1;});
