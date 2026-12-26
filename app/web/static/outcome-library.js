/* Results are read from the active mailbox. Grouping does not copy mail or run skills. */
(() => {
  const panel = document.getElementById('outcome-library');
  const base = '/api/assistant/tasks/outcomes', skills = '/api/assistant/skills';
  const btn = (action,label,value='') => `<button type="button" data-outcome="${action}" data-value="${esc(String(value))}">${esc(label)}</button>`;
  const time = item => item.at.replace('T',' ').slice(0,19);
  const chosen = new Map();
  let epoch=0, refreshId=0, owner, filter, page, family, items;
  const current = ticket => ticket===epoch && owner && owner===activeMailAccount()?.id;
  const positions=new Map();
  function rememberReader(){
    if(reader&&panel.querySelector('.result-reader')){
      positions.set(reader.item.key,panel.scrollTop);
    }
  }
  function reset(){
    positions.clear();
    ++epoch;
    reader=null;lastCompareData=null;selecting=false;listTop=returnTop=0;focusKey='';
    owner=null; items=[]; family=null; chosen.clear();
    panel.replaceChildren();
    panel.removeAttribute('aria-busy');
  }
  function show(opts = {}){
    reset();
    owner=activeMailAccount()?.id;
    if(!owner){ panel.textContent=mailaiText('请先选择邮箱账号'); return; }
    filter={q:String(opts?.keyword||'').trim(),category:opts?.category||'all',offset:0};
    if(opts?.savedMid && opts.accountId===owner && /^\d+$/.test(opts.savedMid)){
      return run(()=>openSaved('report-'+opts.savedMid));
    }
    if(opts?.accountId && opts.accountId!==owner)toast(mailaiText('邮箱账号已切换，请重新开始。'),'warn');
    load();
  }
  async function openSaved(key){
    // Keep a real list to return to. An older receipt may no longer be the latest version.
    const ticket=epoch;
    await refresh();
    if(!current(ticket))return;
    let item=items.find(r=>r.key===key);
    if(item)focusKey=String(items.indexOf(item));
    for(let offset=0;!item;offset+=30){
      const versions=await request(base+'/library?'+new URLSearchParams({anchor:key,offset}));
      item=versions.items.find(r=>r.key===key);
      if(!versions.more)break;
    }
    if(!item)throw new Error(mailaiText('报告不存在'));
    await details(item);
    if(current(ticket))panel.querySelector('.result-reader .result-back')?.focus({preventScroll:true});
  }
  async function request(path,post=false){
    const ticket=epoch;
    const result=await api(path,{accountId:owner,...(post?{method:'POST'}:{})});
    if(!current(ticket))throw new DOMException('Stale','AbortError');
    return result;
  }
  async function run(fn){
    if(!current(epoch)||panel.hasAttribute('aria-busy'))return;
    ++refreshId;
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
    if(!page.items.length&&family){ family=null;selecting=false;chosen.clear();return refresh(); }
    items=page.items;
    render();
  }
  const icon = weekly => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${weekly?
    '<path d="M4 19v-4m5 4v-8m5 8v-5m5 5V7M3 11l6-6 5 3 6-6m-5 0h5v5"/>':
    '<path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4"/>'}</svg>`;
  const copy=k=>mailaiT('outcomes.'+k)||MAILAI_UI_COPY['outcomes.'+k][0];
  const version=item=>'v'+(item.total-item.position+1);
  const glyph=path=>`<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const arrow=glyph('M9 6l6 6-6 6');
  const historyIcon=glyph('M3 5v5h5M3 10a9 9 0 1 1 2 8M12 7v5l3 2');
  const back=(action,label)=>`<button type="button" data-outcome="${action}" class="result-back">${glyph('M15 6l-6 6 6 6')}${esc(label)}</button>`;
  const type=item=>item.state==='waiting'?mailaiText('待补充材料'):item.kind==='weekly'?mailaiText('营销周报'):mailaiText('分析报告');
  const latest=item=>item.position===1?`<strong>${esc(mailaiText('最新'))}</strong>`:'';
  const stamp=item=>`<time title="${esc(time(item))}">${esc(fmtDate(item.at))}</time>`;
  let selecting=false, listTop=0, returnTop=0, focusKey='', reader=null;
  function row(item,i){
    const label=family?version(item):item.title;
    const showVersions=!selecting&&!family&&item.total>1;
    const delta=item.delta;
    const summary=delta?(delta.added||delta.removed?copy('lines').replace('{0}',delta.added).replace('{1}',delta.removed):copy('unchanged')):type(item);
    const note=family?(item.title!==family.title?item.title:item.position===item.total?copy('first'):summary):type(item);
    return `<article data-index="${i}" class="${family?'version-node':''}" data-current="${item.position===1}">
      <div class="result-row">
        ${selecting?`<input type="checkbox" aria-label="${esc(mailaiText('选择对比')+' '+label+' '+time(item))}" data-choose="${i}">`:''}
        <button type="button" class="result-title" data-outcome="details">
          ${family?'<i aria-hidden="true"></i>':'<span class="result-icon">'+icon(item.kind==='weekly')+'</span>'}
          <span class="result-label"><b>${esc(label)}</b>${family?latest(item):''}${item.pinned?'<strong>'+esc(mailaiText('已固定'))+'</strong>':''}
          <small>${esc(note)} · ${stamp(item)}</small></span>${showVersions?'':arrow}
        </button>
        ${showVersions?btn('versions',mailaiTemplate`${item.total} 个版本`):''}
      </div></article>`;
  }
  function remember(button){
    returnTop=panel.scrollTop;
    focusKey=button.closest('article')?.dataset.index??'';
  }
  function restore(){
    rememberReader();
    reader=null;lastCompareData=null;selecting=false;chosen.clear();
    render();
    panel.querySelector(focusKey===''?'[data-outcome=select]':`article[data-index="${focusKey}"] .result-title`)?.focus({preventScroll:true});
    panel.scrollTop=returnTop;
  }
  function render(){
    const offset=(family||filter).offset;
    const categories={all:mailaiText('全部'),report:mailaiText('分析报告'),weekly:mailaiText('营销周报'),pinned:mailaiText('已固定')};
    const history=esc(planText('history'));
    const compareButton=!selecting&&(items.length>1||page.more||offset)?btn('select',family?copy('compare'):mailaiText('对比成果')):'';
    panel.innerHTML=`<div class="result-body ${selecting?'result-selecting':''}">
      <header>${family?back('back',copy('tab'))+'<small>/　'+esc(copy('timeline'))+'</small>':'<h2>'+esc(mailaiText('成果中心'))+'</h2>'}
        <small class="result-owner" title="${esc(activeMailAccount()?.user||'')}">${esc(activeMailAccount()?.user||'')}</small>
        <button type="button" data-plan-history title="${history}" aria-label="${history}">${historyIcon}</button></header>
      ${family?`<h3>${esc(family.title)}</h3><div class="result-toolbar"><small>${esc(type(items[0]))} · ${esc(mailaiTemplate`${items[0].total} 个版本`)}</small>${compareButton}</div>`:`<form>
        <input type="search" name="q" maxlength="120" placeholder="${esc(mailaiText('搜索报告标题'))}" aria-label="${esc(mailaiText('搜索报告标题'))}" value="${esc(filter.q)}">
        <button type="submit">${esc(mailaiText('搜索'))}</button>
      </form>
      <nav>${Object.entries(categories).map(([value,label])=>`<button type="button" data-outcome="filter" data-value="${value}" aria-pressed="${value===filter.category}">${esc(label)}</button>`).join('')}${compareButton}</nav>`}
      ${items.map(row).join('')||`<p class="result-empty">${esc(mailaiText('暂无匹配的成果'))}</p>`}
      <footer>${offset?btn('prev',mailaiText('上一页')):''}${page.more?btn('next',mailaiText('下一页')):''}</footer>
      ${selecting?`<div class="result-picks"><small role="status"></small>${btn('clear',mailaiText('取消'))}${btn('compare',mailaiText('对比成果'))}</div>`:''}
    </div>`;
    panel.querySelector('[data-plan-history]').onclick=()=>{
      if(panel.hasAttribute('aria-busy'))return;
      const top=panel.scrollTop;
      panel.scrollTop=0;
      showMailPlans(panel,owner,()=>{render();panel.scrollTop=top;panel.querySelector('[data-plan-history]').focus({preventScroll:true});});
    };
    panel.scrollTop=0;
    if(selecting)sync();
  }
  function sync(){
    const picks=panel.querySelector('.result-picks');
    picks.querySelector('small').textContent=mailaiTemplate`选择两份成果对比 · 已选 ${chosen.size}/2`;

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
  async function details(item){
    const weekly=item.kind==='weekly';
    const [info,preview]=await Promise.all([
      request(weekly?skills+'/runs/'+item.run_id:base+'/report/'+item.mid),
      request(base+'/preview?key='+encodeURIComponent(item.key))
    ]);
    const versions=family?items:reader?.versions|| (item.total>1?(await request(base+'/library?'+new URLSearchParams({
      anchor:item.key,offset:Math.floor((item.position-1)/30)*30
    }))).items:[item]);
    rememberReader();
    reader={item,text:preview.text,versions};
    const formats=weekly?info.outputs.map(f=>f.role):['xlsx','docx','pptx','pdf'];
    const names=weekly?[mailaiText('营销周报智能分析')+(item.version?' · v'+item.version:'')]:info.names;
    const uploads=weekly?Object.values(info.options.uploads||{}):[];
    const sources=weekly?(info.result.sources||[]).map(s=>({id:s.email_id,subject:s.name})):info.sources;
    const origin=names.length?names.join(' · '):info.watch?mailaiText('持续任务'):mailaiText('对话');
    const count=weekly?sources.length:info.count;
    const picker=versions.length>1&&versions.some(r=>r.key===item.key)?`<select data-version aria-label="${esc(copy('timeline'))}">${versions.map((r,i)=>`<option value="${i}" ${r.key===item.key?'selected':''}>${version(r)}</option>`).join('')}</select>`:'';
    panel.innerHTML=`<div class="result-body result-reader">
      <header>${back('list',family?copy('timeline'):copy('tab'))}
        ${!selecting&&!family&&item.total>1?btn('versions',mailaiTemplate`${item.total} 个版本`):''}
        <details class="result-more"><summary title="${esc(mailaiText('更多操作'))}" aria-label="${esc(mailaiText('更多操作'))}">···</summary>
          <div>${btn('compose',runCopy('composeResult'))}
          ${downloadFormats(formats)}
          ${item.state==='ready'?btn('pin',item.pinned?mailaiText('取消固定'):mailaiText('固定结果')):''}
          ${btn('delete',mailaiText('删除'))}</div></details></header>
      <h3>${esc(item.title)}</h3>
      <div class="result-toolbar"><small><span>${esc(type(item))}</span><span>${picker||version(item)} ${latest(item)}</span>${stamp(item)}</small></div>
      <dialog class="result-confirm" aria-labelledby="result-confirm-title" aria-describedby="result-confirm-note">
        <h3 id="result-confirm-title">${esc(mailaiText('确认删除'))} · ${version(item)}</h3>
        <p id="result-confirm-note">${weekly?esc(mailaiText('将删除此记录、上传材料和生成文件。')):esc(mailaiText('将删除此版本的报告卡片，保留对话文字和原邮件。'))}</p>
        <footer>${btn('cancel',mailaiText('取消'))}${btn('remove',mailaiText('确认删除'))}</footer></dialog>
      ${preview.excerpt?'<small>'+esc(copy('preview'))+'</small>':''}
      ${preview.table?`<div class="assistant-answer">${assistantTableHtml(preview.table.headers,preview.table.rows)}</div>`:
        assistantAnswerHtml(preview.text||mailaiText('待补充材料'),sources,owner)}
      <div class="result-info"><p>${esc(mailaiText('来源'))} · ${esc(origin)}</p>
      ${uploads.length?`<p>${esc(mailaiText('补充材料'))} · ${esc(uploads.join('、'))}</p>`:''}
      ${count?`<details><summary>${esc(mailaiText('核对原信'))} · ${count}</summary>
        ${sources.map(s=>btn('source',s.subject||'#'+s.id,s.id)).join('')}
        ${count>sources.length?'<small>'+esc(mailaiText('仅展示前 100 条来源'))+'</small>':''}</details>`:''}
      ${weekly?'':'<details><summary>'+esc(runCopy('revise'))+'</summary><div class="result-actions">'+['shorter','expandWork','mailDraft','asTable','asTasks','updateReport','restoreVersion'].map(k=>btn('revise',runCopy(k),k)).join('')+'</div></details>'}
      ${weekly?'':`<form class="result-revision"><input type="text" required maxlength="1000" name="instruction" aria-label="${esc(copy('request'))}" placeholder="${esc(copy('request'))}"><button type="submit" title="${esc(copy('draft'))}" aria-label="${esc(copy('draft'))}">${glyph('M5 12h14m-6-6 6 6-6 6')}</button></form>`}
      ${btn('open',mailaiText('继续追问'))}</div></div>`;
    const first=panel.querySelector('.result-reader .assistant-answer')?.firstElementChild;
    if(first?.matches('h2,h3,h4')&&first.textContent.trim()===item.title.trim())first.remove();
    panel.querySelectorAll('[data-table-save-outcome]').forEach(el=>el.remove());
    panel.scrollTop=positions.get(item.key)||0;
    panel.querySelector('.result-reader h3').tabIndex=-1;
    panel.querySelector('.result-reader h3').focus({preventScroll:true});
  }
  function downloadFormats(formats){
    if(!formats.length)return '';
    const marks={
      xlsx:'M6 10h9v7H6zM6 13.5h9M10 10v7',
      docx:'M6 10h9M6 13.5h9M6 17h5',
      pptx:'M6 10h9v6H6zM10.5 16v2M9 18h3',
      pdf:'M6 17c4-3 6-11 4-8s3 9 5 6-8-1-9 2'
    };
    const download=mailaiText('下载');
    return `<div class="result-formats" role="group" aria-label="${esc(download)}">${formats.map(ext=>{
      const name=ext.toUpperCase(), label=esc(download+' '+name);
      const mark=Object.hasOwn(marks,ext)?marks[ext]:marks.docx;
      return `<button type="button" data-outcome="save" data-value="${esc(ext)}" title="${label}" aria-label="${label}">
        <svg viewBox="0 0 26 26" aria-hidden="true">
          <path d="M13 22H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l5 5v5M13 2v5h5"/>
          <path d="${mark}" stroke-width="1.3"/>
          <path d="M20 15v9m-4-4 4 4 4-4" stroke-width="2.2"/>
        </svg><span>${esc(name)}</span></button>`;
    }).join('')}</div>`;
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
    reader=null;
    await refresh();
    panel.scrollTop=returnTop;
  }
  function save(item,ext,button){
    const ticket=epoch,accountId=owner;
    const source=item.run_id?'runs':'reports',id=item.run_id||item.mid;
    return saveMailaiExport({button,accountId,active:()=>current(ticket),name:item.title+'.'+ext,
      path:skills+'/'+source+'/'+id+'/'+ext,nativeSave:bridge=>bridge.save_skill_output(accountId,source,id,ext)});
  }
  async function composeOutcome(item){
    const ticket=epoch,accountId=owner;
    const preview=await request(base+'/preview?key='+encodeURIComponent(item.key));
    const plain=value=>String(value||'').replace(/[ \t]*\[email_id:\d+\]/g,'').trim();
    const text=plain(preview?.text);
    if(!text)throw new Error(mailaiText('这份成果暂无可起草的正文。'));
    if(preview.excerpt && !await mailaiAsk({
      title:runCopy('composeResult'),message:mailaiText('仅能带入这份成果的节选，请在发送前核对并补全正文。'),
      confirmText:mailaiText('用节选起草')
    }))return;
    if(!current(ticket)||reader?.item.key!==item.key)return;
    await openCompose({account_id:accountId,subject:plain(item.title),
      message_html:esc(text).replace(/\r\n?|\n/g,'<br>'),assistant_review:true});
  }
  let lastCompareData=null;
  async function compare(){
    if(chosen.size!==2)return;
    const pair=[...chosen.values()].sort((a,b)=>family?b.position-a.position:String(a.at||'').localeCompare(String(b.at||''))||Number(a.mid)-Number(b.mid));
    const parts=await Promise.all(pair.map(r=>request(base+'/preview?key='+encodeURIComponent(r.key))));
    const lines=parts.map(p=>p.text.split('\n').filter(Boolean));
    // Match each occurrence once, including repeated lines in generated tables.
    const changed=lines.map((list,i)=>{
      const counts=new Map();
      for(const line of lines[1-i])counts.set(line,(counts.get(line)||0)+1);
      return list.map(line=>{
        if(!counts.get(line))return true;
        counts.set(line,counts.get(line)-1);
        return false;
      });
    });
    const [removedCount,addedCount]=changed.map(flags=>flags.filter(Boolean).length);
    lastCompareData={pair,parts};
    const diffSummary=`<div class="result-diff-summary">
      <span class="result-diff-pill is-added">+${addedCount} ${esc(mailaiText('新增'))}</span>
      <span class="result-diff-pill is-removed">-${removedCount} ${esc(mailaiText('已移除'))}</span>
      ${btn('reselect',copy('reselect'))}
      ${btn('aiDiff',mailaiText('让小邮总结两份差异'))}
    </div>`;
    panel.innerHTML=`<div class="result-body"><div class="result-compare-nav">${back('list',family?copy('timeline'):copy('tab'))}</div>
      <h2>${esc(mailaiText('对比成果'))}</h2>
      <p>${esc(copy('diff'))}</p>
      ${diffSummary}
      <div class="result-pair">${pair.map((item,i)=>`<section>
        <b>${item.total>1?'v'+(item.total-item.position+1)+' · ':''}${esc(item.title)}</b><small>${esc(i===0?mailaiText('较早版本'):mailaiText('较新版本'))} · ${esc(time(item))}</small>
        ${btn('visit',mailaiText('打开原报告'),i)}
        ${lines[i].map((line,j)=>!changed[i][j]?`<p>${esc(line)}</p>`:`<p class="${i===0?'diff-removed':'diff-added'}">${esc(line)}</p>`).join('')||esc(mailaiText('待补充材料'))}
      </section>`).join('')}</div></div>`;
    panel.scrollTop=0;
    panel.querySelector('.result-back').focus({preventScroll:true});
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
    if(event.target.matches('.result-revision')){
      const value=event.target.elements.instruction.value.trim();
      if(value&&reader&&current(epoch)&&!panel.hasAttribute('aria-busy'))window.mailaiReading.revise(reader.item,reader.text,null,value);
      return;
    }
    run(()=>{filter.q=event.target.elements.q.value.trim();filter.offset=0;return refresh();});
  });
  panel.addEventListener('change',event=>{
    const input=event.target;
    if(input.matches('[data-version]')){
      const target=reader.versions[input.value];
      input.value=String(reader.versions.findIndex(r=>r.key===reader.item.key));
      run(async()=>{await details(target);if(family)focusKey=String(items.indexOf(target));panel.querySelector('[data-version]')?.focus({preventScroll:true});});
      return;
    }
    if(!input.matches('[data-choose]')||!current(epoch))return;
    if(panel.hasAttribute('aria-busy')){sync();return;}
    const item=items[input.dataset.choose];
    if(!input.checked)chosen.delete(item.key);
    else if(chosen.size<2)chosen.set(item.key,item);
    sync();
  });
  panel.addEventListener('click',event=>{
    const more=panel.querySelector('.result-more[open]');
    if(more&&!event.target.closest('.result-more summary'))more.open=false;
    const link=event.target.closest('.result-reader [data-email-id]');
    if(link&&current(epoch)){window.showSecretaryChat();return goToAssistantEmail(Number(link.dataset.emailId),{trigger:link});}
    const button=event.target.closest('[data-outcome]');
    if(!button)return;
    const {outcome:action,value}=button.dataset;
    if(action==='details'&&selecting){button.closest('article').querySelector('input').click();return;}
    const article=button.closest('article'),item=reader?.item||items[article?.dataset.index];
    run(async()=>{
      switch(action){
        case 'retry': return refresh();
        case 'filter': filter.category=value;filter.offset=0;return refresh();
        case 'back': {
          const anchor=family.anchor;
          family=null;chosen.clear();selecting=false;
          await refresh();
          const index=items.findIndex(r=>r.key===anchor);
          panel.querySelector(`[data-index="${index}"] [data-outcome=versions]`)?.focus({preventScroll:true});
          panel.scrollTop=listTop;return;
        }
        case 'list': return restore();
        case 'reselect':
          lastCompareData=null;chosen.clear();selecting=true;render();panel.scrollTop=returnTop;
          panel.querySelector('[data-choose]')?.focus({preventScroll:true});return;
        case 'select':
          remember(button);
          if(family&&items.length===2&&items[0].total===2){
            items.forEach(r=>chosen.set(r.key,r));
            try{await compare();}finally{chosen.clear();}
            return;
          }
          selecting=true;render();panel.scrollTop=returnTop;
          panel.querySelector('[data-choose]')?.focus({preventScroll:true});return;
        case 'versions':
          rememberReader();
          listTop=reader?returnTop:panel.scrollTop;
          reader=null;chosen.clear();selecting=false;
          family={anchor:item.key,title:item.title,offset:0};await refresh();
          panel.querySelector('.result-back')?.focus({preventScroll:true});return;
        case 'prev':case 'next': (family||filter).offset+=action==='prev'?-30:30;return refresh();
        case 'revise':{
          const ticketForRestore=epoch;
          if(value==='restoreVersion'){
            if(!confirm(runCopy('restoreNote'))||!current(ticketForRestore))return;
            await api(base+'/save-table',{method:'POST',accountId:owner,headers:{'Content-Type':'application/json'},
              body:JSON.stringify({title:item.title,restore:true,parent_mid:item.mid})});
            if(!current(ticketForRestore))return;
            reader=null;if(family)family.offset=0;return refresh();
          }
          return window.mailaiReading.revise(item,reader.text,value);
        }
        case 'details':
          remember(button);return details(item);
        case 'save': return save(item,value,button);
        case 'pin': return change(item,action);
        case 'delete': {
          const menu=panel.querySelector('.result-more');
          menu.open=false;
          menu.querySelector('summary').focus({preventScroll:true});
          panel.querySelector('.result-confirm').showModal();
          return;
        }
        case 'cancel':case 'remove': {
          const dialog=button.closest('dialog[open]');
          if(!dialog)return;
          dialog.close();
          if(action==='remove')return change(item,action);
          panel.querySelector('.result-more summary').focus({preventScroll:true});
          return;
        }
        case 'open': return open(item);
        case 'compose': return composeOutcome(item);
        case 'source': window.showSecretaryChat();return goToAssistantEmail(Number(value));
        case 'visit': return open((lastCompareData?.pair||[...chosen.values()])[Number(value)]);
        case 'compare': return compare();
        case 'aiDiff': return askAiDiff();
        case 'clear': return restore();
      }
    });
  });
  panel.addEventListener('focusout',event=>{
    const menu=event.target.closest('.result-more');
    if(menu&&event.relatedTarget&&!menu.contains(event.relatedTarget))menu.open=false;
  });
  panel.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||panel.hasAttribute('aria-busy'))return;
    const more=panel.querySelector('.result-more[open]');
    const cancel=panel.querySelector('.result-confirm[open] [data-outcome=cancel]');
    if(cancel){event.stopPropagation();cancel.click();return;}
    if(more){event.stopPropagation();more.open=false;more.querySelector('summary').focus();}
    else if(selecting&&!panel.querySelector('.plan-log')){event.stopPropagation();restore();}
  });
  // Background updates never acquire the foreground lock or replace a row
  // between pointerdown and click. User navigation invalidates pending reads.
  panel.addEventListener('pointerdown',()=>{++refreshId;},true);
  async function refreshVisible(){
    const ticket=epoch;
    const eligible=()=>current(ticket)&&!reader&&!lastCompareData&&!selecting&&!chosen.size&&
      !panel.matches('.hidden,[aria-busy]')&&!panel.querySelector('.plan-log')&&!panel.contains(document.activeElement);
    if(!eligible())return;
    const id=++refreshId;
    const query=family?{anchor:family.anchor,offset:family.offset}:filter;
    try{
      const latest=await request(base+'/library?'+new URLSearchParams(query));
      if(id!==refreshId||!eligible()||JSON.stringify(page)===JSON.stringify(latest))return;
      if(!latest.items.length&&(family||filter.offset))return load();
      const top=panel.scrollTop;
      page=latest;items=latest.items;
      render();panel.scrollTop=top;
    }catch(error){
      if(current(ticket)&&error.name!=='AbortError')console.debug('Result refresh failed',error.name);
    }
  }
  window.mailaiOutcomes={show,reset,refreshVisible};
})();
