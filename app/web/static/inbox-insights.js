/* Passive hints only use data already in the list. Reading and sending are separate actions. */
window.mailaiInbox = (() => {
  const text = (name, ...args) => (mailaiT('inboxUx.' + name) || MAILAI_UI_COPY['inboxUx.' + name][0])
    .replace(/\{(\d+)\}/g, (_, i) => args[i] ?? '');
  const ready = () => Boolean(_systemConfig?.model?.available && _systemConfig.model.verified);
  const safe = row => !row._kind && row.status === 'inbox' && row.direction !== 'outgoing' &&
    !row.pending_action && !row.is_local_archive && row.verdict === 'clean' &&
    !['spam','quarantine'].includes(row.recommended_status) && getRiskLabel(row.score, row.verdict, row).class === 'success';
  const time = /(?:(?:本|下|这)?(?:周|星期)[一二三四五六日天]|今天|明天|后天|\d{1,2}月\d{1,2}日)(?:上午|下午|中午|晚上)?(?:\s*\d{1,2}(?:[:：]\d{2}|点(?:半|\d{1,2}分)?))?(?:以?前|之前)?|\b(?:by |before )?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|tomorrow)(?: (?:at )?\d{1,2}(?::\d\d)?(?:\s?[ap]m)?)?\b/gi;
  const action = /回复|反馈|提交|补交|确认|核对|评审|参会|会议|登记|截止|交付|安排|报销|参加|完成|\b(?:reply|confirm|submit|send|review|meeting|due|deliver|attend)\b/i;
  const withdrawn = /取消|延期|暂缓|不用|无需|不再|不必|作废|作罢|撤[销回]|暂停|忽略|停止|别再|不用再|改期另行|另行通知|\b(?:cancel(?:l?ed|lation)?|withdrawn|postponed|disregard|ignore|no longer|not required|no (?:response|reply|action) (?:is )?(?:needed|required)|do not|don't)\b/i;
  const revision = /更正|变更为?|更改为|调整为|改(?:为|到|成|至)|推迟到|提前到|以此为准|重新安排|更新截止|\b(?:correction|corrected|rescheduled|instead|moved to|revised deadline|updated deadline)\b/i;
  const historical = /(?:上(?:一)?(?:周|星期)|昨[天日]|前天|上个月|去年|原定|原计划|已(?:经|确认|完成|提交|回复|交付|处理|反馈|结束|解决|收到|参加|安排)|会议纪要)|\b(?:yesterday|last (?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|previously|already|completed|minutes of)\b/i;
  const own = value => String(value || '').split(/(?:^|\n)[ \t]*(?:>|发件人[：:]|From:|On .{1,150} wrote:|--+.*(?:原始邮件|Original Message))/i,1)[0];
  // Corrections take precedence over earlier requests. If the replacement
  // does not stand on its own, keep the original wording without an action cue.
  function excerpt(value) {
    const content=String(value || '');
    if (content.length>maxReference) return null;
    const lines = own(content);
    if (!action.test(lines) || withdrawn.test(lines)) return null;
    let candidates = lines.split(/[\n。！；!;]|\.\s/);
    const lastChange = candidates.findLastIndex(line=>revision.test(line));
    if (lastChange >= 0) candidates = candidates.slice(lastChange);
    for (const line of candidates) {
      const raw = line.trim();
      if (!raw || raw.length > 240 || !action.test(raw) || historical.test(raw) ||
          /[?？]|是否|能否|如果|假如|未定|可否|\b(?:not|if|whether)\b/i.test(raw)) continue;
      const matches = [...raw.matchAll(time)];
      // Two times are common ("delivery Tuesday, reply by Friday").
      // Elevate only an explicit reply deadline, never guess which one matters.
      const deadlines = matches.filter(m => /前$/.test(m[0]) && /^(?:请)?(?:回复|反馈|提交|确认)/.test(raw.slice(m.index + m[0].length)));
      const match = matches.length === 1 ? matches[0] : deadlines.length === 1 ? deadlines[0] : null;
      if (!match || (revision.test(raw) && revision.test(raw.slice(match.index + match[0].length)))) continue;
      const when = match[0], lead=raw.slice(0,match.index), tail=raw.slice(match.index+when.length);
      const verb = tail.match(/^(回复|反馈|提交|确认)$/)?.[0];
      const prefix = lead.match(/^(?:请|请在|请于|请务必在|请务必于|请务必|请大家在|请大家于|请大家)?$/);
      if (verb && /前$/.test(when) && /[，,]$/.test(lead)) {
        return {raw, key:when+verb, rest:lead.slice(0,-1).replace(/^请/,'')};
      }
      if (prefix && /前$/.test(when) && tail) return {raw,key:when,rest:tail};
      if (/^[，,]\s*请/.test(tail) && /安排在$/.test(lead)) return {raw,key:when,rest:tail.replace(/^[，,]\s*请/,'')};
      return {raw,key:when,lead,rest:tail};
    }
    return null;
  }

  function highlight(cue) {
    const {key,lead,rest} = cue;
    return esc(lead || '') + '<strong class="inbox-key">' + esc(key) + '</strong>' +
      (lead === undefined ? ' · ' : '') + esc(rest);
  }
  // Resolve only strong thread identities within this visible mailbox window.
  // One pass per view, never a background lookup per message.
  let changes = new Map();
  function threadKey(row, owner) {
    const id = row.thread_id || row.message_id;
    if (!id || /^uid-|^single-/.test(id)) return '';
    return JSON.stringify([row._account_id || owner || activeMailAccount()?.id,id]);
  }
  function superseded(row,owner) {
    if (!changes.size) return false;
    const change=changes.get(threadKey(row,owner));
    return Boolean(change && change.id!==row.id && newer(change,row));
  }
  function newer(a,b) {
    const at=Date.parse(a.date), bt=Date.parse(b.date);
    return Number.isFinite(at) && Number.isFinite(bt) && at!==bt ? at>bt : a.id>b.id;
  }
  const changeFlags=new WeakMap();
  function indexChanges(rows) {
    changes=new Map();
    for (const row of rows) {
      if (!row.thread_id || row.is_local_archive) continue;
      // Idle refreshes reuse the same objects. Don't scan unchanged text twice.
      const value=row.snippet||row.summary||'';
      let flag=changeFlags.get(row);
      if (!flag || flag.subject!==row.subject || flag.value!==value) {
        const details=String(row.subject||'').slice(0,160)+' '+String(value).slice(0,500);
        const body=own(details);
        flag={subject:row.subject,value,changed:revision.test(body)||withdrawn.test(body)};
        changeFlags.set(row,flag);
      }
      if (!flag.changed || !safe(row)) continue;
      const key=threadKey(row);
      if (!key) continue;
      const previous=changes.get(key);
      if (!previous || newer(row,previous)) changes.set(key,{id:row.id,date:row.date});
    }
  }
  function preview(row) {
    if (!safe(row)) return '';
    if (row._linked?.summary) return '<span class="inbox-key" title="' + esc(text('localScope')) + '">' + esc(row._linked.summary) + '</span>';
    if (row.arrival_kind === 'history' || superseded(row) || withdrawn.test(row.subject||'')) return '';
    const source = String(row.snippet || row.summary || '').slice(0, 1200);
    const hit = excerpt(source);
    if (!hit) return '';
    const key = '<button type="button" class="inbox-excerpt" aria-pressed="false" title="' + esc(source) + '">' +
      '<strong class="inbox-key">' + esc(hit.key) + '</strong></button>';
    return '<span class="inbox-line" data-user-content><span>' + esc(hit.lead || '') + '</span>' + key +
      '<span>' + (hit.lead === undefined ? ' · ' : '') + esc(hit.rest) + '</span></span>';
  }

  // Group only the loaded window, never by subject/name or across accounts.
  // Opt-in keeps the original time-ordered list and paginated totals available.
  const expanded = new Set();
  let viewRevision = -1;
  function group(rows, retained) {
    indexChanges(specialMailbox || currentFilter.search ? [] : rows);
    if (!document.getElementById('inbox-link-threads')?.checked || specialMailbox || currentFilter.search ||
        document.body.dataset.mailListView === 'table' || retained || selectedMailIds.size || mailSelectionExplicit) return rows;
    if (viewRevision !== mailboxNavigationRevision) {
      expanded.clear(); viewRevision = mailboxNavigationRevision;
    }
    const sets = new Map(), links = new Map();
    for (const row of rows) {
      if (!safe(row)) continue;
      const key=threadKey(row);
      if (!key) continue;
      if (!sets.has(key)) sets.set(key, []);
      sets.get(key).push(row);
    }
    for (const [key, items] of sets) {
      if (items.length < 2) continue;
      const reading = pendingUnifiedRead || {id:selectedEmailId, accountId:selectedEmailAccountId};
      const lead = items.find(r=>r.id===reading.id && (!reading.accountId || r._account_id===reading.accountId)) || items[0];
      const bySender = new Map();
      for (const row of items) {
        const addr = row.from_addr?.trim().toLowerCase() || '';
        if (!bySender.has(addr)) bySender.set(addr, {name:row.from_name || addr || mailaiText('未知联系人'), files:new Set(), letters:[]});
        const sender = bySender.get(addr);
        const names = (Array.isArray(row.attachments) ? row.attachments : [])
          .filter(file=>typeof file?.name === 'string' && file.name && !file.inline).map(file=>file.name);
        for (const name of names) sender.files.add(name);
        sender.letters.push({row,names});
      }
      const people = [...bySender.values()];
      const senders = people.filter(s => s.files.size);
      const common = new Map();
      for (const s of senders) for (const name of s.files) common.set(name,(common.get(name)||0)+1);
      let summary = '';
      if (senders.length >= 3 && !changes.has(key)) {
        const absent = [...common].filter(([,n]) => n === senders.length - 1);
        if (absent.length === 1) {
          const name = absent[0][0], who = senders.find(s => !s.files.has(name));
          summary = text('missing',who.name,name);
        }
      }
      const open = expanded.has(key);
      const unread = items.filter(r=>!r.is_read).length;
      const stamp = JSON.stringify([key,items.map(r=>[r.id,r.is_read]),summary,open &&
        people.map(s=>[s.name,s.letters.map(({row,names})=>[row.id,row.subject,row.date,names])])]);
      // The group's position and date belong to the first sorted message.
      // Only the active reading identity changes when opening an older reply.
      const anchor=items[0];
      links.set(anchor, {...lead, _linked:{key:stamp,thread:key,count:items.length,unread,expanded:open,summary,people,
        anchorDate:anchor.date || anchor.created_at || ''}});
      for (const row of items) if (row!==anchor) links.set(row,null);
    }
    return rows.map(row=>links.has(row)?links.get(row):row).filter(Boolean);
  }

  function disclosure(row) {
    const link = row._linked;
    const counts = text('total',link.count) + (link.unread ? ' · ' + text('unread',link.unread) : '');
    return '<button type="button" class="inbox-group" data-link="' + esc(link.thread) +
      '" aria-expanded="' + link.expanded + '" title="' + esc(text('gatherHelp')) + '">' +
      esc(counts) + '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>';
  }
  function senders(link) {
    const letters = person => person.letters.map(({row,names}) =>
      '<button type="button" data-letter="' + esc(row.id) + '">' +
      '<span dir="auto">' + esc(names.join(' · ') || row.subject || mailaiText('无主题')) + '</span>' +
      '<time>' + esc(fmtDate(row.date)) + '</time></button>').join('');
    return '<div class="inbox-senders">' + link.people.map(person =>
      '<details' + (person.letters.some(({row})=>row.id===selectedEmailId &&
        (!selectedEmailAccountId || selectedEmailAccountId===row._account_id))?' open':'') + '><summary><b dir="auto">' +
      esc(person.name) + '</b> · ' + person.letters.length + '</summary>' +
      letters(person) + '</details>').join('') + '</div>';
  }
  function handleRow(event, item) {
    const btn = event.target.closest('.inbox-excerpt,.inbox-group,.inbox-senders');
    if (!btn) return false;
    event.stopPropagation();
    if (selectedMailIds.size || mailSelectionExplicit) return false;
    if (btn.classList.contains('inbox-senders')) {
      const letter = event.target.closest('[data-letter]');
      if (letter) {
        const id = Number(letter.dataset.letter);
        const owner = item.dataset.accountId;
        if (unifiedMailbox) selectUnifiedEmail(id,owner);
        else selectEmail(id);
        applyFilters({silent:true});
        mailListItem(id,owner)?.querySelector('[data-letter="'+id+'"]')?.focus({preventScroll:true});
      }
    } else if (btn.classList.contains('inbox-excerpt')) {
      const active = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(active));
      btn.previousElementSibling.hidden = btn.nextElementSibling.hidden = active;
      btn.querySelector('strong').hidden = active;
      if (active) {
        const raw = document.createElement('span');
        raw.textContent = btn.title;
        btn.append(raw);
      } else btn.lastElementChild.remove();
    } else {
      const key = btn.dataset.link;
      expanded.has(key) ? expanded.delete(key) : expanded.add(key);
      const focused = btn === document.activeElement;
      const {id,accountId} = item.dataset;
      applyFilters({silent:true});
      if (focused) mailListItem(id,accountId)?.querySelector('.inbox-group')?.focus({preventScroll:true});
    }
    return true;
  }

  const maxReference = 24000;
  // Called only after an explicit request for a very long message. Keep both
  // ends, prioritise corrections, and let the user edit the result before sending.
  function referenceText(body) {
    if (body.length <= maxReference) return body;
    const start=body.slice(0,5500), end=body.slice(-7500);
    let budget=9500;
    const fragments=[];
    const middle=body.slice(start.length,-end.length);
    // Avoid allocating an array for every line of a newsletter or a large log.
    for (const match of middle.matchAll(/[^\r\n。！？;；]{1,480}/gu)) {
      const line=match[0];
      if (!revision.test(line) && !withdrawn.test(line) && !action.test(line) &&
          !/\d[\d,.]*(?:万元|元|月|日|%| USD)|[￥¥$]\d/.test(line)) continue;
      fragments.push(line);
      budget-=line.length+5;
      while (budget < 0) budget+=fragments.shift().length+5;
    }
    return [start.replace(/[\uD800-\uDBFF]$/,''),...fragments,end.replace(/^[\uDC00-\uDFFF]/,'')].join('\n…\n');
  }

  function factChecks(items) {
    const rows=(Array.isArray(items)?items:[]).filter(i=>typeof i?.text==='string' && i.text.trim());
    if (!rows.length) return null;
    const missing=rows.filter(i=>!i.found_in_reference).map(i=>i.text);
    const detail=document.createElement('details');
    detail.className='inbox-checks';
    const label=document.createElement('summary');
    mailaiBindUI(label,'textContent',()=>missing.length ? text('verify',missing.join(' · ')) : text('trace',rows.length));
    detail.append(label);
    for (const item of rows) {
      const line=document.createElement('div');
      mailaiBindUI(line,'textContent',()=>item.text+' · '+text(item.found_in_reference?'found':'notFound'));
      detail.append(line);
    }
    return detail;
  }

  function continueInChat(row, draft, cue) {
    openAssistantForEmail(row);
    const field=document.getElementById('assistant-input');
    if (!field || (!draft && !cue) || assistantController || window.mailaiSkillPicker?.draft()) return;
    if (!draft && cue && ready()) {
      window.mailaiDrafts.cite(row.id,cue);
      if (!field.value) {
        field.value=text('follow');
        field.dispatchEvent(new Event('input',{bubbles:true}));
      }
      field.focus({preventScroll:true});
      return;
    }
    if (!draft) return;
    window.mailaiDrafts?.clearQuote();
    const context=text('revise')+'\n'+draft;
    const existing=field.value;
    const next=existing ? existing+'\n\n'+context : context;
    // Preserve an existing question, and never issue a model call on navigation.
    if (!existing.includes(context) && next.length<=field.maxLength) {
      field.value=next;
      field.dispatchEvent(new Event('input',{bubbles:true}));
      field.setSelectionRange(next.length,next.length);
    }
    field.focus({preventScroll:true});
  }

  // Show literal sentences, not a generated summary. Keep their original order
  // and avoid turning a retracted request or a quoted reply into a new task.
  function keyPoints(source) {
    if (source.length > maxReference) return [];
    const content=own(source);
    if (withdrawn.test(content)) return [];
    const lines = content.split(/[\r\n]+|(?<=[。！？；])|(?<=[.!?])\s+/u)
      .map(s=>s.trim()).filter(s=>s.length>=6 && s.length<=240);
    if (lines.length<2) return [];
    const start=lines.findLastIndex(s=>revision.test(s));
    const candidates=lines.slice(Math.max(0,start));
    const important=candidates.filter(s=>action.test(s) || /\d[%:年月日点元]|[¥￥$]\d/.test(s));
    return [...new Set(important.length ? important : candidates)].slice(0,3);
  }

  // Read the existing sandbox only after an explicit click. The plain MIME part
  // may describe a different message. Never reparse HTML or reload its images.
  function visibleText(area) {
    if (!area?.getClientRects().length) return '';
    let value=area.innerText;
    const history=area.querySelector('[data-mailai-history-thread] > summary');
    const label=history?.innerText.trim();
    if (label && value.includes(label)) value=value.slice(0,value.indexOf(label));
    return value.trim();
  }

  const icons = {
    draft:'M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z',
    source:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    points:'M4 6h16M4 12h12M4 18h8',
    remind:'M5 16h14l-2-3V9a5 5 0 0 0-10 0v4zM10 20q2 2 4 0M12 2v2',
    more:'M4 4h16v12H9l-5 4zM8 9h8M8 12h5',
  };
  const waiting = new WeakSet();
  function revealAnswer(block) {
    block.scrollIntoView({block:'nearest',behavior:'instant'});
    // A tall reply can extend behind the sticky navigation at large text sizes.
    const pane=block.closest('.reading-pane');
    const nav=pane?.querySelector('.reading-narrow-nav');
    if(!nav?.offsetHeight)return;
    const covered=nav.getBoundingClientRect().bottom-block.getBoundingClientRect().top;
    if(covered>0)pane.scrollTop-=covered/(parseFloat(getComputedStyle(document.body).zoom)||1);
  }
  function inline(row, accountId, opener) {
    const main = document.querySelector('#reading-content .reading-main');
    if (!main || !safe(row) || !accountId || accountId !== activeMailAccount()?.id ||
        document.body.classList.contains('assistant-visible')) return false;
    const existing = main.querySelector('.inbox-answer');
    if (existing && !existing.inert) {
      revealAnswer(existing);
      existing.querySelector('textarea:enabled,button:enabled')?.focus({preventScroll:true});
      return true;
    }
    existing?.remove();
    const {area,frame}=window.mailaiReview.bodyOf(main);
    if (row.has_rich_body && frame?.style.visibility==='hidden') {
      // The reader parses srcdoc before remote images finish. Don't wait for
      // iframe.load or reopen a message that was switched in the meantime.
      if (!waiting.has(frame)) {
        waiting.add(frame);
        frame.addEventListener('mailai-body-ready',()=>requestAnimationFrame(()=>{
          waiting.delete(frame);
          if (!frame.isConnected || !opener.isConnected || selectedEmailDetail!==row ||
              activeMailAccount()?.id!==accountId || document.body.classList.contains('assistant-visible')) return;
          if (!inline(row,accountId,opener)) openAssistantForEmail(row);
        }),{once:true});
      }
      return true;
    }
    const source = row.has_rich_body ? (frame ? visibleText(area) : '') : String(row.body_text || '').trim();
    if (!source && !frame) return false;
    const outdated=superseded(row,accountId);
    const cue=outdated || withdrawn.test(row.subject||'') ? null : excerpt(source);
    const points=cue || outdated || withdrawn.test(row.subject||'') ? [] : keyPoints(source);
    const block = document.createElement('section');
    const controller = new AbortController();
    const valid = () => block.isConnected && !controller.signal.aborted && selectedEmailDetail?.id === row.id &&
      activeMailAccount()?.id === accountId && (!selectedEmailAccountId || selectedEmailAccountId === accountId);
    const control = (id,key) => '<button type="button" data-inline="'+id+'"'+
      (id==='source'?' aria-pressed="false"':id==='points'?' aria-expanded="false"':'')+'>'+
      (icons[id]?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[id]+'"/></svg>':'')+
      '<span data-i18n="inboxUx.'+key+'">'+esc(text(key))+'</span></button>';
    block.className = 'inbox-answer';
    block.setAttribute('aria-label',opener.textContent.trim() || mailaiText('问小邮'));
    // Reserve the landing spot before scrolling. The letter is the static
    // alternative when motion is disabled or the companion has gone home.
    block.innerHTML = '<svg class="inbox-answer-icon" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 6H5a2.5 2.5 0 0 0-2.5 2.5v9A2.5 2.5 0 0 0 5 20h14a2.5 2.5 0 0 0 2.5-2.5V12M3 8l8 5.5q1 .7 2 0l3.5-2.4"/>' +
      '<path fill="currentColor" stroke="none" d="M18 1q.7 4.3 5 5-4.3.7-5 5-.7-4.3-5-5 4.3-.7 5-5Z"/></svg>' +
      '<div class="inbox-answer-body">' +
      '<p dir="auto" data-user-content></p><div class="inbox-draft" role="status" data-user-content></div><div class="inbox-choices"></div>' +
      '<small></small></div><button type="button" data-inline="close" data-i18n-aria="dlg.close" aria-label="' +
      esc(mailaiT('dlg.close') || mailaiText('关闭')) + '">' + desktopIcon('close') + '</button>';
    const lead=block.querySelector('p'), result=block.querySelector('[role=status]'), actions=block.querySelector('.inbox-choices');
    const note=block.querySelector('small');
    let generated='', checks=[], editor;
    if (outdated) { lead.dataset.i18n='inboxUx.changed'; lead.textContent=text('changed'); }
    else if (!source) { lead.dataset.i18n='inboxUx.noText'; lead.textContent=text('noText'); }
    else if (cue) lead.innerHTML = highlight(cue);
    else { lead.dataset.i18n='inboxUx.local'; lead.textContent = text('local'); }
    function explain(key) {
      if (key) note.dataset.i18n = 'inboxUx.'+key;
      else delete note.dataset.i18n;
      note.textContent = key ? text(key) : '';
    }
    function editReference() {
      if (editor) { editor.focus(); return; }
      editor=document.createElement('textarea');
      editor.className='inbox-reference';
      editor.rows=5;
      editor.dir='auto';
      editor.value=referenceText(source);
      mailaiBindUI(editor,'@aria-label',()=>text('range'));
      const counter=document.createElement('small');
      const refresh=()=>{
        const count=editor.value.trim().length;
        const invalid=count===0 || count>maxReference;
        editor.setAttribute('aria-invalid',String(invalid));
        actions.querySelector('[data-inline=draft]').disabled=invalid;
        mailaiBindUI(counter,'textContent',()=>invalid ? text('limit') : text('chars',count));
      };
      actions.querySelector('[data-inline=range]')?.remove();
      result.before(editor,counter);
      editor.oninput=refresh;
      refresh();
      editor.focus();
      explain(source.length>maxReference?'large':'selected');
    }
    function hidePoints() {
      block.querySelector('.inbox-points')?.remove();
      lead.hidden=false;
      const toggle=actions.querySelector('[data-inline=points]');
      if (toggle) {
        toggle.setAttribute('aria-expanded','false');
        const label=toggle.querySelector('span');
        label.dataset.i18n='inboxUx.points'; label.textContent=text('points');
      }
    }
    const choices = () => {
      if (outdated) {
        actions.innerHTML=control('newer','newer')+control('reply','plain')+control('more','more');
        explain('');
        return;
      }
      if (!source) {
        actions.innerHTML=control('reply','plain')+control('remind','remind')+control('more','more');
        return;
      }
      actions.innerHTML = (ready() ? control('draft','compose') : control('reply','plain')) +
        (cue ? control('source','original') : points.length ? control('points','points') : '') + control('remind','remind') +
        (ready() ? '' : control('draft','compose')) + control('more','more');
      if (ready() && source.length>5000 && source.length<=maxReference) actions.innerHTML+=control('range','range');
      explain(ready() ? (source.length>maxReference?'large':row.has_rich_body?'richInfo':'sendInfo') : '');
    };
    choices();
    main.append(block);
    window.todoInsights?.readingInline?.();
    opener.setAttribute('aria-expanded','true');
    let mark;
    const clearMark = () => {
      if (!mark) return;
      mark();
      mark=null;
      actions.querySelector('[data-inline=source]')?.setAttribute('aria-pressed','false');
    };
    function close(animate=false) {
      controller.abort();
      clearMark();
      opener.setAttribute('aria-expanded','false');
      block.inert=true;
      sendHome?.(animate);
      if (opener.isConnected) opener.focus({preventScroll:true});
      const exit=animate && !document.body.matches('.companion-still,.companion-paused') && window.mailaiMotion?.play(block,'answer-close',
        [{opacity:1,translate:'0 0'},{opacity:0,translate:'0 3px'}],125);
      if (exit) exit.finished.then(()=>block.remove(),()=>block.remove());
      else block.remove();
    }
    function showSource() {
      const {area}=window.mailaiReview.bodyOf(main);
      const range=area && window.mailaiReview.literalRange(area,cue.raw);
      if (!range || !range.getBoundingClientRect().height) {
        toast(text('noMatch'),'warn');
        return;
      }
      // Use the reader's own document. A Range can cross links, table cells and
      // emphasis without rewriting the original mail or destroying listeners.
      const doc=area.ownerDocument, win=doc.defaultView;
      if (win.Highlight && win.CSS?.highlights) {
        const highlights=win.CSS.highlights;
        highlights.set('mailai-inline',new win.Highlight(range));
        mark=()=>highlights.delete('mailai-inline');
      } else {
        const selection=doc.getSelection();
        selection.removeAllRanges();selection.addRange(range);
        mark=()=>{
          if (selection.rangeCount && selection.getRangeAt(0)===range) selection.removeAllRanges();
        };
      }
      // A document-wide Highlight otherwise retains the old selection after a mail switch.
      const cleanup=mark;
      const observer=new MutationObserver(()=>{ if (!block.isConnected) clearMark(); });
      observer.observe(document.getElementById('reading-content'),{childList:true});
      mark=()=>{ observer.disconnect(); cleanup(); };
      range.startContainer.parentElement.scrollIntoView({block:'nearest',inline:'nearest'});
      const pane=main.closest('.reading-pane');
      if (pane) {
        const frame=win.frameElement;
        const zoom=parseFloat(getComputedStyle(document.body).zoom)||1;
        const y=frame ? frame.getBoundingClientRect().top + range.getBoundingClientRect().top * zoom :
          range.getBoundingClientRect().top;
        const viewport=pane.getBoundingClientRect();
        if (y<viewport.top+32 || y>viewport.bottom-40) pane.scrollTop+=(y-viewport.top-viewport.height*.4)/zoom;
      }
    }
    block.addEventListener('keydown',event=>{
      if (event.key==='Escape') {
        event.preventDefault();event.stopPropagation();
        if (mark) clearMark();
        else close(true);
      }
    });
    block.addEventListener('click',async event=>{
      const button = event.target.closest('[data-inline]');
      if (!button || !valid()) return;
      switch(button.dataset.inline) {
        case 'close': close(true);return;
        case 'more': close();continueInChat(row,generated,cue);return;
        case 'newer': {
          const latest=changes.get(threadKey(row,accountId));
          close();
          if (latest && newer(latest,row)) {
            if (unifiedMailbox) selectUnifiedEmail(latest.id,accountId);
            else selectEmail(latest.id);
          }
          return;
        }
        case 'points': {
          if (button.getAttribute('aria-expanded')==='true') { hidePoints();return; }
          const group=document.createElement('div');
          group.className='inbox-points';
          group.innerHTML='<small data-i18n="inboxUx.excerpts">'+esc(text('excerpts'))+'</small>'+
            '<ul data-user-content>'+points.map(s=>'<li dir="auto">'+esc(s)+'</li>').join('')+'</ul>';
          lead.hidden=true;
          lead.after(group);
          button.setAttribute('aria-expanded','true');
          const label=button.querySelector('span');
          label.dataset.i18n='inboxUx.hidePoints';label.textContent=text('hidePoints');
          window.mailaiMotion?.reveal(group);
          group.scrollIntoView({block:'nearest'});
          return;
        }
        case 'range': hidePoints();editReference();return;
        case 'source':
          // WebKit does not focus a button on pointer activation. Keep Escape local.
          button.focus({preventScroll:true});
          if (mark) clearMark(); else showSource();
          button.setAttribute('aria-pressed',String(Boolean(mark)));
          return;
        case 'remind': window.openTaskPlanner({emailId:row.id,title:row.subject,remind:true});return;
        case 'reply': close(); await composeFromEmail('reply');return;
        case 'connect': window.mailOnboarding.openModel();return;
        case 'skip': choices();actions.firstElementChild.focus();return;
        case 'apply': {
          const opened = await composeFromEmail('reply',result.textContent);
          if (opened) {
            controller.abort();clearMark();block.remove();opener.setAttribute('aria-expanded','false');
            const detail=factChecks(checks);
            if (detail && composeContext?.reply_to_email_id===row.id && composeAccountId===accountId) {
              detail.id='inline-compose-checks';
              document.getElementById('compose-body').before(detail);
              composeMessageElement().addEventListener('input',()=>detail.remove(),{once:true});
            }
          }
          return;
        }
        case 'draft': hidePoints();clearMark();break;
        default:return;
      }
      if (!ready()) {
        explain('model');
        actions.innerHTML=control('connect','connect')+control('skip','skip');
        actions.firstElementChild.focus();return;
      }
      if (!editor && source.length>maxReference) { editReference(); return; }
      const reference=editor?editor.value.trim():source;
      if (!reference || reference.length>maxReference) return;
      if (editor) editor.disabled=true;
      if (editor) explain('');
      const pointsButton=actions.querySelector('[data-inline=points]');
      if (pointsButton) pointsButton.disabled=true;
      const range=actions.querySelector('[data-inline=range]');
      if (range) range.disabled=true;
      result.tabIndex=-1;
      result.focus({preventScroll:true});
      button.disabled=true;
      result.textContent=text('connecting');
      result.dataset.i18n='inboxUx.connecting';
      const watch = new MutationObserver(() => {
        if (!valid()) { controller.abort(); watch.disconnect(); }
      });
      watch.observe(document.getElementById('reading-content'),{childList:true});
      try {
        const draft = await api('/api/mail/compose/assist',{method:'POST',accountId,signal:controller.signal,
          headers:{'Content-Type':'application/json'},body:JSON.stringify({
            operation:'reply',inline_reply:true,original_text:reference,length:MAILAI_UI_COPY['writingMemory.value.short'][0],has_signature:true,
            user_instruction:text('instruction')
          })});
        if (!valid()) return;
        if (!draft?.content?.trim()) throw Error(mailaiText('没有生成可用建议，请重试'));
        delete result.dataset.i18n;
        generated=draft.content.trim();
        clearMark();
        result.textContent=generated;
        window.mailaiMotion?.reveal(result);
        if (!cue) lead.hidden=true;
        checks=draft.checks;
        const detail=factChecks(checks);
        if (detail) result.after(detail);
        if (editor) { editor.nextElementSibling.remove(); editor.remove(); }
        actions.innerHTML=control('apply','openReply')+(cue?control('source','original'):'')+control('more','more');
        explain(detail ? '' : 'check');
        if (document.activeElement===result) actions.firstElementChild.focus({preventScroll:true});
      } catch(error) {
        if (!valid()) return;
        delete result.dataset.i18n;
        result.textContent=mailaiSystemMessage(error.message);
        if (editor) { editor.disabled=false; explain('selected'); }
        if (range) range.disabled=false;
        else if (!editor) actions.insertAdjacentHTML('beforeend',control('range','range'));
        if (pointsButton) pointsButton.disabled=false;
        button.disabled=false;
        if (document.activeElement===result) button.focus({preventScroll:true});
      } finally {
        watch.disconnect();
      }
    });
    revealAnswer(block);
    const sendHome=window.mailaiVisitAnswer?.(block.querySelector('.inbox-answer-icon'));
    if (!document.body.matches('.companion-still,.companion-paused')) {
      window.mailaiMotion?.play(block.querySelector('.inbox-answer-body'),'answer-open',
        [{opacity:0,translate:'0 5px'},{opacity:1,translate:'0 0'}],210);
    }
    actions.firstElementChild.focus({preventScroll:true});
    return true;
  }

  return {text, ready, safe, excerpt, referenceText, preview, superseded, group, disclosure, senders, handleRow,inline};
})();
