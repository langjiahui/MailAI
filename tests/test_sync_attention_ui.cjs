const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const src = fs.readFileSync('app/web/static/app.js', 'utf8');
function extract(start, end) { return src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start))); }
const elements = new Map();
function fakeElement() {
  const classes = new Set();
  return {children:[], get firstChild(){return this.children[0];},
    appendChild(child){if(child.parent)child.parent.children.splice(child.parent.children.indexOf(child),1);this.children.push(child);child.parent=this;},
    querySelector(){return null;},
    classList:{add(value){classes.add(value);},remove(value){classes.delete(value);},toggle(value, hide){hide?classes.add(value):classes.delete(value);},contains(value){return classes.has(value);}},
    textContent:'',innerHTML:''};
}
function element(id) {
  if (!elements.has(id)) elements.set(id, fakeElement());
  return elements.get(id);
}
const context = vm.createContext(i18nContext({Number, JSON, console, setTimeout:()=>0, clearTimeout(){},
  document:{getElementById:element,createElement:fakeElement}, activeMailAccount:()=>({id:'a'}), toast(){},
  localStorage:{getItem(){return null;}}, esc:value=>String(value).replaceAll('<','&lt;'), _systemConfig:{accounts:[]},
  assistantAlerts:null, assistantController:null, assistantNoticeKey:'', assistantAlertTimer:0,
  assistantAlertContextIds:[], assistantPinnedScope:null, assistantScopeKey:'',
  resetAssistantConversation(options){
    assert.equal(options.focus,false,'Automatic cleanup must not steal keyboard focus');
    context.assistantController?.abort(); context.assistantController=null;
    context.assistantAlertContextIds=[]; element('assistant-messages').children=[];
  },
  setAssistantState:s=>context.petState=s}));
vm.runInContext(extract('let assistantAlertRevision = 0;', '\nfunction analyzeNewAssistantAlerts'), context);
vm.runInContext(extract('async function markAssistantAlertsSeen()', '\nfunction closeAssistant'), context);
vm.runInContext(extract('function accountSyncLabel', '\nfunction mergeAccountSyncState'), context);
assert.equal(context.assistantNotificationState({level:'danger', alert_level:'calm', new_risk_count:0}), 'calm');
assert.equal(context.assistantNotificationState({alert_level:'warn', new_risk_count:1}), 'warn');
assert.equal(context.accountSyncLabel({credential_available:true, sync_status:'interrupted'}), '上次同步中断');
assert.equal(context.accountSyncLabel({credential_available:true, sync_status:'running', sync_operation:'poll'}), '正在检查新邮件');
assert.equal(context.accountSyncLabel({credential_available:true, sync_status:'running', sync_operation:'fetch_all', sync_total:12, sync_processed:3}), '初始化 3/12');
assert.equal(context.accountSyncLabel({credential_available:true, sync_status:'running', sync_quiet_seconds:100}), '等待服务器响应…');
assert.equal(context.accountSyncLabel({credential_available:true, sync_status:'completed', user:'a@example.test'}), '');
assert.match(src, /mergeAccountSyncState\(accountId, st\)/, 'Active-account polling should reuse its response for account status');
assert.match(src, /mailaiTaskActivity\?\.setSync\(accountId, st\)/, 'Active-account progress should reach the quiet task indicator');
assert.match(src, /sidebar-account-identity[\s\S]{0,400}account\.user\.split\('@'\)\[1\][\s\S]{0,500}account-sync-state/,
  'Account domain must remain stable while per-account progress uses a separate badge');
(async () => {
  let resolveOld;
  context.api = () => new Promise(r=>resolveOld=r);
  const old = context.loadAssistantAlerts();
  context.api = async () => ({level:'danger',alert_level:'calm',new_risk_count:0});
  await context.loadAssistantAlerts();
  resolveOld({level:'danger',alert_level:'danger',new_risk_count:1});
  await old;
  assert.equal(context.petState,'calm','Older poll must not restore a dismissed alert');
  context.assistantAlerts = {alert_level:'danger',new_risk_count:1,new_items:[{id:8}]};
  context.petState = 'danger';
  context.api = async () => {throw Error('offline');};
  await context.markAssistantAlertsSeen();
  assert.equal(context.petState,'danger','Failed acknowledgment must retain notification');
  context.api = async (url, options) => {
    assert.equal(options.accountId,'a');
    if (url.endsWith('/seen')) {assert.deepEqual(JSON.parse(options.body).ids,[8]);return {};}
    return {level:'danger',alert_level:'calm',new_risk_count:0};
  };
  await context.markAssistantAlertsSeen();
  assert.equal(context.petState,'calm');
  context.api = async () => ({alert_level:'calm',new_risk_count:0,latest_mail_id:11,recent_mail_items:[{id:11}],pending_risk_ids:[]});
  await context.loadAssistantAlerts();
  assert.equal(element('assistant-nudge').textContent,'收到 1 封新邮件');
  assert.equal(element('assistant-nudge').classList.contains('hidden'),false);
  await context.loadAssistantAlerts();
  assert.equal(element('assistant-nudge').classList.contains('hidden'),false,'A second refresh must not immediately hide the arrival hint');
  let aborted=false;
  context.assistantController={abort(){aborted=true;}};
  context.assistantAlertContextIds=[8];
  const analysis=fakeElement();analysis.textContent='previous risk analysis';
  element('assistant-messages').appendChild(analysis);
  context.reconcileAssistantRiskAnalysis([8]);
  assert.equal(aborted,false,'Seen is not the same as handled');
  context.reconcileAssistantRiskAnalysis([]);
  assert.equal(aborted,true,'A late stream must not restore handled-risk advice');
  const history=element('assistant-messages').firstChild;
  assert.equal(history.children[0].textContent,'相关邮件已处理 · 查看历史分析');
  assert.equal(history.children[1],analysis,'Keep the analysis available without leaving it expanded');
  assert.equal(context.assistantPinnedScope,null);

  const refresh = vm.createContext(i18nContext({document:{getElementById:()=>({}),querySelector:()=>null},Date,
    mailboxRefreshInFlight:false,mailboxNavigationRevision:0,mailboxRevisionToken:'old',mailboxConfigCheckedAt:Date.now(),
    mailReadMutationSeq:0,readSyncJobs:new Map(),localReadMutations:new Map(),
    sidebarRequest:0,sidebarApplied:new Map(),
    api:async()=>({revision:'new'}),loadData:async()=>false}));
  const store = fs.readFileSync('app/web/static/mailbox-store.js', 'utf8');
  vm.runInContext(store.slice(store.indexOf('function preserveSidebarUnreadCounts(')), refresh);
  vm.runInContext(extract('async function refreshMailboxIfChanged(', '\nfunction startMailboxAutoRefresh'),refresh);
  await refresh.refreshMailboxIfChanged();
  assert.equal(refresh.mailboxRevisionToken,'old','Failed list loading must be retried on the next heartbeat');
  refresh.loadData=async()=>true;
  let sidebarRenders=0;
  refresh._systemConfig={accounts:[{id:'work',unread:0}]};
  refresh.activeMailAccount=()=>({id:'work'});
  refresh.renderSidebarAccounts=()=>sidebarRenders++;
  refresh.api=async path=>path==='/api/system/config' ? {accounts:[{id:'work',unread:3}]} : {revision:'new'};
  await refresh.refreshMailboxIfChanged();
  assert.equal(refresh.mailboxRevisionToken,'new');
  assert.equal(refresh._systemConfig.accounts[0].unread,3,'New mail refreshes badges without waiting one minute');
  assert.equal(sidebarRenders,1);

  refresh._systemConfig.accounts[0].unread = 2;
  refresh._systemConfig.accounts.push({id:'personal', unread:4});
  refresh.readSyncJobs.set('work:17', {accountId:'work'});
  let finishConfig;
  refresh.api = () => new Promise(resolve => { finishConfig = resolve; });
  const pendingRefresh = refresh.refreshMailboxAccountSummaries();
  refresh.readSyncJobs.clear();
  finishConfig({accounts:[{id:'work', unread:3}, {id:'personal', unread:5}]});
  await pendingRefresh;
  assert.equal(refresh._systemConfig.accounts[0].unread, 2, 'A config request started during a read write preserves its optimistic count');
  assert.equal(refresh._systemConfig.accounts[1].unread, 5, 'The same response still updates accounts without pending writes');
  const older = refresh.refreshMailboxAccountSummaries();
  const fresh = refresh.beginSidebarSnapshot();
  refresh.applyInboxCounts({inbox_by_account:{dbKey:{inbox:10,unread:0}}}, {owner:'work',query:{}}, fresh);
  finishConfig({accounts:[{id:'work',inbox:13,unread:3}, {id:'personal',inbox:6,unread:6}]});
  await older;
  assert.equal(refresh._systemConfig.accounts[0].unread, 0, 'An old config must not undo a deletion');
  assert.equal(refresh._systemConfig.accounts[0].inbox, 10);
  assert.equal(refresh._systemConfig.accounts[1].unread, 6);
  const pendingList = refresh.beginSidebarSnapshot();
  refresh.localReadMutations.set('personal:1', {seq:++refresh.mailReadMutationSeq,accountId:'personal'});
  refresh.applyInboxCounts({inbox_by_account:{work:{inbox:12,unread:2},personal:{inbox:7,unread:7}}},
    {query:{unified:true}}, pendingList);
  assert.equal(refresh._systemConfig.accounts[0].unread, 2);
  assert.equal(refresh._systemConfig.accounts[1].unread, 6, 'Protect local reads made in flight');
  console.log('Sidebar labels, notification rendering, stale polls and acknowledgment passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
