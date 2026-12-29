const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const base = path.join(__dirname, '../app/web/static');
const theme = fs.readFileSync(path.join(base, 'theme.css'), 'utf8');
const style = fs.readFileSync(path.join(base, 'style.css'), 'utf8');
const assistantPolish = fs.readFileSync(path.join(base, 'assistant-polish.css'), 'utf8');
const productivity = fs.readFileSync(path.join(base, 'productivity.css'), 'utf8');
const periodicBriefing = fs.readFileSync(path.join(base, 'periodic-briefing.css'), 'utf8');
const digestPolish = fs.readFileSync(path.join(base, 'digest-polish.css'), 'utf8');
const workspace = fs.readFileSync(path.join(base, 'workspace.css'), 'utf8');
const index = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
const { desktopIcon, xiaoyouIcon } = require('./helpers/i18n.cjs')();
const staticIcons = new Set([...index.matchAll(/<svg [^>]*data-icon="([^"]+)"/g)].map(m => m[1]));
for (const name of ['close', 'bookmark', 'star', 'attach', 'search', 'settings']) {
  assert.ok(staticIcons.has(name), `Missing shared control icon ${name}`);
}
for (const name of staticIcons) {
  assert.match(desktopIcon(name), /aria-hidden="true".*stroke="currentColor".*<path d="[^"]+"/, name);
}
assert.equal(desktopIcon('constructor'), '');
assert.equal(desktopIcon('unknown'), '');
assert.equal(desktopIcon('close').split('<path')[1], xiaoyouIcon('close').split('<path')[1]);
const refined = theme.slice(theme.indexOf('/* Product-wide refinement:'));

assert.ok(refined.length > 0, 'missing product-wide refinement layer');
assert.match(refined, /--ui-control-height:40px/);
assert.match(refined, /\.email-item \{[\s\S]*?min-height:98px/);
assert.match(refined, /\.reading-workspace \{ width:min\(100%,1120px\)/);
assert.match(refined, /max-width:78ch/);
assert.match(refined, /:user-invalid/);
assert.match(refined, /@media\(prefers-contrast:more\)/);
assert.match(refined, /@media\(max-width:760px\)/);
assert.match(refined, /button,[\s\S]*?min-height:44px!important/);
assert.match(refined, /button \{ min-width:44px!important/);
assert.match(refined, /@media\(prefers-reduced-motion:reduce\)/);
assert.match(index, /bundle\.css\?v=[^"']+/);
assert.match(fs.readFileSync(path.join(__dirname, '../frontend/styles.txt'), 'utf8'), /^theme\.css$/m);

// No left colored accent stripe + tinted callout box on quotes/summaries/notices
assert.doesNotMatch(periodicBriefing, /#periodic-briefing-preview blockquote\s*\{[^}]*border-left:\s*[23]px/);
assert.doesNotMatch(productivity, /\.productivity-source-quote\s*\{[^}]*border-left:\s*[23]px/);
assert.doesNotMatch(productivity, /\.attachment-comparison-summary\[data-state="partial"\][^}]*border-left:\s*[23]px/);
assert.doesNotMatch(workspace, /\.progress-latest\s*\{[^}]*border-left:\s*[23]px/);
assert.doesNotMatch(style, /\.dashboard-attention-item\.(danger|warn)\s*\{[^}]*border-left:\s*[23]px/);
assert.doesNotMatch(style, /\.follow-card blockquote\s*\{[^}]*border-left:\s*[23]px/);
assert.doesNotMatch(style, /\.case-center blockquote\s*\{[^}]*border-left:\s*[23]px/);

// Parallel actions remain recognizable without hover and align :focus-visible with :hover
assert.doesNotMatch(assistantPolish, /\.assistant-history-delete\s*\{[^}]*opacity:\s*0\b/);
assert.doesNotMatch(assistantPolish, /\.assistant-turn-footer\s*\{[^}]*opacity:\s*0\b/);
assert.match(assistantPolish, /\.assistant-turn-btn:is\(:hover,:focus-visible\)/);
assert.match(digestPolish, /\.digest-source-row:focus-visible\s*\{[^}]*outline:\s*2px solid/);
assert.doesNotMatch(style, /\.branch-link\s*\{\s*opacity:\s*0\s*\}/);

const assistantDocuments = fs.readFileSync(path.join(base, 'assistant-documents.css'), 'utf8');
const composeGuardCss = fs.readFileSync(path.join(base, 'compose-guard.css'), 'utf8');
const mailContextJs = fs.readFileSync(path.join(base, 'assistant-mail-context.js'), 'utf8');
const attachmentsJs = fs.readFileSync(path.join(base, 'assistant-attachments.js'), 'utf8');
const composeGuardJs = fs.readFileSync(path.join(base, 'compose-guard.js'), 'utf8');

assert.match(assistantDocuments, /#assistant-mail-context button:is\(:hover,:focus-visible\)/);
assert.match(assistantDocuments, /#assistant-mail-context \.assistant-mail-materials \{[^}]*border:1px solid var\(--desk-line\)/);
assert.match(composeGuardCss, /\.compose-guard-tip-row:focus-visible/);
assert.match(mailContextJs, /isDifferent\(\)!==lastDifferent/);
assert.match(mailContextJs, /openPopup\(\{focus:false\}\)/);
assert.match(attachmentsJs, /const owned=\(\)=>pending\.length>0&&\(!boundAccount\|\|boundAccount===activeMailAccount\(\)\?\.id\)/);
assert.match(attachmentsJs, /targetLeft=Math\.max/);
assert.match(composeGuardJs, /tabindex="0" role="button"/);
assert.match(composeGuardJs, /ev\.key === 'Escape'/);

const skillsCss = fs.readFileSync(path.join(base, 'skills.css'), 'utf8');
const calendarCss = fs.readFileSync(path.join(base, 'calendar-timeline.css'), 'utf8');
const todoQuickCss = fs.readFileSync(path.join(base, 'todo-quick-actions.css'), 'utf8');
const triageCss = fs.readFileSync(path.join(base, 'triage-rules.css'), 'utf8');
const dashboardPolishCss = fs.readFileSync(path.join(base, 'dashboard-polish.css'), 'utf8');

assert.match(skillsCss, /:focus-visible/);
assert.match(periodicBriefing, /:focus-visible/);
assert.match(calendarCss, /:focus-visible/);
assert.match(todoQuickCss, /:focus-visible/);
assert.match(triageCss, /:focus-visible/);
assert.match(dashboardPolishCss, /\.dashboard-attention-item:is\(:hover,:focus-visible\)/);
assert.match(theme, /html\[data-theme="dark"\] \.dashboard-attention-item:is\(:hover,:focus-visible\)/);

const i18nContext = require('./helpers/i18n.cjs');
const zhCtx = i18nContext({ localStorage: { getItem: () => 'zh-CN', setItem() {} } });
const enCtx = i18nContext({ localStorage: { getItem: () => 'en', setItem() {} } });
assert.equal(zhCtx.mailaiSystemMessage('Load failed'), '暂时无法连接本机服务，请稍后重试');
assert.equal(zhCtx.mailaiSystemMessage('Failed to fetch'), '暂时无法连接本机服务，请稍后重试');
assert.equal(zhCtx.mailaiSystemMessage('HTTP 502'), '服务暂时繁忙或正在恢复，请稍后重试 (HTTP 502)');
assert.equal(zhCtx.mailaiSystemMessage('HTTP 429'), '请求过于频繁，请稍候再试 (HTTP 429)');
assert.equal(enCtx.mailaiSystemMessage('Load failed'), 'Could not reach the local MailAI service. Please try again.');
assert.equal(enCtx.mailaiSystemMessage('HTTP 503'), 'The service is temporarily unavailable. Please try again shortly. (HTTP 503)');
assert.equal(enCtx.mailaiSystemMessage('助手暂时无法处理这次请求，请稍后重试'), 'Xiaoyou could not complete this request right now. Please try again.');

const rewardThemesCss = fs.readFileSync(path.join(base, 'reward-themes.css'), 'utf8');
assert.match(digestPolish, /\.digest-source-pop-rows\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
assert.match(digestPolish, /\.digest-source-pop-rows\s*\{[^}]*overflow-x:\s*hidden/);
assert.match(rewardThemesCss, /\.compose-ai-generate/);
assert.match(rewardThemesCss, /\.recipient-book-button/);
assert.match(productivity, /\.diff-toolbar/);
assert.match(productivity, /\.diff-hl-del/);

console.log('Product-wide hierarchy, controls, readability and accessibility refinements passed');
