/* Local, account-bound work tables. Opening a draft never sends it. */
(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'agent-tasks';
  dialog.setAttribute('aria-labelledby','watch-title');
  document.body.append(dialog);
  const path = '/api/assistant/tasks';
  let accountId, task, timer, epoch = 0;
  const labels = () => ({
    collection:mailaiText('材料收集与催交'), quotes:mailaiText('供应商报价对比'), project:mailaiText('项目进展跟踪'),
    weekly:mailaiText('工作周报'), cleanup:mailaiText('未读通知整理'), received:mailaiText('已收到'), missing:mailaiText('未找到'),
    unmatched:mailaiText('名单外'), review:mailaiText('待核实'), pending:mailaiText('待解析'), reply:mailaiText('仅回复'),
    active:mailaiText('跟进中'), paused:mailaiText('已暂停'), complete:mailaiText('已完成'), canceled:mailaiText('已取消'),
    pause:mailaiText('暂停'), resume:mailaiText('继续跟进'), cancel:mailaiText('停止跟进'), edit:mailaiText('编辑范围')
  });
  const current = () => accountId && accountId === activeMailAccount()?.id;
  const button = (action,text,value='') => `<button type="button" data-watch="${action}" data-value="${esc(String(value))}">${esc(text)}</button>`;
  const title = s => [s.recipe_title||labels()[s.skill],s.keyword].filter(Boolean).join(' · ');
  const countText = counts => Object.entries(counts || {}).map(([key,n])=>labels()[key]+' '+n).join(' · ');
  function summary(list=[]) {
    const active = list.filter(x=>x.state==='active');
    return `<section class="secretary-hub watch-preview"><header class="secretary-hub-head"><b>${esc(mailaiText('持续任务'))} · ${active.length}</b><button type="button" data-watch-open="">${esc(mailaiText('管理任务'))}</button></header>
      ${active.slice(0,3).map(x=>`<button type="button" data-watch-open="${esc(x.id)}"><b>${esc(title(x.spec))}</b><small>${esc((x.due?mailaiText('已到提醒时间')+' · ':'')+(x.dirty?mailaiText('正在更新'):countText(x.counts)))}</small></button>`).join('')}
      <button type="button" data-watch-open="new">${esc(mailaiText('新建持续任务'))}</button></section>`;
  }
  function reset() {
    ++epoch;
    clearTimeout(timer);
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    accountId = task = null;
  }
  dialog.addEventListener('close',()=>{ if (!dialog.open) { reset(); window.reloadSecretaryWatches?.(); } });
  function shell(heading, body) {
    dialog.innerHTML = `<header><div><small>${esc(activeMailAccount()?.user || '')}</small><h2 id="watch-title">${esc(heading)}</h2></div>
      <nav>${button('home',mailaiText('全部任务'))}${button('new',mailaiText('新建任务'))}${button('close',mailaiText('关闭'))}</nav></header>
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
      <span>${esc(title(x.spec))}<small>${esc(x.spec.start)} · ${esc(countText(x.counts))}</small></span>
      <b>${esc(labels()[x.state])}</b></button>`).join('') || button('new',mailaiText('新建持续任务'))}</div>`);
  }
  const localDay = d => new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  async function editor(spec={},editing=false) {
    const ticket=epoch;
    let available=[];
    if(!editing){
      try{
        const catalog=await api('/api/assistant/skills',{accountId});
        available=catalog.filter(s=>s.enabled&&!['native','workiq','instruction'].includes(s.base));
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
      <label>${esc(mailaiText('工作类型'))}<select name="skill">${['collection','quotes','project','weekly','cleanup'].map(k=>`<option value="${k}" ${k===spec.skill?'selected':''}>${esc(labels()[k])}</option>`).join('')}</select></label>
      <label>${esc(mailaiText('邮件主题包含'))}<input name="keyword" maxlength="120" value="${esc(spec.keyword || '')}"></label>
      <label>${esc(mailaiText('开始日期'))}<input name="start" type="date" required value="${esc(spec.start || localDay(today))}"></label>
      <label>${esc(mailaiText('结束日期（留空持续跟进）'))}<input name="end" type="date" value="${esc(spec.end||'')}"></label>
      <label>${esc(mailaiText('简报提醒时间（可选）'))}<input name="due" type="datetime-local" value="${esc(spec.due?.slice(0,16)||'')}"></label>
      <div class="watch-roster"><label>${esc(mailaiText('应交名单（邮箱地址，用逗号或换行分隔）'))}<textarea name="roster" rows="4" maxlength="26000">${esc((spec.roster||[]).join('\n'))}</textarea></label>
      <input type="hidden" name="notice_id" value="${Number(spec.notice_id)||''}">
      ${hasOpen?button('notice',mailaiText('从当前通知提取收件人'),selectedEmailId):''}
      <small>${esc(mailaiText('请核实名单和主题，群组地址不会自动展开。未填名单时仅列收到的材料。'))}</small></div>
      <p>${esc(mailaiText('按当前账号收件箱的主题和日期匹配，最多核对最新 300 封。附件只在本地提取节选。'))}</p>
      <footer><button class="watch-primary" type="submit">${esc(editing?mailaiText('保存并重新核对'):mailaiText('开始跟进'))}</button></footer></form>`);
    const form=dialog.querySelector('form'), f=form.elements;
    if(spec.recipe)f.skill.disabled=true;
    function adjust() {
      form.querySelector('.watch-roster').hidden=f.skill.value!=='collection';
      f.keyword.required=!['weekly','cleanup'].includes(f.skill.value);
    }
    let manual;
    if(f.binding)f.binding.onchange=()=>{
      if(!f.skill.disabled)manual={skill:f.skill.value,keyword:f.keyword.value};
      const selected=available.find(s=>s.name===f.binding.value);
      f.skill.disabled=!!selected;
      f.skill.value=selected?.base||manual.skill;
      f.keyword.value=selected?.keyword??manual.keyword;
      adjust();
    };
    f.skill.onchange=adjust; adjust();
    form.onsubmit=e=>{
      e.preventDefault();
      run(async()=>{
        const data=Object.fromEntries(new FormData(form));
        data.skill=f.skill.value;
        const selected=available.find(s=>s.name===data.binding);
        delete data.binding;
        if(selected)Object.assign(data,{recipe:selected.name,recipe_digest:selected.digest});
        else if(spec.recipe)Object.assign(data,{recipe:spec.recipe,recipe_digest:spec.recipe_digest});
        data.notice_id=data.skill==='collection'?Number(data.notice_id)||null:null;
        detail(editing?await mutate('edit',{data}):await request('',data));
      });
    };
  }
  const mutate=(action,more={})=>request('/'+task.id,{action,revision:task.revision,...more});
  function output(row) {
    return [row.excerpt,...row.files.map(f=>f.name+' · '+(f.excerpt || labels()[f.state] || mailaiText('待核实')))].filter(Boolean).join('\n');
  }
  function detail(value) {
    task=value;
    clearTimeout(timer);
    const {spec:s,result:r,state,history}=task, rows=r.rows||[], active=state==='active';
    const actions=active?['edit','pause','complete','cancel']:state==='paused'?['edit','resume','cancel']:['resume'];
    const changes=history[0]?.changes || [];
    const pending=active&&(r.pending||task.dirty);
    const eligible=rows.filter(row=>row.email_id&&row.state==='received');
    const canAnalyze=active&&!pending&&eligible.length>0;
    const report=pending?null:r.report;
    const head=[mailaiText('联系人'),mailaiText('核对结果'),mailaiText('邮件与材料节选'),mailaiText('操作')];
    shell(title(s),`<div class="watch-tools">${active?button('refresh',mailaiText('重新核对')):''}${actions.map(k=>button(k,k==='complete'?mailaiText('标记完成'):labels()[k])).join('')}
      ${rows.length?button('export',mailaiText('导出 Excel')):''}${canAnalyze?button('analyze',s.skill==='cleanup'?mailaiText('准备整理建议'):mailaiText('交给小邮分析')):''}${canAnalyze&&s.skill!=='cleanup'?button('report',report?mailaiText('重新生成报告'):mailaiText('生成 AI 报告')):''}</div>
      ${canAnalyze&&s.skill!=='cleanup'?`<small>${esc(mailaiText('生成报告会将前 20 封已收到邮件的主题、发件人名称及内容节选交给已配置的模型。'))}</small>`:''}
      ${report?`<section class="watch-report"><b>${esc(mailaiText('分析报告'))} · v${report.revision} · ${report.used}/${eligible.length} ${esc(mailaiText('封邮件'))}</b>
        <small>${esc(report.at.replace('T',' '))} · ${esc(mailaiText('根据节选生成，请打开原信核实。'))}</small>
        ${report.points.map(p=>`<p>${esc(p.text)} ${p.ids.map(id=>button('source','#'+id,id)).join(' ')}</p>`).join('')}
        </section>`:''}
      <p>${esc(labels()[state])} · ${esc(s.start)} — ${esc(s.end||mailaiText('至今'))} · ${r.scanned||0}/${r.total||0} ${esc(mailaiText('封邮件'))}
      ${s.due?' · '+esc(r.due?mailaiText('已到提醒时间'):s.due.replace('T',' ').slice(0,16)):''} · v${task.revision}</p>
      ${rows.filter(row=>row.state==='received').length>20?`<p>${esc(mailaiText('交给小邮分析时，仅选取表中前 20 封已收到的邮件。'))}</p>`:''}
      <div class="watch-stats">${Object.entries(r.counts||{}).map(([k,n])=>`<span data-state="${k}">${esc(labels()[k])} <b>${n}</b></span>`).join('')}</div>
      ${pending?`<p role="status">${esc(mailaiText('正在分批核对，新结果会自动更新。'))}</p>`:''}
      ${r.partial?`<p role="alert">${esc(mailaiText('仅核对了最新 300 封，请缩小范围后再催交。'))}</p>`:''}
      ${s.skill==='collection'?`<p>${esc(mailaiText('按发件人保留最新材料。已收到表示有可读附件，请核对内容。未找到仅指当前范围。'))}</p>`:''}
      <div class="watch-table"><table><thead><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((row,i)=>`<tr data-state="${row.state}"><td>${esc(row.name||'')}<small>${esc(row.address||'—')}</small>
        ${history.length>1&&changes.includes(['collection','quotes'].includes(s.skill)?row.address:String(row.email_id))?`<em>${esc(mailaiText('有更新'))}</em>`:''}</td>
        <td><strong>${esc(labels()[row.state])}</strong><small>${esc(row.date?.slice(0,10)||'')}</small>${row.versions>1?`<small>${row.versions} ${esc(mailaiText('封邮件'))}</small>`:''}</td>
        <td>${row.email_id?button('source',row.subject||mailaiText('（无主题）'),row.email_id):'—'}<div>${esc(output(row))}</div></td>
        <td>${active && row.email_id?button('exclude',mailaiText('排除'),row.email_id):''}
        ${active && row.state==='missing' && !pending && !r.partial?button('draft',mailaiText('审阅催交草稿'),i):''}</td></tr>`).join('')}</tbody></table></div>
      ${!rows.length?`<p>${esc(mailaiText('当前范围没有匹配的邮件'))}</p>`:''}
      ${active?s.excluded.map(id=>button('restore',mailaiText('恢复邮件')+' #'+id,id)).join(''):''}
      <details><summary>${esc(mailaiText('最近的核对记录'))}</summary>${history.map(h=>`<p>v${h.revision} · ${esc(h.at.replace('T',' '))} · ${esc(countText(h.counts))}<small>${esc(h.changes.join(' · '))}</small></p>`).join('')}</details>`);
    if (active) timer=setTimeout(()=>run(async()=>{
      const next=await request('/'+task.id);
      if (next.revision!==task.revision || next.dirty!==task.dirty) detail(next);
      else if (next.dirty || next.result.pending) detail(await mutate('advance'));
      else poll();
    }), pending?5500:20000);
  }
  function poll() {
    timer=setTimeout(()=>run(async()=>{
      const next=await request('/'+task.id);
      if (next.revision!==task.revision || next.dirty) detail(next);
      else poll();
    }),20000);
  }
  async function exportTable() {
    const payload = {title:title(task.spec),headers:[mailaiText('联系人'),mailaiText('核对结果'),mailaiText('邮件主题包含'),mailaiText('邮件与材料节选'),mailaiText('来源')],
      rows:task.result.rows.map(r=>[r.address,labels()[r.state],r.subject,output(r),String(r.email_id||'')])};
    const res=await fetch('/api/assistant/export-table',{method:'POST',headers:{'Content-Type':'application/json','X-MailAI-Account':accountId},body:JSON.stringify(payload)});
    if(!res.ok) throw Error(mailaiText('导出失败'));
    const url=URL.createObjectURL(await res.blob()), a=document.createElement('a');
    a.href=url; a.download=payload.title+'.xlsx'; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  dialog.addEventListener('click',event=>{
    const el=event.target.closest('[data-watch]');
    if (!el||!current()) return;
    const action=el.dataset.watch, value=el.dataset.value;
    if(action==='close') return reset();
    run(async()=>{
      if(action==='home') return home();
      if(action==='new') return editor();
      if(action==='edit') return editor(task.spec,true);
      if(action==='load') return detail(await request('/'+value));
      if(action==='source') { reset(); return goToAssistantEmail(Number(value)); }
      if(action==='notice'){
        const hint=await request('/notice/'+value), f=dialog.querySelector('form').elements;
        f.keyword.value=hint.subject.slice(0,120); f.roster.value=hint.addresses.join('\n');
        if(hint.date)f.start.value=hint.date;
        f.notice_id.value=value;
        return;
      }
      if(action==='draft'){
        const seed=await mutate('draft',{address:task.result.rows[Number(value)].address});
        const id=accountId;
        reset();
        return openCompose({account_id:id,to_addr:seed.to_addr,subject:seed.subject,
          message_html:esc(seed.body_text).replace(/\n/g,'<br>'),assistant_review:true});
      }
      if(action==='report'){
        el.textContent=mailaiText('正在生成报告…');
        try { detail(await mutate('report')); }
        finally { el.textContent=mailaiText('生成 AI 报告'); }
        return;
      }
      if(action==='export') return exportTable();
      if(action==='analyze'){
        if(task.spec.skill==='cleanup'){
          const result=await mutate('cleanup');
          reset(); openAssistant(); window.showSecretaryChat?.();
          return loadAssistantConversation(result.conversation_id);
        }
        const ids=task.result.rows.filter(r=>r.email_id&&r.state==='received').slice(0,20).map(r=>r.email_id);
        if(!ids.length) throw Error(mailaiText('请重新核对提交情况'));
        const prompt={quotes:mailaiText('对比这些邮件的附件，列出金额、税率、币种、交期和来源，标明无法核实的字段。'),
          project:mailaiText('汇总这些邮件中的项目进展，按时间列出决策、风险和下一步，附原信引用。'),
          weekly:mailaiText('汇总这些邮件和附件为工作周报，区分成果、风险和计划，附原信引用。'),
          collection:mailaiText('汇总这些邮件的附件，按发件人整理关键内容并标注原信和缺失信息。')}[task.spec.skill];
        reset(); openAssistant(); return askAssistant(prompt,ids);
      }
      detail(await mutate(action,{email_id:Number(value)||null}));
    });
  });
  function open(id='',spec={}) {
    reset();
    dialog.removeAttribute('aria-busy');
    accountId=activeMailAccount()?.id;
    if(!accountId) return;
    run(async()=>id==='new'?editor(spec):id?detail(await request('/'+id)):home());
  }
  function command(question) {
    const q=String(question||'').trim();
    if (/^(?:小邮[，, ]*)?(?:请|帮我)?(?:打开|查看|管理)(?:我的)?持续任务[。！!]?$/u.test(q)) { open(); return true; }
    if (!/^(?:小邮[，, ]*)?(?:请)?(?:帮我)?(?:持续跟进|跟进收集|新建持续任务|跟踪收集|收集并催交|跟进本周.*周报)/u.test(q)) return false;
    const skill=/报价/u.test(q)?'quotes':/项目/u.test(q)?'project':'collection';
    const keyword=q.match(/[「“"]([^」”"]+)[」”"]/u)?.[1]||q.match(/周报|报价|月报|工作总结/u)?.[0]||'';
    open('new',{skill,keyword,roster:q.match(/[\w.+-]+@[\w.-]+\.\w+/g)||[]});
    return true;
  }
  window.mailaiWatches={open,summary,command,reset};
})();
