const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(require('node:path').join(__dirname,'../app/web/static/app.js'),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));
const node = () => ({value:'',innerHTML:'',dataset:{},querySelector(){return null;},setAttribute(){},removeAttribute(){},
  classList:{add(){},remove(){},toggle(){},contains(){return true;}}});

async function preflightCase(change) {
  let resolve;
  const waiting = new Promise(done=>{resolve=done;});
  const nodes = new Map();
  const card = node();
  const getElementById = id => {
    if (!nodes.has(id)) {
      const element = {...node(), id, dispatchEvent(event) { this.lastEvent = event.type; }};
      if (id === 'compose-modal') element.querySelector = selector => selector === '.compose-card' ? card : null;
      nodes.set(id, element);
    }
    return nodes.get(id);
  };
  const draft = {to_addr:'old@example.test',cc_addr:'',bcc_addr:'',subject:'original',body_html:'<p>original</p>',mode:'compose',attachments:[]};
  const context = vm.createContext(i18nContext({JSON,Error,Event,AbortController,setTimeout,clearTimeout,draftSession:{},composeAccountId:'a',composeAttachments:[],composeContext:{mode:'compose'},
    draftPayload:()=>({...draft}),composeMessageText:()=> 'original',
    document:{body:{classList:{contains:()=>true}},getElementById},
    api:async (url, options)=>{assert.equal(options.accountId,'a');await waiting;return {issues:[],recipients:{to_addr:'normalized@example.test',cc_addr:'',bcc_addr:''}};},
    esc:String,toggleComposeAiPanel(){}}));
  vm.runInContext(source.slice(source.indexOf('function setComposeExtension('),source.indexOf('function openComposePreview(')),context);
  vm.runInContext(source.slice(source.indexOf('async function runMailPreflight('),source.indexOf('function clearComposePreflight(')),context);
  const pending = context.runMailPreflight({...draft});
  change?.(draft,context);
  resolve();
  if (change) {
    await assert.rejects(pending,/发生了变化/);
    assert.equal(nodes.size,0,'Stale result must not write fields or open a risk dialog');
  } else {
    await pending;assert.equal(nodes.get('compose-to').value,'normalized@example.test');
    assert.equal(nodes.get('compose-to').lastEvent,'change','Normalized recipients must refresh the picker and address chips');
    assert.equal(nodes.get('compose-cc').lastEvent,undefined,'Untouched fields should not emit changes');
    assert.equal(card.inert,false,'An unblocked preflight keeps the draft editable');
    assert.equal(nodes.get('compose-ai-panel').inert,false);
  }
}

async function preflightTimeout() {
  let cleared = false;
  const context = vm.createContext(i18nContext({JSON,Error,AbortController,draftSession:{},composeAccountId:'a',
    composeAttachments:[],composeContext:{mode:'compose'},composePreflightFingerprint:()=> 'same',
    composeMessageText:()=> 'body',
    setTimeout(callback, ms){assert.equal(ms,15000);return setImmediate(callback);},
    clearTimeout(timer){cleared=true;clearImmediate(timer);},
    api:async(path, options)=>{assert.equal(path,'/api/mail/preflight');return new Promise((resolve,reject)=>{
      options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});
    });}}));
  const start=source.indexOf('async function runMailPreflight(');
  vm.runInContext(source.slice(start,source.indexOf('function clearComposePreflight(',start)),context);
  await assert.rejects(context.runMailPreflight({}),/安全检查超时，邮件尚未发送/);
  assert.ok(cleared,'Timed-out preflight must release its timer');
}

async function contactSuggestionRace() {
  const requests = [];
  const rendered = [];
  const context = vm.createContext(i18nContext({
    contactSuggestionRevision:0, contactInput:null, composeAccountId:'account-a',
    activeMailAccount:()=>({id:'account-a'}),
    currentContactToken:input=>input.value,
    renderContactSuggestions:items=>rendered.push(items),
    hideContactSuggestions(){},
    encodeURIComponent,
    api:(url, options)=>new Promise(resolve=>requests.push({url, options, resolve})),
  }));
  const start = source.indexOf('async function loadContactSuggestions(');
  const end = source.indexOf('function chooseContact(', start);
  vm.runInContext(source.slice(start, end), context);
  const input = {value:'旧查询'};
  const oldRequest = context.loadContactSuggestions(input);
  input.value = '新查询';
  const newRequest = context.loadContactSuggestions(input);
  assert.equal(requests[0].options.accountId, 'account-a');
  requests[1].resolve([{email:'new@example.test'}]);
  await newRequest;
  requests[0].resolve([{email:'old@example.test'}]);
  await oldRequest;
  assert.deepEqual(rendered, [[{email:'new@example.test'}]], 'Late contact suggestions must not replace the current query');
}

function loadReadingContext(context) {
  context.directMailLookup = null;
  context.refreshMailboxAccountSummaries = async () => {};
  const listView = fs.readFileSync(require('node:path').join(__dirname,'../app/web/static/mail-list-view.js'),'utf8');
  vm.runInContext(listView.slice(0,listView.indexOf('function syncBulkSelectionVisuals(')),context);
  vm.runInContext(source.slice(source.indexOf('function readSyncKey('),source.indexOf('function categoryIcon(')),context);
}

async function readingRace() {
  let resolve;
  const waiting = new Promise(done=>{resolve=done;});
  let active = 'a';
  const other = {id:1,is_read:0};
  let readPosts = 0;
  const context = vm.createContext(i18nContext({window:{},skeletonRows:()=>'',readingTransition:null,removeSecurityFlyout(){},matchMedia:()=>({matches:true}),readingLoadRevision:0,readingLoadController:null,readSyncQueue:[],readSyncRunning:false,readSyncSequence:0,readSyncJobs:new Map(),
    selectedEmailId:null,selectedEmailAccountId:'',selectedEmailDetail:null,AbortController,setTimeout,clearTimeout,
    allEmails:[],searchResults:null,currentFilter:{unread:false},unifiedMailbox:false,CSS:{escape:String},activeMailAccount:()=>({id:active}),toast(){},
    document:{getElementById:node,querySelector:node},syncSelectedEmailVisual(){},renderReadingPane(){},startReadingFlight(){},esc:String,
    api:async(url, options)=>{
      assert.equal(options.accountId,'a');
      if(options.method==='POST'){readPosts++;await waiting;return {ok:true};}
      return {id:1,is_read:0};
    }}));
  loadReadingContext(context);
  await context.selectEmail(1);
  await context.selectEmail(1);
  await tick();
  assert.equal(readPosts,1,'Repeated opens must share one in-flight read-state write');
  assert.equal(context.selectedEmailDetail.is_read,1,'A repeated open must retain the optimistic read state');
  active='b';context.allEmails=[other];resolve();await tick();
  assert.equal(other.is_read,0,'Account A read completion must not mark same ID in B as read');
}

async function readingAbort() {
  const nodes = new Map();
  const getNode = id => { if(!nodes.has(id)) nodes.set(id,node()); return nodes.get(id); };
  const context = vm.createContext(i18nContext({window:{},skeletonRows:()=>'',readingTransition:null,removeSecurityFlyout(){},matchMedia:()=>({matches:true}),readingLoadRevision:0,readingLoadController:null,readSyncQueue:[],readSyncRunning:false,
    readSyncSequence:0,readSyncJobs:new Map(),selectedEmailId:null,selectedEmailAccountId:'',selectedEmailDetail:null,
    AbortController,setTimeout,clearTimeout,allEmails:[],searchResults:null,currentFilter:{unread:false},unifiedMailbox:false,CSS:{escape:String},
    activeMailAccount:()=>({id:'a'}),toast(){},esc:String,syncSelectedEmailVisual(){},renderReadingPane(){},startReadingFlight(){},
    document:{getElementById:getNode,querySelector:()=>node()},
    api:(url, options)=>{
      if(url.endsWith('/1')) return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>{
        const error = new Error('Fetch is aborted'); error.name='AbortError'; reject(error);
      },{once:true}));
      return Promise.resolve({id:2,is_read:1});
    }}));
  loadReadingContext(context);
  const stale = context.selectEmail(1);
  await tick();
  await context.selectEmail(2);
  await stale;
  assert.equal(context.selectedEmailId,2,'Latest click must remain selected after aborting the stale detail request');
  assert.doesNotMatch(getNode('reading-content').innerHTML, /Fetch is aborted/,'Expected request cancellation must stay silent');
}

async function rapidReadingMarksEveryClick() {
  let activeRequest;
  const posts = [];
  let sidebarRenders = 0;
  const rows = [1, 2, 3, 4, 5].map(id => ({id, status:'inbox', is_read:0}));
  const context = vm.createContext(i18nContext({window:{},skeletonRows:()=>'',readingTransition:null,removeSecurityFlyout(){},matchMedia:()=>({matches:true}),readingLoadRevision:0,readingLoadController:null,readSyncQueue:[],readSyncRunning:false,
    readSyncSequence:0,readSyncJobs:new Map(),selectedEmailId:null,selectedEmailAccountId:'',selectedEmailDetail:null,
    AbortController,setTimeout,clearTimeout,allEmails:rows,searchResults:null,currentFilter:{unread:false},unifiedMailbox:false,CSS:{escape:String},
    _systemConfig:{accounts:[{id:'a',active:true,unread:5}]},renderSidebarAccounts(){sidebarRenders++;},
    activeMailAccount:()=>({id:'a'}),toast(){},esc:String,syncSelectedEmailVisual(){},renderReadingPane(){},startReadingFlight(){},
    document:{getElementById:node,querySelector:()=>node()},
    api:(url, options)=>{
      if (options.method === 'POST') { posts.push(Number(url.match(/emails\/(\d+)/)[1])); return Promise.resolve({ok:true}); }
      return new Promise((resolve,reject)=>{
        activeRequest = {resolve,reject};
        options.signal.addEventListener('abort',()=>{const error=Error('aborted');error.name='AbortError';reject(error);},{once:true});
      });
    }}));
  loadReadingContext(context);
  const selections = [];
  for (const row of rows) { selections.push(context.selectEmail(row.id)); await tick(); }
  await tick();
  assert.deepEqual([...posts].sort((a,b)=>a-b), [1,2,3,4,5], 'Every rapid click must queue a read before detail cancellation');
  assert.ok(rows.every(row=>row.is_read===1), 'Every clicked row must become read immediately');
  assert.equal(context._systemConfig.accounts[0].unread, 0, 'Account unread badge must update optimistically');
  assert.equal(sidebarRenders, 5, 'Each changed row must refresh the visible account badge');
  activeRequest.resolve({id:5,is_read:1});
  await Promise.all(selections);
}

async function queuedSendCase(accepted) {
  const editor={...node(),contains:()=>false};
  let release,ack=0,errors=0,closed=0;
  const ctx=vm.createContext(i18nContext({
    mailaiReplyGuard:{blocked:()=>false},document:{getElementById:()=>editor},
    draftSession:{id:42,accountId:'fixture',pending:Promise.resolve(),revision:1},
    composePreflightFingerprint:()=>1,saveCurrentDraft:()=>Promise.resolve(),
    clearDraftSaveTimers(){},setLoading(){},crypto:{randomUUID:()=>'test'},
    clearComposePreflight(){},hideCompose(){closed++;},activeMailAccount:()=>({id:'fixture'}),
    showQueuedMail:()=>ack++,toast:()=>errors++,mailaiSystemMessage:m=>m,
    refreshSentMailboxView:()=>new Promise(()=>{}),
    api:async path=>{
      assert.equal(path,'/api/mail/outbox');
      await new Promise(resolve=>{release=resolve;});
      if(!accepted)throw Error('Not queued');
      return {status:'queued',token:'test'};
    }
  }));
  vm.runInContext(source.slice(source.indexOf('async function submitComposeMail('),
    source.indexOf("document.getElementById('btn-send-mail').addEventListener(")),ctx);
  const result=ctx.submitComposeMail({subject:'test'});
  await tick();
  assert.equal(editor.inert,true);
  assert.equal(await ctx.submitComposeMail({subject:'duplicate'}),false);
  release();
  await tick();
  assert.equal(ack,Number(accepted),'Undo must be available independently of list refresh');
  assert.equal(errors,Number(!accepted));
  assert.equal(closed,Number(accepted));
  assert.equal(editor.inert,false);
  assert.equal(await result,accepted);
}

async function specialSelectionCase(kind) {
  const rows=[{id:1},{id:2}];
  const pending=[],applied=[];
  const ctx=vm.createContext(i18nContext({
    AbortController,specialMailbox:kind,currentFilter:{},sentMessages:rows,savedDrafts:rows,
    readingLoadRevision:0,readingTransition:null,readingLoadController:null,mailboxNavigationRevision:1,
    activeMailAccount:()=>({id:'fixture'}),api:()=>new Promise(resolve=>pending.push(resolve)),
    syncSelectedEmailVisual:id=>applied.push(id)
  }));
  const source = fs.readFileSync(require('node:path').join(__dirname,'../app/web/static/special-mail-reading.js'),'utf8');
  const start=source.indexOf('async function selectSpecialMessage(');
  vm.runInContext(source.slice(start,source.indexOf('  const readingPane =',start))+'}',ctx);
  const first=ctx.selectSpecialMessage(1),second=ctx.selectSpecialMessage(2);
  pending[1](rows[1]);await second;
  pending[0](rows[0]);await first;
  assert.deepEqual(applied,[2],'The last click owns the reading pane');
}

(async()=>{
  await queuedSendCase(true);
  await queuedSendCase(false);
  await specialSelectionCase('drafts');
  await specialSelectionCase('sent');
  await preflightCase();
  await preflightCase(draft=>{draft.to_addr='updated@example.test';});
  await preflightCase(draft=>{draft.subject='edited';});
  await preflightCase(draft=>{draft.body_html='<p>new message</p>';});
  await preflightCase((draft,context)=>{context.composeAccountId='b';});
  await preflightCase((draft,context)=>{context.draftSession={};});
  await preflightTimeout();
  await contactSuggestionRace();
  await readingRace();
  await readingAbort();
  await rapidReadingMarksEveryClick();
  console.log('Async UI safety: immutable preflight, account/session changes and late read completion passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
