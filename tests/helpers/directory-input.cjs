const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Playwright 1.63 can send WebKit's DOM.setInputFiles before registering its
// directory input listener. Observe the real picker before selecting anything.
// No synthetic events, repeated uploads or extra timeout allowance.
async function selectDirectory(engine, target, folder) {
  const chooser = typeof target.setFiles === 'function';
  const select = () => chooser ? target.setFiles(folder) : target.setInputFiles(folder);
  if (engine.name() !== 'webkit') return select();
  const expected = fs.readdirSync(folder, {recursive:true})
    .filter(name => fs.statSync(path.join(folder, name)).isFile())
    .map(name => path.join(path.basename(folder), name).split(path.sep).join('/')).sort();
  const input = chooser ? target.element() : target;
  const receipt = await input.evaluateHandle(node => {
    const events = [];
    const changed = new Promise(resolve => {
      for (const type of ['input', 'change']) {
        node.addEventListener(type, event => {
          if (!event.isTrusted) return;
          events.push([type, Array.from(node.files, file => file.webkitRelativePath).sort()]);
          if (type === 'change') resolve();
        }, {once:true, capture:true});
      }
    });
    return {events, changed};
  });
  try {
    // Playwright bounds the wait and propagates failures if selection stalls.
    await Promise.race([receipt.evaluate(state => state.changed), select()]);
    const events = await receipt.evaluate(state => state.events);
    assert.deepEqual(events, [['input', expected], ['change', expected]]);
  } finally {
    await receipt.dispose();
  }
}

module.exports = {selectDirectory};
