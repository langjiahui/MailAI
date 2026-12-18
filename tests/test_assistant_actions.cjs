const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const appSource = fs.readFileSync('app/web/static/app.js', 'utf8');
const actionSource = fs.readFileSync('app/web/static/assistant-actions.js', 'utf8');
const styleSource = fs.readFileSync('app/web/static/style.css', 'utf8');
const themeSource = fs.readFileSync('app/web/static/theme.css', 'utf8');

// 卡片渲染函数存在且走确认后才执行的协议
assert.match(actionSource, /function renderAssistantActionCard\(bubble, action, account\)/);
assert.match(actionSource, /\/api\/assistant\/actions\/execute/);
assert.match(actionSource, /data-action-confirm/);
assert.match(actionSource, /data-action-dismiss/);
// 流式协议接 action 事件
assert.match(appSource, /event\.type === 'action'/);
// 三类结果的反馈文案
for (const type of ['create_todo', 'mark_read', 'draft_reply']) {
  assert.ok(actionSource.includes(`action.type === '${type}'`), `missing ${type} feedback`);
}

// 函数行为：卡片挂载到气泡、确认按钮触发提交
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const listeners = {};
const appended = [];
const bubble = { appendChild: node => appended.push(node) };
const confirmButton = { addEventListener: (kind, fn) => { listeners.confirm = fn; }, disabled: false };
const dismissButton = { addEventListener: (kind, fn) => { listeners.dismiss = fn; } };
const card = {
  className: '',
  innerHTML: '',
  querySelector: selector => selector.includes('confirm') ? confirmButton : dismissButton,
};
const ctx = vm.createContext(i18nContext({
  esc, document: { createElement: () => card },
}));
vm.runInContext(actionSource, ctx);

ctx.renderAssistantActionCard(bubble, {type:'create_todo', summary:'创建待办：确认合同（截止 2026-09-25）', params:{title:'确认合同'}}, {id:'acc'});
assert.equal(appended.length, 1, 'card mounted into bubble');
assert.ok(listeners.confirm && listeners.dismiss, 'both buttons wired');
assert.match(card.innerHTML, /创建待办：确认合同/);
assert.match(card.innerHTML, /data-action-confirm/);

// XSS：summary 注入必须被转义
ctx.renderAssistantActionCard(bubble, {type:'create_todo', summary:'<img src=x onerror=alert(1)>', params:{}}, null);
assert.doesNotMatch(card.innerHTML, /<img/);

// 空动作不渲染
appended.length = 0;
ctx.renderAssistantActionCard(bubble, null, null);
assert.equal(appended.length, 0);

// 样式：浅色定义 + 暗色覆盖
assert.match(styleSource, /\.assistant-action-card/);
assert.match(themeSource, /html\[data-theme="dark"\] \.assistant-action-card/);

console.log('Assistant action card: mount, confirm/dismiss wiring, escaping and theming passed');

// An action payload must never opt the user into the sender allowlist.
(async () => {
  const calls = [];
  const checkbox = {checked:false};
  let label = '';
  const copy = {insertAdjacentHTML: (_, html) => { label = html; }};
  card.classList = {add() {}};
  card.querySelector = selector => ({
    '.assistant-action-copy': copy, '[data-trust-sender]': label ? checkbox : null,
    '[data-action-confirm]': confirmButton, '[data-action-dismiss]': dismissButton,
  })[selector];
  Object.assign(ctx, {
    activeMailAccount: () => ({id:'acc'}), selectedEmailId:0, selectedEmailAccountId:"acc",
    window:{mailaiLifecycle:{mailbox:async id=>assert.equal(id,"acc")}},
    loadData: async () => {}, loadMailboxFolders: async () => {},
    fetch: async (_, request) => {
      calls.push(JSON.parse(request.body));
      return {ok:true, json:async () => ({ok:true})};
    },
  });
  const render = (feedback, account='acc') => {
    label = '';
    checkbox.checked = false;
    ctx.renderAssistantActionCard(bubble, {type:'mail_feedback',
      params:{email_id:1, feedback, sender:'test@example.com', trust_sender:true}}, {id:account});
  };
  render('fp');
  assert.match(label, /data-trust-sender/);
  assert.doesNotMatch(label, /\bchecked\b/);
  listeners.dismiss();
  assert.equal(calls.length, 0);
  for (const checked of [false, true]) {
    render('fp');
    checkbox.checked = checked;
    await listeners.confirm({currentTarget:confirmButton});
    assert.equal(calls.at(-1).params.trust_sender, checked);
  }
  render('fn');
  assert.equal(label, '');
  await listeners.confirm({currentTarget:confirmButton});
  assert.equal(calls.at(-1).params.trust_sender, false);
  render('fp', 'another-account');
  await listeners.confirm({currentTarget:confirmButton});
  assert.equal(calls.length, 3);
  for (const op of ['unread','favorite','unfavorite','star','unstar','move','restore','undo','analysis']) {
    const params = {op, email_id:1, target:op==='move' ? '<img src=x>' : ''};
    const action = {type:'mail_operation', params};
    const before = calls.length;
    ctx.renderAssistantActionCard(bubble, action, {id:'acc'});
    listeners.dismiss();
    ctx.renderAssistantActionCard(bubble, action, {id:'other'});
    await listeners.confirm({currentTarget:confirmButton});
    assert.equal(calls.length, before);
    Object.assign(ctx, {
      mailAnalysisBusy:new Set(), mailAnalysisStates:new Map(), mailAnalysisKey:()=> 'acc:1',
      watchMailAnalysis:async id=>assert.equal(id,1), mailAnalysisStatusText:()=> '分析完成',
    });
    ctx.renderAssistantActionCard(bubble, action, {id:'acc'});
    assert.equal(calls.length, before);
    await listeners.confirm({currentTarget:confirmButton});
    assert.equal(calls.length, before+1);
    assert.deepEqual(calls.at(-1), action);
    assert.doesNotMatch(card.innerHTML, /<img/);
    if (op==='analysis') assert.match(card.innerHTML, /分析完成/);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

// The flying envelope is decorative and never targets a different account.
{
  const motion = vm.createContext({esc, activeMailAccount:()=>({id:'a'}), matchMedia:()=>({matches:false}), setTimeout:()=>{}});
  vm.runInContext(actionSource, motion);
  const effects = [];
  function target(x, accountId='a') {
    return {dataset:{accountId}, contains:()=>true,
      getBoundingClientRect:()=>({left:x-10,top:80,width:20,height:20}),
      animate:()=>effects.push(x)};
  }
  const icon = target(800), row = target(420);
  let inbox = target(100), flight, removed = false;
  const host = {isConnected:true, animate(){}, querySelector:()=>icon};
  motion.document = {
    body:{append(){},style:{},classList:{contains:()=>false}}, elementFromPoint:()=>({}),
    querySelectorAll:selector=>selector.startsWith('#email-list')?[row]:[target(50,'b'),inbox],
    createElement:()=>({style:{},setAttribute(){},remove(){removed=true;}, animate(frames){
      flight={frames}; return flight;
    }}),
  };
  const run = () => motion.animateAssistantMail(host,{email_id:1},'a','restore');
  run();
  assert.match(flight.frames[0].transform,/translate3d\(404px,/);
  assert.match(flight.frames.at(-1).transform,/translate3d\(84px,/);
  inbox = target(101);
  flight.onfinish();
  assert(removed);
  assert.deepEqual(effects,[101]);
  flight = null;
  motion.matchMedia=()=>({matches:true});
  run();
  assert.equal(flight,null);
  motion.matchMedia=()=>({matches:false});
  motion.document.body.classList.contains=name=>name==='companion-still';
  run();
  assert.equal(flight,null);
  motion.document.body.classList.contains=()=>false;
  motion.document.querySelectorAll=()=>[];
  run();
  assert.match(flight.frames.at(-1).transform,/translate3d\(784px,/);
  flight.oncancel();
  assert.deepEqual(effects,[101]);
}
