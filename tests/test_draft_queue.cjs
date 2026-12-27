const i18nContext = require('./helpers/i18n.cjs');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(require('node:path').join(__dirname, '../app/web/static/compose-draft.js'), 'utf8');
const start = source.indexOf('function draftFingerprint(');
const calls = [];
let release;
const barrier = new Promise(resolve => { release = resolve; });
const context = vm.createContext(i18nContext({
  composeAccountId: 'draft-test-account',
  Promise, JSON, Date, clearTimeout, setTimeout,
  draftSaveTimer: null, draftMaxSaveTimer:null, draftListRevision:0, currentDraftId: null, savedDrafts: [], specialMailbox:'',
  draftSession: {id: null, pending: Promise.resolve(), canceled: false, busy: false},
  document: {getElementById: () => ({textContent: '',dataset:{}})},
  draftPayload: () => ({id: null, subject: 'draft', attachments: []}),
  updateSidebar() {},
  async api(url, options) {
    if (!options?.method) return [];
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) await barrier;
    return {id: 42};
  },
}));
vm.runInContext(source.slice(start), context);
const quote = '<blockquote>往来邮件</blockquote>'.repeat(5000);
// No DOM parser is provided. A reply already has content in its address fields.
assert.equal(context.draftHasContent({to_addr:'user@example.test', body_html:quote}), true);
context.draftHasContent = () => true;
context.draftEditingFingerprint = () => 'edited';
context.activeMailAccount = () => ({id:'draft-test-account'});
(async () => {
  const first = context.saveCurrentDraft();
  context.draftPayload = () => ({id:null,subject:'newer edit',attachments:[]});
  const second = context.saveCurrentDraft();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Concurrent saves must serialize');
  release();
  await Promise.all([first, second]);
  assert.equal(calls[0].id, null);
  assert.equal(calls[1].id, 42, 'Second save must update the first draft');
  assert.equal(calls[1].subject, 'newer edit');
  await context.saveCurrentDraft();
  assert.equal(calls.length,2,'Unchanged content must not write again');
  context.draftSession.canceled = true;
  await context.saveCurrentDraft();
  assert.equal(calls.length, 2, 'Canceled editor cannot recreate a discarded draft');
  context.draftSession.canceled = false;
  let releaseEdit;
  const editBarrier = new Promise(resolve=>{releaseEdit=resolve;});
  context.api = async (url, options) => {
    const payload = JSON.parse(options.body); calls.push(payload);
    if (payload.subject === 'temporary') await editBarrier;
    return {id:42};
  };
  context.draftPayload = () => ({id:42,subject:'temporary',attachments:[]});
  const temporary = context.saveCurrentDraft();
  await new Promise(resolve=>setImmediate(resolve));
  context.draftPayload = () => ({id:42,subject:'newer edit',attachments:[]});
  const reverted = context.saveCurrentDraft();
  releaseEdit(); await Promise.all([temporary,reverted]);
  assert.equal(calls.at(-1).subject,'newer edit','Reverting during an in-flight save must persist the reverted content');
  assert.equal(context.savedDrafts[0].subject,'newer edit','Cached draft must match disk without reloading the whole list');
  context.api = async () => {throw Error('disk failure');};
  context.draftPayload = () => ({id:42,subject:'failed edit',attachments:[]});
  await assert.rejects(context.saveCurrentDraft(),/disk failure/);
  context.draftPayload = () => ({id:42,subject:'newer edit',attachments:[]});
  await context.saveCurrentDraft(); // Disk already holds the reverted version.
  context.draftSession = {id:null,pending:Promise.resolve(),initialEdit:'empty'};
  context.draftHasContent = () => false;
  context.draftEditingFingerprint = () => 'empty';
  await context.saveCurrentDraft(); // Must not call the failing API for an empty draft.

  const timers = new Set();
  context.setTimeout = (fn, ms) => { const timer = {fn, ms}; timers.add(timer); return timer; };
  context.clearTimeout = timer => timers.delete(timer);
  const status = {dataset:{}};
  context.document.getElementById = () => status;
  let snapshots = 0, edit = 'empty';
  context.draftPayload = () => {
    ++snapshots;
    return {id:context.draftSession.id, to_addr:'user@example.test', body_html:edit + quote, attachments:[]};
  };
  context.draftHasContent = () => true;
  context.draftEditingFingerprint = () => edit;
  const writes = [];
  context.api = async (_, options) => { writes.push(JSON.parse(options.body)); return {id:43}; };

  edit = 'first key';
  context.queueDraftSave({typing:true});
  const maxTimer = context.draftMaxSaveTimer;
  for (let i = 0; i < 50; ++i) {
    edit = 'reply ' + i;
    context.queueDraftSave({typing:true});
  }
  assert.equal(snapshots, 0, 'Typing must not repeatedly serialize the quoted thread');
  assert.equal(context.draftMaxSaveTimer, maxTimer, 'Continuous typing must not postpone the maximum delay');
  assert.deepEqual([...timers].map(t => t.ms).sort((a,b) => a-b), [3000,15000]);
  assert.equal(status.dataset.state, 'pending');
  await maxTimer.fn();
  assert.equal(timers.size, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body_html, 'reply 49' + quote);
  assert.equal(status.dataset.state, 'saved');

  edit = 'unsaved';
  context.queueDraftSave({typing:true});
  edit = 'reply 49';
  context.queueDraftSave(); // Undo checks actual content immediately.
  assert.equal(status.dataset.state, 'saved');
  assert.equal(timers.size, 0);
  assert.equal(writes.length, 1);

  context.draftSession = {id:null,pending:Promise.resolve(),initialEdit:edit};
  context.queueDraftSave({typing:true});
  await context.draftSaveTimer.fn();
  assert.equal(writes.length, 1, 'No autosave if typing returned to the initial reply');
  assert.equal(status.dataset.state, 'idle');
  await context.saveCurrentDraft({force:true});
  assert.equal(writes.length, 2, 'Explicit save must preserve even an unchanged pre-filled reply');
  assert.equal(writes[1].id, null);
  const original = Object.freeze({filename:'same.bin', data_base64:'AQID', size:3});
  const replacement = Object.freeze({...original, data_base64:'BAUG'});
  const files = [original], snapshotsSent = [];
  let subject = 'first', endUpload;
  const uploading = new Promise(resolve => { endUpload = resolve; });
  context.draftSession = {id:null,pending:Promise.resolve()};
  context.draftPayload = () => ({id:context.draftSession.id,subject,attachments:files});
  context.api = async (_, options) => {
    snapshotsSent.push(JSON.parse(options.body));
    if (snapshotsSent.length === 1) await uploading;
    return {id:55,revision:snapshotsSent.length,attachment_refs:['file-' + snapshotsSent.length]};
  };
  const initial = context.saveCurrentDraft();
  subject = 'edited during upload';
  const during = context.saveCurrentDraft();
  files[0] = replacement;
  endUpload();
  await Promise.all([initial, during]);
  assert.equal(snapshotsSent[0].attachments[0].data_base64, original.data_base64);
  assert.deepEqual(snapshotsSent[1].attachments, [{draft_file_ref:'file-1'}]);
  assert.equal(snapshotsSent[1].expected_revision, 1);
  assert.equal(status.dataset.state, 'pending');
  await context.saveCurrentDraft();
  assert.equal(snapshotsSent[2].attachments[0].data_base64, replacement.data_base64);
  assert.equal('data_base64' in context.savedDrafts[0].attachments[0], false);
  context.draftSession = {id:null,pending:Promise.resolve(),accountId:'other'};
  await context.saveCurrentDraft();
  assert.equal(snapshotsSent[3].attachments[0].data_base64, replacement.data_base64);
  console.log('PASS immutable queued snapshots, incremental autosave and fresh file bytes on account transfer');
  console.log('PASS serialized drafts, cancellation, in-flight revert, cache freshness, long replies, undo and forced save');
})().catch(error => { console.error(error); process.exitCode = 1; });
