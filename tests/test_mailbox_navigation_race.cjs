const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../app/web/static/app.js'), 'utf8');
const workspace = fs.readFileSync(path.join(__dirname, '../app/web/static/workspace.js'), 'utf8');
const onNavClick = source.slice(source.indexOf('async function onNavClick('), source.indexOf('function bindNavItems('));
let loads = 0;
let renders = 0;
let failures = 0;
let responses = [true];
const button = {
  dataset: {filter:'status', value:'inbox'},
  textContent:'收件箱 208',
  closest(selector) { return selector === '#folder-nav' ? {} : null; },
};
const context = vm.createContext(i18nContext({
  bulkOperationActive:false,
  selectedMailIds:new Set([1,2]), selectionAnchorId:1, bulkStackFocusId:2,
  mailSelectionExplicit:true, syncBulkSelectionVisuals(){},
  currentFilter:{status:'trash', days:9999, verdict:'', category:''},
  currentServerFolder:'', specialMailbox:'', unifiedMailbox:false,
  mailboxNavigationRevision:0,
  resetReadingPane(){}, beginMailboxTransition(){}, finishMailboxTransition(){},
  activeMailAccount(){return {id:'account'};}, selectedMailboxAccountId:'',
  loadData:async()=>{loads++;return responses.shift();},
  updateActiveNav(){}, applyFilters(){renders++;}, showMailboxLoadFailure(){failures++;},
  toast(){}, console,
}));
vm.runInContext(onNavClick, context);
vm.runInContext(source.slice(source.indexOf('function clearMailSelection()'),source.indexOf('function toggleMailSelection(')),context);
const click = () => context.onNavClick({target:{closest:selector=>selector === '.nav-item' ? button : null}, preventDefault(){}, stopPropagation(){}});

(async()=>{
  await click();
  assert.equal(loads, 1, 'returning from Trash must reload Inbox rows');
  assert.equal(context.currentFilter.status, 'inbox');
  assert.equal(context.selectedMailIds.size,0,'Switching single-account folders clears overlapping IDs');
  assert.equal(context.selectionAnchorId,null);
  assert.equal(context.bulkStackFocusId,null);
  assert.equal(failures, 0);

  context.currentFilter.status = 'trash';
  responses = [null, true];
  await click();
  assert.equal(loads, 3, 'a superseded load should be retried for the active navigation');
  assert.equal(failures, 0);

  context.currentFilter.status = 'trash';
  responses = [false];
  await click();
  assert.equal(failures, 1, 'a real failure must show retry instead of an empty mailbox');
  assert.equal(renders, 0, 'stale rows must not be filtered into the failed mailbox');

  let activeId = 'first';
  let releaseActivation;
  let reads = 0;
  const highlights = [];
  const prefetched = [];
  const other = {id:'other', credential_available:true};
  Object.assign(context, {
    unifiedMailbox:true, unifiedReaderRevision:0, mailboxActivationQueue:Promise.resolve(),
    allEmails:[{id:1,_account_id:'other'},{id:1,_account_id:'first'}],
    _systemConfig:{accounts:[other]},
    mailaiDetailCache:{prefetch:(id, owner)=>prefetched.push([id, owner])},
    activeMailAccount:()=>({id:activeId}),
    activateMailAccount:accountId=>new Promise(resolve=>{
      releaseActivation=()=>{activeId=accountId;resolve();};
    }),
    retainedUnreadReading:()=>null,
    pendingUnifiedRead:null, selectedEmailId:2, selectedEmailAccountId:'first',
    syncSelectedEmailVisual:(id, {accountId})=>highlights.push([id, accountId]),
    selectEmail:()=>{reads++;},
  });
  vm.runInContext(workspace.slice(workspace.indexOf('async function selectUnifiedEmail('),workspace.indexOf('let undoOperations')),context);
  const read = context.selectUnifiedEmail(1, 'other');
  assert.deepEqual(highlights, [[1,'other']], 'The clicked row must highlight before account activation starts');
  assert.deepEqual(prefetched,[[1,'other']], 'Start the scoped detail read without waiting for account activation');
  assert.equal(reads,0,'Prefetch must not display mail or mark it as read');
  while (!releaseActivation) await new Promise(resolve=>setImmediate(resolve));
  await click();
  const explicitSelection = context.mailboxActivationQueue.then(()=>{activeId='first';});
  releaseActivation();
  await Promise.all([read,explicitSelection]);
  assert.equal(reads,0,'A delayed aggregate reader cannot reopen a message after leaving the aggregate inbox');
  assert.equal(activeId,'first','Explicit account selection runs after any pending reader activation');
  context.unifiedMailbox = true;
  context.mailaiSystemMessage = String;
  let retry;
  context.taskNotice = (message, label, action) => {
    assert.match(message, /offline/);
    assert.equal(label, '重试');
    retry = action;
  };
  context.activateMailAccount = async()=>{throw new Error('offline');};
  other.credential_authorization_required = true;
  await context.selectUnifiedEmail(1,'other');
  assert.equal(prefetched.length,1,'Locked accounts cannot prefetch');
  assert.equal(typeof retry, 'function');
  assert.deepEqual(highlights.slice(-2), [[1,'other'],[2,'first']], 'A failed activation restores the open message');
  other.credential_authorization_required = false;

  // A second click may interrupt a slow scoped GET, never a preference POST.
  vm.runInContext(source.slice(source.indexOf('async function activateMailAccount('),source.indexOf('function beginMailboxTransition(')),context);
  const requests = [];
  let signal, rejectPreference;
  Object.assign(context, {
    AbortController, selectedEmailDetail:null,
    api(path, options) {
      requests.push(path);
      if (path === '/api/mail/send-capability') {
        assert.equal(options.accountId,'other');
        if (signal) return Promise.resolve({});
        signal = options.signal;
        return new Promise((_, reject) => signal.addEventListener('abort',()=>reject(new Error('aborted'))));
      }
      assert.equal(path,'/api/system/mail/preferred');
      assert.equal(JSON.parse(options.body).account_id,'other');
      assert.equal(options.signal,undefined);
      return new Promise((_, reject) => {rejectPreference = reject;});
    },
  });
  const checking = context.selectUnifiedEmail(1,'other');
  await new Promise(resolve=>setImmediate(resolve));
  const back = context.selectUnifiedEmail(1,'first');
  assert.ok(signal.aborted);
  await Promise.all([checking,back]);
  assert.deepEqual(requests,['/api/mail/send-capability']);
  assert.equal(reads,1);
  const saving = context.selectUnifiedEmail(1,'other');
  await new Promise(resolve=>setImmediate(resolve));
  const latest = context.selectUnifiedEmail(1,'first');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,1,'A second activation must wait for the outstanding preference response');
  rejectPreference(new Error('offline'));
  await Promise.all([saving,latest]);
  assert.equal(reads,2);
  assert.equal(activeId,'first');

  vm.runInContext(source.slice(source.indexOf('async function openAccountMailbox('),source.indexOf('async function openTrashMailbox(')),context);
  Object.assign(context, {
    unifiedMailbox:false, selectedMailboxAccountId:'first', renderSidebarAccounts(){},
    api(path, options) {
      assert.equal(path,'/api/mail/send-capability');
      if (signal) throw new Error('offline');
      signal = options.signal;
      return new Promise((_, reject) => signal.addEventListener('abort',()=>reject(new Error('aborted'))));
    },
  });
  signal = null;
  context.selectedMailIds = new Set([1,2]);
  context.selectionAnchorId = 1;
  context.bulkStackFocusId = 2;
  const sent = context.openAccountMailbox('other','sent');
  await new Promise(resolve=>setImmediate(resolve));
  const drafts = context.openAccountMailbox('other','drafts');
  assert.ok(signal.aborted);
  await assert.rejects(drafts,/offline/);
  await sent;
  assert.equal(context.selectedMailboxAccountId,'first','Failed rapid switches must restore the settled account');
  assert.equal(context.specialMailbox,'');
  assert.equal(context.currentFilter.status,'inbox');
  assert.deepEqual([...context.selectedMailIds],[1,2],'Rejected activation keeps the previous selection');
  assert.equal(context.selectionAnchorId,1);
  assert.equal(context.bulkStackFocusId,2);

  // Unlocking credentials is itself a preference write. The following
  // capability check may not be aborted by a newer navigation.
  other.credential_authorization_required = true;
  const unlock = [];
  context.loadSystemConfig = async()=>{other.credential_authorization_required = false;};
  context.api = async(path, options)=>{
    unlock.push(path);
    assert.equal(options.signal,undefined);
    if (path === '/api/mail/send-capability') throw new Error('offline');
  };
  await assert.rejects(context.activateMailAccount('other',{isCurrent:()=>!unlock.length}),/offline/);
  assert.deepEqual(unlock,['/api/system/mail/preferred','/api/mail/send-capability']);

  let scopeChanges = 0;
  Object.assign(context, {
    activeMailAccount:()=>context._systemConfig.accounts[0],
    window:{mailaiTaskActivity:{scopeChanged:()=>scopeChanges++}},
    document:{getElementById:()=>null},
  });
  vm.runInContext(workspace.slice(workspace.indexOf('function updateWorkspaceToolScope('),workspace.indexOf('let latestUndoAction')),context);
  context.updateWorkspaceToolScope();
  other.unread = 0;
  context.updateWorkspaceToolScope();
  assert.equal(scopeChanges,1,'Unread and highlight changes must not restart task polling');
  context._systemConfig.accounts = [{...other}];
  context.updateWorkspaceToolScope();
  assert.equal(scopeChanges,2,'Replacing the account configuration must refresh task state');
  console.log('Inbox navigation reload, scope changes and reader race handling passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
