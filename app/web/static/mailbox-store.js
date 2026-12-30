/* Bounded account/query snapshots. Originals and server sync never block a view. */
(() => {
  const entries = new Map(), MAX_VIEWS = 12, MAX_ROWS = 4000, WINDOW_PAGES = 5;
  let current = null, activeRequest = null, painting = false, sequence = 0, skeletonTimer = 0;
  function clearListPending(){
    clearTimeout(skeletonTimer);skeletonTimer=0;
    document.getElementById('email-list')?.classList.remove('is-list-pending');
  }
  let reportedAt=0;
  let reporting=false;
  function report(stage,error,started=performance.now()){
    if(reporting || Date.now()-reportedAt<5000)return;reportedAt=Date.now();reporting=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
    const code=error?.code==='REQUEST_TIMEOUT'?'REQUEST_TIMEOUT':error?.status?'HTTP_ERROR':['AbortError','TypeError','RangeError'].includes(error?.name)?error.name:'Error';
    void fetch('/api/mailbox/list-diagnostic',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json',...(owner()?{'X-MailAI-Account':owner()}:{})},
      body:JSON.stringify({stage,code,milliseconds:Math.min(300000,Math.max(0,Math.round(performance.now()-started)))})}).catch(()=>{}).finally(()=>{clearTimeout(timer);reporting=false;});
  }
  const owner = () => activeMailAccount()?.id || '';
  const workflow = () => window.mailaiProductivityQuery?.() || {workflow:'all'};
  function projectedQuery(){
    const {projection,parsed,revision,phase}=mailSearchState;
    if(!currentFilter.search || revision!==searchRevision || !projection || projection.ids || !parsed || phase==='error')return null;
    return {assistant_query:projection.canonical || currentFilter.search,excluded_ids:projection.excluded || []};
  }
  const supports = () => !currentFilter.search || Boolean(projectedQuery());
  const query = () => ({...projectedQuery(),status:currentFilter.status || '',folder:currentServerFolder || '',days:currentFilter.days || 9999,
    verdict:currentFilter.verdict || '',category:currentFilter.category || '',priority:currentFilter.priority || '',
    domain:currentFilter.domain || '',unread:Boolean(currentFilter.unread),attachments:Boolean(currentFilter.attachments),
    tags:[...(currentFilter.mailTags || [])].sort(),tag_mode:currentFilter.mailTagMode || 'any',sort:currentFilter.sort==='subject-first'?'date-desc':currentFilter.sort || 'date-desc',
    workflow:specialMailbox?'all':workflow().workflow || 'all',unified:Boolean(unifiedMailbox),special:specialMailbox || '',conversations:Boolean(!specialMailbox && workflow().conversations)});
  // A unified cursor belongs to the set of visible mailboxes. Reading a
  // message changes the active sending account, not that cursor's scope.
  const keyOf = q => JSON.stringify([q.unified ? _systemConfig.accounts.map(a=>a.id).sort() : owner(),q]);
  const requestAccount = entry => entry.query.unified ? owner() : entry.owner;
  const rowKey = row => `${row._account_id || ''}:${row.id}`;
  const rowsOf = entry => [...entry.pages].sort((a,b)=>a[0]-b[0]).flatMap(([,page])=>page.items);
  const live = (key,nav) => supports() && keyOf(query())===key && mailboxNavigationRevision===nav;
  // Optimistic read/star changes can mutate display rows. Keep the server's
  // original page separate so a delta never inherits a local optimistic edit.
  const snapshots=new WeakMap();
  function rememberPage(page,token){
    if(token)snapshots.set(page,{token,json:JSON.stringify(page.items)});
  }
  function derive(q,key){
    if(q.assistant_query || q.special || q.conversations || !['','all'].includes(q.workflow))return null;
    const source=[...entries.values()].reverse().find(entry=>{
      const base=entry.query;
      return !base.assistant_query && entry.key===keyOf(base) && entry.data && !entry.invalid && !entry.anchor && entry.pages.has(0) && !entry.data.next &&
        rowsOf(entry).length===entry.data.total && !base.special && !base.conversations &&
        base.status===q.status && base.folder===q.folder && base.unified===q.unified &&
        (base.days===9999 || base.days===365000 || base.days===q.days) &&
        !base.verdict && !base.category && !base.priority && !base.domain && !base.unread && !base.attachments && !base.tags.length && ['','all'].includes(base.workflow);
    });
    if(!source)return null;
    const date=row=>{const value=new Date(row.date || row.created_at || 0).getTime();return Number.isFinite(value)?value:0;};
    const rows=rowsOf(source).filter(row=>(!q.priority || row.priority===q.priority) && (!q.domain || getDomain(row.from_addr)===q.domain) &&
      (!q.unread || !row.is_read && row.direction!=='outgoing') && (!q.attachments || row.attachments?.length) &&
      ([9999,365000].includes(q.days) || date(row)>=Date.now()-q.days*86400000));
    const risk=row=>!q.verdict || mailVerdictKey(row)===q.verdict;
    const category=row=>!q.category || (row.category || '未分类')===q.category;
    const tags=row=>!q.tags.length || (q.tag_mode==='all'?q.tags.every(name=>row.tags?.some(tag=>tag.name===name)):q.tags.some(name=>row.tags?.some(tag=>tag.name===name)));
    const facets={risk:{},categories:{},tags:{}};
    for(const row of rows){
      if(category(row) && tags(row)){const name=mailVerdictKey(row);facets.risk[name]=(facets.risk[name] || 0)+1;}
      if(risk(row) && tags(row)){const name=row.category || '未分类';facets.categories[name]=(facets.categories[name] || 0)+1;}
      if(risk(row) && category(row))for(const tag of row.tags || [])facets.tags[tag.name]=(facets.tags[tag.name] || 0)+1;
    }
    const items=rows.filter(row=>risk(row) && category(row) && tags(row));
    items.sort((a,b)=>(q.sort==='score-desc'?(Number(b.score || 0)-Number(a.score || 0)):q.sort==='date-asc'?date(a)-date(b):date(b)-date(a)) ||
      (q.sort==='date-asc'?a.id-b.id:b.id-a.id) || (q.sort==='date-asc'?1:-1)*String(a._account_id || '').localeCompare(String(b._account_id || '')));
    const data={...source.data,items,total:items.length,facets,next:''};
    return {key,query:q,owner:owner(),pages:new Map([[0,data]]),cursors:new Map([[0,'']]),data,checked:source.checked,scroll:0};
  }
  function trim(entry) {
    entries.delete(entry.key); entries.set(entry.key,entry);
    let count = [...entries.values()].reduce((n,e)=>n+rowsOf(e).length,0);
    for (const [key,value] of entries) {
      if(entries.size<=MAX_VIEWS && count<=MAX_ROWS)break;
      if(value===entry)continue;
      count-=rowsOf(value).length;value.controller?.abort();entries.delete(key);
    }
  }
  function remember() {
    if(!current || current.key!==keyOf(current.query))return;
    current.scroll=document.getElementById('email-list')?.scrollTop || 0;
    current.renderLimit=mailRenderLimit;
    const detail=selectedEmailDetail;
    // Keep one bounded reading snapshot per cached view, not attachment bytes.
    if(detail)current.reading=String(detail.body_html || '').length+String(detail.body_text || '').length<500000
      ? {id:selectedEmailId,account:selectedEmailAccountId,owner:owner(),detail} : null;
  }
  function paint(entry,{silent=true,restore=false,fromStart=false}={}) {
    // Read once before changing the sidebar or list. This layer owns scroll
    // restoration for paged views, including the extra navigation buttons.
    const list=document.getElementById('email-list');
    const priorScroll=silent && !restore && !fromStart ? list.scrollTop : 0;
    clearListPending();
    painting=true;
    try {
      // Replacing even one paging button can invalidate the entire scroll
      // container in WebKit. Preserve matching controls during paging as well
      // as background refreshes that land between pointerdown and click.
      const sameEntry=current===entry;
      current=entry;const rows=rowsOf(entry);mailboxLocalCounts=entry.data.counts;
      if(entry.query.assistant_query){
        searchResults=rows;
        mailSearchState.phase='done';
      }else if(entry.query.special==='sent')sentMessages=rows;
      else if(entry.query.special==='drafts')savedDrafts=rows;
      else allEmails=rows;
      if(entry.query.assistant_query)mailRenderLimit=200;
      else if(restore)mailRenderLimit=entry.renderLimit || 240;
      updateSidebar();
      const domain=document.getElementById('filter-domain');
      if(domain){
        const chosen=currentFilter.domain;
        const names=[...new Set([...entry.data.domains,...(chosen?[chosen]:[])])].sort();
        domain.innerHTML=`<option value="" data-i18n="ui.790b4b3e9a17">${esc(mailaiT('ui.790b4b3e9a17') || '不限域名')}</option>`+
          names.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('');domain.value=chosen;
      }
      applyFilters({silent,page:entry.data});
      const indices=[...entry.pages.keys()].sort((a,b)=>a-b),first=indices[0],last=indices.at(-1);
      const hasNext=entry.pages.get(last)?.next && rows.length<=mailRenderLimit;
      const controls=new Map([...list.querySelectorAll('[data-mail-page]')].map(node=>[node.dataset.mailPage,node]));
      function button(text,action,atStart=false){
        const prior=controls.get(action);
        if(sameEntry && prior && prior.hasAttribute('data-mail-retry')===(entry.error===action)){
          controls.delete(action);
          return;
        }
        const node=document.createElement('button');node.type='button';node.className='email-render-more';node.dataset.mailPage=action;
        if(entry.error===action){
          node.dataset.mailRetry='';
          text=mailaiText('继续加载失败，点击重试');
        }
        const source=mailaiCopySource(text);mailaiBindUI(node,'textContent',()=>mailaiText(source));node.onclick=()=>navigate(entry,action);
        atStart?list.prepend(node):list.append(node);
      }
      if(first>0 || entry.anchor){button(mailaiText('返回列表开头'),'first',true);if(first>0 && entry.cursors.has(first-1))button(entry.query.assistant_query?mailaiText('上一页'):mailaiText('显示上一批'),'previous',true);}
      if(hasNext)button(entry.query.assistant_query?mailaiText('下一页'):mailaiText('显示更多'),'next');
      for(const node of controls.values())node.remove();
      if(fromStart){
        list.scrollTop=0;
      }else if(restore){
        const reading=entry.reading;
        if(reading && reading.owner===requestAccount(entry) && allEmails.some(row=>row.id===reading.id && (!row._account_id || row._account_id===reading.account))){
          selectedEmailId=reading.id;selectedEmailAccountId=reading.account;selectedEmailDetail=reading.detail;
          document.querySelector('.reading-pane')?.classList.add('show');renderReadingPane(reading.detail);syncSelectedEmailVisual(reading.id,{accountId:reading.account});
        }
        const targetScroll=entry.scroll || 0;
        const nav=mailboxNavigationRevision;
        list.scrollTop=targetScroll;
        if(typeof requestAnimationFrame==='function')requestAnimationFrame(()=>{if(current===entry && live(entry.key,nav))list.scrollTop=targetScroll;});
      }else if(priorScroll){
        list.scrollTop=priorScroll;
      }
    } finally {painting=false;}
  }
  async function fetchPage(entry,index,cursor,nav){
    const snapshot=beginSidebarSnapshot(),readSeq=snapshot.readSeq,account=requestAccount(entry);
    const result=await api('/api/mailbox/list?filters='+encodeURIComponent(JSON.stringify(entry.query))+'&cursor='+encodeURIComponent(cursor || '')+'&window_pages=1',
      {accountId:account});
    if(!live(entry.key,nav))return;
    applyInboxCounts(result,entry,snapshot);
    rememberPage(result,result.snapshots?.[0]);
    window.mailaiPreserveLocalReadState?.(result.items,account,readSeq);
    // Reuse unchanged objects so local read/star state and selection stay stable.
    const known=new Map(rowsOf(entry).map(row=>[rowKey(row),row]));
    result.items=result.items.map(row=>{const previous=known.get(rowKey(row));return previous && JSON.stringify(previous)===JSON.stringify(row)?previous:row;});
    entry.pages.set(index,result);entry.cursors.set(index,cursor || '');
    if(result.next)entry.cursors.set(index+1,result.next);
    entry.data=result;entry.invalid=false;entry.error=false;entry.checked=Date.now();
    trim(entry);return result;
  }
  async function load({silent=false,force=false,requireFresh=false,fromStart=false}={}) {
    if(!supports()){clearListPending();return null;}
    const q=query(),key=keyOf(q),nav=mailboxNavigationRevision,token=++sequence,started=performance.now();
    if(current && current.key!==key){remember();window.mailaiDetailCache?.cancelPrefetch?.();}
    let entry=entries.get(key);
    if(!entry || entry.invalid){const derived=derive(q,key);if(derived){entry=derived;entries.set(key,entry);}}
    if(activeRequest && activeRequest.key!==key)activeRequest.controller?.abort();
    const usable=entry?.data && !entry.invalid;
    if(usable && !force && (!fromStart || !entry.anchor && entry.pages.has(0))){
      paint(entry,{silent:true,restore:!fromStart && current?.key!==key,fromStart});
      finishMailboxTransition(nav);trim(entry);
      if(fromStart || Date.now()-entry.checked>30000)void refresh(entry,key,nav).catch(()=>{});
      return true;
    }
    if(!entry){entry={key,query:q,owner:owner(),pages:new Map(),cursors:new Map([[0,'']]),scroll:0};entries.set(key,entry);}
    const old=current?.key===key && entry.data;
    if(old && entry.invalid && !force && !fromStart){clearListPending();await refreshWindow(entry,key,nav);finishMailboxTransition(nav);return requireFresh ? !entry.invalid : true;}
    if(!old && !silent){
      // A background filter refresh may run while the placeholder is visible.
      // Its scroll position no longer belongs to the cached view we just left.
      current=null;
      clearListPending();
      const listEl=document.getElementById('email-list');
      const transitionOverlay=document.getElementById('mailbox-transition');
      if(listEl){
        listEl.classList.add('is-list-pending');
        if(!transitionOverlay || transitionOverlay.hidden){
          skeletonTimer=setTimeout(()=>{
            skeletonTimer=0;
            if(token===sequence && live(key,nav) && (!transitionOverlay || transitionOverlay.hidden)){
              listEl.innerHTML=skeletonRows();
            }
          },110);
        }
      }
    }
    try {
      if(!entry.pending || entry.controller.signal.aborted){
        const controller=new AbortController();
        entry.controller=controller;activeRequest=entry;
        entry.pending=(async()=>{
          const snapshot=beginSidebarSnapshot(),readSeq=snapshot.readSeq,account=requestAccount(entry);
          const response=await api('/api/mailbox/list?filters='+encodeURIComponent(JSON.stringify(q))+'&window_pages=1',{accountId:account,signal:controller.signal});
          if(controller.signal.aborted)throw new DOMException('Aborted','AbortError');
          if(live(key,nav))applyInboxCounts(response,entry,snapshot);
          rememberPage(response,response.snapshots?.[0]);
          window.mailaiPreserveLocalReadState?.(response.items,account,readSeq);
          entry.anchor=0;
          entry.pages=new Map([[0,response]]);entry.cursors=new Map([[0,''],[1,response.next]]);
          entry.data=response;entry.invalid=false;entry.error=false;entry.checked=Date.now();trim(entry);
        })().finally(()=>{
          if(entry.controller!==controller)return;
          entry.pending=null;
          if(activeRequest===entry)activeRequest=null;
        });
      }
      await entry.pending;
      if(!live(key,nav))return null;
      paint(entry,{silent:Boolean(old) || silent,fromStart});
      finishMailboxTransition(nav);
      // These catalogues have their own failure and stale-response handling.
      void window.mailaiRefreshTags?.(requestAccount(entry)).then(()=>{
        if(current===entry && live(key,nav) && !entry.query.special)window.mailaiRenderMailTags?.(rowsOf(entry),entry.data.facets.tags);
      }).catch(()=>{});
      return true;
    }catch(error){
      if(token===sequence)clearListPending();
      if(!live(key,nav) || error.name==='AbortError')return null;
      report('load',error,started);
      if(old){paint(entry);toast(mailaiText('刷新失败，已保留当前邮件，请重试'),'warn');}
      else {showMailboxLoadFailure();toast(mailaiText('加载数据失败：')+mailaiSystemMessage(error.message),'error');}
      return Boolean(old);
    }finally{if(token===sequence){clearListPending();if(live(key,nav))finishMailboxTransition(nav);}}
  }
  async function refresh(entry,key,nav){
    const account=requestAccount(entry);
    const state=await api('/api/mailbox/list-revision?unified='+entry.query.unified,{accountId:account});
    if(!live(key,nav))return false;
    entry.checked=Date.now();
    if(JSON.stringify(state.revision)===JSON.stringify(entry.data.revision))return false;
    invalidate(entry.query.unified ? undefined : account);
    window.mailaiDetailCache?.invalidate(entry.query.unified ? undefined : account);
    await refreshWindow(entry,key,nav);
    return true;
  }
  // Capture just before painting, after the network wait. The user may have
  // moved in the meantime. Rects are zoomed but scrollTop uses layout pixels.
  function captureListAnchor(list) {
    const bounds=list.getBoundingClientRect();
    if(!bounds.height)return null;
    const rows=list.querySelectorAll('.email-item');
    let lo=0,hi=rows.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(rows[mid].getBoundingClientRect().bottom<=bounds.top)lo=mid+1;
      else hi=mid;
    }
    const node=rows[lo];
    if(!node)return null;
    return {node,top:node.getBoundingClientRect().top-bounds.top};
  }
  function restoreListAnchor(list,anchor) {
    if(!anchor)return;
    const {node,top}=anchor;
    const retained=list.contains(node)?node:mailListItem(node.dataset.id,node.dataset.accountId);
    if(!retained)return;
    const delta=retained.getBoundingClientRect().top-list.getBoundingClientRect().top-top;
    if(delta)list.scrollTop+=delta/(parseFloat(getComputedStyle(document.body).zoom)||1);
  }
  function nextListFrame(){
    // Leave a frame boundary between decoding a large window and laying out
    // its rows. A minimized webview may stop delivering frames mid-refresh.
    return new Promise(resolve=>{
      const frame=requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
      const timer=setTimeout(()=>{cancelAnimationFrame(frame);resolve();},50);
    });
  }
  async function refreshWindow(entry,key,nav,fromPaging=false){
    if(entry.paging && !fromPaging){entry.refreshAfterPage=nav;return;}
    if(entry.refreshing)return entry.refreshing;
    entry.refreshing=(async()=>{
      const indices=[...entry.pages.keys()].sort((a,b)=>a-b);
      const first=indices[0];
      const pages=new Map(),cursors=new Map(entry.cursors);
      const cursor=entry.cursors.get(first) || '',snapshot=beginSidebarSnapshot(),readSeq=snapshot.readSeq;
      const account=requestAccount(entry),priorPages=entry.pages,base=indices.map(i=>snapshots.get(priorPages.get(i)));
      const url='/api/mailbox/list?filters='+encodeURIComponent(JSON.stringify(entry.query))+
        '&cursor='+encodeURIComponent(cursor)+'&refresh=true&window_pages='+indices.length+
        (!cursor && entry.anchor?'&around_id='+entry.anchor:'');
      const response=await api(url+'&bases='+base.map(b=>b?.token || '').join(','),{accountId:account}).catch(error=>{
        // A temporary mailbox lease conflict can still race a window read.
        // Retry once without references. Never publish a partial window.
        if(error.status===409 && live(key,nav) && current===entry)return api(url,{accountId:account});
        throw error;
      });
      if(!live(key,nav) || current!==entry)return;
      const {items,boundaries,snapshots:tokens,...metadata}=response;
      const originals=base.map(b=>b && JSON.parse(b.json));
      const rows=items.map(row=>Number.isInteger(row)?originals[Math.floor(row/200)][row%200]:row);
      let data;
      const cursorsAfter=boundaries || [response.next];
      for(const [offset,boundary] of cursorsAfter.entries()){
        const next=offset===cursorsAfter.length-1?response.next:boundary;
        const index=first+offset;
        data={...metadata,next,items:rows.slice(offset*200,(offset+1)*200)};
        rememberPage(data,tokens?.[offset]);
        pages.set(index,data);cursors.set(index+1,next);
      }
      if(pages.size>1 && !document.hidden && typeof requestAnimationFrame==='function')await nextListFrame();
      if(!live(key,nav) || current!==entry || entry.pages!==priorPages)return;
      applyInboxCounts(response,entry,snapshot);
      for(const page of pages.values())window.mailaiPreserveLocalReadState?.(page.items,account,readSeq);
      const list=document.getElementById('email-list');
      const anchor=list.scrollTop>0 || first>0 || entry.anchor ? captureListAnchor(list) : null;
      entry.pages=pages;entry.cursors=cursors;entry.data=data;entry.invalid=false;entry.checked=Date.now();entry.error=false;
      paint(entry);
      restoreListAnchor(list,anchor);
    })().catch(error=>{if(live(key,nav)){report('page',error);toast(mailaiText('刷新失败，已保留当前邮件，请重试'),'warn');}}).finally(()=>{entry.refreshing=null;});
    return entry.refreshing;
  }
  async function navigate(entry,action,retried=false){
    const key=entry.key,nav=mailboxNavigationRevision;
    // A click during a heartbeat should use its refreshed cursor, not vanish.
    if(entry.refreshing)await entry.refreshing;
    if(!live(key,nav) || current!==entry || entry.paging)return;
    const indices=[...entry.pages.keys()].sort((a,b)=>a-b),first=indices[0],last=indices.at(-1);
    const index=action==='first'?0:action==='previous'?first-1:last+1;
    // A refresh after a cursor conflict can remove the very last page.
    // An empty next cursor would otherwise fetch the first page a second time.
    if(action==='next' && !entry.pages.get(last)?.next)return;
    if(action==='previous' && (index<0 || !entry.cursors.has(index)))return;
    entry.paging=true;
    const buttons=[...document.querySelectorAll('[data-mail-page]')];buttons.forEach(node=>node.disabled=true);
    const list=document.getElementById('email-list');
    try{
      if(action==='first'){await load({silent:true,force:true,fromStart:true});return;}
      await fetchPage(entry,index,entry.cursors.get(index),nav);
      if(!live(key,nav))return;
      const windowPages=entry.query.assistant_query?1:WINDOW_PAGES;
      while(entry.pages.size>windowPages){const keys=[...entry.pages.keys()].sort((a,b)=>a-b);entry.pages.delete(action==='previous'?keys.at(-1):keys[0]);}
      if(entry.cursors.size>512)entry.cursors.delete([...entry.cursors.keys()].sort((a,b)=>a-b)[1]);
      if(entry.query.assistant_query){
        paint(entry,{silent:false,fromStart:true});
        list.focus({preventScroll:true});
        return;
      }
      const anchor=captureListAnchor(list);
      mailRenderLimit=rowsOf(entry).length;paint(entry);
      restoreListAnchor(list,anchor);
    }catch(error){
      if(!live(key,nav))return;
      report('page',error);
      if(error.status===409){
        entry.invalid=true;await refreshWindow(entry,key,nav,true);
        if(!retried && !entry.invalid && live(key,nav)){entry.paging=false;await navigate(entry,action,true);}
        else if(live(key,nav)){entry.error=action;paint(entry);}
      }
      else {entry.error=action;paint(entry);toast(mailaiText('继续加载失败，点击重试'),'warn');}
    }finally{
      entry.paging=false;buttons.forEach(node=>{if(node.isConnected)node.disabled=false;});
      const refreshNav=entry.refreshAfterPage;
      entry.refreshAfterPage=null;
      if(refreshNav!=null && live(key,refreshNav))void refresh(entry,key,refreshNav).catch(()=>{});
    }
  }
  function filterChanged({languageChanged=false}={}){
    if(painting || !supports())return false;
    const q=query(),key=keyOf(q);
    if(current && current.key===key && !current.invalid){paint(current);return true;}
    // A read may invalidate the visible page just before a language switch.
    // Relabel that same view immediately and still fetch the fresh page below.
    if(languageChanged && current?.data && current.key===key)paint(current);
    else if(current && current.data && q.unread && !q.search &&
       (current.key===key || (current.query.unified && q.unified && JSON.stringify(current.query)===JSON.stringify(q)))){
      paint(current,{silent:true});
    }
    void load();return true;
  }
  function invalidate(account){
    for(const entry of entries.values())if(!account || entry.owner===account || entry.query.unified){entry.invalid=true;entry.reading=null;}
  }
  const folderSync=new Map();
  window.mailaiMailboxStore={supports,load,filterChanged,remember,invalidate,
    cancelAssistantQuery(){if(activeRequest?.query.assistant_query)activeRequest.controller?.abort();},
    report,
    async reveal(id){
      if(!supports() || !current || current.query.unified || current.query.special)return;
      if(rowsOf(current).some(row=>row.id===id))return;
      const entry=current,key=entry.key,nav=mailboxNavigationRevision;
      const snapshot=beginSidebarSnapshot();
      const data=await api('/api/mailbox/list?filters='+encodeURIComponent(JSON.stringify(entry.query))+'&around_id='+id,{accountId:entry.owner});
      if(!live(key,nav))return;
      applyInboxCounts(data,entry,snapshot);
      window.mailaiPreserveLocalReadState?.(data.items,entry.owner,snapshot.readSeq);
      entry.anchor=id;entry.pages=new Map([[0,data]]);entry.cursors=new Map([[0,''],[1,data.next]]);entry.data=data;entry.invalid=false;
      paint(entry,{silent:false});trim(entry);
    },
    async syncFolder(folder){
      const account=owner(),key=account+':'+folder,previous=folderSync.get(key);
      if(previous && (previous.pending || Date.now()-previous.at<60000))return;
      const entry={pending:true,at:Date.now()};folderSync.set(key,entry);
      try{
        const result=await api('/api/mail/folders/sync?folder='+encodeURIComponent(folder),{accountId:account,method:'POST'});
        if (result.paused) { window.mailaiTaskActivity?.refresh(); return; }
        invalidate(account);
        if(owner()===account && currentServerFolder===folder)await load({silent:true,force:true});
      }catch(error){
        if (owner()!==account || currentServerFolder!==folder) return;
        if (error.status===409) window.mailaiTaskActivity?.refresh();
        else toast(mailaiText('同步失败，仍可查看本地邮件'),'warn');
      }
      finally{entry.pending=false;entry.at=Date.now();if(folderSync.size>24)folderSync.delete(folderSync.keys().next().value);}
    },
    async heartbeat(force=false){
      if(!supports() || !current)return false;
      let changed=true;
      if(force){invalidate();await refreshWindow(current,current.key,mailboxNavigationRevision);}
      else changed=await refresh(current,current.key,mailboxNavigationRevision);
      return {changed:Boolean(changed)};
    },
    rendered(){if(current && supports() && current.key===keyOf(query()) && !painting)paint(current);},
    // Aggregate counters only; no mail text is exposed to diagnostics.
    diagnostics:()=>({views:entries.size,rows:[...entries.values()].reduce((n,e)=>n+rowsOf(e).length,0),window:current?rowsOf(current).length:0})};
  window.addEventListener('error',event=>{if(current)report('page_error',event.error);});
  window.addEventListener('unhandledrejection',event=>{if(current)report('page_error',event.reason);});
})();

function preserveSidebarUnreadCounts(data, accountIds = null) {
  const currentAccounts = _systemConfig?.accounts || [];
  for (const account of data.accounts || []) {
    if (accountIds && !accountIds.has(account.id)) continue;
    const current = currentAccounts.find(item => item.id === account.id);
    if (current) account.unread = current.unread;
  }
}

// List and config requests can finish out of order. Track accepted snapshots
// per account, since a unified refresh can overlap a single-mailbox request.
function beginSidebarSnapshot() {
  const request = ++sidebarRequest, readSeq = mailReadMutationSeq;
  const pending = new Set([...readSyncJobs.values()].map(job => job.accountId));
  return {
    readSeq,
    accept(account, counts) {
      if (request < (sidebarApplied.get(account.id) || 0)) return false;
      sidebarApplied.set(account.id, request);
      if (pending.has(account.id) || (readSeq !== mailReadMutationSeq &&
          [...localReadMutations.values()].some(m => m.seq > readSeq && m.accountId === account.id))) {
        counts.unread = account.unread;
      }
      return true;
    }
  };
}

function applyInboxCounts(data, entry, snapshot) {
  if (!data.inbox_by_account) return;
  // Older single-account contexts can use the database revision key instead of the registry ID.
  const counts = entry.query.unified ? data.inbox_by_account : {[entry.owner]:Object.values(data.inbox_by_account)[0]};
  let changed = false;
  for (const account of _systemConfig?.accounts || []) {
    const value = counts[account.id];
    if (!value || !snapshot.accept(account, value)) continue;
    if (account.inbox === value.inbox && account.unread === value.unread) continue;
    account.inbox = value.inbox;
    account.unread = value.unread;
    changed = true;
  }
  if (changed) renderSidebarAccounts();
}

async function fetchSystemConfig() {
  const snapshot = beginSidebarSnapshot();
  const data = await api('/api/system/config');
  for (const account of data.accounts || []) {
    const current = _systemConfig?.accounts?.find(item => item.id === account.id);
    if (current && !snapshot.accept(current, account)) {
      account.inbox = current.inbox;
      account.unread = current.unread;
    }
  }
  return data;
}

async function refreshMailboxAccountSummaries() {
  const config = _systemConfig;
  if (!config) return;
  const latest = await fetchSystemConfig();
  if (config !== _systemConfig || !latest.accounts) return;
  const activeId = activeMailAccount()?.id;
  const accounts = latest.accounts.map(account => ({...account, active:account.id === activeId}));
  if (JSON.stringify(accounts) !== JSON.stringify(config.accounts)) {
    config.accounts = accounts;
    renderSidebarAccounts();
  }
}
