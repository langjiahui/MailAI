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
const click = () => context.onNavClick({target:{closest:selector=>selector === '.nav-item' ? button : null}, preventDefault(){}, stopPropagation(){}});

(async()=>{
  await click();
  assert.equal(loads, 1, 'returning from Trash must reload Inbox rows');
  assert.equal(context.currentFilter.status, 'inbox');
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
  Object.assign(context, {
    unifiedMailbox:true, unifiedReaderRevision:0, mailboxActivationQueue:Promise.resolve(),
    allEmails:[{id:1,_account_id:'other'}],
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
  await context.selectUnifiedEmail(1,'other');
  assert.equal(typeof retry, 'function');
  assert.deepEqual(highlights.slice(-2), [[1,'other'],[2,'first']], 'A failed activation restores the open message');
  console.log('Inbox navigation reload, scope changes and reader race handling passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
