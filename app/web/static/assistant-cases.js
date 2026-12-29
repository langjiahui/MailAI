/* Local action center. Every mutation is bound to a reviewed server proposal. */
window.mailaiCases=(()=>{
  const path='/api/assistant/cases';
  const t=k=>mailaiT('case.'+k)||MAILAI_UI_COPY['case.'+k]?.[0]||k;
  const btn=(k,id='',label=k)=>`<button type="button" data-case="${k}" data-key="${esc(String(id))}">${esc(t(label))}</button>`;
  const when=d=>esc((d||'').replace('T',' ').slice(0,16));
  const mood=k=>window.mailaiFollow?.mood(k);
  const source=r=>`<button type="button" class="case-source" data-case="source" data-key="${r.id}">${esc(r.subject)}</button>
    <small>${when(r.date)} · ${esc(t(r.reason))}</small><small>${esc(r.people.join(' · '))}</small>
    ${r.files.length?`<small>▤ ${esc(r.files.join(' · '))}</small>`:''}`;
  const proof=r=>r?`<blockquote>${source(r)}<p>${esc(r.excerpt)}</p></blockquote>`:'';
  const member=m=>`<div class="case-person" data-state="${m.done?'done':m.state}"><i>${m.done?xiaoyouIcon('check'):esc(m.addr[0].toUpperCase())}</i>
    <div><b>${esc(m.addr)}</b><small>${esc(t(m.done?'done':m.state))}</small></div>
    ${m.evidence?btn('source',m.evidence.id,'mail'):''}</div>`;
  const drafts=ids=>ids.map(id=>btn('draft',id)).join('');
  const choice=r=>`<div class="case-choice"><label><input type="checkbox" data-mail="${r.id}" ${r.reason==='similar'?'':'checked'}>
    <b>${esc(r.subject)}</b></label><small>${esc(t(r.reason))} · ${when(r.date)}</small>
    <small>${esc(r.people.join(', '))}</small><small>${esc(r.excerpt)}</small>${btn('source',r.id,'mail')}</div>`;
  function form(card){
    const k=card.kind;
    const editable=['create','team','promise','edit'].includes(k);
    const peers=k==='edit'?card.members.map(m=>m.addr):[...new Set(card.options?.filter(r=>r.reason!=='similar').flatMap(r=>r.people)||card.members?.map(m=>m.addr)||[])];
    return `<section class="case-proposal" data-kind="${k}">
      <strong>${esc(t(k))}</strong>
      ${editable?`<label>${esc(t('title'))}<input name="title" maxlength="160" value="${esc(card.title)}"></label>
      <label>${esc(t('deadline'))}<input type="datetime-local" name="deadline" value="${esc(card.deadline)}"></label>`:`<b>${esc(card.title)}</b>`}
      ${['create','team'].includes(k)?`<label><input type="checkbox" name="remind" ${card.remind?'checked':''}> ${esc(t('addTodo'))}</label>`:k==='edit'&&card.todo?`<small>${esc(t('editTodo'))}</small>`:''}
      ${k==='promise'?proof(card.options[0])+`<small>${esc(t('reminder'))}</small>`:card.options?`<small>${esc(t('choice'))}</small>
      <div class="case-choices">${card.options.map(choice).join('')}</div>`:''}
      ${editable&&k!=='promise'?`<label>${esc(t('members'))}<textarea name="people" rows="3">${esc(peers.join('\n'))}</textarea></label>
      <small>${esc(t('peopleHint'))}</small><label><input type="checkbox" name="files" ${card.files?'checked':''}> ${esc(t('files'))}</label>`:''}
      ${k==='review'?`<small>${esc(t('reviewHint'))}</small>${card.members.map(m=>`<label><input type="checkbox" data-person="${esc(m.addr)}" ${m.done?'checked':''}> ${esc(m.addr)} · ${esc(t(m.state))}</label>${proof(m.evidence)}`).join('')}`:''}
      ${card.report?`<small>${esc(t('reportHint'))}</small><textarea rows="9" maxlength="20000" name="report">${esc(card.report)}</textarea>`:''}
      ${card.drafts?`<small>${esc(t('draftHint'))}</small>${card.drafts.map((d,i)=>`<div><label><input type="checkbox" checked data-recipient="${i}"> ${esc(d.addr)}</label>
      <textarea rows="3" maxlength="4000" data-body="${i}">${esc(d.text)}</textarea></div>`).join('')}`:''}
      ${['close','reopen'].includes(k)?`<small>${esc(t(k+'Hint'))}</small>${proof(card.proof)}
      ${card.remaining?`<small>${esc(t('remaining'))} · ${card.remaining}</small>`:''}`:''}
      <div class="case-tools">${btn('submit')}${btn('later')}${btn('dismiss')}</div>
    </section>`;
  }
  function payload(root,card){
    const field=name=>root.querySelector('[name='+name+']');
    const checked=key=>[...root.querySelectorAll('[data-'+key+']:checked')].map(n=>n.dataset[key]);
    const args={decision:'confirm',title:field('title')?.value,report:field('report')?.value,deadline:field('deadline')?.value,files:!!field('files')?.checked,remind:!!field('remind')?.checked,
      ids:card.kind==='promise'?[card.options[0].id]:checked('mail').map(Number),
      people:field('people')?field('people').value.toLowerCase().split(/[\s,，;；]+/).filter(Boolean):checked('person')};
    if(card.drafts)args.drafts=checked('recipient').map(i=>({addr:card.drafts[i].addr,text:root.querySelector('[data-body="'+i+'"]').value}));
    return args;
  }
  function matter(r,expanded){
    const count=r.done.length,total=r.people.length;
    const track=total>0&&r.kind!=='promise';
    const lines=[...r.linked.map(m=>({date:m.date,body:source(m)})),...r.events.map(e=>({date:e.date,
      body:`<b>${esc(t(e.kind))}</b> ${when(e.date)} ${e.kind==='review'?e.count+'/'+e.total:''}${drafts(e.drafts)}${proof(e.proof)}`}))];
    const action=k=>btn(k,r.id);
    return `<details class="case-item" data-id="${r.id}" ${expanded?'open':''}>
      <summary><b>${esc(r.title)}</b><small>${esc(t(r.closed?'over':r.kind))} · ${when(r.deadline)}
      ${r.overdue?' · '+esc(t('due')):''}${r.proof?' · '+esc(t('proof')):''}</small></summary>
      ${r.missing?`<small>${esc(t('unavailable'))}</small>`:''}
      ${track?`<div class="case-meter">${esc(t('progress'))} · ${count} / ${total}<progress max="${total}" value="${count}"></progress></div>
      ${r.members.map(member).join('')}`:`<small>${esc(r.people.join(' · '))}</small>`}
      ${r.proof?proof(r.proof):''}
      <div class="case-tools">${r.closed?action('reopen'):`
       ${track?action('review'):''}${r.members.some(m=>!m.done&&['waiting','missing'].includes(m.state))?action('nudge'):''}
       ${action('handover')}${track?action('report'):''}${r.linked.some(m=>m.id>0&&m.files.length)?action('archive'):''}
       ${r.kind!=='promise'?action('edit')+(r.extra.length?action('link')+' '+r.extra.length:''):''}${action('close')}`}</div>
      <details open><summary>${esc(t('timeline'))} · ${lines.length}</summary><div class="case-line">${lines.sort((a,b)=>b.date.localeCompare(a.date)).map(l=>`<div>${l.body}</div>`).join('')}</div>
    </details></details>`;
  }
  function gather(root){
    if(matchMedia('(prefers-reduced-motion: reduce)').matches||document.body.classList.contains('companion-still'))return;
    const head=root.querySelector('header'),target=head.getBoundingClientRect();
    const nodes=[...root.querySelectorAll('.case-choice:has(input:checked),.case-proposal label:has(input:checked),.case-proposal blockquote')].slice(0,6);
    nodes.forEach((n,i)=>{
      const r=n.getBoundingClientRect(),chip=document.createElement('span');
      chip.className='case-flight';chip.setAttribute('aria-hidden','true');chip.textContent='✉';
      chip.style.zoom=String(1/(parseFloat(document.body.style.zoom)||1));
      document.body.append(chip);
      const pose=(x,y,s)=>'translate('+x+'px,'+y+'px) scale('+s+')';
      const a=chip.animate([{transform:pose(r.left,r.top,1)},{transform:pose(target.left+30,target.top,.25),opacity:0}],
        {duration:510,delay:i*55,easing:'cubic-bezier(.2,.7,.5,1)',fill:'both'});
      a.onfinish=a.oncancel=()=>chip.remove();
      setTimeout(()=>chip.remove(),1200);
    });
  }
  let pendingFocus=false,panelFocus=null;
  const mountedBoxes=new Set();
  function mount(host,owner,token,inPanel=false){
    const box=document.createElement('section');
    box.className='case-center';
    if(inPanel)host.after(box);else host.append(box);
    let data,card,section='queue',expanded=0,busy=false,receipt;
    const current=()=>box.isConnected&&activeMailAccount()?.id===owner;
    const post=(suffix,body)=>api(path+suffix,{method:'POST',accountId:owner,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    function paint(){
      const pending=data.cards.filter(c=>c.state==='pending');
      const later=data.cards.filter(c=>c.state==='later');
      const history=data.cards.filter(c=>!['pending','later'].includes(c.state));
      const plans=data.plans.filter(p=>['pending','failed','running'].includes(p.state));
      const automatic=data.items.filter(i=>!i.closed&&(i.proof||i.overdue||i.extra.length&&i.kind!=='promise'));
      const urgentCount=pending.length+data.suggestions.length;
      const optionalCount=(data.reviews||[]).length+data.work.length+plans.length+data.groups.length+automatic.length;
      const counts={queue:urgentCount+optionalCount,
        active:data.items.filter(i=>!i.closed).length,later:later.length,log:history.length};
      if(inPanel && host.parentElement?.matches('details.task-choices')){
        const group=host.parentElement;
        const attention=Boolean(urgentCount||card||pendingFocus);
        const total=counts.queue+counts.active+counts.later;
        host.textContent=mailaiText('事项与记录')+(total?' · '+total:'');
        if(attention&&!group.hasAttribute('data-urgent')){
          group.open=true;
          group.closest('.task-lib-body').querySelector('.task-lib-head').after(group);
        }
        group.toggleAttribute('data-urgent',attention);
      }
      const row=c=>`<article><b>${esc(c.title)}</b><small>${esc(t(c.kind))} · ${esc(t(c.state==='dismiss'?'dismissed':c.state))} · ${esc(new Date(c.updated*1000).toLocaleString())}</small>
      ${['later','pending'].includes(c.state)?btn('open',c.token)+(c.state==='pending'?btn('quickDismissCard',c.token,'dismiss'):''):drafts(c.result.drafts||[])}
      ${c.result.id?btn('show',c.result.id,'timeline'):''}</article>`;
      let content='';
      if(card)content=form(card);
      else if(section==='active')content=data.items.map(r=>matter(r,r.id===expanded)).join('');
      else if(section==='later')content=later.map(row).join('');
      else if(section==='log')content=history.map(row).join('')+btn('plans');
      else {
        const urgentHtml=pending.map(row).join('')+data.suggestions.map(r=>`<article><strong>${esc(t('newPromise'))}</strong>
          <p>${esc(r.title)}</p><small>${esc(r.people.join(' · '))} · ${when(r.date)}</small>${btn('promise',r.id,'open')}${btn('quickDismissPromise',r.id,'dismiss')}</article>`).join('');
        const optionalHtml=automatic.map(r=>`<article><b>${esc(r.title)}</b><small>${esc(t(r.proof?'proof':r.overdue?'due':'link'))}</small>${btn('show',r.id,'timeline')}</article>`).join('')+
          data.groups.map((g,i)=>`<article><small>${esc(t('suggest'))} · ${g.ids.length}</small><b>${esc(g.title)}</b>${btn('create',i)}${btn('team',i)}</article>`).join('')+
          (data.reviews||[]).map((r,i)=>`<article><b>${esc(r.title||'')}</b>${btn('quality',i,'open')}</article>`).join('')+
          data.work.map((w,i)=>`<article><b>${esc(w.subject||t('old'))}</b>${btn('work',i,'open')}</article>`).join('')+
          (plans.length?btn('plans')+' · '+plans.length:'');
        if(urgentHtml)content+=`<section class="case-group case-group-urgent"><div class="case-group-head"><h4>${esc(t('urgentGroup'))} · ${urgentCount}</h4><small>${esc(t('urgentHint'))}</small></div>${urgentHtml}</section>`;
        if(optionalHtml)content+=`<section class="case-group case-group-optional"><div class="case-group-head"><h4>${esc(t('optionalGroup'))} · ${optionalCount}</h4><small>${esc(t('optionalHint'))}</small></div>${optionalHtml}</section>`;
      }
      box.innerHTML=`<header><strong>${esc(t('center'))}</strong>${btn('refresh')}</header>
        <nav>${Object.entries(counts).map(([k,v])=>`<button type="button" data-case="tab" data-key="${k}" aria-pressed="${!card&&section===k}">${esc(t(k))}${v?' '+v:''}</button>`).join('')}</nav>
        ${receipt?`<div class="case-receipt" role="status">${xiaoyouIcon('complete')} ${esc(t(receipt.state==='dismiss'?'dismissed':receipt.state==='done'?'executed':receipt.state))} ${receipt.state==='done'?esc(t(receipt.kind))+' · ':''}${esc(receipt.title||'')}${drafts(receipt.drafts||[])}</div>`:''}
        <div class="case-content">${content||`<p>${esc(t(section==='queue'?'none':'empty'))}</p>`}</div>
        <small>${esc(t('prompt'))}</small><small>${esc(t('scope'))}</small><div role="status" class="case-note"></div>`;
    }
    async function load({silent=false}={}){
      const scrollHost=silent?box.closest('#task-library,#assistant-messages'):null;
      const savedScroll=scrollHost?scrollHost.scrollTop:0;
      data=await api(path,{accountId:owner});
      if(!current())return;
      if(token){
        const match=data.cards.find(c=>c.token===token);
        if(match&&['pending','later'].includes(match.state)){card=match;mood('waiting');}
        else section='log';
        token=null;
      }
      paint();
      if(card)markPlanRows(card.options?.map(r=>r.id)||[],owner);
      if(silent&&scrollHost)requestAnimationFrame(()=>{scrollHost.scrollTop=savedScroll;});
      if(!silent)updateBadge(owner);
      if(!silent&&inPanel&&pendingFocus){
        pendingFocus=false;
        requestAnimationFrame(()=>{
          const target=box.querySelector('.case-group-urgent')||box;
          const behavior=matchMedia('(prefers-reduced-motion: reduce)').matches||document.body.classList.contains('companion-still')?'instant':'smooth';
          target.scrollIntoView({block:'start',behavior});
        });
      }
    }
    const instance={
      box,owner,
      refreshIfIdle(){
        if(!current()||busy||card)return;
        void load({silent:true}).catch(()=>{});
      },
    };
    mountedBoxes.add(instance);
    if(inPanel){
      panelFocus=()=>{
        if(!current())return false;
        if(host.parentElement?.matches('details.task-choices'))host.parentElement.open=true;
        section='queue';card=null;pendingFocus=true;
        void load();
        return true;
      };
    }
    function reveal(){
      if(!current())return;
      const target=box.querySelector('.case-receipt,.case-proposal,.case-item[open]')||box;
      target.scrollIntoView({block:'start',behavior:'instant'});
      box.dispatchEvent(new CustomEvent('mailai-case-reveal',{bubbles:true}));
    }
    box.onchange=e=>{
      if(!e.target.matches('[data-mail]')||!card)return;
      const area=box.querySelector('[name=people]');
      if(!area||area.dataset.edited||card.kind==='edit')return;
      const checked=[...box.querySelectorAll('[data-mail]:checked')].map(n=>Number(n.dataset.mail));
      area.value=[...new Set(card.options.filter(r=>checked.includes(r.id)).flatMap(r=>r.people))].join('\n');
    };
    box.oninput=e=>{if(e.target.matches('[name=people]'))e.target.dataset.edited='1';};
    box.onclick=async e=>{
      const b=e.target.closest('[data-case]');
      if(!b||busy||!current())return;
      const k=b.dataset.case,key=b.dataset.key;
      busy=true;box.setAttribute('aria-busy','true');
      try{
        receipt=null;
        if(k==='source')return await (Number(key)<0?window.mailaiRevealSentMessage(-Number(key),owner):goToAssistantEmail(Number(key)));
        if(k==='draft'){
          const draft=await api('/api/drafts/'+key,{accountId:owner});
          if(current())openCompose({...draft,account_id:owner,id:draft.id});
          return;
        }
        if(k==='handover'){
          const item=b.closest('.case-item');
          item.querySelector('.desk')?.remove();
          window.mailaiDesk.mount(item,owner,{mode:'handover',id:Number(key)});
          return;
        }
        if(k==='archive'){
          const fileCard=await post('/'+key+'/attachments',{});
          if(!current())return;
          const container=b.closest('.case-item');
          container.querySelector('.follow-card')?.remove();
          const node=window.mailaiFollow.card(container,fileCard,owner);
          node.scrollIntoView({block:'start'});
          return;
        }
        if(k==='quality'){await window.mailaiReview.mount(b.parentElement,owner,data.reviews[key].token);b.remove();return;}
        if(k==='work'){window.mailaiFollow.card(b.parentElement,data.work[key],owner,load);b.remove();return;}
        if(k==='plans'){await showMailPlans(box.querySelector('.case-content'),owner,load);return;}
        if(k==='tab'||k==='refresh'||k==='show'){
          section=k==='tab'?key:k==='show'?'active':section;
          expanded=k==='show'?Number(key):0;card=null;await load();
        }else if(k==='open'){card=data.cards.find(c=>c.token===key);paint();mood('waiting');}
        else if(k==='quickDismissCard'||k==='quickDismissPromise'){
          box.querySelector('.case-note').textContent=t('busy');
          receipt=k==='quickDismissCard'
            ?await post('/'+key,{decision:'dismiss'})
            :await post('',{kind:'promise',ids:[Number(key)],decision:'dismiss'});
          if(!current())return;
          mood('reset');section='queue';card=null;await load();
          window.mailaiTasksChanged?.(owner,{keepView:true});
        }
        else if(['submit','later','dismiss'].includes(k)){
          const args=k==='submit'?payload(box,card):{decision:k};
          box.querySelector('.case-note').textContent=t('busy');mood('working');
          globalThis.turnAction?.(box,'executing');
          receipt=await post('/'+card.token,args);
          receipt.kind=card.kind;
          if(!current())return;
          globalThis.turnAction?.(box,k==='submit'?'applied':k==='later'?'proposal':'cancelled');
          if(k==='submit'){gather(box);mood('done');section='active';expanded=receipt.id;}
          else{mood('reset');section=k==='later'?'later':'queue';}
          card=null;await load();
          if(receipt?.id&&current())loadData({silent:true}).catch(()=>{});
        }else{
          const args=k==='retry'?{kind:card.kind,id:card.id,ids:card.options?.filter(r=>r.reason==='selected').map(r=>r.id)}:{kind:k,id:Number(key)};
          if(k==='promise')args.ids=[Number(key)];
          if(['team','create'].includes(k))args.ids=data.groups[key].ids;
          card=await post('',args);
          if(card.options&&current())markPlanRows(card.options.map(r=>r.id),owner);
          if(!current())return;
          paint();mood(k==='nudge'||k==='report'?'writing':k==='link'?'linking':'waiting');
        }
        requestAnimationFrame(reveal);
      }catch(err){
        if(!current())return;
        globalThis.turnAction?.(box,'failed');
        mood('warn');
        const note=box.querySelector('.case-note');
        if(note){
          note.textContent=mailaiSystemMessage(err.message);
          if(card&&k==='submit')note.insertAdjacentHTML('beforeend',btn('retry',card.id||'', 'check'));
        }
        toast(mailaiSystemMessage(err.message),'error');
      }finally{busy=false;box.removeAttribute('aria-busy');}
    };
    load().then(()=>{if(!inPanel&&card)requestAnimationFrame(reveal);}).catch(err=>{if(current())box.textContent=mailaiSystemMessage(err.message);});
  }
  const seen=new Set();
  let epoch=0;
  async function updateBadge(owner=activeMailAccount()?.id){
    if(!owner||document.hidden)return;
    const ticket=++epoch;
    const avatar=document.querySelector('.assistant-head .assistant-mini');
    if(!avatar)return;
    if(avatar.dataset.caseOwner!==owner){
      avatar.parentElement.querySelector('.case-badge')?.remove();
      avatar.dataset.caseOwner=owner;
    }
    try{
      const data=await api(path+'/signals',{accountId:owner});
      if(ticket!==epoch||owner!==activeMailAccount()?.id)return;
      avatar.parentElement.querySelector('.case-badge')?.remove();
      if(data.count){
        const badge=document.createElement('button');
        badge.className='case-badge';badge.type='button';badge.textContent=data.count>99?'99+':data.count;
        badge.title=t('badge');badge.setAttribute('aria-label',t('badge')+' '+data.count);
        badge.onclick=e=>{
          e.stopPropagation();
          pendingFocus=true;
          const tab=document.getElementById('assistant-tasks');
          if(tab?.getAttribute('aria-pressed')==='true'&&panelFocus?.())return;
          tab?.click();
        };
        avatar.after(badge);
      }
      for(const d of data.due){
        const key=owner+'/'+d.id+'/'+d.remind_at;
        if(!seen.has(key)){seen.add(key);toast(t('due')+' · '+d.title);mood('warn');break;}
      }
      if(data.promises.length){
        const key=owner+'/sent/'+data.promises[0];
        if(!seen.has(key)){
          seen.add(key);
          if(!document.body.classList.contains('assistant-visible')&&!document.querySelector('.case-center .case-proposal,.case-center .case-receipt')){
            toast(t('alert'));mood('waiting');
          }
        }
      }
    }catch(_){/* The next check recovers after reconnecting. */}
  }
  function onTasksChanged(owner=activeMailAccount()?.id,{keepView=false}={}){
    if(!owner||owner!==activeMailAccount()?.id)return;
    void updateBadge(owner);
    for(const inst of mountedBoxes){
      if(!inst.box.isConnected){mountedBoxes.delete(inst);continue;}
      if(!keepView&&inst.owner===owner)inst.refreshIfIdle();
    }
  }
  setInterval(()=>updateBadge(),60000);
  return {mount,updateBadge,onTasksChanged};
})();
