/* Account-bound, preview-first batch cards. No write is triggered by expanding a group. */
const organizeBase='/api/assistant/organize';
function organizePost(owner,body,token=''){
  if(!owner||activeMailAccount()?.id!==owner)throw new Error(mailaiText('邮箱账号已切换，请重新开始。'));
  return api(organizeBase+(token?'/'+token:''),{method:'POST',accountId:owner,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
const orgButton=(key,attr='')=>`<button type="button" data-org="${key}" ${attr}>${esc(planText(key))}</button>`;

function organizeMotionOk(){
  return !document.body.classList.contains('companion-still')
    && !matchMedia('(prefers-reduced-motion: reduce)').matches
    && document.documentElement.dataset.perfTier !== 'low'
    && !document.documentElement.classList.contains('windows-performance');
}
function glideWelcomeBird(welcome, mutate, greet = false){
  const portrait = welcome?.querySelector('.assistant-welcome-portrait');
  const before = portrait ? portrait.getBoundingClientRect() : null;
  mutate();
  if (!portrait || !before || !portrait.isConnected || !portrait.animate || !organizeMotionOk()) return;
  const after = portrait.getBoundingClientRect();
  const dx = before.left - after.left;
  const dy = before.top - after.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !greet) return;
  const frames = greet
    ? [
        { transform: `translate3d(${dx}px, ${dy}px, 0) rotate(0deg)` },
        { transform: `translate3d(${dx * 0.25}px, ${dy * 0.25 - 7}px, 0) rotate(-4deg)`, offset: 0.45 },
        { transform: 'translate3d(0, 0, 0) rotate(0deg)' },
      ]
    : [
        { transform: `translate3d(${dx}px, ${dy}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ];
  portrait.animate(frames, { duration: greet ? 440 : 320, easing: 'cubic-bezier(.22, 1, .36, 1)' });
}
async function dismissSpeechHint(box){
  const welcome = box.closest('.assistant-welcome');
  if (box.animate && organizeMotionOk()) {
    const exit = box.animate(
      [
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        { opacity: 0, transform: 'translate3d(-10px, 4px, 0) scale(.94)' },
      ],
      { duration: 190, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }
    );
    await exit.finished.catch(() => {});
  }
  glideWelcomeBird(welcome, () => box.remove(), false);
}

async function openOrganization(host,owner,body){
  const {plan}=await organizePost(owner,body);
  if(!host.isConnected||activeMailAccount()?.id!==owner)return;
  if(!plan){toast(planText('noCandidates'),'info');return;}
  const welcome=host.closest('#assistant-messages .assistant-welcome');
  const box=document.createElement('div');
  if(welcome){
    const messages=document.getElementById('assistant-messages');
    box.className='assistant-message assistant assistant-organize-turn is-speech-turn';
    if(window.mailaiCompanionArt){
      const avatar=document.createElement('div');
      avatar.className='assistant-organize-avatar companion-avatar';
      avatar.setAttribute('aria-hidden','true');
      avatar.innerHTML=window.mailaiCompanionArt;
      box.append(avatar);
    }
    const slot=document.createElement('div');
    slot.className='assistant-organize-speech-slot';
    box.append(slot);
    welcome.remove();
    messages.append(box);
    renderMailPlan(slot,plan,owner);
    document.dispatchEvent(new Event('mailai:assistant-portrait'));
  }else{
    host.after(box);
    renderMailPlan(box,plan,owner);
  }
  const scroll=box.closest('#outcome-library,#assistant-messages');
  if(scroll)scroll.scrollTop+=box.getBoundingClientRect().top-scroll.getBoundingClientRect().top-12;
  return true;
}

function wireOrganizeTools(body,owner,muted,load){
  const tools=body.querySelector('.organize-tools');
  for(const btn of body.querySelectorAll('[data-organize-all],[data-historical],[data-organize-pref]')){
    btn.onclick=async()=>{
      btn.disabled=true;
      try{
        if(btn.hasAttribute('data-organize-pref')){
          await organizePost(owner,{mode:muted?'resume':'mute'});
          await load();
        }else{
          await openOrganization(tools,owner,btn.dataset.historical?{mode:'rule',id:Number(btn.dataset.historical)}:{mode:'all'});
        }
      }catch(e){toast(mailaiSystemMessage(e.message),'error');}
      finally{btn.disabled=false;}
    };
  }
}

const organizeSeen=new Map();
window.mailaiOrganizeHint=async()=>{
  const host=document.querySelector('#assistant-messages .assistant-welcome');
  const owner=activeMailAccount()?.id;
  if(!host||host.classList.contains('assistant-conversation-guide')||!owner||!document.body.classList.contains('assistant-visible')||host.querySelector('.organize-hint:not(.desk-hint)')||
    (organizeSeen.get(owner)||0)>Date.now())return;
  organizeSeen.set(owner,Date.now()+60000);
  try{
    const hint=await api(organizeBase+'/suggestion',{accountId:owner});
    if(!hint.kind||!host.isConnected||activeMailAccount()?.id!==owner)return;
    organizeSeen.set(owner,Date.now()+86400000);
    const box=document.createElement('details');
    box.className='organize-hint';
    box.innerHTML=`<summary><strong>${esc(planText(hint.kind==='rule'?'ruleHint':'noticeHint'))}</strong></summary>
      <p>${esc(hint.sender)} · ${esc(planText('month'))} ${Number(hint.count)} ${esc(planText('messages'))}
      ${hint.target?' → '+esc(hint.target):''}</p>
      <div class="assistant-action-buttons">${orgButton('suggest')}${orgButton('later')}${orgButton('mute')}</div>`;
    if(window.mailaiReading&&!window.mailaiReading.hint('organize',box)){organizeSeen.delete(owner);return;}
    const portrait=host.querySelector('.assistant-welcome-portrait');
    glideWelcomeBird(host, () => {
      if(host.classList.contains('assistant-conversation-guide'))return;
      if(portrait)portrait.after(box);
      else host.prepend(box);
    }, true);
    box.onclick=async e=>{
      const mode=e.target.closest('[data-org]')?.dataset.org;
      if(!mode||box.inert)return;
      box.inert=true;
      try{
        if(mode==='suggest'){
          const opened=await openOrganization(box,owner,{mode,hint});
          if(box.isConnected){
            if(opened)box.remove();
            else await dismissSpeechHint(box);
          }
        }else{
          await organizePost(owner,{mode});
          await dismissSpeechHint(box);
        }
      }catch(error){box.inert=false;toast(mailaiSystemMessage(error.message),'error');}
    };
  }catch(_){organizeSeen.delete(owner);}
};

function gatherMailGroups(card,owner,groups,reverse=false){
  if(!card.isConnected||document.hidden||activeMailAccount()?.id!==owner||
     !card.animate||(document.body.classList.contains('companion-still') || matchMedia('(prefers-reduced-motion: reduce)').matches))return;
  const center=el=>{
    if(!el)return null;
    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    return r.width&&r.height&&el.contains(document.elementFromPoint(x,y))?{x,y}:null;
  };
  const rows=[...document.querySelectorAll('#email-list .email-item')].filter(el=>!el.dataset.accountId||el.dataset.accountId===owner);
  groups.slice(0,6).forEach((group,index)=>{
    const receipt=card.querySelector(`[data-group="${group.key}"] summary`);
    const hub=center(receipt)||center(card.querySelector('.plan-head'))||center(card);
    if(!hub)return;
    const ids=new Set(group.items.map(r=>r.id));
    const origins=rows.filter(el=>ids.has(Number(el.dataset.id))).map(center).filter(Boolean);
    const folder=group.op==='move'&&[...document.querySelectorAll('[data-server-folder]')].find(el=>el.dataset.serverFolder===group.target&&center(el));
    const end=center(folder||null)||hub;
    for(let i=0;i<Math.min(3,group.items.length);i++){
      const start=origins[i]||{x:hub.x-60+i*45,y:hub.y+48};
      const envelope=document.createElement('span');
      envelope.className='organize-flight';
      envelope.style.zoom=String(1/(parseFloat(document.body.style.zoom)||1));
      envelope.setAttribute('aria-hidden','true');
      envelope.style.setProperty('--pile-color',['#147cba','#33826a','#8361ba','#ac7024'][index%4]);
      document.body.append(envelope);
      const at=(pt,dx,dy,rot,scale)=>`translate3d(${pt.x+dx-14}px,${pt.y+dy-10}px,0) rotate(${rot}deg) scale(${scale})`;
      const frames=[
        {transform:at(start,0,0,0,.6),opacity:0},
        {transform:at(start,0,-14,-12,1),opacity:1,offset:.15},
        {transform:at(hub,i*4,-12-i*4,i*5-6,1),opacity:1,offset:.55},
        {transform:at(hub,i*4,-12-i*4,i*5-6,1),opacity:1,offset:.68},
        {transform:at(end,0,0,0,.35),opacity:0}
      ];
      const flight=envelope.animate(frames,{duration:440,delay:Math.min(240,index*55+i*30),fill:'both',direction:reverse?'reverse':'normal',easing:'ease-in-out'});
      flight.onfinish=flight.oncancel=()=>envelope.remove();
      setTimeout(()=>envelope.remove(),1600);
    }
  });
}

function renderOrganizer(host,initial,owner,history){
  const card=document.createElement('section');
  card.className='assistant-action-card assistant-feedback mail-plan organizer';
  host.append(card);
  let plan=initial, busy=false;
  const current=()=>card.isConnected&&activeMailAccount()?.id===owner;
  const groupNode=g=>card.querySelector(`[data-group="${g.key}"]`).parentElement;
  const selected=g=>[...groupNode(g).querySelectorAll('[data-pick]:checked:not(:disabled)')].map(n=>Number(n.value));
  const selection=()=>plan.groups.map(g=>{
    const node=groupNode(g);
    return {key:g.key,ids:selected(g),op:node.querySelector('select').value,target:node.querySelector('[data-target]').value.trim()};
  }).filter(g=>g.ids.length&&g.op!=='keep');
  const changed=new Set();
  function update(){
    const groups=selection();
    const count=groups.reduce((n,g)=>n+g.ids.length,0);
    card.querySelector('[data-org-count]').textContent=count+' / '+plan.count;
    card.querySelector('[data-action-confirm]').textContent=runCopy('approve')+' '+count+' '+runCopy('affected');
    card.querySelector('[data-action-confirm]').disabled=!count||groups.some(g=>g.op==='move'&&!g.target);
    for(const g of plan.groups){
      const node=groupNode(g), toggle=node.querySelector('[data-all]');
      const total=node.querySelectorAll('[data-pick]:not(:disabled)').length,n=selected(g).length;
      toggle.checked=n>0&&n===total;
      toggle.indeterminate=n>0&&n<total;
      toggle.disabled=!total;
      node.querySelector('[data-n]').textContent=n+' / '+g.items.length;
    }
  }
  function choose(g){
    const node=groupNode(g), op=node.querySelector('select').value;
    node.querySelector('[data-target]').hidden=op!=='move';
    node.querySelectorAll('[data-pick]').forEach((input,i)=>{
      input.disabled=changed.has(Number(input.value))||op==='keep'||(op==='read'&&g.items[i].read);
      input.checked=!input.disabled;
    });
  }
  function paint(){
    const expired=Date.now()/1000-plan.created>86400;
    const pending=plan.state==='pending'&&!expired;
    const failed=plan.state==='failed'&&!expired;
    const items=plan.groups.flatMap(g=>g.items);
    const done=items.filter(i=>i.state==='done').length;
    const listId='org-'+plan.token;
    const folders=mailboxFoldersAccountId===owner?mailboxFolders.filter(f=>f.selectable!==false&&
      !['inbox','sent','trash','spam','draft','quarantine','all'].includes(f.role)&&
      !(f.flags||[]).some(flag=>/inbox|sent|draft|junk|trash|quarantine|noselect/i.test(flag))):[];
    card.dataset.state=plan.state;
    card.innerHTML=`<div class="plan-head"><b>${esc(planText('organize'))} · ${plan.groups.length} ${esc(planText('groups'))}</b>
      <small>${esc(failed&&done?turnFlowText('partial'):planText(expired&&['pending','failed'].includes(plan.state)?'expired':plan.state))}</small></div>
      <div class="organize-scope">${esc(planText('scope'))} <b data-org-count>${done} / ${items.length}</b></div>
      ${pending?`<datalist id="${listId}">${folders.map(f=>`<option value="${esc(f.name)}"></option>`).join('')}</datalist>`:''}
      ${plan.groups.map((g,index)=>{
        const suggested=folders.find(f=>f.name===g.label);
        const op=g.target||suggested?'move':g.op;
        const completed=g.items.filter(i=>i.state==='done').length;
        return `<div class="organize-group"><details data-group="${g.key}" ${plan.state==='failed'&&completed<g.items.length?'open':''}>
          <summary><i style="--category:${index%4}"></i><strong>${esc(g.label)}</strong>
            <span data-n>${completed} / ${g.items.length}</span></summary>
          ${pending?`<label class="organize-all"><input type="checkbox" data-all>${esc(planText('selectGroup'))}</label>`:''}
          <div class="organize-rows">${g.items.map(item=>`<label>
            ${pending?`<input type="checkbox" data-pick value="${item.id}">`:`<small>${esc(planText(item.state||'skipped'))}</small>`}
            <span><b>${esc(item.subject||'—')}</b><small>${esc((item.date||'').slice(0,10))} · ${esc(item.sender||'')}</small>
            <small>${esc(item.error||item.reason)}${item.read?' · '+esc(planText('alreadyRead')):''}</small></span></label>`).join('')}</div>
          </details>
          <div class="organize-choice" data-options="${g.key}">${pending?`<select aria-label="${esc(g.label)}">${['keep','read','star','move'].map(k=>`<option value="${k}" ${op===k?'selected':''}>${esc(planText(k))}</option>`).join('')}</select>
            <input type="text" data-target list="${listId}" maxlength="255" aria-label="${esc(planText('folder'))}" placeholder="${esc(planText('folder'))}" value="${esc(g.target||suggested?.name||'')}">`:
          `<span>${esc(planText(g.op))} ${esc(g.target)}</span>${(g.undos||[]).map(u=>u.used?esc(planText('undone'))+(u.failed?' · '+esc(planText('failed'))+' '+u.failed:''):
            u.expires*1000>Date.now()?`<button type="button" data-undo="${esc(u.token)}">${esc(planText('undoBatch'))} · ${u.count}</button>`:'').join('')}`}</div></div>`;
      }).join('')}
      <div class="plan-note" role="status"></div>
      <div class="assistant-action-buttons">${plan.more?orgButton('nextBatch'):''}
      ${pending?orgButton('preview')+orgButton('confirm','data-action-confirm'):failed?orgButton('retry','data-action-confirm'):''}
      ${pending||failed?orgButton('cancel'):''}</div>`;
    for(const g of plan.groups){
      const node=groupNode(g).querySelector('details');
      const options=groupNode(g).querySelector('.organize-choice');
      if(pending){
        options.querySelector('select').onchange=()=>{choose(g);update();};
        node.querySelector('[data-all]').onchange=e=>{
          node.querySelectorAll('[data-pick]:not(:disabled)').forEach(input=>input.checked=e.target.checked);
          update();
        };
        choose(g);
      }
      node.ontoggle=()=>{if(node.open&&pending)markPlanRows(selected(g),owner);};
    }
    card.oninput=pending?e=>{if(!e.target.matches('select'))update();}:null;
    if(pending)update();
    if(expired&&['pending','failed'].includes(plan.state))offerFreshPlan(card,plan,owner);
    foldPlan(card,plan);
  }
  card.onclick=async event=>{
    const btn=event.target.closest('button');
    if(!btn||busy||!current())return;
    const key=btn.dataset.org;
    if(key==='preview'){
      const selected=selection();
      for(const g of plan.groups)groupNode(g).querySelector('details').open=selected.some(s=>s.key===g.key);
      markPlanRows(selected.flatMap(g=>g.ids),owner,true);
      return;
    }
    try{
      busy=true;
      if(key==='nextBatch'){
        if(await openOrganization(card,owner,{mode:'next',token:plan.token}))btn.remove();
        return;
      }
      if(btn.dataset.undo){
        const g=plan.groups.find(g=>g.undos?.some(u=>u.token===btn.dataset.undo));
        if(!g||!confirm([planText('confirmBatchUndo'),g.label,planText(g.op),g.target,btn.innerText].filter(Boolean).join(' · ')))return;
      }
      const payload=btn.dataset.undo?{undo:btn.dataset.undo}:key==='cancel'?{cancel:true}:key==='retry'?{retry:true}:{selected:selection()};
      if(!payload.undo && !payload.cancel){
        const check=await planRequest(owner,'/'+plan.token+'/check');
        if(!current())return;
        if(check.stale){offerFreshPlan(card,plan,owner);return;}
        const ids=payload.selected?.flatMap(g=>g.ids);
        const conflicts=check.changed.filter(id=>!ids||ids.includes(id));
        if(conflicts.length){
          if(!ids){offerFreshPlan(card,plan,owner);return;}
          for(const id of conflicts){
            changed.add(id);
            const box=card.querySelector('[data-pick="'+id+'"]');
            if(box){box.checked=false;box.disabled=true;box.closest('label').title=runCopy('stale');}
          }
          update();
          card.querySelector('.plan-note').textContent=conflicts.length+' '+runCopy('affected')+' · '+runCopy('stale');
          return;
        }
        if(ids && JSON.stringify(selection())!==JSON.stringify(payload.selected))return;
      }
      globalThis.mailaiFollow?.mood('working');
      card.setAttribute('aria-busy','true');
      card.querySelector('.plan-note').textContent=planText('progress');
      card.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);
      globalThis.turnAction?.(card,'executing');
      if (key!=='cancel' && !btn.dataset.undo) window.mailaiLifecycle?.watch(card,owner,plan.token);
      const previous=plan;
      plan=await organizePost(owner,payload,plan.token);
      if(!current())return;
      if(btn.dataset.undo)globalThis.turnAction?.(card,plan.groups.some(g=>g.undos?.some(u=>u.token===btn.dataset.undo&&u.failed))?'partial':'applied');
      else window.mailaiLifecycle?.receipt(card,plan);
      paint();
      if(key==='cancel')return;
      const prior=new Set(previous.groups.flatMap(g=>g.items.filter(i=>i.state==='done').map(i=>i.id)));
      const affected=plan.groups.map(g=>({...g,items:g.items.filter(i=>payload.undo?g.undos?.some(u=>u.token===payload.undo&&u.restored?.includes(i.id)):i.state==='done'&&!prior.has(i.id))})).filter(g=>g.items.length);
      if(!affected.length)return;
      try{gatherMailGroups(card,owner,affected,!!payload.undo);}catch(e){console.debug(e);}
      if(affected.some(g=>g.op==='move'&&g.items.some(i=>i.id===selectedEmailId))&&(!selectedEmailAccountId||selectedEmailAccountId===owner))resetReadingPane();
      await window.mailaiLifecycle.mailbox(owner);
    }catch(e){
      if (current() && card.dataset.turnBusy && !btn.dataset.undo && (!e.status || e.status>=500 || e.status===409)) {
        window.mailaiLifecycle.recover(card,owner,plan.token,value=>{plan=value;paint();});
        return;
      }
      globalThis.turnAction?.(card,'failed',mailaiSystemMessage(e.message));
      if(current())globalThis.mailaiFollow?.mood('warn');
      if(current()){paint();card.querySelector('.plan-note').textContent=mailaiSystemMessage(e.message);}
    }finally{busy=false;card.removeAttribute('aria-busy');}
  };
  paint();
}
