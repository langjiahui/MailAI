const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const i18nContext = require('./helpers/i18n.cjs');

const root = path.join(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'app/web/static/app.js'), 'utf8');
const readingSource = fs.readFileSync(path.join(root, 'app/web/static/assistant-reading.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(root, 'app/web/static/assistant-search.js'), 'utf8');
const secretarySource = fs.readFileSync(path.join(root, 'app/web/static/secretary.js'), 'utf8');
const outcomeSource = fs.readFileSync(path.join(root, 'app/web/static/outcome-library.js'), 'utf8');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mdToHtml = s => `<p>${esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`;

const srcStart = appSource.indexOf('function assistantSourceItems');
const srcEnd = appSource.indexOf('function assistantSourcesHtml');
const tblCellsStart = appSource.indexOf('function assistantTableCells');
const ansEnd = appSource.indexOf('function setAssistantState');
const followStart = searchSource.indexOf('function extractAssistantFollowups');
const followEnd = searchSource.indexOf('function decorateAssistantBotTurn');
const tableBlockStart = searchSource.indexOf('function assistantTableBlock');

assert.ok(srcStart >= 0 && srcEnd > srcStart, 'assistantSourceItems must exist');
assert.ok(tblCellsStart >= 0 && ansEnd > tblCellsStart, 'assistantAnswerHtml must exist');
assert.ok(followStart >= 0 && followEnd > followStart, 'extractAssistantFollowups must exist');

const ctx = i18nContext({esc, mdToHtml});
vm.runInNewContext([
  appSource.slice(srcStart, srcEnd),
  appSource.slice(tblCellsStart, ansEnd),
  searchSource.slice(followStart, followEnd),
  searchSource.slice(tableBlockStart),
  'this.assistantAnswerHtml = assistantAnswerHtml; this.extractAssistantFollowups = extractAssistantFollowups;',
].join('\n'), ctx);

const sources = [
  {id: 393, subject: 'IAI: 订阅推送', from_addr: 'bgeplat@baosteel.com', date: '2026-12-12 08:00', match_reason: '匹配主题'},
];

// 1. Orphan colon bug fix & Callout rendering
const html1 = ctx.assistantAnswerHtml(
  '**结论**：近期没有发现新的高危邮件 [email_id:393]\n\n**建议动作**：393 可批量标为已读。\n\n- 风险等级：可疑\n\n```json\n{"ok": true}\n```',
  sources,
  'acct-1'
);
assert.match(html1, /class="assistant-callout is-conclusion"/, '结论 should render as semantic callout');
assert.doesNotMatch(html1, /<p>[：:]/, 'No orphan leading colon should appear after heading');
assert.match(html1, /class="assistant-risk-pill is-warn">可疑<\/span>/, 'Risk verdict should render as semantic pill');
assert.match(html1, /class="assistant-code-block"[\s\S]*data-copy-code/, 'Fenced code block with copy button should render');
assert.match(html1, /data-source-subject="IAI: 订阅推送"/, 'Citation button should carry metadata for hover preview');
assert.match(html1, /data-source-from="bgeplat@baosteel\.com"/, 'Citation button should carry sender metadata');

// 2. Follow-up extraction
const followups = ctx.extractAssistantFollowups(
  '已完成分析。需要我生成“IAI 订阅推送自动归档”的分流规则，或把这批邮件批量标记为已读吗？也可以帮你起草一封核实邮件。'
);
assert.ok(followups.length >= 2 && followups.length <= 3, 'Should extract 2-3 actionable follow-ups');
assert.ok(followups.some(f => f.label.includes('IAI 订阅推送自动归档')), 'Should capture quoted rule name');
assert.ok(followups.some(f => f.label.includes('已读')), 'Should capture batch mark-read offer');

// 3. Persistent navigation tabs, split-view evidence, and Outcomes diff wiring
assert.doesNotMatch(secretarySource, /toggle\('is-nav-hidden'/, 'Navigation tabs must stay persistently reachable without scroll auto-hide');
assert.match(appSource, /goToAssistantEmail[\s\S]*mailaiSourceVisit\.open/, 'Evidence navigation must delegate to mailaiSourceVisit');
assert.match(readingSource, /if\(!body\.matches\('\.assistant-visible'\)\)return revealEmailFromSource[\s\S]*body\.classList\.add\('source-reading'\)/, 'Desktop split-view evidence navigation must keep Xiaoyou open');
assert.match(outcomeSource, /diff-added[\s\S]*diff-removed|diff-removed[\s\S]*diff-added/, 'Outcomes compare must render semantic added/removed diffs');
assert.match(outcomeSource, /case 'compose':/, 'Outcomes details must support inserting into Compose');
assert.match(searchSource, /assistant-turn-rail/, 'Turn timeline rail must be wired in assistant-search.js');
assert.match(searchSource, /assistant-turn-preview/, 'Turn preview popover must be wired in assistant-search.js');
assert.match(searchSource, /data-turn-task/, 'Turn footer must offer Make Ongoing Task action');
assert.match(searchSource, /reading-agent-pulse/, 'Empty reading pane must wire live Context Pulse');
assert.match(searchSource, /data-context-hud/, 'Xiaoyou welcome stage must render Context HUD');

console.log('Assistant Harness UX: callouts, code blocks, risk pills, citations, follow-ups, headroom and outcomes diff passed');

const read = text => ctx.assistantAnswerHtml(text, sources, 'acct-1');
assert.match(read('**结论：**正文'), /<p>正文<\/p>/);
assert.match(read('**结论：正文**'), /<p>正文<\/p>/);
assert.match(read('下一步我们需要确认。'), /<p>下一步我们需要确认。<\/p>/);
assert.doesNotMatch(read('12.5 万元'), /<ol>/);
assert.match(read('## 风险提示：**风险等级：中高**（需留意）'), /is-warn">中高<\/span><\/strong>/);
assert.match(read('风险等级：高危'), /is-high">高危/);
assert.match(read('字段|内容\n---|---\n标记|`a|b`'), /<code>a\|b<\/code>/);
const quoted = read('> [email_id:393] [email_id:393] `[email_id:393]` <img>');
assert.equal(quoted.match(/data-email-id/g).length, 1);
assert.match(quoted, /<code>\[email_id:393\]<\/code> &lt;img&gt;/);
