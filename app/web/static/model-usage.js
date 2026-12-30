// Device-wide, local model usage. No provider balance or billing requests.
(() => {
  const trigger = document.getElementById('model-usage-open');
  if (!trigger) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'model-usage-dialog';
  dialog.setAttribute('aria-labelledby', 'model-usage-title');
  dialog.className = 'productivity-dialog';
  dialog.innerHTML = `<header><div><h2 id="model-usage-title" tabindex="-1" autofocus><span data-i18n="ui.ab149d081faa">MailAI 用量统计</span></h2><small><span data-i18n="ui.dd3ee0b1ba86">仅统计本机 MailAI 的模型调用，不代表订阅额度或账单</span></small></div><button type="button" data-close-model-usage aria-label="关闭" data-i18n-aria="ui.3fd47edce45b" data-dialog-close>${desktopIcon('close')}</button></header>
    <div class="usage-dialog-body">
    <div class="usage-filters"><label><span data-i18n="ui.8b6ff498515b">时间</span> <select id="usage-period"><option value="all" data-i18n="ui.5c55a67935af">全部</option><option value="today" data-i18n="ui.5c9cf5e0dd47">今日</option><option value="month" data-i18n="ui.0eeecd26f2ba">本月</option></select></label><label><span data-i18n="ui.73075237fd0f">邮箱</span> <select id="usage-account"><option value="" data-i18n="ui.9179a1b086c0">全部邮箱</option></select></label></div>
    <div id="usage-body" aria-live="polite"></div><footer><span data-i18n="ui.9a6703ae6ba8">调用结束后更新 · 仅保存用量元数据，不保存正文或密钥 · 启用前的历史用量无法补算</span></footer></div>`;
  document.body.append(dialog);
  const energy = window.mailaiEnergy;
  const visible = () => dialog.open || !trigger.closest('#system-view.hidden, .system-panel.hidden');
  let generation = 0, lastMarkup = '';
  const format = value => Number(value || 0).toLocaleString(currentI18nLanguage());
  const compact = value => Intl.NumberFormat('en', {notation:'compact',maximumFractionDigits:1}).format(value || 0);
  async function refresh() {
    if (!dialog.open && !trigger.getClientRects().length) return;
    const gen = generation;
    const period = dialog.querySelector('#usage-period').value;
    const account = dialog.querySelector('#usage-account').value;
    try {
      const total = await api('/api/system/model-usage');
      document.getElementById('model-usage-total').textContent = compact(total.total);
      mailaiBindUI(trigger, "title", () => (mailaiTemplate`已记录 ${format(total.total)} Tokens；${format(total.unreported)} 次调用未报告用量`));
      if (!dialog.open || gen !== generation) return;
      if (!energy.active()) {
        energy.run('model-usage', true);
        return;
      }
      const data = period === 'all' && !account ? total : await api(`/api/system/model-usage?period=${period}&account=${encodeURIComponent(account)}`);
      if (!dialog.open || gen !== generation) return;
      const picker = dialog.querySelector('#usage-account');
      picker.innerHTML = "<option value=\"\" data-i18n=\"ui.9179a1b086c0\">全部邮箱</option>" + total.accounts.filter(Boolean).map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
      picker.value = account;
      const markup = `<dl class="usage-metrics"><div><dt><span data-i18n="ui.e1704a32311b">已记录 Token 总量</span></dt><dd>${format(data.total)}</dd></div><div><dt><span data-i18n="ui.2087c777c06f">输入</span></dt><dd>${format(data.input)}</dd></div><div><dt><span data-i18n="ui.fb04addb4c26">输出</span></dt><dd>${format(data.output)}</dd></div></dl>
        <p class="usage-note"><span data-i18n="ui.8c2aef22cc87">${format(data.calls)} 次调用 · ${format(data.unreported)} 次未报告总用量${total.started_at ? mailaiTemplate` · 开始记录于 ${new Date(total.started_at*1000).toLocaleDateString(currentI18nLanguage())}` : ''}。未报告不等于零消耗；总量以接口返回为准，缓存等明细不重复累加。</span></p>
        ${data.rows.length ? `<div class="usage-table" role="region" tabindex="0" aria-label="API / 模型" data-i18n-aria="ui.261852bad910"><table><thead><tr><th scope="col"><span data-i18n="ui.261852bad910">API / 模型</span></th><th scope="col"><span data-i18n="ui.2087c777c06f">输入</span></th><th scope="col"><span data-i18n="ui.fb04addb4c26">输出</span></th><th scope="col"><span data-i18n="ui.f5ff358ff802">总量</span></th><th scope="col"><span data-i18n="ui.b796358a78db">调用 / 未报告</span></th></tr></thead><tbody>${data.rows.map(row => `<tr><th scope="row"><b>${esc(row.provider)} · ${esc(row.model)}</b><small>${esc(row.endpoint)}</small></th><td>${format(row.input)}</td><td>${format(row.output)}</td><td>${format(row.total)}</td><td>${format(row.calls)} / ${format(row.unreported)}</td></tr>`).join('')}</tbody></table></div>` : "<p class=\"usage-empty\"><span data-i18n=\"ui.7e918f1e3f4d\">当前范围暂无调用记录。使用邮件 AI 功能后会自动累计。</span></p>"}`;
      if (markup !== lastMarkup) {
        const body = dialog.querySelector('#usage-body');
        const oldTable = body.querySelector('.usage-table');
        const focused = oldTable && document.activeElement === oldTable;
        const scrollLeft = oldTable?.scrollLeft ?? 0;
        body.innerHTML = markup;
        lastMarkup = markup;
        const table = body.querySelector('.usage-table');
        if (table) table.scrollLeft = scrollLeft;
        if (focused) (table || dialog.querySelector('#usage-period')).focus({preventScroll:true});
      }
    } catch (_) {
      if (dialog.open && gen === generation) {
        lastMarkup = '';
        mailaiBindUI(dialog.querySelector('#usage-body'), "textContent", () => (mailaiText('用量暂时无法读取，稍后会自动重试；不影响邮件使用。')));
      }
    }
  }
  energy.register('model-usage', refresh, 3000, visible);
  function requestUsage() {
    generation++;
    energy.run('model-usage', true);
  }
  trigger.onclick = event => { event.preventDefault(); event.stopPropagation(); dialog.showModal(); requestUsage(); };
  dialog.querySelector('[data-close-model-usage]').onclick = () => mailaiDismissDialog(dialog);
  dialog.addEventListener('close', () => trigger.focus());
  dialog.querySelectorAll('select').forEach(select => select.onchange = requestUsage);
  document.addEventListener('mailai:language-changed', requestUsage);
  // Direct navigation can also open AI settings. Ignore scrollbar class changes.
  let shown = visible();
  const watch = new MutationObserver(() => {
    if (shown === visible()) return;
    shown = visible();
    if (shown) requestUsage();
    else energy.refresh();
  });
  for (const node of [trigger.closest('.system-panel'), trigger.closest('#system-view'), dialog]) {
    if (node) watch.observe(node, {attributes:true, attributeFilter:['class','open']});
  }
  if (shown) requestUsage();
})();
