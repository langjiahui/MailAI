"""Measure a local sample mailbox in WKWebView or WebView2. Keep the window in front."""
import json
import math
import os
from pathlib import Path
import platform
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]

# Wait for the requested detail, not just the highlight that precedes the fetch.
# Workspace times include the transition. Frame gaps are sampled during scrolling.
PROBE = """
(async startRow => {
  const find = selector => document.querySelector(selector);
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
  const list = find('#email-list');
  const rows = () => list.querySelectorAll('.email-item');
  if (!_systemConfig.accounts.every(a => a.user.endsWith('@example.test')) || rows().length !== 200)
    throw Error('Expected the isolated 200-row fixture');
  async function click(target, ready) {
    const start = await frame();
    target.click();
    let now;
    do {
      now = await frame();
      if (now - start > 5000 || !mailaiEnergy.active()) throw Error('Timeout or lost foreground focus');
    } while (!ready());
    return now - start;
  }
  const mail = [], gaps = [], open = {}, close = {};
  for (let i = 0; i < 8; i++) {
    const row = rows()[startRow + i], id = Number(row.dataset.id);
    row.scrollIntoView({block:'nearest'});
    await frame();
    mail.push(await click(row, () => selectedEmailDetail?.id === id &&
      !find('#reading-content').inert && find('.reading-subject')?.getClientRects().length));
  }
  list.scrollTop = 0;
  await frame();
  let previous = await frame();
  for (let i = 1; i <= 32; i++) {
    list.scrollTop = 2200 * i / 32;
    const now = await frame();
    gaps.push(now - previous);
    previous = now;
  }
  if (Math.abs(list.scrollTop - 2200) > 2) throw Error('Scroll did not reach target');
  list.scrollTop = 0;
  const settled = () => !find('#app>[data-workspace-layer], #app>[inert]');
  for (const key of ['system', 'dashboard', 'rules']) {
    if (key !== 'system') {
      find('#btn-security-menu').click();
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const view = find('#' + key + '-view');
    open[key] = await click(find(key === 'system' ? '#btn-preferences' : '#btn-' + key),
      () => !view.classList.contains('hidden') && settled());
    close[key] = await click(find('#btn-close-' + key),
      () => view.classList.contains('hidden') && find('.layout').getClientRects().length && settled());
  }
  const root = document.documentElement;
  return {viewport:[innerWidth,innerHeight], tier:root.dataset.perfTier || 'default',
    theme:root.dataset.theme, scale:parseFloat(getComputedStyle(document.body).zoom),
    mail, gaps, open, close};
})(window.startRow).then(data => window.mailaiBench = data, err => window.mailaiBench = {error:String(err)});
void 0;
"""


def measure(url, profile, shell):
    import webview
    window = webview.create_window('MailAI · Desktop benchmark', url + '?shell=' + shell,
                                   width=1440, height=900, min_size=(900, 640))
    samples = []

    def collect():
        try:
            if not window.events.loaded.wait(30):
                raise TimeoutError('Workspace did not load')
            # Separate ranges keep the second sample out of the first sample's detail cache.
            for width, height, scale, theme, start in [(1440, 900, 1, 'dark', 0), (900, 640, 1.25, 'light', 12)]:
                window.resize(width, height)
                for _ in range(200):
                    if window.evaluate_js("!document.querySelector('#app-preloader') && mailaiEnergy.active()"):
                        break
                    time.sleep(.1)
                else:
                    raise TimeoutError('Keep the sample mailbox in front')
                window.evaluate_js(f"""
                  localStorage.setItem('mailai.preferences.theme.v1', '{theme}');
                  localStorage.setItem('mailai-font-scale', '{scale}');
                  applyTheme('{theme}');
                  document.body.style.zoom = '{scale}';
                  document.documentElement.style.setProperty('--fz', '{scale}');
                  window.startRow = {start};
                  window.mailaiBench = null;
                """)
                time.sleep(.6)
                window.evaluate_js(PROBE)
                for _ in range(180):
                    time.sleep(.25)
                    result = window.evaluate_js('window.mailaiBench')
                    if result:
                        break
                else:
                    raise TimeoutError('Timed out measuring the mailbox')
                if 'error' in result:
                    raise RuntimeError(result['error'])
                gaps = sorted(result.pop('gaps'))
                result.update(mail_median_ms=statistics.median(result['mail']),
                              scroll_p95_ms=gaps[math.ceil(.95 * len(gaps)) - 1], scroll_max_ms=gaps[-1])
                samples.append(result)
        finally:
            window.destroy()

    webview.start(collect, gui='cocoa' if shell == 'macos' else 'edgechromium',
                  private_mode=True, storage_path=str(profile))
    if len(samples) != 2:
        raise SystemExit('Incomplete benchmark')
    print(json.dumps(dict(os=platform.platform(), arch=platform.machine(), samples=samples), indent=2))


def main():
    shell = {'darwin': 'macos', 'win32': 'windows'}.get(sys.platform)
    if not shell:
        raise SystemExit('Run on macOS or Windows with requirements-build.txt installed')
    with tempfile.TemporaryDirectory(prefix='mailai-benchmark-') as temp:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        url = f'http://127.0.0.1:{port}/'
        env = {key: val for key, val in os.environ.items() if not key.startswith('MAILAI_')}
        env.update(MAILAI_FIXTURE_PORT=str(port), MAILAI_TAG_FIXTURE='1',
                   MAILAI_PREVIEW_HOME=str(Path(temp) / 'sample'))
        with subprocess.Popen([sys.executable, 'tests/workspace_preview.py'], cwd=ROOT,
                              env=env, stdout=subprocess.DEVNULL) as server:
            try:
                for _ in range(200):
                    if server.poll() is not None:
                        raise RuntimeError('Sample server stopped')
                    try:
                        with urlopen(url + 'api/health', timeout=.5):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    raise TimeoutError('Sample server did not start')
                measure(url, Path(temp) / 'webview', shell)
            finally:
                if server.poll() is None:
                    server.terminate()


if __name__ == '__main__':
    main()
