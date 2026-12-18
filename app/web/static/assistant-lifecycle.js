/* Each stream and each confirmed write owns a separate lease. Only its own
   terminal event can release it. Progress refreshes never issue a write. */
window.mailaiLifecycle = (() => {
  const jobs = new Map();
  const root = document.getElementById('mail-assistant');
  const current = () => activeMailAccount()?.id;
  const busy = new Set(['understanding','reading','searching','analyzing','writing','executing']);
  const moods = {paused:'rest',understanding:'thinking',reading:'reading',searching:'search',analyzing:'linking',writing:'writing',
    executing:'working',partial:'warn',failed:'warn',interrupted:'warn',
    offline:'rest',unknown:'warn',applied:'done',answered:'done',stopped:'rest',cancelled:'rest'};
  let timer, notice, quiet, pendingRefresh, backgroundFinish;
  function clearNotice() {
    clearTimeout(quiet);
    notice = null;
    root.classList.remove('companion-finished');
  }
  function release(key) {
    const job = jobs.get(key);
    if (!job) return;
    jobs.delete(key);
    job.hint?.remove();
    job.meter?.remove();
    job.counter?.remove();
    job.finish?.();
    clearTimeout(job.poll);
  }
  function sync() {
    const owner = current();
    for (const [key,job] of jobs) {
      if (!key.isConnected || owner !== job.owner) release(key);
    }
    const all = [...jobs.values()].reverse();
    const running = all.filter(j => busy.has(j.state));
    if (!running.length) { clearInterval(timer); timer = null; }
    else if (!timer) timer = setInterval(tick,1000);
    const risk = assistantNotificationState(assistantAlerts);
    if(risk==='calm')delete root.dataset.mailRisk;
    else root.dataset.mailRisk=risk;
    const executing=running.find(j=>j.state==='executing');
    const tasks=window.mailaiRuns?.summary?.()||{};
    const background=tasks.background||0;
    if(background&&!backgroundFinish)backgroundFinish=window.mailaiCompanionWork?.begin();
    if(!background&&backgroundFinish){backgroundFinish();backgroundFinish=null;}
    for(const job of running){
      if(job.state==='executing')continue;
      if(tasks.currentHeld&&!job.pausedAt){
        job.pausedAt=Date.now();job.finish?.();job.finish=null;job.hint?.remove();job.slow=false;
      }else if(!tasks.currentHeld&&job.pausedAt){
        job.start+=Date.now()-job.pausedAt;job.changed=Date.now();job.pausedAt=0;
        job.finish=window.mailaiCompanionWork?.begin();
      }
    }
    root.dataset.background=String(background);
    root.dataset.pendingReview=String(tasks.reviews||0);
    const faceHost=document.querySelector('.assistant-head .assistant-mini');
    for(const host of [faceHost,document.getElementById('assistant-orb')]){
      if(!host)continue;
      let badge=host.querySelector('.run-badge');
      if(!background&&!tasks.held){badge?.remove();continue;}
      if(!badge){badge=document.createElement('b');badge.className='run-badge';host.append(badge);}
      const text=[background||'',tasks.held?'Ⅱ':''].filter(Boolean).join(' ');
      if(badge.textContent!==text)badge.textContent=text;
      badge.title=[background?background+' '+runCopy('running'):'',tasks.held?tasks.held+' '+runCopy('held'):''].filter(Boolean).join(' · ');
    }
    const urgent = ['failed','partial','interrupted','unknown'].includes(notice);
    // An alert has its own badge and must not replace the foreground activity.
    const state = executing ? 'executing' : tasks.currentHeld ? 'paused' : running[0]?.state ||
      (urgent ? notice : notice || (background ? 'analyzing' :
        tasks.held ? 'paused' : navigator.onLine===false ? 'offline' : risk));
    const label = state==='paused'?runCopy('held'):state==='danger' ? mailaiText('有高风险邮件待核实') :
      ['warn','calm'].includes(state) ? '' : state==='answered' ? mailaiText('整理好了，来看看') : turnFlowText(state);
    if (root.dataset.workState !== state) root.dataset.workState = state;
    const count=String((tasks.currentHeld?running.filter(j=>j.state==='executing').length:running.length)+background);
    if(root.dataset.workCount!==count)root.dataset.workCount=count;
    if (root.dataset.workLabel !== label) root.dataset.workLabel = label;
    const face = document.querySelector('.assistant-head .assistant-mini');
    if (face) face.title = label;
    window.mailaiFollow?.mood(moods[state] || state, true);
    if (!['answered','applied'].includes(state)) root.classList.remove('companion-finished');
  }
  function tick() {
    sync();
    const now = Date.now();
    for (const job of jobs.values()) {
      if (!busy.has(job.state)) continue;
      if(job.state!=='executing'&&window.mailaiRuns?.summary?.().currentHeld){
        job.hint?.remove();job.changed=now;job.slow=false;continue;
      }
      const seconds = Math.floor((now-job.start)/1000);
      const elapsed = job.flow?.querySelector('.assistant-harness-elapsed');
      if (elapsed && seconds >= 1) elapsed.textContent = seconds + 's';
      if (now-job.changed >= 12000 && !job.slow) {
        job.slow = true;
        const hint = document.createElement('small');
        hint.className = 'turn-wait';
        hint.setAttribute('role','status');
        hint.textContent = turnFlowText(job.state==='executing'?'waitingReceipt':'waitingData');
        if (job.flow) job.flow.querySelector('.assistant-progress-copy').append(hint);
        else (job.key.querySelector('.plan-note') || job.key).after(hint);
        job.hint = hint;
      }
    }
  }
  function progress(job, done, total) {
    if (!job || !Number.isSafeInteger(total) || total<1 || !Number.isSafeInteger(done) || done<0 || done>total) return;
    if (job.total===total && job.done===done) return;
    Object.assign(job,{done,total,changed:Date.now(),slow:false});
    job.hint?.remove();
    const host = job.flow?.firstElementChild || job.key.querySelector('.plan-note');
    if (!host) return;
    if (!job.meter) {
      const meter = document.createElement('progress');
      meter.className = 'turn-meter';
      meter.setAttribute('aria-label',turnFlowText('progress'));
      const elapsed = host.querySelector('.assistant-harness-elapsed');
      host.insertBefore(meter, elapsed);
      job.meter = meter;
    }
    job.meter.max = total;
    job.meter.value = done;
    job.meter.setAttribute('aria-valuetext',done+' / '+total);
    if (job.state==='executing') {
      const label = turnFlowText('executing') + ' · ' + done + '/' + total;
      const title = job.flow?.querySelector('.assistant-harness-summary');
      if (title) title.textContent = label;
      const note = job.key.querySelector('.plan-note');
      if (note && job.flow) note.textContent = label;
      else if (note) {
        if (!job.counter) {job.counter=document.createElement('span');note.prepend(job.counter);}
        job.counter.textContent=done+'/'+total+' · ';
      }
    }
  }
  function update(key, state, flow = key) {
    if (!key?.isConnected) {release(key);sync();return;}
    const old = jobs.get(key);
    if (old?.owner && old.owner!==current()) { release(key); sync(); return; }
    if (old?.state===state && busy.has(state)) return;
    if (busy.has(state) && key===flow && !old) document.querySelectorAll('.turn-retry').forEach(b=>b.remove());
    const start = old && busy.has(old.state) ? old.start+(old.pausedAt?Date.now()-old.pausedAt:0) : Date.now();
    if (old && busy.has(old.state) && !busy.has(state) && flow) {
      const duration = (Date.now()-start)/1000;
      const elapsed=flow.querySelector('.assistant-harness-elapsed');
      if(elapsed)elapsed.textContent = duration>=.4 ? duration.toFixed(1)+'s' : '';
    }
    old?.meter?.remove();
    old?.hint?.remove();
    clearNotice();
    if (busy.has(state)) {
      const job = {key,state,flow,start,changed:Date.now(),owner:current()};
      if (busy.has(state)) job.finish = old?.finish || window.mailaiCompanionWork?.begin();
      else old?.finish?.();
      jobs.set(key,job);
    } else {
      release(key);
      notice = state==='proposal' ? null : state==='review' ? 'answered' : state;
      quiet = setTimeout(()=>{clearNotice();sync();}, ['failed','partial','interrupted'].includes(state)?5000:1800);
    }
    sync();
    if (state===root.dataset.workState && ['answered','applied'].includes(state)) root.classList.add('companion-finished');
  }
  // Multiple receipts can arrive together. Serialize mailbox reads and retain
  // one trailing refresh when another write completes during a pending read.
  const syncing=new Map();
  async function mailbox(owner){
    if(!owner||owner!==current())return;
    const active=syncing.get(owner);
    if(active){active.again=true;return active.promise;}
    const batch={};
    syncing.set(owner,batch);
    batch.promise=(async()=>{
      do{
        batch.again=false;
        window.mailaiMailboxStore?.invalidate(owner);
        const results=await Promise.allSettled([loadData({silent:true}),loadMailboxFolders({quiet:true,force:true})]);
        if(owner!==current())return;
        if(results.some(r=>r.status==='rejected'||r.value===false))toast(runCopy('syncIssue'),'warn');
        window.mailaiWorkflowChanged?.();
        refresh(owner);
      }while(batch.again);
    })().catch(()=>{if(current()===owner)toast(runCopy('syncIssue'),'warn');})
      .finally(()=>syncing.delete(owner));
    return batch.promise;
  }
  function refresh(owner) {
    if(!owner||owner!==current())return;
    const library=document.querySelector('#outcome-library:not(.hidden) .result-body');
    clearTimeout(pendingRefresh);
    pendingRefresh = setTimeout(()=>{
      if (!owner || owner!==current()) return;
      window.mailaiCases?.updateBadge(owner);
      window.mailaiRefreshHarnessHud?.(true);
      window.assistantMail?.refresh();
      if (!assistantController) loadAssistantAlerts();
      if(library?.isConnected)window.mailaiOutcomes?.refreshVisible?.();
      document.dispatchEvent(new CustomEvent('mailai:action-settled',{detail:{account:owner}}));
    },120);
  }
  function action(node,state,flow) {
    if (!node.isConnected || (state!=='executing' && node.dataset.turnResult==='executing' && !jobs.has(node))) {
      release(node);sync();return;
    }
    update(node,state,flow);
    window.mailaiRuns?.resolved(node,state);
    if (state==='applied'||state==='partial') {
      refresh(current());
      if (node.matches('.follow-card,.case-center,.q-panel,.desk,[data-affects-tasks]')) window.mailaiTasksChanged?.(current(),{keepView:true});

    }
  }
  function reset() {
    document.dispatchEvent(new Event('mailai:assistant-reset'));
    document.querySelectorAll('.turn-retry').forEach(b=>b.remove());
    clearNotice();
    clearTimeout(pendingRefresh);
    for (const key of jobs.keys()) release(key);
    root.dataset.answerComplete = 'false';
    sync();
  }
  function stage(flow,state,counts) {
    if (!flow) return;
    update(flow,state);
    if (counts) progress(jobs.get(flow),counts.completed,counts.total);
  }
  // When a response is lost, recover by reading the stored plan only.
  async function inspect(owner,token,review=false) {
    return api('/api/assistant/mail-plans/'+encodeURIComponent(token)+'/status'+(review?'?review=true':''),{accountId:owner});
  }
  function watch(node,owner,token,restored=false) {
    const job = jobs.get(node);
    if (!job || !token) return;
    async function poll() {
      if (jobs.get(node)!==job || !node.isConnected || owner!==current()) return;
      try {
        const data = await inspect(owner,token);
        if (jobs.get(node)!==job || owner!==current()) return;
        if (data.state==='running') progress(job,data.completed,data.total);
        else if (restored) {
          if (data.plan) receipt(node,data.plan);
          else turnAction(node,'unknown');
          return;
        }
      } catch (_) { /* The write response remains authoritative. */ }
      if (jobs.get(node)===job) job.poll = setTimeout(poll,1500);
    }
    job.poll = setTimeout(poll,750);
  }
  function restore(bubble,owner,info) {
    const flow = ensureTurnFlow(bubble);
    const {state,completed,total,token} = info;
    const hint = state==='pending' ? 'review' : state==='done' ? 'applied' :
      state==='failed' ? (completed?'partial':'failed') : state==='running'?'executing':
      state==='cancelled'?'cancelled':'unknown';
    const caption = (hint==='partial'?turnFlowText(hint):planText(state)) + (state==='pending'||state==='expired'?'':' · '+completed+'/'+total);
    turnPhase(bubble,hint,caption,'',null,true);
    const button = window.mailaiSheet.launcher(bubble,owner,state==='pending'?'flow.reviewPlan':'flow.record',async body=>{
      if (body.dataset.loading) return;
      body.dataset.loading='1';
      try {
        const data = await inspect(owner,token,true);
        if (!body.isConnected || owner!==current()) return;
        if (data.plan) renderMailPlan(body,data.plan,owner,true);
        else body.textContent = planText(data.state)+' · '+data.completed+'/'+data.total;
      } catch(error) {body.textContent=mailaiSystemMessage(error.message);}
      finally {delete body.dataset.loading;}
    });
    bubble.querySelector('.assistant-turn-footer')?.before(button);
    if (hint==='executing') {
      action(button,'executing',flow);
      progress(jobs.get(button),completed,total);
      watch(button,owner,token,true);
    } else if (hint==='review') stage(flow,'review');
  }
  function reconnect() {
    sync();
    if (navigator.onLine===false || document.hidden) return;
    refresh(current());
    document.querySelectorAll('[data-check-plan]').forEach(button=>button.click());
  }
  window.addEventListener('online',reconnect);
  window.addEventListener('offline',sync);
  document.addEventListener('visibilitychange',reconnect);
  document.addEventListener('mailai:language-changed',sync);
  function heartbeat(bubble) {
    const job = jobs.get(bubble.querySelector('.turn-flow'));
    if (!job) return;
    job.changed = Date.now();
    if (job.slow) {job.slow=false;job.hint?.remove();}
  }
  function endStream(bubble) {
    const flow = bubble.querySelector('.turn-flow');
    release(flow);
    sync();
  }
  function retain(previous,bubble) {
    const answer = previous.querySelector('.assistant-answer');
    if (answer?.textContent.trim()) {
      const details = document.createElement('details');
      details.className = 'turn-previous';
      const title = document.createElement('summary');
      title.textContent = turnFlowText('previous');
      details.append(title,answer);
      bubble.querySelector('.turn-flow').append(details);
    }
    previous.remove();
    sync();
  }
  function retryLink(bubble, revision) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'turn-retry';
    button.textContent = turnFlowText('retry');
    button.onclick = () => {
      if (revision!==assistantRevision || assistantController) return;
      document.getElementById('assistant-retry').click();
    };
    bubble.append(button);
  }
  function receipt(node,plan) {
    const items = plan.batch ? plan.groups.flatMap(g=>g.items) : plan.steps.filter(s=>s.state!=='skipped');
    const done = items.filter(i=>['done','undone'].includes(i.state)).length;
    const state = plan.state==='done' ? 'applied' : plan.state==='cancelled' ? 'cancelled' :
      plan.state==='failed' ? (done ? 'partial' : 'failed') : 'unknown';
    const detail = [done+' / '+items.length,plan.error].filter(Boolean).join(' · ');
    turnAction(node,state,detail);
    const flow = node.closest('.assistant-bubble')?.querySelector('.turn-flow');
    if (flow && ['partial','applied'].includes(state)) {
      flow.querySelector('.assistant-harness-summary').textContent = turnFlowText(state)+' · '+done+'/'+items.length;
    }
  }
  function recover(node,owner,token,paint) {
    const valid = () => node.isConnected && owner===current();
    if (!valid()) return;
    turnAction(node,'unknown');
    node.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);
    const note = node.querySelector('.plan-note');
    note.textContent = turnFlowText('unknown');
    const button = document.createElement('button');
    button.dataset.checkPlan = '';
    button.type='button';
    button.textContent=turnFlowText('check');
    note.append(button);
    button.onclick = async event => {
      event.stopPropagation();
      if (!valid() || button.disabled) return;
      button.disabled=true;
      try {
        const data = await inspect(owner,token);
        if (!valid() || !button.isConnected) return;
        if (data.plan) {
          paint(data.plan);
          if (data.state==='failed') node.dataset.turnBusy='1';
          receipt(node,data.plan);
          if(['done','failed'].includes(data.state))await mailbox(owner);
        } else if(data.state==='running') {
          note.firstChild.textContent = turnFlowText('executing')+' · '+data.completed+'/'+data.total;
          setTimeout(()=>{if(valid()&&button.isConnected&&!document.hidden)button.click();},2000);
        }
      } catch (error) {
        if (valid()) note.firstChild.textContent = mailaiSystemMessage(error.message);
      } finally {button.disabled=false;}
    };
    button.click();
  }
  return {reset,stage,action,watch,sync,refresh,mailbox,retryLink,receipt,recover,restore,heartbeat,endStream,retain};
})();
