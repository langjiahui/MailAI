const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '../app/web/static');
const workspace = fs.readFileSync(path.join(root, 'workspace.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'workspace.css'), 'utf8');
const outboxSource = workspace.slice(workspace.indexOf('function outboxWarning('), workspace.indexOf('\nasync function refreshTaskCenter'));
const outboxCtx = {};
vm.createContext(i18nContext(outboxCtx)); vm.runInContext(outboxSource, outboxCtx);
assert.deepEqual(Array.from(outboxCtx.actionableOutboxRows([
  {token:'new-success',draft_id:1,status:'sent'}, {token:'old-failure',draft_id:1,status:'failed'},
  {token:'current-failure',draft_id:2,status:'failed'}, {token:'history',status:'canceled'},
])), [{token:'current-failure',draft_id:2,status:'failed'}]);
const source = workspace.slice(workspace.indexOf('function updateAssistantScopeControl()'), workspace.indexOf('function initializeAssistantPolish()'));
const classes = new Set(['assistant-visible']);
const scopeSummary = {setAttribute(name,value) { this[name] = value; }};
const nodes = {
  'assistant-scope': {value:'account'},
  'assistant-scope-label': {removeAttribute(name){delete this[name];}},
  'assistant-scope-clear': {classList:{toggle(name, value) { this.hidden = value; }}},
  'reading-content': {classList:{contains:() => true}},
  'assistant-panel': {style:{setProperty(){}}},
  'email-list': {scrollTop:250},
  'assistant-float': {setAttribute(name,value) { this[name] = value; }},
};
const ctx = {
  window: {},
  getComputedStyle:()=>({getPropertyValue:()=> '1'}), requestAnimationFrame:fn=>fn(),
  mailaiT:()=>null,
  document: {
    body:{classList:{contains:name => classes.has(name),toggle(name,value) { value ? classes.add(name) : classes.delete(name); }}},
    getElementById:id => nodes[id], querySelectorAll:() => [],
    querySelector:selector => selector === '#assistant-scope-picker summary' ? scopeSummary : selector === '.layout' ? {getClientRects:()=>[{}],getBoundingClientRect:()=>({top:100})} : {getBoundingClientRect:()=>({left:650,top:100,width:700,height:780})},
  },
  assistantPinnedScope:null, selectedEmailId:null, selectedEmailDetail:null,
  allEmails:[{id:7,subject:'合同确认'}], activeMailAccount:()=>({user:'work@example.test'}), innerWidth:1440, innerHeight:900,
};
vm.createContext(i18nContext(ctx)); vm.runInContext(source, ctx);
ctx.updateAssistantScopeControl(); assert.equal(nodes['assistant-scope-label'].textContent,'当前邮箱');
nodes['assistant-scope'].value='selected'; ctx.assistantPinnedScope=[7];
ctx.updateAssistantScopeControl(); assert.equal(nodes['assistant-scope-label'].textContent,'合同确认');
assert.equal(scopeSummary['aria-label'], '参考范围：合同确认，点击更改');
ctx.assistantPinnedScope=[7,8]; ctx.updateAssistantScopeControl(); assert.equal(nodes['assistant-scope-label'].textContent,'2 封指定邮件');
ctx.assistantPinnedScope=null; nodes['assistant-scope'].value='filtered'; ctx.updateAssistantScopeControl();
assert.equal(nodes['assistant-scope-label'].textContent,'当前列表 · 本邮箱');
ctx.updateAssistantPlacement(); assert.ok(classes.has('assistant-home')); assert.ok(!classes.has('assistant-docked'));
const priorStyle=ctx.getComputedStyle;
ctx.getComputedStyle=()=>({zoom:'0.92'});
for(const width of [960,1000,1024,1025]){
  ctx.innerWidth=width;ctx.updateAssistantPlacement();
  assert.equal(classes.has('assistant-home'),width>1024,'Empty reader visibility must follow the CSS breakpoint at small font sizes');
}
ctx.innerWidth=1440;ctx.getComputedStyle=priorStyle;
nodes['reading-content'].classList.contains=()=>false; ctx.updateAssistantPlacement(); assert.ok(!classes.has('assistant-home')); assert.ok(classes.has('assistant-split'));
nodes['email-list'].scrollTop=0;
ctx.innerWidth=1800; ctx.updateAssistantPlacement(); assert.ok(classes.has('assistant-docked')); assert.equal(nodes['email-list'].scrollTop,250);
ctx.innerWidth=760; ctx.updateAssistantPlacement(); assert.ok(classes.has('assistant-compact'));
assert.doesNotMatch(html, /id="assistant-reading-back"/, 'Assistant closes through its existing close button');
ctx.innerWidth=1800; ctx.getComputedStyle=()=>({getPropertyValue:()=> '1.5'}); ctx.updateAssistantPlacement(); assert.ok(classes.has('assistant-split'), 'Large fonts need the same readable split layout');
classes.add('assistant-floating'); ctx.updateAssistantPlacement(); assert.ok(!classes.has('assistant-docked'));
classes.delete('assistant-floating'); classes.delete('assistant-visible'); ctx.updateAssistantPlacement(); assert.ok(!classes.has('assistant-home'));
assert.equal((html.match(/id="assistant-float"/g)||[]).length,1);
assert.ok(html.indexOf('id="assistant-scope-picker"') > html.indexOf('id="assistant-messages"'));
assert.match(app,/assistantPinnedScope = \[\.\.\.explicitIds\]/);
const referenceSource = app.slice(app.indexOf('function assistantQuestionRequestsDocumentReply('), app.indexOf('\nasync function askAssistant('));
const referenceCtx = {};
vm.createContext(i18nContext(referenceCtx)); vm.runInContext(referenceSource, referenceCtx);
assert.equal(referenceCtx.assistantQuestionRequestsDocumentReply('填写附件回复邮件'), true);
assert.equal(referenceCtx.assistantQuestionRequestsDocumentReply('回复邮件时填写附件'), true);
for (const question of ['这个邮件说了什么', '总结这封邮件', '当前邮件安全吗', '正在看的邮件有什么重点', '它说了什么']) {
  assert.equal(referenceCtx.assistantQuestionReferencesOpenEmail(question), true, `Should bind the open email for: ${question}`);
}
for (const question of ['今天有什么邮件', '查找营销邮件', '这个邮箱有多少邮件']) {
  assert.equal(referenceCtx.assistantQuestionReferencesOpenEmail(question), false, `Should retain mailbox search for: ${question}`);
}
assert.match(app,/assistantQuestionReferencesOpenEmail\(question\)[\s\S]*assistantPinnedScope = \[selectedEmailId\][\s\S]*value = 'selected'/,
  'Deictic questions must pin the currently open email before the assistant request');
assert.match(app,/assistantPinnedScope = null;\s*document.getElementById\('assistant-scope'\).value = 'account'/);
assert.match(app,/aria-expanded="\$\{!collapsed\}"/);
assert.match(app,/data-account-manage/);
assert.doesNotMatch(css,/assistant-visible:not\(\.assistant-floating\) .layout/);
assert.match(workspace, /function actionableOutboxRows[\s\S]*seenDrafts[\s\S]*\['queued','sending','failed','unknown'\]\.includes\(row\.status\)/,
  'Task center should hide successful and canceled outbox history');
assert.match(workspace, /sync\.running \|\| sync\.canceled \|\| taskSyncNeedsAttention\(sync\)/,
  'Task center should show active, voluntarily paused or actionable sync jobs');
assert.match(workspace, /目前没有待处理事项[\s\S]*发送中和异常邮件会显示在这里/,
  'Task center should explain its empty state');
assert.match(workspace, /data-sync-retry[\s\S]*重新同步/,
  'Interrupted synchronization should offer a retry action');
assert.match(workspace, /setTimeout\(\(\) => refreshTaskCenter\(\{lightweight:true\}\), 2500\)/,
  'Only live tasks should enable bounded lightweight polling');
assert.match(workspace, /task-center-backdrop[\s\S]*event\.key === 'Escape'/,
  'Task drawer should support backdrop and keyboard dismissal');
assert.match(css, /@media\(max-width:600px\)\{\.task-center\{inset:8px/,
  'Task drawer should remain usable on small screens');
console.log('Workspace polish: scope labels, account isolation reset, responsive placement and navigation controls passed');

const focused=[];
const originalQuery=ctx.document.querySelector;
ctx.document.querySelector=selector => selector==='#email-list .email-item.selected' ? {focus:options=>focused.push(['list',options.preventScroll])} : selector==='.reading-pane' ? {focus:options=>focused.push(['reading',options.preventScroll])} : originalQuery(selector);
(async () => {
  let finish;
  ctx.closeAssistant=()=>new Promise(resolve=>{
    finish=()=>{
      classes.delete('assistant-visible');
      classes.delete('assistant-split');
      resolve(true);
    };
  });
  classes.add('assistant-split');
  const closing=ctx.returnToMailFromAssistant();
  assert.deepEqual(focused,[],'Focus waits for the mail list to reappear');
  finish();
  await closing;
  ctx.closeAssistant=()=>true;
  await ctx.returnToMailFromAssistant();
  assert.deepEqual(focused,[['list',true],['reading',true]],'Returning from assistant restores keyboard focus without scrolling');
})().catch(error=>{console.error(error);process.exitCode=1;});
