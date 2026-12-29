/* Single and combined mail actions share one account-bound receipt. */
const planText = key => mailaiT('plan.' + key) || MAILAI_UI_COPY['plan.' + key][0];
const planBase = '/api/assistant/mail-plans';
function planRequest(owner, suffix, body) {
  if (!owner || activeMailAccount()?.id !== owner) throw new Error(mailaiText('邮箱账号已切换，请重新开始。'));
  return api(planBase + suffix, {accountId:owner, ...(body ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  } : {})});
}

function markPlanRows(ids, owner, focus=false) {
  const list = document.getElementById('email-list');
  if (!list || activeMailAccount()?.id !== owner) return;
  const selected = new Set(ids);
  let first;
  for (const row of list.querySelectorAll('.email-item')) {
    const matches = selected.has(Number(row.dataset.id)) && (!row.dataset.accountId || row.dataset.accountId===owner);
    if (matches) first ||= row;
    if (!matches && !focus) continue;
    row.getAnimations().filter(a=>a.id==='plan-focus').forEach(a=>a.cancel());
    if ((document.body.classList.contains('companion-still') || matchMedia('(prefers-reduced-motion: reduce)').matches)) continue;
    row.animate(matches ? [{boxShadow:'inset 4px 0 #2589d3',backgroundColor:'rgba(48,153,225,.17)',offset:0},
      {boxShadow:'inset 4px 0 #2589d3',backgroundColor:'rgba(48,153,225,.13)',offset:.65},{}] :
      [{opacity:.52},{opacity:.52,offset:.6},{}], {duration:focus?1600:850,id:'plan-focus'});
  }
  if (focus && first) {
    const row=first.getBoundingClientRect(), view=list.getBoundingClientRect();
    if(row.top<view.top)list.scrollTop+=row.top-view.top;
    else if(row.bottom>view.bottom)list.scrollTop+=row.bottom-view.bottom;
  }
}

function runCopy(key) {return mailaiT('runs.'+key)||MAILAI_UI_COPY['runs.'+key][0];}
function offerFreshPlan(card,plan,owner){
  const note=card.querySelector('.plan-note');
  note.textContent=runCopy('stale');
  const button=document.createElement('button');
  button.type='button';button.textContent=runCopy('renew');
  button.onclick=event=>{
    event.stopPropagation();
    if(activeMailAccount()?.id!==owner||assistantController)return;
    const question=card.closest('.assistant-message')?.previousElementSibling?.querySelector('.assistant-bubble')?.textContent;
    card.closest('dialog')?.close();
    if(question)askAssistant(question,plan.batch?[...new Set(plan.groups.flatMap(g=>g.items.map(i=>i.id)))]:[plan.email_id]);
    else if(plan.batch)openOrganization(card,owner,{mode:'all'});
    else goToAssistantEmail(plan.email_id);
  };
  note.append(button);
  card.querySelectorAll('[data-action-confirm]').forEach(b=>b.disabled=true);
}
function foldPlan(card,plan) {
  if(!['done','cancelled'].includes(plan.state))return;
  const details=document.createElement('details');
  details.className='plan-record';
  const summary=document.createElement('summary');
  const items=plan.batch?plan.groups.flatMap(g=>g.items):plan.steps.filter(s=>s.state==='done');
  const label=plan.batch?items.length+' '+runCopy('affected'):items.map(s=>s.label).join(' · ');
  summary.textContent=planText(plan.state)+(plan.state==='done'?' · '+label:'');
  const buttons=card.querySelector('.assistant-action-buttons');
  details.append(summary,...[...card.children].filter(el=>el!==buttons));
  card.prepend(details);
}
function renderMailPlan(host, initial, owner, history=false) {
  if(initial.batch)return renderOrganizer(host,initial,owner,history);
  const card=document.createElement('section');
  card.className='assistant-action-card assistant-feedback mail-plan';
  host.append(card);
  const current=()=>card.isConnected && activeMailAccount()?.id===owner;
  const button=(key, attr='')=>`<button type="button" data-plan="${key}" ${attr}>${esc(planText(key))}</button>`;
  const send=(payload)=>planRequest(owner,'/'+plan.token,payload);
  let plan=initial, busy=false, revision=0;
  function paint(){
    const pending=plan.state==='pending', failed=plan.state==='failed';
    const expired=(pending||failed)&&Date.now()/1000-plan.created>86400;
    const hasRule=plan.steps.some(s=>s.op==='rule');
    const trust=plan.sender && plan.steps.some(s=>s.op==='fp');
    const steps=plan.steps.filter(s=>s.state!=='skipped');
    const canAct=(pending||failed)&&!expired;
    const done=steps.filter(s=>s.state==='done').length;
    const status=failed && done && !expired ? turnFlowText('partial')+' · '+done+'/'+steps.length : planText(expired?'expired':plan.state);
    const meta=[plan.sender||plan.snapshot.from_addr,plan.snapshot.folder,history&&new Date(plan.created*1000).toLocaleString()];
    card.dataset.state=plan.state;
    card.innerHTML=`<div class="plan-head"><b>${esc(plan.subject)}</b><small role="status">${esc(status)}</small></div>
      <div class="plan-meta">${esc(meta.filter(Boolean).join(' · '))}</div>
      <div class="plan-steps">${steps.map(s=>`<label class="plan-step" data-step="${esc(s.op)}">
        ${pending && !expired ? `<input autocomplete="off" type="checkbox" value="${esc(s.op)}" ${s.checked?'checked':''}>` :
          s.state==='done' ? assistantReceiptIcon(s.op==='rule'?'rule':s.op) : `<small>${esc(planText(s.state))}</small>`}
        <span>${esc(s.label)}${s.op==='rule' && plan.related>=2?`<small class="plan-suggestion">${esc(planText('related'))} · ${Number(plan.related)}</small>`:''}${s.target?' → <strong>'+esc(s.target)+'</strong>':''}</span></label>
        ${s.op==='rule'?`<div class="plan-rule" ${pending?'hidden':''}><small>${esc(planText('future'))}</small>
          ${pending?`<input type="text" maxlength="100" aria-label="${esc(planText('keyword'))}" placeholder="${esc(planText('keyword'))}">`:plan.keyword?'<div>'+esc(planText('condition'))+' · '+esc(plan.keyword)+'</div>':''}</div>`:''}`).join('')}</div>
      ${trust && pending && !expired?`<label class="plan-trust"><input type="checkbox" autocomplete="off" data-trust-sender>${esc(planText('trust'))}</label>`:''}
      ${plan.trust && steps.some(s=>s.op==='fp'&&s.state==='done')?`<small>${esc(planText('trusted'))}</small>`:''}
      <div class="plan-preview" hidden></div><div class="plan-note" role="status">${esc([plan.error,failed&&planText('retryhint')].filter(Boolean).join(' · '))}</div>
      <div class="assistant-action-buttons">
      ${canAct?button('preview')+button(failed?'retry':steps[0]?.op==='undo'?'reverse':'confirm','data-action-confirm')+button('cancel','data-action-dismiss'):''}
      ${plan.can_undo?button('undo'):''}</div>`;
    const sync=()=>{
      const chosen=selection();
      const trustBox=card.querySelector('[data-trust-sender]');
      if(trustBox) {
        trustBox.disabled=!chosen.includes('fp');
        if(trustBox.disabled)trustBox.checked=false;
      }
      const rule=card.querySelector('.plan-rule');
      if(rule)rule.hidden=!chosen.includes('rule');
      const confirm=card.querySelector('[data-action-confirm]');
      if(confirm){
        confirm.disabled=!chosen.length;
        const first=steps.find(s=>s.op===chosen[0]);
        confirm.textContent=chosen.length===1?runCopy('approve')+' '+first.label:
          runCopy('approve')+' '+chosen.length+' '+runCopy('items');
      }
      const previewButton=card.querySelector('[data-plan=preview]');
      if(previewButton)previewButton.disabled=!chosen.length;
      card.querySelector('.plan-preview').hidden=true;
      revision++;
    };
    card.oninput=pending?sync:null;
    if(pending)sync();
    if(expired)offerFreshPlan(card,plan,owner);
    foldPlan(card,plan);
    if(!history && pending)markPlanRows([plan.email_id],owner);
  }
  function selection(){
    return plan.state==='pending'?[...card.querySelectorAll('.plan-step input:checked')].map(n=>n.value):
      plan.steps.filter(s=>s.checked&&s.state!=='done').map(s=>s.op);
  }
  async function preview(){
    const ticket=++revision, selected=selection();
    const box=card.querySelector('.plan-preview');
    if(!box.hidden){box.hidden=true;return;}
    const keyword=card.querySelector('.plan-rule input')?.value||plan.keyword;
    const rule=selected.includes('rule');
    const result=rule?await planRequest(owner,'/'+plan.token+'?keyword='+encodeURIComponent(keyword)):{items:[]};
    if(ticket!==revision||!current())return;
    box.hidden=false;
    const items=selected.some(op=>op!=='rule')?[{id:plan.email_id,subject:plan.subject}]:[];
    box.innerHTML=(items.length?`<b>${esc(planText('only'))}</b> · ${esc(plan.subject)}`:'')+
      (rule?`<div>${esc(planText('matches'))} · <b>${Number(result.count)}</b></div>`:'')+
      result.items.map(row=>`<button type="button" data-highlight="${Number(row.id)}">${esc((row.date||'').slice(0,10)+' · '+(row.subject||'—'))}</button>`).join('');
    markPlanRows([...items,...result.items].map(r=>r.id),owner,true);
  }
  card.onclick=async event=>{
    const target=event.target.closest('button');
    if(!target||busy||!current()||target.matches('[data-check-plan]'))return;
    const key=target.dataset.plan;
    const note=card.querySelector('.plan-note');
    try{
      if(target.dataset.highlight)return markPlanRows([Number(target.dataset.highlight)],owner,true);
      if(key==='preview'){await preview();return;}
      busy=true;
      revision++;
      const selected=selection();
      const data={selected,trust:!!card.querySelector('[data-trust-sender]')?.checked,
        keyword:card.querySelector('.plan-rule input')?.value||plan.keyword};
      globalThis.mailaiFollow?.mood('working');
      card.setAttribute('aria-busy','true');
      card.querySelectorAll('input,button').forEach(n=>n.disabled=true);
      note.textContent=planText('progress');
      if(key==='undo'){
        const undo=await planRequest(owner,'/'+plan.token+'/undo-proposal',{});
        if(current()){
          globalThis.mailaiFollow?.mood('waiting');
          plan.can_undo=false;
          paint();
          const destination=document.createElement('div');
          card.after(destination);
          renderMailPlan(destination,undo,owner,history);
          destination.scrollIntoView({block:'nearest',behavior:'instant'});
        }
        return;
      }
      if(key!=='cancel'){
        const check=await planRequest(owner,'/'+plan.token+'/check'+(selected.includes('rule')?'?keyword='+encodeURIComponent(data.keyword):''));
        if(!current())return;
        if(check.stale){paint();offerFreshPlan(card,plan,owner);return;}
      }
      globalThis.turnAction?.(card,'executing');
      if (key!=='cancel' && key!=='undo') window.mailaiLifecycle?.watch(card,owner,plan.token);
      const before=plan;
      plan=await send(key==='cancel'?{cancel:true}:data);
      if(!current())return;
      if(plan.task){
        const id=plan.email_id;
        mailAnalysisBusy.add(mailAnalysisKey(id,owner));
        note.innerHTML=assistantReceiptIcon('scanning')+esc(mailaiText('正在分析…'));
        await watchMailAnalysis(id,owner,plan.task);
        if(!current())return;
        const state=mailAnalysisStates.get(mailAnalysisKey(id,owner));
        plan.state=plan.steps[0].state=state?.state==='complete'?'done':'failed';
        plan.error=mailAnalysisStatusText(state);
      }
      window.mailaiLifecycle?.receipt(card,plan);
      paint();
      if(key==='cancel')return;
      const completed=plan.steps.filter(s=>s.state==='done'&&!before.steps.some(old=>old.op===s.op&&old.state==='done'));
      const effect=completed.find(s=>['move','restore','undo','fn'].includes(s.op))||completed[0];
      if(!effect)return;
      const id=plan.email_id;
      const params={...before.snapshot,email_id:id,target:effect.target,local:before.snapshot.is_local_archive};
      const kind=effect.op==='undo'&&(before.snapshot.folder!==plan.snapshot.folder||before.snapshot.status!==plan.snapshot.status)?'reverse':effect.op;
      try { animateAssistantMail(card,params,owner,kind); } catch(e){console.debug(e);}
      if(effect.op==='analysis'||effect.op==='rule')return;
      if(selectedEmailId===id&&(!selectedEmailAccountId||selectedEmailAccountId===owner)){
        if(completed.every(s=>['star','unstar','favorite','unfavorite','rule'].includes(s.op))){
          try{
            const row=await api('/api/emails/'+id,{accountId:owner});
            if(current()&&selectedEmailId===id&&(!selectedEmailAccountId||selectedEmailAccountId===owner)){
              selectedEmailDetail=row;renderReadingPane(row);
            }
          }catch{if(current())toast(runCopy('syncIssue'),'warn');}
        }else resetReadingPane();
      }
      await window.mailaiLifecycle.mailbox(owner);
    }catch(error){
      if (current() && card.dataset.turnBusy && (!error.status || error.status>=500 || error.status===409)) {
        window.mailaiLifecycle.recover(card,owner,plan.token,value=>{plan=value;paint();});
        return;
      }
      globalThis.turnAction?.(card,'failed',mailaiSystemMessage(error.message));
      if(current())globalThis.mailaiFollow?.mood('warn');
      if(current()){
        paint();
        card.querySelector('.plan-note').textContent=mailaiSystemMessage(error.message);
      }
    }finally{
      busy=false;
      card.removeAttribute('aria-busy');
    }
  };
  paint();
}

async function showMailPlans(panel,owner,back){
  const body=document.createElement('div');
  body.className='result-body plan-log';
  panel.replaceChildren(body);
  let filter='all';
  const current=()=>body.isConnected&&owner===activeMailAccount()?.id;
  async function load(){
    try{
      const {plans,rules,muted}=await planRequest(owner,'');
      if(!current())return;
      body.innerHTML=`<header><button type="button" data-back class="result-back">${xiaoyouIcon('back')}${esc(planText('back'))}</button><h2>${esc(planText('history'))}</h2></header>
        <nav>${['all','pending','running','failed','done'].map(key=>`<button type="button" data-state-filter="${key}" aria-pressed="${key===filter}">${esc(planText(key))} ${plans.filter(p=>key==='all'||p.state===key).length}</button>`).join('')}
        <button type="button" data-refresh>${esc(planText('refresh'))}</button></nav>
        <div class="organize-tools"><button type="button" data-organize-all>${esc(planText('organize'))}</button>
      <button type="button" data-organize-pref>${esc(planText(muted?'resume':'mute'))}</button></div>
      <small>${esc(planText('recent'))}</small>
        <details><summary>${esc(planText('rules'))} · ${rules.filter(r=>r.enabled).length}</summary>
        ${rules.map(r=>`<div class="plan-rule">${esc(r.sender)} ${esc(r.keyword)} → ${esc(r.target)} · ${esc(planText('hits'))} ${r.hits}
          ${r.enabled?`<button type="button" data-historical="${r.id}">${esc(planText('historical'))}</button><button type="button" data-disable="${r.id}">${esc(planText('disable'))}</button>`:esc(planText('disabled'))}</div>`).join('')}</details>`;
      wireOrganizeTools(body,owner,muted,load);
      body.querySelector('[data-back]').onclick=back;
      body.querySelector('[data-refresh]').onclick=load;
      body.querySelectorAll('[data-state-filter]').forEach(b=>b.onclick=()=>{filter=b.dataset.stateFilter;load();});
      body.querySelectorAll('[data-disable]').forEach(b=>b.onclick=async()=>{
        if(!current()||!confirm(planText('sure')))return;
        try{await api('/api/assistant/folder-rules/'+b.dataset.disable+'/disable',{method:'POST',accountId:owner});await load();}
        catch(e){toast(mailaiSystemMessage(e.message),'error');}
      });
      const subset=plans.filter(p=>filter==='all'||p.state===filter);
      if(!subset.length)body.insertAdjacentHTML('beforeend',`<p>${esc(planText('empty'))}</p>`);
      for(const plan of subset){
        if(!plan.batch){renderMailPlan(body,plan,owner,true);continue;}
        const summary=document.createElement('details');
        summary.className='batch-history';
        summary.innerHTML=`<summary>${esc(planText('organize'))} · ${plan.count} ${esc(planText('messages'))} · ${esc(planText(plan.state))} <small>${esc(new Date(plan.created*1000).toLocaleString())}</small></summary>`;
        body.append(summary);
        summary.ontoggle=()=>{
          if(summary.open&&!summary.querySelector('.organizer'))renderMailPlan(summary,plan,owner,true);
        };
      }
    }catch(error){if(current()){toast(mailaiSystemMessage(error.message),'error');back();}}
  }
  await load();
}
