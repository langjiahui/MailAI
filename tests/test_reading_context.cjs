const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/web/static/app.js'), 'utf8');

assert.match(source, /function resetReadingPane\(\)[\s\S]*readingLoadRevision \+= 1[\s\S]*selectedEmailId = null[\s\S]*selectedEmailDetail = null[\s\S]*content\.replaceChildren\(\)/,
  'Resetting the reading pane must invalidate requests and remove stale detail content');
// Test the actual decision for normal selection and a source outside the results.
const reconcile = source.match(/function reconcileReadingPane\([^]*?\n\}/)[0];
for (const active of [false, true]) {
  for (const silent of [false, true]) {
    const calls = [];
    const context = {
      pendingUnifiedRead: null, directMailLookup: null, selectedEmailId: 5, selectedEmailAccountId: 'a',
      mailaiSourceVisit: {active: () => active},
      resetReadingPane: () => calls.push('clear'),
      syncSelectedEmailVisual: id => calls.push(id),
    };
    vm.runInNewContext(reconcile, context);
    context.reconcileReadingPane([{id: 5, _account_id: 'b'}], silent);
    assert.deepEqual(calls, active && silent ? [] : ['clear'],
      'A selection outside the results must clear unless refreshing an open citation in the background');
    calls.length = 0;
    context.reconcileReadingPane([{id: 5, _account_id: 'a'}], silent);
    assert.deepEqual(calls, [5], 'Keep a visible selection in the correct account');
  }
}
for (const override of [{}, {owner:'b'}, {navigation:1}, {revision:1}, {id:6}]) {
  const context = {
    pendingUnifiedRead:null, selectedEmailId:5, selectedEmailAccountId:'',
    mailboxNavigationRevision:2, readingLoadRevision:3, activeMailAccount:()=>({id:'a'}),
    directMailLookup:{id:5,owner:'a',navigation:2,revision:3,...override},
    resetReadingPane(){context.cleared=true;}, cleared:false,
  };
  vm.runInNewContext(reconcile, context);
  context.reconcileReadingPane([], true);
  assert.equal(context.cleared, !!Object.keys(override).length, 'Only the current off-list lookup survives a background refresh');
  context.reconcileReadingPane([], false);
  assert(context.cleared, 'A user-initiated change always clears an off-list lookup');
}
assert.match(source, /async function onNavClick\(e\)[\s\S]*e\.stopPropagation\(\);\s*resetReadingPane\(\);/,
  'Every left-navigation context switch must clear the reading pane immediately');
assert.match(source, /async function loadServerFolder\(folder[\s\S]*?\{[\s\S]*?resetReadingPane\(\);/,
  'Direct server-folder navigation must clear the previous detail');
assert.match(source, /async function selectEmail\(id, options = \{\}\)[\s\S]*const requestRevision = \+\+readingLoadRevision[\s\S]*requestRevision !== readingLoadRevision \|\| selectedEmailId !== id/,
  'Late detail responses must not repaint a newer reading context');
assert.match(source, /currentFilter\.search = query;\s*resetReadingPane\(\);/,
  'Search changes must clear stale detail while new results load');
assert.match(source, /async function applySidebarFilter[\s\S]*resetReadingPane\(\);/,
  'Every sidebar filter must clear detail while sorting may preserve it');

console.log('Reading pane follows navigation, filtering and asynchronous selection context');
