/* The transport belongs to the originating account and conversation. The
   foreground renderer may detach without cancelling its NDJSON reader. */
window.mailaiRuns = (() => {
  const records = new Map(), controllers = new WeakMap(), positions = new Map();
  const owner = () => activeMailAccount()?.id;
  const t = key => mailaiT('runs.'+key) || MAILAI_UI_COPY['runs.'+key][0];
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const panel = document.getElementById('assistant-panel');
  const messages = document.getElementById('assistant-messages');
  const input = document.getElementById('assistant-input');
  const add = document.createElement('button');
  add.type='submit'; add.className='run-add';
  document.getElementById('assistant-send').before(add);
  const bar = document.createElement('div');
  bar.className='run-strip';
  panel.querySelector('.assistant-composer').before(bar);
  const context = document.createElement('button');
  context.type='button';context.className='run-context';context.setAttribute('aria-haspopup','dialog');
  context.append(mailaiMenuIcon('context'));
  add.before(context);
  const toolsLabel = document.createElement('span');
  toolsLabel.className='mail-tools-label';
  context.append(toolsLabel);
  function setMailTools(){
    // Local search replaces the composer when no model is configured.
    if(input.form.classList.contains('hidden')){
      if(context.parentElement===input.form)document.getElementById('assistant-scope').after(context);
    }else if(context.parentElement!==input.form)add.before(context);
    const label=t('tools');
    context.title=label;
    context.setAttribute('aria-label',label);
    // WebKit drops a pending click if a refresh replaces the pressed text node.
    if(toolsLabel.textContent!==label)toolsLabel.textContent=label;
  }
  const dialog = document.createElement('dialog');
  dialog.className='tool-sheet run-sheet';
  dialog.addEventListener('close',()=>{if(!dialog.open)dialog.remove();});
  const local = () => [...records.values()].filter(j=>j.owner===owner()).reverse()
    .sort((a,b)=>Number(!!a.restored)-Number(!!b.restored));
  const recordKey = id => owner()+'/'+id;
  const live = j => j.state==='running';
  const stateOf = j => live(j)&&j.held?'held':j.state;
  const labelOf = j => t(j.state==='executing'?'running':stateOf(j));
  function summary(){
    const jobs=local(), active=jobs.filter(live);
    return {running:active.filter(j=>!j.held).length,held:active.filter(j=>j.held).length,
      currentHeld:!!here()?.held, reviews:jobs.filter(j=>j.state==='review'&&!j.resolved).length,
      background:active.filter(j=>j.detached&&!j.held).length};
  }
  const here = () => controllers.get(assistantController) || local().find(j=>j.cid && j.cid===assistantConversationId && (live(j)||j.queue.length));
  const blocked = cid => !!cid && local().some(j=>j.cid===cid && (live(j)||j.queue.length));
  const button = (key,id='',extra='')=>`<button type="button" data-run="${key}" data-key="${esc(id)}" ${extra}>${esc(t(key))}</button>`;
  const stamp = job => 'mailai.run.'+job.owner+'.'+job.id;
  let refreshTimer, mode='', lastOwner;
  function seen(job) {
    job.unread=false;
    try {sessionStorage.setItem(stamp(job),'1');} catch {}
  }
  function status(cid) {
    const job = local().find(j=>j.cid===cid);
    return job && (live(job)||job.unread||job.queue.length||['executing','review'].includes(job.state)) ? labelOf(job) : '';
  }
  function render() {
    if(lastOwner!==owner()){
      if(dialog.open)dialog.close();
      interrupted=[];lastOwner=owner();
    }
    saveQueue(owner());
    const jobs=local(), active=jobs.filter(j=>live(j)&&!j.held), unread=jobs.filter(j=>j.unread);
    const waiting=jobs.reduce((sum,j)=>sum+j.queue.length,0);
    const job=here();
    const info=summary();
    const parts=[interrupted.length?interrupted.length+' '+t('unfinished'):'',info.held?info.held+' '+t('held'):'',active.length?active.length+' '+t('running'):'',waiting?waiting+' '+t('queued'):'',unread.length?unread.length+' '+t('updates'):''].filter(Boolean);
    add.textContent=t('enqueue');
    if(!input.dataset.originalHint)input.dataset.originalHint=input.placeholder;
    if(job||input.dataset.jobHint){
      input.placeholder=job?t(job.held?'heldHint':'workingHint'):input.dataset.originalHint;
      if(job)input.dataset.jobHint='1';else delete input.dataset.jobHint;
    }
    panel.classList.toggle('run-held',!!job?.held);
    panel.classList.toggle('run-editable',!!job?.editable&&live(job));
    setMailTools();
    bar.hidden=!parts.length;
    bar.innerHTML=parts.length?`<button type="button" data-run="list" aria-haspopup="dialog"><i></i><span>${esc(parts.join(' · '))}</span>${xiaoyouIcon('next')}</button>`+
      (job?.editable&&live(job)?button(job.held?'unhold':'pause',job.id):'')+
      (job&&!job.detached&&live(job)?button('background'):job&&live(job)?button('stop',job.id):unread.length?button('view',unread[0].id):''):'';
    bar.dataset.busy=String(active.length>0);
    panel.classList.toggle('run-queueing',!!job);
    if(dialog.open && mode==='list' && !dialog.querySelector('textarea:focus')) drawList();
    for(const row of document.querySelectorAll('[data-conversation-id]')){
      const label=status(Number(row.dataset.conversationId));
      const tag=row.querySelector('.run-history')||document.createElement('small');
      tag.className='run-history';tag.textContent=label;
      if(label)row.append(tag);else tag.remove();
    }
    options();window.mailaiLifecycle?.sync();
  }
  let stopAnchor;
  function anchorContext(){
    dialog.classList.add('context-anchored');
    const release=anchorComposerSurface(dialog,context);
    stopAnchor=()=>{
      release();
      dialog.classList.remove('context-anchored');
      stopAnchor=null;
    };
  }
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    stopAnchor?.();
    if(mode==='context'&&document.activeElement===document.body&&context.getClientRects().length)
      context.focus({preventScroll:true});
  });
  function open(kind){
    stopAnchor?.();
    if(!dialog.open)window.mailaiSheet?.close();
    if(!dialog.isConnected)panel.append(dialog);
    mode=kind;
    dialog.setAttribute('aria-label',t(kind));
    dialog.innerHTML=`<div class="tool-bar"><strong>${esc(t(kind))}</strong><button type="button" data-run="close" data-dialog-close aria-label="${esc(t('close'))}" title="${esc(t('close'))}">${xiaoyouIcon('close')}</button></div><div class="tool-body"></div>`;
    if(kind==='list')drawList();else if(kind==='context')drawContext();
    if(!dialog.open){mailaiKeepDialogOpen(dialog);dialog.showModal();}
    if(kind==='context')anchorContext();
  }
  function stageLabel(job){
    const {completed,total}=job.progress||{};
    if(Number.isSafeInteger(total)&&total>0&&Number.isSafeInteger(completed)&&completed>=0&&completed<=total)
      return [job.stage,completed+' / '+total].filter(Boolean).join(' · ');
    return job.stage;
  }
  let interrupted=[];
  const needsReview = point => point.manual || point.missing || point.changed;
  const pointNote = point => t(point.changed?'sourceChanged':needsReview(point)?'reselect':'resumeNote');
  const stepTitle = item => currentI18nLanguage().startsWith('en')&&item.title_en||item.title;
  const stateIcons = new Map([
    ['done','check'],['running','running'],['executing','running'],['held','paused'],
    ['error','failed'],['failed','failed'],['review','info'],['skipped','skipped'],
    ['stopped','skipped'],['cancelled','skipped'],
  ]);
  function stepMark(status){
    const icon=stateIcons.get(status)||'pending';
    const text=icon==='pending'?mailaiText('等待中'):status==='error'?mailaiText('失败'):
      status==='skipped'?mailaiText('已跳过'):t(status==='executing'?'running':status);
    const label=esc(text);
    return `<span class="run-step-mark" role="img" aria-label="${label}" title="${label}">${xiaoyouIcon(icon)}</span>`;
  }
  const filesOf = refs => (refs||[]).map(({email_id,index,digest})=>({email_id,index,digest}));
  const mailOf = data => data?{email_id:data.email_id,pinned:!!data.pinned,excluded:[...(data.excluded||[])].sort((a,b)=>a-b)}:null;
  const hasDraft = () => input.value.trim() || window.assistantImages?.busy() ||
    window.assistantImages?.snapshot().length || window.assistantAttachments?.snapshot().length;
  function openList(){
    openAssistant();
    open('list');
    void restore();
  }
  async function checkpoints(){
    const accountId=owner();if(!accountId)return;
    try{
      const rows=await api('/api/assistant/checkpoints',{accountId});
      if(accountId!==owner()||!Array.isArray(rows))return;
      interrupted=rows.filter(r=>!blocked(r.cid));
      render();
    }catch{}
  }
  function checkpointList(){
    return interrupted.map(p=>{
      const details=[...p.steps,...p.plan.filter(i=>i.status!=='done')];
      return '<section data-checkpoint="'+p.mid+'"><header><b>'+esc(p.question.slice(0,80))+'</b><small>'+esc(t('unfinished'))+'</small></header>'+
        '<small>'+esc(p.scope)+' · '+esc(fmtDate(new Date(p.updated*1000).toISOString()))+'</small>'+
        (p.progress?'<small>'+esc(stageLabel({progress:p.progress}))+'</small>':'')+
        (p.partial?'<details><summary>'+esc(t('partialAnswer'))+'</summary><p>'+esc(p.partial)+'</p></details>':'')+
        details.map(i=>'<p>'+stepMark(i.status==='running'?'held':i.status)+esc(stepTitle(i)+(i.detail?' · '+i.detail:''))+'</p>').join('')+
        '<small>'+esc(pointNote(p))+'</small><nav>'+
        (needsReview(p)?'':button('prepare',String(p.mid)))+button('viewPoint',String(p.mid))+button('endPoint',String(p.mid))+'</nav></section>';
    }).join('');
  }
  async function recoverPoint(key,mid){
    const accountId=owner();
    const p=interrupted.find(r=>r.mid===Number(mid));if(!p||blocked(p.cid))return;
    if(key==='endPoint'){
      if(!await mailaiAsk({title:t('discardNote'),danger:true}) || accountId!==owner() || !dialog.open || mode!=='list')return;
      await api('/api/assistant/checkpoints/'+p.cid+'/'+p.mid,{method:'DELETE',accountId});
      if(owner()===accountId)await checkpoints();
      return;
    }
    return recover(mid,accountId,key==='viewPoint',p);
  }
  async function recover(mid,accountId=owner(),viewOnly=false,original=null){
    if(!accountId||owner()!==accountId)return;
    const revision=assistantRevision;
    if(hasDraft()||assistantController)return toast(t('draftBusy'),'warn');
    const latest=await api('/api/assistant/checkpoints',{accountId});
    if(owner()!==accountId||revision!==assistantRevision||(original&&(!dialog.open||mode!=='list')))return;
    const point=latest.find(r=>r.mid===Number(mid));
    if(!point||original&&(point.cid!==original.cid||point.run_id!==original.run_id)){
      void checkpoints();return toast(t('sourceChanged'),'warn');
    }
    if(hasDraft()||assistantController||blocked(point.cid))return toast(t('draftBusy'),'warn');
    dialog.close();openAssistant();window.showSecretaryChat?.();
    const loading=loadAssistantConversation(point.cid,point.mid),requestRevision=assistantRevision;
    await loading;
    if(owner()!==accountId||requestRevision!==assistantRevision||assistantConversationId!==point.cid||blocked(point.cid))return;
    if(needsReview(point))return toast(pointNote(point),'warn');
    if(viewOnly)return;
    if(hasDraft()||assistantController)return toast(t('draftBusy'),'warn');
    const mail=window.assistantMail?.snapshot();
    if(assistantSearchMode||assistantReportScope||JSON.stringify(mailOf(mail))!==JSON.stringify(mailOf(point.mail))||
       mail?.excluded.length && (point.email_ids?.length!==1||point.email_ids[0]!==mail.email_id))
      return toast(t('sourceChanged'),'warn');
    if(point.library_refs?.length && !window.mailaiLibrary.addRefs(point.library_refs))return;
    const done=point.steps.filter(i=>i.status==='done').map(stepTitle);
    const remaining=point.plan.filter(i=>i.status!=='done').map(stepTitle);
    if(point.email_ids?.length){
      assistantPinnedScope=point.email_ids;
      document.getElementById('assistant-scope').value='selected';
      assistantScopeKey=JSON.stringify([accountId,'selected',assistantPinnedScope,false]);
      updateAssistantScopeControl();
    }
    // Never turn source snippets, partial model output or tool arguments into a user instruction.
    const draft=[t('resumeQuestion'),point.question,done.length?t('checked')+' '+done.join(' · '):'',
      remaining.length?t('remaining')+' '+remaining.join(' · '):''].filter(Boolean).join('\n');
    input.value=draft.length<=12000?draft:point.question;
    resizeAssistantInput();input.focus();input.setSelectionRange(0,0);
    toast(pointNote(point),'warn');
  }
  const rank=j=>live(j)||j.state==='executing'?0:j.state==='review'||j.queue.length||j.state==='failed'?1:2;
  function drawList(){
    const active=document.activeElement;
    const focused=dialog.querySelector('.tool-body')?.contains(active);
    const focusKey=el=>[el.closest('[data-checkpoint]')?.dataset.checkpoint,
      el.closest('[data-job]')?.dataset.job,el.closest('[data-qid]')?.dataset.qid,
      el.closest('[data-step]')?.dataset.step,el.dataset.run,el.tagName].join('/');
    const key=focused&&focusKey(active);
    const ids=new Set();
    const expanded=new Set([...dialog.querySelectorAll('[data-job] details[open]')].map(d=>d.closest('[data-job]').dataset.job));
    const jobs=local().sort((a,b)=>rank(a)-rank(b)).filter(j=>{
      if(!live(j)&&!j.queue.length&&interrupted.some(point=>point.run_id===j.id))return false;
      if(j.cid&&ids.has(j.cid)&&j.state!=='review'&&!j.unread&&!j.queue.length&&!live(j))return false;
      if(j.cid)ids.add(j.cid);
      return true;
    }).filter((j,i)=>live(j)||j.state==='review'||j.unread||j.queue.length||i<8);
    dialog.querySelector('.tool-body').innerHTML=checkpointList()+jobs.map((j,i)=>`${!i||rank(jobs[i-1])!==rank(j)?'<h4>'+esc(t(['current','waiting','recent'][rank(j)]))+'</h4>':''}<section data-job="${j.id}">
      <header><b>${esc(j.title)}</b><small data-work-state="${esc(stateOf(j))}">${xiaoyouIcon(stateIcons.get(stateOf(j))||'pending')}${esc(labelOf(j))}</small></header>
      <small>${esc([j.scope,live(j)?stageLabel(j):j.error].filter(Boolean).join(' · '))}</small>
      ${planMarkup(j)}
      ${j.steps?.size?'<details class="step-results"><summary>'+esc(t('evidence'))+'</summary>'+[...j.steps.values()].map(step=>'<p>'+esc(step.title)+' · '+esc(step.detail||step.status)+'</p>').join('')+'</details>':''}
      ${live(j)&&j.payload?button('addStep',j.id):''}
      <nav>${j.editable&&live(j)?button(j.held?'unhold':'pause',j.id):''}${j.cid?button('view',j.id):''}${live(j)?button('stop',j.id):j.queue.length&&j.cid?button('resume',j.id):''}${j.unread&&!live(j)?button('read',j.id):''}</nav>
      ${j.queue.map(q=>`<div data-qid="${q.id}"><textarea maxlength="12000" rows="1" aria-label="${esc(t('queued'))}">${esc(q.text)}</textarea><nav>${button('up',j.id)}${button('remove',j.id)}</nav></div>`).join('')}
    </section>`).join('')||`<p>${esc(t('empty'))}</p>`;
    for(const d of dialog.querySelectorAll('[data-job] .step-results'))if(expanded.has(d.closest('[data-job]').dataset.job))d.open=true;
    if(focused){
      const next=[...dialog.querySelectorAll('.tool-body button, .tool-body summary')].find(el=>focusKey(el)===key);
      (next||dialog.querySelector('[data-run=close]')).focus({preventScroll:true});
    }
  }
  function drawContext(){
    const job=here(), mail=window.assistantMail?.snapshot(), refs=window.assistantAttachments?.snapshot()||[];
    const ids=job?.payload?.email_ids||assistantPinnedScope||(mail?[mail.email_id]:[]);
    const files=window.assistantMail?.items?.()||[];
    const detail=job?.scope||document.querySelector('#assistant-scope-picker summary')?.textContent.trim();
    const locked=!!job || !!assistantController;
    const other=mail && selectedEmailDetail?.id && selectedEmailDetail.id!==mail.email_id && (!selectedEmailAccountId||selectedEmailAccountId===owner());
    dialog.querySelector('.tool-body').innerHTML=`<section><b>${esc(!job&&ids.length===1&&detail===window.assistantMail?.subject(ids[0])?t('mail'):detail||t('context'))}</b>
      ${ids.length?'<small>'+esc(t(job?'taskScope':mail?'fromChat':'manualScope'))+' · '+ids.length+'</small>':''}
      ${locked?'<small>'+esc(t('fixed'))+'</small>':''}
      ${ids.map(id=>`<div class="run-ref"><button type="button" data-email="${Number(id)}"><span>${esc(window.assistantMail?.subject(id)||document.querySelector('#email-list [data-id="'+Number(id)+'"] .email-subject')?.textContent||t('mail')+' '+id)}</span>${xiaoyouIcon('forward')}</button>${!locked?button('removeMail',String(id)):''}</div>`).join('')}
      ${files.map(file=>`<label><input type="checkbox" data-file-index="${file.index}" ${mail?.excluded?.includes(file.index)?'':'checked'} ${locked?'disabled':''}>${esc(file.name)}</label>`).join('')}
      ${refs.map((file,i)=>`<div class="run-ref">${esc(file.name)} ${!locked?button('removeFile',String(i)):''}</div>`).join('')}
      ${other?'<small>'+esc(t('different'))+'</small>'+(!locked?button('switchMail'):''):''}
      ${!locked && !document.getElementById('assistant-work-context-pill')?.hidden?button('work'):''}
      <nav>${button('skills')}${button('scope')}${button('list')}</nav></section>`;
    window.mailaiReading.extraContext(dialog.querySelector('.tool-body section'),ids,locked,()=>dialog.close());
  }
  function detach() {
    const job=controllers.get(assistantController);
    if(!job || !live(job) || job.controller.signal.aborted)return;
    job.detached=true;
    assistantController=null;
    render();
  }
  function fresh({park=false}={}){
    // Internal view resets may intentionally keep a prepared checkpoint.
    if(park)window.mailaiDrafts?.park();
    resetAssistantConversation();
    assistantPinnedScope=null;assistantScopeKey='';
    document.getElementById('assistant-scope').value='account';
    updateAssistantScopeControl();render();
  }
  function leave(){
    window.mailaiReading.resetVersion();
    window.mailaiReading.remember();
    if(assistantConversationId && owner())positions.set(owner()+'/'+assistantConversationId,messages.scrollTop);
    detach();
  }
  function focus(cid,target){
    const job=local().find(j=>j.cid===cid);
    for(const row of messages.querySelectorAll('[data-message-id]')){
      const record=local().find(j=>j.cid===cid&&j.messageId===Number(row.dataset.messageId));
      if(record)row.querySelector('.assistant-bubble').dataset.runId=record.id;
    }
    for(const item of local().filter(x=>x.cid===cid && x.messageId && x.action && !x.action.plan && !x.resolved)){
      const bubble=messages.querySelector('[data-message-id="'+Number(item.messageId)+'"] .assistant-bubble');
      if (!bubble) continue;
      bubble.dataset.runId=item.id;
      if(!window.mailaiSheet?.offer(bubble,item.action,{id:owner()}))renderAssistantActionCard(bubble,item.action,{id:owner()});
    }
    if(job){
      for(const result of local().filter(j=>j.cid===cid&&!live(j)))seen(result);
      if(live(job)){
        const el=document.createElement('div');
        el.className='run-live';el.textContent=job.stage||t('running');
        messages.append(el);
      }
    }
    const y=positions.get(owner()+'/'+cid)??window.mailaiReading.position(cid);
    const revision=assistantRevision;
    if(!target && y!=null)requestAnimationFrame(()=>{
      if(assistantConversationId===cid && revision===assistantRevision)window.mailaiAssistantScroll?.restore(y);
    });
    render();
  }
  function begin(controller,account,payload,previous){
    const id=uid();
    const job={id,owner:account,controller,payload,title:payload.question.slice(0,72),scope:payload.scope_label,
      state:'running',cid:payload.conversation_id,queue:previous?.queue||[],detached:!!previous,fromQueue:!!previous,answer:'',stage:'',unread:false};
    if(previous){motion(bar,messages);previous.queue=[];delete previous.payload;delete previous.answer;delete previous.controller;seen(previous);}
    interrupted=interrupted.filter(r=>r.cid!==job.cid);
    records.set(account+'/'+id,job);controllers.set(controller,job);
    controller.signal.addEventListener('abort',()=>{
      if(!live(job))return;
      api('/api/assistant/runs/'+id+'/stop',{accountId:account,method:'POST'}).catch(()=>{});
    },{once:true});
    render();
    return fetch('/api/assistant/ask-stream',{method:'POST',signal:controller.signal,
      headers:{'Content-Type':'application/json','X-MailAI-Account':account},body:JSON.stringify({...payload,run_id:id})});
  }
  function observe(controller,event){
    const job=controllers.get(controller);
    if(!job)return;
    if(event.type==='meta'){job.cid=event.conversation_id;if(job.owner===owner())saveQueue(job.owner);}
    if(event.type==='mail-context'){
      job.payload.mail_context=mailOf(event.context);
      if(job.owner===owner())saveQueue(job.owner);
    }
    if(event.type==='holding')return;
    if(event.type==='controllable'){job.editable=true;if(job.owner===owner())render();}
    if(event.type==='plan'){job.plan=event.plan;}
    if(event.type==='amended'){
      job.answer='';job.review=false;job.action=null;job.plan=[];job.steps?.clear();job.held=false;job.payload.question=event.question;
      job.title=event.question.slice(0,72);job.stage=t('revising');render();
    }
    if(event.type==='delta'){job.answer+=event.content||'';if(job.answer.length>100000)throw Error(t('tooLong'));}
    if(event.type==='status'){
      job.stage=event.message||'';job.progress=event.progress;
      if(Array.isArray(event.email_ids))job.payload.email_ids=event.email_ids;
    }
    if(event.type==='tool_step'){
      job.stage=event.step.title;
      (job.steps??=new Map()).set(event.step.id,event.step);
    }
    if(event.type==='action'){job.review=true;job.action=event.action;}
    if(event.type==='artifact'&&(event.artifact.proposal_id||['script_approval','ui_preference'].includes(event.artifact.kind)))job.review=true;
    if(event.type==='error'){job.error=event.message;job.messageId=event.message_id;}
    if(event.type==='done'){job.done=!event.failed;job.messageId=event.message_id;}
    if(job.detached && job.owner===owner() && job.cid===assistantConversationId){
      const el=messages.querySelector('.run-live');
      if(el)el.textContent=job.answer||job.stage||t('running');
    }
    if(event.type!=='delta' && dialog.open && mode==='list'&&!dialog.querySelector('textarea:focus')) drawList();
  }
  function finish(controller,timeout=false){
    const job=controllers.get(controller);
    if(!job)return;
    controllers.delete(controller);
    job.held=false;job.editable=false;
    job.state=job.done&&!job.error?(job.review?'review':'done'):controller.signal.aborted&&!timeout?'stopped':'failed';
    if(['failed','stopped'].includes(job.state)&&job.owner===owner())setTimeout(checkpoints,600);
    if(job.fromQueue && job.state==='failed'){
      job.queue.unshift({id:uid(),text:job.payload.question});
      job.payload.question='';
    }
    if(job.state==='done' && job.answer.trim() && job.queue.length && job.owner===owner() && job.cid && !job.paused && !dialog.querySelector('textarea:focus') && job.queue[0].text.trim()){
      void next(job);
      return;
    }
    settle(job);
  }
  function settle(job){
    job.unread=job.detached||!document.body.classList.contains('assistant-visible');
    if(!job.detached){
      if(!job.unread)seen(job);
      const bubble=messages.querySelector('.assistant-message.bot:last-child .assistant-bubble');
      if (bubble && job.owner===owner())bubble.dataset.runId=job.id;
    }
    if(job.owner!==owner()){
      delete job.controller;
      if(!job.queue.length){delete job.payload;delete job.answer;}
      return;
    }
    render();
    if(job.detached && job.cid && job.cid===assistantConversationId && !assistantController){
      const reading=window.mailaiAssistantScroll?.isFollowing()===false;
      if(reading)positions.set(owner()+'/'+job.cid,messages.scrollTop);
      void loadAssistantConversation(job.cid,reading?null:job.messageId).catch(e=>toast(mailaiSystemMessage(e.message),'warn'));
    }else if(job.unread && job.cid){
      window.mailaiReading.notify(job,view,()=>open('list'));
    }
    if(job.detached){
      window.mailaiLifecycle?.refresh(job.owner);
      if(job.state==='done')motion(bar,document.querySelector('.assistant-head .assistant-mini'));
    }
    delete job.controller;
    if(!job.queue.length){delete job.payload;delete job.answer;}
    for(const item of local().slice(25))if(!live(item)&&!item.queue.length&&!item.unread)records.delete(recordKey(item.id));
  }
  function view(job){
    if(!job?.cid||owner()!==job.owner)return;
    dialog.close();openAssistant();window.showSecretaryChat?.();
    if(controllers.get(assistantController)===job)return;
    if(!live(job)&&!job.detached&&assistantConversationId===job.cid){seen(job);render();return;}
    void loadAssistantConversation(job.cid,job.messageId).catch(e=>toast(mailaiSystemMessage(e.message),'warn'));
  }
  function resolved(node,state){
    const bubble=node.closest('.assistant-bubble');
    const job=records.get(recordKey(bubble?.dataset.runId));
    if(job && job.owner===owner() && ['applied','cancelled'].includes(state)){
      job.resolved=true;job.state=state==='applied'?'done':'cancelled';
      try{sessionStorage.setItem(stamp(job)+'.resolved',job.state);}catch{}
      render();
    }
    if(job&&['applied','cancelled','partial','failed'].includes(state))void restore();
  }
  function enqueue(text){
    const job=here();
    if(!job)return false;
    if(!text.trim())return true;
    if(!job.payload||job.queue.length>=20||text.trim().length>12000){toast(t('limit'),'warn');return true;}
    // A queued text turn cannot carry an image upload or change its predecessor's materials.
    if(job.payload.images?.length||window.assistantImages?.busy()||window.assistantImages?.snapshot().length||
       JSON.stringify(filesOf(job.payload.attachments))!==JSON.stringify(filesOf(window.assistantAttachments?.snapshot()))){
      toast(t('reselect'),'warn');return true;
    }
    motion(input,bar);job.queue.push({id:uid(),text:text.trim()});
    input.value='';resizeAssistantInput();render();
    window.mailaiAssistantScroll?.follow();
    return true;
  }
  async function next(job){
    // Explicit queue resume only advances the next question. Proposals remain unapproved.
    if(live(job)||!job.cid||owner()!==job.owner||!job.queue[0]?.text.trim())return;
    if(job.loading)return;
    if(job.paused){
      job.loading=true;
      const head=job.queue[0].text;
      try{
        const [data,points]=await Promise.all([
          api('/api/assistant/conversations/'+job.cid,{accountId:job.owner}),
          api('/api/assistant/checkpoints',{accountId:job.owner})
        ]);
        if(owner()!==job.owner||live(job)||job.queue[0]?.text!==head)return;
        const point=points.find(item=>item.cid===job.cid);
        const mail=mailOf(job.payload.mail_context);
        // Older conversations can omit the default whole-message context. An explicit
        // exclusion or pin must still be present and identical before we continue.
        const compareMail=data.mail_context||mail?.pinned||mail?.excluded.length;
        if(point&&(point.run_id!==job.id||needsReview(point))||
           job.messageId&&data.messages.at(-1)?.id!==job.messageId||
           data.attachments?.some(item=>item.unavailable)||
           JSON.stringify(filesOf(job.payload.attachments))!==JSON.stringify(filesOf(data.attachments))||
           data.mail_context?.unavailable||compareMail&&JSON.stringify(mail)!==JSON.stringify(mailOf(data.mail_context))){
          toast(t('sourceChanged'),'warn');return;
        }
        job.payload.history=data.messages.map(({role,content})=>({role,content}));
      }catch{toast(t('failed'),'warn');return;}
      finally{job.loading=false;}
    }
    const question=job.queue.shift().text.trim();
    const {payload}=job;
    const history=[...(payload.history||[])];
    if(payload.question)history.push({role:'user',content:payload.question});
    if(job.done&&!job.paused)history.push({role:'assistant',content:job.answer});
    const follow={...payload,question,conversation_id:job.cid,history:history.slice(-6),images:[]};
    for(const key of ['skill_ref','search_action','search_value','search_run_id','mail_quote'])delete follow[key];
    const controller=new AbortController();
    let timeout=false,deadline;
    const reset=()=>{clearTimeout(deadline);deadline=setTimeout(()=>{timeout=true;controller.abort();},360000);};
    try {
      reset();
      const response=await begin(controller,job.owner,follow,job);
      if(!response.ok||!response.body)throw Error((await response.json().catch(()=>({}))).detail||t('failed'));
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let rest='';
      while(true){
        const {value,done}=await reader.read();reset();
        const lines=(rest+decoder.decode(value||new Uint8Array(),{stream:!done})).split('\n');
        rest=done?'':lines.pop();
        if(rest.length>2097152)throw Error(t('tooLong'));
        for(const line of lines)if(line.trim())observe(controller,JSON.parse(line));
        if(done)break;
      }
    }catch(error){controllers.get(controller).error=error.message;}
    finally{clearTimeout(deadline);finish(controller,timeout);}
  }
  // Store drafts and scope references only. A reload always requires manual continuation.
  const draftsKey=account=>'mailai.queued.'+account;
  const restored=new Set();
  function saveQueue(account){
    if(!account||!restored.has(account))return;
    try{
      const rows=local().filter(j=>j.queue.length&&j.payload).map(j=>{
        const {email_ids,open_email_id,scope_label,include_mail_attachments,mail_context,attachments,report_message_id,search_mode,task_ref}=j.payload;
        return {id:j.id,cid:j.cid,messageId:j.messageId,queue:j.queue,payload:{email_ids,open_email_id,scope_label,include_mail_attachments,mail_context:mailOf(mail_context),attachments:filesOf(attachments),report_message_id,search_mode,task_ref}};
      });
      if(rows.length)sessionStorage.setItem(draftsKey(account),JSON.stringify(rows));
      else sessionStorage.removeItem(draftsKey(account));
    }catch{}
  }
  function recoverQueue(account){
    if(restored.has(account))return;
    restored.add(account);
    try{
      for(const row of JSON.parse(sessionStorage.getItem(draftsKey(account))||'[]')){
        if(records.has(recordKey(row.id))||!/^[a-f0-9]{32}$/.test(row.id))continue;
        records.set(recordKey(row.id),{...row,owner:account,remote:true,paused:true,detached:true,
          title:row.queue[0].text,scope:row.payload.scope_label,state:'stopped'});
      }
    }catch{}
  }
  async function restore(){
    const account=owner();if(!account)return;
    void checkpoints();
    recoverQueue(account);
    render();
    try{
      const data=await api('/api/assistant/runs',{accountId:account});
      if(account!==owner())return;
      const reported=new Set(data.map(row=>row.key));
      for(const j of local()){
        if(j.restored&&!j.queue.length&&!reported.has(j.id))records.delete(recordKey(j.id));
        if(j.remote&&live(j)&&!reported.has(j.id)){
          j.state='stopped';j.held=false;j.editable=false;j.paused=true;
        }
      }
      for(const row of data){
        const existing=records.get(recordKey(row.key));
        if(existing && (!existing.remote || (!live(existing)&&!existing.paused))){
          if(!live(existing)&&row.receipt&&row.message_id===existing.messageId){
            existing.state=row.state;
            existing.resolved=row.state!=='review';
          }
          continue;
        }
        const liveBefore=existing&&live(existing);
        const job=existing||{id:row.key,owner:account,queue:[],remote:true,detached:true};
        Object.assign(job,{held:row.held,editable:row.editable,plan:row.plan,cid:row.conversation,state:row.state,title:row.title,stage:row.stage,progress:row.progress,messageId:row.message_id});
        job.restored=!!row.restored;
        if(row.scope)job.scope=row.scope;
        if(job.state==='review'&&!row.receipt){
          try{const state=sessionStorage.getItem(stamp(job)+'.resolved');if(['done','cancelled'].includes(state)){job.state=state;job.resolved=true;}}catch{}
        }
        records.set(recordKey(row.key),job);
        if(live(job)&&job.cid===assistantConversationId){
          const line=messages.querySelector('.run-live');
          if(line)line.textContent=stageLabel(job)||t('running');
        }
        if(!live(job)){
          try{job.unread=!row.restored&&!sessionStorage.getItem(stamp(job));}catch{}
          if(existing&&liveBefore)settle(job);
        }
      }
      render();
    }catch{}
    clearTimeout(refreshTimer);
    if(local().some(j=>j.remote&&live(j)||j.state==='executing'))refreshTimer=setTimeout(restore,2000);
  }
  async function handle(e){
    const b=e.target.closest('[data-run],[data-email]');
    if(!b)return;
    const {run:key,key:id}=b.dataset;
    const j=records.get(recordKey(id));
    if(j && j.owner!==owner())return;
    if(b.dataset.email){dialog.close();goToAssistantEmail(Number(b.dataset.email));return;}
    if(['prepare','viewPoint','endPoint'].includes(key)){
      try{await recoverPoint(key,id);}catch(error){toast(mailaiSystemMessage(error.message),'warn');}
      return;
    }
    if(key==='addStep'){
      editStep(j,false);return;
    }
    if(key==='inspect')inspect(j);
    if(key==='pause'||key==='unhold')await change(j,{op:key==='pause'?'pause':'resume'});
    if(key==='planUp'||key==='omit'){
      const before=j.plan.filter(i=>i.status==='pending').map(i=>i.id),ids=before.slice();
      const index=ids.indexOf(b.closest('[data-step]').dataset.step);
      if(index<0)return;
      if(key==='omit')ids.splice(index,1);
      else if(index>0)ids.splice(index-1,0,ids.splice(index,1)[0]);
      await change(j,{op:'order',before,ids});
    }
    if(key==='close')dialog.close();
    if(key==='list')openList();
    if(key==='background'){motion(bar,context);fresh({park:true});}
    if(key==='view')view(j);
    if(key==='read'){seen(j);render();}
    if(key==='stop'){
      if(j.controller)j.controller.abort();
      else api('/api/assistant/runs/'+id+'/stop',{accountId:j.owner,method:'POST'}).then(restore).catch(()=>toast(t('failed'),'warn'));
    }
    if(key==='resume')void next(j);
    if(key==='up'||key==='remove'){
      if(j.loading)return;
      const i=j.queue.findIndex(q=>q.id===b.closest('[data-qid]').dataset.qid);
      if(i<0)return;
      if(key==='remove')j.queue.splice(i,1);
      else if(i>0)j.queue.splice(i-1,0,j.queue.splice(i,1)[0]);
      render();
    }
    if(key==='work'){dialog.close();document.getElementById('assistant-work-context-pill')?.click();}
    if(key==='skills'){dialog.close();document.getElementById('assistant-skill-trigger')?.click();}
    if(key==='scope'){
      // This click started outside the picker. Do not let the global outside-click
      // handler close it again before the user can choose a scope.
      e.stopPropagation();
      dialog.close();
      const picker=document.getElementById('assistant-scope-picker');
      picker.open=true;
      requestAnimationFrame(()=>{
        if(!picker.open||panel.inert)return;
        (picker.querySelector('[data-assistant-scope][aria-pressed=true]:enabled')||
          picker.querySelector('[data-assistant-scope]:enabled'))?.focus({preventScroll:true});
      });
      return;
    }
    if(key==='switchMail'&&selectedEmailDetail){dialog.close();openAssistantForEmail(selectedEmailDetail);}
    if(key==='removeFile'||key==='removeMail'){
      const refs=window.assistantAttachments?.snapshot()||[];
      if(here()||assistantController)return;
      if(key==='removeFile'){
        const [file]=refs.splice(Number(id),1);
        if(!file)return;
        if(!refs.some(r=>r.email_id===file.email_id)&&assistantPinnedScope?.includes(file.email_id)){
          assistantPinnedScope=assistantPinnedScope.filter(x=>x!==file.email_id);
          if(!assistantPinnedScope.length){assistantPinnedScope=null;document.getElementById('assistant-scope').value='account';}
        }
      }
      else {
        if(assistantConversationId&&window.assistantMail?.savedIn(assistantConversationId)&&window.assistantMail.id()===Number(id)){
          const accountId=owner(),revision=assistantRevision;
          b.disabled=true;
          try{
            await api('/api/assistant/conversations/'+assistantConversationId+'/mail-context',{
              accountId,method:'PUT',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({email_id:Number(id),remove:true})});
          }catch(err){b.disabled=false;toast(mailaiSystemMessage(err.message),'warn');return;}
          if(accountId!==owner()||revision!==assistantRevision)return;
        }
        assistantPinnedScope=(assistantPinnedScope||[]).filter(x=>x!==Number(id));
        if(!assistantPinnedScope.length){assistantPinnedScope=null;document.getElementById('assistant-scope').value='account';}
        if(window.assistantMail?.id()===Number(id))window.assistantMail.clear();
        for(let k=refs.length-1;k>=0;k--)if(refs[k].email_id===Number(id))refs.splice(k,1);
      }
      if(refs.length!==window.assistantAttachments?.snapshot().length){window.assistantAttachments?.retain(refs);window.assistantAttachments?.persist();}
      if(!refs.length && assistantPinnedScope?.length===1 && !window.assistantMail?.id()){
        const id=assistantPinnedScope[0];
        const open=selectedEmailDetail?.id===id&&(!selectedEmailAccountId||selectedEmailAccountId===owner());
        window.assistantMail?.bind(open?selectedEmailDetail:{id},true);
      }
      updateAssistantScopeControl();
      if(!dialog.open||mode!=='context'||!b.isConnected)return;
      const selector='[data-run=removeMail],[data-run=removeFile]';
      const index=[...dialog.querySelectorAll(selector)].indexOf(b);
      drawContext();
      const remaining=dialog.querySelectorAll(selector);
      (remaining[Math.min(index,remaining.length-1)]||dialog.querySelector('[data-run=close]')).focus();
    }
  }
  dialog.addEventListener('input',e=>{
    if(e.target.matches('[data-file-index]')){
      window.assistantMail?.select(Number(e.target.dataset.fileIndex),e.target.checked);
      dialog.querySelector('[data-scope-conflict]')?.remove();
    }
    if(!e.target.matches('textarea'))return;
    if(!e.target.closest('[data-job]'))return;
    const job=records.get(recordKey(e.target.closest('[data-job]').dataset.job));
    const item=job.queue.find(q=>q.id===e.target.closest('[data-qid]').dataset.qid);
    if(item){item.text=e.target.value;saveQueue(job.owner);}
  });
  function motion(from,to){
    if(!from?.isConnected||!to?.isConnected||document.body.classList.contains('companion-still')||
       matchMedia('(prefers-reduced-motion: reduce)').matches||!from.animate)return;
    const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
    if(!a.width||!b.width)return;
    const dot=document.createElement('i');dot.className='run-flight';
    dot.style.zoom=String(1/(parseFloat(document.body.style.zoom)||1));
    (from.closest('dialog[open]')||document.body).append(dot);
    const place=r=>'translate('+(r.x+r.width/2)+'px,'+(r.y+r.height/2)+'px)';
    const anim=dot.animate([{transform:place(a),opacity:.9},{transform:place(b)+' scale(.45)',opacity:0}],{duration:320,easing:'ease-out'});
    anim.onfinish=anim.oncancel=()=>dot.remove();
  }
  function planMarkup(j){
    if(!live(j)||!j.plan?.length)return '';
    return '<ol class="run-steps">'+j.plan.map(item=>{
      const pending=item.status==='pending';
      return '<li data-step="'+esc(item.id)+'">'+stepMark(item.status)+esc(stepTitle(item))+
        (pending&&j.held?(j.plan.find(i=>i.status==='pending')!==item?button('planUp',j.id):'')+button('omit',j.id):'')+'</li>';
    }).join('')+'</ol><small>'+esc(t(j.held?'holdNote':'adjustNote'))+'</small>';
  }
  function inspect(j){
    if(!j||j.owner!==owner())return;
    if(j.cid!==assistantConversationId)return view(j);
    dialog.close();
    const bubble=messages.querySelector('[data-run-id="'+j.id+'"]')||messages.querySelector('.assistant-message.bot:last-child .assistant-bubble');
    bubble?.scrollIntoView({block:'center'});
    bubble?.querySelector('.tool-launch')?.click();
  }
  async function change(j,command){
    if(!j||!live(j)||j.owner!==owner()||j.changing)return false;
    j.changing=true;
    try{
      const data=await api('/api/assistant/runs/'+j.id+'/control',{accountId:j.owner,method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
      if(!live(j)||owner()!==j.owner)return false;
      j.held=data.held;j.plan=data.plan;
      if(command.op==='amend')j.stage=t('revising');
      if(j===here()&&!j.detached){
        const row=messages.querySelector('.assistant-message.bot:last-child');
        if(row&&j.plan.length)updateHarnessPlan(row,j.plan);
        const flow=row?.querySelector('.turn-flow');
        if(flow){
          flow.dataset.running=String(!j.held);
          const headline=flow.querySelector('.assistant-harness-summary');
          if(headline)headline.textContent=t(j.held?'held':command.op==='amend'?'revising':'running');
        }
      }
      render();return true;
    }catch(error){toast(mailaiSystemMessage(error.message),'warn');void restore();return false;}
    finally{j.changing=false;}
  }
  const controls=document.createElement('div');
  controls.className='run-options';
  bar.after(controls);
  function options(){
    const j=here();
    controls.hidden=!j||!input.value.trim();
    controls.innerHTML=(j?.editable&&live(j)?button('amend',j.id):'')+button('separate');
  }
  input.addEventListener('input',options);
  controls.onclick=async e=>{
    const key=e.target.closest('button')?.dataset.run;
    const text=input.value.trim(),j=here();
    if(!text||!j||!key)return;
    if(key==='amend'){
      editStep(j,true);return;
    }else if(key==='separate'){
      fresh();input.value=text;resizeAssistantInput();input.focus();return;
    }
    input.value='';resizeAssistantInput();options();
  };
  function editStep(j,amend){
    const initial=amend?input.value:'';
    open(amend?'amend':'addStep');
    const body=dialog.querySelector('.tool-body');
    body.innerHTML='<section><small>'+esc(t(amend?'reviseNote':'stepNote'))+'</small>'+
      '<textarea rows="3" maxlength="12000" aria-label="'+esc(t(amend?'amend':'addStep'))+'">'+esc(initial)+'</textarea>'+
      '<nav><button type="button" class="step-go">'+esc(t(amend?'confirmChange':'addStep'))+'</button></nav></section>';
    const field=body.querySelector('textarea'),go=body.querySelector('.step-go');
    field.focus();
    go.onclick=async()=>{
      const text=field.value.trim();
      if(!text)return field.focus();
      if(!live(j)||j.owner!==owner()){dialog.close();toast(t('changedPlan'),'warn');return;}
      if(amend){
        go.disabled=true;
        if(!await change(j,{op:'amend',text})){go.disabled=false;return;}
        if(j===here()&&input.value===initial){input.value='';resizeAssistantInput();options();}
        dialog.close();
      }else{
        if(j.queue.length>=20)return toast(t('limit'),'warn');
        j.queue.push({id:uid(),text});render();open('list');
      }
    };
  }
  function versions(ids){
    messages.querySelector('.branch-nav')?.remove();
    const index=ids.indexOf(assistantConversationId);
    if(ids.length<2||index<0)return;
    const nav=document.createElement('nav');
    nav.className='branch-nav';
    const pageButton=(key,icon)=>{
      const label=esc(t(key));
      return `<button type="button" aria-label="${label}" title="${label}">${xiaoyouIcon(icon)}</button>`;
    };
    nav.innerHTML=pageButton('prev','previous')+esc(t('version'))+' '+(index+1)+' / '+ids.length+pageButton('next','next');
    nav.firstElementChild.onclick=()=>loadAssistantConversation(ids[(index+ids.length-1)%ids.length]);
    nav.lastElementChild.onclick=()=>loadAssistantConversation(ids[(index+1)%ids.length]);
    messages.prepend(nav);
  }
  function branchLink(row,role,content){
    const edit=role==='user',link=document.createElement('button');
    link.type='button';link.className='branch-link';
    link.title=t(edit?'editBranch':'fork');link.setAttribute('aria-label',link.title);
    link.innerHTML='<svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8"><path d="'+
      (edit?'M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3':'M6 3v18M6 16Q18 16 18 6M13 9l5-5 4 5')+'"/></svg>';
    row.append(link);
    link.onclick=async()=>{
      const accountId=owner(),cid=assistantConversationId,revision=assistantRevision;
      if(!cid||!row.isConnected)return;
      if(here()&&row===messages.lastElementChild&&role==='assistant'&&live(here()))return toast(t('waitBranch'),'warn');
      const draft=edit?row.querySelector('.assistant-bubble').innerText.trim():input.value;
      open('version');
      const body=dialog.querySelector('.tool-body');
      body.innerHTML='<section><b>'+esc(link.title)+'</b><small>'+esc(t('forkNote'))+'</small>'+
        '<textarea rows="4" maxlength="12000" aria-label="'+esc(link.title)+'">'+esc(draft)+'</textarea>'+
        '<nav><button type="button" class="fork-go">'+esc(t('createBranch'))+'</button></nav></section>';
      const field=body.querySelector('textarea'),go=body.querySelector('.fork-go');
      field.focus();
      go.onclick=async()=>{
        if(revision!==assistantRevision||accountId!==owner()||!row.isConnected)return dialog.close();
        go.disabled=true;
        try{
          let mid=Number(row.dataset.messageId);
          if(!mid){
            const data=await api('/api/assistant/conversations/'+cid,{accountId});
            const pos=[...messages.querySelectorAll(':scope > .assistant-message')].indexOf(row);
            const match=data.messages[pos];
            if(match?.role!==role||match.content!==content)throw Error(t('forkChanged'));
            mid=match.id;
          }
          if(!dialog.open||revision!==assistantRevision||accountId!==owner())return;
          const created=await api('/api/assistant/conversations/'+cid+'/branch?message_id='+mid,{method:'POST',accountId});
          if(revision!==assistantRevision||accountId!==owner())return;
          dialog.close();
          await loadAssistantConversation(created.id);
          if(accountId!==owner()||assistantConversationId!==created.id)return;
          input.value=field.value;resizeAssistantInput();input.focus();options();
        }catch(error){go.disabled=false;toast(mailaiSystemMessage(error.message),'warn');}
      };
    };
  }
  context.onclick=()=>open('context');
  dialog.addEventListener('click',event=>{
    if(mode!=='context'||event.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)
      mailaiDismissDialog(dialog);
  });
  dialog.onclick=bar.onclick=handle;
  dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.stopPropagation();});
  window.addEventListener('online',restore);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&panel.classList.contains('layout-stable'))void restore();});
  document.addEventListener('mailai:language-changed',render);
  return {motion,summary,branchLink,versions,fresh,begin,observe,finish,leave,resolved,restore,recover,openList,focus,blocked,status,enqueue,render,setMailTools,busy:()=>!!here(),
    detached:c=>!!controllers.get(c)?.detached,
    background:()=>local().filter(j=>j.detached&&live(j)).length,
    forget:cid=>{for(const job of local())if(job.cid===cid)records.delete(recordKey(job.id));render();}};
})();
