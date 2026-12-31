/* Rendering, reading position and mailbox-local notification preferences. */
window.mailaiReading=(()=>{
  const t=k=>runCopy(k),owner=()=>activeMailAccount()?.id;
  const input=document.getElementById('assistant-input');
  const host=document.getElementById('assistant-messages');
  const storage=(k,v)=>{
    try{
      const key='mailai.read.'+owner()+'.'+k;
      if(v!==undefined)localStorage.setItem(key,JSON.stringify(v));
      return JSON.parse(localStorage.getItem(key)||'null');
    }catch{return null;}
  };
  function stable(text){
    // Only withhold incomplete syntax at the tail. Always flush on finish.
    const lines=text.split('\n'),tail=lines.pop();
    if(lines.filter(l=>/^\s*\x60{3}/.test(l)).length%2)return text;
    let last=tail.replace(/\[(?:e|em|ema|emai|email|email_|email_i|email_id|email_id:\d*)?$/,'');
    if(/^\s*\|/.test(last)&&!/\|\s*$/.test(last.slice(1)))last='';
    if(/^\s*#{1,6}\s*$/.test(last))last='';
    for(const token of ['**','\x60','~~']){
      if((last.split(token).length-1)%2)last=last.slice(0,last.lastIndexOf(token))+last.slice(last.lastIndexOf(token)+token.length);
    }
    lines.push(last.replace(/\*$/,''));
    return lines.join('\n');
  }
  const baseClass=el=>String(el.className||'').replace(/\bis-stream-block-in\b/g,'').trim();
  function patchInline(prev,el){
    const oldNodes=Array.from(prev.childNodes),nextNodes=Array.from(el.childNodes);
    let common=0;
    while(common<oldNodes.length&&common<nextNodes.length&&oldNodes[common].isEqualNode(nextNodes[common]))common++;
    if(common===oldNodes.length&&common===nextNodes.length)return;
    if(common===oldNodes.length-1&&common===nextNodes.length-1&&
       oldNodes[common].nodeType===3&&nextNodes[common].nodeType===3&&
       nextNodes[common].data.startsWith(oldNodes[common].data)){
      oldNodes[common].appendData(nextNodes[common].data.slice(oldNodes[common].data.length));
      return;
    }
    for(let k=oldNodes.length-1;k>=common;k--)oldNodes[k].remove();
    if(common<nextNodes.length)prev.append(...nextNodes.slice(common));
  }
  function patchContainer(prev,el){
    const oldItems=Array.from(prev.children),nextItems=Array.from(el.children);
    nextItems.forEach((child,k)=>{
      const existing=oldItems[k];
      if(!existing){prev.append(child);return;}
      if(existing.isEqualNode(child))return;
      if(existing.matches('p,li,h3,h4')&&existing.tagName===child.tagName&&baseClass(existing)===baseClass(child)){
        patchInline(existing,child);return;
      }
      existing.replaceWith(child);
    });
    oldItems.slice(nextItems.length).forEach(child=>child.remove());
  }
  function patch(node,html){
    const template=document.createElement('template');
    template.innerHTML=html;
    const incoming=template.content.firstElementChild;
    if(!incoming)return;
    // Retain finished paragraphs, lists, selections and horizontal table scroll.
    const streaming=Boolean(node.closest('.assistant-message.is-streaming'))&&motion();
    const old=Array.from(node.children),next=Array.from(incoming.children);
    next.forEach((el,i)=>{
      const prev=old[i];
      if(!prev){
        if(streaming&&i>0){
          el.classList.add('is-stream-block-in');
          setTimeout(()=>el.classList.remove('is-stream-block-in'),220);
        }
        node.append(el);return;
      }
      if(prev.isEqualNode(el))return;
      if(prev.classList.contains('is-stream-block-in')&&prev.tagName===el.tagName&&baseClass(prev)===baseClass(el)&&prev.innerHTML===el.innerHTML)return;
      if(prev.matches('p,li,h3,h4')&&prev.tagName===el.tagName&&baseClass(prev)===baseClass(el)){
        patchInline(prev,el);return;
      }
      if(prev.matches('ul,ol,blockquote')&&prev.tagName===el.tagName&&baseClass(prev)===baseClass(el)){
        patchContainer(prev,el);return;
      }
      const table=prev.querySelector('table'),fresh=el.querySelector('table');
      if(table&&fresh&&table.tHead?.isEqualNode(fresh.tHead)&&table.tBodies[0]&&fresh.tBodies[0]){
        const rows=Array.from(table.tBodies[0].rows),updates=Array.from(fresh.tBodies[0].rows);
        let common=0;
        while(common<rows.length&&common<updates.length&&rows[common].isEqualNode(updates[common]))common++;
        for(let k=rows.length-1;k>=common;k--)rows[k].remove();
        if(common<updates.length)table.tBodies[0].append(...updates.slice(common));
        return;
      }
      const left=prev.querySelector('.assistant-table-wrap')?.scrollLeft;
      prev.replaceWith(el);
      if(left&&el.querySelector('.assistant-table-wrap'))el.querySelector('.assistant-table-wrap').scrollLeft=left;
    });
    old.slice(next.length).forEach(el=>el.remove());
  }
  function button(label,fn){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b;
  }
  function decorateReplyDrafts(body){
    if(!body||body.closest('.assistant-message.is-streaming')||body.querySelector('.assistant-reply-sheet'))return;
    const stopSel='h2,h3,h4,hr,.assistant-callout,.assistant-reply-sheet,details,.assistant-table-card,.assistant-code-block';
    const noteStartRe=/^(?:说明|备注|提示|注意|附注|补充说明|Note|Tip)\s*[：:]/i;
    const subjectLineRe=/^(?:主题|邮件主题|Subject)\s*[：:]\s*(.+)$/i;
    const buildSheet=(anchor,removeAnchor,labelText,subjectOverride,contentNodes)=>{
      if(!contentNodes.length)return;
      const draftText=contentNodes.map(n=>n.innerText||n.textContent||'').join('\n\n').trim();
      if(draftText.length<12)return;
      const sheet=document.createElement('section');
      sheet.className='assistant-reply-sheet';
      const head=document.createElement('header');
      head.className='assistant-reply-sheet-head';
      const title=document.createElement('span');
      title.className='assistant-reply-sheet-title';
      if(!labelText)title.dataset.i18n='harnessUx.replyDraft';
      title.textContent=labelText||mailaiText('回复草稿');
      // Keep the displayed recipient and reply headers together if another email opens.
      const account=owner(),selected=selectedEmailDetail;
      const contextId=window.assistantMail?.id();
      const ids=turnSourceIds(body.closest('.assistant-message'));
      const matches=selected&&(!selectedEmailAccountId||selectedEmailAccountId===account)
        &&(contextId?contextId===Number(selected.id):!ids.length||ids.includes(Number(selected.id)));
      const recipient=matches&&(selected.from_name||selected.from_addr);
      const reply=matches?{
        to_addr:selected.reply_to||selected.from_addr||'',
        subject:subjectOverride||(/^(?:re|回复)\s*[:：]/i.test(selected.subject||'')?(selected.subject||''):`Re: ${selected.subject||''}`),
        in_reply_to:selected.message_id||'',
        references:[selected.references,selected.message_id].filter(Boolean).join(' '),
        mode:'reply',
        reply_to_email_id:selected.id,
      }:null;
      const meta=document.createElement('small');
      meta.className='assistant-reply-sheet-meta';
      if(subjectOverride)meta.textContent=subjectOverride;
      else mailaiBindUI(meta,'textContent',()=>recipient?mailaiText('致 ')+recipient:mailaiText('可直接采用'));
      head.append(title,meta);
      const bodyWrap=document.createElement('div');
      bodyWrap.className='assistant-reply-sheet-body';
      const actions=document.createElement('footer');
      actions.className='assistant-reply-sheet-actions';
      const fillBtn=button(mailaiText('填入回复草稿'),()=>{
        if(typeof openCompose!=='function'||account!==owner())return;
        const htmlText=esc(draftText).replace(/\r?\n/g,'<br>');
        openCompose({account_id:account||'',message_html:htmlText,assistant_review:true,
          ...(reply||{subject:subjectOverride||'',mode:'compose'})});
        window.mailaiMotion?.settleComposeDraft?.();
      });
      fillBtn.className='assistant-reply-sheet-primary';
      fillBtn.dataset.i18n='answer.fillReplyDraft';
      fillBtn.dataset.draftOpenCompose='1';
      let copiedTimer;
      const copyBtn=button(mailaiText('复制正文'),async()=>{
        try{
          await navigator.clipboard.writeText(draftText);
          clearTimeout(copiedTimer);
          copyBtn.dataset.i18n='runs.copied';
          applyI18n(copyBtn);
          copyBtn.dataset.copied='1';
          copiedTimer=setTimeout(()=>{
            delete copyBtn.dataset.copied;
            copyBtn.dataset.i18n='harnessUx.copyBody';
            applyI18n(copyBtn);
          },1500);
        }catch{toast(mailaiText('复制失败'),'warn');}
      });
      copyBtn.className='assistant-reply-sheet-secondary';
      copyBtn.dataset.i18n='harnessUx.copyBody';
      copyBtn.dataset.draftCopy='1';
      actions.append(fillBtn,copyBtn);
      anchor.before(sheet);
      if(removeAnchor)anchor.remove();
      bodyWrap.append(...contentNodes);
      sheet.append(head,bodyWrap,actions);
    };
    const headingRe=/^(?:回复草稿|参考回复|建议回复|邮件草稿|回复建议|拟定回复|草稿正文|参考回信|建议回信|draft\s+reply|suggested\s+reply|reply\s+draft)\s*[：:]?$/i;
    const headings=[...body.children].filter(el=>el.matches('h3,h4')&&headingRe.test(el.textContent.trim()));
    for(const heading of headings){
      const contentNodes=[];
      let cursor=heading.nextElementSibling,subjectOverride='';
      while(cursor&&!cursor.matches(stopSel)){
        if(cursor.matches('p')&&noteStartRe.test(cursor.textContent.trim()))break;
        const subMatch=!contentNodes.length&&cursor.matches('p')&&cursor.textContent.trim().match(subjectLineRe);
        if(subMatch){
          subjectOverride=subMatch[1].trim();
          const toRemove=cursor;
          cursor=cursor.nextElementSibling;
          toRemove.remove();
          continue;
        }
        contentNodes.push(cursor);
        cursor=cursor.nextElementSibling;
      }
      buildSheet(heading,true,heading.textContent.replace(/[：:]\s*$/,'').trim(),subjectOverride,contentNodes);
    }
    if(body.querySelector('.assistant-reply-sheet'))return;
    // Also detect standalone subject-prefixed reply drafts ("主题：..." followed by letter paragraphs).
    const subjectPara=[...body.children].find(el=>el.matches('p')&&subjectLineRe.test(el.textContent.trim()));
    if(subjectPara){
      const subText=subjectPara.textContent.trim().match(subjectLineRe)?.[1]?.trim()||'';
      const contentNodes=[];
      let cursor=subjectPara.nextElementSibling;
      while(cursor&&!cursor.matches(stopSel)){
        if(cursor.matches('p')&&noteStartRe.test(cursor.textContent.trim()))break;
        contentNodes.push(cursor);
        cursor=cursor.nextElementSibling;
      }
      if(contentNodes.length>=2){
        buildSheet(subjectPara,true,'',subText,contentNodes);
      }
    }
  }
  function decorate(row){
    const body=row.querySelector('.assistant-bubble > .assistant-answer');
    if(!body)return;
    decorateReplyDrafts(body);
    // Evidence belongs to the preceding analysis, outside the text of the reply.
    const draft=body.querySelector(':scope > .assistant-reply-sheet');
    const sources=row.querySelector('.assistant-bubble > :is(.assistant-sources,.turn-sources)');
    if(draft?.previousElementSibling&&sources)draft.before(sources);
    row.querySelector('.read-tools')?.remove();
    const bar=row.querySelector('.assistant-followup-bar');
    if(bar){
      const seen=new Set();
      for(const chip of bar.querySelectorAll('[data-followup-prompt]')){
        const k=chip.dataset.followupPrompt.trim();
        if(seen.has(k))chip.remove();
        seen.add(k);
      }
      if(!allowed('followup')||row.querySelector('.assistant-action-card,.tool-launch,[data-approval=pending]'))bar.remove();
    }
    const blocks=Array.from(body.children).filter(el=>!el.matches('.assistant-sources,.turn-sources'));
    if(blocks.length<3||blocks.reduce((size,el)=>size+el.textContent.length,0)<420)return;
    const sections=[];
    for(const el of blocks){
      if(!sections.length||el.matches('h2,h3,h4,.assistant-callout')||sections.at(-1).size>850)
        sections.push({label:el.textContent.trim().slice(0,32),nodes:[],size:0});
      const section=sections.at(-1);
      section.nodes.push(el);section.size+=el.textContent.length;
    }
    const tools=document.createElement('details');tools.className='read-tools';
    const summary=document.createElement('summary');summary.textContent=t('outline');
    const modes=document.createElement('nav'),list=document.createElement('ol');
    const show=mode=>{
      let count=0;
      for(const [i,s] of sections.entries()){
        const hit=mode==='full'||(mode==='brief'?(i===0||/结论|摘要|summary|conclusion/i.test(s.label)):
          /待办|跟进|待确认|需确认|下一步|行动|截止|todo|action|next step|deadline/i.test(s.nodes.map(n=>n.textContent).join(' ')));
        for(const el of s.nodes){
          el.hidden=!hit&&!el.matches('.is-warn')&&!el.querySelector('.assistant-risk-pill,.is-warn');
          if(!el.hidden)count++;
        }
      }
      if(!count){blocks.forEach(n=>n.hidden=false);toast(t('noTasks'),'warn');mode='full';}
      body.dataset.readMode=mode;
      for(const b of modes.children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
    };
    for(const mode of ['full','brief','tasksOnly']){
      const b=button(t(mode),()=>show(mode));b.dataset.mode=mode;modes.append(b);
    }
    sections.forEach((s,i)=>{
      const li=document.createElement('li');
      li.append(button(s.label||String(i+1),()=>{
        show('full');window.mailaiAssistantScroll.pause();tools.open=false;
        s.nodes[0].scrollIntoView({block:'start',behavior:motion()?'smooth':'instant'});
      }),button(t('copyPart'),async e=>{
        try{await navigator.clipboard.writeText(s.nodes.map(el=>el.textContent).join('\n'));e.target.textContent=t('copied');}
        catch{toast(mailaiText('复制失败'),'error');}
      }));
      list.append(li);
    });
    tools.append(summary,modes,list);
    if(window.mailaiAssistantScroll?.isFollowing()===false&&body.getBoundingClientRect().top<host.getBoundingClientRect().top){
      body.after(tools);
    }else body.before(tools);
    show(body.dataset.readMode||'full');
  }
  const motion=()=>!document.body.classList.contains('companion-still')&&!matchMedia('(prefers-reduced-motion:reduce)').matches;
  function allowed(kind){
    const until=storage('mute.'+kind);
    return !until||until<Date.now();
  }
  function busy(){
    return !!(input.value.trim()||assistantController||document.hidden||document.querySelector('dialog[open]'));
  }
  function preferences(el){
    const block=document.createElement('details');block.className='read-options';
    const label=document.createElement('summary');label.textContent=t('preferences');block.append(label);
    for(const kind of ['followup','daily','organize','remind']){
      const line=document.createElement('label');line.textContent=t(kind);
      const select=document.createElement('select');
      const old=storage('mute.'+kind);
      for(const [key,n] of [['normal',0],['laterToday',1],['less',7],['never',-1]]){
        select.add(new Option(t(key),String(n)));
      }
      select.value=allowed(kind)?'0':old>9e14?'-1':old-Date.now()>86400000?'7':'1';
      select.onchange=()=>{
        const days=Number(select.value);
        storage('mute.'+kind,days<0?1e15:days?Date.now()+days*86400000:0);
        if(kind==='followup')host.querySelectorAll('.assistant-followup-bar').forEach(n=>n.hidden=!!days);
        if(days&&['daily','organize'].includes(kind))host.querySelector(kind==='daily'?'.desk-hint':'.organize-hint:not(.desk-hint)')?.remove();
      };
      line.append(select);block.append(line);
    }
    el.append(block);
  }
  function hint(kind,el){
    if(!allowed(kind)||busy()||host.querySelector('.assistant-conversation-guide,.assistant-welcome .organize-hint'))return false;
    if(el.querySelector('[data-org="later"]')&&el.querySelector('[data-org="mute"]')){
      el.addEventListener('click',e=>{
        const mode=e.target.closest('[data-org]')?.dataset.org;
        if(mode==='later')storage('mute.'+kind,Date.now()+604800000);
        else if(mode==='mute')storage('mute.'+kind,1e15);
      },true);
      return true;
    }
    const row=el.querySelector('.assistant-action-buttons')||el;
    const lessBtn=button(t('less'),()=>{storage('mute.'+kind,Date.now()+604800000);el.remove();});
    const neverBtn=button(t('never'),()=>{storage('mute.'+kind,1e15);el.remove();});
    lessBtn.dataset.i18n='runs.less';
    neverBtn.dataset.i18n='runs.never';
    lessBtn.className='assistant-hint-quiet';
    neverBtn.className='assistant-hint-quiet';
    row.append(lessBtn,neverBtn);
    return true;
  }
  let notifyTimer;
  const notices=new Map();
  function notify(job,view,list){
    notices.set(job.owner+'/'+job.id,job);
    clearTimeout(notifyTimer);
    const deliver=()=>{
      for(const [id,j] of notices)if(!j.unread||j.owner!==owner())notices.delete(id);
      if(!notices.size)return;
      if(busy()){notifyTimer=setTimeout(deliver,1800);return;}
      const jobs=[...notices.values()];
      notices.clear();
      const last=jobs.at(-1);
      taskNotice(jobs.length===1?t('list')+' · '+t(last.state):jobs.length+' '+t('updates'),t('view'),
        ()=>owner()===last.owner&&(jobs.length===1?view(last):list()),8000);
    };
    notifyTimer=setTimeout(deliver,700);
  }
  const notePath=id=>'/api/assistant/conversations/'+id+'/notes';
  async function notes(container,cid,locked){
    if(!cid)return;
    const accountId=owner();
    const current=()=>container.isConnected&&accountId===owner()&&cid===assistantConversationId;
    try{
      const items=await api(notePath(cid),{accountId});
      if(!items.length||!current())return;
      const section=document.createElement('details');section.className='read-options';
      const label=document.createElement('summary');label.textContent=t('digest')+' · '+items.length;section.append(label);
      const changes={};
      for(const item of items){
        const line=document.createElement('div');line.className='note-line';line.textContent=t(item.kind);
        const field=document.createElement('textarea');field.rows=2;field.maxLength=160;field.setAttribute('aria-label',t(item.kind));field.value=item.text;
        field.readOnly=locked||!['request','limit'].includes(item.kind);
        field.oninput=()=>changes[item.key]=field.value;
        line.append(field);
        if(!locked)line.append(button(t('removeMail'),()=>{changes[item.key]=null;line.remove();}));
        section.append(line);
      }
      if(!locked)section.append(button(t('saveNotes'),async e=>{
        if(!current()||assistantController)return;
        e.target.disabled=true;
        try{
          await api(notePath(cid),{method:'PUT',accountId,headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)});
          if(current()){section.remove();notes(container,cid,false);toast(t('saved'),'success');}
        }catch(error){e.target.disabled=false;toast(mailaiSystemMessage(error.message),'warn');}
      }));
      container.append(section);
    }catch{/* A missing history never blocks context management. */}
  }
  function remember(){
    if(!owner()||!assistantConversationId)return;
    try{sessionStorage.setItem('mailai.position.'+owner()+'.'+assistantConversationId,String(host.scrollTop));}catch{}
  }
  function position(cid){
    try{return sessionStorage.getItem('mailai.position.'+owner()+'.'+cid);}catch{return null;}
  }
  window.addEventListener('pagehide',remember);
  let parent=null;
  function resetVersion(){
    parent=null;document.querySelector('.version-link')?.remove();
  }
  function revise(item,text,kind,instruction){
    if(input.value.trim()||assistantController)return toast(t('draftBusy'),'warn');
    const header=(instruction||t(kind))+' · '+item.title+'\n'+t('sourceNote')+'\n';
    if(text.length+header.length>12000){toast(t('tooLong'),'warn');return;}
    window.showSecretaryChat();window.mailaiRuns.fresh();
    input.value=header+text;
    const chip=button('',resetVersion);
    const label=document.createElement('span');
    label.textContent=t('versionOf')+' '+item.title;
    chip.append(label);
    chip.insertAdjacentHTML('beforeend',xiaoyouIcon('close'));
    chip.setAttribute('aria-label',label.textContent+' · '+mailaiText('移除'));
    chip.className='version-link';
    document.querySelector('.assistant-context-row').append(chip);
    parent={mid:item.mid,owner:owner(),chip};
    resizeAssistantInput();input.focus();input.setSelectionRange(0,0);
  }
  function bindVersion(row){
    if(parent?.owner===owner()&&parent.chip.isConnected)row.dataset.parentMid=parent.mid;
    resetVersion();
  }
  function extraContext(root,ids,locked,close){
    preferences(root);
    notes(root,assistantConversationId,locked);
    const links=[...host.querySelectorAll('.assistant-answer .assistant-source-link[data-email-id]')].reverse();
    const known=new Set(ids);
    const list=document.createElement('details');list.className='read-options';
    const label=document.createElement('summary');label.textContent=t('found');list.append(label);
    for(const link of links){
      const id=Number(link.dataset.emailId);
      if(!id||known.has(id)||link.dataset.sourceAccount&&link.dataset.sourceAccount!==owner())continue;
      known.add(id);
      const line=document.createElement('div');line.className='run-ref';
      line.append(button(link.dataset.sourceSubject||'#'+id,()=>{close();goToAssistantEmail(id);}));
      if(!locked)line.append(button(t('include'),()=>pin([...ids,id])));
      list.append(line);
    }
    if(list.childElementCount>1)root.prepend(list);
    if(locked)return;
    function pin(scope){
      if(assistantController||window.mailaiRuns.busy())return;
      const next=[...new Set(scope)];
      const mail=window.assistantMail?.snapshot();
      // Multi-message requests cannot express per-file exclusions. Never broaden
      // a user's selection silently, or hide a manually attached file.
      const conflict=window.assistantAttachments?.snapshot().length
        ?mailaiText('已绑定附件，请先移除附件再添加邮件。')
        :next.length>1&&mail?.excluded.length?mailaiText('多封邮件无法沿用单封附件选择。请先核对附件或清空引用。'):'';
      if(conflict){
        const note=root.querySelector('[data-scope-conflict]')||document.createElement('p');
        note.dataset.scopeConflict='';
        note.setAttribute('role','status');
        note.textContent=conflict;
        root.append(note);
        note.scrollIntoView({block:'nearest'});
        return;
      }
      close();
      assistantPinnedScope=next;
      if(mail&&next.length>1)window.assistantMail.clear();
      document.getElementById('assistant-scope').value='selected';
      updateAssistantScopeControl();
      input.focus({preventScroll:true});
    }
    const nav=document.createElement('nav');
    const current=selectedEmailDetail?.id&&(!selectedEmailAccountId||selectedEmailAccountId===owner())?Number(selectedEmailDetail.id):null;
    if(current&&!known.has(current))nav.append(button(t('includeOpen'),()=>pin([...ids,current])));
    if(current)nav.append(button(t('attach'),()=>{close();window.assistantAttachments.open(current);}));
    if(ids.length||window.assistantAttachments?.snapshot().length)nav.append(button(t('clearRefs'),()=>{
      close();window.mailaiRuns.fresh();input.focus();
    }));
    root.append(nav);
  }
  async function digestLink(){
    const cid=assistantConversationId,accountId=owner();
    if(!cid||!accountId||assistantHistory.length<10)return;
    try{
      const rows=await api(notePath(cid),{accountId});
      if(cid!==assistantConversationId||accountId!==owner()||!rows.length)return;
      host.querySelector('.digest-link')?.remove();
      const link=button(t('digest')+' · '+rows.length,()=>{
        document.querySelector('.run-context').click();
      });
      link.insertAdjacentHTML('beforeend',xiaoyouIcon('next'));
      link.className='digest-link';
      host.querySelector('.assistant-message.bot:last-child .assistant-turn-footer')?.append(link);
    }catch{}
  }
  document.addEventListener('mailai:assistant-finished',digestLink);
  return {digestLink,revise,bindVersion,resetVersion,extraContext,stable,patch,decorate,notes,button,allowed,busy,hint,preferences,notify,position,remember};
})();

/* Measure the available dock, not the screen. Keep the original actions as
   the single owners of shortcuts, account checks and window state. */
(()=>{
  const panel=document.getElementById('assistant-panel');
  const head=panel.querySelector('.assistant-head'),tools=head.querySelector('.assistant-head-actions');
  const space=document.getElementById('companion-growth-launch');
  const more=document.createElement('button'),menu=document.getElementById('assistant-overflow-list');
  const actions=menu.querySelector('.assistant-menu-actions');
  const commands=[space,...['history','layout','float'].map(id=>document.getElementById('assistant-'+id))];
  more.type='button';more.id='assistant-overflow';
  more.innerHTML=`<svg viewBox="0 0 20 20" aria-hidden="true">
    <circle class="hover-icon-part" cx="10" cy="5" r="1.5"/>
    <circle class="hover-icon-part" cx="10" cy="10" r="1.5"/>
    <circle class="hover-icon-part" cx="10" cy="15" r="1.5"/>
  </svg>`;
  more.setAttribute('aria-controls',menu.id);more.setAttribute('aria-expanded','false');
  tools.prepend(more);
  menu.addEventListener('click',event=>{
    if(!menu.hidden&&event.target.closest('[data-secretary-view],[data-library-open]'))close(!event.target.closest('[data-library-open]'));
  });
  document.getElementById('assistant-recovery').onclick=()=>{
    close(true);
    window.mailaiRuns.openList();
  };
  let leaving;
  function close(focus=false){
    leaving=null;
    if(menu.showPopover&&menu.matches(':popover-open'))menu.hidePopover();
    menu.hidden=true;menu.inert=false;more.setAttribute('aria-expanded','false');
    if(focus)more.focus({preventScroll:true});
  }
  // WebKit removes the popover from the top layer immediately on hidePopover().
  // Disable interaction now, then hide after the fade. Commands still close synchronously.
  function dismiss(focus=false){
    if(menu.hidden||menu.inert)return;
    more.setAttribute('aria-expanded','false');
    if(focus)more.focus({preventScroll:true});
    menu.inert=true;
    const fade=menu.getAnimations().find(a=>a.transitionProperty==='opacity');
    if(!fade)return close();
    leaving=fade;
    const finish=()=>{if(leaving===fade)close();};
    fade.finished.then(finish,finish);
  }
  const switcher=document.getElementById('assistant-layout');
  const picker=document.getElementById('assistant-layout-menu');
  const options=[...picker.querySelectorAll('[data-layout]')];
  const anchor=()=>switcher.offsetWidth?switcher:more;
  function closePicker(focus=false){
    if(picker.hidden)return;
    if(picker.showPopover&&picker.matches(':popover-open'))picker.hidePopover();
    picker.hidden=true;
    switcher.setAttribute('aria-expanded','false');
    if(focus)anchor().focus({preventScroll:true});
  }
  function syncPicker(mode){
    for(const option of options)option.setAttribute('aria-checked',String(option.dataset.layout===mode));
    switcher.querySelector('path').setAttribute('d',mode==='focus'?'M5 3v14':mode==='mail'?'M5 3v14M10 3v14':'M6 3v14M12 3v14');
  }
  switcher.onclick=()=>{
    if(!picker.hidden)return closePicker(true);
    close();
    syncPicker(assistantView);
    picker.hidden=false;
    if(picker.showPopover){
      picker.popover='manual';
      picker.showPopover();
      placeMailaiPopup(picker,anchor(),false,546);
    }
    switcher.setAttribute('aria-expanded','true');
    picker.querySelector('[aria-checked=true]').focus({preventScroll:true});
  };
  for(const option of options)option.onclick=()=>{
    closePicker();
    setAssistantView(option.dataset.layout);
    requestAnimationFrame(()=>anchor().focus({preventScroll:true}));
  };
  picker.addEventListener('keydown',event=>{
    const index=options.indexOf(document.activeElement);
    const next={ArrowLeft:index-1,ArrowUp:index-1,ArrowRight:index+1,ArrowDown:index+1,Home:0,End:options.length-1}[event.key];
    if(event.key==='Tab'){closePicker(true);return;}
    if(event.key!=='Escape'&&next===undefined)return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Escape')closePicker(true);
    else options[(next+options.length)%options.length].focus();
  });
  document.addEventListener('pointerdown',event=>{
    if(!picker.contains(event.target)&&!switcher.contains(event.target))closePicker();
  },true);
  window.addEventListener('resize',()=>closePicker());
  window.mailaiLayoutPicker={
    sync:syncPicker,
    revealReader(){
      if(document.body.matches('.assistant-chat:not(.source-reading)'))setAssistantView('parallel');
    }
  };
  function layout(){
    if(!head.clientWidth)return;
    const label=mailaiText('更多操作');
    more.title=label;more.setAttribute('aria-label',label);
    const width=head.clientWidth,english=currentI18nLanguage()!==I18N_DEFAULT_LANG;
    const mode=width>=(english?486:436)?'full':width>=(english?375:340)?'medium':'small';
    if(head.dataset.fit!==mode){close();closePicker();head.dataset.fit=mode;}
    const wideHead=width>=(english?830:750);
    panel.classList.toggle('is-wide-head',wideHead);
  }
  more.onclick=()=>{
    if(menu.inert)close();
    if(!menu.hidden)return dismiss();
    closePicker();
    actions.replaceChildren();
    for(const source of commands){
      if(source.offsetWidth||source.disabled)continue;
      const b=document.createElement('button');
      b.type='button';b.dataset.command=source.id;b.textContent=source.title||source.getAttribute('aria-label')||source.textContent;
      b.onclick=()=>{close(true);source.click();};
      b.prepend(mailaiMenuIcon('',source.querySelector('svg')));
      actions.append(b);
    }
    menu.hidden=false;
    if(menu.showPopover){
      menu.popover='manual';menu.showPopover();placeMailaiPopup(menu,more,false,285,560);
    }
    more.setAttribute('aria-expanded','true');menu.scrollTop=0;menu.querySelector('button').focus({preventScroll:true});
  };
  document.addEventListener('pointerdown',event=>{
    if(!menu.contains(event.target)&&!more.contains(event.target))dismiss();
  },true);
  head.addEventListener('focusout',e=>{if(e.relatedTarget&&!menu.contains(e.relatedTarget)&&e.relatedTarget!==more)dismiss();});
  head.addEventListener('keydown',e=>{
    if(menu.hidden||menu.inert)return;
    if(e.key==='Escape'){e.stopPropagation();dismiss(true);}
    if(['ArrowUp','ArrowDown','Home','End'].includes(e.key)){
      e.preventDefault();
      const buttons=[...menu.querySelectorAll('button')].filter(b=>!b.disabled&&b.offsetWidth);
      const index=buttons.indexOf(document.activeElement);
      const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:index+(e.key==='ArrowUp'?-1:1);
      buttons[(next+buttons.length)%buttons.length]?.focus();
    }
  });
  let layoutFrame=0;
  function scheduleLayout(){
    if(layoutFrame)return;
    layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;layout();});
  }
  const observer=new ResizeObserver(scheduleLayout);
  observer.observe(head);
  window.addEventListener('resize',()=>close());
  document.addEventListener('mailai:language-changed',()=>{close();closePicker();layout();});
  function cancelFlights(){
    for(const node of document.querySelectorAll('.assistant-flying-mail,.organize-flight,.run-flight,.case-flight,.follow-flight')){
      node.getAnimations().forEach(animation=>animation.cancel());node.remove();
    }
  }
  const reduced=matchMedia('(prefers-reduced-motion:reduce)');
  reduced.addEventListener('change',()=>{if(reduced.matches)cancelFlights();});
  new MutationObserver(()=>{
    if(document.body.classList.contains('companion-still'))cancelFlights();
  }).observe(document.body,{attributes:true,attributeFilter:['class']});
  document.addEventListener('mailai:assistant-reset',cancelFlights);
  new MutationObserver(()=>{
    if(panel.inert||panel.classList.contains('hidden')){
      close();closePicker();cancelFlights();panel.querySelector('.assistant-large-table[open]')?.close();
    }
  }).observe(panel,{attributes:true,attributeFilter:['inert','class']});
  layout();
})();

/* Show the hint only for tables wider than their own scrolling surface. */
(()=>{
  const panel=document.getElementById('assistant-panel');
  const sizes=new ResizeObserver(entries=>{
    for(const {target} of entries){
      const wrap=target.closest('.assistant-table-wrap');
      const hint=wrap?.parentElement.querySelector('.assistant-table-actions small');
      if(hint)hint.hidden=wrap.scrollWidth<=wrap.clientWidth+1;
    }
  });
  function track(node,active){
    if(node.nodeType!==1)return;
    const selector='.assistant-table-wrap,.assistant-table-wrap table';
    const targets=node.querySelectorAll(selector);
    const watch=el=>active?sizes.observe(el):sizes.unobserve(el);
    if(node.matches(selector)||(!active&&node.matches('table')))watch(node);
    targets.forEach(watch);
  }
  new MutationObserver(changes=>{
    for(const change of changes){
      change.removedNodes.forEach(n=>track(n,false));
      change.addedNodes.forEach(n=>track(n,true));
    }
  }).observe(panel,{childList:true,subtree:true});
})();

// A source visit borrows the reading pane without changing the conversation or saved layout.
window.mailaiSourceVisit=(()=>{
  let visit=null,serial=0,animation;
  const body=document.body,panel=document.getElementById('assistant-panel');
  const host=document.getElementById('assistant-messages'),pane=document.getElementById('reading-pane');
  const owner=()=>activeMailAccount()?.id;
  const english=()=>currentI18nLanguage().startsWith('en');
  const motion=()=>!body.matches('.companion-still')&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
  function position(width){
    if(!visit)return;
    body.classList.toggle('source-single',width<1024);
  }
  function move(rect){
    animation?.cancel();
    if(!motion()||!rect.width||body.matches('.source-single'))return;
    const ticket=serial;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(ticket!==serial)return;
      const end=panel.getBoundingClientRect(),scale=parseFloat(getComputedStyle(body).zoom)||1;
      if(!end.width||Math.abs(rect.left-end.left)<2)return;
      const timing={duration:260,easing:'cubic-bezier(.2,.75,.25,1)'};
      const dx=(rect.left-end.left)/scale;
      animation=panel.animate([{translate:dx+'px 0'},{translate:'0 0'}],timing);
      if(visit)pane.animate([{opacity:.25,translate:'-10px 0'},{opacity:1,translate:'0 0'}],timing);
    }));
  }
  function finish(back=false,{restoreFocus=true}={}){
    if(!visit)return;
    const v=visit,rect=panel.getBoundingClientRect();
    visit=null;serial++;animation?.cancel();
    v.bar.remove();v.observer?.disconnect();CSS.highlights?.delete('mailai-source');
    body.classList.remove('source-single','source-reading');
    body.classList.toggle('assistant-floating',v.floating);
    window.mailaiAssistantDivider?.setExpanded(v.expanded);
    if(back&&owner()===v.owner){
      if(!v.original)resetReadingPane();
      else if(v.original!==selectedEmailDetail){
        readingLoadController?.abort();readingLoadRevision++;
        selectedEmailId=v.original.id;selectedEmailDetail=v.original;selectedEmailAccountId=v.account;
        syncSelectedEmailVisual(selectedEmailId,{accountId:v.account});
        renderReadingPane(v.original);
      }
      updateAssistantPlacement();move(rect);
      const revision=assistantRevision;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(visit||owner()!==v.owner||revision!==assistantRevision)return;
        pane.scrollTop=pane.classList.contains('bulk-stack-active')?0:v.top;document.getElementById('email-list').scrollTop=v.listTop;
        if(!restoreFocus)return; // Search has its own result focus and scroll anchor.
        if(v.trigger?.isConnected){
          v.trigger.dataset.returnFocus='1';
          v.trigger.focus({preventScroll:true});
          delete v.trigger.dataset.returnFocus;
        }
        else document.getElementById('assistant-input').focus({preventScroll:true});
        window.mailaiAssistantScroll?.restore(v.scroll);
      }));
    }
  }
  function locate(v,id,options,ticket){
    if(ticket!==serial||owner()!==v.owner)return;
    const root=document.getElementById('reading-content');
    const find=()=>{
      if(ticket!==serial||owner()!==v.owner||selectedEmailId!==id)return;
      const area=root.querySelector('.email-body');
      if(!area||(!Number.isInteger(options.index)&&area.querySelector('.reading-loading')))return;
      v.observer?.disconnect();
      let target=area;
      const links=[...root.querySelectorAll('.reading-attachments [data-preview-attachment]')];
      const file=Number.isInteger(options.index)?links.find(a=>new URL(a.href).pathname.endsWith('/attachments/'+options.index)):null;
      if(file){
        root.querySelector('.reading-attachment-toggle')?.setAttribute('aria-expanded','true');
        target=file.closest('.attachment-row')||file;
      }
      else if(options.trigger?.matches('.assistant-source-link')&&window.mailaiReview?.highlightSource){
        return window.mailaiReview.highlightSource(root,options.trigger,()=>ticket===serial&&owner()===v.owner&&selectedEmailId===id);
      }
      else {
        const text=options.needle||options.trigger?.closest('p,li,tr')?.innerText||'';
        const terms=options.needle?[text]:text.split(/[，。！？、；：\n\t]|\s{2,}/).map(x=>x.replace(/[*【】「」“”]/g,'').trim()).filter(x=>x.length>=6&&x.length<=100).sort((a,b)=>b.length-a.length);
        const walker=document.createTreeWalker(area,NodeFilter.SHOW_TEXT);
        let match=null;
        while(walker.nextNode()){
          const n=walker.currentNode;
          if(!n.parentElement.getClientRects().length)continue;
          const term=terms.find(t=>n.data.includes(t));
          if(term&&(!match||match.term.length<term.length))match={n,term};
        }
        if(match){
          const {n,term}=match,at=n.data.indexOf(term),r=new Range();
          r.setStart(n,at);r.setEnd(n,at+term.length);target=n.parentElement;
          if(CSS.highlights&&window.Highlight)CSS.highlights.set('mailai-source',new Highlight(r));
        }
      }
      target.scrollIntoView({block:target===area?'start':'center',behavior:motion()?'smooth':'instant'});
      target.classList.remove('mailai-evidence-pulse');
      void target.offsetWidth;
      target.classList.add('mailai-evidence-pulse');
      setTimeout(()=>target.classList.remove('mailai-evidence-pulse'),1450);
      if(file)window.openAttachmentPreview?.(file,{member:options.member||'',sheet:options.sheet||'',row:options.row||0});
    };
    v.observer=new MutationObserver(find);v.observer.observe(root,{childList:true,subtree:true});
    requestAnimationFrame(find);
  }
  async function open(id,options={}){
    if(!Number.isSafeInteger(id)||id<=0)return;
    const trigger=options.trigger||document.activeElement;
    if(trigger?.hasAttribute('data-attachment-index'))options={...options,index:Number(trigger.dataset.attachmentIndex),member:trigger.dataset.previewMember||'',sheet:trigger.dataset.previewSheet||options.sheet||'',row:Number(trigger.dataset.previewRow||options.row||0)};
    if(trigger?.dataset.sourceAccount&&trigger.dataset.sourceAccount!==owner())return;
    document.getElementById('assistant-citation-popover')?.classList.remove('is-open');
    if(!body.matches('.assistant-visible'))return revealEmailFromSource(id);
    if(!visit){
      const bar=document.createElement('div');
      bar.className='source-return';
      const button=document.createElement('button');button.type='button';
      button.innerHTML=xiaoyouIcon('back')+'<span data-i18n="asst.backChat">返回对话</span>';
      applyI18n(button);
      button.onclick=()=>finish(true);bar.append(button);
      visit={owner:owner(),trigger,bar,scroll:host.scrollTop,top:pane.scrollTop,listTop:document.getElementById('email-list').scrollTop,
        original:specialMailbox?null:selectedEmailDetail,context:assistantReadingEmailId(),account:selectedEmailAccountId,
        floating:body.matches('.assistant-floating'),expanded:body.matches('.assistant-expanded')};
      document.getElementById('reading-content').before(bar);
    }
    const v=visit,ticket=++serial,rect=panel.getBoundingClientRect(),scroll=host.scrollTop;
    if(v.owner!==owner()){finish();return;}
    v.observer?.disconnect();CSS.highlights?.delete('mailai-source');
    body.classList.add('source-reading');body.classList.remove('assistant-floating');
    window.mailaiAssistantDivider?.setExpanded(false);
    v.bar.hidden=!!options.search;
    const pending=selectEmail(id,{emphasize:true,scroll:true,sourceVisit:true,onSourceReady:()=>locate(v,id,{...options,trigger},ticket)});
    document.getElementById('reading-content').classList.remove('hidden');
    document.getElementById('reading-empty').classList.add('hidden');
    updateAssistantPlacement();move(rect);
    await pending;
    if(ticket!==serial||owner()!==v.owner||selectedEmailId!==id)return;
    if(!selectedEmailDetail)v.bar.hidden=false;
    requestAnimationFrame(()=>{
      if(ticket!==serial)return;
      if(trigger?.isConnected&&host.contains(trigger)){
        const r=trigger.getBoundingClientRect(),h=host.getBoundingClientRect();
        if(r.top<h.top||r.bottom>h.bottom)trigger.scrollIntoView({block:'center'});
      }else host.scrollTop=scroll;
    });
  }
  // Lightweight bidirectional evidence spotlight: hovering or keyboard-focusing
  // a source link for the currently open email softly highlights its evidence in
  // the reading pane without stealing focus or scrolling abruptly.
  let spotlightNodes=[];
  function clearEvidenceSpotlight(){
    for(const node of spotlightNodes)node.classList.remove('mailai-evidence-spotlight');
    spotlightNodes=[];
  }
  function spotlightEvidenceFor(trigger){
    clearEvidenceSpotlight();
    if(!trigger||!selectedEmailId)return;
    const emailId=Number(trigger.dataset.emailId);
    if(!Number.isSafeInteger(emailId)||emailId!==Number(selectedEmailId))return;
    if(trigger.dataset.sourceAccount&&trigger.dataset.sourceAccount!==owner())return;
    const root=document.getElementById('reading-content');
    if(!root||root.classList.contains('hidden'))return;
    if(trigger.hasAttribute('data-attachment-index')){
      const idx=Number(trigger.dataset.attachmentIndex);
      const link=[...root.querySelectorAll('.reading-attachments [data-preview-attachment]')].find(a=>{
        try{return new URL(a.href).pathname.endsWith('/attachments/'+idx);}catch{return false;}
      });
      const row=link && (root.querySelector('.reading-attachment-toggle:not([hidden])[aria-expanded="false"]') || link.closest('.attachment-row'));
      if(row){row.classList.add('mailai-evidence-spotlight');spotlightNodes=[row];}
      return;
    }
    const area=root.querySelector('.email-body');
    if(!area)return;
    const raw=trigger.closest('p,li,tr')?.innerText||'';
    const terms=raw.split(/[，。！？、；：\n\t]|\s{2,}/).map(x=>x.replace(/[*【】「」“”]/g,'').trim()).filter(x=>x.length>=6&&x.length<=100).sort((a,b)=>b.length-a.length);
    if(!terms.length)return;
    const walker=document.createTreeWalker(area,NodeFilter.SHOW_TEXT);
    let match=null;
    while(walker.nextNode()){
      const n=walker.currentNode;
      if(!n.parentElement?.getClientRects().length)continue;
      const term=terms.find(t=>n.data.includes(t));
      if(term&&(!match||match.term.length<term.length))match={n,term};
    }
    if(match){
      const el=match.n.parentElement.closest('p,li,blockquote,div')||match.n.parentElement;
      if(el&&el!==area){el.classList.add('mailai-evidence-spotlight');spotlightNodes=[el];}
    }
  }
  host.addEventListener('pointerover',event=>{
    const link=event.target.closest?.('[data-email-id]');
    if(link)spotlightEvidenceFor(link);
  });
  host.addEventListener('pointerout',event=>{
    if(event.target.closest?.('[data-email-id]')&&!event.relatedTarget?.closest?.('[data-email-id]'))clearEvidenceSpotlight();
  });
  host.addEventListener('focusin',event=>{
    const link=event.target.closest?.('[data-email-id]');
    if(link)spotlightEvidenceFor(link);
  });
  host.addEventListener('focusout',event=>{
    if(event.target.closest?.('[data-email-id]')&&!event.relatedTarget?.closest?.('[data-email-id]'))clearEvidenceSpotlight();
  });
  return {open,finish,position,context:()=>visit?.context,active:()=>!!visit,clearSpotlight:clearEvidenceSpotlight};
})();
