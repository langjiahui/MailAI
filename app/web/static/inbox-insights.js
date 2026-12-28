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
    const context=draft ? text('revise')+'\n'+draft : text('follow')+'\n'+cue.raw;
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

  // The full assistant remains the entry for open conversations, non-text mail
  // and open-ended questions. A local excerpt never calls a model by itself.
  function inline(row, accountId, opener) {
    const main = document.querySelector('#reading-content .reading-main');
    const source = String(row.body_text || '').trim();
    const outdated=superseded(row,accountId);
    const cue=outdated || withdrawn.test(row.subject||'') ? null : excerpt(source);
    if (!main || !source || !safe(row) || !accountId || row.has_rich_body ||
        accountId !== activeMailAccount()?.id || document.body.classList.contains('assistant-visible') ||
        (!cue && ready() && !outdated && source.length<=5000)) return false;
    const existing = main.querySelector('.inbox-answer');
    if (existing) { existing.querySelector('button')?.focus(); return true; }
    const block = document.createElement('section');
    const controller = new AbortController();
    const valid = () => block.isConnected && !controller.signal.aborted && selectedEmailDetail?.id === row.id &&
      activeMailAccount()?.id === accountId && (!selectedEmailAccountId || selectedEmailAccountId === accountId);
    const control = (id, key) => '<button type="button" data-inline="' + id + '" data-i18n="inboxUx.' +
      key + '">' + esc(text(key)) + '</button>';
    block.className = 'inbox-answer';
    block.setAttribute('aria-label',opener.textContent.trim() || mailaiText('问小邮'));
    block.innerHTML = '<span class="companion-art" aria-hidden="true"></span><div class="inbox-answer-body">' +
      '<p dir="auto" data-user-content></p><div class="inbox-draft" role="status" data-user-content></div><div class="inbox-choices"></div>' +
      '<small></small></div><button type="button" data-inline="close" data-i18n-aria="dlg.close" aria-label="' +
      esc(mailaiT('dlg.close') || mailaiText('关闭')) + '">×</button>';
    const lead=block.querySelector('p'), result=block.querySelector('[role=status]'), actions=block.querySelector('.inbox-choices');
    const note=block.querySelector('small');
    const portrait=block.querySelector('.companion-art');
    if (window.mailaiCompanionArt) {
      portrait.classList.add('companion-avatar');
      portrait.innerHTML=window.mailaiCompanionArt;
    } else portrait.remove();
    let generated='', checks=[], editor;
    if (outdated) { lead.dataset.i18n='inboxUx.changed'; lead.textContent=text('changed'); }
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
    const choices = () => {
      if (outdated) {
        actions.innerHTML=control('newer','newer')+control('reply','plain');
        explain('');
        return;
      }
      actions.innerHTML = (ready() ? control('draft','compose') : control('reply','plain')) +
        (cue ? control('source','original') : '') + control('remind','remind') +
        (ready() ? control('more','more') : control('draft','compose'));
      if (ready() && source.length>5000 && source.length<=maxReference) actions.innerHTML+=control('range','range');
      explain(ready() ? (source.length>maxReference?'large':'sendInfo') : '');
    };
    choices();
    main.append(block);
    window.todoInsights?.readingInline?.();
    opener.setAttribute('aria-expanded','true');
    let mark;
    const clearMark = () => {
      if (!mark) return;
      const parent = mark.parentElement;
      mark.replaceWith(document.createTextNode(mark.textContent));
      parent?.normalize(); mark = null;
    };
    function close() {
      controller.abort();
      clearMark();
      block.remove();
      opener.setAttribute('aria-expanded','false');
      if (opener.isConnected) opener.focus({preventScroll:true});
    }
    function showSource() {
      const body = main.querySelector('.plain-email-body');
      if (!body) return;
      clearMark();
      const walk = document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
      for (let node=walk.nextNode();node;node=walk.nextNode()) {
        const start=node.data.indexOf(cue.raw);
        if (start < 0) continue;
        const range=document.createRange();
        range.setStart(node,start);range.setEnd(node,start+cue.raw.length);
        mark=document.createElement('mark');mark.className='inbox-source';
        range.surroundContents(mark);
        break;
      }
      (mark || body).scrollIntoView({block:'nearest'});
    }
    block.addEventListener('keydown',event=>{
      if (event.key==='Escape') {
        event.preventDefault();event.stopPropagation();
        if (mark) {
          clearMark();
          actions.querySelector('[data-inline=source]')?.setAttribute('aria-pressed','false');
        } else close();
      }
    });
    block.addEventListener('click',async event=>{
      const button = event.target.closest('[data-inline]');
      if (!button || !valid()) return;
      switch(button.dataset.inline) {
        case 'close': close();return;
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
        case 'range': editReference();return;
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
        case 'draft': break;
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
        result.textContent=generated;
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
        button.disabled=false;
        if (document.activeElement===result) button.focus({preventScroll:true});
      } finally {
        watch.disconnect();
      }
    });
    block.scrollIntoView({block:'nearest'});
    actions.firstElementChild.focus({preventScroll:true});
    return true;
  }

  return {text, ready, safe, excerpt, referenceText, preview, superseded, group, disclosure, senders, handleRow,inline};
})();
