const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const base = path.join(__dirname, '../app/web/static');
const theme = fs.readFileSync(path.join(base, 'theme.css'), 'utf8');
const onboarding = fs.readFileSync(path.join(base, 'onboarding.css'), 'utf8');
const html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../frontend/styles.txt'), 'utf8');
const premium = theme.slice(theme.indexOf('/* Premium graphite dark palette.'));

assert.ok(premium.length > 4000, 'premium dark palette must remain a complete final override layer');
assert.match(premium, /--bg:#0d1210/);
assert.match(premium, /--dark-field:#19231d/);
assert.match(premium, /--dark-highlight:#72b995/);
assert.match(premium, /\.model-data-notice\.cloud[^}]+#342b1d/);
assert.match(premium, /\.model-data-notice:is\(\.local,\.self-hosted\)[^}]+#183329/);
assert.match(onboarding, /\.start-model-panel[^\n]+background:#141b17/);
assert.match(html, /bundle\.css\?v=[^"']+/);
assert.match(styles, /^theme\.css$/m);
assert.match(styles, /^attachment-preview\.css$/m);
assert.match(styles, /^onboarding\.css$/m);
assert.match(styles, /^select-ui\.css$/m);

console.log('Premium graphite dark palette, semantic notices and cache versions passed');
