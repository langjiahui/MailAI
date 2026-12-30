/* Mailbox-local search and explicit, reusable copies. Search never sends a prompt. */
window.mailaiLibrary = (() => {
  const el = id => document.getElementById('assistant-' + id);
  const panel = el('history-panel'), input = el('history-search'), list = el('history-list');
  const tools = el('library-tools'), results = el('library-results'), count = el('history-count');
  const nav = el('match-nav'), messages = el('messages'), heading = panel.querySelector('b');
  const t = key => mailaiT('library.' + key) || MAILAI_UI_COPY['library.'+key][0], owner = () => activeMailAccount()?.id;
  const url = '/api/assistant/library';
  const scopes = ['all','chat','files','favorite','library','tasks'];
  const symbols = {chat:'chat',files:'file',favorite:'star',library:'book',tasks:'task'};
  let projects = [], projectName = '';
  let scope = 'all', query = '', account, ticket = 0, timer, request, hits = [], match;
  let detail, savedTop = 0, lastResult, historyMode = false, comparing;
  const text = (tag, value, cls) => {
    const node = document.createElement(tag);
    if(cls)node.className = cls;
    node.textContent = value;
    return node;
  };
  function button(label, icon, run, compact=false) {
    const b = text('button','','xy-action');
    b.type = 'button';
    if(icon)b.innerHTML = xiaoyouIcon(icon);
    if(!compact)b.append(document.createTextNode(label));else b.classList.add('xy-icon-only');
    b.title = label;
    b.setAttribute('aria-label',label);
    b.onclick = async () => {
      const id = owner();
      try { await run(b); }
      catch(e) { if(id===owner() && e.name!=='AbortError')toast(mailaiSystemMessage(e.message),'warn'); }
    };
    return b;
  }
  function cancel(){
    ++ticket;
    clearTimeout(timer);
    request?.abort();
    request = null;
  }
  function title(key){
    heading.dataset.i18n = key;
    heading.textContent = mailaiT(key) || (key==='asst.history'?mailaiText('历史会话'):t('search'));
  }
  function clearMatch(){
    if(!match)return;
    const row = match.row;
    row.classList.remove('xy-located');
    row.querySelectorAll('mark.xy-hit').forEach(m=>m.replaceWith(...m.childNodes));
    row.normalize();
    nav.hidden = true;
    nav.replaceChildren();
    match = null;
  }
  function reset(){
    cancel();
    clearMatch();
    hits = [];
    detail = lastResult = null;
    account = null;
    projects = []; projectName = '';
    query = input.value = '';
    tools.replaceChildren();
    results.replaceChildren();
    tools.hidden = results.hidden = true;
    list.hidden = false;
    panel.classList.add('hidden');
    panel.classList.remove('xy-detail');
    title('asst.history');
  }
  function close(){
    const target = historyMode ? el('overflow') : el('global-search');
    reset();
    (target || el('overflow'))?.focus({preventScroll:true});
  }
  function history(){
    reset();
    historyMode = true;
    scope = 'all';
    account = owner();
  }
  function open(next='all'){
    window.showSecretaryChat();
    reset();
    historyMode = false;
    account = owner();
    if(comparing?.account!==account)comparing=null;
    panel.classList.remove('hidden');
    select(next);
    input.focus({preventScroll:true});
  }
  function filters(){
    title(historyMode && !query ? 'asst.history' : 'library.search');
    tools.replaceChildren();
    for(const key of scopes){
      const b = button(t(key),null,()=>select(key));
      b.setAttribute('aria-pressed',String(key===scope));
      b.dataset.scope = key;
      tools.append(b);
    }
    if(scope==='library'){
      if(projects.length){
        const picker = document.createElement('select');
        picker.setAttribute('aria-label',t('project'));
        picker.add(new Option(t('allProjects'),''));
        for(const value of projects)picker.add(new Option(value,value));
        picker.value = projectName;
        picker.onchange = ()=>{projectName = picker.value;input.value = '';select('library');};
        tools.append(picker);
        if(projectName && hits.length && hits.length<=6 && !query){
          tools.append(button(t('quoteGroup')+' ('+hits.length+')','link',()=>{
            if(account!==owner() || !addRefs(hits.map(item=>({source:'item',id:item.id,title:item.title}))))return;
            reset();el('input').focus();
          }));
        }
      }
      const upload = document.createElement('input');
      upload.type = 'file';
      upload.hidden = true;
      upload.accept = '.pdf,.docx,.pptx,.xlsx,.xls,.odt,.ods,.odp,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.html,.htm,.yaml,.yml,.log,.rst,.tex,.ics,.vcf,.srt,.vtt';
      const action = button(t('import'),'upload',()=>upload.click());
      upload.onchange = async () => {
        const file = upload.files[0], id = account;
        if(!file || !id || id!==owner())return;
        upload.value = '';
        if(file.size>16*1024*1024)return toast(t('large'),'warn');
        action.disabled = true;
        action.textContent = t('loading');
        try {
          await api(url+'/import?name='+encodeURIComponent(file.name),{method:'POST',accountId:id,body:file});
          if(id!==owner())return;
          toast(t('savedLibrary'),'success');
          if(account===id && scope==='library' && !detail){input.value = ''; projectName='';select('library');}
        } catch(e){if(id===owner())toast(mailaiSystemMessage(e.message),'warn');}
        finally {if(action.isConnected)filters();}
      };
      tools.append(upload,action);
    }
    if(comparing && comparing.account===owner())tools.append(button(t('stopCompare'),'close',()=>{comparing=null;filters();}));
    tools.hidden = false;
  }
  function select(key, delay=0){
    cancel();
    scope = key;
    if(scope!=='library')projectName='';
    hits = [];
    if(scope!=='all')historyMode = false;
    query = input.value.trim();
    if(historyMode && !query){
      title('asst.history');
      tools.hidden = results.hidden = true;
      list.hidden = false;
      results.replaceChildren();
      renderAssistantHistoryList();
      return;
    }
    detail = null;
    panel.classList.remove('xy-detail');
    filters();
    list.hidden = true;
    results.hidden = false;
    count.textContent = '';
    results.replaceChildren(text('p',t('busy'),'xy-empty'));
    timer = setTimeout(()=>load(false),delay);
  }
  function historySearch(){
    if(panel.classList.contains('hidden'))return;
    select(scope,170);
  }
  async function load(append){
    const seq = ++ticket;
    if(account!==owner())return;
    const params = new URLSearchParams({q:query,scope,offset:hits.length,project:projectName});
    request = new AbortController();
    const previous = results.querySelector('.xy-more');
    if(previous)previous.disabled = true;
    try {
      const data = await api(url+'/search?'+params,{accountId:account,signal:request.signal});
      if(seq!==ticket || account!==owner())return;
      if(!append)results.replaceChildren();
      previous?.remove();
      for(const item of data.items){
        hits.push(item);
        results.append(resultRow(item));
      }
      if(scope==='library' && !append){
        projects=data.projects;
        if(projectName && !projects.includes(projectName)){projectName='';select(scope);return;}
        filters();
      }
      if(!hits.length){
        const empty = query ? 'noResults' : scope==='favorite'?'emptyFavorite':scope==='library'?'emptyLibrary':'empty';
        results.append(text('p',t(empty),'xy-empty'));
      }
      count.textContent = String(hits.length)+(data.more?'+':'');
      if(data.more){
        const more = button(t('more'),'down',()=>load(true));
        more.classList.add('xy-more');
        results.append(more);
      }
    } catch(e){
      if(seq!==ticket || account!==owner())return;
      if(previous){previous.disabled=false;toast(mailaiSystemMessage(e.message),'warn');}
      else results.replaceChildren(text('p',mailaiSystemMessage(e.message),'xy-empty'));
    }
  }
  function highlighted(node, value){
    const pos = query ? value.toLowerCase().indexOf(query.toLowerCase()) : -1;
    if(pos<0)node.textContent = value;
    else node.append(value.slice(0,pos),text('mark',value.slice(pos,pos+query.length),'xy-hit'),value.slice(pos+query.length));
    node.setAttribute('data-user-content','');
    return node;
  }
  function resultRow(item){
    const row = text('article','','xy-result');
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'xy-open';
    main.dataset.mid = item.mid || '';
    const label = item.kind==='chat' ? (item.role==='user'?'user':'bot') : item.kind;
    const meta = text('small','','xy-meta');
    meta.innerHTML = xiaoyouIcon(symbols[item.kind]);
    meta.append(t(label),text('time',fmtDate(item.date)));
    main.append(meta, highlighted(text('strong',''),item.kind==='files'?item.filename:item.title));
    if(item.project)meta.append(text('span',item.project));
    const snippet = item.kind==='files'?item.title:item.snippet;
    if(snippet)main.append(highlighted(text('span',''),snippet));
    if(item.expired)main.append(text('small',t('expired')));
    row.append(main);
    const saved = ['favorite','library'].includes(item.kind);
    main.onclick = async () => {
      lastResult = main;
      savedTop = results.scrollTop;
      if(account!==owner())return;
      if(item.kind==='tasks')return window.mailaiWatches.open(item.id);
      if(saved)return read(item.id);
      await locate(item);
    };
    if(item.expired)return row;
    const accountId = account;
    const actions = text('div','','xy-inline');
    if(item.filename){
      actions.append(window.mailaiFiles.downloadButton({id:saved?item.id:item.file_id,filename:item.filename},
        accountId,()=>owner()===accountId && row.isConnected,{saved,compact:true}));
    }
    if(item.kind==='chat'||item.kind==='files'){
      if(item.kind==='chat')actions.append(button(t('quote'),'link',()=>cite(item),true));
      for(const kind of ['favorite','library']){
        const b = button(t(kind==='favorite'?(item.file_id?'starFile':'save'):'add'),symbols[kind],
          btn=>save(btn,kind,item.mid,item.file_id),true);
        b.dataset.keep = kind;
        b.dataset.fileId = item.file_id || '';
        actions.append(b);
      }
    }
    if(actions.childElementCount)row.append(actions);
    return row;
  }
  function back(){
    cancel();
    panel.classList.remove('hidden','xy-detail');
    results.querySelector('.xy-reader')?.remove();
    filters();
    detail = null;
    results.scrollTop = savedTop;
    if(lastResult?.isConnected)lastResult.focus({preventScroll:true});
    else input.focus({preventScroll:true});
  }
  async function read(id){
    cancel();
    const seq = ticket;
    try {
      const item = await api(url+'/items/'+id,{accountId:account});
      if(seq!==ticket||account!==owner())return;
      detail = item;
      panel.classList.add('xy-detail');
      tools.hidden = true;
      const reader = text('div','','xy-reader'), actions = text('div','','xy-options');
      const backBtn = button(t('back'),'back',back);
      actions.append(backBtn);
      if(item.mid)actions.append(button(t('source'),'chat',()=>locate(item)));
      if(item.content){
        actions.append(button(t('quote'),'link',()=>cite(item)));
        actions.append(button(t(comparing && comparing.id!==item.id?'compare':'first'),'exchange',()=>compare(item,reader)));
      }
      if(item.kind==='library')actions.append(button(item.project||t('project'),'folder',()=>project(item,reader)));
      if(item.filename){
        actions.append(button(t('preview'),'eye',b=>window.mailaiFiles.preview(b,reader,'items',id,item.filename)));
        const accountId = account;
        actions.append(window.mailaiFiles.downloadButton(item,accountId,
          ()=>owner()===accountId && reader.isConnected,{saved:true}));
      }
      const remove = button(t(item.kind==='favorite'?'unstar':'remove'),'trash',()=>{
        const confirm = text('div','','xy-options');
        const yes = button(t('confirm'),'trash',async b=>{
          if(owner()!==account || detail!==item)return;
          b.disabled = true;
          try{
            await api(url+'/items/'+id,{method:'DELETE',accountId:account});
            if(owner()!==account || detail!==item)return;
            messages.querySelectorAll('[data-copy-id="'+id+'"]').forEach(btn=>flag(btn,null));
            if(comparing?.id===id)comparing=null;
            select(scope);
            toast(t('removed'),'success');
          }finally{b.disabled=false;}
        });
        confirm.append(text('span',t('confirmNote')),yes,button(t('cancel'),null,()=>{
          confirm.replaceWith(remove);remove.focus();
        }));
        remove.replaceWith(confirm);
        confirm.lastElementChild.focus();
      });
      actions.append(remove);
      reader.append(actions,highlighted(text('h3',''),item.title));
      if(!item.mid && item.has_source)reader.append(text('small',t('lost')));
      if(item.filename && item.content)reader.append(text('small',t('snippet')));
      reader.append(highlighted(text('div','','xy-text'),item.content || t('fileOnly')));
      results.querySelector('.xy-reader')?.remove();
      results.append(reader);
      results.scrollTop = 0;
      backBtn.focus({preventScroll:true});
    } catch(e){if(seq===ticket && owner()===account)toast(mailaiSystemMessage(e.message),'warn');}
  }
  async function compare(item,reader){
    if(!comparing||comparing.id===item.id){
      comparing={id:item.id,account};
      back();
      toast(t('chooseSecond'),'info');
      return;
    }
    const data = await api(url+'/compare?left='+comparing.id+'&right='+item.id,{accountId:account});
    if(owner()!==account||!reader.isConnected)return;
    comparing=null;
    const body=text('div','','xy-diff');
    body.append(button(t('back'),'back',back),text('h3',data.before+' → '+data.after),
      text('small',t('diff')+'  +'+data.added+'  −'+data.removed));
    for(const line of data.lines)body.append(text('div',line,line.startsWith('+')?'xy-plus':line.startsWith('-')?'xy-minus':''));
    reader.replaceChildren(body);
    results.scrollTop=0;
  }
  function project(item,reader){
    if(reader.querySelector('input'))return;
    const form=text('form','','xy-options');
    const field=text('input','');
    field.placeholder=t('project');
    field.setAttribute('aria-label',t('project'));
    field.maxLength=80;
    field.value=item.project;
    const submit=button(mailaiText('保存'),'check',async()=>{
      if(owner()!==account || detail!==item)return;
      await api(url+'/items/'+item.id+'/project',{method:'PUT',accountId:account,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:field.value})});
      if(owner()===account && detail===item){projectName=field.value.trim();input.value='';select('library');}
    });
    form.append(field,submit,button(t('cancel'),null,()=>form.remove()));
    form.onsubmit=e=>{e.preventDefault();submit.click();};
    reader.prepend(form);
    field.focus();
  }
  function flag(b,id){
    const favorite = b.dataset.keep==='favorite';
    const key = favorite?(id?'saved':b.dataset.fileId?'starFile':'save'):(id?'added':'add');
    if(id)b.dataset.copyId = id;else delete b.dataset.copyId;
    b.dataset.i18nTitle = b.dataset.i18nAria = 'library.'+key;
    b.title = t(key);
    const label=b.querySelector('span');
    if(label)label.textContent=b.title;
    b.setAttribute('aria-label',b.title);
    b.classList.toggle('is-done',Boolean(id));
  }
  function restore(row,saved){
    for(const b of row?.querySelectorAll('[data-keep]') || []){
      const item = saved?.find(s=>s.kind===b.dataset.keep && s.file_id===b.dataset.fileId);
      if(item)flag(b,item.id);
    }
  }
  async function save(b, kind, mid, file_id=''){
    if(b.dataset.copyId)return open(kind);
    const accountId = owner();
    if(!accountId||!mid)return toast(t('pending'),'warn');
    b.disabled = true;
    try{
      const data = await api(url+'/items',{method:'POST',accountId,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind,mid:Number(mid),file_id})});
      if(accountId!==owner())return;
      flag(b,data.id);
      restore(messages.querySelector('.assistant-message[data-message-id="'+Number(mid)+'"]'),
        [{kind,file_id,id:data.id}]);
      toast(t(kind==='favorite'?'savedFavorite':'savedLibrary'),'success');
      return data.id;
    }finally{b.disabled=false;}
  }
  function controls(parent,user=false,fileId=''){
    for(const kind of user?['favorite']:['favorite','library']){
      const b = button('', symbols[kind],btn=>save(btn,kind,btn.closest('.assistant-message')?.dataset.messageId,fileId),true);
      b.classList.add(user?'xy-user-save':'assistant-turn-btn');
      b.dataset.keep = kind;
      b.dataset.fileId = fileId;
      flag(b,null);
      parent.append(b);
    }
  }


  // Anchor on the persisted message ID. A match may be far below the first
  // screen of a long reply or inside a folded report.
  function markMessage(row){
    const root = row.querySelector('.assistant-bubble');
    if(!query || !root)return [];
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const chunks = [];
    let full = '';
    while(walker.nextNode()){
      const n = walker.currentNode;
      if(n.parentElement.closest('.assistant-turn-footer,.assistant-followup-bar,.assistant-harness-steps,svg,script,style'))continue;
      chunks.push({n,start:full.length});
      full += n.data;
    }
    const parts = [], lower = full.toLowerCase(), needle = query.toLowerCase();
    let pos = 0, idx = 0;
    while((pos = lower.indexOf(needle,pos))!==-1 && parts.length<500){
      const end = pos+needle.length;
      while(idx<chunks.length && chunks[idx].start+chunks[idx].n.length<=pos)idx++;
      const group = [];
      for(let j=idx;j<chunks.length&&chunks[j].start<end;j++){
        const c = chunks[j];
        const start = Math.max(0,pos-c.start), stop = Math.min(c.n.length,end-c.start);
        if(stop>start)group.push({c,start,stop});
      }
      if(group.length)parts.push(group);
      pos = end;
    }
    // Split from right to left to preserve offsets and existing listeners.
    for(const group of [...parts].reverse()){
      for(const segment of group){
        const {c,start,stop} = segment;
        c.n.splitText(stop);
        const node = c.n.splitText(start), mark = text('mark','','xy-hit');
        node.replaceWith(mark);
        mark.append(node);
        segment.mark = mark;
      }
    }
    return parts.map(group=>group.map(s=>s.mark));
  }
  function move(index){
    const {groups,row} = match;
    match.index = index;
    for(const [i,group] of groups.entries())for(const m of group)m.classList.toggle('xy-current',index===i);
    const target = groups[index]?.[0] || row;
    for(let n=target;n&&n!==row;n=n.parentElement)if(n.tagName==='DETAILS')n.open=true;
    nav.querySelector('small').textContent = groups.length ? (index+1)+' / '+groups.length : t('hit');
    const rect = messages.getBoundingClientRect(), dest = target.getBoundingClientRect();
    const scale = rect.height / messages.offsetHeight || 1;
    window.mailaiAssistantScroll.restore(messages.scrollTop+(dest.top-rect.top)/scale-
      (target===row?16:messages.clientHeight*.32));
  }
  async function locate(item){
    const id = account, seq = ticket;
    if(!id||id!==owner())return;
    try{
      if(assistantConversationId!==item.cid || !messages.querySelector('.assistant-message[data-message-id="'+item.mid+'"]')){
        await loadAssistantConversation(item.cid,item.mid,false,item.title);
      }
      if(id!==owner() || seq!==ticket || assistantConversationId!==item.cid)return;
      const row = messages.querySelector('.assistant-message[data-message-id="'+item.mid+'"]');
      if(!row)return toast(t('lost'),'warn');
      clearMatch();
      panel.classList.add('hidden');
      window.mailaiAssistantScroll.pause();
      const groups = markMessage(row);
      row.classList.add('xy-located');
      match = {row,groups,index:0};
      const next = d=>move((match.index+groups.length+d)%groups.length);
      const returnBtn = button(t('back'),'back',()=>{clearMatch();back();});
      nav.replaceChildren(returnBtn,text('small',''));
      if(groups.length>1)nav.append(button(t('prev'),'up',()=>next(-1),true),button(t('next'),'down',()=>next(1),true));
      nav.append(button(mailaiText('关闭'),'close',()=>{clearMatch();messages.focus({preventScroll:true});},true));
      nav.hidden = false;
      returnBtn.focus({preventScroll:true});
      const revision=assistantRevision;
      requestAnimationFrame(()=>{if(match?.row===row && revision===assistantRevision)move(0);});
    }catch(e){
      if(id===owner() && seq===ticket)toast(mailaiSystemMessage(e.message),'warn');
    }
  }

  const tray = text('div','','xy-references');
  tray.hidden = true;
  el('form').before(tray);
  let refs = [], refOwner;
  function renderRefs(){
    tray.replaceChildren();
    tray.hidden = !refs.length;
    for(const ref of refs){
      const b = button(t('removeRef')+' '+ref.title,'close',()=>{
        refs = refs.filter(r=>r!==ref);
        renderRefs();
      },true);
      b.prepend(text('span',ref.title));
      tray.append(b);
    }
  }
  function clearRefs(){refs = [];renderRefs();}
  function addRefs(items){
    if(refOwner!==owner())clearRefs();
    refOwner = owner();
    const add = items.filter(item=>!refs.some(r=>r.id===item.id && r.source===item.source));
    if(refs.length+add.length>6){toast(t('maxRefs'),'warn');return false;}
    refs.push(...add);
    renderRefs();
    return true;
  }
  function cite(item){
    if(account!==owner())return;
    const source = item.kind==='chat'?'message':'item';
    if(!addRefs([{source,id:source==='message'?item.mid:item.id,title:item.title}]))return;
    reset();
    el('input').focus();
  }
  function snapshot(){return refOwner===owner()?refs.map(({source,id})=>({source,id})):[];}
  el('global-search').onclick = ()=>panel.classList.contains('hidden')?open():close();
  for(const b of document.querySelectorAll('[data-library-open]'))b.onclick = ()=>open(b.dataset.libraryOpen);
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.isComposing){
      event.preventDefault();
      const hit = results.querySelector('.xy-open');
      if(hit)hit.click();else if(!results.hidden){cancel();load(false);}
    }
  });
  el('panel').addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.isComposing||!el('overflow-list').hidden)return;
    if(!panel.classList.contains('hidden')){
      event.preventDefault();event.stopPropagation();
      if(detail)back();else close();
    }else if(match){
      event.preventDefault();event.stopPropagation();clearMatch();
    }
  },true);
  document.addEventListener('mailai:language-changed',()=>{
    if(!tools.hidden && !panel.classList.contains('hidden'))select(scope);
    renderRefs();
  });
  function command(question){
    const q=String(question||'').trim();
    const find=q.match(/^(?:请|帮我)?(?:搜索|查找|找一下|搜一下)(?:以前的|之前的|历史)?(?:对话|聊天记录|小邮记录|资料库|收藏)(?:中的|里的|中|里)?[：: ]*(.*)$/u);
    if(!find)return false;
    if(el('input').value.trim()===q){el('input').value='';resizeAssistantInput();}
    openAssistant();open(/资料库/u.test(q)?'library':/收藏/u.test(q)?'favorite':'chat');
    input.value=find[1].replace(/^[「“]|[」”]$/gu,'');
    select(scope);
    return true;
  }
  async function citeFile(entry,file){
    const b = entry.querySelector('[data-keep=library]');
    const id = Number(b.dataset.copyId)||await save(b,'library',entry.closest('.assistant-message')?.dataset.messageId,file.id);
    if(id && b.isConnected && addRefs([{source:'item',id,title:file.filename}]))el('input').focus();
  }
  return {t,button,citeFile,command,open,reset,history,historySearch,close,clearMatch,controls,restore,snapshot,clearRefs,addRefs};
})();
