window.mailaiDesk=(()=>{
  const url='/api/assistant/desk',t=k=>mailaiT('desk.'+k)||MAILAI_UI_COPY['desk.'+k]?.[0]||k;
  const button=(k,id='',label=k)=>`<button type="button" data-desk="${k}" data-num="${id}">${esc(t(label))}</button>`;
  const mood=k=>window.mailaiFollow?.mood(k);
  const mail=m=>`<button type="button" data-desk="mail" data-num="${m.id}">${esc(m.subject)}</button>`;
  function mount(host,owner,opt={}){
    const box=document.createElement('section');box.className='desk';
    if(opt.id)host.append(box);else host.prepend(box);
    let mode=opt.mode||'dashboard',data,index=0,card,busy=false;
    const current=()=>box.isConnected&&owner===activeMailAccount()?.id;
    const post=(path,body)=>api(path,{accountId:owner,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const key=()=> 'mailai.desk.'+owner+'.'+data.today;
    const target=()=>box.querySelector('.desk-stage');
    const matter=r=>`<article><strong>${esc(r.title)}</strong><small>${esc(r.deadline.replace('T',' '))} · ${r.done.length}/${r.people.length}</small>
      ${button('prepare',r.id)}${r.members.some(m=>!m.done&&['waiting','missing'].includes(m.state))?button('nudge',r.id):''}${r.proof?button('close',r.id):''}</article>`;
    function dashboard(){
      const waiting=data.items.filter(r=>!r.closed);
      const stats={due:data.tasks.length,reply:data.replies.length,wait:waiting.length+data.follows.length,meet:data.meetings.length};
      const rows={
        due:data.tasks.map(r=>`<article>${esc(r.title)}<small>${esc(r.deadline||r.remind_at)}</small>${button('todo')}</article>`),
        reply:data.replies.map(r=>`<article>${mail(r)}<small>${esc(r.addr)} · ${esc(r.quote)}</small>${button('check',r.id)}${button('follow',r.id)}</article>`),
        wait:[...waiting.map(matter),...data.follows.map(f=>`<article>${mail({id:f.email_id,subject:f.goal})}<small>${esc(f.sender)} · ${esc(f.deadline.replace('T',' '))}</small>${button('tasks')}</article>`)],
        meet:data.meetings.map(r=>`<article>${esc(r.start_at.slice(11,16))} · ${esc(r.title)}<small>${esc(r.location)}</small>${button('calendar')}</article>`)};
      const hints=[...waiting.filter(r=>r.overdue||r.proof).map(matter),...rows.due,...rows.wait.filter((_,i)=>i>=waiting.length&&data.follows[i-waiting.length].deadline.slice(0,10)<=data.today),...rows.reply,...rows.wait,...rows.meet];
      const tip=[...new Set(hints)].slice(0,3).join('');
      return `<div class="desk-stats">${Object.entries(stats).map(([k,v])=>`<button type="button" data-desk="stat" data-num="${k}"><b>${v}</b>${esc(k==='due'?mailaiT('sheet.due'):t(k))}</button>`).join('')}</div>
        ${localStorage.getItem(key())?button('undo'):`<strong>${esc(t('next'))}</strong>${tip||esc(t('empty'))}${tip?button('later'):''}`}
        ${Object.keys(rows).map(k=>`<details data-group="${k}"><summary>${esc(t(k))} · ${stats[k]}</summary>${rows[k].join('')||esc(t('empty'))}</details>`).join('')}
        ${button('tasks')}`;
    }
    function profile(){
      const p=data.profiles[index];
      if(!p)return esc(t('empty'));
      return `<input type="search" placeholder="${esc(t('filter'))}" aria-label="${esc(t('filter'))}">
        <select aria-label="${esc(t('profile'))}">${data.profiles.map((v,i)=>`<option value="${i}" ${i===index?'selected':''}>${esc((v.name||'')+' '+v.addr)}</option>`).join('')}</select>
        <article><strong>${esc(p.name||p.addr)}</strong><small>${esc(p.addr)}</small>
        <div class="desk-stats">${['sent','received','reply','waiting'].map(k=>`<div><b>${p[k]}</b>${esc(t(k==='waiting'?'wait':k))}</div>`).join('')}</div>
        <small>${esc(p.topics.join(' · '))}</small>
        ${data.learning?`<small>${esc(p.style||(p.formal>=3?t('formal'):''))}</small>${button('style')}`:''}</article>
        <strong>${esc(t('shared'))}</strong>${data.items.filter(r=>p.cases.includes(r.id)).map(matter).join('')||esc(t('empty'))}
        ${p.mail.map(r=>`<div>${mail(r)}<small>${esc(r.date.slice(0,10))}</small></div>`).join('')}`;
    }
    function paint(){
      card=null;
      box.innerHTML=`<small>${esc(data.today)}</small><nav>${(host.id==='secretary-content'?['dashboard','profile','handover']:['dashboard','profile','handover','refresh']).map(k=>button(k)).join('')}</nav>
        <div class="desk-stage">${mode==='profile'?profile():mode==='handover'?data.items.map(matter).join('')||esc(t('empty')):dashboard()}</div>
        <small>${esc(t('scope'))}</small><div role="status"></div>`;
      box.querySelector('[data-desk='+mode+']')?.setAttribute('aria-pressed','true');
      mood(mode==='dashboard'?'sunrise':mode==='profile'?'people':'files');
    }
    async function load(){
      data=await api(url,{accountId:owner});
      if(!current())return;
      if(opt.address){
        index=data.profiles.findIndex(p=>p.addr===opt.address);
      }else if(opt.email){
        const idx=data.profiles.findIndex(p=>p.mail.some(r=>r.id===opt.email));
        if(idx>=0)index=idx;
      }
      paint();
      const matches=data.items.filter(r=>r.ids.includes(opt.email));
      if(mode==='handover'&&(opt.id||matches.length===1))await propose('handover',opt.id||matches[0].id);
    }
    async function propose(kind,id){
      const p=data.profiles[index];
      card=await post(url,{kind,id,address:p?.addr});
      if(!current())return;
      const style=kind==='style';
      target().innerHTML=`<article class="desk-confirm"><strong>${esc(style?p.addr:card.title)}</strong>
        <textarea maxlength="${style?240:60000}" rows="${style?4:11}">${esc(style?card.previous||t('suggest'):card.text)}</textarea>
        <small>${esc(t(style?'hint':'risk'))}</small>
        ${style?'':`<label><input type="checkbox" name="export" checked> ${esc(t('export'))}</label>
        ${card.files.map((f,i)=>`<label><input type="checkbox" data-file="${i}"> ${esc(f.name)} · ${Math.ceil(f.size/1024)} KB ${f.current==null?'':esc(t(f.current?'current':'old'))}</label>`).join('')}
        <label><input type="checkbox" name="draft"> ${esc(t('draft'))}</label>`}
        ${button('confirm',0,style?'save':'confirm')}${style&&card.previous?button('remove'):''}${button('cancel')}</article>`;
      mood('waiting');target().scrollIntoView({block:'start'});
    }
    async function apply(remove){
      const text=target().querySelector('textarea').value;
      const payload={confirm:true,text,style:remove?'':text,files:[...target().querySelectorAll('[data-file]:checked')].map(n=>Number(n.dataset.file)),
        export:!!target().querySelector('[name=export]')?.checked,draft:!!target().querySelector('[name=draft]')?.checked};
      if(card.kind==='style'&&!remove&&!text.trim()){target().querySelector('textarea').focus();return;}
      if(card.kind==='handover'&&!payload.export&&!payload.draft){toast(t('choose'),'warn');return;}
      globalThis.turnAction?.(box,'executing');
      mood(payload.export?'packing':'working');
      const response=await fetch(url+'/'+card.token,{method:'POST',headers:{'Content-Type':'application/json','X-MailAI-Account':owner},body:JSON.stringify(payload)});
      if(!response.ok)throw new Error((await response.json()).detail);
      const file=payload.export?await response.blob():null;
      const draft=file?response.headers.get('X-Draft'):(await response.json()).draft;
      if(!current())return;
      if(file){
        const a=document.createElement('a');a.href=URL.createObjectURL(file);a.download='MailAI-handover.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      }
      if(card.kind==='style')data.profiles[index].style=payload.style;
      globalThis.turnAction?.(box,'applied',t('done'));
      target().innerHTML=`<article>✓ ${esc(t('done'))} ${draft?button('edit',draft):''}</article>`;
      if(draft)loadData({silent:true}).catch(()=>{});
      mood('celebrate');
    }
    box.oninput=e=>{
      if(e.target.name==='export'){
        target().querySelectorAll('[data-file]').forEach(n=>{n.disabled=!e.target.checked;if(n.disabled)n.checked=false;});
      }
      if(e.target.type==='search'){
        const select=box.querySelector('select');
        for(const opt of select.options)opt.hidden=!opt.text.toLowerCase().includes(e.target.value.toLowerCase());
      }
    };
    box.onchange=e=>{if(e.target.tagName==='SELECT'){index=Number(e.target.value);paint();}};
    box.onclick=async e=>{
      const btn=e.target.closest('[data-desk]');
      if(!btn||busy||!current())return;
      const k=btn.dataset.desk,id=Number(btn.dataset.num);
      busy=true;box.setAttribute('aria-busy','true');
      try{
        if(k==='refresh')return await load();
        if(k==='stat'){
          const group=box.querySelector('[data-group='+btn.dataset.num+']');group.open=true;group.scrollIntoView({block:'nearest'});return;
        }
        if(k==='mail')return await (id<0?window.mailaiRevealSentMessage(-id,owner):goToAssistantEmail(id));
        if(k==='calendar')return window.openCalendarTimeline();
        if(k==='todo')return openTodoCenter();
        if(k==='tasks')return document.getElementById('assistant-tasks').click();
        if(k==='prepare'||k==='style')return await propose(k==='prepare'?'handover':'style',id);
        if(k==='confirm'||k==='remove')return await apply(k==='remove');
        if(k==='edit'){
          const d=await api('/api/drafts/'+id,{accountId:owner});if(current())openCompose({...d,account_id:owner});return;
        }
        if(k==='check')return await window.mailaiReview.mount(btn.parentElement,owner,null,[id]);
        if(k==='follow'){
          const work=await post('/api/assistant/follow',{kind:'watch',email_id:id});
          if(current())window.mailaiFollow.card(btn.parentElement,work,owner,load);return;
        }
        if(k==='nudge'||k==='close'){
          const proposal=await post('/api/assistant/cases',{kind:k,id});
          if(current())window.mailaiCases.mount(btn.parentElement,owner,proposal.token);return;
        }
        if(k==='later')localStorage.setItem(key(),'1');
        if(k==='undo')localStorage.removeItem(key());
        if(['dashboard','profile','handover'].includes(k))mode=k;
        paint();
      }catch(err){globalThis.turnAction?.(box,'failed',mailaiSystemMessage(err.message));mood('warn');toast(mailaiSystemMessage(err.message),'error');}
      finally{busy=false;box.removeAttribute('aria-busy');}
    };
    box.textContent=t('working');
    load().catch(err=>{if(current())box.textContent=mailaiSystemMessage(err.message);});
  }
  const dailySeen=new Set();
  async function daily(){
    const owner=activeMailAccount()?.id,host=document.querySelector('#assistant-messages .assistant-welcome');
    if(!owner||!host||!document.body.classList.contains('assistant-visible'))return;
    const day=new Date().toLocaleDateString('sv-SE'),key=owner+'/'+day;
    if(dailySeen.has(key)||localStorage.getItem('mailai.desk.'+owner+'.'+day))return;
    dailySeen.add(key);
    try{
      const data=await api(url,{accountId:owner});
      if(owner!==activeMailAccount()?.id||!host.isConnected){dailySeen.delete(key);return;}
      if(!data.tasks.length&&!data.replies.length&&!data.meetings.length&&!data.items.some(r=>!r.closed))return;
      const hint=document.createElement('div');
      hint.className='organize-hint desk-hint';
      const parts=[];
      if(data.tasks.length)parts.push(`${t('due')} · ${data.tasks.length}`);
      if(data.replies.length)parts.push(`${t('reply')} · ${data.replies.length}`);
      const summaryText=parts.length?parts.join('　'):`${t('due')} · ${data.tasks.length}　${t('reply')} · ${data.replies.length}`;
      hint.innerHTML=`<strong>${esc(summaryText)}</strong><div class="assistant-action-buttons">${button('dashboard')}${button('later')}</div>`;
      hint.onclick=e=>{
        const k=e.target.closest('[data-desk]')?.dataset.desk;
        if(!k||activeMailAccount()?.id!==owner)return;
        if(k==='later')localStorage.setItem('mailai.desk.'+owner+'.'+data.today,'1');
        else document.querySelector('[data-secretary-view=briefing]').click();
        hint.remove();
      };
      if(window.mailaiReading&&!window.mailaiReading.hint('daily',hint)){dailySeen.delete(key);return;}
      const portrait=host.querySelector('.assistant-welcome-portrait');
      if(portrait)portrait.after(hint);
      else host.prepend(hint);
    }catch(_){dailySeen.delete(key);}
  }
  return {mount,daily};
})();
