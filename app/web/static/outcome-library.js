/* Results are read from the active mailbox. Grouping does not copy mail or run skills. */
(() => {
  const panel = document.getElementById('outcome-library');
  const base = '/api/assistant/tasks/outcomes', skills = '/api/assistant/skills';
  const btn = (action,label,value='') => `<button type="button" data-outcome="${action}" data-value="${esc(String(value))}">${esc(label)}</button>`;
  const time = item => item.at.replace('T',' ').slice(0,19);
  const chosen = new Map();
  let epoch=0, owner, filter, page, family, items;
  const current = ticket => ticket===epoch && owner && owner===activeMailAccount()?.id;
  function reset(){
    ++epoch;
    owner=null; items=[]; family=null; chosen.clear();
    panel.replaceChildren();
    panel.removeAttribute('aria-busy');
  }
  function show(opts = {}){
    reset();
    owner=activeMailAccount()?.id;
    if(!owner){ panel.textContent=mailaiText('请先选择邮箱账号'); return; }
    filter={q:String(opts?.keyword||'').trim(),category:opts?.category||'all',offset:0};
    load();
  }
  async function request(path,post=false){
    const ticket=epoch;
    const result=await api(path,{accountId:owner,...(post?{method:'POST'}:{})});
    if(!current(ticket))throw new DOMException('Stale','AbortError');
    return result;
  }
  async function run(fn){
    if(!current(epoch)||panel.hasAttribute('aria-busy'))return;
    const ticket=epoch;
    panel.setAttribute('aria-busy','true');
    try { await fn(); }
    catch(err){
      if(current(ticket)){
        if(!panel.childElementCount)panel.innerHTML=btn('retry',mailaiText('重试'));
        toast(mailaiSystemMessage(err.message),'warn');
      }
    } finally { if(current(ticket))panel.removeAttribute('aria-busy'); }
  }
  function load(){ return run(refresh); }
  async function refresh(){
    const query=family?{anchor:family.anchor,offset:family.offset}:filter;
    page=await request(base+'/library?'+new URLSearchParams(query));
    if(!page.items.length && query.offset){
      (family||filter).offset=Math.max(0,query.offset-30);
      return refresh();
    }
    if(!page.items.length&&family){ family=null;return refresh(); }
    items=page.items;
    render();
  }
  const icon = weekly => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${weekly?
    '<path d="M4 19v-4m5 4v-8m5 8v-5m5 5V7M3 11l6-6 5 3 6-6m-5 0h5v5"/>':
    '<path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4"/>'}</svg>`;
  function row(item,i){
    const weekly=item.kind==='weekly';
    const label=item.state==='waiting'?mailaiText('待补充材料'):weekly?mailaiText('营销周报'):mailaiText('分析报告');
    const versions=mailaiTemplate`${item.total} 个版本`;
    return `<article data-index="${i}">
      <div class="result-row">
        <input type="checkbox" aria-label="${esc(mailaiText('选择对比')+' '+item.title+' '+time(item))}" data-choose="${i}">
        <span class="result-icon">${icon(weekly)}</span>
        <button type="button" class="result-title" data-outcome="open">
          <b>${esc(item.title)}</b>
          <small>${item.pinned?'<strong>'+esc(mailaiText('已固定'))+'</strong> · ':''}${esc(label)} · ${esc(time(item))}</small>
        </button>
        <div class="result-links">
          ${!family&&item.total>1?btn('versions',versions):family&&item.position===1?'<strong>'+esc(mailaiText('最新'))+'</strong>':''}
          ${btn('details',mailaiText('详情'))}
        </div>
      </div>
      <div class="result-info" hidden></div></article>`;
  }
  function render(){
    const offset=(family||filter).offset;
    const categories={all:mailaiText('全部'),report:mailaiText('分析报告'),weekly:mailaiText('营销周报'),pinned:mailaiText('已固定')};
    panel.innerHTML=`<div class="result-body">
      <header>${family?btn('back',mailaiText('返回成果列表')):'<h2>'+esc(mailaiText('成果中心'))+'</h2>'}
        <small>${esc(activeMailAccount()?.user||'')}</small></header>
      ${family?`<h3>${esc(family.title)}</h3>`:`<form>
        <input type="search" name="q" maxlength="120" placeholder="${esc(mailaiText('搜索报告标题'))}" aria-label="${esc(mailaiText('搜索报告标题'))}" value="${esc(filter.q)}">
        <button type="submit">${esc(mailaiText('搜索'))}</button>
      </form>
      <nav>${Object.entries(categories).map(([value,label])=>`<button type="button" data-outcome="filter" data-value="${value}" aria-pressed="${value===filter.category}">${esc(label)}</button>`).join('')}</nav>`}
      <div class="result-picks"><small role="status"></small>${btn('clear',mailaiText('清空选择'))}${btn('compare',mailaiText('对比成果'))}</div>
      ${items.map(row).join('')||`<p class="result-empty">${esc(mailaiText('暂无匹配的成果'))}</p>`}
      <footer>${offset?btn('prev',mailaiText('上一页')):''}${page.more?btn('next',mailaiText('下一页')):''}</footer>
    </div>`;
    panel.scrollTop=0;
    sync();
  }
  function sync(){
    const picks=panel.querySelector('.result-picks');
    picks.querySelector('small').textContent=mailaiTemplate`选择两份成果对比 · 已选 ${chosen.size}/2`;
    picks.querySelector('[data-outcome=clear]').hidden=!chosen.size;
    picks.querySelector('[data-outcome=compare]').disabled=chosen.size!==2;
    for(const input of panel.querySelectorAll('[data-choose]')){
      input.checked=chosen.has(items[input.dataset.choose].key);
      input.disabled=!input.checked&&chosen.size>=2;
    }
  }
  async function open(item){
    if(assistantController)throw Error(mailaiText('请等待当前对话完成后再分析。'));
    const cid=item.cid||(await request(base+'/run/'+encodeURIComponent(item.run_id),true)).conversation_id;
    await window.mailaiWatches.openResult(cid,item.mid);
  }
  async function details(item,article,button){
    const box=article.querySelector('.result-info');
    if(!box.hidden){
      box.hidden=true; button.textContent=mailaiText('详情');button.setAttribute('aria-expanded','false');return;
    }
    const weekly=item.kind==='weekly';
    const info=await request(weekly?skills+'/runs/'+item.run_id:base+'/report/'+item.mid);
    const formats=weekly?info.outputs.map(f=>f.role):['xlsx','docx','pptx','pdf'];
    const names=weekly?[mailaiText('营销周报智能分析')+(item.version?' · v'+item.version:'')]:info.names;
    const uploads=weekly?Object.values(info.options.uploads||{}):[];
    const sources=weekly?(info.result.sources||[]).map(s=>({id:s.email_id,subject:s.name})):info.sources;
    const origin=names.length?names.join(' · '):info.watch?mailaiText('持续任务'):mailaiText('对话');
    const count=weekly?sources.length:info.count;
    box.innerHTML=`<p>${esc(mailaiText('来源'))} · ${esc(origin)}</p>
      ${uploads.length?`<p>${esc(mailaiText('补充材料'))} · ${esc(uploads.join('、'))}</p>`:''}
      ${count?`<details><summary>${esc(mailaiText('核对原信'))} · ${count}</summary>
        ${sources.map(s=>btn('source',s.subject||'#'+s.id,s.id)).join('')}
        ${count>sources.length?'<small>'+esc(mailaiText('仅展示前 100 条来源'))+'</small>':''}</details>`:''}
      <div class="result-actions">${btn('open',mailaiText('继续追问'))}
      ${btn('compose',mailaiText('插入写邮件'))}
      ${formats.map(ext=>btn('save',mailaiText('下载')+' '+ext.toUpperCase(),ext)).join('')}
      ${item.state==='ready'?btn('pin',item.pinned?mailaiText('取消固定'):mailaiText('固定结果')):''}
      ${btn('delete',mailaiText('删除'))}</div>
      <div class="result-confirm" hidden><p>${weekly?esc(mailaiText('将删除此记录、上传材料和生成文件。')):esc(mailaiText('将删除此版本的报告卡片，保留对话文字和原邮件。'))}</p>
        ${btn('cancel',mailaiText('取消'))}${btn('remove',mailaiText('确认删除'))}</div>`;
    box.hidden=false;button.textContent=mailaiText('收起');button.setAttribute('aria-expanded','true');
  }
  async function change(item,action){
    const remove=action==='remove';
    const url=item.run_id?skills+'/runs/'+item.run_id:base+'/report/'+item.mid;
    await request(url+'/'+(remove?'remove':item.pinned?'unpin':'pin'),true);
    if(remove){
      chosen.delete(item.key);
      if(family?.anchor===item.key){
        const next=items.find(r=>r.key!==item.key);
        family=next?{...family,anchor:next.key}:null;
      }
      document.querySelectorAll('#assistant-messages [data-outcome-key]').forEach(card=>{
        if(card.dataset.outcomeKey===item.key)card.remove();
      });
      // Keep the current mail selection until the user changes it or starts a new chat.
      if(item.mid&&assistantReportId===item.mid)assistantReportId=null;
    }
    await refresh();
  }
  function save(item,ext,button){
    const ticket=epoch,accountId=owner;
    const source=item.run_id?'runs':'reports',id=item.run_id||item.mid;
    return saveMailaiExport({button,accountId,active:()=>current(ticket),name:item.title+'.'+ext,
      path:skills+'/'+source+'/'+id+'/'+ext,nativeSave:bridge=>bridge.save_skill_output(accountId,source,id,ext)});
  }
  async function composeOutcome(item){
    const preview=await request(base+'/preview?key='+encodeURIComponent(item.key));
    if(typeof openCompose==='function'){
      await openCompose({subject:item.title,body:preview?.text||''});
    }
  }
  let lastCompareData=null;
  async function compare(){
    if(chosen.size!==2)return;
    const pair=[...chosen.values()].sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')));
    const parts=await Promise.all(pair.map(r=>request(base+'/preview?key='+encodeURIComponent(r.key))));
    const lines=parts.map(p=>p.text.split('\n').filter(Boolean));
    const sets=lines.map(list=>new Set(list));
    const removedCount=lines[0].filter(l=>!sets[1].has(l)).length;
    const addedCount=lines[1].filter(l=>!sets[0].has(l)).length;
    lastCompareData={pair,parts};
    if(panel.clientWidth<560 && !window.mailaiAssistantDivider?.isExpanded?.()) {
      window.mailaiAssistantDivider?.setExpanded?.(true);
    }
    const diffSummary=`<div class="result-diff-summary">
      <span class="result-diff-pill is-added">+${addedCount} ${esc(mailaiText('新增'))}</span>
      <span class="result-diff-pill is-removed">-${removedCount} ${esc(mailaiText('已移除'))}</span>
      ${btn('aiDiff',mailaiText('让小邮总结两份差异'))}
    </div>`;
    panel.innerHTML=`<div class="result-body"><div class="result-compare-nav">${btn('list',mailaiText('返回成果列表'))}</div>
      <h2>${esc(mailaiText('对比成果'))}</h2>
      <p>${esc(mailaiText('按时间先后并排对比两份成果节选：左侧为较早版本，右侧为较新版本。'))}</p>
      ${diffSummary}
      <div class="result-pair">${pair.map((item,i)=>`<section>
        <b>${esc(item.title)}</b><small>${esc(i===0?mailaiText('较早版本'):mailaiText('较新版本'))} · ${esc(time(item))}</small>
        ${btn('visit',mailaiText('打开原报告'),i)}
        ${lines[i].map(line=>sets[1-i].has(line)?`<p>${esc(line)}</p>`:`<p class="${i===0?'diff-removed':'diff-added'}">${esc(line)}</p>`).join('')||esc(mailaiText('待补充材料'))}
      </section>`).join('')}</div></div>`;
    panel.scrollTop=0;
  }
  function askAiDiff(){
    if(!lastCompareData)return;
    if(assistantController)return toast(mailaiText('请先等待当前回答完成，或停止生成'),'warn');
    const {pair,parts}=lastCompareData;
    const header = mailaiText('请对比以下两份成果报告的差异，重点列出：① 较新版本新增的事项/变化；② 已消除或减少的内容；③ 需要我跟进的下一步建议。');
    const prompt = `${header}\n\n[${mailaiText('较早版本')}: ${pair[0].title} (${time(pair[0])})]\n${String(parts[0]?.text||'').slice(0,2200)}\n\n[${mailaiText('较新版本')}: ${pair[1].title} (${time(pair[1])})]\n${String(parts[1]?.text||'').slice(0,2200)}`;
    window.showSecretaryChat();
    askAssistant(prompt,null,[],[],false,{displayQuestion:mailaiText('总结「{0}」两份成果的差异').replace('{0}',pair[1].title)});
  }
  panel.addEventListener('submit',event=>{
    event.preventDefault();
    run(()=>{filter.q=event.target.elements.q.value.trim();filter.offset=0;return refresh();});
  });
  panel.addEventListener('change',event=>{
    const input=event.target;
    if(!input.matches('[data-choose]')||!current(epoch))return;
    if(panel.hasAttribute('aria-busy')){sync();return;}
    const item=items[input.dataset.choose];
    if(!input.checked)chosen.delete(item.key);
    else if(chosen.size<2)chosen.set(item.key,item);
    sync();
  });
  panel.addEventListener('click',event=>{
    const button=event.target.closest('[data-outcome]');
    if(!button)return;
    const {outcome:action,value}=button.dataset;
    const article=button.closest('article'),item=items[article?.dataset.index];
    run(async()=>{
      switch(action){
        case 'retry': return refresh();
        case 'filter': filter.category=value;filter.offset=0;return refresh();
        case 'back': family=null;return refresh();
        case 'list': return render();
        case 'versions': family={anchor:item.key,title:item.title,offset:0};return refresh();
        case 'prev':case 'next': (family||filter).offset+=action==='prev'?-30:30;return refresh();
        case 'details': return details(item,article,button);
        case 'save': return save(item,value,button);
        case 'pin':case 'remove': return change(item,action);
        case 'delete':case 'cancel': article.querySelector('.result-confirm').hidden=action==='cancel';return;
        case 'open': return open(item);
        case 'compose': return composeOutcome(item);
        case 'source': window.showSecretaryChat();return goToAssistantEmail(Number(value));
        case 'visit': return open((lastCompareData?.pair||[...chosen.values()])[Number(value)]);
        case 'compare': return compare();
        case 'aiDiff': return askAiDiff();
        case 'clear': chosen.clear();sync();return;
      }
    });
  });
  window.mailaiOutcomes={show,reset};
})();
