const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../app/web/static');
const secretarySrc = fs.readFileSync(path.join(root, 'secretary.js'), 'utf8');
const taskPlannerSrc = fs.readFileSync(path.join(root, 'task-planner.js'), 'utf8');
const casesSrc = fs.readFileSync(path.join(root, 'assistant-cases.js'), 'utf8');
const briefingSrc = fs.readFileSync(path.join(root, 'periodic-briefing.js'), 'utf8');

// 1. Source contract checks: mailai-tasks-changed must trigger non-destructive sync
assert.match(taskPlannerSrc, /window\.refreshSecretaryTasks\?\.\(accountId,\{keepView:!!event\.detail\.keepView\}\)/);
assert.doesNotMatch(taskPlannerSrc, /window\.addEventListener\('mailai-tasks-changed'[\s\S]*?refreshSecretaryAccount/);
assert.match(secretarySrc, /window\.refreshSecretaryTasks\s*=/);
assert.match(secretarySrc, /window\.mailaiCases\?\.onTasksChanged\?\.\(targetAccount/);
assert.match(casesSrc, /function onTasksChanged\(/);
assert.match(casesSrc, /return \{mount,updateBadge,onTasksChanged\}/);
assert.match(briefingSrc, /window\.addEventListener\('mailai-tasks-changed'/);
assert.match(briefingSrc, /refreshPreviewAndHistory\(\{ keepDraft: true \}\)/);

// 2. Runtime behavior check for assistant-cases.js onTasksChanged:
//    - immediately refreshes avatar badge without waiting for 60s poll
//    - quietly refreshes idle mounted action center
//    - skips refreshing a mounted action center while user is editing a proposal card
function makeElement(tag = 'div') {
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {},
    attributes: {},
    children: [],
    isConnected: true,
    scrollTop: 42,
    textContent: '',
    innerHTML: '',
    parentElement: null,
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    append(child) { child.parentElement = this; this.children.push(child); },
    after(child) { child.parentElement = this.parentElement; },
    remove() { this.isConnected = false; },
    closest(sel) {
      if (sel === '#task-library,#assistant-messages') return scrollHost;
      return null;
    },
    querySelector(sel) {
      if (sel === '.case-badge') return badgeNode;
      if (sel === '.case-note') return noteNode;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { listeners[type] = fn; },
    dispatchEvent() {},
    scrollIntoView() {},
  };
  return el;
}

const scrollHost = { scrollTop: 120 };
const noteNode = { textContent: '', insertAdjacentHTML() {} };
let badgeNode = null;
const avatarParent = {
  querySelector(sel) { return sel === '.case-badge' ? badgeNode : null; },
};
const avatarEl = {
  dataset: {},
  parentElement: avatarParent,
  after(node) { badgeNode = node; },
};

const apiCalls = [];
let signalCount = 2;
const sandbox = {
  window: {},
  globalThis: null,
  document: {
    hidden: false,
    body: { classList: { contains: () => false }, style: { zoom: '1' }, append() {} },
    createElement(tag) { return makeElement(tag); },
    querySelector(sel) { return sel === '.assistant-head .assistant-mini' ? avatarEl : null; },
    getElementById() { return null; },
  },
  matchMedia: () => ({ matches: true }),
  requestAnimationFrame: fn => fn(),
  setInterval: () => 1,
  setTimeout: () => 1,
  CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
  activeMailAccount: () => ({ id: 'acct-1', user: 'u@example.test' }),
  mailaiT: k => k,
  MAILAI_UI_COPY: {},
  esc: s => String(s),
  markPlanRows: () => {},
  mailaiSystemMessage: s => s,
  toast: () => {},
  loadData: async () => {},
  api: async (url, opts = {}) => {
    apiCalls.push({ url, opts });
    if (url.endsWith('/signals')) return { count: signalCount, due: [], promises: [] };
    return {
      cards: [{ token: 'tok-1', kind: 'promise', title: '跟进报价', state: 'pending', updated: 100, result: {}, options: [{ id: 1, subject: '报价', date: '2026-12-20', reason: 'sent', people: ['a@b.test'], files: [], excerpt: '...' }] }],
      suggestions: [],
      items: [],
      groups: [],
      reviews: [],
      work: [],
      plans: [],
    };
  },
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;

vm.runInNewContext(casesSrc, sandbox);

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

(async () => {
  const host = makeElement('div');
  sandbox.mailaiCases.mount(host, 'acct-1', null, false);
  await flush();
  const box = host.children[0];
  assert.ok(box && box.className === 'case-center', 'mounted action center box');
  assert.equal(String(badgeNode?.textContent), '2', 'initial badge shows 2');

  // Task completed in Todo Center -> immediate badge + idle box refresh
  apiCalls.length = 0;
  signalCount = 1;
  sandbox.mailaiCases.onTasksChanged('acct-1', { keepView: false });
  await flush();
  assert.ok(apiCalls.some(c => c.url === '/api/assistant/cases/signals'), 'signals polled immediately');
  assert.ok(apiCalls.some(c => c.url === '/api/assistant/cases'), 'idle action center refreshed');
  assert.equal(String(badgeNode?.textContent), '1', 'badge updated immediately to 1');
  assert.equal(scrollHost.scrollTop, 120, 'silent refresh preserved scroll position');

  // keepView:true refreshes badge without reloading mounted panel
  apiCalls.length = 0;
  signalCount = 0;
  sandbox.mailaiCases.onTasksChanged('acct-1', { keepView: true });
  await flush();
  assert.ok(apiCalls.some(c => c.url === '/api/assistant/cases/signals'), 'badge still refreshed under keepView');
  assert.ok(!apiCalls.some(c => c.url === '/api/assistant/cases'), 'mounted panel skipped under keepView');

  // Opening a proposal card pauses background box refresh while still refreshing badge
  await box.onclick({ target: { closest: () => ({ dataset: { case: 'open', key: 'tok-1' } }) } });
  apiCalls.length = 0;
  signalCount = 3;
  sandbox.mailaiCases.onTasksChanged('acct-1', { keepView: false });
  await flush();
  assert.ok(apiCalls.some(c => c.url === '/api/assistant/cases/signals'), 'badge refreshes while editing proposal');
  assert.ok(!apiCalls.some(c => c.url === '/api/assistant/cases'), 'editing proposal is never overwritten');
  assert.equal(String(badgeNode?.textContent), '3');

  console.log('Cross-panel sync passed: non-destructive task refresh, immediate badge sync, and proposal protection');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
