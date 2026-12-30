/* Local, account-bound work tables. Opening a draft never sends it. */
(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'agent-tasks';
  dialog.setAttribute('aria-labelledby','watch-title');
  document.body.append(dialog);
  const path = '/api/assistant/tasks';
  let accountId, task, timer, epoch = 0, page = 0;
  const pageSize = 100;
  const reviewText=key=>window.mailaiDelegation.reviewText(key);
  const labels = () => ({
    collection:mailaiText('材料收集与催交'), quotes:mailaiText('供应商报价对比'), project:mailaiText('项目进展跟踪'),
    weekly:mailaiText('工作周报'), unread:mailaiText('未读邮件统计'), cleanup:mailaiText('未读通知整理'), received:mailaiText('已收到'), missing:mailaiText('未找到'),
    unmatched:mailaiText('名单外'), review:mailaiText('待核实'), pending:mailaiText('待解析'), reply:mailaiText('仅回复'), incomplete:mailaiText('缺件'),
    active:mailaiText('跟进中'), paused:mailaiText('已暂停'), complete:mailaiText('已完成'), canceled:mailaiText('已取消'),
    pause:mailaiText('暂停'), resume:mailaiText('继续跟进'), cancel:mailaiText('停止跟进'), edit:mailaiText('编辑范围')
  });
  const current = () => accountId && accountId === activeMailAccount()?.id;
  const button = (action,text,value='') => `<button type="button" data-watch="${action}" data-value="${esc(String(value))}">${esc(text)}</button>`;
  const title = s => [s.recipe_title||labels()[s.skill],s.keyword].filter(Boolean).join(' · ');
  const countText = (counts,checklist) => {
    const names=labels();
    if(checklist)names.received=reviewText('files');
    return Object.entries(counts || {}).filter(([,n])=>n>0).map(([key,n])=>names[key]+' '+n).join(' · ');
  };
  const progress = x => [timing(x.spec),scanProgress(x)].filter(Boolean).join(" · ");
  const scanProgress = x => x.state!=='active' ? countText(x.counts,x.spec.materials?.length) : x.dirty ? mailaiText('正在更新') : x.partial || x.pending
    ? mailaiTemplate`正在核对 · ${x.scanned}/${x.total} 封` : countText(x.counts,x.spec.materials?.length);
  function summary(list=[]) {
    const active = list.filter(x=>x.state==='active');
    if (!active.length) {
      return `<section class="secretary-hub watch-preview watch-preview-empty"><div class="watch-empty-bar"><span><b>${esc(mailaiText('持续任务'))}</b><small>${esc(mailaiText('自动跟踪周报、材料催交或定时汇总'))}</small></span><button type="button" class="watch-empty-cta" data-watch-open="new">+ ${esc(mailaiText('新建持续任务'))}</button></div></section>`;
    }
    return `<section class="secretary-hub watch-preview"><header class="secretary-hub-head"><b>${esc(mailaiText('持续任务'))} · ${active.length}</b><div class="watch-head-links"><button type="button" data-watch-open="tasks">${esc(mailaiText('全部任务'))}</button><button type="button" data-watch-open="new">+ ${esc(mailaiText('新建'))}</button></div></header>
      <div class="watch-active-list">${active.slice(0,3).map(x=>`<button type="button" class="watch-active-row" data-watch-open="${esc(x.id)}"><b>${esc(title(x.spec))}</b><small>${esc((x.due?mailaiText('已到提醒时间')+' · ':'')+progress(x))}</small></button>`).join('')}</div></section>`;
  }
  const taskPanel = () => document.getElementById('task-library');
  let panelEpoch = 0, panelOwner = '';
  function resetPanel() {
    ++panelEpoch;
    panelOwner = '';
    const host = taskPanel();
    if (host) { host.replaceChildren(); host.removeAttribute('aria-busy'); }
  }
  async function showPanel() {
    const host = taskPanel();
    if (!host) return;
    resetPanel();
    panelOwner = activeMailAccount()?.id || '';
    if (!panelOwner) {
      host.innerHTML = `<div class="task-lib-body"><p class="task-lib-empty">${esc(mailaiText('请先选择邮箱账号'))}</p></div>`;
      return;
    }
    const ticket = panelEpoch;
    host.setAttribute('aria-busy', 'true');
    host.innerHTML = `<div class="task-lib-body"><p class="task-lib-empty" role="status">${esc(mailaiText('正在加载持续任务…'))}</p></div>`;
    try {
      const list = await api(path, {accountId: panelOwner});
      if (ticket !== panelEpoch || panelOwner !== activeMailAccount()?.id) return;
      const attention=x=>x.due?2:x.counts?.review||x.counts?.unmatched?1:0;
      const activeList = list.filter(x => x.state === 'active').sort((a,b)=>attention(b)-attention(a));
      const otherList = list.filter(x => x.state !== 'active');
      const renderCard = x => `<button type="button" class="task-lib-card is-${esc(x.state)}" data-task-open="${esc(x.id)}">
        <div class="task-lib-card-top">
          <b>${esc(title(x.spec))}</b>
          <span class="task-lib-state state-${esc(x.state)}">${esc(labels()[x.state])}</span>
        </div>
        <div class="task-lib-meta">
          ${x.spec.schedule ? `<span class="task-lib-pill">⏱ ${esc(timing(x.spec))}</span>` : ''}
          ${x.due ? `<span class="task-lib-pill is-due">${esc(mailaiText('已到提醒时间'))}</span>` : ''}
          <span>${esc(x.spec.start)} · ${esc(scanProgress(x))}</span>
        </div>
      </button>`;
      const templates = [
        {skill:'collection', title:mailaiText('材料收集与催交'), desc:mailaiText('核对谁交了附件、谁未交，一键拟写催交草稿')},
        {skill:'weekly', title:mailaiText('工作周报定时汇总'), desc:mailaiText('按周整理收件箱进展，支持定时生成 AI 报告')},
        {skill:'quotes', title:mailaiText('供应商报价对比'), desc:mailaiText('自动摘录各家金额、税率与交期，生成对比表')},
        {skill:'cleanup', title:mailaiText('未读通知整理'), desc:mailaiText('集中筛选未读系统推送，确认后批量标为已读')},
      ];
      host.innerHTML = `<div class="task-lib-body">
        <header class="task-lib-head">
          <div><h2>${esc(mailaiText('持续任务'))}</h2><small>${esc(activeMailAccount()?.user || '')}</small></div>
          <button type="button" data-task-reports>${esc(mailaiText('历史报告'))}</button>
          <button type="button" class="task-lib-primary" data-task-new>+ ${esc(mailaiText('新建任务'))}</button>
        </header>
        ${list.length ? `
          ${activeList.length ? `<section class="task-lib-section"><h3>${esc(mailaiText('进行中'))} · ${activeList.length}</h3><div class="task-lib-grid">${activeList.map(renderCard).join('')}</div></section>` : ''}
          ${otherList.length ? `<section class="task-lib-section"><h3>${esc(mailaiText('历史与已暂停'))} · ${otherList.length}</h3><div class="task-lib-grid">${otherList.map(renderCard).join('')}</div></section>` : ''}
        ` : `<section class="task-lib-zero">
          <div class="work-intro"><strong>${esc(mailaiText('还没有持续任务'))}</strong>
            <p>${esc(mailaiText('试着对小邮说「每周五下午五点帮我汇总周报」。'))}</p></div>
          <details class="task-choices"><summary>${esc(mailaiText('从模板开始'))}</summary>
          <div class="task-lib-templates">${templates.map(tpl => `<button type="button" class="task-lib-template" data-task-template="${esc(tpl.skill)}"><b>${esc(tpl.title)}</b><small>${esc(tpl.desc)}</small></button>`).join('')}</div>
          </details>
        </section>`}
        <p class="task-lib-note">${esc(mailaiText('任务仅在本机核对已同步邮件；发送催交与状态变更均需你手动确认。'))}</p>
      </div>`;
      // Keep the existing boards and controls reachable, but only expand work needing attention.
      const extra = label => {
        const group = document.createElement('details');
        group.className = 'task-choices';
        const caption = document.createElement('summary');
        caption.textContent = label;
        group.append(caption);
        host.querySelector('.task-lib-note').before(group);
        return caption;
      };
      window.mailaiCases?.mount(extra(mailaiText('事项与记录')),panelOwner,null,true);
      window.mailaiFollow?.list(extra(mailaiText('跟进偏好与记录')),panelOwner,true);
    } catch (err) {
      if (ticket === panelEpoch && panelOwner === activeMailAccount()?.id) {
        host.innerHTML = `<div class="task-lib-body"><p class="task-lib-empty">${esc(mailaiSystemMessage(err.message))}</p><button type="button" class="task-lib-primary" data-task-retry>${esc(mailaiText('重试'))}</button></div>`;
      }
    } finally {
      if (ticket === panelEpoch) host.removeAttribute('aria-busy');
    }
  }
  taskPanel()?.addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-task-reports')) return window.showSecretaryOutcomes();
    if (btn.hasAttribute('data-task-new')) return open('new');
    if (btn.hasAttribute('data-task-retry')) return showPanel();
    if (btn.dataset.taskTemplate) return open('new', {skill: btn.dataset.taskTemplate});
    if (btn.dataset.taskOpen) return open(btn.dataset.taskOpen);
  });
  function reset() {
    ++epoch;
    clearTimeout(timer);
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    accountId = task = null;
  }
  dialog.addEventListener('close',()=>{ if (!dialog.open) { reset(); window.reloadSecretaryWatches?.(); window.mailaiTaskLinks?.refresh(); } });
  function shell(heading, body) {
    dialog.innerHTML = `<header><div><small>${esc(activeMailAccount()?.user || '')}</small><h2 id="watch-title">${esc(heading)}</h2></div>
      <nav>${button('outcomes',mailaiText('历史报告'))}${button('home',mailaiText('全部任务'))}${button('new',mailaiText('新建任务'))}${button('close',mailaiT('dlg.close')||mailaiText('关闭'))}</nav></header>
      <p role="alert" hidden></p><main>${body}</main>`;
    if (!dialog.open) dialog.showModal();
  }
  async function request(suffix='', body=null) {
    const ticket = epoch;
    const result = await api(path+suffix,{accountId, ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
    if (!current() || ticket!==epoch) throw new DOMException('Stale','AbortError');
    return result;
  }
  async function run(fn) {
    if (dialog.hasAttribute('aria-busy')) return;
    const ticket=epoch;
    dialog.setAttribute('aria-busy','true');
    try { await fn(); }
    catch(err) {
      if (ticket!==epoch || !current() || err.name==='AbortError') return;
      if(task && dialog.querySelector('.watch-table')) {
        try {
          const latest=await request('/'+task.id);
          if(latest.revision!==task.revision) detail(latest);
        } catch { if (!current() || ticket!==epoch) return; }
      }
      const alert=dialog.querySelector('[role=alert]');
      if (alert) { alert.hidden=false; alert.textContent=mailaiSystemMessage(err.message); }
      else toast(mailaiSystemMessage(err.message),'warn');
    } finally {
      if (ticket===epoch) dialog.removeAttribute('aria-busy');
    }
  }
  async function home() {
    clearTimeout(timer);
    const list=await request();
    task=null;
    shell(mailaiText('持续任务'),`<p>${esc(mailaiText('在本机核对已同步邮件。暂停后保留进度，催交需逐封审阅并手动发送。'))}</p>
      <div class="watch-list">${list.map(x=>`<button type="button" data-watch="load" data-value="${esc(x.id)}">
      <span>${esc(title(x.spec))}<small>${esc(x.spec.start)} · ${esc(progress(x))}</small></span>
      <b>${esc(labels()[x.state])}</b></button>`).join('') || button('new',mailaiText('新建持续任务'))}</div>`);
  }
  const localDay = d => new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  const weeklyName='marketing-weekly-analysis';
  const days=()=>[mailaiText('每天'),mailaiText('每周一'),mailaiText('每周二'),mailaiText('每周三'),mailaiText('每周四'),mailaiText('每周五'),mailaiText('每周六'),mailaiText('每周日'),mailaiText('周一至周五')];
  const timing=s=>s.schedule?days()[s.schedule.weekdays?8:s.schedule.day+1]+' '+s.schedule.time:'';
  function scheduleFields(plan){
    return `<label>${esc(mailaiText('定时生成'))}<select name="frequency"><option value="">${esc(mailaiText('不定时生成'))}</option>
        ${days().map((day,i)=>`<option value="${i-1}" ${(plan?.weekdays?i===8:plan?.day===i-1)?'selected':''}>${esc(day)}</option>`).join('')}</select></label>
      <label hidden>${esc(mailaiText('本机时间'))}<input type="time" name="at" value="${esc(plan?.time||'17:00')}"></label>
      <label hidden>${esc(mailaiText('生成内容'))}<select name="mode">
        <option value="local">${esc(mailaiText('本机统计'))}</option>
        <option value="ai" ${plan?.mode==='ai'?'selected':''}>${esc(mailaiText('AI 分析报告'))}</option>
      </select></label>
      <section class="watch-plan" hidden><p></p><small>${esc(mailaiText('小邮运行时执行，错过多次只补最近一次。不会自动发信。'))}</small>
      <label><input type="checkbox" name="confirmed">${esc(mailaiText('我已确认范围和处理方式，同意定时生成'))}</label></section>`;
  }
  function adjustPlan(form,native){
    const f=form.elements, plan=form.querySelector('.watch-plan');
    for(const control of [f.keyword,f.due]){
      control.parentElement.hidden=native;
      control.disabled=native;
    }
    const freq=f.frequency;
    freq.options[0].disabled=freq.options[1].disabled=freq.options[8].disabled=native;
    if(native&&(!freq.value||freq.value==='-1'||freq.value==='7'))freq.value='4';
    const enabled=!!freq.value;
    f.at.required=f.confirmed.required=enabled;
    f.at.parentElement.hidden=plan.hidden=!enabled;
    const localOnly=['cleanup','unread'].includes(f.skill.value);
    f.mode.parentElement.hidden=!enabled||native||localOnly;
    if(localOnly)f.mode.value='local';
    if(f.preference){
      f.preference.parentElement.hidden=f.preference.disabled=localOnly||native;
    }
    f.confirmed.checked=false;
    const period=['-1','7'].includes(freq.value)?mailaiText('统计当天已同步的收件箱邮件。'):mailaiText('统计本周一至执行日已同步的收件箱邮件。');
    plan.querySelector('p').textContent=native?mailaiText('按执行日所在周生成营销周报 Excel 和 PPT。本机预览，不核验服务器，不调用模型。'):
      period+(!f.keyword.value.trim()&&f.skill.value==='weekly'?mailaiText('未填主题，将包含范围内的全部邮件。'):'')+(f.mode.value==='ai'?mailaiText('将匹配邮件的主题、日期、发件人名称和正文或附件节选分批交给已配置的模型，可能多次调用。'):mailaiText('仅在本机汇总核对数量，不调用模型。'));
  }
  function runHistory(runs){
    if(!runs?.length)return '';
    const states={ready:mailaiText('已生成'),waiting:mailaiText('待补充材料'),retry:mailaiText('等待重试'),failed:mailaiText('生成失败')};
    const reasons={changed:mailaiText('相关邮件有变化，请重新核对。'),skill:mailaiText('请检查技能是否已启用。'),
      busy:mailaiText('当前账号已有技能运行中'),weekly:mailaiText('技能运行未完成，请核对材料后重试'),
      model:mailaiText('请重新确认定时分析使用的模型'),failed:mailaiText('定时任务未完成，请检查任务设置。')};
    return `<details class="watch-runs"><summary>${esc(mailaiText('定时执行记录'))} · ${runs.length}</summary>
      ${runs.map((r,i)=>`<div><span><b>${esc(r.slot.replace('T',' ').slice(0,16))} · ${esc(states[r.state])}</b>
        <small>${esc(mailaiTemplate`结束于 ${r.finished.replace('T',' ')} · 耗时 ${r.seconds} 秒`)}
          ${r.scanned==null?'':' · '+esc(mailaiTemplate`核对 ${r.scanned} 封`)}</small>
        ${r.reason?`<small>${esc(reasons[r.reason])}</small>`:''}</span>
        ${r.run_id||r.mid?button('run-result',mailaiText('查看报告'),i):''}</div>`).join('')}</details>`;
  }
  function planStatus(s,plan,runs){
    if(!s.schedule)return '';
    const latest=runs?.findIndex(r=>r.slot===plan?.last_slot&&(r.run_id||r.mid))??-1;
    const states={scheduled:mailaiText('等待执行'),running:mailaiText('执行中'),retry:mailaiText('等待重试'),failed:mailaiText('生成失败'),ready:mailaiText('已生成'),waiting:mailaiText('待补充材料')};
    const mode={native:'Excel + PPT',local:mailaiText('本机统计'),ai:mailaiText('AI 分析报告')}[s.schedule.mode];
    return `<section class="watch-plan"><b>${esc(timing(s))} · ${esc(mode)}</b>
      ${plan?`<small>${esc(states[plan.state])} · ${esc(plan.wake_at?mailaiText('下次检查')+' '+plan.wake_at.replace('T',' ').slice(0,16):mailaiText('计划已结束'))}</small>
      ${plan.state==='failed'&&plan.last_slot?button('retry',mailaiText('重试本期')):''}
      ${latest>=0?button('run-result',mailaiText('查看报告'),latest):plan.conversation_id&&!runs?.length?button('conversation',mailaiText('查看报告'),plan.conversation_id):''}`:''}</section>`;
  }
  async function openResult(cid,mid){
    if(assistantController)throw Error(mailaiText('请等待当前对话完成后再分析。'));
    const owner=activeMailAccount()?.id;
    reset(); openAssistant(); window.showSecretaryChat?.();
    try{
      await loadAssistantConversation(cid,mid);
    }catch(err){
      if(owner===activeMailAccount()?.id)toast(mailaiSystemMessage(err.message),'warn');
    }
  }
  const resultKey=item=>item.kind+'-'+(item.run_id||item.mid);
  async function visitResult(item){
    const cid=item.cid||(await request('/outcomes/run/'+encodeURIComponent(item.run_id),{})).conversation_id;
    return openResult(cid,item.mid);
  }
  async function compare(items){
    const previews=await Promise.all(items.map(item=>request('/outcomes/preview?key='+encodeURIComponent(resultKey(item)))));
    const lines=previews.map(p=>(p.text||'').split('\n').filter(Boolean));
    const sets=lines.map(list=>new Set(list));
    shell(mailaiText('对比报告'),`<p>${esc(mailaiText('以下是两份已保存报告的节选。高亮显示仅在其中一份中出现的行。'))}</p>
      <div class="watch-comparison">${items.map((item,i)=>`<section><b>${esc(item.title)}</b>
        <small>${esc(item.at.replace('T',' '))}</small>
        <div class="watch-compare-lines">${lines[i].map(line=>sets[1-i].has(line)?`<p>${esc(line)}</p>`:`<p class="result-diff">${esc(line)}</p>`).join('')||`<p>${esc(mailaiText('待补充材料'))}</p>`}</div>
        <button type="button" data-visit="${i}">${esc(mailaiText('打开原报告'))}</button></section>`).join('')}</div>`);
    for(const b of dialog.querySelectorAll('[data-visit]'))b.onclick=()=>run(()=>visitResult(items[Number(b.dataset.visit)]));
  }
  async function compareLatest(queries){
    const groups=await Promise.all(queries.map(q=>request('/outcomes?latest=true&q='+encodeURIComponent(q))));
    const items=groups.length===1?groups[0].items.slice(0,2):groups.map(g=>g.items[0]);
    if(items.length===2&&items.every(Boolean)&&resultKey(items[0])!==resultKey(items[1]))return compare(items);
    await outcomes();
    const note=dialog.querySelector('[role=alert]');
    note.textContent=mailaiText('未找到两份不同的报告，请手动选择。');note.hidden=false;
  }
  async function outcomes(keyword='',offset=0,latest=false,chosen=new Map()){
    clearTimeout(timer);
    const result=await request('/outcomes?q='+encodeURIComponent(keyword)+'&offset='+offset+'&latest='+latest);
    task=null;
    if(latest&&result.items.length)return visitResult(result.items[0]);
    shell(mailaiText('历史报告'),`<form class="watch-find"><input type="search" name="keyword" maxlength="120" placeholder="${esc(mailaiText('搜索报告标题'))}" aria-label="${esc(mailaiText('搜索报告标题'))}" value="${esc(keyword)}"><button type="submit">${esc(mailaiText('搜索'))}</button></form>
      <p>${esc(mailaiText('打开原对话，查看来源、下载文件或继续追问。'))}</p>
      <div class="watch-pick"><small></small><button type="button" data-compare disabled>${esc(mailaiText('对比报告'))}</button></div>
      <div class="watch-list">${result.items.map((item,i)=>`<div class="watch-choice">
        <input type="checkbox" data-pick="${i}" aria-label="${esc(mailaiText('选择对比')+' '+item.title)}">
        <button type="button" data-result="${i}"><span>${esc(item.title)}<small>${esc(item.at.replace('T',' ').slice(0,16))} · ${esc(item.kind==='weekly'?mailaiText('营销周报'):mailaiText('分析报告'))}</small></span>
        <b>${esc(item.pinned?mailaiText('已固定'):item.state==='waiting'?mailaiText('待补充材料'):mailaiText('打开'))}</b></button></div>`).join('')||esc(mailaiText('暂无匹配的报告'))}</div>
      <nav>${offset?button('results-prev',mailaiText('上一页')):''}${result.more?button('results-next',mailaiText('下一页')):''}</nav>`);
    const form=dialog.querySelector('form');
    const submit=dialog.querySelector('[data-compare]');
    const picks=dialog.querySelectorAll('[data-pick]');
    function syncSelection(){
      submit.disabled=chosen.size!==2;
      dialog.querySelector('.watch-pick small').textContent=mailaiTemplate`选择两份报告对比 · 已选 ${chosen.size}/2`;
      for(const el of picks){
        el.checked=chosen.has(resultKey(result.items[Number(el.dataset.pick)]));
        el.disabled=!el.checked&&chosen.size===2;
      }
    }
    for(const el of picks)el.onchange=()=>{
      const item=result.items[Number(el.dataset.pick)];
      if(el.checked)chosen.set(resultKey(item),item);else chosen.delete(resultKey(item));
      syncSelection();
    };
    syncSelection();
    submit.onclick=()=>run(()=>compare([...chosen.values()]));
    form.onsubmit=e=>{e.preventDefault();run(()=>outcomes(form.elements.keyword.value.trim(),0,false,chosen));};
    for(const el of dialog.querySelectorAll('[data-result]'))el.onclick=()=>run(()=>visitResult(result.items[Number(el.dataset.result)]));
    for(const el of dialog.querySelectorAll('[data-watch^=results-]'))el.onclick=e=>{
      e.stopPropagation();run(()=>outcomes(keyword,offset+(el.dataset.watch==='results-prev'?-30:30),false,chosen));
    };
  }
  async function editor(spec={},editing=false) {
    const ticket=epoch;
    if(spec.delegation) {
      const notice=spec.notice_id?await request('/notice/'+spec.notice_id):null;
      spec=window.mailaiDelegation.prefill(spec,notice);
    }
    const preferences=await request('/preferences');
    let available=[];
    if(!editing){
      try{
        const catalog=await api('/api/assistant/skills',{accountId});
        available=catalog.filter(s=>s.enabled&&(s.name===weeklyName||(!['native','workiq'].includes(s.base)&&s.runtime?.model!=='none')));
      }catch(err){
        if(current()&&ticket===epoch)toast(mailaiSystemMessage(err.message),'warn');
      }
      if(!current()||ticket!==epoch)return;
    }
    clearTimeout(timer);
    const today=new Date();
    today.setDate(today.getDate() - (today.getDay()+6)%7);
    const hasOpen = selectedEmailId>0 && (!selectedEmailAccountId || selectedEmailAccountId===accountId);
    shell(editing?mailaiText('编辑范围'):spec.recipe_title||mailaiText('新建持续任务'),`<form class="watch-form">
      ${available.length?`<label>${esc(mailaiText('使用技能（可选）'))}<select name="binding">
        <option value="">${esc(mailaiText('不使用技能'))}</option>
        ${available.map(s=>`<option value="${esc(s.name)}">${esc(s.title)}</option>`).join('')}</select></label>`:''}
      <label>${esc(mailaiText('工作类型'))}<select name="skill">${['collection','quotes','project','weekly','cleanup','unread'].map(k=>`<option value="${k}" ${k===spec.skill?'selected':''}>${esc(labels()[k])}</option>`).join('')}</select></label>
      <label>${esc(mailaiText('邮件主题包含'))}<input name="keyword" maxlength="120" value="${esc(spec.keyword || '')}"></label>
      <label>${esc(mailaiText('开始日期'))}<input name="start" type="date" required value="${esc(spec.start || localDay(today))}"></label>
      <label>${esc(mailaiText('结束日期（留空持续跟进）'))}<input name="end" type="date" value="${esc(spec.end||'')}"></label>
      <label class="watch-deadline">${esc(reviewText('deadline'))}<input name="deadline" type="datetime-local" value="${esc(spec.deadline?.slice(0,16)||'')}"></label>
      <label>${esc(mailaiText('简报提醒时间（可选）'))}<input name="due" type="datetime-local" value="${esc(spec.due?.slice(0,16)||'')}"></label>
      <small class="watch-timing">${esc(reviewText('timing'))}</small>
      <div class="watch-roster"><label>${esc(mailaiText('应交名单（邮箱地址，用逗号或换行分隔）'))}<textarea name="roster" rows="4" maxlength="26000">${esc((spec.roster||[]).join('\n'))}</textarea></label>
      <div class="watch-count-only" hidden><small>${esc(reviewText('noRoster'))}</small>
        <label class="watch-consent"><input type="checkbox">${esc(reviewText('countOnly'))}</label></div>
      <input type="hidden" name="notice_id" value="${Number(spec.notice_id)||''}">
      ${hasOpen?button('notice',mailaiText('从当前通知提取收件人'),selectedEmailId):''}
      <small>${esc(mailaiText('请核实名单和主题，群组地址不会自动展开。未填名单时仅列收到的材料。'))}</small>
      <label>${esc(mailaiText('应交材料（可选）'))}<input name="materials" maxlength="1100" aria-describedby="watch-materials-tip" value="${esc((spec.materials||[]).join(', '))}"></label>
      <small id="watch-materials-tip">${esc(mailaiText('用逗号分隔文件名，如合同、验收表。最多 12 项，留空时只检查有无可读附件。'))}</small></div>
      <p>${esc(mailaiText('按主题和日期分批核对当前收件箱的已同步邮件。附件只在本地提取节选。'))}</p>
      ${scheduleFields(spec.schedule)}
      ${preferences.length?`<label class="watch-pref">${esc(mailaiText('AI 报告偏好（可选）'))}
        <select name="preference"><option value="">${esc(mailaiText('不使用长期记忆'))}</option>
        ${preferences.map(r=>`<option value="${r.id}" ${spec.report_preference?.id===r.id&&spec.report_preference?.revision===r.revision?'selected':''}>${esc(r.preference)}</option>`).join('')}</select>
        <small>${esc(mailaiText('仅在生成 AI 报告时将选中的偏好交给模型。关闭记忆、修改或删除这条偏好后停止使用。'))}</small></label>`:''}
      <footer><button class="watch-primary" type="submit">${esc(editing?mailaiText('保存并重新核对'):mailaiText('开始跟进'))}</button></footer></form>`);
    const form=dialog.querySelector('form'), f=form.elements;
    const countOnly=form.querySelector('.watch-count-only'),onlyReceived=countOnly.querySelector('input');
    function rosterStatus(){
      const missing=f.skill.value==='collection'&&!/[^,，;；\s]/u.test(f.roster.value);
      countOnly.hidden=!missing;
      onlyReceived.required=missing;
      if(!missing)onlyReceived.checked=false;
    }
    f.roster.addEventListener('input',rosterStatus);
    if(spec.recipe){f.skill.disabled=true;if(f.binding)f.binding.parentElement.hidden=true;}
    if(spec.schedule&&f.binding&&!spec.recipe&&spec.skill!=='unread'){
      const topic=spec.keyword?.toLowerCase();
      const matches=available.filter(s=>s.name!==weeklyName&&topic&&
        [s.title,s.name,s.keyword].some(v=>v?.length>=2&&v.toLowerCase()===topic));
      if(spec.preferWeekly&&available.some(s=>s.name===weeklyName))f.binding.value=weeklyName;
      else if(matches.length===1&&(!spec.quoted||matches[0].keyword===spec.keyword))f.binding.value=matches[0].name;
      else if(matches.length>1){
        for(const option of f.binding.options)if(option.value&&!matches.some(s=>s.name===option.value))option.hidden=true;
        f.binding.parentElement.insertAdjacentHTML('beforeend',`<small>${esc(mailaiText('匹配到多个技能，请选择一个或保留不使用技能。'))}</small>`);
      }
    }
    const native=()=>(spec.recipe||f.binding?.value)===weeklyName;
    const general=()=>spec.instruction_only||available.some(s=>s.name===(spec.recipe||f.binding?.value)&&s.base==='instruction');
    const refreshPlan=()=>{
      const only=Boolean(general());
      if(only){
        if(!f.frequency.value)f.frequency.value='-1';
        f.mode.value='ai';
      }
      adjustPlan(form,native());
      f.frequency.options[0].disabled=native()||only;
      f.mode.disabled=only;
      f.skill.parentElement.hidden=only;
      if(only)form.querySelector('.watch-plan p').textContent+=mailaiText('仅按技能指令分析邮件节选，不执行脚本或调用工具。');
    };
    f.frequency.onchange=f.mode.onchange=f.keyword.oninput=refreshPlan;
    form.addEventListener('input',event=>{if(event.target!==f.confirmed)f.confirmed.checked=false;});
    function adjust() {
      form.querySelector('.watch-roster').hidden=f.skill.value!=='collection';
      f.deadline.parentElement.hidden=f.deadline.disabled=f.skill.value!=='collection';
      form.querySelector('.watch-timing').hidden=f.deadline.disabled;
      rosterStatus();
      refreshPlan();
      f.keyword.required=general()||!['weekly','cleanup','unread'].includes(f.skill.value);
    }
    let manual;
    if(f.binding)f.binding.onchange=()=>{
      if(!f.skill.disabled)manual={skill:f.skill.value,keyword:f.keyword.value};
      const selected=available.find(s=>s.name===f.binding.value);
      f.skill.disabled=!!selected;
      f.skill.value=native()||general()?'weekly':selected?.base||manual.skill;
      f.keyword.value=selected?.keyword??manual.keyword;
      adjust();
    };
    f.skill.onchange=adjust;
    if(f.binding?.value)f.binding.onchange();else adjust();
    if(spec.handoff)window.mailaiAgentHandoff.mount(form,spec.handoff);
    if(spec.delegation)window.mailaiDelegation.review(form,spec);
    form.onsubmit=e=>{
      e.preventDefault();
      if(!form.reportValidity()||!current())return;
      run(async()=>{
        const data=Object.fromEntries(new FormData(form));
        data.skill=f.skill.value;
        const pref=preferences.find(r=>String(r.id)===data.preference);
        if(pref)data.report_preference={id:pref.id,revision:pref.revision};
        delete data.preference;
        const selected=available.find(s=>s.name===data.binding);
        if(f.frequency.value)data.schedule={mode:native()?'native':f.mode.value,day:f.frequency.value==='7'?-1:Number(f.frequency.value),weekdays:f.frequency.value==='7',time:f.at.value,confirmed:f.confirmed.checked};
        for(const key of ['binding','at','frequency','mode','confirmed'])delete data[key];
        if(selected)Object.assign(data,{recipe:selected.name,recipe_digest:selected.digest});
        else if(spec.recipe)Object.assign(data,{recipe:spec.recipe,recipe_digest:spec.recipe_digest});
        data.notice_id=data.skill==='collection'?Number(data.notice_id)||null:null;
        data.materials=data.skill==='collection'?f.materials.value.split(/[,，、;；\n]/).map(name=>name.trim()).filter(Boolean):[];
        if(!editing && spec.handoff?.accountId===accountId){
          const {origin_mid,origin_mail_id}=spec.handoff;
          if(origin_mid)data.origin_mid=origin_mid;
          if(origin_mail_id)data.origin_mail_id=origin_mail_id;
        }
        const created=editing?await mutate('edit',{data}):await request('',data);
        if(spec.delegation)window.mailaiDelegation.completed(spec);
        detail(created);
      });
    };
  }
  const mutate=(action,more={})=>request('/'+task.id,{action,revision:task.revision,...more});
  function output(row) {
    return [row.excerpt,...row.files.map(f=>f.name+' · '+(f.excerpt || labels()[f.state] || mailaiText('待核实')))].filter(Boolean).join('\n');
  }
  const reportIds = rows => rows.filter(row=>row.email_id&&row.state==='received').flatMap(row=>row.source_ids||[row.email_id]);
  function evidence(row,messages,active) {
    const reason=row.review_reason==='subject_changed'?reviewText('changedSubject'):
      row.review_reason==='processing'?reviewText('processing'):
      row.review_reason==='revision'?reviewText('version'):'';
    const notice=reason?'<strong>'+esc(reason)+'</strong>':'';
    if(!row.materials&&notice&&!row.email_id)return notice;
    if(!row.materials)return notice+`${row.email_id?button('source',row.subject||mailaiText('（无主题）'),row.email_id):'—'}<div>${esc(output(row))}</div>`;
    const list=notice+
      row.materials.map(item=>window.mailaiDelegation.material(item,labels()[item.state])).join('');
    if(!messages?.length)return list;
    return list+`<details><summary>${esc(mailaiText('来源邮件'))} · ${messages.length}</summary>${messages.map(m=>
      `<p>${button('source','#'+m.email_id+' '+(m.subject||mailaiText('（无主题）')),m.email_id)}
      ${active?button('exclude',mailaiText('排除'),m.email_id):''}</p><div>${esc(output(m))}</div>`).join('')}</details>`;
  }
  function detail(value) {
    if (value.id!==task?.id) page=0;
    task=value;
    clearTimeout(timer);
    const {spec:s,result:r,state,history}=task, rows=r.rows||[], active=state==='active';
    const actions=active?['edit','pause','complete','cancel']:state==='paused'?['edit','resume','cancel']:['resume'];
    const changes=new Set(history[0]?.changes || []);
    page=Math.max(0,Math.min(page,Math.ceil(rows.length/pageSize)-1));
    const start=page*pageSize;
    const incomplete=r.partial||r.pending||(active&&task.dirty);
    const pending=active&&incomplete;
    const eligible=reportIds(rows);
    const submissions=new Map();
    for(const m of r.submissions||[]){
      if(!submissions.has(m.address))submissions.set(m.address,[]);
      submissions.get(m.address).push(m);
    }
    const canAnalyze=s.skill!=='unread'&&active&&!pending&&eligible.length>0;
    const report=incomplete?null:r.report;
    const head=[mailaiText('联系人'),mailaiText('核对结果'),mailaiText('邮件与材料节选'),mailaiText('操作')];
    const native=s.schedule?.mode==='native';
    const checklist=s.skill==='collection'&&s.materials?.length;
    const statusLabel=key=>checklist&&key==='received'?reviewText('files'):labels()[key];
    const tools=`<div class="watch-tools">${active&&!native?button('refresh',mailaiText('重新核对')):''}${actions.map(k=>button(k,k==='complete'?mailaiText('标记完成'):labels()[k])).join('')}
      ${rows.length&&!incomplete?button('export',mailaiText('导出 Excel')):''}${canAnalyze?button('analyze',s.skill==='cleanup'?mailaiText('准备整理建议'):mailaiText('交给小邮分析')):''}${canAnalyze&&s.skill!=='cleanup'?button('report',report?mailaiText('重新生成报告'):mailaiText('生成 AI 报告')):''}</div>
      ${planStatus(s,task.plan,task.runs)}${runHistory(task.runs)}`;
    if(native){
      shell(title(s),tools);
      if(active)poll();
      return;
    }
    shell(title(s),`${tools}
      <p class="watch-save" role="status" hidden></p>
      ${canAnalyze&&s.skill!=='cleanup'?`<small>${esc(mailaiTemplate`分析或生成报告会将 ${eligible.length} 封已收到邮件的主题、日期、发件人名称和正文或附件节选交给已配置的模型。`)}</small>`:''}
      ${canAnalyze&&s.skill!=='cleanup'&&eligible.length>20?`<small>${esc(mailaiTemplate`分 ${Math.ceil(eligible.length/20)} 批分析后再合并结论，将多次调用模型。`)}</small>`:''}
      ${report?`<section class="watch-report"><b>${esc(mailaiText('分析报告'))} · v${report.revision} · ${report.used}/${eligible.length} ${esc(mailaiText('封邮件'))}</b>
        <small>${esc(report.at.replace('T',' '))} · ${esc(mailaiText('根据节选生成，请打开原信核实。'))}</small>
        ${report.conversation_id?button('conversation',mailaiText('查看报告'),report.conversation_id):''}
        ${report.points.map(p=>`<p>${esc(p.text)} ${p.ids.map(id=>button('source','#'+id,id)).join(' ')}</p>`).join('')}
        </section>`:''}
      ${s.skill==='unread'? `<p>${esc(mailaiTemplate`范围内未读邮件共 ${r.total||0} 封`)}</p>`:''}
      <p>${esc(labels()[state])} · ${esc(s.start)} — ${esc(s.end||mailaiText('至今'))} · ${r.scanned||0}/${r.total||0} ${esc(mailaiText('封邮件'))}
      ${s.deadline?' · '+esc(reviewText(new Date(s.deadline)<new Date()?'missed':'deadline')+' '+s.deadline.replace('T',' ').slice(0,16)):''}
      ${s.due?' · '+esc((r.due?mailaiText('已到提醒时间'):mailaiText('提醒时间'))+' '+s.due.replace('T',' ').slice(0,16)):''} · v${task.revision}</p>
      <small class="watch-checked">${esc(task.checked_at?reviewText('checked')+' '+task.checked_at.replace('T',' ').slice(0,16):reviewText('waiting'))} · ${esc(reviewText('boundary'))}</small>
      ${canAnalyze&&s.skill==='cleanup'&&eligible.length>20?`<p>${esc(mailaiText('每次最多选择 20 封通知，确认后才会标为已读。'))}</p>`:''}
      <div class="watch-stats">${Object.entries(r.counts||{}).map(([k,n])=>`<span data-state="${k}">${esc(statusLabel(k))} <b>${n}</b></span>`).join('')}</div>
      ${pending?`<p role="status">${esc(mailaiText('正在分批核对，新结果会自动更新。'))}</p>`:''}
      ${r.partial&&!active?`<p>${esc(mailaiText('核对尚未完成，请继续跟进。'))}</p>`:''}
      ${s.skill==='collection'?`<p>${esc(checklist?reviewText('check')+(r.counts?.missing||r.counts?.incomplete?' '+reviewText('scopeNote'):''):mailaiText('按发件人保留最新材料。已收到表示有可读附件，请核对内容。未找到仅指当前范围。'))}</p>`:''}
      ${rows.length>pageSize?`<nav>${page?button('page',mailaiText('上一页'),page-1):''}
        <small>${start+1}–${Math.min(start+pageSize,rows.length)} / ${rows.length}</small>
        ${start+pageSize<rows.length?button('page',mailaiText('下一页'),page+1):''}</nav>`:''}
      <div class="watch-table"><table><thead><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(start,start+pageSize).map((row,i)=>`<tr data-state="${row.state}"><td>${esc(row.name||'')}<small>${esc(row.address||'—')}</small>
        ${history.length>1&&changes.has(['collection','quotes'].includes(s.skill)?row.address:String(row.email_id))?`<em>${esc(mailaiText('有更新'))}</em>`:''}</td>
        <td><strong>${esc(statusLabel(row.state))}</strong><small>${esc(row.date?.slice(0,10)||'')}</small>${row.versions>1?`<small>${row.versions} ${esc(mailaiText('封邮件'))}</small>`:''}</td>
        <td>${evidence(row,submissions.get(row.address),active)}</td>
        <td>${active && row.email_id && !row.materials?button('exclude',mailaiText('排除'),row.email_id):''}
        ${active && ['missing','incomplete'].includes(row.state) && s.roster.includes(row.address) && !pending && !r.partial?button('draft',mailaiText('审阅催交草稿'),start+i):''}</td></tr>`).join('')}</tbody></table></div>
      ${!rows.length?`<p>${esc(mailaiText('当前范围没有匹配的邮件'))}</p>`:''}
      ${active?s.excluded.map(id=>button('restore',mailaiText('恢复邮件')+' #'+id,id)).join(''):''}
      <details><summary>${esc(mailaiText('最近的核对记录'))}</summary>${history.map(h=>`<p>v${h.revision} · ${esc(h.at.replace('T',' '))} · ${esc(countText(h.counts,checklist))}<small>${esc(h.changes.join(' · '))}</small></p>`).join('')}</details>`);
    if(s.skill==='collection'&&s.materials?.length)window.mailaiDelegation.progress(dialog,task);
    if (active) poll(pending?5500:20000);
  }
  function poll(delay=20000) {
    timer=setTimeout(()=>{
      if (dialog.hasAttribute('aria-busy')) return poll(1000);
      run(async()=>{
        const next=await request('/'+task.id);
        if (next.revision!==task.revision || next.dirty!==task.dirty || JSON.stringify(next.plan)!==JSON.stringify(task.plan)) detail(next);
        else if (next.dirty || next.result.pending || next.result.partial) detail(await mutate('advance'));
        else poll();
      });
    },delay);
  }
  function exportTable(el) {
    const payload = {title:title(task.spec),headers:[mailaiText('联系人'),mailaiText('核对结果'),mailaiText('邮件主题'),mailaiText('邮件与材料节选'),mailaiText('来源')],
      task_id:task.id,revision:task.revision,labels:labels()};
    const ticket=epoch;
    return saveAssistantTable(el,accountId,payload,()=>current()&&ticket===epoch,(text,status)=>{
      const note=dialog.querySelector('.watch-save');
      note.textContent=text;
      note.hidden=false;
      note.setAttribute('role',status==='error'?'alert':'status');
    });
  }
  dialog.addEventListener('click',event=>{
    const el=event.target.closest('[data-watch]');
    if (!el||!current()) return;
    const action=el.dataset.watch, value=el.dataset.value;
    if(action==='close') return reset();
    run(async()=>{
      if(action==='outcomes')return outcomes();
      if(action==='run-result'){
        const row=task.runs[Number(value)];
        return visitResult({cid:row.run_id?null:row.conversation_id,mid:row.run_id?null:row.mid,run_id:row.run_id});
      }
      if(action==='conversation')return openResult(Number(value));
      if(action==='home') return home();
      if(action==='new') return editor();
      if(action==='edit') return editor(task.spec,true);
      if(action==='load') return detail(await request('/'+value));
      if(action==='source') { reset(); return goToAssistantEmail(Number(value)); }
      if(action==='notice'){
        const hint=await request('/notice/'+value), f=dialog.querySelector('form').elements;
        f.keyword.value=hint.subject.slice(0,120);
        window.mailaiDelegation.contacts(f,hint);
        f.roster.dispatchEvent(new Event('input',{bubbles:true}));
        if(hint.date)f.start.value=hint.date;
        f.notice_id.value=value;
        f.keyword.dispatchEvent(new Event('input',{bubbles:true}));
        f.confirmed.checked=false;
        return;
      }
      if(action==='draft'){
        const seed=await mutate('draft',{address:task.result.rows[Number(value)].address,language:currentI18nLanguage().startsWith('en')?'en':'zh-CN'});
        const id=accountId;
        reset();
        return openCompose({account_id:id,to_addr:seed.to_addr,subject:seed.subject,collection_ref:seed.collection_ref,
          message_html:esc(seed.body_text).replace(/\n/g,'<br>'),assistant_review:true});
      }
      if(action==='report'){
        el.textContent=mailaiText('正在生成报告…');
        try { detail(await mutate('report')); }
        finally { el.textContent=mailaiText('生成 AI 报告'); }
        return;
      }
      if(action==='page'){page=Number(value);return detail(task);}
      if(action==='export') return exportTable(el);
      if(action==='analyze'){
        if(task.spec.skill==='cleanup'){
          const result=await mutate('cleanup');
          reset(); openAssistant(); window.showSecretaryChat?.();
          return loadAssistantConversation(result.conversation_id);
        }
        const ids=reportIds(task.result.rows);
        if(!ids.length) throw Error(mailaiText('请重新核对提交情况'));
        const prompt={quotes:mailaiText('对比这些邮件的附件，列出金额、税率、币种、交期和来源，标明无法核实的字段。'),
          project:mailaiText('汇总这些邮件中的项目进展，按时间列出决策、风险和下一步，附原信引用。'),
          weekly:mailaiText('汇总这些邮件和附件为工作周报，区分成果、风险和计划，附原信引用。'),
          collection:mailaiText('汇总这些邮件的附件，按发件人整理关键内容并标注原信和缺失信息。')}[task.spec.skill];
        if(assistantController)throw Error(mailaiText('请等待当前对话完成后再分析。'));
        const taskRef={id:task.id,revision:task.revision};
        reset(); openAssistant(); resetAssistantConversation();
        return askAssistant(prompt,ids,[],[],false,{taskRef});
      }
      detail(await mutate(action,{email_id:Number(value)||null}));
    });
  });
  function open(id='',spec={}) {
    reset();
    dialog.removeAttribute('aria-busy');
    accountId=activeMailAccount()?.id;
    if(!accountId) return;
    run(async()=>id==='compare'?compareLatest(spec.queries):id==='outcomes'?outcomes(spec.keyword,0,spec.latest):id==='new'?editor(spec):id?detail(await request('/'+id)):home());
  }
  function scheduledDraft(q){
    const match=q.match(/^(?:小邮[，, ]*)?(?:请)?(?:帮我)?(?:设置|新建|从今天起)?(?:一个)?(每天|每日|每个?工作日|周一到周五|周一至周五|每(?:周|星期)[一二三四五六日天])\s*(?:(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2}|[零一二三四五六七八九十两]{1,3})(?:[:：](\d{2})|点(半|\d{1,2}分?)?))?[，, ]*(?:请)?(?:帮我|为我|给我)?(?:自动|定时)?(?:生成|制作|汇总|整理|统计|分析|总结|盘点|梳理|核对|做|出一份)(.+?)[。！!]*$/u);
    if(!match||/[?？吗]|发送|转发|发给|删除|标记|不要|取消|提醒|上周|昨天|下周|上月|每月/u.test(q))return null;
    const [,freq,period,h,mm,minutes,topic]=match;
    const digits='零一二三四五六七八九';
    const number=v=>!v?0:v==='两'?2:digits.indexOf(v);
    if(h&&!/^(?:\d{1,2}|[零一二三四五六七八九两]|[一二]?十[一二三四五六七八九]?)$/u.test(h))return null;
    const parts=h?.split('十');
    let hour=!h?17:/^\d+$/.test(h)?Number(h):parts.length===2?(number(parts[0])||1)*10+number(parts[1]):number(h);
    if(period&&hour<12&&/下午|晚上|中午/.test(period))hour+=12;
    if(hour===12&&/凌晨|上午|早上/.test(period))hour=0;
    const minute=Number(mm||(minutes==='半'?30:minutes?.replace('分',''))||0);
    if(hour<0||hour>23||minute>59)return null;
    const weekdays=/工作日|周一[到至]周五/.test(freq);
    const day=weekdays||freq.length===2?-1:'一二三四五六日'.indexOf(freq.slice(-1).replace('天','日'));
    const time=[hour,minute].map(n=>String(n).padStart(2,'0')).join(':');
    const subject=topic.replace(/^(?:一下子|一下|一份|一张|一遍|下(?=这周|本周|今天|营销|销售))\s*/u,'').trim();
    const unread=/^(?:(?:今天|本日|本周|当前|收件箱|所有|全部|的|一共|有|多少封)\s*)*未读(?:的)?(?:邮件|来信|信件)?(?:数|数量|总数|有多少封)?$/u.test(subject);
    if(!subject||/[，,。]\s*(?:然后|再|并且|同时|最后)/u.test(subject))return null;
    const keyword=unread?'':subject.match(/[「“"]([^」”"]+)[」”"]/u)?.[1]||subject.replace(/^(本周|这周|今天|本日|所有|收件箱)(的)?/u,'').replace(/(的)?(邮件|收件箱)$/u,'').trim();
    if(keyword.length>120)return null;
    return {skill:unread?'unread':/项目/u.test(keyword)?'project':/报价/u.test(keyword)?'quotes':'weekly',
      keyword,quoted:/[「“"]/.test(subject),preferWeekly:day>=0&&/^(?:营销|销售|业务)(?:人员|团队|部)?(?:的)?(?:工作)?周报(?:智能分析)?$/u.test(keyword),
      schedule:{day,time,weekdays,mode:unread||/统计/.test(q)||!_systemConfig?.model?.verified?'local':'ai'}};
  }
  function command(question) {
    const q=String(question||'').trim();
    if(window.mailaiDelegation.command(q))return true;
    if(/^(?:请|帮我)?(?:打开|查看)?(?:我的)?(?:历史报告|成果中心)[。！!]?$/u.test(q)){openAssistant();window.showSecretaryOutcomes();return true;}
    const pair=q.match(/^(?:请|帮我)?(?:对比|比较)(?:一下)?[「“"]([^」”"]{1,120})[」”"](?:和|与|、)[「“"]([^」”"]{1,120})[」”"](?:的)?(?:报告|成果)[。！!]?$/u);
    if(pair){open('compare',{queries:pair.slice(1)});return true;}
    const recent=q.match(/^(?:请|帮我)?(?:对比|比较)(?:一下)?(?:最近|上)(?:两|2)(?:份|次|期)(?:的)?(?:[「“"]([^」”"]{1,120})[」”"]|(营销周报|工作周报|项目进展|报价对比|报告|成果))[。！!]?$/u);
    if(recent){open('compare',{queries:[recent[1]||(/报告|成果/.test(recent[2])?'':recent[2])]});return true;}
    const last=q.match(/^(?:请|帮我)?(?:打开|继续|查看)上次的?(?:[「“"]([^」”"]+)[」”"]|(营销周报|工作周报|项目进展|报价对比|报告|成果))[。！!]?$/u);
    if(last){open('outcomes',{keyword:last[1]||(/报告|成果/.test(last[2])?'':last[2]),latest:true});return true;}
    if(/(?:持续跟进|帮我跟进)(?:这封|这件|此事|这个合同|$)|帮我盯(?:一下|住|着)/u.test(q))return false;
    if(/多人协同|各部门.*提交情况|聚合事项|建立事项|行动中心|我的承诺/.test(q))return false;
    const draft=scheduledDraft(q);
    if(draft){open('new',draft);return true;}
    if (/^(?:小邮[，, ]*)?(?:请|帮我)?(?:打开|查看|管理)(?:我的)?持续任务[。！!]?$/u.test(q)) { open(); return true; }
    if (!/^(?:小邮[，, ]*)?(?:请)?(?:帮我)?(?:持续跟进|新建持续任务|跟进本周.*周报)/u.test(q)) return false;
    const skill=/报价/u.test(q)?'quotes':/项目/u.test(q)?'project':'collection';
    const keyword=q.match(/[「“"]([^」”"]+)[」”"]/u)?.[1]||q.match(/周报|报价|月报|工作总结/u)?.[0]||'';
    open('new',{skill,keyword,roster:q.match(/[\w.+-]+@[\w.-]+\.\w+/g)||[]});
    return true;
  }
  window.mailaiWatches={open,countText,summary,command,reset,openResult,showPanel,resetPanel};
})();
