const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../app/web/static/index.html'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '../app/web/static/app.js'), 'utf8');
const loginJs = fs.readFileSync(path.join(__dirname, '../app/web/static/mail-start.js'), 'utf8');
const modelJs = fs.readFileSync(path.join(__dirname, '../app/web/static/model-service.js'), 'utf8');
const docs = fs.readFileSync(path.join(__dirname, '../docs/开发者架构与运行机制.md'), 'utf8');

for (const [tab, icon, label] of [
  ['preferences','sliders','常用设置'], ['account','mail','邮箱账号'],
  ['ai','spark','AI 服务'], ['xiaoyou','chat','小邮'], ['remote','phone','手机控制'],
  ['maintenance','server','数据与维护'], ['guide','book','使用帮助'], ['about','info','关于与隐私'],
]) {
  const button = html.match(new RegExp(`data-system-tab="${tab}"[^>]*>(.*?)</button>`));
  assert.ok(button, `Missing settings tab ${tab}`);
  assert.match(button[1], new RegExp(`<svg [^>]*data-icon="${icon}"[^>]*aria-hidden="true"`));
  assert.match(button[1], new RegExp(`<span data-i18n="[^"]+">${label}</span>`));
}
assert.doesNotMatch(html, /id="btn-help"|设置与帮助/,
  'Help should have one canonical entry inside Settings');
assert.match(html, /id="btn-preferences"[^>]*class="nav-action[^>]*>[\s\S]*?<span[^>]*>设置<\/span>/,
  'The top-level Settings action should open Settings directly');
assert.doesNotMatch(html, /data-system-(?:tab|panel)="(?:workflow|architecture)"/,
  'Developer architecture must not compete with user settings');
assert.match(html, /data-system-panel="ai"[\s\S]*id="model-usage-open"[\s\S]*id="model-config-form"/,
  'Model configuration and usage must live on the dedicated AI services page');
assert.doesNotMatch(html.slice(html.indexOf('data-system-panel="maintenance"')), /id="model-config-form"|class="admin-settings"/,
  'Data maintenance must not contain model configuration');
assert.match(js, /target:'ai', field:'model-base-url'/,
  'Model diagnostic advice must navigate to AI services');
assert.match(docs, /邮件处理流程[\s\S]*分层架构[\s\S]*技术栈/,
  'Removed technical material must remain available to developers');
assert.doesNotMatch(html, /id="btn-switch-mail"/, 'Settings must not duplicate the sidebar mailbox switcher');
assert.match(html, /id="btn-manage-mail"[\s\S]*更新登录信息/, 'Settings must keep account maintenance actions');
assert.match(loginJs, /_systemConfig\?\.mail\?\.logged_in && el\('mail-add-panel'\)\.dataset\.accountId/, 'Only an active session may edit a saved mailbox');
assert.match(loginJs, /id \? '\/api\/system\/mail\/account\/update' : '\/api\/system\/mail\/login'/, 'Updating a saved account must not switch the active mailbox');
assert.match(modelJs, /payload=modelFormPayload\(\)[\s\S]*serialized=JSON\.stringify\(payload\)[\s\S]*\/api\/system\/model\/test[\s\S]{0,160}body:serialized/,
  'Model connectivity test must use current form values without requiring a prior save');

console.log('Settings prioritize user tasks and route technical detail to developer docs');
