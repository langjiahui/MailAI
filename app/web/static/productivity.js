/* Local productivity: explicit account ownership, stale-response guards, recoverable edits. */
(() => {
  const labels = {
    get unhandled() { return mailaiText("未处理"); },
    get reply() { return mailaiText("待回复"); },
    get waiting() { return mailaiText("等待对方"); },
    get later() { return mailaiText("稍后处理"); },
    get done() { return mailaiText("已处理"); },
  };
  let prefs = {};
  try {
    prefs = JSON.parse(
      localStorage.getItem("mailai.productivity.preferences.v1") || "{}",
    );
  } catch (_) {}
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) prefs = {};
  const savePreference = (key, value) => {
    const previous = prefs[key];
    prefs[key] = value;
    try {
      localStorage.setItem(
        "mailai.productivity.preferences.v1",
        JSON.stringify(prefs),
      );
      return true;
    } catch (error) {
      prefs[key] = previous;
      toast(mailaiText("显示偏好未保存，请稍后重试"), "warn");
      return false;
    }
  };
  const state = {
    view: "all",
    conversations: false,
    compact: false,
    workflow: new Map(),
    revision: 0,
    account: "",
    senders: new Map(),
    loadedAccounts: new Set(),
  };
  const owner = () => activeMailAccount()?.id || "";
  const json = (data) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const button = (text, action, extra = "") =>
    `<button type="button" data-productivity-action="${action}" ${extra}>${mailaiLabelHTML(text)}</button>`;
  let dialog,
    dialogClosed = Promise.resolve(),
    modalRevision = 0,
    dialogAccount = "",
    returnFocus;
  const msg = (text, error = false) => {
    const node = dialog?.querySelector("[data-message]");
    if (node) {
      node.textContent = text;
      node.className = error ? "productivity-error" : "productivity-hint";
    }
  };
  const busy = async (node, fn) => {
    if (node?.disabled) return;
    const rev = modalRevision;
    node && (node.disabled = true);
    node?.setAttribute("aria-busy", "true");
    node?.classList.add("motion-working");
    try {
      return await fn();
    } catch (error) {
      if (live(rev)) msg(mailaiSystemMessage(error.message), true);
      toast(mailaiSystemMessage(error.message), "error");
    } finally {
      if (node?.isConnected) {
        node.disabled = false;
        node.removeAttribute("aria-busy");
        node.classList.remove("motion-working");
      }
    }
  };
  // Bind loading feedback to the original nodes, so closing or replacing a
  // dialog cannot let an old request clear the next screen's state.
  async function panelRequest(rev, label, path, options) {
    const status = dialog.querySelector("[data-message]");
    const controls = [...dialog.querySelectorAll(".productivity-body button")]
      .map(node => [node, node.disabled]);
    controls.forEach(([node]) => { node.disabled = true; });
    status.textContent = label;
    const finish = window.mailaiMotion.pending(status);
    try { return await api(path, options); }
    finally {
      finish();
      controls.forEach(([node, disabled]) => { if (node.isConnected) node.disabled = disabled; });
      if (live(rev)) status.textContent = "";
    }
  }
  function open(title, body, account = owner()) {
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "productivity-dialog";
      dialog.className = "productivity-dialog";
      dialog.setAttribute("aria-labelledby", "productivity-title");
      document.body.append(dialog);
      dialog.addEventListener("close", () => {
        // Native close events are queued: another panel may already be open.
        if (dialog.open) return;
        document
          .querySelector(".search-filter-button")
          ?.setAttribute("aria-expanded", "false");
        ++modalRevision;
        returnFocus?.isConnected && returnFocus.focus();
      });
      dialog.addEventListener("click", (event) => {
        if (
          event.target === dialog &&
          event.offsetX >= 0 &&
          event.offsetY >= 0
        ) {
          const rect = dialog.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            mailaiDismissDialog(dialog);
        }
      });
    }
    mailaiKeepDialogOpen(dialog);
    ++modalRevision;
    document
      .querySelector(".search-filter-button")
      ?.setAttribute("aria-expanded", String(title === mailaiText("高级搜索")));
    dialogAccount = account;
    if (!dialog.open) returnFocus = document.activeElement;
    dialog.classList.remove("productivity-search-results-ready", "advanced-search-collapsed");
    dialog.dataset.panel = "";
    dialog.innerHTML = `<header><h2 id="productivity-title">${mailaiLabelHTML(title)}</h2><button type="button" data-close-productivity aria-label="关闭${esc(title)}" data-i18n-aria="ui.3f92dbe70cb4" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><div class="productivity-body"><p class="productivity-hint" data-account-label></p>${body}<p data-message role="status" aria-live="polite"></p></div>`;
    const accountRow = _systemConfig?.accounts?.find((a) => a.id === account);
    mailaiBindUI(dialog.querySelector("[data-account-label]"), "textContent", () => (mailaiTemplate`${accountRow?.user || mailaiText("当前邮箱")} · 数据保存在本机`));
    dialog.querySelector("[data-close-productivity]").onclick = () =>
      mailaiDismissDialog(dialog);
    if (!dialog.open) {
      dialogClosed = new Promise(resolve => {
        const settled = () => { if (dialog.open) return;dialog.removeEventListener('close',settled);resolve(); };
        dialog.addEventListener('close',settled);
      });
      dialog.showModal();
    }
    (
      dialog.querySelector(
        "input:not([type=checkbox]):not([type=hidden]),textarea",
      ) || dialog.querySelector("[data-close-productivity]")
    ).focus();
    return modalRevision;
  }
  const live = (rev) => dialog?.open && modalRevision === rev;
  function refresh() {
    emailListRenderSignature = "";
    applyFilters({ silent: true });
  }
  function updateWorkflowRows() {
    let changed = false;
    const defaults = {
      handle_state: "unhandled",
      snoozed_until: "",
      followup_at: "",
      focus_override: "",
    };
    for (const e of allEmails) {
      const account = e._account_id || owner();
      if (!state.loadedAccounts.has(account)) continue;
      const next = state.workflow.get(`${account}:${e.id}`) || defaults;
      if (e.handle_state === next.handle_state && e.snoozed_until === next.snoozed_until &&
          e.followup_at === next.followup_at && e.focus_override === next.focus_override) continue;
      Object.assign(e, next);
      changed = true;
    }
    return changed;
  }
  async function loadWorkflow() {
    const account = owner(),
      revision = ++state.revision;
    const accounts = unifiedMailbox
      ? (_systemConfig?.accounts || []).map((a) => a.id)
      : [account];
    const results = await Promise.allSettled(
      accounts.map((id) =>
        api("/api/productivity/workflow", { accountId: id }),
      ),
    );
    if (account !== owner() || revision !== state.revision) return;
    const snapshot =
      account +
      String(unifiedMailbox) +
      JSON.stringify(
        results.map((result) =>
          result.status === "fulfilled" ? result.value : null,
        ),
      );
    if (state.workflowSnapshot === snapshot) return;
    state.workflowSnapshot = snapshot;
    state.account = account;
    state.workflow.clear();
    state.senders.clear();
    state.loadedAccounts.clear();
    results.forEach((result, i) => {
      if (result.status === "fulfilled") {
        state.loadedAccounts.add(accounts[i]);
        for (const row of result.value.items)
          state.workflow.set(`${accounts[i]}:${row.id}`, row);
        for (const sender of result.value.senders || [])
          state.senders.set(`${accounts[i]}:${sender.address}`, sender.choice);
      } else console.warn("处理状态未更新", result.reason.message);
    });
    const rowsChanged = updateWorkflowRows();
    // A background workflow response may arrive while another folder is loading
    // or showing a retry. Only repaint the currently loaded page in that case.
    if (window.mailaiMailboxStore?.supports()) {
      // The first page already contains workflow fields. Avoid rebuilding the
      // sidebar and list for an identical startup response. Later refreshes may
      // follow an optimistic edit, and focused views depend on sender rules.
      const unchangedStartup = revision === 1 && !rowsChanged && state.view === "all" &&
        !specialMailbox && !currentFilter.search && !selectedEmailDetail;
      if (!unchangedStartup) window.mailaiMailboxStore.rendered();
    } else applyFilters({silent:true});
    if (selectedEmailDetail) {
      const row = allEmails.find(
        (item) =>
          item.id === selectedEmailDetail.id &&
          (!item._account_id || item._account_id === owner()),
      );
      if (row)
        for (const key of [
          "handle_state",
          "snoozed_until",
          "followup_at",
          "focus_override",
        ])
          selectedEmailDetail[key] = row[key];
      decorateReading();
    }
  }
  window.mailaiProductivityQuery = () => {
    if (state.navigation !== mailboxNavigationRevision) {
      state.navigation = mailboxNavigationRevision;
      state.view = "all";
      const select = document.getElementById('productivity-workflow-filter');
      if (select) select.value = 'all';
    }
    return {workflow:state.view,conversations:state.conversations};
  };
  window.mailaiProductivityFilter = (rows) => {
    window.mailaiProductivityQuery();
    if (specialMailbox) return rows;
    let result = rows;
    if (state.view === "focus")
      result = result.filter(
        (e) =>
          e.focus_override === "focus" ||
          (!e.focus_override &&
            (state.senders.get(
              `${e._account_id || owner()}:${(e.from_addr || "").toLowerCase()}`,
            ) === "focus" ||
              (e.priority === "高" &&
                state.senders.get(
                  `${e._account_id || owner()}:${(e.from_addr || "").toLowerCase()}`,
                ) !== "other"))),
      );
    else if (state.view !== "all")
      result = result.filter(
        (e) => (e.handle_state || "unhandled") === state.view,
      );
    return result;
  };
  window.mailaiProductivityList = (rows) => {
    if (specialMailbox || !state.conversations) return rows;
    const result = rows;
    const groups = new Map();
    for (const row of result) {
      const key = `${row._account_id || owner()}:${row.thread_id || row.message_id || "single-" + row.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.values()].map((group) => ({
      ...group[0],
      _conversationCount: group.reduce((count,row)=>count+(row._conversationCount || 1),0),
    }));
  };
  window.mailaiProductivityTitle = (title) =>
    state.view === "all" || specialMailbox
      ? title
      : title +
        " · " +
        (state.view === "focus" ? mailaiText("重点邮件") : labels[state.view]);
  window.mailaiProductivityTags = (e) =>
    `${e.handle_state && e.handle_state !== "unhandled" ? `<span class="tag productivity-workflow-tag">${esc(labels[e.handle_state])}${e.snoozed_until ? " · " + esc(new Date(e.snoozed_until).toLocaleString(currentI18nLanguage(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })) : ""}</span>` : ""}${e._conversationCount > 1 ? `<span class="tag"><span data-i18n="ui.fe45d0bffff4">${e._conversationCount} 封往来</span></span>` : ""}`;
  function initControls() {
    // Each tool lives in its own panel; the mailbox list has one filter trigger.
    const entry = (host, label, action) => {
      if (!host) return;
      const node = document.createElement("button");
      node.type = "button";
      node.className = "productivity-panel-entry";
      const source = mailaiCopySource(label);
      mailaiBindUI(node, "textContent", () => mailaiText(source));
      node.onclick = action;
      host.append(node);
    };
    entry(document.querySelector(".contact-center-tools"), mailaiText("导入 / 导出"), () => contacts(contactAccountId()));
    entry(document.querySelector(".attachment-center-tools"), mailaiText("查找文件内容"), () => attachments(attachmentCenterAccountId));
    entry(document.querySelector(".attachment-center-tools"), mailaiText("已分享文件"), () => shares(attachmentCenterAccountId));
    entry(document.querySelector(".task-account-picker"), mailaiText("发信跟进"), () => followups(taskCenterScope()));
    entry(document.getElementById("todo-extra-actions"), mailaiText("日历文件"), () => calendar(todoCenterAccountId));
    const filter = document.getElementById("btn-filter-panel");
    document.querySelector(".list-sort").prepend(filter);
    const task = document.getElementById("btn-task-center");
    task.className = "nav-action productivity-outbox-entry";
    task.removeAttribute("data-i18n");
    task.innerHTML = "<svg class=\"nav-icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 14v5h16v-5\"/><path class=\"task-activity-arrow\" d=\"M12 14V4m-4 4 4-4 4 4\"/></svg><i class=\"task-sync-indicator\" data-task-sync-indicator aria-hidden=\"true\" hidden></i><i data-task-count hidden></i>";
    mailaiBindUI(task, "@aria-label", () => (mailaiText("任务与发件箱")));
    mailaiBindUI(task, "title", () => (mailaiText("任务与发件箱")));
    document.querySelector(".nav-system-cluster").prepend(task);
    const workflow = document.createElement('label');
    workflow.className = 'filter-select-row';
    workflow.setAttribute('data-i18n-title', 'ui.a934c3c3dadb');
    workflow.setAttribute('title', mailaiText('按重要程度或处理标记筛选'));
    workflow.innerHTML = "<span><b><span data-i18n=\"ui.932ea885da06\">邮件范围</span></b><small><span data-i18n=\"ui.a934c3c3dadb\">按重要程度或处理标记筛选</span></small></span><select id=\"productivity-workflow-filter\"><option value=\"all\" data-i18n=\"ui.fe595850aebb\">全部邮件</option><option value=\"focus\" data-i18n=\"ui.17cf368141bb\">重点邮件</option><option value=\"reply\" data-i18n=\"ui.e54bd4a29208\">待回复</option><option value=\"waiting\" data-i18n=\"ui.cb6833fbc011\">等待对方</option><option value=\"later\" data-i18n=\"ui.bf639a51feec\">稍后处理</option><option value=\"done\" data-i18n=\"ui.59f6c8369293\">已处理</option></select>";
    document.querySelector('.filter-form').prepend(workflow);
    const select = workflow.querySelector('select');
    select.onchange = () => { state.navigation = mailboxNavigationRevision; state.view = select.value; clearMailSelection(); refresh(); window.mailaiWorkflowChanged?.(); };
    window.mailaiWorkflowFilterLabel = () => !specialMailbox && state.view !== 'all' ? state.view === 'focus' ? mailaiText('重点邮件') : labels[state.view] : '';
    window.mailaiSetWorkflowFilter = value => { state.navigation = mailboxNavigationRevision; state.view = value; select.value = value; };
    window.mailaiClearWorkflowFilter = () => window.mailaiSetWorkflowFilter('all');
    document.getElementById('btn-reset-filter').addEventListener('click', window.mailaiClearWorkflowFilter);
    const searchBtn = document.createElement("button");
    searchBtn.type = "button";
    searchBtn.className = "search-filter-button";
    searchBtn.innerHTML =
      '<svg viewBox="0 0 20 20" aria-hidden="true"><g><path d="M3 5.5h5m4 0h5"/><circle cx="10" cy="5.5" r="2"/></g><g><path d="M3 10h2m4 0h8"/><circle cx="7" cy="10" r="2"/></g><g><path d="M3 14.5h8m4 0h2"/><circle cx="13" cy="14.5" r="2"/></g></svg>';
    mailaiBindUI(searchBtn, "title", () => (mailaiText("高级搜索")));
    searchBtn.setAttribute("aria-haspopup", "dialog");
    searchBtn.setAttribute("aria-controls", "productivity-dialog");
    searchBtn.setAttribute("aria-expanded", "false");
    mailaiBindUI(searchBtn, "@aria-label", () => (mailaiText("高级搜索与保存搜索")));
    searchBtn.onclick = () => openListSearch(searchBtn);
    document.querySelector(".global-search").append(searchBtn);
    for (const nav of ["risk-nav", "category-nav"]) {
      const section = document.getElementById(nav)?.closest(".nav-group");
      const title = section?.querySelector(".nav-title");
      if (!title) continue;
      const toggle = document.createElement("button");
      toggle.className = "productivity-nav-toggle";
      toggle.type = "button";
      toggle.innerHTML = title.innerHTML + '<span aria-hidden="true">⌃</span>';
      toggle.setAttribute("aria-expanded", "true");
      title.replaceChildren(toggle);
      toggle
        .querySelectorAll(".facet-scope-label")
        .forEach((node) => node.removeAttribute("data-i18n"));
      const initiallyOpen = prefs[nav] !== false;
      document.getElementById(nav).hidden = !initiallyOpen;
      toggle.setAttribute("aria-expanded", String(initiallyOpen));
      toggle.lastElementChild.textContent = initiallyOpen ? "⌃" : "⌄";
      toggle.onclick = () => {
        const content = document.getElementById(nav);
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        if (!savePreference(nav, !expanded)) return;
        content.hidden = expanded;
        toggle.setAttribute("aria-expanded", String(!expanded));
        toggle.lastElementChild.textContent = expanded ? "⌄" : "⌃";
      };
    }
    // Reuse the existing filter controls; place them beside their list trigger.
    const filters = document.querySelector(".mail-filter-group");
    if (filters) {
      filters.classList.add("productivity-filters");

    }
  }
  function getCriteria() {
    const result = {};
    dialog
      .querySelectorAll("[data-criterion]")
      .forEach(
        (n) =>
          (result[n.dataset.criterion] =
            n.type === "checkbox" ? n.checked : n.value),
      );
    return result;
  }
  // Keep the live list and its selection intact. Only search automatically
  // when every active condition has an equivalent in the advanced form.
  function openListSearch(trigger, broaden = false) {
    const projection = mailSearchState.revision === searchRevision && mailSearchState.projection;
    const parsed = window.mailaiGetSearchInterpretation?.();
    const seed = parsed?.structured ? {
      ...parsed.criteria, query:parsed.tokens.find(token=>token.field==='text')?.canonical || ''
    } : {query:projection?.ids ? '' : currentFilter.search};
    const omitted = [];
    const scopes = ['inbox','sent','drafts','trash','spam','quarantine'];
    const folder = unifiedMailbox ? 'inbox' : specialMailbox || (currentServerFolder
      ? scopes.find(role => serverFolderForRole(role)?.name === currentServerFolder)
      : scopes.find(role => role === currentFilter.status));
    if (!broaden && !folder && (currentServerFolder || currentFilter.status)) omitted.push(currentMailboxScopeLabel());
    if (!broaden && folder && seed.mailbox && !['all',folder].includes(seed.mailbox)) {
      omitted.push(mailaiText('搜索范围与当前文件夹冲突，请切换文件夹或调整条件'));
    }
    seed.mailbox = broaden ? 'all' : folder || seed.mailbox || 'all';
    if (currentFilter.attachments) seed.has_attachment = true;
    if (currentFilter.days !== 9999) {
      const after = localDateKey(new Date(Date.now() - currentFilter.days * 86400000));
      if (!seed.after || seed.after <= after) {
        seed.after = after;
        omitted.push(mailaiText('开始日期按整天计算'));
      }
    }
    if (!specialMailbox) {
      if (currentFilter.unread) seed.unread = true;
      const mapped = {category:currentFilter.category, state:state.view !== 'all' ? state.view : ''};
      for (const [key,value] of Object.entries(mapped)) {
        if (!value) continue;
        if (seed[key] && seed[key] !== value) omitted.push(key === 'state' ? window.mailaiWorkflowFilterLabel() : value);
        else seed[key] = value;
      }
      for (const key of ['priority','domain','verdict','mailTags']) {
        const label = document.querySelector(`#filter-chips [data-remove-filter="${key}"]`)?.title;
        if (label) omitted.push(label);
      }
    }
    if (projection?.ids) omitted.push(mailaiText(MAILAI_UI_COPY['searchLoop.sourcesHeading'][0]).replace('{0}', projection.ids.length));
    if (projection?.excluded?.length) omitted.push(mailaiText(MAILAI_UI_COPY['searchLoop.skipped'][0]).replace('{0}',projection.excluded.length));
    const accounts = unifiedMailbox || (broaden && !folder && !currentServerFolder && !currentFilter.status);
    openSearch(seed, accounts, {trigger, omitted, auto:!omitted.length && Boolean(currentFilter.search)});
  }
  function openSearch(seed = {}, allAccounts, {trigger, omitted = [], auto, restore} = {}) {
    if (!seed.query && seed.text) seed = {...seed, query: seed.text};
    const rev = open(mailaiText('高级搜索'), `
      <div class="advanced-search-intro">
        <span data-i18n="search.intro">按姓名、邮箱、主题或正文查找邮件，填写的条件需要同时满足。</span>
        <button type="button" data-search-jump aria-controls="productivity-search-results" hidden></button>
      </div>
      <form id="productivity-search-form">
        <div class="advanced-search-unmapped" hidden>
          <strong data-i18n="search.unmapped">以下条件无法完全沿用，请确认后再搜索</strong>
          <ul></ul>
        </div>
        <div data-search-fields>
          <div class="productivity-grid advanced-search-grid">
            <label class="wide"><span data-i18n="search.keywords">关键词</span><input data-criterion="query" maxlength="1000" placeholder="搜索主题、正文、姓名或邮箱" data-i18n-placeholder="search.keywordsPlaceholder"></label>
            <label><span data-i18n="search.sender">发件人姓名或邮箱</span><input data-criterion="sender" maxlength="250" placeholder="例如 方君、fangjun 或邮箱地址" data-i18n-placeholder="search.senderPlaceholder"></label>
            <label><span data-i18n="search.recipient">收件人 / 抄送</span><input data-criterion="recipient" maxlength="250" placeholder="姓名或邮箱地址" data-i18n-placeholder="search.recipientPlaceholder"></label>
            <label><span data-i18n="ui.788db1cfec2a">主题</span><input data-criterion="subject" maxlength="250"></label>
            <label><span data-i18n="ui.d10109f8116b">附件名称或类型</span><input data-criterion="filename" maxlength="250" placeholder="例如 合同.pdf 或 .xlsx" data-i18n-placeholder="ui.d68c94f0a221"></label>
            <label><span data-i18n="ui.760506491eef">开始日期</span><input type="date" data-criterion="after"></label>
            <label><span data-i18n="search.endInclusive">结束日期（包含当天）</span><input type="date" data-criterion="before"></label>
            <label class="wide"><span data-i18n="ui.932ea885da06">邮件范围</span><select data-criterion="mailbox"><option value="all" data-i18n="ui.f93ecd2cd5cb">全部正常邮件（含发件、草稿）</option><option value="inbox" data-i18n="ui.63a5e7b73911">收件箱</option><option value="sent" data-i18n="ui.60823aaec73b">已发送</option><option value="drafts" data-i18n="ui.2a2fd29bd27a">草稿</option><option value="trash" data-i18n="ui.077a6d37719a">已删除</option><option value="quarantine" data-i18n="ui.699ef8314304">隔离区</option><option value="spam" data-i18n="ui.73c996531fe0">垃圾邮件</option></select></label>
          </div>
          <div class="advanced-search-checks"><label><input type="checkbox" id="productivity-all-accounts"><span data-i18n="ui.8d1630336cbf">搜索所有可见账号</span></label><label><input type="checkbox" data-criterion="has_attachment"><span data-i18n="ui.184ea93ac496">有附件</span></label><label><input type="checkbox" data-criterion="unread"><span data-i18n="ui.975b35e1ec59">仅未读</span></label></div>
          <details class="advanced-search-more"><summary data-i18n="search.more">更多筛选</summary><div class="productivity-grid">
            <label><span data-i18n="searchLoop.correspondent">往来联系人</span><input data-criterion="correspondent" maxlength="250"></label>
            <label><span data-i18n="ui.04229dd66789">AI 分类</span><input data-criterion="category" placeholder="例如 订阅推送、项目工作" data-i18n-placeholder="ui.6b2603525721"></label>
            <label><span data-i18n="ui.d5e74de3449e">处理状态</span><select data-criterion="state"><option value="" data-i18n="ui.f203d577d142">不限</option>${Object.entries(labels).map(([k,v])=>`<option value="${k}" data-i18n="${mailaiUICopyKeys.get(mailaiCopySource(v))}">${v}</option>`).join('')}<option value="due" data-i18n="ui.dcaf2b13ca8f">等待反馈已到期</option><option value="focus" data-i18n="ui.17cf368141bb">重点邮件</option></select></label>
          </div><p class="productivity-hint" data-i18n="search.receivedFilters">分类和处理状态用于已同步邮件；本地发件记录和草稿不会匹配这些条件。</p></details>
          <details class="advanced-search-syntax"><summary data-i18n="search.syntaxTitle">搜索语法说明（可选）</summary><p class="productivity-hint" data-i18n="search.syntaxHelp">也可在关键词中输入 from:方君、subject:合同、filename:pdf。多词都要匹配，双引号表示完整短语；语法与下方字段不能填写不同的同类条件。</p></details>
        </div>
        <div class="productivity-actions advanced-search-actions"><button type="submit" class="primary-action" data-i18n="ui.44ce7ae909bb">搜索</button><button type="button" data-search-reset data-i18n="search.reset">清空条件</button></div>
        <p class="productivity-hint advanced-search-local" data-i18n="search.localScope">仅搜索本机已同步的数据；默认不含已删除、垃圾邮件和隔离邮件。附件字段只匹配文件名，附件正文请在附件中心搜索。</p>
        <details class="advanced-search-saved"><summary data-i18n="search.savedTitle">保存与常用搜索</summary><div class="productivity-actions">${button(mailaiText('保存本次条件'),'save-search')}<select id="productivity-saved-search" aria-label="使用已保存的搜索" data-i18n-aria="ui.a232f99a42c5"><option value="" data-i18n="ui.72f9e5e9ebfc">已保存的搜索…</option></select></div><p class="productivity-hint" data-saved-search-status></p></details>
      </form>
      <section class="advanced-search-output" aria-label="搜索结果" data-i18n-aria="search.results"><div class="advanced-search-result-heading"><h3 data-search-count data-i18n="search.results">搜索结果</h3><button type="button" data-search-expand hidden></button></div><div class="advanced-search-applied" data-search-applied></div><div id="productivity-search-results" aria-live="polite"><p class="productivity-hint" data-i18n="search.initial">填写需要的条件后点击搜索；不必填写所有字段。</p></div></section>
    `);
    dialog.dataset.panel = 'advanced-search';
    if (trigger?.isConnected) returnFocus = trigger;
    const form = dialog.querySelector('#productivity-search-form');
    const unmapped = form.querySelector('.advanced-search-unmapped');
    for (const label of omitted) {
      const item = document.createElement('li');
      item.textContent = label;
      unmapped.querySelector('ul').append(item);
    }
    unmapped.hidden = !omitted.length;
    form.querySelector('.advanced-search-actions').after(dialog.querySelector('[data-message]'));
    const host = dialog.querySelector('#productivity-search-results');
    const submit = form.querySelector('[type=submit]');
    const expand = dialog.querySelector('[data-search-expand]');
    const count = dialog.querySelector('[data-search-count]');
    const jump = dialog.querySelector('[data-search-jump]');
    count.tabIndex = -1;
    jump.onclick = () => {
      count.focus({preventScroll:true});
      count.closest('.advanced-search-output').scrollIntoView({block:'start'});
    };
    const saved = dialog.querySelector('#productivity-saved-search');
    const allControl = dialog.querySelector('#productivity-all-accounts');
    const account = dialogAccount;
    let criteria = {}, offset = 0, all = false, requestRevision = 0, controller, searched = false;
    let savedItems = new Map();
    form.querySelectorAll('[data-criterion]').forEach(node => {
      const value = seed[node.dataset.criterion];
      if (node.type === 'checkbox') node.checked = Boolean(value);
      else if (value !== undefined) node.value = value;
    });
    allControl.checked = allAccounts ?? Boolean(seed.all_accounts);
    form.querySelector('.advanced-search-more').open = Boolean(seed.correspondent || seed.state || seed.category);
    const mailbox = form.querySelector('[data-criterion="mailbox"]');
    const accountName = _systemConfig?.accounts?.find(a=>a.id===account)?.user;
    const scope = dialog.querySelector('[data-account-label]');
    const showScope = () => mailaiBindUI(scope,'textContent',()=>[
      allControl.checked ? mailaiText('所有可见账号') : accountName || mailaiText('当前邮箱'),
      mailaiT(mailbox.selectedOptions[0]?.dataset.i18n) || mailbox.selectedOptions[0]?.textContent,
      mailaiText('仅已同步邮件')
    ].join(' · '));
    showScope();
    const working = value => {
      submit.disabled = value;
      host.setAttribute('aria-busy', String(value));
      submit.setAttribute('aria-busy', String(value));
    };
    const cancel = () => { ++requestRevision; controller?.abort(); working(false); };
    dialog.addEventListener('close', cancel, {once:true});
    const updateExpand = () => mailaiBindUI(expand, 'textContent', () => dialog.classList.contains('advanced-search-collapsed') ? mailaiText('展开搜索条件') : mailaiText('收起搜索条件'));
    expand.onclick = () => {dialog.classList.toggle('advanced-search-collapsed'); updateExpand();};
    const paintApplied = effective => {
      const chips = dialog.querySelector('[data-search-applied]'); chips.replaceChildren();
      const mailboxLabel = form.querySelector(`[data-criterion="mailbox"] option[value="${effective.mailbox || 'all'}"]`)?.textContent || '';
      const entries = [[mailaiText('邮件范围'),mailboxLabel], [mailaiText('邮箱'),all ? mailaiText('所有可见账号') : (_systemConfig?.accounts?.find(a=>a.id===account)?.user || mailaiText('当前邮箱'))]];
      for (const [key,label] of [['text',mailaiText('关键词')],['correspondent',mailaiText('往来联系人')],['sender',mailaiText('发件人')],['recipient',mailaiText('收件人 / 抄送')],['subject',mailaiText('主题')],['filename',mailaiText('附件名称或类型')],['after',mailaiText('开始日期')],['before',mailaiText('结束日期')],['category',mailaiText('AI 分类')],['state',mailaiText('处理状态')]]) {
        if (effective[key]) entries.push([label,key==='state' ? form.querySelector(`[data-criterion="state"] option[value="${effective[key]}"]`)?.textContent || effective[key] : effective[key]]);
      }
      if (effective.has_attachment) entries.push(['',mailaiText('有附件')]);
      if (effective.unread) entries.push(['',mailaiText('仅未读')]);
      entries.forEach(([label,value])=>{const chip=document.createElement('span');chip.textContent=(label ? label+'：' : '')+value;chips.append(chip);});
    };
    const changed = () => {
      const pending = submit.disabled;
      cancel();
      showScope();
      const more = host.querySelector('[data-more-search]');
      if (more) more.disabled = true;
      host.querySelectorAll('[data-search-widen],[data-search-clear-filters]').forEach(n=>n.disabled=true);
      jump.hidden = true;
      if (searched || pending) msg(mailaiText('条件已修改，请点击搜索更新结果'));
    };
    form.addEventListener('input', changed); form.addEventListener('change', changed);
    const showEmpty = () => {
      host.innerHTML = `<div class="advanced-search-empty"><strong data-i18n="search.noResults">没有符合这些条件的邮件</strong>
        <p data-i18n="search.emptyHelp">可以先只填写发件人，再逐步添加主题或日期；也请确认邮件已同步到当前邮箱。</p>
        <div class="productivity-actions">
          <button type="button" data-search-widen data-i18n="search.widen">扩大范围</button>
          <button type="button" data-search-clear-filters data-i18n="ui.657d9cbf45ec" data-i18n-title="search.clearKeepWords" title="保留关键词和邮件范围，清除其他筛选">清除筛选</button>
        </div></div>`;
      const widen = host.querySelector('[data-search-widen]');
      const clear = host.querySelector('[data-search-clear-filters]');
      const expandFolders = mailbox.value !== 'all';
      if (!expandFolders) {
        widen.hidden = all || (_systemConfig?.accounts?.length || 0) < 2;
        mailaiBindUI(widen, 'textContent', () => mailaiText('搜索所有可见账号'));
      }
      widen.onclick = () => {
        if (expandFolders) mailbox.value = 'all';
        else allControl.checked = true;
        showScope();
        run();
      };
      const filters = [...form.querySelectorAll('[data-criterion]:not([data-criterion=query],[data-criterion=mailbox])')];
      clear.hidden = !filters.some(n=>n.type === 'checkbox' ? n.checked : n.value);
      clear.onclick = () => {
        for (const n of filters) {
          if (n.type === 'checkbox') n.checked = false;
          else n.value = '';
        }
        run();
      };
      if (widen.hidden && clear.hidden) {
        const edit = host.querySelector('.productivity-actions');
        edit.innerHTML = '<button type="button" data-i18n="searchLoop.editQuery">修改关键词</button>';
        edit.firstElementChild.onclick = () => {
          dialog.classList.remove('advanced-search-collapsed'); updateExpand();
          form.querySelector('[data-criterion=query]').select();
        };
      }
    };
    let displayed = [];
    const renderResults = (result, append) => {
        searched = true; expand.hidden = false; updateExpand();
        host.querySelector('[data-more-search]')?.remove();
        if (!append) {host.replaceChildren(); displayed = [];}
        const applied = criteria, appliedAll = all;
        for (const row of result.items) {
          const node = document.createElement('button'); node.type='button'; node.className='productivity-result';
          const kind = row.kind==='sent' || row.status==='sent' ? mailaiText('已发送') : row.kind==='draft' || row.status==='draft' ? mailaiText('草稿') : mailaiText('邮件');
          const sender = [row.from_name,row.from_addr || row.to_addr].filter(Boolean).join(' · ');
          node.innerHTML=`<strong>${esc(row.subject || mailaiText('无主题'))}</strong><small>${esc(row.account_user || '')} ${esc(kind)} · ${esc(sender)} · ${esc(row.date ? new Date(row.date).toLocaleString(currentI18nLanguage()) : '')}</small><small>${esc(row.preview || '')}</small>`;
          const index = displayed.push(row) - 1;
          node.onclick=()=>busy(node,async()=>{
            // A return to this result is a continuation of the same search,
            // even if opening it just removed its unread flag.
            const snapshot = {
              index, scroll:host.scrollTop, dialogScroll:dialog.scrollTop, bodyScroll:host.closest('.productivity-body').scrollTop,
              collapsed:dialog.classList.contains('advanced-search-collapsed'),
              result:{...result,items:displayed.slice(),has_more:Boolean(host.querySelector('[data-more-search]'))}
            };
            const target = row.account_id || account;
            const sameList = currentFilter.search && !specialMailbox && row.kind === 'email' &&
              searchResults?.some(item => item.id === row.id && (item._account_id || owner()) === target);
            if (sameList && unifiedMailbox) await selectUnifiedEmail(row.id,target);
            else if (sameList) await selectEmail(row.id);
            else await revealResult(row,account);
            if ((!dialog.open || live(rev)) && row.kind !== 'draft' && owner() === target && selectedEmailId === row.id &&
                (row.kind === 'sent' ? specialMailbox === 'sent' : selectedEmailDetail)) {
              const back = addSearchReturn(target,row.id,applied,appliedAll,snapshot);
              if (live(rev)) returnFocus = back;
              else back.focus({preventScroll:true});
            }
            if(live(rev))dialog.close();
          });
          host.append(node);
        }
        offset = displayed.length;
        paintApplied(result.criteria || criteria);
        const shown = offset;
        mailaiBindUI(count,'textContent',()=>mailaiTemplate`已显示 ${shown} 封邮件`);
        jump.hidden = false;
        mailaiBindUI(jump,'textContent',()=>mailaiText('搜索结果')+' · '+shown+' ↓');
        if (!offset) showEmpty();
        if (result.has_more) {const more=document.createElement('button');more.type='button';more.dataset.moreSearch='';mailaiBindUI(more,'textContent',()=>mailaiText('继续显示'));more.onclick=()=>run(true);host.append(more);}
        window.mailaiMotion.reveal(host);
        msg(result.failed_accounts?.length ? mailaiText('部分账号未读取，当前结果不完整，请切换对应账号检查') : mailaiText('搜索完成，以上结果符合所示条件'));
    };
    const run = async (append = false) => {
      if (append && submit.disabled) return;
      controller?.abort(); controller = new AbortController();
      const request = ++requestRevision;
      const current = () => live(rev) && request === requestRevision;
      if (!append) {criteria = getCriteria(); all = allControl.checked; offset = 0; unmapped.hidden = true;}
      working(true); msg(mailaiText('正在搜索…'));
      try {
        const result = await api('/api/productivity/search', {accountId:account, signal:controller.signal, ...json({criteria,offset,limit:50,all_accounts:all})});
        if (!current()) return;
        renderResults(result, append);
      } catch (error) {
        if (!current() || error.name==='AbortError') return;
        msg(mailaiSystemMessage(error.message),true);
      } finally {if(current())working(false);}
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      await run();
      if (live(rev) && jump.getClientRects().length) jump.click();
    };
    form.querySelector('[data-search-reset]').onclick=()=>{
      cancel();form.reset();allControl.checked=false;showScope();unmapped.hidden=true;displayed=[];jump.hidden=true;
      dialog.classList.remove('advanced-search-collapsed');
      form.querySelector('.advanced-search-more').open=false;
      host.innerHTML='<p class="productivity-hint" data-i18n="search.initial">填写需要的条件后点击搜索；不必填写所有字段。</p>';
      dialog.querySelector('[data-search-applied]').replaceChildren();
      mailaiBindUI(count,'textContent',()=>mailaiText('搜索结果'));expand.hidden=true;searched=false;criteria={};offset=0;msg('');form.querySelector('[data-criterion="query"]').focus();
    };
    const savedStatus=dialog.querySelector('[data-saved-search-status]');
    api('/api/productivity/searches',{accountId:account}).then(items=>{
      if(!live(rev))return;
      for(const item of items){savedItems.set(String(item.id),item);saved.add(new Option(item.name,String(item.id)));}
    }).catch(error=>{if(live(rev))savedStatus.textContent=mailaiText('已保存搜索暂时无法读取：')+mailaiSystemMessage(error.message);});
    saved.onchange=()=>{const item=savedItems.get(saved.value);if(item)openSearch(item.criteria);};
    form.querySelector('[data-productivity-action="save-search"]').onclick=event=>busy(event.currentTarget,async()=>{
      const name=await mailaiAsk({get title(){return mailaiText('保存搜索条件');},get label(){return mailaiText('名称');},get value(){return mailaiText('常用搜索');}});
      if(!name || !live(rev))return;
      const savedCriteria={...getCriteria(),all_accounts:allControl.checked};
      const result=await api('/api/productivity/searches',{accountId:account,...json({name,criteria:savedCriteria})});
      if(live(rev)){savedItems.set(String(result.id),{name,criteria:savedCriteria});saved.add(new Option(name,String(result.id)));mailaiBindUI(savedStatus,'textContent',()=>mailaiText('搜索条件已保存'));}
    });
    if (restore) {
      criteria = getCriteria(); all = allControl.checked;
      dialog.classList.toggle('advanced-search-collapsed',restore.collapsed);
      renderResults(restore.result,false);
      const target = host.querySelectorAll('.productivity-result')[restore.index];
      dialog.scrollTop = restore.dialogScroll;
      host.closest('.productivity-body').scrollTop = restore.bodyScroll;
      host.scrollTop = restore.scroll;
      target?.focus({preventScroll:true});
    } else if (auto ?? Object.keys(seed).length) run();
  }
  function addSearchReturn(account, id, criteria, all, snapshot) {
    const back = document.createElement('button');
    back.type='button'; back.className='advanced-search-return';
    mailaiBindUI(back,'textContent',()=>mailaiText('返回高级搜索结果'));
    back.onclick=()=>{
      if (owner() === account && selectedEmailId === id) openSearch(criteria,all,{trigger:back,restore:snapshot});
    };
    document.getElementById('reading-content').prepend(back);
    return back;
  }
  async function revealResult(row, account) {
    const id = row.account_id || account;
    if (id !== owner())
      await openAccountMailbox(
        id,
        row.kind === "sent" ? "sent" : row.kind === "draft" ? "drafts" : "all",
      );
    if (row.kind === "draft") {
      const draft = await api(`/api/drafts/${row.id}`, { accountId: id });
      return openCompose({ ...draft, account_id: id });
    }
    if (row.kind === "sent") {
      const item = await api(`/api/mail/sent/${row.id}`, { accountId: id });
      if (specialMailbox !== 'sent' || id !== owner()) await openAccountMailbox(id, "sent");
      return selectSpecialMessage(row.id, item);
    }
    if (row.status === "trash") await openAccountMailbox(id, "trash");
    else if (specialMailbox) await openAccountMailbox(id, "all");
    return revealEmailFromSource(row.id);
  }
  let snippetRange = null;
  function captureSnippetRange() {
    const selection = window.getSelection();
    snippetRange =
      selection?.rangeCount &&
      composeMessageElement().contains(
        selection.getRangeAt(0).commonAncestorContainer,
      )
        ? selection.getRangeAt(0).cloneRange()
        : null;
  }
  async function snippets() {
    const writing = document.body.classList.contains("compose-open"),
      account = writing ? composeAccountId : owner(),
      session = draftSession,
      range = snippetRange;
    const rev = open(
      mailaiText("常用短语"),
      `<div class="productivity-grid"><label><span data-i18n="ui.f32a0f8a5096">已有短语</span><select data-snippet-select><option value="" data-i18n="ui.99e58db8e677">新建短语</option></select></label><label><span data-i18n="ui.d44e9b3d3b31">名称</span><input data-snippet-name maxlength="80"></label><label class="wide"><span data-i18n="ui.7a688306423b">内容</span><textarea data-snippet-body rows="7" maxlength="5000"></textarea></label></div><div class="productivity-actions">${button(mailaiText("保存短语"), "snippet-save", 'class="primary-action"')}${button(mailaiText("插入正文光标位置"), "snippet-insert", writing ? "" : "disabled")}${button(mailaiText("删除短语"), "snippet-delete")}</div><p class="productivity-hint"><span data-i18n="ui.08c107470599">仅插入文字，保留正文其他部分、签名和引用。选中一段文字时替换该段；未指定光标时插入正文末尾。</span></p>`,
      account,
    );
    let items = [];
    try {
      items = await panelRequest(rev, mailaiText("正在读取常用短语…"), "/api/productivity/snippets", { accountId: account });
      if (!live(rev)) return;
      const select = dialog.querySelector("[data-snippet-select]"),
        name = dialog.querySelector("[data-snippet-name]"),
        body = dialog.querySelector("[data-snippet-body]");
      items.forEach((item) => select.add(new Option(item.name, item.id)));
      select.onchange = () => {
        const item = items.find((r) => String(r.id) === select.value);
        name.value = item?.name || "";
        body.value = item?.body || "";
      };
      dialog.querySelector(
        '[data-productivity-action="snippet-save"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          await api("/api/productivity/snippets", {
            accountId: account,
            ...json({
              id: select.value ? Number(select.value) : undefined,
              name: name.value,
              body: body.value,
            }),
          });
          if (live(rev)) snippets();
        });
      dialog.querySelector(
        '[data-productivity-action="snippet-insert"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          if (!body.value.trim()) throw Error(mailaiText("请先填写或选择短语"));
          if (
            session !== draftSession ||
            account !== composeAccountId ||
            !document.body.classList.contains("compose-open")
          )
            throw Error(mailaiText("写信窗口或发件账号已变化，请重新打开短语"));
          const text = body.value,
            target = composeMessageElement();
          let insertion = range;
          if (insertion && !target.contains(insertion.commonAncestorContainer))
            throw Error(mailaiText("正文位置已变化，请重新选择插入位置"));
          if (!insertion) {
            insertion = document.createRange();
            insertion.selectNodeContents(target);
            insertion.collapse(false);
          }
          dialog.close();
          target.focus();
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(insertion);
          document.execCommand("insertText", false, text);
          rememberComposeSelection();
          clearComposePreflight();
          queueDraftSave();
        });
      dialog.querySelector(
        '[data-productivity-action="snippet-delete"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          if (!select.value) throw Error(mailaiText("请选择短语"));
          if (
            !(await mailaiAsk({
              get title() { return mailaiText("删除这条短语？"); },
              get message() { return mailaiText("已插入邮件的文字会保留。"); },
              get confirmText() { return mailaiText("删除"); },
            }))
          )
            return;
          if (!live(rev)) return;
          await api("/api/productivity/snippets/" + select.value, {
            accountId: account,
            method: "DELETE",
          });
          if (live(rev)) snippets();
        });
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
  }
  async function templates() {
    const account = document.body.classList.contains("compose-open")
      ? composeAccountId
      : owner();
    const rev = open(
      mailaiText("邮件模板"),
      `<div class="productivity-grid"><label><span data-i18n="ui.a3623cdcb7e1">选择模板</span><select id="productivity-template"><option value="" data-i18n="ui.55da24dbf2b7">新建模板</option></select></label><label><span data-i18n="ui.f7816a356dbc">模板名称</span><input id="productivity-template-name" maxlength="80"></label><label class="wide"><span data-i18n="ui.788db1cfec2a">主题</span><input id="productivity-template-subject" maxlength="300"></label><label class="wide"><span data-i18n="ui.d661c3d96d53">正文</span><textarea id="productivity-template-body" rows="8"></textarea></label></div><div class="productivity-actions">${button(mailaiText("保存模板"), "save-template", 'class="primary-action"')}${button(mailaiText("使用模板"), "use-template")}${button(mailaiText("保存当前正文为模板"), "current-template")}${button(mailaiText("删除模板"), "delete-template")}</div><p class="productivity-hint"><span data-i18n="ui.849e5e868e06">模板只包含主题和正文，不保存收件人、附件和签名；使用前可继续修改。</span></p>`,
      account,
    );
    let items = [];
    try {
      items = await panelRequest(rev, mailaiText("正在读取邮件模板…"), "/api/productivity/templates", { accountId: account });
      if (!live(rev)) return;
      const select = dialog.querySelector("#productivity-template");
      items.forEach((item) => select.add(new Option(item.name, item.id)));
      const fill = (item) => {
        for (const field of ["name", "subject", "body"])
          dialog.querySelector("#productivity-template-" + field).value =
            item?.[field] || "";
      };
      select.onchange = () =>
        fill(items.find((x) => String(x.id) === select.value));
      dialog.querySelector(
        '[data-productivity-action="current-template"]',
      ).onclick = () => {
        fill({
          get name() { return mailaiText("常用邮件"); },
          subject: document.getElementById("compose-subject").value,
          body: composeMessageText(),
        });
        select.value = "";
      };
      dialog.querySelector(
        '[data-productivity-action="save-template"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          const data = Object.fromEntries(
            ["name", "subject", "body"].map((f) => [
              f,
              dialog.querySelector("#productivity-template-" + f).value,
            ]),
          );
          if (select.value) data.id = Number(select.value);
          await api("/api/productivity/templates", {
            accountId: account,
            ...json(data),
          });
          if (live(rev)) templates();
        });
      dialog.querySelector(
        '[data-productivity-action="use-template"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          const subject = dialog.querySelector(
              "#productivity-template-subject",
            ).value,
            body = dialog.querySelector("#productivity-template-body").value;
          if (!body.trim()) throw Error(mailaiText("模板正文不能为空"));
          if (document.body.classList.contains("compose-open")) {
            if (composeAccountId !== account)
              throw Error(mailaiText("发件账号已变化，请重新打开模板"));
            if (
              composeMessageText() &&
              !(await mailaiAsk({
                get title() { return mailaiText("使用模板替换正文？"); },
                get message() { return mailaiText("主题和正文会替换，签名、附件和引用保留。"); },
                get confirmText() { return mailaiText("使用模板"); },
              }))
            )
              return;
            if (!live(rev)) return;
            document.getElementById("compose-subject").value = subject;
            composeMessageElement().innerHTML = esc(body).replace(
              /\n/g,
              "<br>",
            );
            queueDraftSave();
          } else
            await openCompose({
              subject,
              body_html: esc(body).replace(/\n/g, "<br>"),
              account_id: account,
            });
          if (live(rev)) dialog.close();
        });
      dialog.querySelector(
        '[data-productivity-action="delete-template"]',
      ).onclick = (e) =>
        busy(e.currentTarget, async () => {
          if (!select.value) throw Error(mailaiText("请选择要删除的模板"));
          if (
            !(await mailaiAsk({
              get title() { return mailaiText("删除这个模板？"); },
              get message() { return mailaiText("不会删除已经使用模板写好的邮件。"); },
              get confirmText() { return mailaiText("删除模板"); },
            }))
          )
            return;
          if (!live(rev)) return;
          await api("/api/productivity/templates/" + select.value, {
            accountId: account,
            method: "DELETE",
          });
          if (live(rev)) templates();
        });
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
  }
  function workflowDialog() {
    const email = selectedEmailDetail;
    if (!email) return toast(mailaiText("请先选择一封收件邮件"), "warn");
    const account = owner();
    const rev = open(
      mailaiText("安排邮件处理"),
      `<div class="productivity-grid"><label><span data-i18n="ui.d5e74de3449e">处理状态</span><select id="productivity-state">${Object.entries(
        labels,
      )
        .map(([k, v]) => `<option value="${k}" data-i18n="${mailaiUICopyKeys.get(mailaiCopySource(v))}">${v}</option>`)
        .join(
          "",
        )}</select></label><label id="productivity-at-label"><span data-i18n="ui.d5d50f64d2e5">重新出现 / 跟进时间</span><input id="productivity-at" type="datetime-local"></label></div><div class="productivity-actions">${button(mailaiText("明天上午 9 点"), "tomorrow")}${button(mailaiText("下周一上午 9 点"), "next-week")}${button(mailaiText("保存安排"), "save-workflow", 'class="primary-action"')}</div><p class="productivity-hint"><span data-i18n="ui.9f0109d009c7">“稍后处理”到点恢复为未处理。“等待对方”可安排到期跟进；收到直接回复后解除等待。不移动服务器邮件，也不会自动发送催办。</span></p>`,
      account,
    );
    const select = dialog.querySelector("#productivity-state"),
      at = dialog.querySelector("#productivity-at");
    select.value = email.handle_state || "unhandled";
    const time = email.snoozed_until || email.followup_at;
    at.value = time?.slice(0, 16) || "";
    const update = () => {
      dialog.querySelector("#productivity-at-label").hidden = ![
        "later",
        "waiting",
      ].includes(select.value);
    };
    select.onchange = update;
    update();
    dialog.querySelectorAll("[data-productivity-action]").forEach(
      (n) =>
        (n.onclick = () => {
          const action = n.dataset.productivityAction;
          if (action === "save-workflow")
            return busy(n, async () => {
              const result = await api(
                `/api/productivity/workflow/${email.id}`,
                {
                  accountId: account,
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    state: select.value,
                    at: at.value,
                    followup_at: at.value,
                  }),
                },
              );
              if (live(rev)) {
                Object.assign(email, {
                  handle_state: result.state,
                  snoozed_until: result.state === "later" ? result.at : "",
                  followup_at: result.state === "waiting" ? result.at : "",
                });
                dialog.close();
                await loadWorkflow();
                decorateReading();
                toast(mailaiText("处理安排已保存"), "success");
              }
            });
          const date = new Date();
          date.setHours(9, 0, 0, 0);
          date.setDate(
            date.getDate() +
              (action === "tomorrow" ? 1 : (8 - date.getDay()) % 7 || 7),
          );
          at.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
          if (!["later", "waiting"].includes(select.value))
            select.value = "later";
          update();
        }),
    );
  }
  function contacts(accountId = owner(), basic = false) {
    if (!basic && window.mailaiDirectoryImport) return window.mailaiDirectoryImport(accountId,()=>contacts(accountId,true));
    const rev = open(mailaiText("通讯录导入与导出"), `<div class="productivity-tabs" role="tablist" aria-label="通讯录操作" data-i18n-aria="ui.0804ad5e9332"><button role="tab" aria-selected="true" aria-controls="contact-import-panel" id="contact-import-tab"><span data-i18n="ui.aef933c95b79">导入联系人</span></button><button role="tab" aria-selected="false" aria-controls="contact-export-panel" id="contact-export-tab"><span data-i18n="ui.5470c147426c">导出联系人</span></button></div>
      <section id="contact-import-panel" role="tabpanel" aria-labelledby="contact-import-tab"><p class="productivity-lead"><span data-i18n="ui.f7fae66168bb">从其他邮箱迁移联系人</span></p><p class="productivity-hint"><span data-i18n="ui.7e75cf3d2d8b">选择 CSV 或 vCard 文件，先核对名单，再确认导入。</span></p><label class="productivity-file-picker"><input id="productivity-contact-file" type="file" accept=".csv,.vcf,text/csv,text/vcard"><strong><span data-i18n="ui.8016b845abb9">选择通讯录文件</span></strong><span data-file-name><span data-i18n="ui.479a650926da">支持 .csv、.vcf · 最大 2 MB</span></span></label><label class="productivity-check-row"><input id="productivity-overwrite" type="checkbox"><span><span data-i18n="ui.2d99b5103742">更新重复联系人的资料</span><small><span data-i18n="ui.e7a1b1b8fe44">默认保留已有资料；勾选后更新姓名、公司和分组。</span></small></span></label><div id="productivity-contact-preview"></div><div class="productivity-actions productivity-dialog-footer">${button(mailaiText("预览名单"), "preview-contacts", 'disabled')}${button(mailaiText("确认导入"), "import-contacts", 'disabled class="primary-action"')}</div><details class="productivity-help"><summary><span data-i18n="ui.c11331fc6484">CSV 格式与导入范围</span></summary><p><span data-i18n="ui.e9374c71a1b6">列名可用“邮箱、姓名、公司、分组”，或 email、name、company、group_name。每次最多 2000 人。导入只保存联系人，不会发送邮件。</span></p></details></section>
      <section id="contact-export-panel" role="tabpanel" aria-labelledby="contact-export-tab" hidden><p class="productivity-lead"><span data-i18n="ui.2176b52f524d">导出当前邮箱的联系人</span></p><p class="productivity-hint"><span data-i18n="ui.c1ef262fb7e4">下载到电脑后，可导入其他邮箱或保留备份。</span></p><div class="productivity-choice-cards"><button type="button" data-productivity-action="export-csv"><strong><span data-i18n="ui.b03159187c77">CSV 表格</span></strong><span><span data-i18n="ui.6c59b955165c">适合 Excel 和多数邮箱通讯录</span></span><small><span data-i18n="ui.055d92a5c2b1">下载 .csv</span></small></button><button type="button" data-productivity-action="export-vcard"><strong><span data-i18n="ui.9204269040bc">vCard 通讯录</span></strong><span><span data-i18n="ui.462a85b768a7">适合系统通讯录及支持 vCard 的邮箱</span></span><small><span data-i18n="ui.5983badacad1">下载 .vcf</span></small></button></div></section>`, accountId);
    dialog.dataset.panel = 'contacts';
    const account = dialogAccount, preview = dialog.querySelector('[data-productivity-action="preview-contacts"]'), apply = dialog.querySelector('[data-productivity-action="import-contacts"]');
    let text = '', format = 'csv', fileRevision = 0, canImport = false, imported = false;
    const reset = () => { ++fileRevision; canImport = false; imported = false; apply.disabled = true; dialog.querySelector('#productivity-contact-preview').replaceChildren(); msg(''); };
    for (const type of ['import','export']) {
      const tab = dialog.querySelector('#contact-'+type+'-tab');
      tab.onclick = () => {
        for (const key of ['import','export']) { dialog.querySelector('#contact-'+key+'-panel').hidden = key !== type; dialog.querySelector('#contact-'+key+'-tab').setAttribute('aria-selected', String(key === type)); }
      };
      tab.onkeydown = event => { if (['ArrowLeft','ArrowRight'].includes(event.key)) { event.preventDefault(); const next = dialog.querySelector('#contact-'+(type === 'import' ? 'export' : 'import')+'-tab'); next.click(); next.focus(); } };
    }
    dialog.querySelector('#productivity-contact-file').onchange = async event => {
      reset(); preview.disabled = true; text = '';
      const epoch = fileRevision, file = event.target.files[0];
      mailaiBindUI(dialog.querySelector('[data-file-name]'), "textContent", () => (file ? file.name : mailaiText('支持 .csv、.vcf · 最大 2 MB')));
      if (!file) return;
      if (file.size > 2*1024*1024) return msg(mailaiText('文件超过 2 MB，请拆分后导入'), true);
      try { const value = await file.text(); if (!live(rev) || epoch !== fileRevision) return; text = value; format = file.name.toLowerCase().endsWith('.vcf') ? 'vcard' : 'csv'; preview.disabled = !text; } catch(error) { if (live(rev)) msg(mailaiText('文件读取失败，请重新选择'),true); }
    };
    dialog.querySelector('#productivity-overwrite').onchange = reset;
    for (const node of [preview,apply]) node.onclick = () => busy(node, async () => {
      if (!text) throw Error(mailaiText('请先选择通讯录文件'));
      const epoch = fileRevision;
      const result = await api('/api/productivity/contacts/import',{accountId:account,...json({text,format,apply:node === apply,overwrite:dialog.querySelector('#productivity-overwrite').checked})});
      if (!live(rev) || epoch !== fileRevision) return;
      dialog.querySelector('#productivity-contact-preview').innerHTML = `<div class="productivity-preview-summary"><strong><span data-i18n="ui.dfb980886814">${result.applied ? mailaiText('已导入') : mailaiText('可导入')} ${result.accepted} 人</span></strong><span><span data-i18n="ui.f1cb16c37baa">保留已有 ${result.skipped} 人 · 无效记录 ${result.invalid_rows.length} 条</span></span></div>` + (result.preview.length ? `<table class="productivity-contact-table"><thead><tr><th><span data-i18n="ui.50b5b1d2abef">姓名</span></th><th><span data-i18n="ui.73075237fd0f">邮箱</span></th></tr></thead><tbody>${result.preview.map(r=>`<tr><td>${esc(r.name || '—')}</td><td>${esc(r.email)}</td></tr>`).join('')}</tbody></table>` : '') + (result.accepted > 20 ? "<p class=\"productivity-hint\"><span data-i18n=\"ui.d7d64489995f\">预览显示前 20 人；确认后导入全部有效记录。</span></p>" : '');
      canImport = !result.applied && Boolean(result.accepted); imported = result.applied; apply.disabled = !canImport;
      if (result.applied) { preview.disabled = true; msg(mailaiText('导入完成，可关闭此窗口查看通讯录。')); if (contactAccountId() === account) await loadContactCenter(); }
    }).finally(()=>{ if (live(rev)) { apply.disabled = !canImport; preview.disabled = !text || imported; } });
    for (const node of dialog.querySelectorAll('[data-productivity-action^="export-"]')) node.onclick = () => busy(node, async () => {
      const kind = node.dataset.productivityAction.slice(7);
      await saveContactExport(account,kind,()=>live(rev)&&dialogAccount===account,
        (text,status)=>msg(text,status==='error'));
    });
  }
  function download(text, name, type) {
    const blob = text instanceof Blob ? text : new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const attachmentRef = file => `${file.email_id}:${Number(file.index ?? file.attachment_index)}`;
  const searchableAttachment = file => /\.(pdf|docx|xlsx|xls|pptx|txt|csv|md)$/i.test(file.name || '') && Number(file.size || 0) <= 10 * 1024 * 1024;
  const attachmentUiIcon = kind => {
    const paths = {
      search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
      preview:'<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
      mail:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
      files:'<path d="M9 3h8l4 4v12H9zM17 3v5h4M5 7H3v14h13v-2"/>',
      arrow:'<path d="m9 5 7 7-7 7"/>',
    };
    return `<svg class="attachment-ui-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[kind] || paths.search}</svg>`;
  };
  function attachmentFileHeading(file, badge='') {
    const ext=(file.name || '').split('.').pop().slice(0,5).toUpperCase();
    return `<div class="attachment-hit-heading"><span class="attachment-content-file-icon" aria-hidden="true">${attachmentUiIcon('files')}<small>${esc(ext)}</small></span><div class="attachment-hit-title"><strong>${esc(file.name)}</strong><span>${esc(file.subject || mailaiText('无主题'))}</span></div>${badge}</div>`;
  }
  function attachmentLinks(file, accountId) {
    return `<div class="productivity-actions attachment-file-links"><a class="attachment-preview-link" data-preview-attachment href="${esc(mailboxResourceUrl(`/api/emails/${Number(file.email_id)}/attachments/${Number(file.index ?? file.attachment_index)}`,accountId))}" download="${esc(file.name)}">${attachmentUiIcon('preview')}<span><span data-i18n="ui.d1cd84df295b">预览原文件</span></span></a><button type="button" data-file-source-email="${Number(file.email_id)}">${attachmentUiIcon('mail')}<span><span data-i18n="ui.afa0010e45c4">查看来源邮件</span></span></button></div>`;
  }
  function bindAttachmentSources(host, accountId) {
    host.addEventListener('click', async event => {
      const node = event.target.closest('[data-file-source-email]');
      if (!node) return;
      const id = Number(node.dataset.fileSourceEmail);
      dialog.close(); closeAttachmentCenter();
      try {
        if (accountId !== owner()) await openAccountMailbox(accountId,'inbox');
        await revealEmailFromSource(id);
      } catch(error) { toast(mailaiText('来源邮件打开失败：')+mailaiSystemMessage(error.message),'error'); }
    });
  }
  function attachmentActions(accountId, file) {
    open(mailaiText('附件操作'), `<div class="attachment-selected-file">${attachmentFileHeading(file)}<p class="attachment-hit-meta">${esc(fmtDate(file.date))}${file.from_addr?' · '+esc(file.from_addr):''}</p>${attachmentLinks(file,accountId)}</div><div class="attachment-action-list"><button type="button" data-file-find><span class="attachment-action-symbol">${attachmentUiIcon('search')}</span><span><strong><span data-i18n="ui.08a51a188bc7">搜索文件内容</span></strong><small><span data-i18n="ui.941e61049cd3">输入关键词，定位这份附件里的文字</span></small></span>${attachmentUiIcon('arrow')}</button><button type="button" data-file-check><span class="attachment-action-symbol">${attachmentUiIcon('files')}</span><span><strong><span data-i18n="ui.ecdca7b5264f">核对同名附件</span></strong><small><span data-i18n="ui.6441ef459cbe">查看来源，按需比较两份文件的文字</span></small></span>${attachmentUiIcon('arrow')}</button></div>`,accountId);
    dialog.dataset.panel='attachment-actions';
    bindAttachmentSources(dialog.querySelector('.productivity-body'),accountId);
    dialog.querySelector('[data-file-find]').onclick=()=>attachments(accountId,file);
    dialog.querySelector('[data-file-check]').onclick=()=>compareAttachmentCandidates(accountId,file);
  }
  async function attachments(accountId = owner(), seed = null) {
    const rev = open(mailaiText('搜索附件内容'), `<div class="attachment-search-intro"><h3><span data-i18n="ui.c4a8db295bff">凭内容，找到那份附件</span></h3><p><span data-i18n="ui.8396ce912159">输入关键词，直接查看文件里的匹配片段。</span></p><span class="attachment-local-badge"><i aria-hidden="true"></i><span data-i18n="ui.223744415c96">本机搜索 · 不上传 AI</span></span></div><form data-file-search><div class="productivity-search-line attachment-query-bar"><span class="attachment-query-input">${attachmentUiIcon('search')}<input data-file-query maxlength="200" aria-label="文件内容关键词" placeholder="搜索合同编号、项目名称或一段文字" required data-i18n-placeholder="ui.fafe4c89f048" data-i18n-aria="ui.261b9d1ff7ce"></span><button type="submit" class="primary-action" disabled><span data-i18n="ui.cfda3c271079">搜索附件</span></button></div><div class="attachment-search-controls"><label><span data-i18n="ui.4e65d015121f">搜索范围</span><select data-file-scope><option value="all" data-i18n="ui.4f99ac956545">当前邮箱的附件</option><option value="one" data-i18n="ui.0254598078f5">指定一份附件</option></select></label><label data-file-picker hidden><span data-i18n="ui.8d29fb0c5772">选择附件</span><select data-file-choice aria-label="选择邮件附件" data-i18n-aria="ui.27bc8c96e6c0"><option data-i18n="ui.5a2c0bbe70ca" value="正在读取附件…">正在读取附件…</option></select></label></div></form><p class="productivity-hint attachment-scope-hint" data-file-source></p><div class="attachment-search-progress" data-file-progress hidden><div><strong data-file-status role="status" aria-live="polite"></strong><button type="button" data-file-stop><span data-i18n="ui.502494276bd9">停止搜索</span></button></div><progress data-file-meter aria-label="附件搜索进度" max="1" value="0" data-i18n-aria="ui.2c97d687e642"></progress><p class="productivity-hint" data-file-current></p></div><div class="attachment-result-heading" data-file-result-heading hidden><h3><span data-i18n="ui.fbbaa5b431b6">匹配附件</span></h3><span data-file-hitcount></span></div><div data-file-results aria-live="polite"></div><div data-file-unread></div><details class="productivity-help attachment-search-help"><summary><span data-i18n="ui.cca888cce2e8">支持的文件与搜索范围</span></summary><p><span data-i18n="ui.2b6d3320e661">支持 PDF、Word（DOCX）、Excel（XLS/XLSX）、PowerPoint（PPTX）、TXT、CSV、MD，每份附件最大 10 MB。图片和扫描件暂不支持文字识别。较长文件只搜索已提取的部分，结果会标注读取范围。成功提取的文字会缓存在本机，加快后续搜索；附件内容变化后会重新读取。</span></p></details>`,accountId);
    dialog.dataset.panel='attachments';
    const currentDialog=dialog, choice=dialog.querySelector('[data-file-choice]'), scope=dialog.querySelector('[data-file-scope]'), queryInput=dialog.querySelector('[data-file-query]'), submit=dialog.querySelector('[type=submit]'), results=dialog.querySelector('[data-file-results]'), unread=dialog.querySelector('[data-file-unread]');
    const searchEmpty=()=>`<div class="attachment-search-empty"><span>${attachmentUiIcon('search')}</span><strong><span data-i18n="ui.8a18aa905cba">不记得文件名？试试文件里的文字</span></strong><p><span data-i18n="ui.a600c40446ad">例如合同编号、项目名称、客户名称。搜索结果可直接预览，并定位到来源邮件。</span></p><div class="attachment-example-queries"><button type="button" data-file-example="合同编号"><span data-i18n="ui.38f08532f33d">合同编号</span></button><button type="button" data-file-example="交货日期"><span data-i18n="ui.baa39a8e6fc5">交货日期</span></button><button type="button" data-file-example="报销金额"><span data-i18n="ui.7770e45daf1a">报销金额</span></button></div></div>`;
    results.innerHTML=searchEmpty();
    results.addEventListener('click',event=>{
      const node=event.target.closest('[data-file-example]');
      if (!node || queryInput.disabled) return;
      queryInput.value=node.dataset.fileExample; queryInput.dispatchEvent(new Event('input')); queryInput.focus();
    });
    let files=[], initialOffset=0, hasMore=false, searchRevision=0, run=null;
    const controller=new AbortController();
    const closeSearch=()=>{ ++searchRevision; controller.abort(); };
    currentDialog.addEventListener('close',closeSearch,{once:true});
    bindAttachmentSources(results,accountId); bindAttachmentSources(unread,accountId);
    const active=epoch=>live(rev) && epoch===searchRevision;
    const updateScope=()=>{
      dialog.querySelector('[data-file-picker]').hidden=scope.value!=='one';
      const file=files[Number(choice.value)];
      mailaiBindUI(dialog.querySelector('[data-file-source]'), "textContent", () => (scope.value==='one' && file ? fmtDate(file.date)+' · '+(file.subject || mailaiText('无主题')) : mailaiText('按邮件时间从近到远搜索；图片及不支持的格式会跳过。')));
    };
    const reset=()=>{ ++searchRevision; run=null; results.innerHTML=searchEmpty(); unread.replaceChildren(); dialog.querySelector('[data-file-progress]').hidden=true; dialog.querySelector('[data-file-result-heading]').hidden=true; mailaiBindUI(submit, "textContent", () => (mailaiText('搜索附件'))); msg(''); };
    scope.onchange=()=>{reset();updateScope();}; choice.onchange=()=>{reset();updateScope();}; queryInput.oninput=reset;
    dialog.querySelector('[data-file-stop]').onclick=event=>{
      if (!run) return; run.stop=true; event.currentTarget.disabled=true;
      mailaiBindUI(dialog.querySelector('[data-file-status]'), "textContent", () => (mailaiText('正在停止，当前文件读取结束后保留结果…')));
    };
    const highlighted=(value,query)=>{
      const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi');
      let out='',offset=0;
      for (const match of value.matchAll(pattern)) { out+=esc(value.slice(offset,match.index))+'<mark>'+esc(match[0])+'</mark>'; offset=match.index+match[0].length; }
      return out+esc(value.slice(offset));
    };
    const paintProgress=(finished=false)=>{
      const node=dialog.querySelector('[data-file-status]'), meter=dialog.querySelector('[data-file-meter]');
      meter.max=Math.max(1,run.queue.length); meter.value=run.next;
      dialog.querySelector('[data-file-progress]').dataset.state=finished?(run.stop?'paused':'completed'):'running';
      dialog.querySelector('[data-file-result-heading]').hidden=!run.matches;
      mailaiBindUI(dialog.querySelector('[data-file-hitcount]'), "textContent", () => (mailaiTemplate`${run.matches} 份文件`));
      mailaiBindUI(node, "textContent", () => (mailaiTemplate`${finished ? (run.stop ? mailaiText('已停止') : mailaiText('搜索结束')) : mailaiText('正在搜索')} · 已检查 ${run.next}/${run.queue.length}${run.more?' +':''} 个附件 · 命中 ${run.matches} 份`));
    };
    dialog.querySelector('[data-file-search]').onsubmit=async event=>{
      event.preventDefault(); if (submit.disabled) return;
      const query=queryInput.value.trim(); if (!query) return msg(mailaiText('请输入要查找的文字'),true);
      if (!run || run.query!==query) {
        results.replaceChildren(); unread.replaceChildren();
        run={query, queue:scope.value==='one'?[files[Number(choice.value)]]:files.slice(0,initialOffset), next:0, more:scope.value==='all' && hasMore, offset:initialOffset, matches:0, skipped:0, partial:0, failures:[],stop:false};
      }
      results.querySelector('.productivity-empty')?.remove(); unread.replaceChildren();
      const epoch=++searchRevision, stop=dialog.querySelector('[data-file-stop]'); run.stop=false;
      submit.disabled=true; mailaiBindUI(submit, "textContent", () => (mailaiText('正在搜索…'))); submit.setAttribute('aria-busy','true'); submit.classList.add('motion-working'); queryInput.disabled=true; scope.disabled=true; choice.disabled=true; stop.hidden=false; stop.disabled=false;
      dialog.querySelector('[data-file-progress]').hidden=false; results.setAttribute('aria-busy','true'); paintProgress();
      let failedListing=false;
      try {
        while (active(epoch) && !run.stop) {
          if (run.next>=run.queue.length) {
            if (!run.more) break;
            mailaiBindUI(dialog.querySelector('[data-file-current]'), "textContent", () => (mailaiText('正在读取下一批附件…')));
            const batch=await api(`/api/attachments?limit=301&offset=${run.offset}`,{accountId,signal:controller.signal});
            if (!active(epoch)) return;
            run.more=batch.length>300; const next=batch.slice(0,300); run.offset+=next.length; const seen=new Set(run.queue.map(attachmentRef)); run.queue.push(...next.filter(file=>!seen.has(attachmentRef(file)))); paintProgress();
            if (!next.length) break;
            if (run.stop) break;
            if (run.next>=run.queue.length) continue;
          }
          const file=run.queue[run.next];
          mailaiBindUI(dialog.querySelector('[data-file-current]'), "textContent", () => (mailaiText('当前文件：')+file.name));
          if (!searchableAttachment(file)) {run.skipped++;run.next++;paintProgress();continue;}
          try {
            const result=await api(`/api/productivity/attachments/${file.email_id}/${file.index}/search`,{accountId,signal:controller.signal,...json({query})});
            if (!active(epoch)) return;
            if (result.limited) run.partial++;
            if (result.excerpts.length) {
              run.matches++;
              const card=document.createElement('article'); card.className='attachment-content-hit';
              const quotes=result.excerpts.map(value=>`<blockquote class="productivity-source-quote">${highlighted(value,query)}</blockquote>`);
              card.innerHTML=`${attachmentFileHeading(file,`<span class="attachment-match-badge"><span data-i18n="ui.4cec48854797">${result.excerpts.length}${result.more?' +':''} 处匹配</span></span>`)}<p class="attachment-hit-meta">${esc(fmtDate(file.date))}${file.from_addr?' · '+esc(file.from_addr):''}</p><div class="attachment-hit-excerpts">${quotes.slice(0,2).join('')}${quotes.length>2?`<details class="attachment-more-excerpts"><summary><span data-i18n="ui.d591673bcb55">展开另外 ${quotes.length-2} 处匹配</span></summary>${quotes.slice(2).join('')}</details>`:''}</div><div class="attachment-hit-footer">${attachmentLinks(file,accountId)}<details class="productivity-help attachment-read-scope"><summary>${result.limited?mailaiText('读取范围受限'):mailaiText('读取范围')}</summary><p>${esc(result.note)}</p></details></div>`;
              results.append(card); window.mailaiMotion.reveal(card);
            }
          } catch(error) {
            if (!active(epoch)) return;
            run.failures.push({file,error:error.message});
          }
          run.next++; paintProgress();
        }
      } catch(error) {
        if (!active(epoch)) return;
        failedListing=true; run.stop=true; msg(mailaiText('下一批附件读取失败，已有结果已保留：')+mailaiSystemMessage(error.message),true);
      } finally {
        if (active(epoch)) {
          results.removeAttribute('aria-busy'); paintProgress(true); stop.hidden=true;
          mailaiBindUI(dialog.querySelector('[data-file-current]'), "textContent", () => ([run.skipped?mailaiTemplate`跳过 ${run.skipped} 份（格式不支持或超过 10 MB）`:'',run.failures.length?mailaiTemplate`未读取 ${run.failures.length} 份`:'',run.partial?mailaiTemplate`读取范围受限 ${run.partial} 份`:''].filter(Boolean).join(' · ')));
          const formatFailureReason = (file, error) => {
            const folderKey = file?.status === 'spam' ? 'compare.statusSpam' : file?.status === 'trash' ? 'compare.statusTrash' : file?.status === 'quarantine' ? 'compare.statusQuarantine' : '';
            if (folderKey) {
              const folder = mailaiT(folderKey) || MAILAI_UI_COPY[folderKey]?.[0] || file.status;
              const tpl = mailaiT('att.inactiveSearchReason') || MAILAI_UI_COPY['att.inactiveSearchReason']?.[0] || '';
              return { folder, status: file.status, message: tpl ? tpl.replaceAll('{folder}', folder) : mailaiSystemMessage(error) };
            }
            return { folder: '', status: '', message: mailaiSystemMessage(error) || String(error || '') };
          };
          unread.innerHTML=run.failures.length ? `<details class="productivity-help"><summary><span data-i18n="ui.391b2df28fbb">${run.failures.length} 份附件未能搜索，查看原因</span></summary>${run.failures.map(({file,error})=>{const info=formatFailureReason(file,error);return `<article class="attachment-content-hit"><div class="compare-excluded-info">${info.folder?`<span class="compare-status-badge is-${esc(info.status)}">${esc(info.folder)}</span>`:''}<strong>${esc(file.name)}</strong></div><p>${esc(info.message)}</p>${attachmentLinks(file,accountId)}</article>`;}).join('')}</details>`:'';
          const unfinished=run.next<run.queue.length || run.more;
          if (!run.matches) results.innerHTML=`<div class="productivity-empty"><strong>${unfinished?mailaiText('已检查的附件中暂无匹配'):mailaiText('已读取的文字中没有找到匹配')}</strong><p>${unfinished?mailaiText('可以继续搜索剩余附件。'):mailaiText('可尝试更短的关键词；未读取或截断的内容不在本次结果中。')}</p></div>`;
          if (!failedListing) msg(unfinished?mailaiText('搜索已停止，点击继续可保留已有结果并搜索剩余附件。'):mailaiText('搜索结束。结果覆盖本次成功读取的文字；图片、未读取和截断内容未搜索。'));
          submit.removeAttribute('aria-busy'); submit.classList.remove('motion-working'); mailaiBindUI(submit, "textContent", () => (unfinished?mailaiText('继续搜索'):mailaiText('重新搜索')));
          if (!unfinished) run=null;
          submit.disabled=false; queryInput.disabled=false; scope.disabled=false; choice.disabled=!files.length;
        }
      }
    };
    try {
      const rows=await api('/api/attachments?limit=301',{accountId,signal:controller.signal});
      if (!live(rev)) return;
      hasMore=rows.length>300; files=rows.slice(0,300); initialOffset=files.length;
      if (seed && !files.some(file=>attachmentRef(file)===attachmentRef(seed))) {
        // Keep a selected historical file available without changing pagination.
        files.push(seed);
      }
      choice.innerHTML=files.length ? files.map((file,i)=>`<option value="${i}">${esc(file.name)} · ${esc(fmtDate(file.date))}</option>`).join(''):"<option data-i18n=\"ui.c51105fd1a93\" value=\"没有附件\">没有附件</option>";
      if (seed) {scope.value='one';choice.value=String(files.findIndex(file=>attachmentRef(file)===attachmentRef(seed)));}
      submit.disabled=!files.length; choice.disabled=!files.length; updateScope();
      if (!files.length) msg(mailaiText('当前邮箱还没有本地附件，请先同步邮件。'));
    } catch(error) {if(live(rev)) msg(mailaiText('附件列表读取失败，请关闭后重试：')+mailaiSystemMessage(error.message),true);}
  }
  function renderAttachmentDiff(output, diffText, meta = {}) {
    const raw = String(diffText || '');
    const ct = (key, vars = {}) => {
      let s = mailaiT('compare.' + key) || MAILAI_UI_COPY['compare.' + key]?.[0] || key;
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', String(v));
      return s;
    };
    const fileA = meta.fileA || null;
    const fileB = meta.fileB || null;
    const accountId = meta.accountId || '';
    const hasDiff = Boolean(raw.trim());
    const canPreview = Boolean(fileA && fileB);
    if (!hasDiff && !canPreview) { output.hidden = true; output.replaceChildren(); return; }

    // 1. Parse unified diff into aligned side-by-side rows per hunk
    const hunks = [];
    let current = null, lnA = 1, lnB = 1, addedTotal = 0, removedTotal = 0;
    for (const line of raw.split('\n')) {
      if (!line && !current) continue;
      if (line.startsWith('---') || line.startsWith('+++')) continue;
      const hm = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hm) {
        lnA = Number(hm[1]); lnB = Number(hm[2]);
        current = { startA: lnA, startB: lnB, rawRows: [], pairs: [] };
        hunks.push(current);
        continue;
      }
      if (!current) { current = { startA: 1, startB: 1, rawRows: [], pairs: [] }; hunks.push(current); }
      if (line.startsWith('-')) {
        removedTotal++;
        current.rawRows.push({ type: 'removed', ln: lnA++, text: line.slice(1) });
      } else if (line.startsWith('+')) {
        addedTotal++;
        current.rawRows.push({ type: 'added', ln: lnB++, text: line.slice(1) });
      } else {
        const text = line.startsWith(' ') ? line.slice(1) : line;
        current.rawRows.push({ type: 'context', lnA: lnA++, lnB: lnB++, text });
      }
    }

    const inlineHighlight = (a, b) => {
      const ca = [...a], cb = [...b];
      let p = 0;
      while (p < ca.length && p < cb.length && ca[p] === cb[p]) p++;
      let s = 0;
      while (s < ca.length - p && s < cb.length - p && ca[ca.length - 1 - s] === cb[cb.length - 1 - s]) s++;
      if (p === 0 && s === 0) return [esc(a), esc(b)];
      const fmt = (arr, cls) => {
        const pre = arr.slice(0, p).join('');
        const mid = arr.slice(p, arr.length - s).join('');
        const suf = s ? arr.slice(arr.length - s).join('') : '';
        return esc(pre) + (mid ? `<mark class="${cls}">${esc(mid)}</mark>` : '') + esc(suf);
      };
      return [fmt(ca, 'diff-hl-del'), fmt(cb, 'diff-hl-add')];
    };

    for (const h of hunks) {
      let i = 0;
      while (i < h.rawRows.length) {
        const row = h.rawRows[i];
        if (row.type === 'context') {
          h.pairs.push({ kind: 'context', left: { ln: row.lnA, text: row.text }, right: { ln: row.lnB, text: row.text } });
          i++;
          continue;
        }
        const rem = [], add = [];
        while (i < h.rawRows.length && h.rawRows[i].type === 'removed') rem.push(h.rawRows[i++]);
        while (i < h.rawRows.length && h.rawRows[i].type === 'added') add.push(h.rawRows[i++]);
        const count = Math.max(rem.length, add.length);
        for (let k = 0; k < count; k++) {
          const r = rem[k] || null, a = add[k] || null;
          let left = r ? { ln: r.ln, text: r.text, html: null } : null;
          let right = a ? { ln: a.ln, text: a.text, html: null } : null;
          if (left && right && left.text && right.text) {
            const [lHtml, rHtml] = inlineHighlight(left.text, right.text);
            left.html = lHtml; right.html = rHtml;
          }
          h.pairs.push({ kind: left && right ? 'modified' : left ? 'removed' : 'added', left, right });
        }
      }
    }

    const activeHunks = hunks.filter(h => h.pairs.some(p => p.kind !== 'context'));
    output.hidden = false;
    let viewMode = meta.initialView === 'preview' && canPreview ? 'preview' : (hasDiff ? 'split' : 'preview');
    let onlyChanges = true;
    let focusIdx = 0;
    let syncScroll = true;
    let syncPage = true;
    let previewState = null;

    const previewUrlFor = (item, pageNum) => {
      const base = mailboxResourceUrl(`/api/emails/${item.email_id}/attachments/${item.index}/preview`, accountId);
      if (pageNum === undefined) return base;
      const u = new URL(base, location.origin);
      u.searchParams.set('page', String(pageNum));
      return u.href;
    };

    const labelFor = (item, fallbackKey) => {
      if (!item) return ct(fallbackKey);
      const dateStr = item.date ? fmtDate(item.date) : '';
      const subj = item.subject || mailaiText('无主题');
      return `${dateStr ? dateStr + ' · ' : ''}${subj}`;
    };

    const renderCell = (cell, sideKind) => {
      if (!cell) return `<div class="split-cell is-empty" aria-hidden="true"><span class="split-ln"></span><span class="split-text"></span></div>`;
      const cls = sideKind === 'context' ? 'is-context' : sideKind === 'removed' ? 'is-removed' : 'is-added';
      const content = cell.text === '' ? `<em class="diff-empty-line">${esc(ct('emptyLine'))}</em>` : (cell.html || esc(cell.text));
      return `<div class="split-cell ${cls}"><span class="split-ln">${cell.ln}</span><span class="split-text">${content}</span></div>`;
    };

    const mountWorkbook = (viewport, sheets) => {
      const wrap = document.createElement('div');
      wrap.className = 'compare-sheet-wrap';
      const picker = document.createElement('select');
      picker.className = 'compare-sheet-picker';
      picker.setAttribute('aria-label', ct('sheetLabel'));
      sheets.forEach((sh, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx); opt.textContent = sh.name; picker.append(opt);
      });
      const scroller = document.createElement('div');
      scroller.className = 'compare-preview-scroll compare-sheet-scroll';
      const paintSheet = () => {
        const sh = sheets[Number(picker.value)];
        scroller.replaceChildren();
        if (!sh?.rows?.length) {
          scroller.innerHTML = `<p class="compare-preview-msg">${esc(ct('emptySheet'))}</p>`;
          return;
        }
        const table = document.createElement('table');
        const thead = table.createTHead().insertRow();
        const cols = Math.max(...sh.rows.map(r => r.length));
        for (let c = 0; c <= cols; c++) {
          const th = document.createElement('th');
          let lbl = '', n = c;
          while (n) { n--; lbl = String.fromCharCode(65 + (n % 26)) + lbl; n = Math.floor(n / 26); }
          th.textContent = lbl; thead.append(th);
        }
        const tbody = table.createTBody();
        sh.rows.forEach((vals, idx) => {
          const tr = tbody.insertRow();
          const num = document.createElement('th'); num.scope = 'row'; num.textContent = String(idx + 1); tr.append(num);
          for (let c = 0; c < cols; c++) tr.insertCell().textContent = vals[c] ?? '';
        });
        scroller.append(table);
      };
      picker.onchange = paintSheet;
      paintSheet();
      wrap.append(picker, scroller);
      viewport.replaceChildren(wrap);
      return scroller;
    };

    const loadPreviewPane = async (paneEl, item, side, controller) => {
      const body = paneEl.querySelector('.compare-pane-body');
      const pager = paneEl.querySelector('.compare-pane-pager');
      body.innerHTML = `<p class="compare-preview-msg" role="status">${esc(ct('previewLoading'))}</p>`;
      pager.hidden = true;
      try {
        const resp = await fetch(previewUrlFor(item), { signal: controller.signal });
        if (!resp.ok) throw new Error('preview failed');
        const data = await resp.json();
        if (controller.signal.aborted || !paneEl.isConnected) return null;
        if (data.kind === 'pdf') {
          let curPage = data.page || 0;
          const total = data.page_count || 1;
          const scroller = document.createElement('div');
          scroller.className = 'compare-preview-scroll compare-pdf-scroll';
          const img = document.createElement('img');
          img.className = 'compare-pdf-page';
          scroller.append(img);
          body.replaceChildren(scroller);
          pager.hidden = total <= 1;
          const prevBtn = pager.querySelector('[data-page-step="-1"]');
          const nextBtn = pager.querySelector('[data-page-step="1"]');
          const pageLabel = pager.querySelector('[data-page-label]');
          const showPage = val => {
            curPage = val.page;
            img.src = 'data:image/png;base64,' + val.data;
            img.alt = ct('pageOf', { p: curPage + 1, total });
            if (pageLabel) pageLabel.textContent = ct('pageOf', { p: curPage + 1, total });
            if (prevBtn) prevBtn.disabled = curPage <= 0;
            if (nextBtn) nextBtn.disabled = curPage >= total - 1;
            scroller.scrollTop = 0;
          };
          const gotoPage = async (target, fromSync = false) => {
            const clamped = Math.max(0, Math.min(total - 1, target));
            if (clamped === curPage) return;
            if (prevBtn) prevBtn.disabled = true;
            if (nextBtn) nextBtn.disabled = true;
            try {
              const r2 = await fetch(previewUrlFor(item, clamped), { signal: controller.signal });
              if (!r2.ok) throw new Error('page failed');
              const v2 = await r2.json();
              if (controller.signal.aborted || !paneEl.isConnected) return;
              if (v2.kind === 'pdf') showPage(v2);
            } catch (_) {
              if (!controller.signal.aborted && paneEl.isConnected) {
                if (prevBtn) prevBtn.disabled = curPage <= 0;
                if (nextBtn) nextBtn.disabled = curPage >= total - 1;
              }
            }
            if (!fromSync && syncPage && previewState) {
              const other = side === 'A' ? previewState.gotoB : previewState.gotoA;
              other?.(clamped, true);
            }
          };
          if (prevBtn) prevBtn.onclick = () => void gotoPage(curPage - 1);
          if (nextBtn) nextBtn.onclick = () => void gotoPage(curPage + 1);
          showPage(data);
          return { scroller, gotoPage, isPdf: total > 1 };
        }
        if (data.kind === 'document') {
          const scroller = document.createElement('div');
          scroller.className = 'compare-preview-scroll compare-doc-scroll';
          const article = document.createElement('article');
          article.className = 'compare-doc-paper';
          article.innerHTML = data.html || `<p class="compare-preview-msg">${esc(ct('unsupportedPreview'))}</p>`;
          scroller.append(article);
          body.replaceChildren(scroller);
          return { scroller };
        }
        if (data.kind === 'spreadsheet') {
          const scroller = mountWorkbook(body, data.sheets || []);
          return { scroller };
        }
        if (data.kind === 'image') {
          const scroller = document.createElement('div');
          scroller.className = 'compare-preview-scroll compare-pdf-scroll';
          const img = document.createElement('img');
          img.className = 'compare-pdf-page';
          img.alt = data.name || '';
          img.src = 'data:image/png;base64,' + data.data;
          scroller.append(img);
          body.replaceChildren(scroller);
          return { scroller };
        }
        if (data.kind === 'text') {
          const scroller = document.createElement('div');
          scroller.className = 'compare-preview-scroll compare-text-scroll';
          const pre = document.createElement('pre');
          pre.textContent = data.text || '';
          scroller.append(pre);
          body.replaceChildren(scroller);
          return { scroller };
        }
        body.innerHTML = `<p class="compare-preview-msg">${esc(mailaiSystemMessage(data.message) || ct('unsupportedPreview'))}</p>`;
        return null;
      } catch (_) {
        if (!controller.signal.aborted && paneEl.isConnected) {
          body.innerHTML = `<p class="compare-preview-msg">${esc(ct('previewFailed'))}</p>`;
        }
        return null;
      }
    };

    const wireSyncScroll = (sA, sB) => {
      if (!sA || !sB) return;
      let locking = false;
      const mirror = (src, dst) => {
        if (!syncScroll || locking) return;
        const maxSrc = src.scrollHeight - src.clientHeight;
        const maxDst = dst.scrollHeight - dst.clientHeight;
        if (maxSrc <= 0 || maxDst <= 0) return;
        locking = true;
        dst.scrollTop = Math.round((src.scrollTop / maxSrc) * maxDst);
        requestAnimationFrame(() => { locking = false; });
      };
      sA.addEventListener('scroll', () => mirror(sA, sB), { passive: true });
      sB.addEventListener('scroll', () => mirror(sB, sA), { passive: true });
    };

    const renderBody = () => {
      previewState?.controller?.abort();
      previewState = null;

      const viewSwitchHtml = hasDiff && canPreview
        ? `<span class="diff-mode-toggle" role="group">
            <button type="button" data-diff-view="split" aria-pressed="${viewMode === 'split'}">${esc(ct('viewSplit'))}</button>
            <button type="button" data-diff-view="preview" aria-pressed="${viewMode === 'preview'}">${esc(ct('viewPreview'))}</button>
          </span>`
        : '';

      const splitControlsHtml = viewMode === 'split'
        ? `<span class="diff-mode-toggle" role="group">
            <button type="button" data-diff-mode="changes" aria-pressed="${onlyChanges}">${esc(ct('onlyChanges'))}</button>
            <button type="button" data-diff-mode="context" aria-pressed="${!onlyChanges}">${esc(ct('withContext'))}</button>
          </span>${activeHunks.length > 1 ? `<span class="diff-nav-group"><button type="button" data-diff-nav="-1">${esc(ct('prevChange'))}</button><span class="diff-nav-pos">${focusIdx + 1} / ${activeHunks.length}</span><button type="button" data-diff-nav="1">${esc(ct('nextChange'))}</button></span>` : ''}`
        : `<label class="diff-sync-check"><input type="checkbox" data-diff-sync-scroll ${syncScroll ? 'checked' : ''}><span>${esc(ct('syncScroll'))}</span></label><label class="diff-sync-check" data-diff-sync-page-wrap hidden><input type="checkbox" data-diff-sync-page ${syncPage ? 'checked' : ''}><span>${esc(ct('syncPage'))}</span></label>`;

      const statsHtml = hasDiff
        ? `<div class="diff-stats">
            <span class="diff-stat-pill">${esc(ct('changesCount', { n: activeHunks.length }))}</span>
            ${addedTotal ? `<span class="diff-stat-pill is-added">${esc(ct('addedCount', { n: addedTotal }))}</span>` : ''}
            ${removedTotal ? `<span class="diff-stat-pill is-removed">${esc(ct('removedCount', { n: removedTotal }))}</span>` : ''}
          </div>`
        : `<div class="diff-stats"><span class="diff-stat-pill">${esc(ct('viewPreview'))}</span></div>`;

      if (viewMode === 'preview') {
        output.innerHTML = `<div class="diff-toolbar">${statsHtml}<div class="diff-controls">${viewSwitchHtml}${splitControlsHtml}</div></div>
          <div class="compare-preview-grid">
            <section class="compare-preview-pane" data-preview-pane="A">
              <header class="compare-pane-head">
                <span class="compare-pane-badge is-a">A</span>
                <span class="compare-pane-title" title="${esc(labelFor(fileA, 'fileALabel'))}">${esc(labelFor(fileA, 'fileALabel'))}</span>
                <span class="compare-pane-pager" hidden><button type="button" data-page-step="-1">${esc(ct('prevPage'))}</button><small data-page-label></small><button type="button" data-page-step="1">${esc(ct('nextPage'))}</button></span>
              </header>
              <div class="compare-pane-body"></div>
            </section>
            <section class="compare-preview-pane" data-preview-pane="B">
              <header class="compare-pane-head">
                <span class="compare-pane-badge is-b">B</span>
                <span class="compare-pane-title" title="${esc(labelFor(fileB, 'fileBLabel'))}">${esc(labelFor(fileB, 'fileBLabel'))}</span>
                <span class="compare-pane-pager" hidden><button type="button" data-page-step="-1">${esc(ct('prevPage'))}</button><small data-page-label></small><button type="button" data-page-step="1">${esc(ct('nextPage'))}</button></span>
              </header>
              <div class="compare-pane-body"></div>
            </section>
          </div>`;
        const controller = new AbortController();
        previewState = { controller, gotoA: null, gotoB: null };
        const paneA = output.querySelector('[data-preview-pane="A"]');
        const paneB = output.querySelector('[data-preview-pane="B"]');
        Promise.all([
          loadPreviewPane(paneA, fileA, 'A', controller),
          loadPreviewPane(paneB, fileB, 'B', controller),
        ]).then(([resA, resB]) => {
          if (controller.signal.aborted || !output.isConnected) return;
          if (previewState) {
            previewState.gotoA = resA?.gotoPage || null;
            previewState.gotoB = resB?.gotoPage || null;
          }
          const pageWrap = output.querySelector('[data-diff-sync-page-wrap]');
          if (pageWrap) pageWrap.hidden = !(resA?.isPdf && resB?.isPdf);
          wireSyncScroll(resA?.scroller, resB?.scroller);
        });
        return;
      }

      const shown = onlyChanges ? activeHunks : hunks;
      const bodyHtml = shown.length ? shown.map((h, idx) => {
        const rows = onlyChanges ? h.pairs.filter(p => p.kind !== 'context') : h.pairs;
        return `<section class="diff-hunk${idx === focusIdx ? ' is-focused' : ''}" data-diff-hunk="${idx}">
          <header class="diff-hunk-head"><strong>${esc(ct('hunkTitle', { n: idx + 1 }))}</strong><small>${esc(ct('hunkLines', { a: h.startA, b: h.startB }))}</small></header>
          <div class="split-diff-rows">${rows.map(p => `<div class="split-diff-row is-${p.kind}">${renderCell(p.left, p.kind === 'context' ? 'context' : 'removed')}${renderCell(p.right, p.kind === 'context' ? 'context' : 'added')}</div>`).join('')}</div>
        </section>`;
      }).join('') : `<div class="diff-empty-notice">${esc(ct('noVisibleDiff'))}</div>`;

      output.innerHTML = `<div class="diff-toolbar">${statsHtml}<div class="diff-controls">${viewSwitchHtml}${splitControlsHtml}</div></div>
        <div class="split-col-headers">
          <div class="split-col-head is-a"><span class="compare-pane-badge is-a">A</span><span title="${esc(labelFor(fileA, 'fileALabel'))}">${esc(labelFor(fileA, 'fileALabel'))}</span></div>
          <div class="split-col-head is-b"><span class="compare-pane-badge is-b">B</span><span title="${esc(labelFor(fileB, 'fileBLabel'))}">${esc(labelFor(fileB, 'fileBLabel'))}</span></div>
        </div>
        <div class="diff-hunks">${bodyHtml}</div>`;
    };

    renderBody();
    output.onchange = event => {
      if (event.target.matches('[data-diff-sync-scroll]')) syncScroll = event.target.checked;
      if (event.target.matches('[data-diff-sync-page]')) syncPage = event.target.checked;
    };
    output.onclick = event => {
      const viewBtn = event.target.closest('[data-diff-view]');
      if (viewBtn && viewBtn.dataset.diffView !== viewMode) {
        viewMode = viewBtn.dataset.diffView;
        renderBody();
        return;
      }
      const modeBtn = event.target.closest('[data-diff-mode]');
      if (modeBtn) {
        onlyChanges = modeBtn.dataset.diffMode === 'changes';
        renderBody();
        return;
      }
      const navBtn = event.target.closest('[data-diff-nav]');
      if (navBtn && activeHunks.length > 1) {
        focusIdx = (focusIdx + Number(navBtn.dataset.diffNav) + activeHunks.length) % activeHunks.length;
        renderBody();
        const target = output.querySelector(`[data-diff-hunk="${focusIdx}"]`);
        const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
        target?.scrollIntoView({ block: 'nearest', behavior });
      }
    };
    return () => { previewState?.controller?.abort(); };
  }

  async function compareAttachmentCandidates(accountId,file) {
    const rev=open(mailaiText('核对同名附件'),`<p class="productivity-lead">${esc(file.name)}</p><p class="productivity-hint"><span data-i18n="ui.74e3b3b1b04e">下面是同名文件候选，不一定属于同一材料。请根据来源邮件核对，再选择两份查看文字差异。</span></p><div data-file-versions aria-live="polite"><span data-i18n="ui.0bc74213dba1">正在查找同名附件…</span></div>`,accountId);
    dialog.dataset.panel='attachment-compare';
    const host=dialog.querySelector('[data-file-versions]'), finish=window.mailaiMotion.pending(host);
    bindAttachmentSources(host,accountId);
    const tCmp=(key, params)=>{
      let text=mailaiT(key) || MAILAI_UI_COPY[key]?.[0] || key;
      if (params) Object.entries(params).forEach(([k,v])=>{ text=text.replaceAll(`{${k}}`, String(v)); });
      return text;
    };
    const statusLabel=(status)=>{
      if (status==='spam') return tCmp('compare.statusSpam');
      if (status==='trash') return tCmp('compare.statusTrash');
      if (status==='quarantine') return tCmp('compare.statusQuarantine');
      return '';
    };
    const formatFolders=(list)=>{
      const labels=[];
      for (const s of ['spam','trash','quarantine']) {
        if (list.some(item=>item.status===s)) labels.push(statusLabel(s));
      }
      return labels.join(' / ');
    };
    const renderExcludedRows=(list)=>`<div class="compare-excluded-list">${list.map(item=>{
      const tag=statusLabel(item.status);
      return `<div class="compare-excluded-row"><div class="compare-excluded-info"><span class="compare-status-badge is-${esc(item.status || 'other')}">${esc(tag)}</span><strong>${esc(item.subject || mailaiText('无主题'))}</strong><small>${esc(fmtDate(item.date))}</small></div><div class="compare-excluded-actions"><a class="compare-mini-link" data-preview-attachment href="${esc(mailboxResourceUrl(`/api/emails/${Number(item.email_id)}/attachments/${Number(item.index)}`,accountId))}" download="${esc(item.name)}">${esc(tCmp('compare.previewFile'))}</a><button type="button" class="compare-mini-btn" data-file-source-email="${Number(item.email_id)}">${esc(tCmp('compare.viewSource'))}</button></div></div>`;
    }).join('')}</div>`;
    try {
      const result=await api('/api/productivity/attachments/versions?name='+encodeURIComponent(file.name),{accountId});
      if (!live(rev)) return;
      const normalize=item=>({...item,index:Number(item.attachment_index),name:file.name,status:item.status || 'inbox'});
      const normalItems=(result.items || []).map(normalize);
      const excludedItems=(result.excluded || []).map(normalize);
      const inactiveItems=excludedItems.filter(item=>item.status==='spam' || item.status==='trash');
      const quarantinedItems=excludedItems.filter(item=>item.status==='quarantine');
      const combinedPool=[...normalItems, ...inactiveItems].sort((a,b)=>String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.email_id)-Number(a.email_id)));
      let includeInactive=false;
      let abortPreview=null;
      const paint=()=>{
        abortPreview?.(); abortPreview=null; msg('');
        const activeItems=includeInactive ? combinedPool : normalItems;
        const quarantineBlock=quarantinedItems.length
          ? `<details class="productivity-help compare-quarantine-box"><summary>${esc(tCmp('compare.quarantineSummary', { n: quarantinedItems.length }))}</summary>${renderExcludedRows(quarantinedItems)}</details>`
          : '';
        if (activeItems.length<2) {
          if (!excludedItems.length) {
            host.innerHTML=`<div class="productivity-empty"><strong><span data-i18n="ui.8a9ad8f9ddcf">没有其他同名附件</span></strong><p><span data-i18n="ui.50c0585d008b">可以预览原文件，或返回附件中心查找其他文件。</span></p></div>${attachmentLinks(file,accountId)}`;
            return;
          }
          const heading=normalItems.length ? tCmp('compare.onlyInactiveTitle') : tCmp('compare.noneInboxTitle');
          const canInclude=combinedPool.length>=2 && inactiveItems.length>0;
          const desc=inactiveItems.length
            ? tCmp('compare.onlyInactiveDesc', { folders: formatFolders(excludedItems), n: excludedItems.length })
            : tCmp('compare.onlyQuarantineDesc', { n: quarantinedItems.length });
          host.innerHTML=`<div class="productivity-empty compare-excluded-empty"><strong>${esc(heading)}</strong><p>${esc(desc)}</p>${canInclude?`<div class="compare-excluded-cta"><button type="button" class="primary-action" data-compare-include-inactive>${esc(tCmp('compare.includeInactiveBtn', { n: inactiveItems.length }))}</button></div>`:''}</div><div class="compare-excluded-section"><p class="compare-excluded-heading">${esc(tCmp('compare.detectedOthersHeading', { n: excludedItems.length }))}</p>${renderExcludedRows(excludedItems)}</div>${attachmentLinks(file,accountId)}`;
          const includeBtn=host.querySelector('[data-compare-include-inactive]');
          if (includeBtn) includeBtn.onclick=()=>{ includeInactive=true; paint(); };
          return;
        }
        const optionLabel=(item)=>{
          const tag=statusLabel(item.status);
          return `${fmtDate(item.date)} · ${item.subject || mailaiText('无主题')}${tag ? ` [${tag}]` : ''}`;
        };
        const options=activeItems.map((item,i)=>`<option value="${i}">${esc(optionLabel(item))}</option>`).join('');
        const previewBtnLabel=tCmp('compare.viewPreview');
        const inactiveToggleBar=inactiveItems.length
          ? `<label class="compare-inactive-toggle"><input type="checkbox" data-compare-inactive-toggle ${includeInactive?'checked':''}><span>${esc(tCmp('compare.includeInactiveToggle', { n: inactiveItems.length }))}</span></label>`
          : '';
        host.innerHTML=`${inactiveToggleBar}<div class="productivity-grid"><label><span data-i18n="ui.9ac6d364aa41">文件 A</span><select data-compare-before>${options}</select><span data-compare-source-a></span></label><label><span data-i18n="ui.aba8f0d0e319">文件 B</span><select data-compare-after>${options}</select><span data-compare-source-b></span></label></div><div class="compare-action-bar"><label class="productivity-check-row"><input type="checkbox" data-compare-confirm><span><span data-i18n="ui.89708cbd8fc2">我已核对来源，这两份文件属于同一材料</span><small><span data-i18n="ui.f30dcd2ace31">不同月份的报表或不同项目的同名附件，差异通常不代表修订。</span></small></span></label><div class="compare-primary-actions"><button type="button" data-compare-run class="primary-action" disabled><span data-i18n="ui.491269b3ec34">查看文字差异</span></button><button type="button" data-compare-side-preview class="compare-secondary-btn">${esc(previewBtnLabel)}</button></div></div><p class="productivity-hint"><span data-i18n="ui.0b8d69225e8d">仅比较可提取的文字。不会判断哪份有效，也不汇总金额；Excel 不重算公式。</span></p><div data-compare-summary role="status"></div><div class="productivity-diff" data-compare-output hidden></div><details class="productivity-help" data-compare-notes hidden><summary><span data-i18n="ui.bdbace2402dc">查看两份文件的读取范围</span></summary><div></div></details>${quarantineBlock}`;
        const inactiveToggle=host.querySelector('[data-compare-inactive-toggle]');
        if (inactiveToggle) inactiveToggle.onchange=()=>{ includeInactive=inactiveToggle.checked; paint(); };
        const before=host.querySelector('[data-compare-before]'), after=host.querySelector('[data-compare-after]'), confirm=host.querySelector('[data-compare-confirm]'), button=host.querySelector('[data-compare-run]'), sidePreviewBtn=host.querySelector('[data-compare-side-preview]');
        const current=activeItems.findIndex(item=>attachmentRef(item)===attachmentRef(file));
        before.value=String(current<0?0:current); after.value=String(before.value==='0'?1:0);
        let epoch=0, working=false;
        const update=()=>{++epoch;abortPreview?.();abortPreview=null;confirm.checked=false;host.querySelector('[data-compare-summary]').replaceChildren();host.querySelector('[data-compare-output]').hidden=true;host.querySelector('[data-compare-notes]').hidden=true;msg('');
          host.querySelector('[data-compare-source-a]').innerHTML=attachmentLinks(activeItems[Number(before.value)],accountId);
          host.querySelector('[data-compare-source-b]').innerHTML=attachmentLinks(activeItems[Number(after.value)],accountId);
          button.disabled=true;
          sidePreviewBtn.disabled=before.value===after.value;
        };
        before.onchange=update;after.onchange=update;confirm.onchange=()=>{button.disabled=working || !confirm.checked || before.value===after.value;};update();
        sidePreviewBtn.onclick=()=>{
          if (sidePreviewBtn.disabled) return;
          abortPreview?.();
          const itemA=activeItems[Number(before.value)], itemB=activeItems[Number(after.value)];
          const output=host.querySelector('[data-compare-output]');
          abortPreview=renderAttachmentDiff(output, '', { fileA: itemA, fileB: itemB, accountId, initialView: 'preview' });
          output.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        };
        button.onclick=async()=>{
          if (button.disabled) return;
          const requestEpoch=epoch; working=true;button.disabled=true;mailaiBindUI(button, "textContent", () => (mailaiText('正在读取并比较…')));button.setAttribute('aria-busy','true');
          try {
            const itemA=activeItems[Number(before.value)], itemB=activeItems[Number(after.value)];
            const payload={items:[itemA,itemB].map(item=>({email_id:item.email_id,index:item.index}))};
            if (includeInactive) payload.include_inactive=true;
            const data=await api('/api/productivity/attachments/compare',{accountId,...json(payload)});
            if (!live(rev) || requestEpoch!==epoch) return;
            const title=data.identical?mailaiText('两份文件的内容完全相同'):data.text_equal?(data.limited?mailaiText('已读取的部分文字相同，未读取内容尚未核对'):mailaiText('可提取的文字相同，格式和图片尚未核对')):mailaiTemplate`${data.limited?mailaiText('部分文字'):mailaiText('文字')}有差异${data.diff_truncated?mailaiText('（仅显示前 200 行）'):''}`;
            host.querySelector('[data-compare-summary]').innerHTML=`<div class="attachment-comparison-summary" data-state="${data.identical?'identical':data.limited?'partial':'text'}"><span class="attachment-comparison-kicker">${data.identical?mailaiText('完整文件核对'):mailaiText('文字核对结果')}</span><strong>${esc(title)}</strong><p>${data.identical?mailaiText('文件字节一致，无需重复下载。'):esc(data.scope)}</p></div>`;
            const output=host.querySelector('[data-compare-output]');
            abortPreview?.();
            if (data.diff) {
              abortPreview=renderAttachmentDiff(output, data.diff, { fileA: itemA, fileB: itemB, accountId, initialView: 'split' });
            } else {
              abortPreview=null;
              output.hidden=true;
              output.replaceChildren();
            }
            const notes=host.querySelector('[data-compare-notes]');notes.hidden=false;notes.querySelector('div').innerHTML=data.notes.map((note,i)=>`<p><strong><span data-i18n="ui.e9b5058c6501">文件 ${i?'B':'A'}</span></strong>：${esc(note)}</p>`).join('');
            window.mailaiMotion.reveal(host.querySelector('[data-compare-summary]'));
          } catch(error) {if(live(rev) && requestEpoch===epoch) msg(mailaiText('比较未完成：')+mailaiSystemMessage(error.message),true);}
          finally {working=false;if(button.isConnected){button.removeAttribute('aria-busy');mailaiBindUI(button, "textContent", () => (mailaiText('查看文字差异')));button.disabled=!confirm.checked || before.value===after.value;}}
        };
      };
      paint();
    } catch(error) {if(live(rev)) mailaiBindUI(host, "textContent", () => (mailaiText('同名附件读取失败：')+mailaiSystemMessage(error.message)));}
    finally {finish();}
  }
  async function shares(accountId = owner()) {
    const rev = open(
      mailaiText("已分享文件"),
      `<p class="productivity-lead"><span data-i18n="ui.e1dca25800f9">管理邮件里的大文件下载链接</span></p><p class="productivity-hint"><span data-i18n="ui.cfc2ef87342c">大文件上传到你配置的腾讯云存储，再把下载链接插入邮件。这里只显示已上传文件，普通邮件附件不会自动出现在这里。</span></p><div class="productivity-actions">${button(mailaiText("写邮件并添加大文件"), "new-share")}</div><div data-share-links></div><details class="productivity-help"><summary><span data-i18n="ui.3b3f784aab6a">链接到期后会怎样？</span></summary><p><span data-i18n="ui.a1a70a4996cb">收件人将无法使用已到期的链接。重新生成后，需要把新链接发给收件人；旧邮件不会自动更新。上传的文件仍在你的存储桶内。</span></p></details>`,
      accountId,
    );
    dialog.dataset.panel = 'shares';
    const account = dialogAccount;
    dialog.querySelector('[data-productivity-action="new-share"]').onclick = event => busy(event.currentTarget,async()=>{ dialog.close(); closeAttachmentCenter(); const opened=await openCompose({account_id:account}); if (opened !== false && composeAccountId === account) await openShareLinkDialog(); });
    try {
      const items = await panelRequest(rev, mailaiText("正在读取分享链接…"), "/api/productivity/shares/list", {
        accountId: account,
      });
      if (!live(rev)) return;
      const host = dialog.querySelector("[data-share-links]");
      host.innerHTML =
        items
          .map(
            (r, i) =>
              `<div class="productivity-source-quote"><strong>${esc(r.name)}</strong><p>${new Date(r.expires_at) <= new Date() ? mailaiText("已过期") : mailaiText("有效至")} ${esc(new Date(r.expires_at).toLocaleString(currentI18nLanguage()))}</p><div class="productivity-actions"><button type="button" data-share-copy="${i}" ${new Date(r.expires_at) <= new Date() ? "disabled" : ""}><span data-i18n="ui.b525d731a0db">复制下载链接</span></button><button type="button" data-share-renew="${i}"><span data-i18n="ui.6f086b9c567d">生成新链接 · 7 天</span></button></div></div>`,
          )
          .join("") || "<div class=\"productivity-empty\"><strong><span data-i18n=\"ui.84c0b545d3df\">还没有分享过大文件</span></strong><p><span data-i18n=\"ui.23d319d141ab\">点击上方按钮，在写信时选择文件、设置有效期，上传后将下载链接插入正文。首次使用需要连接你自己的腾讯云存储；也可把已有网盘链接直接粘贴进邮件。</span></p></div>";
      host.querySelectorAll("[data-share-copy]").forEach(
        (n) =>
          (n.onclick = () =>
            busy(n, async () => {
              await navigator.clipboard.writeText(
                items[Number(n.dataset.shareCopy)].url,
              );
              if (live(rev)) msg(mailaiText("链接已复制"));
            })),
      );
      host.querySelectorAll("[data-share-renew]").forEach(
        (n) =>
          (n.onclick = () =>
            busy(n, async () => {
              const i = Number(n.dataset.shareRenew);
              const result = await api(
                `/api/productivity/shares/${items[i].id}/renew`,
                { accountId: account, ...json({ days: 7 }) },
              );
              if (!live(rev)) return;
              items[i] = { ...items[i], ...result };
              const card = n.closest('.productivity-source-quote');
              mailaiBindUI(card.querySelector('p'), "textContent", () => (mailaiText('有效至 ')+new Date(items[i].expires_at).toLocaleString(currentI18nLanguage())));
              card.querySelector('[data-share-copy]').disabled=false;
              msg(mailaiText("链接已重新生成，请复制后重新分享；旧邮件中的链接不变"));
            })),
      );
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
  }
  async function followups(account = owner()) {
    const
      rev = open(
        mailaiText("等待回复与跟进"),
        `<p class="productivity-hint"><span data-i18n="ui.bcd020da6793">写信的“发送安排”中可设置未回复提醒。仅对成功发送的邮件计时；同步到关联回复后取消提醒。未同步的回复无法判断，不会自动发送催办邮件。</span></p><div data-followup-list></div>`,
        account,
      );
    try {
      const items = await panelRequest(rev, mailaiText("正在读取跟进记录…"), "/api/productivity/followups/list", {
        accountId: account,
      });
      if (!live(rev)) return;
      const host = dialog.querySelector("[data-followup-list]");
      host.innerHTML =
        `<div class="productivity-actions"><button type="button" data-followup-todo-center>${esc(mailaiText("在待办中心管理"))}</button></div>` +
        (items
          .map(
            (row, i) =>
              `<div class="productivity-source-quote"><strong>${esc(row.subject || mailaiText("无主题"))}</strong><p>${esc(row.to_addr || "")}</p><small>${esc({ scheduled: row.sent ? mailaiText("已提交提醒") : mailaiText("等待回复"), get replied() { return mailaiText("已同步到回复"); }, get canceled() { return mailaiText("已取消"); } }[row.state] || row.state)} · ${esc(row.at.replace("T", " "))}</small><div class="productivity-actions"><button type="button" data-followup-open="${i}"><span data-i18n="ui.c259135be1d3">查看已发送邮件</span></button>${row.state === "scheduled" ? `<button type="button" data-followup-ai="${i}" class="primary-action">${esc(mailaiText("AI 一键催办"))}</button><button type="button" data-followup-prepare="${i}">${esc(mailaiText("准备跟进草稿"))}</button><input type="datetime-local" data-followup-at="${i}" value="${esc(row.at.slice(0, 16))}" aria-label="新的跟进时间" data-i18n-aria="ui.6da097eb22f3"><button type="button" data-followup-save="${i}"><span data-i18n="ui.fd094431c8ca">调整时间</span></button><button type="button" data-followup-cancel="${i}"><span data-i18n="ui.f3b07169f705">取消提醒</span></button>` : ""}</div></div>`,
          )
          .join("") ||
        mailaiText("没有发信跟进记录。请在写信的“发送安排”中设置未回复提醒。"));
      host.querySelector('[data-followup-todo-center]')?.addEventListener('click', async () => {
        dialog.close();
        await openTodoCenter?.();
        window.mailaiTodoTab?.('followups');
      });
      host.querySelectorAll('[data-followup-ai]').forEach(btn => {
        btn.onclick = () => busy(btn, async () => {
          const id = items[Number(btn.dataset.followupAi)].sent_id;
          if (!live(rev)) return;
          dialog.close();
          await window.mailaiDraftFollowup(id, account);
        });
      });
      host.querySelectorAll('[data-followup-prepare]').forEach(btn => {
        btn.onclick = () => busy(btn, async () => {
          const id = items[Number(btn.dataset.followupPrepare)].sent_id;
          if (!live(rev)) return;
          dialog.close();
          await window.mailaiPrepareFollowup(id, account);
        });
      });
      host.querySelectorAll("[data-followup-open]").forEach(
        (btn) =>
          (btn.onclick = () =>
            busy(btn, async () => {
              await revealResult(
                {
                  kind: "sent",
                  id: items[Number(btn.dataset.followupOpen)].sent_id,
                },
                account,
              );
              if (live(rev)) dialog.close();
            })),
      );
      for (const action of ["save", "cancel"])
        host.querySelectorAll("[data-followup-" + action + "]").forEach(
          (btn) =>
            (btn.onclick = () =>
              busy(btn, async () => {
                const index = Number(
                  btn.getAttribute("data-followup-" + action),
                );
                await api(
                  "/api/productivity/followups/" + items[index].sent_id,
                  {
                    accountId: account,
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      at: host.querySelector(
                        '[data-followup-at="' + index + '"]',
                      ).value,
                      cancel: action === "cancel",
                    }),
                  },
                );
                if (live(rev)) followups(account);
              })),
        );
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
  }
  async function scheduled() { openTaskCenter(); }
  async function scheduleTime(token, account) {
    const rev = open(mailaiText("调整发送时间"), "<label><span data-i18n=\"ui.4e12454a1dd1\">计划发送时间</span><input type=\"datetime-local\" data-outbox-time></label><p class=\"productivity-hint\"><span data-i18n=\"ui.15c8e0a5b893\">电脑联网且 MailAI 运行时执行；退出期间无法准时发送。调整时间不会修改邮件内容。</span></p><div class=\"productivity-actions\"><button type=\"button\" data-save-time class=\"primary-action\"><span data-i18n=\"ui.f0f609f1e296\">保存时间</span></button></div>", account);
    try {
      const rows = await panelRequest(rev, mailaiText("正在读取发送安排…"), "/api/mail/outbox", {accountId:account});
      if (!live(rev)) return;
      const row = rows.find(r => r.token === token);
      if (!row || row.status !== 'queued') throw Error(mailaiText('任务已开始发送或已结束，不能修改时间'));
      dialog.querySelector('[data-outbox-time]').value = row.due_at?.slice(0,16) || '';
      dialog.querySelector('[data-save-time]').onclick = event => busy(event.currentTarget, async () => {
        await api(`/api/mail/outbox/${encodeURIComponent(token)}/schedule`, {accountId:account, method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({at:dialog.querySelector('[data-outbox-time]').value})});
        if (live(rev)) { dialog.close(); toast(mailaiText('发送时间已修改'), 'success'); refreshTaskCenter(); }
      });
    } catch(error) { if (live(rev)) msg(mailaiSystemMessage(error.message),true); }
  }
  async function calendar(account = owner()) {
    const email = account === owner() && selectedEmailDetail ? selectedEmailDetail : { id: 0, subject: "" };
    const rev = open(
      mailaiText("会议安排"),
      `<label><span data-i18n="ui.961ddaf780e3">导入 ICS 日历文件</span><input id="productivity-calendar-file" type="file" accept=".ics,text/calendar"></label><div id="productivity-invitations"></div><p><span data-i18n="ui.5c56bfb6da4b">核对后创建日历事件：</span></p><div class="productivity-grid"><label class="wide"><span data-i18n="ui.c3405f8c7d9d">标题</span><input id="productivity-event-title"></label><label><span data-i18n="ui.1b1b03a8147d">开始时间（本地）</span><input type="datetime-local" id="productivity-event-start"></label><label><span data-i18n="ui.7a5c755878e3">结束时间（本地）</span><input type="datetime-local" id="productivity-event-end"></label><label class="wide"><span data-i18n="ui.253ac66fb8e1">地点</span><input id="productivity-event-location"></label></div><div class="productivity-actions">${button(mailaiText("导出日历事件"), "export-event", 'class="primary-action"')}${button(mailaiText("打开日程时间线"), "open-timeline")}</div><p class="productivity-hint"><span data-i18n="ui.21e07454f9db">导入文件只预览邀请；可下载原始 ICS 导入系统日历。接受/拒绝需核对并发送日历回复，对方服务可能不自动更新。手动创建的日期由你核对填写。</span></p>`,
      account,
    );
    dialog.querySelector("#productivity-event-title").value =
      email.subject || "";
    function show(events, fromMail = true) {
      const host = dialog.querySelector("#productivity-invitations");
      host.innerHTML =
        events
          .map(
            (r, i) =>
              `<div class="productivity-source-quote"><strong>${esc(r.title)}</strong><p>${esc(r.dtstart)} ${esc(r.dtstart_tzid || "")} — ${esc(r.dtend || "")} · ${esc(r.location || "")}</p><small>${esc(r.time_note)}</small>${fromMail && r.uid ? `<button data-event-response="${i}" data-response="accepted"><span data-i18n="ui.2825997ff294">接受并起草回复</span></button> <button data-event-response="${i}" data-response="declined"><span data-i18n="ui.724c0db4409a">拒绝并起草回复</span></button>` : ""}</div>`,
          )
          .join("") ||
        "<p class=\"productivity-hint\"><span data-i18n=\"ui.202d91087108\">没有 ICS 邀请，可导入文件或手动安排事件。</span></p>";
      host.querySelectorAll("[data-event-response]").forEach(
        (n) =>
          (n.onclick = () =>
            busy(n, async () => {
              const event = events[Number(n.dataset.eventResponse)];
              const draft = await api(
                `/api/productivity/calendar/${email.id}/response`,
                {
                  accountId: account,
                  ...json({ uid: event.uid, response: n.dataset.response }),
                },
              );
              if (!live(rev)) return;
              await openCompose({
                ...draft,
                body_html: esc(draft.body).replace(/\n/g, "<br>"),
                account_id: account,
              });
              dialog.close();
              toast(draft.notice, "success");
            })),
      );
    }
    try {
      const result = email.id
        ? await panelRequest(rev, mailaiText("正在读取会议邀请…"), `/api/productivity/calendar/${email.id}`, {
            accountId: account,
          })
        : { items: [] };
      if (!live(rev)) return;
      show(result.items);
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
    dialog.querySelector("#productivity-calendar-file").onchange = async (
      event,
    ) => {
      const file = event.target.files[0];
      if (!file) return;
      if (file.size > 500000) return msg(mailaiText("日历文件不能超过 500 KB"), true);
      try {
        const result = await panelRequest(rev, mailaiText("正在解析日历文件…"), "/api/productivity/calendar/import", {
          accountId: account,
          ...json({ text: await file.text() }),
        });
        if (live(rev)) {
          show(result.items, false);
          msg(mailaiTemplate`已预览 ${result.items.length} 项邀请；时间与时区保留原文件。`);
        }
      } catch (error) {
        live(rev) && msg(mailaiSystemMessage(error.message), true);
      }
    };
    dialog.querySelector('[data-productivity-action="open-timeline"]').onclick =
      () => {
        dialog?.open && dialog.close();
        window.openCalendarTimeline?.();
      };
    dialog.querySelector('[data-productivity-action="export-event"]').onclick =
      (n) =>
        busy(n.currentTarget, async () => {
          const data = Object.fromEntries(
            ["title", "start", "end", "location"].map((key) => [
              key,
              dialog.querySelector("#productivity-event-" + key).value,
            ]),
          );
          const response = await fetch("/api/productivity/calendar/export", {
            ...json(data),
            headers: {
              "Content-Type": "application/json",
              "X-MailAI-Account": account,
            },
          });
          if (!response.ok)
            throw Error((await response.json()).detail || mailaiText("导出失败"));
          download(await response.blob(), "meeting.ics", "text/calendar");
          msg(mailaiText("日历文件已导出，请在系统日历中核对后导入"));
        });
  }
  async function evidence() {
    const email = selectedEmailDetail;
    if (!email) return;
    const rev = open(
      mailaiText("跨邮件核对"),
      `<p class="productivity-hint"><span data-i18n="ui.e24dc0e8d944">并列核对同一会话的明确日期与金额。不同事项和报价口径可能不同，片段不能代替最终确认。</span></p><div class="productivity-actions">${button(mailaiText("用 AI 对照日期金额与承诺"), "semantic-evidence")}</div><p class="productivity-hint"><span data-i18n="ui.675b05844efa">AI 核对会将最多 12 封关联往来的正文发送给已配置模型，可能产生 API 用量；附件不包含在本次参考中。</span></p><div data-semantic-evidence></div><div data-evidence></div>`,
    );
    const account = dialogAccount;
    dialog.querySelector(
      '[data-productivity-action="semantic-evidence"]',
    ).onclick = (event) =>
      busy(event.currentTarget, async () => {
        msg(mailaiText("正在对照会话原文…"));
        const result = await api(`/api/productivity/evidence/${email.id}/ai`, {
          accountId: account,
          ...json({}),
        });
        if (!live(rev)) return;
        const host = dialog.querySelector("[data-semantic-evidence]");
        host.innerHTML =
          result.items
            .map(
              (item, i) =>
                `<div class="productivity-source-quote"><small><span data-i18n="ui.a5d301efb09c">AI 变化候选 · 待核对</span></small><strong>${esc(item.label)}</strong><p>${esc(item.before)} → ${esc(item.after)}</p><p><span data-i18n="ui.b16f75061304">原文：${esc(item.before_quote)}</span></p><small>${esc(item.before_source.sender)} · ${esc(item.before_source.date)}</small><p><span data-i18n="ui.1dc8a50a18d6">新原文：${esc(item.after_quote)}</span></p><small>${esc(item.after_source.sender)} · ${esc(item.after_source.date)}</small><p>${esc(item.note)}</p>${item.before_source.risky || item.after_source.risky ? "<p class=\"productivity-error\"><span data-i18n=\"ui.5e5437735a6b\">其中邮件存在风险线索，请先核实来源。</span></p>" : ""}<div class="productivity-actions"><button type="button" data-semantic-source="${i}:before"><span data-i18n="ui.529d780dc923">查看原来源</span></button><button type="button" data-semantic-source="${i}:after"><span data-i18n="ui.da70a5b7c79a">查看新来源</span></button></div></div>`,
            )
            .join("") ||
          "<p><span data-i18n=\"ui.ac54a02394fe\">没有得到能在原文定位的变化候选；不能据此判定没有变化。</span></p>";
        host.querySelectorAll("[data-semantic-source]").forEach(
          (btn) =>
            (btn.onclick = () =>
              busy(btn, async () => {
                const [index, which] = btn.dataset.semanticSource.split(":");
                const source = result.items[Number(index)][which + "_source"];
                await revealResult(
                  { kind: source.source, id: source.id },
                  account,
                );
                if (live(rev)) dialog.close();
              })),
        );
        msg(
          result.scope +
            (result.rejected
              ? mailaiText(" 已过滤 ") + result.rejected + mailaiText(" 项无法核验的输出。")
              : "") +
            (result.limited ? mailaiText(" 会话较长，本次参考不完整。") : ""),
        );
      });
    try {
      const result = await api(`/api/productivity/evidence/${email.id}`, {
        accountId: account,
      });
      if (!live(rev)) return;
      dialog.querySelector("[data-evidence]").innerHTML =
        result.items
          .map(
            (item, i) =>
              `<div class="productivity-source-quote"><small><span data-i18n="ui.69db9adc92f4">${esc(item.date || "")} · ${item.kind === "date" ? mailaiText("日期") : mailaiText("金额")} · 待核对</span></small><strong>${esc(item.value)}</strong><p>${esc(item.quote)}</p><button type="button" data-evidence-source="${i}"><span data-i18n="ui.afa0010e45c4">查看来源邮件</span></button></div>`,
          )
          .join("") ||
        mailaiText("未提取到明确可对照的日期或金额。没有提示不代表不存在变化。");
      dialog.querySelectorAll("[data-evidence-source]").forEach(
        (n) =>
          (n.onclick = () =>
            busy(n, async () => {
              const row = result.items[Number(n.dataset.evidenceSource)];
              await revealResult({ kind: row.source, id: row.id }, account);
              if (live(rev)) dialog.close();
            })),
      );
      msg(result.scope);
    } catch (error) {
      live(rev) && msg(mailaiSystemMessage(error.message), true);
    }
  }
  function focusDialog() {
    const email = selectedEmailDetail;
    if (!email) return;
    const rev = open(
      mailaiText("调整重要程度"),
      `<p><span data-i18n="ui.396c6be93bc6">这封邮件应放在哪个视图？</span></p><div class="productivity-actions">${button(mailaiText("重点邮件"), "focus")}${button(mailaiText("其他邮件"), "other")}${button(mailaiText("恢复自动判断"), "auto")}</div><label><span><input type="checkbox" id="productivity-focus-sender"> <span data-i18n="ui.195522d4d65e">同时应用于该发件人的后续邮件</span></span></label>`,
    );
    const account = dialogAccount;
    dialog.querySelectorAll("[data-productivity-action]").forEach(
      (n) =>
        (n.onclick = () =>
          busy(n, async () => {
            await api(`/api/productivity/focus/${email.id}`, {
              accountId: account,
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                choice:
                  n.dataset.productivityAction === "auto"
                    ? ""
                    : n.dataset.productivityAction,
                sender: dialog.querySelector("#productivity-focus-sender")
                  .checked,
              }),
            });
            if (live(rev)) {
              dialog.close();
              await loadWorkflow();
              toast(mailaiText("重要程度已更新"), "success");
            }
          })),
    );
  }
  function decorateReading() {
    // Mail actions, body and attachments share the existing reading layout.
    document.querySelector(".productivity-reading")?.remove();
  }
  function composeTools() {
    const header = document.querySelector(".compose-card>header");
    if (!header) return;
    const tools = document.createElement("span");
    tools.className='productivity-compose-window-actions';
    tools.innerHTML = `${button(mailaiText("最小化"), "minimize", 'class="productivity-compose-button"')}${button(mailaiText("展开"), "expand", 'class="productivity-compose-button" aria-pressed="false"')}`;
    header.querySelector("#btn-close-compose").before(tools);
    const resume = document.createElement("button");
    resume.type = "button";
    resume.className = "productivity-resume-compose";
    mailaiBindUI(resume, "textContent", () => (mailaiText("继续写邮件")));
    resume.hidden = true;
    document.body.append(resume);
    function canFlipCompose() {
      return !matchMedia("(prefers-reduced-motion: reduce)").matches &&
        document.documentElement.dataset.perfTier !== "low" &&
        !document.documentElement.classList.contains("windows-performance");
    }
    function flipRect(node, from, duration = 220) {
      if (!node || !from || !from.width || !from.height || !node.animate || !canFlipCompose()) return;
      const to = node.getBoundingClientRect();
      if (!to.width || !to.height) return;
      const scale = parseFloat(getComputedStyle(document.body).zoom) || 1;
      const dx = (from.left - to.left) / scale;
      const dy = (from.top - to.top) / scale;
      const sx = Math.max(0.18, Math.min(2.2, from.width / to.width));
      const sy = Math.max(0.12, Math.min(2.2, from.height / to.height));
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) return;
      node.getAnimations().forEach((a) => a.cancel());
      node.animate(
        [
          { transformOrigin: "top left", transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`, opacity: 0.72 },
          { transformOrigin: "top left", transform: "translate3d(0, 0, 0) scale(1, 1)", opacity: 1 },
        ],
        { duration, easing: "cubic-bezier(.22, 1, .36, 1)" },
      );
    }
    function restore() {
      const wasMinimized = document.body.classList.contains("productivity-compose-minimized");
      const pillRect = wasMinimized && !resume.hidden ? resume.getBoundingClientRect() : null;
      document.body.classList.remove("productivity-compose-minimized");
      const card = document.querySelector(".compose-card");
      card.classList.remove("productivity-minimized");
      resume.hidden = true;
      if (wasMinimized) {
        if (pillRect && pillRect.width && canFlipCompose()) flipRect(card, pillRect, 240);
        else window.mailaiMotion.reveal(card);
      }
    }
    resume.onclick = restore;
    tools.onclick = (e) => {
      const node = e.target.closest("[data-productivity-action]");
      if (!node) return;
      if (node.dataset.productivityAction === "minimize") {
        if (draftSession.busy || draftSession.switching) return;
        busy(node, async () => {
          const card = document.querySelector(".compose-card");
          const cardRect = card?.getBoundingClientRect();
          await saveCurrentDraft({ force: true });
          if (!document.body.classList.contains("compose-open")) return;
          document.body.classList.add("productivity-compose-minimized");
          card.classList.add("productivity-minimized");
          resume.hidden = false;
          if (cardRect && cardRect.width && canFlipCompose()) {
            const to = resume.getBoundingClientRect();
            const scale = parseFloat(getComputedStyle(document.body).zoom) || 1;
            const dx = (cardRect.left + cardRect.width / 2 - (to.left + to.width / 2)) / scale;
            const dy = (cardRect.top + cardRect.height / 2 - (to.top + to.height / 2)) / scale;
            resume.getAnimations().forEach((a) => a.cancel());
            resume.animate(
              [
                { transform: `translate3d(calc(-50% + ${dx * 0.35}px), ${dy * 0.35}px, 0) scale(1.18, 1.32)`, opacity: 0.45 },
                { transform: "translate3d(-50%, 0, 0) scale(1, 1)", opacity: 1 },
              ],
              { duration: 220, easing: "cubic-bezier(.22, 1, .36, 1)" },
            );
          }
        });
      } else {
        const card = document.querySelector(".compose-card");
        const before = card?.getBoundingClientRect();
        const expanded = card.classList.toggle("productivity-expanded");
        mailaiBindUI(node, "textContent", () => (expanded ? mailaiText("还原") : mailaiText("展开")));
        node.setAttribute("aria-pressed", String(expanded));
        if (before && canFlipCompose()) flipRect(card, before, 220);
        else window.mailaiMotion.reveal(card);
      }
    };
    const toolbar = document.querySelector(".compose-toolbar-actions");
    const formatToggle = document.getElementById("btn-compose-format");
    const formatTools = document.getElementById("compose-format-tools");
    function setFormatOpen(open) {
      formatToggle.setAttribute("aria-expanded", String(open));
      formatTools.hidden = !open;
    }
    formatToggle.onpointerdown = rememberComposeSelection;
    formatToggle.onclick = event => {
      const open = formatTools.hidden;
      setFormatOpen(open);
      if (open && event.detail === 0) document.getElementById("compose-block-format").focus();
    };
    const tpl = document.createElement("button");
    tpl.type = "button";
    tpl.className = "compose-tool-labeled";
    mailaiBindUI(tpl, "textContent", () => (mailaiText("模板")));
    tpl.onclick = templates;
    toolbar.querySelector("#btn-compose-guard").after(tpl);
    const phrase = document.createElement("button");
    phrase.type = "button";
    phrase.className = "compose-tool-labeled";
    mailaiBindUI(phrase, "textContent", () => (mailaiText("短语")));
    phrase.onpointerdown = captureSnippetRange;
    phrase.onclick = snippets;
    tpl.after(phrase);
    const footer = document.querySelector(".compose-card>footer>div");
    const schedule = document.createElement("button");
    schedule.type = "button";
    schedule.className = "btn-ghost";
    mailaiBindUI(schedule, "textContent", () => (mailaiText("发送安排")));
    schedule.id = "productivity-schedule-button";
    footer.prepend(schedule);
    const input = document.createElement("input");
    input.type = "hidden";
    input.id = "compose-send-at";
    footer.append(input);
    const followDays = document.createElement("input");
    followDays.type = "hidden";
    followDays.id = "compose-followup-days";
    followDays.value = "0";
    footer.append(followDays);
    const followAt = document.createElement("input");
    followAt.type = "hidden";
    followAt.id = "compose-followup-at";
    footer.append(followAt);
    const updateSendArrangement = () => {
      mailaiBindUI(schedule, "textContent", () => (input.value
        ? mailaiText("定时发送") +
          (Number(followDays.value) || followAt.value ? mailaiText(" · 跟进") : "")
        : Number(followDays.value) || followAt.value
          ? mailaiText("发送与跟进")
          : mailaiText("发送安排")));
      mailaiBindUI(schedule, "title", () => (mailaiText("定时发送与未回复提醒") +
        (input.value ? " · " + input.value.replace("T", " ") : "")));
    };
    schedule.onclick = () => {
      const session = draftSession,
        rev = open(
          mailaiText("发送安排"),
          `<div class="productivity-grid"><label><span data-i18n="ui.2a4d6dbccfa9">发送方式</span><select id="send-arrangement-mode"><option value="now" data-i18n="ui.5683dc19bd55">立即发送</option><option value="scheduled" data-i18n="ui.33e4b16591ac">定时发送</option></select></label><label data-send-time hidden><span data-i18n="ui.4e12454a1dd1">计划发送时间</span><input type="datetime-local" id="productivity-send-at"></label><label><span data-i18n="ui.6083893c9f74">未回复时提醒</span><select id="followup-choice"><option value="0" data-i18n="ui.0f207fc4c5e1">不提醒</option><option value="1" data-i18n="ui.b5cb6341c12e">成功发送后 1 天</option><option value="3" data-i18n="ui.6ac0268471f6">成功发送后 3 天</option><option value="7" data-i18n="ui.866887715c00">成功发送后 7 天</option><option value="custom" data-i18n="ui.e39b120b61c5">指定跟进时间</option></select></label><label data-followup-custom hidden><span data-i18n="ui.fb592eec3572">跟进时间</span><input type="datetime-local" id="followup-custom-at"></label></div><p class="productivity-hint"><span data-i18n="ui.1739e5c4b141">保存安排后，仍需点击写信窗口“发送”提交。定时发送和提醒需要电脑开机、联网且 MailAI 运行。跟进只在本机未同步到关联回复时提醒，不自动催办。</span></p><div class="productivity-actions">${button(mailaiText("保存安排"), "save-send-arrangement", 'class="primary-action"')}</div>`,
          composeAccountId,
        );
      const mode = dialog.querySelector("#send-arrangement-mode"),
        at = dialog.querySelector("#productivity-send-at"),
        choice = dialog.querySelector("#followup-choice"),
        follow = dialog.querySelector("#followup-custom-at");
      mode.value = input.value ? "scheduled" : "now";
      at.value = input.value;
      choice.value = followAt.value ? "custom" : followDays.value;
      follow.value = followAt.value;
      const reveal = () => {
        dialog.querySelector("[data-send-time]").hidden =
          mode.value !== "scheduled";
        dialog.querySelector("[data-followup-custom]").hidden =
          choice.value !== "custom";
      };
      mode.onchange = reveal;
      choice.onchange = reveal;
      reveal();
      dialog.querySelector(
        '[data-productivity-action="save-send-arrangement"]',
      ).onclick = () => {
        if (session !== draftSession)
          return msg(mailaiText("写信窗口已变化，请重新安排"), true);
        const sendTime = mode.value === "scheduled" ? at.value : "",
          followTime = choice.value === "custom" ? follow.value : "";
        if (
          (sendTime && new Date(sendTime) <= new Date()) ||
          (mode.value === "scheduled" && !sendTime)
        )
          return msg(mailaiText("请选择将来的发送时间"), true);
        if (
          choice.value === "custom" &&
          (!followTime ||
            new Date(followTime) <= new Date() ||
            (sendTime && new Date(followTime) <= new Date(sendTime)))
        )
          return msg(mailaiText("跟进时间必须晚于当前时间与发送时间"), true);
        input.value = sendTime;
        followDays.value = choice.value === "custom" ? "0" : choice.value;
        followAt.value = followTime;
        updateSendArrangement();
        clearComposePreflight();
        queueDraftSave();
        if (live(rev)) dialog.close();
      };
    };
    window.mailaiProductivityComposeReset = (seed = {}) => {
      restore();
      setFormatOpen(false);
      document.getElementById('productivity-undo-polish')?.setAttribute('hidden','');
      const expand=tools.querySelector('[data-productivity-action=expand]'); mailaiBindUI(expand, "textContent", () => (mailaiText('展开'))); expand.setAttribute('aria-pressed','false');
      followDays.value = String(seed.followup_days || 0);
      followAt.value = seed.followup_at || "";
      input.value = seed.send_at || "";
      updateSendArrangement();
      document
        .querySelector(".compose-card")
        .classList.remove("productivity-expanded");
      document.getElementById("productivity-compose-checks")?.replaceChildren();
    };
    window.mailaiProductivityComposeClosed = () => {
      restore();
      document.getElementById('productivity-undo-polish')?.setAttribute('hidden','');
      const expand=tools.querySelector('[data-productivity-action=expand]'); mailaiBindUI(expand, "textContent", () => (mailaiText('展开'))); expand.setAttribute('aria-pressed','false');
      document
        .querySelector(".compose-card")
        .classList.remove("productivity-expanded");
    };
    document
      .getElementById("compose-message")
      .addEventListener("paste", (event) => {
        if (event.shiftKey) {
          const text = event.clipboardData?.getData("text/plain");
          if (text) {
            event.preventDefault();
            document.execCommand("insertText", false, text);
          }
        }
      });
    const polish = document.createElement("button");
    polish.type = "button";
    polish.className = "compose-tool-labeled compose-polish-selection";
    polish.dataset.composePolishSelection = "1";
    mailaiBindUI(polish, "textContent", () => (mailaiText("润色选中文字")));
    let selection;
    polish.onpointerdown = () => {
      const s = window.getSelection();
      if (s?.rangeCount) {
        const range = s.getRangeAt(0);
        if (
          composeMessageElement().contains(range.commonAncestorContainer) &&
          !range.collapsed
        )
          selection = range.cloneRange();
        else selection = null;
      }
    };
    polish.onclick = () => {
      const range = selection || savedComposeRange;
      if (range && !range.collapsed && composeMessageElement().contains(range.commonAncestorContainer)) polishSelection(range.cloneRange());
      else toast(mailaiText('请先在正文中选中文字'),'warn');
    };
    toolbar.append(polish);
    const undoPolish=document.createElement('button'); undoPolish.type='button'; undoPolish.id='productivity-undo-polish'; undoPolish.className='compose-tool-labeled'; mailaiBindUI(undoPolish, "textContent", () => (mailaiText('撤销润色'))); undoPolish.hidden=true;
    undoPolish.onclick=()=>{ undoComposeAiEdit(); if (!draftSession.aiUndo) undoPolish.hidden=true; }; toolbar.append(undoPolish);
    for (const id of ["compose-to", "compose-cc", "compose-bcc"]) {
      const field = document.getElementById(id),
        chips = document.createElement("div");
      chips.className = "productivity-recipient-list";
      field.closest("label").after(chips);
      const render = () => {
        const addresses = recipientEmails(field.value);
        const markup = addresses
          .map(
            (address, i) =>
              `<button type="button" data-recipient-index="${i}" class="${getDomain(address) !== getDomain(_systemConfig?.accounts?.find((a) => a.id === composeAccountId)?.user || "") ? "external" : ""}" title="移除 ${esc(address)}" data-i18n-title="ui.761b55d45ed0">${esc(address)} ×</button>`,
          )
          .join("");
        // change and blur often fire back-to-back. Keep a focused chip alive
        // and only animate additions or a real change in position.
        if (chips._markup === markup) return;
        const settle = window.mailaiMotion?.chipChange(chips);
        chips._markup = markup;
        chips.innerHTML = markup;
        settle?.();
        chips.querySelectorAll("button").forEach(
          (n) =>
            (n.onclick = () => {
              const wasFocused = document.activeElement === n;
              const index = Number(n.dataset.recipientIndex);
              const remaining = splitRecipientTokens(field.value).filter(
                (token) =>
                  !recipientEmails(token).includes(
                    addresses[index],
                  ),
              );
              field.value = remaining.join(", ");
              field.dispatchEvent(new Event("input", { bubbles: true }));
              render();
              if (wasFocused) (chips.children[index] || chips.lastElementChild || field).focus({preventScroll:true});
            }),
        );
      };
      field.addEventListener("change", render);
      field.addEventListener("blur", render);
      field.addEventListener("input", () => { if (/[,;，；\s]$/.test(field.value) || !field.value.trim()) render(); });
      new MutationObserver(() => {
        if (!document.body.classList.contains("compose-open")) {
          chips.replaceChildren();
          chips._markup = '';
        }
      }).observe(document.body, {
        attributes: true,
        attributeFilter: ["class"],
      });
    }
  }
  async function popoutCompose(node) {
    const session = draftSession,
      account = composeAccountId;
    if (session.busy || session.switching) return;
    return busy(node, async () => {
      await saveCurrentDraft({ force: true });
      await session.pending;
      if (session !== draftSession || !session.id)
        throw Error(mailaiText("请先填写并保存草稿"));
      const native = window.pywebview?.api?.open_compose_window;
      if (native) {
        const result = await native(session.id, account);
        if (!result?.ok)
          throw Error(result?.message || mailaiText("窗口未打开，草稿仍保留"));
      } else {
        const url = new URL(location.href);
        url.search = "";
        url.searchParams.set("compose_draft", session.id);
        url.searchParams.set("compose_account", account);
        const popup = window.open(
          url.href,
          "mailai-compose-" + account + "-" + session.id,
          "popup,width=1050,height=760",
        );
        if (!popup)
          throw Error(mailaiText("浏览器阻止了窗口，请允许弹出窗口后重试；草稿仍保留"));
      }
      if (session === draftSession) await closeCompose();
    });
  }
  window.mailaiShowComposeChecks = (checks) => {
    let host = document.getElementById("productivity-compose-checks");
    if (!host) {
      host = document.createElement("div");
      host.id = "productivity-compose-checks";
      host.className = "productivity-hint";
      document.getElementById("compose-ai-preview").append(host);
    }
    host.replaceChildren();
    for (const item of checks) {
      const row = document.createElement("p");
      row.textContent = item.text + " · " + item.note;
      host.append(row);
    }
  };
  async function polishSelection(range) {
    const original = range.toString(),
      account = composeAccountId,
      session = draftSession,
      originalHtml = composeMessageElement().innerHTML;
    const rev = open(
      mailaiText("润色选中文字"),
      `<div class="productivity-polish-columns"><section><h3><span data-i18n="ui.bc7d83a76fdd">选中的原文</span></h3><div class="productivity-selection-preview" data-original></div></section><section><h3><span data-i18n="ui.25fadc93aa20">润色建议</span></h3><div class="productivity-selection-preview" data-polished><span data-i18n="ui.a8b8730c9611">正在生成…</span></div></section></div><div class="productivity-actions">${button(mailaiText("应用到选中位置"), "apply-selection", 'disabled class="primary-action"')}</div><p class="productivity-hint"><span data-i18n="ui.43932ad4e13c">只将选中文字发送给已配置模型。原文未改变前可应用；不覆盖其他段落、附件、引用和签名。</span></p>`,
      account,
    );
    dialog.dataset.panel = 'polish';
    dialog.querySelector("[data-original]").textContent = original;
    const preview = dialog.querySelector("[data-polished]");
    preview.setAttribute("role", "status");
    const finish = window.mailaiMotion.pending(preview);
    try {
      const result = await api("/api/mail/compose/assist", {
        accountId: account,
        ...json({
          operation: "polish",
          body_text: original,
          has_signature: true,
        }),
      });
      if (!live(rev)) return;
      if (typeof result.content !== 'string' || !result.content.trim()) throw Error(mailaiText('没有生成可用建议，请重试'));
      dialog.querySelector("[data-polished]").textContent = result.content;
      const apply = dialog.querySelector(
        '[data-productivity-action="apply-selection"]',
      );
      apply.disabled = false;
      apply.onclick = () => {
        if (
          session !== draftSession ||
          account !== composeAccountId ||
          !document.body.classList.contains("compose-open") ||
          composeMessageElement().innerHTML !== originalHtml ||
          range.toString() !== original ||
          !composeMessageElement().contains(range.commonAncestorContainer)
        )
          return msg(mailaiText("正文或发件账号已变化，请重新选择后润色"), true);
        const body = composeMessageElement(), before = composeAiEditSnapshot();
        dialog.close(); // A showModal dialog makes the editor inert until it closes.
        body.focus({preventScroll:true});
        const selection = window.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        if (!document.execCommand('insertText',false,result.content)) {
          range.deleteContents(); const node=document.createTextNode(result.content); range.insertNode(node); range.setStartAfter(node); range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
        }
        rememberComposeSelection(); clearComposePreflight();
        rememberComposeAiEdit(before,['body'],mailaiText('局部润色'));
        document.getElementById('productivity-undo-polish').hidden = false;
        body.dispatchEvent(new Event('input',{bubbles:true}));
        queueDraftSave(); refreshComposeAiContext();
        toast(mailaiText('已应用到选中位置，可撤销本次修改'),'success');
      };
    } catch (error) {
      if (live(rev)) {
        mailaiBindUI(preview, "textContent", () => (mailaiText("未生成建议，请关闭后重新选择文字重试。")));
        msg(mailaiText("生成未完成：") + mailaiSystemMessage(error.message), true);
      }
    } finally {
      finish();
    }
  }
  let paletteRunning=false;
  let lastWorkflowUndo=null;
  const recentPaletteKey='mailai.palette.recent.v1';
  const readRecentPaletteId=()=>{try{return localStorage.getItem(recentPaletteKey)||'';}catch(_){return '';}};
  const rememberRecentPaletteId=id=>{if(!id||id==='search-query')return;try{localStorage.setItem(recentPaletteKey,id);}catch(_){}};
  const paletteBlocked=()=>paletteRunning||bulkOperationActive||Boolean(document.querySelector('dialog[open],.modal:not(.hidden),.compose-modal:not(.hidden),.attachment-center:not(.hidden),#task-center:not(.hidden),#onboarding-overlay:not(.hidden),#start-model:not(.hidden)'));
  const shortcutBlocked=event=>{
    if(event.isComposing||event.keyCode===229||event.metaKey||event.ctrlKey||event.altKey)return true;
    if(document.body.classList.contains('compose-open'))return true;
    const field=event.target.closest?.('input,textarea,select,[contenteditable="true"]');
    if(field&&!field.closest('dialog:not([open])'))return true;
    return Boolean(document.querySelector('dialog[open],.modal:not(.hidden),.compose-modal:not(.hidden),.attachment-center:not(.hidden),#todo-center:not(.hidden),#contact-center:not(.hidden),#task-center:not(.hidden),#digest-modal:not(.hidden),#correspondence-modal:not(.hidden),#mail-context-menu:not(.hidden),#security-analysis-panel:not(.hidden),#onboarding-overlay:not(.hidden),#start-model:not(.hidden)'));
  };
  const showMailWorkspace=()=>{hideDashboard();hideRulesView(false);hideSystemView(true);};
  function activeMailContext(){
    if(specialMailbox)return null;
    if(selectedEmailDetail?.id){
      return {
        email:selectedEmailDetail,
        id:Number(selectedEmailDetail.id),
        accountId:selectedEmailAccountId||selectedEmailDetail._account_id||selectedEmailDetail.account_id||owner(),
      };
    }
    if(!unifiedMailbox){
      const focused=document.activeElement?.closest('#email-list .email-item[data-id]');
      if(focused){
        const id=Number(focused.dataset.id);
        const rowAccount=focused.dataset.accountId||owner();
        const found=allEmails.find(item=>Number(item.id)===id&&(!item._account_id||item._account_id===rowAccount));
        if(id>0)return {email:found||{id,subject:'',status:currentFilter.status||'inbox'},id,accountId:rowAccount};
      }
    }
    return null;
  }
  async function ensureEmailOpened(ctx){
    if(!ctx)return null;
    if(Number(selectedEmailDetail?.id)===ctx.id&&(selectedEmailAccountId||owner())===ctx.accountId)return selectedEmailDetail;
    await (unifiedMailbox?selectUnifiedEmail(ctx.id,ctx.accountId):selectEmail(ctx.id));
    return selectedEmailDetail;
  }
  function syncLocalMailRow(id,accountId,patch){
    for(const item of [...allEmails,...(searchResults||[])]){
      const itemAccount=item._account_id||item.account_id||owner();
      if(Number(item.id)===Number(id)&&(!itemAccount||itemAccount===accountId))Object.assign(item,patch);
    }
    if(selectedEmailDetail&&Number(selectedEmailDetail.id)===Number(id))Object.assign(selectedEmailDetail,patch);
  }
  async function applyQuickWorkflow(ctx,nextState,{advance=false}={}){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    const rows=[...document.querySelectorAll('#email-list .email-item')];
    const currentIndex=rows.findIndex(n=>Number(n.dataset.id)===ctx.id);
    const nextCandidate=advance?(rows[currentIndex+1]||rows[currentIndex-1]||null):null;
    const nextCandidateId=nextCandidate?Number(nextCandidate.dataset.id):0;
    const prevState=ctx.email.handle_state||'unhandled';
    const prevAt=ctx.email.snoozed_until||ctx.email.followup_at||'';
    const result=await api(`/api/productivity/workflow/${ctx.id}`,{
      accountId:ctx.accountId,
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({state:nextState,at:'',followup_at:''}),
    });
    const patch={
      handle_state:result.state,
      snoozed_until:result.state==='later'?result.at:'',
      followup_at:result.state==='waiting'?result.at:'',
    };
    syncLocalMailRow(ctx.id,ctx.accountId,patch);
    lastWorkflowUndo={id:ctx.id,accountId:ctx.accountId,prevState,prevAt,nextState:result.state,subject:ctx.email.subject||''};
    await loadWorkflow();
    decorateReading();
    if(advance){
      const updatedRows=[...document.querySelectorAll('#email-list .email-item')];
      const nextEl=(nextCandidateId&&updatedRows.find(n=>Number(n.dataset.id)===nextCandidateId))||updatedRows[Math.min(Math.max(0,currentIndex),updatedRows.length-1)];
      if(nextEl){nextEl.click();nextEl.scrollIntoView({block:'nearest'});}
      toast(nextEl?mailaiText('已标为已处理，并切到下一封'):mailaiTemplate`已标记为「${labels[result.state]||result.state}」`,'success');
      return;
    }
    toast(mailaiTemplate`已标记为「${labels[result.state]||result.state}」`,'success');
  }
  async function undoLastQuickWorkflow(){
    const snap=lastWorkflowUndo;
    if(!snap)return;
    const result=await api(`/api/productivity/workflow/${snap.id}`,{
      accountId:snap.accountId,
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({state:snap.prevState,at:snap.prevAt,followup_at:snap.prevAt}),
    });
    syncLocalMailRow(snap.id,snap.accountId,{
      handle_state:result.state,
      snoozed_until:result.state==='later'?result.at:'',
      followup_at:result.state==='waiting'?result.at:'',
    });
    lastWorkflowUndo=null;
    await loadWorkflow();
    decorateReading();
    toast(mailaiTemplate`已撤销，恢复为「${labels[result.state]||result.state}」`,'success');
  }
  async function quickToggleRead(ctx){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    const prevRead=Boolean(ctx.email.is_read), nextRead=!prevRead;
    const applyRead=val=>{
      syncLocalMailRow(ctx.id,ctx.accountId,{is_read:val});
      window.mailaiDetailCache?.patch(ctx.id,ctx.accountId,{is_read:val?1:0});
      if(typeof setLocalEmailReadState==='function')setLocalEmailReadState(ctx.id,ctx.accountId,val);
      updateSidebar?.();
      applyFilters?.({silent:true});
    };
    applyRead(nextRead);
    try {
      await api(`/api/emails/${ctx.id}/read?value=${nextRead}`,{accountId:ctx.accountId,method:'POST'});
      toast(nextRead?mailaiText('已标为已读'):mailaiText('已标为未读'),'success');
    } catch (error) {
      applyRead(prevRead);
      throw error;
    }
  }
  async function quickToggleFavorite(ctx){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    const prevFav=Boolean(ctx.email.is_favorite), nextFav=!prevFav;
    const applyFav=val=>{
      syncLocalMailRow(ctx.id,ctx.accountId,{is_favorite:val});
      window.mailaiDetailCache?.patch(ctx.id,ctx.accountId,{is_favorite:val});
      const favBtn=document.querySelector('#reading-content [data-reading-action="favorite"]');
      if(favBtn&&Number(selectedEmailDetail?.id)===ctx.id){
        favBtn.setAttribute('aria-pressed',String(val));
        const labelNode=favBtn.querySelector('[data-action-label]');
        if(labelNode)mailaiBindUI(labelNode,'textContent',()=>val?mailaiText('已收藏'):mailaiText('收藏'));
      }
      applyFilters?.({silent:true});
    };
    applyFav(nextFav);
    try {
      const result=await api(`/api/emails/${ctx.id}/favorite?value=${nextFav}`,{accountId:ctx.accountId,method:'POST'});
      if(Boolean(result.is_favorite)!==nextFav)applyFav(Boolean(result.is_favorite));
      toast(result.is_favorite?mailaiText('已加入我的收藏'):mailaiText('已取消收藏'),'success');
    } catch (error) {
      applyFav(prevFav);
      throw error;
    }
  }
  async function quickToggleStar(ctx){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    if(ctx.email.is_local_archive)return toast(mailaiText('仅本地保留的邮件请使用收藏'),'info');
    const prevStar=Boolean(ctx.email.is_starred), nextStar=!prevStar;
    const applyStar=val=>{
      syncLocalMailRow(ctx.id,ctx.accountId,{is_starred:val});
      window.mailaiDetailCache?.patch(ctx.id,ctx.accountId,{is_starred:val});
      applyFilters?.({silent:true});
      if (val) window.mailaiMotion?.check(mailListItem(ctx.id,unifiedMailbox?ctx.accountId:'')?.querySelector('.mail-state-star'));
    };
    applyStar(nextStar);
    try {
      const result=await api(`/api/emails/${ctx.id}/star?value=${nextStar}`,{accountId:ctx.accountId,method:'POST'});
      if(Boolean(result.is_starred)!==nextStar)applyStar(Boolean(result.is_starred));
      toast(result.is_starred?mailaiText('已添加星标'):mailaiText('已取消星标'),'success');
    } catch (error) {
      applyStar(prevStar);
      throw error;
    }
  }
  async function quickTrashMail(ctx){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    if(ctx.email.status==='trash'||currentFilter.status==='trash')return toast(mailaiText('邮件已在已删除中，请使用恢复操作'),'warn');
    const nextTarget=window.mailaiFindAdjacentEmail?.(ctx.id,ctx.accountId);
    const listItem=typeof mailListItem==='function'?mailListItem(ctx.id,unifiedMailbox?ctx.accountId:''):null;
    const undoCollector=[];
    const req=api('/api/emails/bulk',{accountId:ctx.accountId,undoCollector,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:[ctx.id],action:'trash'})});
    window.mailaiMotion?.removing(listItem);
    const result=await req;
    if(result.failed?.length)throw new Error(result.failed[0].error||mailaiText('删除失败，请重试'));
    window.mailaiDetailCache?.invalidate(ctx.accountId,ctx.id);
    if(owner()===ctx.accountId){
      selectedMailIds.delete(ctx.id);
      if(!selectedMailIds.size)mailSelectionExplicit=false;
    }
    if(undoCollector.length&&typeof offerUndo==='function')offerUndo(undoCollector.map(({token,at})=>({token,at})),ctx.accountId,undoCollector[0].details);
    if(Number(selectedEmailDetail?.id)===ctx.id){
      if(nextTarget&&nextTarget.id!==ctx.id){
        if(unifiedMailbox)void selectUnifiedEmail(nextTarget.id,nextTarget.accountId);
        else void selectEmail(nextTarget.id);
      }else{
        resetReadingPane();
      }
    }
    await loadData({silent:true,requireFresh:true});
    if(!undoCollector.length)toast(mailaiText('当前邮件已移入已删除'),'success');
  }
  async function quickAskXiaoYou(ctx,mode='understand'){
    if(!ctx)return toast(mailaiText('请先选择一封邮件'),'warn');
    if(ctx.email.status==='sent'&&mode==='followup'){
      return window.mailaiDraftFollowup?.(ctx.id,ctx.accountId);
    }
    if(assistantController)return toast(mailaiText('请先等待当前回答完成，或停止生成'),'warn');
    await ensureEmailOpened(ctx);
    openAssistantForEmail(selectedEmailDetail);
    const prompt=mode==='reply'
      ? (mailaiT('work.replyPrompt')||'结合这封邮件内容和上下文，帮我拟定一封得体回复草稿')
      : mailaiText('总结这封邮件的重点和需要我处理的事项');
    await askAssistant(prompt,[ctx.id]);
  }
  function setWorkflowFilterView(nextView){
    showMailWorkspace();
    state.navigation=mailboxNavigationRevision;
    state.view=nextView;
    const select=document.getElementById('productivity-workflow-filter');
    if(select)select.value=nextView;
    clearMailSelection();
    refresh();
    window.mailaiWorkflowChanged?.();
  }
  function shortcutBadgeLabel(keys){
    const mac=/Mac|iPhone|iPad/.test(navigator.platform);
    return String(keys||'').replace('MOD',mac?'⌘':'Ctrl ');
  }
  function shortcutsDialog(){
    if(paletteRunning||bulkOperationActive)return;
    const rev=open(
      mailaiText('工作台快捷键'),
      `<p class="shortcut-note">${esc(mailaiT('guide.shortcuts.note')||'输入文字、弹窗和写信时，不触发单键快捷操作。')}</p>
      <div class="shortcut-grid">
        <section class="shortcut-group"><h3>${esc(mailaiText('全局与导航'))}</h3><div class="shortcut-rows">
          <div class="shortcut-row"><span>${esc(mailaiText('快捷操作面板'))}</span><span class="shortcut-keys"><kbd>${esc(shortcutBadgeLabel('MOD'))}</kbd><kbd>K</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('搜索当前邮件'))}</span><span class="shortcut-keys"><kbd>/</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('写新邮件'))}</span><span class="shortcut-keys"><kbd>C</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('发送当前邮件'))}</span><span class="shortcut-keys"><kbd>${esc(shortcutBadgeLabel('MOD'))}</kbd><kbd>↵</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('快捷键速查'))}</span><span class="shortcut-keys"><kbd>?</kbd></span></div>
        </div></section>
        <section class="shortcut-group"><h3>${esc(mailaiText('邮件快速操作'))}</h3><div class="shortcut-rows">
          <div class="shortcut-row"><span>${esc(mailaiT('guide.shortcuts.read')||'下一封 / 上一封')}</span><span class="shortcut-keys"><kbd>J</kbd><kbd>K</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('回复 / 回复全部 / 转发'))}</span><span class="shortcut-keys"><kbd>R</kbd><kbd>A</kbd><kbd>F</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('标为未读 / 已读'))}</span><span class="shortcut-keys"><kbd>U</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('星标 / 取消星标'))}</span><span class="shortcut-keys"><kbd>S</kbd></span></div>
        </div></section>
        <section class="shortcut-group shortcut-group-wide"><h3>${esc(mailaiText('处理状态与 AI 待办'))}</h3><div class="shortcut-rows">
          <div class="shortcut-row"><span>${esc(mailaiText('标为已处理'))}</span><span class="shortcut-keys"><kbd>E</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('已处理并切下一封'))}</span><span class="shortcut-keys"><kbd>⇧E</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('安排处理状态与时间'))}</span><span class="shortcut-keys"><kbd>W</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('加入待办 / 安排任务'))}</span><span class="shortcut-keys"><kbd>T</kbd></span></div>
          <div class="shortcut-row"><span>${esc(mailaiText('让小邮总结与解读（已发送支持 AI 催办）'))}</span><span class="shortcut-keys"><kbd>I</kbd></span></div>
        </div></section>
      </div>
      <div class="shortcut-footer"><span class="shortcut-note">${esc(mailaiText('提示：也可在 ⌘K 面板内直接搜索并执行当前邮件操作。'))}</span><div class="productivity-actions"><button type="button" class="primary-action" data-productivity-action="open-palette">${esc(mailaiText('打开快捷操作'))}</button></div></div>`
    );
    dialog.dataset.panel='shortcuts';
    dialog.querySelector('[data-productivity-action="open-palette"]').onclick=async()=>{
      if(!live(rev))return;
      const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
      dialog.close();await closed;
      palette();
    };
  }
  async function palette() {
    if(dialog?.hasAttribute('data-dialog-exit')) await mailaiWaitForDialogClose(dialog);
    if(paletteBlocked())return;
    // A native close event can arrive after the next keyboard shortcut. Let
    // the old panel finish restoring focus and invalidating its requests first.
    if(dialog&&!dialog.open)await dialogClosed;
    if(paletteBlocked())return;
    const rev = open(
      mailaiText("快捷操作"),
      `<div class="command-mail-bar" id="productivity-command-mail" hidden></div><input id="productivity-command-query" type="text" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="productivity-commands" autocomplete="off" spellcheck="false" maxlength="500" placeholder="搜索命令、邮箱，或输入邮件关键词" aria-label="搜索快捷操作" data-i18n-placeholder="command.placeholder" data-i18n-aria="ui.717bfece6fe9"><div id="productivity-commands" role="listbox" aria-label="快捷操作" data-i18n-aria="guide.shortcuts.command"></div><div class="command-empty" role="status" hidden data-i18n="command.empty">没有匹配的命令</div><footer class="command-hints"><span><kbd>↑</kbd><kbd>↓</kbd> <span data-i18n="command.navigate">选择</span></span><span><kbd>↵</kbd> <span data-i18n="command.execute">打开</span></span><span><kbd>?</kbd> <span data-i18n="command.shortcuts">快捷键</span></span><span><kbd>Esc</kbd> <span data-i18n="command.close">关闭</span></span></footer>`,
    );
    dialog.dataset.panel='commands';
    const launcher=document.getElementById('btn-command-palette');
    launcher?.setAttribute('aria-expanded','true');
    const host = dialog.querySelector("#productivity-commands");
    const mailBar=dialog.querySelector('#productivity-command-mail');
    const input=dialog.querySelector('#productivity-command-query');
    const origin=returnFocus;
    const selection=origin?.matches('input,textarea')?[origin.selectionStart,origin.selectionEnd]:null;
    mailaiBindUI(dialog.querySelector('[data-account-label]'),'textContent',()=>mailaiTemplate`当前邮箱：${activeMailAccount()?.user||mailaiText('未选择邮箱')}`);
    const normalize=value=>String(value).normalize('NFKC').toLocaleLowerCase();
    const showMail=showMailWorkspace;
    let choices=[],active=-1;
    const searchIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.5 15.5 4.3 4.3"/></svg>';
    const commandPaths={'todo-quick-add':'M12 5v14M5 12h14','triage-center':'M4 5h16l-6 7v6l-4 2v-8L4 5Z','calendar-timeline':'M4 5h16v14H4zM8 3v4M16 3v4M4 10h16M8 14h2m4 0h2','periodic-briefing':'M4 5h16v14H4zM8 3v4M16 3v4M4 10h16M8 14h4',advanced:'M4 7h16M4 17h16M8 4v6M16 14v6',templates:'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6',scheduled:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2','contact-import':'M4 8h15l-4-4M20 16H5l4 4',shortcuts:'M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm4 4h.01M12 10h.01M16 10h.01M7 14h10',followups:'M22 2 11 13M22 2l-7 20-4-9-9-4Z','filter-reply':'M4 6h16M7 12h10M10 18h4','filter-focus':'m12 3 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z','filter-all':'M4 7h16M4 12h16M4 17h16','mail-reply':'m10 6-6 6 6 6M4 12h9c4 0 6.5 2 7 6','mail-reply-all':'m10 6-6 6 6 6m5-12-6 6 6 6','mail-forward':'m14 6 6 6-6 6m6-6h-9c-4 0-6.5 2-7 6','mail-done':'M4 12l5 5L20 6','mail-done-next':'M4 12l5 5L20 6M15 17l4 0','mail-workflow-reply':'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z','mail-workflow-dialog':'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2','mail-todo':'M3.5 7.5 5.5 9.5 9 6M12.5 8h8M3.5 16.5 5.5 18.5 9 15M12.5 17h8','mail-read':'M3.5 6.5h17v11h-17zM4 7l8 6 8-6','mail-favorite':'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z','mail-star':'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z','mail-ai-summary':'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9Z','mail-ai-reply':'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9Z','mail-ai-followup':'M22 2 11 13M22 2l-7 20-4-9-9-4Z','mail-undo-workflow':'M9 14 4 9l5-5M4 9h10a6 6 0 1 1 0 12h-1','mail-trash':'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15'};
    function highlight(value,words){
      const chars=[...String(value)],offsets=[],marked=new Set();let normalized='';
      chars.forEach((char,index)=>{const text=normalize(char);normalized+=text;for(let n=0;n<text.length;n++)offsets.push(index);});
      for(const word of words){let at=0;while((at=normalized.indexOf(word,at))>=0){for(let n=at;n<at+word.length;n++)marked.add(offsets[n]);at+=word.length;}}
      let html='',inside=false;
      chars.forEach((char,index)=>{const match=marked.has(index);if(match!==inside){html+=match?'<mark>':'</mark>';inside=match;}html+=esc(char);});
      return html+(inside?'</mark>':'');
    }
    function quickPills(ctx){
      if(!ctx)return [];
      if(ctx.email.status==='sent')return [
        {id:'pill-ai-followup',label:mailaiText('AI 催办草稿'),shortcut:'',run:()=>window.mailaiDraftFollowup?.(ctx.id,ctx.accountId)},
        {id:'pill-reply-all',label:mailaiText('回复全部'),shortcut:'A',run:async()=>{await ensureEmailOpened(ctx);composeFromEmail('reply_all');}},
        {id:'pill-forward',label:mailaiText('转发'),shortcut:'F',run:async()=>{await ensureEmailOpened(ctx);composeFromEmail('forward');}},
        {id:'pill-todo',label:mailaiText('加待办'),shortcut:'T',run:()=>window.openTaskPlanner({emailId:ctx.id,title:ctx.email.subject||'',accountId:ctx.accountId})},
      ];
      return [
        {id:'pill-reply',label:mailaiText('回复'),shortcut:'R',run:async()=>{await ensureEmailOpened(ctx);composeFromEmail('reply');}},
        {id:'pill-done',label:mailaiText('已处理'),shortcut:'E',run:()=>applyQuickWorkflow(ctx,'done')},
        {id:'pill-done-next',label:mailaiText('已处理+下一封'),shortcut:'⇧E',run:()=>applyQuickWorkflow(ctx,'done',{advance:true})},
        {id:'pill-todo',label:mailaiText('加待办'),shortcut:'T',run:()=>window.openTaskPlanner({emailId:ctx.id,title:ctx.email.subject||'',accountId:ctx.accountId})},
        {id:'pill-ai',label:mailaiText('问小邮'),shortcut:'I',run:()=>quickAskXiaoYou(ctx,'understand')},
      ];
    }
    let currentPills=[];
    function drawMailBar(){
      const ctx=activeMailContext();
      if(!ctx){mailBar.hidden=true;mailBar.replaceChildren();currentPills=[];return;}
      const subject=String(ctx.email.subject||'').trim()||mailaiText('（无主题）');
      currentPills=quickPills(ctx);
      mailBar.hidden=false;
      mailBar.innerHTML=`<div class="command-mail-meta"><small>${esc(mailaiText('当前邮件'))}</small><strong>${esc(subject)}</strong></div><div class="command-mail-pills">${currentPills.map((pill,i)=>`<button type="button" class="command-mail-pill" data-command-pill="${i}"><span>${esc(pill.label)}</span>${pill.shortcut?`<kbd>${esc(pill.shortcut)}</kbd>`:''}</button>`).join('')}</div>`;
    }
    function commands(){
      const hasAccount=Boolean(owner());
      const ctx=activeMailContext();
      const item=(id,label,run,buttonId='',aliases='',needsAccount=true,shortcut='',group='actions',detail='',disabled=false)=>({id,label,run,buttonId,aliases,group,detail,shortcut,disabled:(needsAccount&&!hasAccount)||disabled});
      const rows=[
        item('focus-search',mailaiText('搜索当前邮件'),()=>{showMail();const target=document.getElementById('global-search');target.focus();target.select();},'', 'search mail sou suo',true,'/'),
        item('compose',mailaiText('写邮件'),()=>document.getElementById('btn-compose').click(),'btn-compose','compose write xie youjian',true,'C'),
        item('xiaoyou-chat',mailaiText('打开小邮对话'),()=>{openAssistant();window.showSecretaryChat?.();},'','xiaoyou ai chat assistant agent duihua'),
        item('xiaoyou-briefing',mailaiText('小邮 · 工作简报'),()=>{openAssistant();document.querySelector('[data-secretary-view="briefing"]')?.click();},'','xiaoyou briefing jianbao'),
        item('xiaoyou-tasks',mailaiText('小邮 · 持续任务'),()=>{openAssistant();window.showSecretaryTasks?.();},'','xiaoyou tasks watch ongoing chixu renwu dingshi'),
        item('xiaoyou-new-task',mailaiText('小邮 · 新建持续任务'),()=>window.mailaiWatches?.open('new'),'','new ongoing task scheduled xinjian chixu renwu dingshi'),
        item('xiaoyou-skills',mailaiText('小邮 · 技能库'),()=>window.mailaiSkills?.open(),'','xiaoyou skills jineng'),
        item('xiaoyou-outcomes',mailaiText('小邮 · 成果中心'),()=>{openAssistant();window.showSecretaryOutcomes?.();},'','xiaoyou outcomes reports chengguo baogao'),
        item('todos',mailaiText('待办'),openTodoCenter,'btn-todos','todo task daiban'),
        item('todo-quick-add',mailaiText('快速新建待办'),async()=>{await openTodoCenter({view:'all'});window.mailaiFocusQuickTodo?.();},'','new todo create manual task xinjian daiban'),
        item('followups',mailaiText('发信跟进（待办中心）'),()=>openTodoCenter({view:'followups'}),'','followup sent cuiban nudge genjin'),
        item('periodic-briefing',mailaiText('周期工作简报（周报 / 月报）'),()=>window.openPeriodicBriefing?.(),'btn-digest','weekly monthly report zhoubao yuebao jianbao'),
        item('calendar-timeline',mailaiText('日程时间线（Deadlines & 会议）'),()=>window.openCalendarTimeline?.(),'','calendar schedule timeline richeng rili'),
        item('triage-center',mailaiText('订阅降噪与自动分流规则'),()=>window.openTriageCenter?.('subs'),'','subscription unsubscribe auto triage noise rule dingyue fenliu guize'),
        item('shortcuts',mailaiText('快捷键速查'),shortcutsDialog,'','shortcuts keybindings kuaijiejian help',false,'?'),
        item('filter-reply',mailaiText('仅看「待回复」邮件'),()=>setWorkflowFilterView('reply'),'','filter reply daifu'),
        item('filter-focus',mailaiText('仅看重点邮件'),()=>setWorkflowFilterView('focus'),'','filter focus zhongdian'),
        item('filter-all',mailaiText('显示全部邮件'),()=>setWorkflowFilterView('all'),'','filter all quanbu'),
        item('advanced',mailaiText('高级搜索'),()=>openListSearch(),'','advanced search'),
        item('templates',mailaiText('邮件模板'),templates,'','template moban'),
        item('attachments',mailaiText('附件中心'),openAttachmentCenter,'btn-attachments','attachment fujian'),
        item('scheduled',mailaiText('定时发送'),scheduled,'','scheduled send'),
        item('contacts',mailaiText('联系人'),()=>openContactCenter(),'btn-contacts','contact tongxunlu'),
        item('contact-import',mailaiText('通讯录互导'),contacts,'','import export contacts'),
        item('sync',mailaiText('同步邮件'),()=>syncActiveMailbox(),'btn-poll','sync tongbu'),
        item('settings',mailaiText('设置'),()=>{showSystemView('preferences');document.querySelector('[data-system-tab=preferences]')?.focus();},'btn-preferences','settings preferences shezhi',false),
      ];
      if(ctx){
        const isSent=ctx.email.status==='sent';
        const isTrash=ctx.email.status==='trash'||currentFilter.status==='trash';
        if(isSent){
          rows.push(
            item('mail-ai-followup',mailaiText('AI 一键催办草稿'),()=>window.mailaiDraftFollowup?.(ctx.id,ctx.accountId),'','ai followup nudge cuiban caogao',true,'','current-mail'),
          );
        } else {
          rows.push(
            item('mail-reply',mailaiText('回复当前邮件'),async()=>{await ensureEmailOpened(ctx);composeFromEmail('reply');},'','reply huifu',true,'R','current-mail'),
            item('mail-done-next',mailaiText('标为已处理并看下一封'),()=>applyQuickWorkflow(ctx,'done',{advance:true}),'','done next yichuli xiayifeng',true,'⇧E','current-mail'),
            item('mail-done',mailaiText('标为已处理'),()=>applyQuickWorkflow(ctx,'done'),'','done handled yichuli',true,'E','current-mail'),
            item('mail-workflow-reply',mailaiText('标为「待回复」'),()=>applyQuickWorkflow(ctx,'reply'),'','workflow reply daihuifu',true,'','current-mail'),
            item('mail-workflow-dialog',mailaiText('安排处理状态与时间'),async()=>{await ensureEmailOpened(ctx);workflowDialog();},'','workflow schedule later waiting anpai',true,'W','current-mail'),
            item('mail-ai-summary',mailaiText('让小邮总结与解读'),()=>quickAskXiaoYou(ctx,'understand'),'','ai summary xiaoyou zongjie jiedu',true,'I','current-mail'),
            item('mail-ai-reply',mailaiText('让小邮拟定回复'),()=>quickAskXiaoYou(ctx,'reply'),'','ai reply draft xiaoyou huifu',true,'','current-mail'),
          );
        }
        rows.push(
          item('mail-reply-all',mailaiText('回复全部'),async()=>{await ensureEmailOpened(ctx);composeFromEmail('reply_all');},'','reply all huifu quanbu',true,'A','current-mail'),
          item('mail-forward',mailaiText('转发邮件'),async()=>{await ensureEmailOpened(ctx);composeFromEmail('forward');},'','forward zhuanfa',true,'F','current-mail'),
          item('mail-todo',mailaiText('加入待办 / 安排任务'),()=>window.openTaskPlanner({emailId:ctx.id,title:ctx.email.subject||'',accountId:ctx.accountId}),'','todo task daiban renwu',true,'T','current-mail'),
          item('mail-read',ctx.email.is_read?mailaiText('标为未读'):mailaiText('标为已读'),()=>quickToggleRead(ctx),'','read unread weidu yidu',true,'U','current-mail'),
          item('mail-favorite',ctx.email.is_favorite?mailaiText('取消收藏'):mailaiText('收藏此邮件'),()=>quickToggleFavorite(ctx),'','favorite shoucang',true,'','current-mail'),
          item('mail-star',ctx.email.is_starred?mailaiText('取消星标'):mailaiText('添加星标'),()=>quickToggleStar(ctx),'','star xingbiao',true,'S','current-mail','',Boolean(ctx.email.is_local_archive)),
        );
        if(!isTrash){
          rows.push(item('mail-trash',mailaiText('移入已删除'),()=>quickTrashMail(ctx),'','trash delete shanchu',true,'','current-mail'));
        }
        if(lastWorkflowUndo){
          rows.push(item('mail-undo-workflow',mailaiText('撤销上次处理标定'),undoLastQuickWorkflow,'','undo workflow chexiao',true,'','current-mail'));
        }
      }
      for(const account of _systemConfig?.accounts||[])rows.push({id:'account:'+account.id,label:account.user,detail:account.id===owner()?mailaiText('当前邮箱 · 收件箱'):mailaiText('切换到收件箱'),group:'accounts',aliases:'account mailbox inbox '+mailaiText('切换邮箱'),run:async()=>{await openAccountMailbox(account.id,'inbox');if(owner()===account.id){showMail();document.querySelector('#email-list .email-item')?.focus({preventScroll:true});}}});
      return rows;
    }
    let glidePlate = null, glideReady = false;
    function syncCommandGlide(selected, instant = false) {
      if (!selected || !host.isConnected) {
        if (glidePlate) glidePlate.style.opacity = '0';
        host.classList.remove('is-glide-ready');
        glideReady = false;
        return;
      }
      if (!glidePlate || !glidePlate.isConnected) {
        glidePlate = document.createElement('span');
        glidePlate.className = 'command-glide-plate';
        glidePlate.setAttribute('aria-hidden', 'true');
        host.prepend(glidePlate);
        glideReady = false;
      }
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset.perfTier === 'low' ||
        document.documentElement.classList.contains('windows-performance');
      const snap = !glideReady || instant || reduced;
      if (snap) glidePlate.style.transition = 'none';
      glidePlate.style.height = `${selected.offsetHeight}px`;
      glidePlate.style.transform = `translate3d(0, ${selected.offsetTop}px, 0)`;
      glidePlate.style.opacity = '1';
      host.classList.add('is-glide-ready');
      if (snap) {
        void glidePlate.offsetWidth;
        glidePlate.style.removeProperty('transition');
      }
      glideReady = true;
    }
    const refreshCommandScrollEdges = window.mailaiBindScrollEdges?.(host);
    function select(index,scroll=false,instant=false){
      active=index;
      host.querySelectorAll('[role=option]').forEach((option,i)=>option.setAttribute('aria-selected',String(i===active)));
      const selected=host.querySelector(`[data-command-index="${active}"]`);
      if(selected){
        input.setAttribute('aria-activedescendant',selected.id);
        if(scroll)selected.scrollIntoView({block:'nearest'});
        syncCommandGlide(selected, instant);
      }else{
        input.removeAttribute('aria-activedescendant');
        syncCommandGlide(null, true);
      }
    }
    function draw(query = "",preserve=false) {
      drawMailBar();
      const previous=choices[active]?.id,recentId=readRecentPaletteId(),words=normalize(query).trim().split(/\s+/).filter(Boolean);
      choices=commands().filter(command=>words.every(word=>normalize([command.label,mailaiCopySource(command.label),command.aliases].join(' ')).includes(word)));
      if(query.trim()&&owner()){
        const term=query.trim();
        choices.push({id:'search-query',label:mailaiTemplate`搜索邮件：${term}`,detail:currentMailboxScopeLabel(),group:'search',run:()=>{showMail();const target=document.getElementById('global-search');target.value=term;target.dispatchEvent(new Event('input',{bubbles:true}));target.focus();}});
        choices.push({id:'ask-xiaoyou-query',label:mailaiTemplate`问小邮（多步查证）：${term}`,detail:mailaiText('由小邮查证当前邮箱并给出结构化结论'),group:'search',run:()=>{openAssistant();window.showSecretaryChat?.();askAssistant(term);}});
      }
      let group='';
      const groupTitle=name=>name==='accounts'?mailaiText('切换邮箱'):name==='search'?mailaiText('搜索邮件'):name==='current-mail'?mailaiText('当前邮件操作'):mailaiText('常用操作');
      host.innerHTML=choices.map((command,index)=>{
        const heading=command.group!==group?`<div class="command-group" role="presentation">${esc(groupTitle(command.group))}</div>`:'';group=command.group;
        const icon=command.buttonId?document.getElementById(command.buttonId)?.querySelector('svg')?.outerHTML:commandPaths[command.id]?`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${commandPaths[command.id]}"/></svg>`:searchIcon;
        const badge=command.shortcut?`<kbd class="command-key">${esc(command.shortcut)}</kbd>`:'';
        const recentTag=command.id===recentId?`<span class="command-recent-tag">${esc(mailaiText('最近使用'))}</span>`:'';
        return `${heading}<div class="command-option" id="command-option-${index}" role="option" aria-selected="false" aria-disabled="${Boolean(command.disabled)}" data-command-index="${index}" data-command-id="${esc(command.id)}"><span class="command-icon" aria-hidden="true">${command.group==='accounts'?esc(command.label.slice(0,1).toUpperCase()):icon||searchIcon}</span><span class="command-copy"><strong>${highlight(command.label,words)}</strong>${command.detail?`<small>${highlight(command.detail,words)}</small>`:''}</span>${recentTag}${badge}<span class="command-open" aria-hidden="true">↵</span></div>`;
      }).join('');
      glidePlate = null;
      glideReady = false;
      dialog.querySelector('.command-empty').hidden=choices.length>0;
      const prior=preserve?choices.findIndex(command=>command.id===previous&&!command.disabled):-1;
      select(prior>=0?prior:choices.findIndex(command=>!command.disabled), false, true);
      refreshCommandScrollEdges?.();
    }
    async function runAction(action, pressedOption = null){
      if(!live(rev)||paletteRunning||!action||action.disabled)return;
      if(action.id)rememberRecentPaletteId(action.id);
      paletteRunning=true;launcher?.setAttribute('aria-busy','true');
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset.perfTier === 'low' ||
        document.documentElement.classList.contains('windows-performance');
      if(pressedOption && !reduced){
        pressedOption.classList.add('is-command-pressed');
        await new Promise(resolve => setTimeout(resolve, 75));
        pressedOption.classList.remove('is-command-pressed');
        if(!live(rev)){paletteRunning=false;launcher?.removeAttribute('aria-busy');return;}
      }
      // Wait for the shared dialog's close listeners before opening another
      // productivity panel, otherwise its revision/focus would be invalidated.
      const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
      dialog.close();await closed;
      try{await action.run();}
      catch(error){toast(mailaiSystemMessage(error.message),'error');}
      finally{paletteRunning=false;launcher?.removeAttribute('aria-busy');}
    }
    async function execute(index){return runAction(choices[index], host.querySelector(`[data-command-index="${index}"]`));}
    const onKey=event=>{
      event.stopPropagation();
      if(event.isComposing||event.keyCode===229||input._composing)return;
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        const enabled=choices.map((command,index)=>command.disabled?-1:index).filter(index=>index>=0);
        const at=enabled.indexOf(active);event.preventDefault();select(enabled[(at+(event.key==='ArrowDown'?1:-1)+enabled.length)%enabled.length]??-1,true);
      }else if(event.key==='Enter'&&event.target===input){event.preventDefault();execute(active);}
      else if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();mailaiDismissDialog(dialog);}
    };
    const languageChanged=()=>{if(live(rev))draw(input.value,true);};
    dialog.addEventListener('keydown',onKey);
    document.addEventListener('mailai:language-changed',languageChanged);
    dialog.addEventListener('close',()=>{
      dialog.removeEventListener('keydown',onKey);document.removeEventListener('mailai:language-changed',languageChanged);
      launcher?.setAttribute('aria-expanded','false');input.setAttribute('aria-expanded','false');
      if(!paletteRunning&&selection&&origin===document.activeElement&&selection[0]!==null)origin.setSelectionRange(...selection);
    },{once:true});
    mailBar.onclick=event=>{const pill=event.target.closest('[data-command-pill]');if(pill)runAction(currentPills[Number(pill.dataset.commandPill)]);};
    host.onpointerdown=event=>{if(event.target.closest('[data-command-index]'))event.preventDefault();};
    host.onpointermove=event=>{const option=event.target.closest('[data-command-index]');if(option&&!choices[Number(option.dataset.commandIndex)]?.disabled)select(Number(option.dataset.commandIndex));};
    host.onclick=event=>{const option=event.target.closest('[data-command-index]');if(option)execute(Number(option.dataset.commandIndex));};
    draw();
    input.oninput=()=>{if(!input._composing)draw(input.value);};
    input.addEventListener('compositionstart',()=>{input._composing=true;});
    input.addEventListener('compositionend',()=>{input._composing=false;draw(input.value);});
    input.focus();
  }
  const commandLauncher=document.getElementById('btn-command-palette');
  commandLauncher.onclick=palette;
  commandLauncher.querySelector('kbd').textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘K':'Ctrl K';
  document.addEventListener("keydown", async (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      if (paletteBlocked()) return;
      event.preventDefault();
      palette();
      return;
    }
    if (shortcutBlocked(event)) return;
    if (event.key === "?") {
      event.preventDefault();
      shortcutsDialog();
      return;
    }
    if (event.key === "E" && event.shiftKey) {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await applyQuickWorkflow(ctx, "done", { advance: true }); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
      return;
    }
    if (event.shiftKey) return;
    if (event.key === "/") {
      event.preventDefault();
      const target = document.getElementById("global-search");
      target?.focus();
      target?.select();
    } else if (["j", "k"].includes(event.key)) {
      const rows = [...document.querySelectorAll("#email-list .email-item")];
      const activeVisual = document.querySelector("#email-list .email-item.selected");
      const at = rows.findIndex(
        (n) => (activeVisual ? n === activeVisual : Number(n.dataset.id) === selectedEmailId),
      );
      const next =
        rows[
          Math.max(
            0,
            Math.min(rows.length - 1, at + (event.key === "j" ? 1 : -1)),
          )
        ];
      if (next) {
        event.preventDefault();
        next.scrollIntoView({ block: "nearest" });
        next.focus({ preventScroll: true });
        if (event.repeat) {
          if (typeof syncSelectedEmailVisual === "function") {
            syncSelectedEmailVisual(Number(next.dataset.id), { accountId: next.dataset.accountId || "" });
          }
          clearTimeout(window._mailaiJkNavTimer);
          window._mailaiJkNavTimer = setTimeout(() => {
            window._mailaiJkNavTimer = 0;
            if (next.isConnected) next.click();
          }, 65);
        } else {
          clearTimeout(window._mailaiJkNavTimer);
          window._mailaiJkNavTimer = 0;
          next.click();
        }
      }
    } else if (event.key === "c") {
      event.preventDefault();
      document.getElementById("btn-compose")?.click();
    } else if (event.key === "r") {
      const reply = document.querySelector(
        '#reading-content [data-mail-action="reply"]',
      );
      if (reply) {
        event.preventDefault();
        reply.click();
      } else {
        const ctx = activeMailContext();
        if (ctx) {
          event.preventDefault();
          try { await ensureEmailOpened(ctx); composeFromEmail("reply"); }
          catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
        }
      }
    } else if (event.key === "a") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await ensureEmailOpened(ctx); composeFromEmail("reply_all"); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "f") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await ensureEmailOpened(ctx); composeFromEmail("forward"); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "e") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await applyQuickWorkflow(ctx, "done"); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "w") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await ensureEmailOpened(ctx); workflowDialog(); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "t") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        window.openTaskPlanner?.({ emailId: ctx.id, title: ctx.email.subject || "", accountId: ctx.accountId });
      }
    } else if (event.key === "u") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await quickToggleRead(ctx); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "s") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await quickToggleStar(ctx); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    } else if (event.key === "i") {
      const ctx = activeMailContext();
      if (ctx) {
        event.preventDefault();
        try { await quickAskXiaoYou(ctx, ctx.email.status === "sent" ? "followup" : "understand"); }
        catch (error) { toast(mailaiSystemMessage(error.message), "error"); }
      }
    }
  });
  initControls();
  composeTools();
  document.getElementById('attachment-grid').addEventListener('click',event=>{
    const node=event.target.closest('[data-attachment-tools]'); if (!node) return;
    const file=attachmentItems.find(r=>r.email_id===Number(node.dataset.emailId) && Number(r.index)===Number(node.dataset.attachmentIndex));
    if (file) attachmentActions(attachmentCenterAccountId,file);
  });

  const reading = document.getElementById("reading-content");
  new MutationObserver(() => decorateReading()).observe(reading, {
    childList: true,
    subtree: true,
  });
  const accountWatcher = new MutationObserver(() => {
    if (state.account && state.account !== owner()) {
      state.view = "all";
      state.workflow.clear();
      window.mailaiClearWorkflowFilter?.();
      if (
        dialog?.open &&
        dialogAccount !== owner() &&
        !document.body.classList.contains("compose-open")
      )
        dialog.close();
      loadWorkflow();
    }
  });
  accountWatcher.observe(
    document.getElementById("account-mailbox-nav") ||
      document.querySelector(".sidebar"),
    { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active-account"] },
  );
  window.mailaiOAuthDialog = () => window.mailaiMailLogin?.open();
  const previousReminder = window.mailaiOpenTaskReminder;
  window.mailaiOpenTaskReminder = async (target) => {
    if (target?.watchId) {
      if (target.accountId !== owner()) await openAccountMailbox(target.accountId, "inbox");
      if (target.accountId !== owner()) return;
      if (target.conversationId && !assistantController)
        return window.mailaiWatches.openResult(target.conversationId);
      return window.mailaiWatches.open(target.watchId);
    }
    if (target?.sentFollowupId) {
      if (target.accountId !== owner())
        await openAccountMailbox(target.accountId, "sent");
      return followups();
    }
    if (target?.workflowEmailId) {
      await revealResult(
        {
          kind: "email",
          id: target.workflowEmailId,
          account_id: target.accountId,
        },
        target.accountId,
      );
      workflowDialog();
    } else return previousReminder?.(target);
  };
  window.mailaiProductivity = {
    openSearch,
    openListSearch,
    templates,
    scheduled,
    scheduleTime,
    attachments,
    palette,
  };
  const detached = new URLSearchParams(location.search),
    detachedId = Number(detached.get("compose_draft")),
    detachedAccount = detached.get("compose_account");
  if (detachedId > 0 && detachedAccount) {
    document.documentElement.classList.add("productivity-detached");
    initialLoad.then(async () => {
      try {
        if (owner() !== detachedAccount)
          await openAccountMailbox(detachedAccount, "drafts");
        const seed = await api("/api/drafts/" + detachedId, {
          accountId: detachedAccount,
        });
        await openCompose({ ...seed, account_id: detachedAccount });
        document
          .querySelector(".compose-card")
          .classList.add("productivity-expanded");
      } catch (error) {
        toast(mailaiText("无法打开草稿：") + mailaiSystemMessage(error.message), "error");
      }
    });
  }
  setTimeout(loadWorkflow, 1500);
  window.mailaiWorkflowChanged = () => {
    if (window.mailaiEnergy) window.mailaiEnergy.run('workflow', true);
    else if (!document.hidden) loadWorkflow();
  };
  if (window.mailaiEnergy) window.mailaiEnergy.register('workflow', loadWorkflow, 300000,
    () => Boolean(owner()) && !document.body.classList.contains('compose-open') && !document.querySelector('.layout')?.classList.contains('hidden'));
  else setInterval(() => { if (!document.hidden) loadWorkflow(); }, 300000);
})();
