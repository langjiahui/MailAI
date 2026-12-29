/* Follow-up, nudge and file cards are scoped to the originating account. */
window.mailaiFollow=(()=>{
  const base='/api/assistant/follow';
  const t=k=>mailaiT('follow.'+k)||MAILAI_UI_COPY['follow.'+k][0];
  const button=(key,extra='')=>`<button type="button" data-follow="${key}" ${extra}>${esc(t(key))}</button>`;
  const local=owner=>owner&&activeMailAccount()?.id===owner;
  const icons={thinking:'M4 12h1m6 0h1m6 0h1',waiting:'M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
    working:assistantActionArt.rule,done:assistantActionArt.done,warn:assistantActionArt.fn,danger:assistantActionArt.fn,
    files:assistantActionArt.move,search:assistantActionArt.analysis,habit:assistantActionArt.star};
  Object.assign(icons,{
    sunrise:'M2 19h20M5 15h14M7 15a5 5 0 0 1 10 0M12 3v3M3 7l2 2M21 7l-2 2',
    people:'M3 20a6 6 0 0 1 12 0M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8M17 6q6 3 0 6M18 15q4 1 4 5',
    packing:assistantActionArt.move,writing:assistantActionArt.draft_reply,reading:assistantActionArt.unread,
    linking:'M9 15l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2', tracking:icons.waiting,
    celebrate:assistantActionArt.star,rest:'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12'
  });
  let timer,hold=0;
  function mood(state,managed=false){
    const lifecycle=document.getElementById('mail-assistant')?.dataset.workState;
    if(!managed&&lifecycle&&lifecycle!=='calm')return;
    const face=document.querySelector('.assistant-head .assistant-mini');
    if(!face)return;
    if(!managed&&state==='calm'&&Date.now()<hold)return;
    if(managed&&face.dataset.followMood===state&&!timer)return;
    if(state==='thinking')state='reading';
    clearTimeout(timer);timer=null;
    face.querySelector('.follow-mood')?.remove();
    delete face.dataset.followMood;
    if(!icons[state])return;
    hold=Date.now()+2200;
    face.dataset.followMood=state;
    face.insertAdjacentHTML('beforeend',`<b class="follow-mood" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[state]}"/></svg></b>`);
    if(!managed)timer=setTimeout(()=>{hold=0;mood('calm');},2800);
  }
  function celebrate(node,kind){
    mood(kind==='habit'?'habit':'done');
    const target=document.querySelector(kind==='watch'?'#assistant-tasks':kind==='files'?'#btn-attachments':
      kind==='chase'?'[data-value="drafts"]':'.assistant-head .assistant-mini');
    if(!node.isConnected||!target||document.body.classList.contains('companion-still')||
        matchMedia('(prefers-reduced-motion: reduce)').matches||!node.animate)return;
    const from=node.getBoundingClientRect(),to=target.getBoundingClientRect();
    if(!from.width||!to.width)return;
    const fx=document.createElement('span');
    fx.className='follow-flight';
    fx.style.zoom=String(1/(parseFloat(document.body.style.zoom)||1));
    fx.innerHTML=assistantReceiptIcon(kind==='habit'?'star':kind==='files'?'move':'done');
    fx.setAttribute('aria-hidden','true');
    document.body.append(fx);
    const pose=(x,y,s)=>`translate3d(${x-13}px,${y-13}px,0) scale(${s})`;
    const a=fx.animate([{transform:pose(from.left+32,from.top+18,1),opacity:1},
      {transform:pose(to.left+to.width/2,to.top+to.height/2,.4),opacity:0}],{duration:540,easing:'cubic-bezier(.25,.75,.4,1)'});
    a.onfinish=a.oncancel=()=>fx.remove();
    setTimeout(()=>fx.remove(),800);
  }
  const request=(owner,data)=>api(base,{method:'POST',accountId:owner,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  function card(host,work,owner,after){
    const el=document.createElement('section'), k=work.kind;
    el.className='assistant-action-card assistant-feedback mail-plan follow-card';
    el.dataset.work=k;
    const heading=work.subject||'';
    const files=work.files||[];
    let content='';
    if(work.deadline){
      content=`<label>${esc(t('goal'))}<input name="goal" maxlength="180" value="${esc(work.goal)}"></label>
        <label>${esc(t('deadline'))}<input name="deadline" type="datetime-local" value="${esc(work.deadline)}"></label>
        <small>${esc(t(work.reminderOnly?'reminderOnly':'monitor'))}</small>`;
    }else if(k==='chase'){
      content=`${work.latest?`<blockquote>${esc(t(work.latest.signal))} · ${esc(work.latest.excerpt)}</blockquote>`:''}
        <label>${esc(t('body'))}<textarea name="text" maxlength="4000" rows="6">${esc(work.text)}</textarea></label>
        <small>${esc(t('draftOnly'))}</small>`;
    }else if(k==='habit'){
      const tones=[0,1,2].map(i=>MAILAI_UI_COPY['follow.tone'+i][0]);
      content=`${work.count?`<small>${esc(t('observed'))} · ${work.count}</small>`:''}
        <label>${esc(t('days'))}<input type="number" min="1" max="365" name="days" value="${Number(work.days)}"></label>
        <label>${esc(t('tone'))}<select name="tone">${tones.map((v,i)=>`<option value="${esc(v)}" ${work.tone===v?'selected':''}>${esc(t('tone'+i))}</option>`).join('')}</select></label>
        <small>${esc(t('habitScope'))}</small>`;
    }else if(k==='files'){
      const groups=[...new Set(files.map(f=>f.group))];
      content=`<small>${esc(t('zipHint'))}</small><div class="follow-files">${groups.map(group=>`
        <b>${esc(group)}</b>${files.map((file,i)=>file.group===group?`<div class="follow-file">
        <label><input type="checkbox" data-file="${i}" checked><span>${esc(file.name)} · ${Math.ceil(file.size/1024)} KB<small>${esc(file.subject||'')}</small></span></label>
        <div><input data-stem="${i}" maxlength="72" aria-label="${esc(t('rename'))}" value="${esc(file.stem)}"><small>.${esc(file.ext)}</small></div></div>`:'').join('')}`).join('')}</div><b data-file-total></b>`;
    }
    el.innerHTML=`<div class="plan-head"><b>${esc(t(k))}</b><small>${esc(planText('pending'))}</small></div>
      ${heading?`<strong>${esc(heading)}</strong><div class="plan-meta">${esc(work.sender)}</div>`:''}
      ${content}<div class="plan-note" role="status"></div><div class="assistant-action-buttons">
      ${button(k==='files'?'export':k==='chase'?'saveDraft':'confirm','data-action-confirm')}${button('cancel','data-action-dismiss')}</div>`;
    host.append(el);
    mood(k==='files'?'files':k==='chase'?'writing':k==='watch'?'tracking':'waiting');
    const confirm=el.querySelector('[data-action-confirm]');
    const picked=()=>[...el.querySelectorAll('[data-file]:checked')].map(n=>({idx:Number(n.dataset.file),stem:el.querySelector(`[data-stem="${n.dataset.file}"]`).value.trim()}));
    if(files.length){
      el.oninput=()=>{
        const chosen=picked(),size=chosen.reduce((s,x)=>s+files[x.idx].size,0);
        el.querySelector('[data-file-total]').textContent=chosen.length+' / '+files.length+' · '+(size/1048576).toFixed(2)+' MB';
        confirm.disabled=!chosen.length||size>50*1048576||chosen.some(x=>!x.stem);
      };
      el.oninput();
    }
    el.onclick=async e=>{
      const btn=e.target.closest('[data-follow]');
      if(!btn||!local(owner)||el.getAttribute('aria-busy')==='true')return;
      const cancel=btn.dataset.follow==='cancel';
      const args=Object.fromEntries([...el.querySelectorAll('[name]')].map(n=>[n.name,n.type==='number'?Number(n.value):n.value]));
      if(files.length)args.selection=picked();
      el.setAttribute('aria-busy','true');
      el.querySelectorAll('input,button,select,textarea').forEach(n=>n.disabled=true);
      mood('working');
      try{
        globalThis.turnAction?.(el,'executing');
        const response=await fetch(base+'/'+work.token,{method:'POST',headers:{'Content-Type':'application/json','X-MailAI-Account':owner},body:JSON.stringify(cancel?{cancel:true}:args)});
        if(!response.ok)throw new Error((await response.json()).detail||planText('failed'));
        if(!local(owner)||!el.isConnected)return;
        let result={};
        if(k==='files'&&!cancel){
          const blob=await response.blob();
          if(!local(owner)||!el.isConnected)return;
          const url=URL.createObjectURL(blob),a=document.createElement('a');
          a.href=url;a.download='MailAI-attachments.zip';a.textContent=t('download');
          el.replaceChildren(a);
          a.click();
          setTimeout(()=>{URL.revokeObjectURL(url);a.remove();},300000);
          el.insertAdjacentHTML('afterbegin',`<b>${esc(t('ready'))} · ${args.selection.length}</b>`);
        }else{
          result=await response.json();
          if(!local(owner)||!el.isConnected)return;
          el.innerHTML=cancel?esc(planText('cancelled')):`<div class="assistant-action-result">${assistantReceiptIcon('done')}${esc(t(k))} · ${esc(planText('done'))}</div>
            ${result.draft?button('editDraft'):result.track?`<span>${esc(result.track.goal)} · ${esc(result.track.deadline.replace('T',' '))}</span>${button('tasks')}`:''}`;
        }
        globalThis.turnAction?.(el,cancel?'cancelled':'applied',el.textContent.trim());
        el.onclick=null;
        if(cancel){mood('rest');return;}
        const edit=el.querySelector('[data-follow=editDraft]');
        if(edit)edit.onclick=async()=>{
          if(!local(owner))return;
          try{const draft=await api('/api/drafts/'+result.draft,{accountId:owner});if(local(owner))openCompose({...draft,account_id:owner,id:draft.id});}
          catch(err){toast(mailaiSystemMessage(err.message),'error');}
        };
        const tasks=el.querySelector('[data-follow=tasks]');
        if(tasks)tasks.onclick=()=>document.getElementById('assistant-tasks').click();
        celebrate(el,k);
        if(after)await after();
      }catch(error){
        globalThis.turnAction?.(el,'failed');
        const note=el.querySelector('.plan-note');
        if(note)note.textContent=mailaiSystemMessage(error.message);
        el.querySelectorAll('input,button,select,textarea').forEach(n=>n.disabled=false);
        mood('warn');
      }finally{el.removeAttribute('aria-busy');}
    };
    return el;
  }
  function list(host,owner,inPanel=false){
    if(!host||!local(owner))return;
    const box=document.createElement('section');
    box.className='follow-board';
    if(inPanel)host.after(box);else host.append(box);
    let revision=0;
    async function refresh(){
      const ticket=++revision;
      try{
        const data=await api(base,{accountId:owner});
        if(ticket!==revision||!local(owner)||!box.isConnected)return;
        const active=data.tracks.filter(r=>r.state==='active').length;
        if(inPanel && host.parentElement?.matches('details.task-choices')){
          const group=host.parentElement;
          host.textContent=active?t('title')+' · '+active:mailaiText('跟进偏好与记录');
          if(active&&!group.hasAttribute('data-active'))group.open=true;
          group.toggleAttribute('data-active',Boolean(active));
        }
        const row=r=>`<details data-follow-id="${r.email_id}" ${r.due?'open':''}>
          <summary><b>${esc(r.goal)}</b><small data-signal="${esc(r.signal||'waiting')}">${esc(t(r.unavailable?'missing':r.state==='complete'?'closed':r.state!=='active'?r.state:r.signal))}</small></summary>
          <div class="follow-meta">${esc(r.sender)} · ${esc(r.deadline.replace('T',' '))} ${r.due?' · '+esc(t(r.signal==='resolved'?'verify':r.signal==='waiting'?'nudge':'due')):''}</div>
          <div class="follow-line"><button type="button" data-source-id="${r.email_id}">${esc(r.subject)}</button>
          ${r.events.map(ev=>`<div><button type="button" data-source-id="${ev.id}">${esc(t(ev.signal))} · ${esc((ev.date||'').slice(0,16))}</button><p>${esc(ev.excerpt)}</p></div>`).join('')}</div>
          ${r.unavailable||r.state==='complete'?'':`<div class="assistant-action-buttons">${r.state==='paused'?button('resume'):button('chase')+button('delay')+button('pause')}${button('complete')}</div>`}
        </details>`;
        box.innerHTML=`<div class="follow-meta"><strong>${esc(t('title'))} · ${active}</strong>${button('refresh')}</div>
        ${data.tracks.map(row).join('')||`<small>${esc(t('empty'))}</small>`}
        ${data.learning?`<div class="assistant-action-buttons">${button('habit')}${data.habit.days?`<small>${Number(data.habit.days)} · ${esc(data.habit.tone)}</small>${button('forget')}`:data.suggested?button('learn'):''}</div>`:''}`;
      }catch(error){if(box.isConnected)box.textContent=mailaiSystemMessage(error.message);}
    }
    box.onclick=async e=>{
      const btn=e.target.closest('button');
      if(!btn||btn.closest('.follow-card')||!local(owner))return;
      if(btn.dataset.sourceId)return goToAssistantEmail(Number(btn.dataset.sourceId));
      const kind=btn.dataset.follow;
      if(kind==='refresh')return refresh();
      const track=btn.closest('[data-follow-id]');
      try{
        const work=await request(owner,{kind:kind==='learn'?'habit':kind,suggested:kind==='learn',email_id:Number(track?.dataset.followId)||null});
        if(!box.isConnected||!local(owner))return;
        const container=track||box;
        container.querySelector('.follow-card')?.remove();
        const item=card(container,work,owner,work.kind==='chase'?null:refresh);
        item.scrollIntoView({block:'nearest',behavior:'instant'});
      }catch(error){toast(mailaiSystemMessage(error.message),'error');}
    };
    refresh();
  }
  // Browser-only reminders share the desktop scanner, without acknowledging desktop notices.
  const seen=new Map();
  async function check(){
    if(document.hidden||window.mailaiReading?.busy()||window.mailaiReading?.allowed('remind')===false)return;
    const owner=activeMailAccount()?.id;
    if(!owner)return;
    try{
      const alerts=await api(base+'/alerts',{accountId:owner});
      if(!local(owner))return;
      for(const alert of alerts){
        const key=owner+'/'+alert.id;
        if(seen.get(key)===alert.version)continue;
        seen.set(key,alert.version);
        mood(alert.due?'warn':'search');
        toast(t(alert.due?'dueAlert':'replyAlert')+' · '+alert.subject);
        break;
      }
    }catch(_){/* Retry when the local service is available. */}
  }
  setInterval(check,60000);
  return {card,list,mood};
})();
