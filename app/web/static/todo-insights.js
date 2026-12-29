/* The todo center and the companion read the same account-scoped projection. */
(() => {
  const center = document.getElementById('todo-center');
  const list = document.getElementById('todo-list');
  const bubble = document.getElementById('mail-action-bubble');
  const account = () => activeMailAccount()?.id;
  const visible = () => !center.classList.contains('hidden') && todoCenterAccountId === account();
  const focused = () => visible() && center.dataset.todoView === 'insights';
  const endpoint = '/api/todo-insights';
  const labels = {
    reply: () => mailaiText('待回复'),
    contract: () => mailaiText('合同确认'),
    project: () => mailaiText('进度反馈'),
    review: () => mailaiText('项目回信待核实'),
    meeting: () => mailaiText('会议邀请'),
    parcel: () => mailaiText('快递通知'),
    daily: () => mailaiText('今日安排'),
    code: () => mailaiText('验证码'),
    followup: () => mailaiText('到期催办'),
    soon: () => mailaiText('会前 15 分钟'),
    deadline: () => mailaiText('待办即将到期'),
  };
  const prefKey = () => 'mailai.action-notices.v1.' + account();
  const read = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key)) || {};
    } catch {
      return {};
    }
  };
  const write = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  };
  const prefs = () => ({
    time: '08:00',
    quiet: false,
    start: '22:00',
    end: '07:00',
    privacy: true,
    ...read(prefKey()),
  });
  const button = (action, label, primary = false, glyph = '') =>
    `<button type="button" data-insight="${action}" class="${primary ? 'ia-primary' : ''}">${glyph ? desktopIcon(glyph) : ''}${esc(label)}</button>`;
  const source = (id, label = mailaiText('原邮件')) =>
    `<button type="button" data-todo-email="${Number(id)}">${desktopIcon('mail')}${esc(label)}</button>`;
  const fmt = (value) =>
    String(value || '')
      .replace('T', ' ')
      .slice(0, 16);
  const title = (a) => a.title || a.subject || a.sender || mailaiText('无主题');
  let data = null,
    owner = '',
    generation = 0,
    error = '',
    history = false,
    settings = false,
    lastMail,
    selectedKey = '';
  const current = () => (owner && owner === account() ? data : null);
  const active = () => (current()?.cards || []).filter((a) => a.state === 'open');
  function settingsView() {
    const p = prefs();
    const checkbox = (name, isSwitch = false) =>
      `<input type="checkbox" name="${name}" ${isSwitch ? 'role="switch"' : ''} ${p[name] !== false ? 'checked' : ''}>`;
    const choice = (key, label = labels[key]()) => `<label class="ia-choice">${checkbox(key)}${esc(label)}</label>`;
    const group = (heading, glyph, keys) =>
      `<section><h4>${desktopIcon(glyph)}${esc(heading)}</h4><div class="ia-choices">${keys.map((key) => choice(key)).join('')}</div></section>`;
    const time = (name, label) =>
      `<input type="time" name="${name}" required aria-label="${esc(label)}" value="${esc(p[name])}">`;
    const preference = (key, label, controls) =>
      `<div class="ia-preference">
        <label class="ia-switch">${checkbox(key, true)}${esc(label)}</label>
        <div class="ia-dependent">${controls}</div>
      </div>`;
    return `<section class="ia-settings" aria-label="${esc(mailaiText('气泡设置'))}">
      ${group(mailaiText('邮件动态'), 'mail', ['reply', 'contract', 'project', 'review', 'meeting', 'parcel'])}
      ${group(mailaiText('日程与跟进'), 'calendar', ['soon', 'deadline', 'followup'])}
      <section class="ia-preferences">
        <h4>${desktopIcon('pending')}${esc(mailaiText('时间与隐私'))}</h4>
        ${preference('daily', labels.daily(), time('time', mailaiText('今日安排提醒时间')))}
        ${preference('code', labels.code(), choice('privacy', mailaiText('隐藏验证码数字')))}
        ${preference('quiet', mailaiText('免打扰'), `${time('start', mailaiText('免打扰开始时间'))} – ${time('end', mailaiText('免打扰结束时间'))}`)}
      </section>
      <div class="ia-settings-note">
        <small>${esc(mailaiText('按邮箱自动保存。小邮在窗口可见时提醒，免打扰对所有上述气泡生效。'))}</small>
        ${button('collapse-settings', mailaiText('收起设置'), false, 'up')}
      </div>
    </section>`;
  }
  const dateFormats = new Map();
  function dateLabel(value, plan = false) {
    if (!value) return '';
    const raw = String(value);
    const dayOnly = raw.length === 10;
    const date = new Date(dayOnly ? raw + 'T00:00:00' : raw.replace(' ', 'T'));
    if (Number.isNaN(date.getTime())) return esc(fmt(value));
    const showDay = plan || dayOnly || localDateKey(date) !== localDateKey();
    const language = currentI18nLanguage();
    const key = [language, showDay, plan, dayOnly].join('/');
    if (!dateFormats.has(key))
      dateFormats.set(
        key,
        new Intl.DateTimeFormat(language, {
          ...(showDay ? { month: 'short', day: 'numeric' } : {}),
          ...(plan ? { weekday: 'short' } : {}),
          ...(dayOnly ? {} : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
        }),
      );
    const display = dateFormats.get(key);
    const label =
      plan && language === 'zh-CN'
        ? display
            .formatToParts(date)
            .map((part) => (part.type === 'weekday' ? ' ' : '') + part.value)
            .join('')
        : display.format(date);
    return `<time datetime="${date.toISOString()}" title="${esc(fmt(value))}">${esc(label)}</time>`;
  }
  function plan(d) {
    const rows = [
      ...d.due.map((t) => [t.at, t.title, 'task:' + t.id]),
      ...d.events.map((e) => [e.start, e.title, 'calendar', e.conflict]),
      ...d.followups.map((f) => [f.at, f.title, 'followups']),
    ].sort((a, b) => a[0].localeCompare(b[0]));
    if (!rows.length) return '';
    const preview = ([at, name, , conflict]) =>
      `${dateLabel(at, true)}<span class="ia-plan-title" data-user-content>${esc(name)}</span>${conflict ? `<b>${mailaiText('时间冲突')}</b>` : ''}`;
    const heading = `<strong>${desktopIcon('calendar')}${labels.daily()} · ${rows.length}</strong>${preview(rows[0])}${desktopIcon('next')}`;
    if (rows.length === 1)
      return `<div class="ia-plan"><button type="button" data-insight="${rows[0][2]}">${heading}</button></div>`;
    return `<details class="ia-plan"><summary>${heading}</summary>${rows
      .map((row) => `<button type="button" data-insight="${row[2]}">${preview(row)}</button>`)
      .join('')}</details>`;
  }
  function card(a) {
    const act = [];
    if (a.state === 'open') {
      if (a.uid) {
        for (const [v, label] of [
          ['accepted', mailaiText('接受')],
          ['tentative', mailaiText('暂定')],
          ['declined', mailaiText('拒绝')],
        ])
          act.push(button('rsvp:' + v, label, v === 'accepted'));
      } else if (a.kind === 'parcel') {
        act.push(button('track', mailaiText('查询物流'), true), source(a.email_id));
      } else {
        if (a.kind === 'contract') act.push(button('contract', mailaiText('条款与版本对比'), true));
        if (a.kind === 'review') act.push(button('chase', mailaiText('起草催办'), true));
        act.push(
          button('draft', mailaiText('小邮拟回复'), !act.length, 'spark'),
          button('reply', mailaiText('回复'), false, 'reply'),
        );
      }
      if (a.kind === 'meeting')
        act.push(
          a.start
            ? button('calendar', mailaiText('查看日程'))
            : button('schedule', mailaiText('确认时间并加入日程')),
        );
      if (!a.todo_id && ['contract', 'review', 'parcel'].includes(a.kind))
        act.push(button('resolved', a.kind === 'parcel' ? mailaiText('已签收') : mailaiText('确认已处理')));
      if (a.single_task && !a.todo_done)
        act.push(
          button('complete', a.kind === 'parcel' ? mailaiText('签收并完成待办') : mailaiText('完成关联待办')),
        );
      if (a.kind !== 'parcel') act.push(source(a.email_id));
      act.push(
        button('plan', a.todo_id ? mailaiText('管理待办') : mailaiText('加入待办')),
        button('later', mailaiText('1 小时后提醒')),
        button('dismiss', a.kind === 'reply' ? mailaiText('无需回复') : mailaiText('收起建议')),
      );
    } else {
      act.push(source(a.email_id));
      if (a.state === 'completed') act.push(button('plan', mailaiText('管理待办')));
      else act.push(button('restore', mailaiText('恢复提醒')));
    }
    const detail = [
      a.related?.length ? mailaiText('相关来信') + ' ' + (a.related.length + 1) : '',
      a.answered ? mailaiText('已回复，仍需核实') : '',
      a.state === 'later' ? fmt(a.until) : '',
      a.state === 'resolved' ? (a.kind === 'parcel' ? mailaiText('已签收') : mailaiText('已确认处理')) : '',
      a.todo_done ? mailaiText('待办已完成') : '',
    ].filter(Boolean);
    const glyph = a.todo_id && a.kind === 'contract' ? 'signed' : a.kind;
    const limit = a.kind === 'parcel' ? 2 : 3;
    const more = mailaiText('更多');
    const copyLabel = mailaiText('复制单号');
    const badge = a.todo_id ? desktopIcon('link') + mailaiText('已关联待办') : labels[a.kind]();
    return `<article class="ia-card" data-ia-key="${esc(a.key)}" data-kind="${esc(a.kind)}">
      <div class="ia-icon" ${a.todo_id ? `role="img" aria-label="${esc(labels[a.kind]())}" title="${esc(labels[a.kind]())}"` : 'aria-hidden="true"'}>${todoIcon(glyph)}</div>
      <div class="ia-heading">
        <h3 data-user-content>${esc(title(a))}</h3>
        <span class="ia-badge${a.todo_id ? ' ia-linked' : ''}">${badge}</span>
        <div class="ia-sender"><span data-user-content title="${esc(a.sender || '')}">${esc(a.sender || '')}</span>${dateLabel(a.date)}</div>
      </div>
      <div class="ia-body">
      ${detail.length ? `<small>${esc(detail.join(' · '))}</small>` : ''}
      ${a.start ? `<p data-user-content>${esc([fmt(a.start), fmt(a.end), a.location].filter(Boolean).join(' · '))}</p>` : ''}
      ${a.conflicts?.length ? `<strong class="ia-warn">${desktopIcon('warning')}${mailaiText('时间冲突')} · ${esc(a.conflicts.join(' / '))}</strong>` : ''}
      ${a.number ? `<div class="ia-tracking">${mailaiText('运单号')}<span data-user-content>${esc(a.number)}</span><button type="button" data-insight="copy" aria-label="${esc(copyLabel)}" title="${esc(copyLabel)}">${desktopIcon('copy')}</button></div>` : ''}
      ${a.excerpt && !a.number ? `<p data-user-content>${esc(a.excerpt)}</p>` : ''}
      ${a.uid ? `<small>${mailaiText('选择后打开回执草稿，发送成功才记录回复。')}</small>` : ''}
      <div class="ia-controls">${act.slice(0, limit).join('')}${act.length > limit ? `<details class="ia-extra"><summary title="${esc(more)}" aria-label="${esc(more)}">${desktopIcon('more')}</summary><div class="ia-controls">${act.slice(limit).join('')}</div></details>` : ''}</div>
      </div>
      <div class="ia-detail" aria-live="polite"></div>
    </article>`;
  }
  function render(host = list) {
    if (!focused()) return;
    const d = current();
    const items = (d?.cards || []).filter((a) => (history ? a.state !== 'open' : a.state === 'open'));
    document.getElementById('todo-center-summary').textContent =
      mailaiText('小邮根据本邮箱的邮件与日程整理。收起建议不会完成待办。');
    host.innerHTML = `<section class="ia-view">
      ${settings ? settingsView() : ''}
      ${error ? `<p role="alert">${esc(error)}</p>` : ''}
      ${d && !history ? plan(d) : ''}
      <div class="ia-toolbar">
        <h3>${history ? mailaiText('稍后与已收起') : mailaiText('待确认建议')} ${d ? items.length : ''}</h3>
        <div class="ia-controls">
          ${button('history', history ? mailaiText('返回待处理') : mailaiText('稍后与已收起'), false, history ? 'back' : 'history')}
          ${button('reload', mailaiText('刷新'), false, 'refresh')}
        </div>
      </div>
      <div class="ia-cards">${items.map(card).join('')}</div>
      ${items.length || error ? '' : `<div class="ia-empty">${d ? todoIcon('check') : ''}${d ? mailaiText('暂无相关事项') : mailaiText('正在整理本地邮件与日程…')}</div>`}
      <small>${mailaiText('查看近 30 天最多 400 封来信、已跟踪事项及未来 60 天日程。')}</small></section>`;
    if (selectedKey) {
      const target = host.querySelector(`[data-ia-key="${selectedKey}"]`);
      if (target) {
        target.scrollIntoView({ block: 'nearest' });
        target.querySelector('button')?.focus({ preventScroll: true });
        selectedKey = '';
      }
    }
  }
  async function load(id = account(), silent = false) {
    if (!id || id !== account()) return;
    const ticket = ++generation;
    try {
      const next = await api(endpoint, { accountId: id });
      if (ticket !== generation || id !== account()) return;
      const changed = JSON.stringify(data) !== JSON.stringify(next);
      data = next;
      owner = id;
      error = '';
      if (visible()) {
        window.mailaiTodoCounts?.();
        if (!silent || (changed && !list.querySelector('.ia-detail:not(:empty)') && !settings)) render();
      }
      schedule();
    } catch (err) {
      if (ticket === generation && id === account()) {
        error = mailaiSystemMessage(err.message);
        if (!silent) render();
      }
    }
  }
  const request = (id, key, action, params = {}) =>
    api(endpoint + '/' + key, {
      accountId: id,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...params }),
    });
  async function contract(article, id, a, run) {
    const detail = article.querySelector('.ia-detail');
    if (!run && detail.childElementCount) {
      detail.replaceChildren();
      return;
    }
    if (!run) {
      const { versions } = await request(id, a.key, 'contract');
      if (id !== account() || !article.isConnected) return;
      const option = (v) =>
        `<option value="${v.token}">${esc([fmt(v.date), v.name || mailaiText('邮件正文'), v.subject].filter(Boolean).join(' · '))}</option>`;
      const previous = versions.filter((v) => v.email_id !== a.email_id);
      detail.innerHTML = `<div class="ia-versions"><label>${mailaiText('当前版本')}<select>${versions
        .filter((v) => v.email_id === a.email_id)
        .map(option)
        .join('')}</select></label>
        <label>${mailaiText('选择同一发件人的历史版本')}<select><option value="">${previous.length ? mailaiText('只看当前条款') : mailaiText('没有可用旧版')}</option>${previous.map(option).join('')}</select></label>
        <div class="ia-controls">${button('compare', mailaiText('提取并核对'), true)}</div><div class="ia-result"></div></div>`;
      return;
    }
    const [cur, prior] = detail.querySelectorAll('select');
    const view = detail.querySelector('.ia-result');
    const current = cur.value,
      previous = prior.value;
    view.textContent = mailaiText('正在本机读取…');
    let result;
    try {
      result = await request(id, a.key, 'contract', { current, previous });
    } catch (err) {
      view.textContent = mailaiSystemMessage(err.message);
      return;
    }
    if (id !== account() || current !== cur.value || previous !== prior.value) return;
    const { terms, diff, note, old_note, truncated } = result;
    view.innerHTML = `<b>${mailaiText('关键原文摘录 · 请核对完整文件')}</b>
      <p>${terms.map(esc).join('<br>') || mailaiText('未匹配到关键条款')}</p>
      ${
        previous
          ? `<div class="ia-controls">${source(previous.split('.')[0], mailaiText('查看旧版原邮件'))}</div><b>${mailaiText('文字差异（− 旧版 / + 新版）')}</b>
      <pre data-user-content>${esc(diff || mailaiText('已提取文字中未发现差异'))}</pre>${truncated ? mailaiText('仅展示部分差异') : ''}`
          : ''
      }
      <small>${esc([note, old_note].filter(Boolean).join(' · '))}</small>`;
  }
  const tracking = {
    SF: 'https://www.sf-express.com/chn/sc/waybill/list',
    JD: 'https://www.jdl.com/',
    YT: 'https://www.yto.net.cn/',
    ZTO: 'https://www.zto.com/',
    STO: 'https://www.sto.cn/',
    YUNDA: 'https://www.yundaex.com/',
    EMS: 'https://www.ems.com.cn/',
    FEDEX: 'https://www.fedex.com/',
    UPS: 'https://www.ups.com/',
    DHL: 'https://www.dhl.com/',
  };
  async function copy(value) {
    await navigator.clipboard.writeText(value);
    toast(mailaiText('已复制'), 'success');
  }
  list.addEventListener('change', (e) => {
    if (e.target.closest('.ia-versions'))
      e.target.closest('.ia-versions').querySelector('.ia-result').replaceChildren();
    if (!e.target.matches('.ia-settings input[name]')) return;
    const input = e.target;
    if (input.type === 'time' && !input.value) {
      input.value = prefs()[input.name];
      return;
    }
    write(prefKey(), { ...prefs(), [input.name]: input.type === 'checkbox' ? input.checked : input.value });
    hideBubble();
    if (input.name === 'code' && !input.checked) codes = [];
  });
  const settingsButton = center.querySelector('[data-insight="settings"]');
  function closeSettings() {
    settings = false;
    settingsButton.setAttribute('aria-expanded', 'false');
    list.querySelector('.ia-settings')?.remove();
  }
  settingsButton.addEventListener('click', () => {
    if (settings && focused()) return closeSettings();
    document.getElementById('task-notices').close();
    if (!focused()) window.mailaiTodoTab('insights');
    settings = true;
    settingsButton.setAttribute('aria-expanded', 'true');
    list.querySelector('.ia-view')?.insertAdjacentHTML('afterbegin', settingsView());
    list.scrollTop = 0;
  });
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-insight]');
    if (!btn || btn.disabled || !focused()) return;
    const id = account(),
      article = btn.closest('[data-ia-key]');
    const [action, arg] = btn.dataset.insight.split(':');
    const a = current()?.cards.find((x) => x.key === article?.dataset.iaKey);
    btn.disabled = true;
    try {
      if (action === 'collapse-settings') {
        closeSettings();
        settingsButton.focus({ preventScroll: true });
        return;
      }
      if (action === 'history') {
        history = !history;
        render();
        list.scrollTop = 0;
        return;
      }
      if (action === 'reload') return await load(id);
      if (action === 'task') return await window.openTaskPlanner({ todoId: Number(arg), accountId: id });
      if (action === 'calendar') return window.openCalendarTimeline();
      if (action === 'followups') {
        window.mailaiTodoTab('followups');
        return;
      }
      if (!a) return await load(id);
      if (action === 'schedule') {
        return window.openCalendarTimeline({
          emailId: a.email_id,
          accountId: id,
          title: title(a),
          excerpt: a.excerpt,
        });
      }
      if (action === 'complete') {
        const task = todoCenterRows.find((t) => t.id === a.todo_id);
        if (!task || task.status === 'done' || !a.single_task) return await load(id);
        if (!await mailaiAsk({host:center.querySelector('.todo-center-card'),
          title:mailaiText('确认完成这项待办？'), message:task.title})) return;
        if (id !== account()) return;
        await api('/api/todos/' + a.todo_id + '/done', { accountId: id, method: 'POST' });
        window.mailaiTasksChanged(id);
        taskNotice(mailaiText('已完成关联待办'), mailaiText('撤销'), async () => {
          await api('/api/todos/' + a.todo_id + '/reopen', { accountId: id, method: 'POST' });
          window.mailaiTasksChanged(id);
        });
        return;
      }
      if (action === 'plan')
        return await window.openTaskPlanner({
          emailId: a.email_id,
          todoId: a.todo_id,
          title: title(a),
          kind: a.kind === 'contract' ? 'decision' : 'execution',
          accountId: id,
        });
      if (action === 'contract' || action === 'compare')
        return await contract(article, id, a, action === 'compare');
      if (action === 'copy') return await copy(a.number);
      if (action === 'track') {
        if (!tracking[a.carrier]) {
          await copy(a.number);
          toast(mailaiText('未识别承运商，请到物流官网粘贴单号查询'), 'warn');
          return;
        }
        const opening = openExternalLink(tracking[a.carrier]);
        await Promise.all([opening, copy(a.number)]);
        return;
      }
      if (action === 'rsvp') {
        const draft = await request(id, a.key, 'rsvp', { choice: arg });
        if (id !== account() || !article.isConnected || !focused()) return;
        closeTodoCenter();
        await openCompose({ ...draft, body_html: esc(draft.body).replace(/\n/g, '<br>'), account_id: id });
        return;
      }
      if (['reply', 'draft', 'chase'].includes(action)) {
        const item = await request(id, a.key, 'check');
        if (id !== account() || !article.isConnected || !focused() || item.state !== 'open') return;
        if (action === 'chase') return await window.mailaiDraftFollowup(a.sent_id, id, { tone: 'polite' });
        if (action === 'draft' && assistantController)
          return toast(mailaiText('请先等待当前回答完成，或停止生成'), 'warn');
        closeTodoCenter();
        if (action === 'reply') {
          await goToAssistantEmail(a.email_id);
          if (id === account() && Number(selectedEmailDetail?.id) === a.email_id) await composeFromEmail('reply');
        } else {
          openAssistant();
          window.showSecretaryChat?.();
          const prompt = ['project', 'review'].includes(a.kind)
            ? mailaiText('根据往来梳理项目进展、尚未解决的问题和承诺时间，起草回复草稿。未核实的进度不要编造。')
            : mailaiText('请结合往来起草回复草稿，不替我确认未核实的事项。');
          askAssistant(prompt, [a.email_id, ...(a.related || []).slice(0, 5)]);
        }
        return;
      }
      await request(id, a.key, action);
      if (id !== account()) return;
      if (['later', 'restore'].includes(action)) forget('item:' + a.key);
      await load(id);
    } catch (err) {
      if (id === account()) toast(mailaiSystemMessage(err.message), 'warn');
    } finally {
      btn.disabled = false;
    }
  });
  // Store delivery receipts, never message text or codes. All times are local.
  let shown = null,
    timer,
    nextTimer,
    codes = [],
    codeTicket = 0,
    nextAllowed = 0;
  const noticeKey = () => prefKey() + '.delivered';
  const forget = (k) => {
    const seen = read(noticeKey());
    delete seen[k];
    write(noticeKey(), seen);
  };
  function remember(key, until) {
    const seen = read(noticeKey());
    for (const k of Object.keys(seen)) if (seen[k] <= Date.now()) delete seen[k];
    seen[key] = until;
    write(noticeKey(), seen);
  }
  // Fold a non-urgent reminder into the existing Todo control while reading results.
  // Its original expiry and snooze state remain authoritative.
  const todoButton=document.getElementById('btn-todos');
  const workspace=document.querySelector('.layout');
  const reader=document.getElementById('reading-content');
  let quietUntil=0, idleTimer=0, pressedPointer=null;
  function syncBubble() {
    if(!shown||bubble.contains(document.activeElement))return;
    if(shown.kind==='code'){startDisplayTimer();return;}
    const editing=document.activeElement?.matches('input:not([type=button]),textarea,[contenteditable=true]');
    // A focus change between pointerdown and pointerup must never put a new
    // hit target under the pointer. Editing and setup stay quiet until closed.
    const remaining=quietUntil-Date.now();
    // Use the existing toolbar reminder while the daily summary would cover
    // most of an open message. Urgent notifications keep their normal priority.
    const narrowReader=shown.kind==='daily' && reader.clientWidth>0 && reader.clientWidth<440;
    const quiet=Boolean(narrowReader || editing || currentFilter.search || remaining>0 ||
      document.body.classList.contains('compose-open') || workspace?.classList.contains('hidden') ||
      (bubble.hidden && pressedPointer!==null));
    clearTimeout(idleTimer);
    if(remaining>0)idleTimer=setTimeout(syncBubble,remaining+20);
    bubble.hidden=quiet;
    if(quiet){
      todoButton.dataset.reminder=labels[shown.kind]();
      todoButton.setAttribute('aria-description',labels[shown.kind]());
    }else{
      clearMarker();
      startDisplayTimer();
    }
  }
  // Don't consume a reminder's display time if it first arrived during a search.
  function startDisplayTimer(){
    if(shown.displayed)return;
    shown.displayed=true;
    const now=Date.now();
    remember(shown.key,shown.expires||now+32*86400000);
    nextAllowed=now+60000;
    const duration=shown.kind==='code'?Math.min(45000,shown.expires-now):16000;
    timer=setTimeout(()=>{
      hideBubble(true);
      schedule();
    },duration);
  }
  function clearMarker(){
    delete todoButton.dataset.reminder;
    todoButton.removeAttribute('aria-description');
  }
  function readingResults(){
    if(!shown||shown.kind==='code')return;
    quietUntil=Date.now()+1300;
    syncBubble();
  }
  document.addEventListener('pointerdown',event=>{
    if(event.isPrimary&&!bubble.contains(event.target))pressedPointer=event.pointerId;
  },true);
  function endPress(event){
    if(event.type!=='blur'&&pressedPointer!==event.pointerId)return;
    pressedPointer=null;
    if(shown&&bubble.hidden&&shown.kind!=='code'){
      quietUntil=Math.max(quietUntil,Date.now()+250);
      syncBubble();
    }
  }
  document.addEventListener('pointerup',endPress,true);
  document.addEventListener('pointercancel',endPress,true);
  window.addEventListener('blur',endPress);
  document.getElementById('email-list').addEventListener('scroll',readingResults,{passive:true});
  // The companion also observes the bubble. Resize it after the reader's
  // layout pass so a narrow window can fold the notice into the toolbar.
  new ResizeObserver(()=>{
    const notice=shown;
    if(notice?.kind==='daily') requestAnimationFrame(()=>{if(shown===notice)syncBubble();});
  }).observe(reader);
  document.addEventListener('focusin',syncBubble);
  document.addEventListener('focusout',()=>{if(shown)queueMicrotask(syncBubble);});
  // Remember the entry point only when the user actually enters the notification.
  bubble.addEventListener('focusin', (event) => {
    if (shown && !bubble.contains(event.relatedTarget)) shown.returnFocus = event.relatedTarget;
  });
  function hideBubble(restoreFocus = false) {
    const shouldRestore = restoreFocus && shown?.id === account() && bubble.contains(document.activeElement) && !blocked();
    const target = shown?.returnFocus;
    clearTimeout(timer);
    clearTimeout(idleTimer);
    clearMarker();
    shown = null;
    bubble.hidden = true;
    bubble.replaceChildren();
    if (shouldRestore) {
      if (target?.isConnected) target.focus?.({ preventScroll: true });
      if (document.activeElement === document.body) document.getElementById('assistant-orb')?.focus({ preventScroll: true });
    }
  }
  function reset() {
    ++generation;
    ++codeTicket;
    owner = '';
    data = null;
    lastMail = undefined;
    codes = [];
    error = '';
    history = false;
    closeSettings();
    selectedKey = '';
    nextAllowed = 0;
    hideBubble();
    if (list.querySelector('.ia-view')) list.replaceChildren();
  }
  function allowed(p) {
    const now = new Date(),
      hour = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    return !p.quiet || !(p.start < p.end ? hour >= p.start && hour < p.end : hour >= p.start || hour < p.end);
  }
  function blocked() {
    return (
      document.hidden ||
      document.body.matches('.assistant-visible,.modal-open,.companion-paused') ||
      document.querySelector('dialog[open]') ||
      !document.getElementById('assistant-orb')?.getClientRects().length
    );
  }
  function options() {
    const d = current(),
      p = prefs(),
      now = Date.now(),
      items = [];
    const add = (kind, key, text, extra = {}) => {
      if (p[kind] !== false) items.push({ kind, key, text, ...extra });
    };
    for (const c of codes)
      if (c.expires > now) add('code', 'otp:' + c.email_id, c.sender, { code: c.code, expires: c.expires });
    if (!d || !d.notify || d.today !== localDateKey()) return items;
    for (const a of active()) {
      if ((a.until && Date.parse(a.until) <= now) || (a.fresh && now - Date.parse(a.received) < 3600000))
        add(a.kind, 'item:' + a.key, title(a), { card: a });
    }
    for (const e of d.events) {
      const diff = Date.parse(e.start) - now;
      if (diff > 0 && diff <= 900000)
        add('soon', 'soon:' + e.id + ':' + e.start, fmt(e.start) + ' · ' + e.title, { calendar: true });
    }
    for (const task of d.due) {
      const at = Date.parse(task.reminder || task.deadline + 'T23:59:59');
      if (at > now && at - now <= 3600000)
        add('deadline', 'due:' + task.id + ':' + at, task.title, { task: task.id });
    }
    for (const f of d.followups) add('followup', 'follow:' + f.id + ':' + f.at, f.title, { followup: true });
    const first =
      d.due[0]?.title || d.events[0]?.title || d.followups[0]?.title || (active()[0] && title(active()[0]));
    if (first && now >= Date.parse(d.today + 'T' + p.time) && !document.querySelector('#reading-content .inbox-answer')) {
      const counts = [
        mailaiText('待办') + ' ' + d.due.length,
        mailaiText('日程') + ' ' + d.events.length,
        mailaiText('待催办') + ' ' + d.followups.length,
        mailaiText('待确认建议') + ' ' + active().length,
      ];
      add('daily', 'daily:' + d.today, counts.join(' · '), { first });
    }
    return items;
  }
  let waitingForDock = false;
  function schedule() {
    clearTimeout(nextTimer);
    // Start the reminder's display time only once the real companion is visible.
    if (waitingForDock) return;
    const splash = document.getElementById('app-preloader');
    if (splash) {
      waitingForDock = true;
      const dock = new MutationObserver(() => {
        if (splash.isConnected) return;
        dock.disconnect();
        waitingForDock = false;
        schedule();
      });
      dock.observe(splash.parentNode, { childList: true });
      return;
    }
    const p = prefs(),
      now = Date.now();
    if (blocked() || !allowed(p) || !account()) {
      hideBubble();
      return;
    }
    const seen = read(noticeKey()),
      queue = options();
    const priority = { code: 0, soon: 1, deadline: 2, daily: 3 };
    queue.sort((a, b) => (priority[a.kind] ?? 4) - (priority[b.kind] ?? 4));
    codes = codes.filter((c) => c.expires > now);
    if (shown && !queue.some((x) => x.key === shown.key)) hideBubble();
    const item = queue.find((x) => !(seen[x.key] > now));
    if (!item) return;
    if (shown && (shown.kind === 'code' || item.kind !== 'code')) return;
    if (item.kind !== 'code' && now < nextAllowed) {
      nextTimer = setTimeout(schedule, nextAllowed - now + 10);
      return;
    }
    hideBubble();
    shown = { ...item, id: account() };
    const otp = item.kind === 'code',
      parcel = item.kind === 'parcel';
    const identity = activeMailAccount()?.user || '';
    bubble.innerHTML = `<div class="ia-bubble-head"><b>${labels[item.kind]()}</b><button type="button" data-insight="close" data-i18n-aria="dlg.close" aria-label="${esc(mailaiText('关闭'))}">${desktopIcon('close')}</button></div>
      <small data-user-content>${esc(identity)}</small><div data-user-content>${esc(item.text)}</div>
      ${item.first ? `<p data-user-content>${mailaiText('优先查看')} · ${esc(item.first)}</p>` : ''}
      ${otp ? `<strong class="ia-number">${p.privacy ? '••••••' : esc(item.code)}</strong>` : ''}
      ${parcel ? `<strong class="ia-number">${esc(item.card.number)}</strong>` : ''}
      <div class="ia-controls">${otp || parcel ? button('copy', otp ? mailaiText('复制验证码') : mailaiText('复制单号'), true) : ''}
        ${otp ? (p.privacy ? button('show', mailaiText('显示')) : '') : button('open', item.first ? mailaiText('查看今日安排') : mailaiText('查看'), !parcel)}
        ${otp ? '' : button('delay', mailaiText('稍后提醒'))}</div>`;
    bubble.hidden = !otp && pressedPointer!==null;
    syncBubble();
  }
  bubble.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-insight]'),
      item = shown;
    if (!btn || !item || item.id !== account() || item.expires <= Date.now()) {
      hideBubble(true);
      return;
    }
    try {
      const op = btn.dataset.insight;
      if (op === 'show') {
        bubble.querySelector('.ia-number').textContent = item.code;
        if (document.activeElement === btn) bubble.querySelector('[data-insight=copy]').focus({ preventScroll: true });
        btn.remove();
        return;
      }
      if (op === 'copy') {
        await copy(item.code || item.card.number);
        if (item !== shown || item.id !== account()) return;
      }
      hideBubble(op !== 'open');
      if (op === 'delay') remember(item.key, Date.now() + (item.kind === 'soon' ? 300000 : 600000));
      if (op === 'open') {
        if (item.calendar) return window.openCalendarTimeline();
        if (item.task) return window.openTaskPlanner({ todoId: item.task, accountId: item.id });
        history = false;
        closeSettings();
        selectedKey = item.card?.key || '';
        return await openTodoCenter({ view: item.followup ? 'followups' : 'insights' });
      }
      schedule();
    } catch (err) {
      toast(mailaiSystemMessage(err.message), 'warn');
    }
  });
  async function fetchCodes(id) {
    const ticket = ++codeTicket;
    if (!id || id !== account() || document.hidden || prefs().code === false || !allowed(prefs())) return;
    try {
      const rows = await api(endpoint + '/codes', { accountId: id, cache: 'no-store' });
      if (ticket !== codeTicket || id !== account() || document.hidden) return;
      codes = Array.isArray(rows) ? rows : [];
      schedule();
    } catch {
      if (ticket === codeTicket) {
        codes = [];
        if (shown?.kind === 'code') hideBubble();
      }
    }
  }
  function arrival(id, latest) {
    if (!id || id !== account() || document.hidden) return;
    if (owner && owner !== id) reset();
    if (lastMail !== latest || !current() || codes.length) {
      lastMail = latest;
      void fetchCodes(id);
    }
    void load(id, true);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hideBubble();
      codes = [];
      ++codeTicket;
    } else {
      void fetchCodes(account());
      void load(account(), true);
    }
  });
  document.addEventListener('mailai:language-changed', () => {
    hideBubble();
    render();
  });
  const visibilityObserver=new MutationObserver(()=>{
    if(!shown)return;
    if(blocked())hideBubble();
    else syncBubble();
  });
  for(const host of [document.body,workspace]){
    if(host)visibilityObserver.observe(host,{attributes:true,attributeFilter:['class']});
  }
  window.addEventListener('mailai-tasks-changed', () => {
    if (!visible()) void load(account(), true);
  });
  window.todoInsights = {
    readingInline() { if (shown?.kind === 'daily') hideBubble(); },
    syncBubble,
    load,
    render,
    closeSettings,
    arrival,
    reset,
    count: () => (current() ? active().length : null),
  };
})();
