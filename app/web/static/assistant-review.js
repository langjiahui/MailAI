window.mailaiReview=(()=>{
  const path='/api/assistant/reviews';
  const t=k=>mailaiT('quality.'+k)||MAILAI_UI_COPY['quality.'+k]?.[0]||k;
  const b=(k,id='',label=k)=>`<button type="button" data-q="${k}" data-ref="${id}">${esc(t(label))}</button>`;
  const pair=(a,z)=>`<div class="q-pair"><del>${esc(a)}</del><ins>${esc(z)}</ins></div>`;
  const post=(owner,url,data)=>api(path+url,{accountId:owner,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const mood=k=>window.mailaiFollow?.mood(k);
  let binding, clearHighlight;
  function bodyOf(host){
    const area=host.querySelector('.body-section .email-body');
    const frame=area?.querySelector('iframe.rich-email-frame');
    return {area:frame?frame.contentDocument?.body:area,frame};
  }
  function entry(host,e){
    binding?.abort();clearHighlight?.();
    const owner=e._account_id||selectedEmailAccountId||activeMailAccount()?.id;
    if(e.verdict!=='clean')return;
    binding=new AbortController();
    const {signal}=binding;
    const menu=document.createElement('button');
    menu.type='button';menu.className='mail-selection-review';menu.textContent=t('selection');
    const hide=()=>menu.remove();
    signal.addEventListener('abort',hide);
    const current=()=>owner===activeMailAccount()?.id&&selectedEmailDetail?.id===e.id&&
      (!selectedEmailAccountId||selectedEmailAccountId===owner);
    let bound;
    function bind(){
      const {area,frame}=bodyOf(host);
      if(!area||area===bound)return;
      bound=area;
      const doc=area.ownerDocument;
      function show(){
        if(document.activeElement===menu)return;
        const sel=doc.getSelection();
        if(!current()||!area.isConnected||!sel?.rangeCount||sel.isCollapsed||
          !area.contains(sel.anchorNode)||!area.contains(sel.focusNode))return hide();
        const text=sel.toString().trim();
        if(!text)return hide();
        const rect=sel.getRangeAt(0).getBoundingClientRect();
        const box=frame?.getBoundingClientRect();
        const x=(box?.left||0)+rect.left+rect.width/2,y=(box?.top||0)+rect.top;
        if(!menu.isConnected)document.body.append(menu);
        const scale=menu.getBoundingClientRect().width/menu.offsetWidth||1;
        const w=menu.offsetWidth*scale,h=menu.offsetHeight*scale;
        menu.style.left=Math.max(6,Math.min(innerWidth-w-6,x-w/2))/scale+'px';
        menu.style.top=Math.max(6,Math.min(innerHeight-h-6,y>h+10?y-h-6:y+rect.height+6))/scale+'px';
        menu.onclick=()=>{
          hide();
          if(!current()||!area.isConnected)return;
          if(assistantController||window.mailaiRuns?.busy())return toast(t('selectionBusy'),'warn');
          if(text.length>2000)return toast(t('selectionLong'),'warn');
          openAssistant();
          askAssistant(t('selectionPrompt')+'\n'+JSON.stringify(text),[e.id]);
        };
      }
      doc.addEventListener('selectionchange',show,{signal});
      doc.addEventListener('pointerup',show,{signal});
      doc.addEventListener('keydown',event=>{
        if(event.key==='Escape')hide();
        if(event.key==='Tab'&&menu.isConnected&&document.activeElement!==menu){event.preventDefault();menu.focus();}
      },{signal});
      if(frame){
        doc.addEventListener('pointerdown',hide,{signal});
        // Script-disabled WebKit frames may not dispatch selectionchange to the parent.
        // Observe only the focused frame, without relaxing the mail sandbox.
        let previous='',timer;
        function watch(){
          if(signal.aborted||bound!==area||!frame.isConnected)return;
          if(document.activeElement===frame){
            const sel=doc.getSelection();
            const value=sel?.toString()||'';
            if(value!==previous){previous=value;show();}
          }else previous='';
          timer=setTimeout(watch,200);
        }
        signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
        watch();
      }
    }
    const {frame}=bodyOf(host);
    bind();
    if(frame){
      frame.addEventListener('load',bind,{signal});
      frame.addEventListener('mailai-body-ready',bind,{signal});
    }
    menu.onmousedown=event=>event.preventDefault();
    menu.onkeydown=event=>{if(event.key==='Escape')hide();};
    menu.onblur=hide;
    document.addEventListener('pointerdown',event=>{if(event.target!==menu)hide();},{signal});
    window.addEventListener('scroll',hide,{capture:true,signal});
    window.addEventListener('resize',hide,{signal});
  }

  // Numbered citations identify a message. Only mark an unambiguous literal passage.
  function locate(area,quote,literal=false){
    const doc=area.ownerDocument,walker=doc.createTreeWalker(area,NodeFilter.SHOW_TEXT);
    const spans=[],chunks=[];
    let length=0;
    while(walker.nextNode()&&length<250000){
      const node=walker.currentNode;
      if(node.parentElement.closest('style,script,noscript,[hidden]'))continue;
      const part=node.data.replace(/\s/g,'');
      if(!part)continue;
      if(literal && (!node.parentElement.getClientRects().length ||
          doc.defaultView.getComputedStyle(node.parentElement).visibility!=='visible'))continue;
      spans.push({node,start:length});chunks.push(part);length+=part.length;
    }
    // A local cue is an exact quote, even if the sender split it across tags.
    // Never substitute a shorter, similar passage in this mode.
    const body=chunks.join(''),pieces=literal?[]:quote.slice(-500).split(/[。！？；，、\n“”《》：]/).reverse();
    let best=literal?quote.replace(/\s/g,''):'',at=best?body.indexOf(best):-1;
    for(const piece of pieces){
      const value=piece.replace(/\s/g,'').slice(-120);
      for(let i=0;i+Math.max(6,best.length+1)<=value.length;i++){
        let size=Math.max(6,best.length+1);
        const pos=body.indexOf(value.slice(i,i+size));
        if(pos<0)continue;
        while(i+size<value.length&&body[pos+size]===value[i+size])size++;
        const key=value.slice(i,i+size);
        if(body.indexOf(key,pos+1)<0){best=key;at=pos;}
      }
    }
    if(at<0)return;
    const point=index=>{
      const {node,start}=spans.findLast(s=>s.start<=index);
      let n=start;
      for(let i=0;i<node.length;i++)if(!/\s/.test(node.data[i])&&n++===index)return [node,i];
    };
    const range=doc.createRange(),[last,end]=point(at+best.length-1);
    range.setStart(...point(at));range.setEnd(last,end+1);
    return range;
  }
  function highlightSource(host,link,valid){
    const context=link.closest('p,li,tr,blockquote,h2,h3')||link.parentElement;
    if(!context)return;
    const before=document.createRange();
    before.setStart(context,0);before.setEndBefore(link);
    const quote=before.toString();
    let tries=0;
    function mark(){
      if(!valid())return;
      const {area,frame}=bodyOf(host);
      if(!area||frame&&(!area.textContent.trim()||frame.style.visibility==='hidden')){
        if(++tries<80)setTimeout(mark,40);
        return;
      }
      const range=locate(area,quote);
      if(!range){(frame||area).scrollIntoView({block:'nearest'});return;}
      const doc=area.ownerDocument,win=doc.defaultView;
      for(let el=range.startContainer.parentElement;el;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
      const rect=range.getBoundingClientRect();
      if(!rect.height)return;
      let pane=host;
      while(pane.parentElement&&!/auto|scroll/.test(getComputedStyle(pane).overflowY))pane=pane.parentElement;
      pane.scrollTop+=rect.top+(frame?.getBoundingClientRect().top||0)-pane.getBoundingClientRect().top-pane.clientHeight*.35;
      clearHighlight?.();
      const style=frame?doc.createElement('style'):null;
      if(style){style.textContent='::highlight(mailai-evidence){background:#ffda79;color:#302810}';doc.head.append(style);}
      if(win.Highlight&&win.CSS.highlights)win.CSS.highlights.set('mailai-evidence',new win.Highlight(range));
      else {const sel=doc.getSelection();sel.removeAllRanges();sel.addRange(range);}
      const timer=setTimeout(()=>clearHighlight?.(),3000);
      clearHighlight=()=>{
        clearTimeout(timer);style?.remove();win.CSS?.highlights?.delete('mailai-evidence');
        const sel=doc.getSelection();if(sel?.rangeCount&&sel.getRangeAt(0)===range)sel.removeAllRanges();
        clearHighlight=null;
      };
    }
    mark();
  }
  async function mount(host,owner,token,ids){
    const root=document.createElement('section');
    root.className='q-panel';host.append(root);
    const current=()=>root.isConnected&&activeMailAccount()?.id===owner;
    root.textContent=t('busy');mood('search');
    let card;
    try{card=token?await api(path+'/'+token,{accountId:owner}):await post(owner,'',{ids});}
    catch(err){root.textContent=mailaiSystemMessage(err.message);return;}
    if(!current())return;
    const send=data=>post(owner,'/'+card.token,data);
    const docs=card.docs,s=card.schedule;
    const label=d=>(d.name||d.subject)+' · '+String(d.date||'').slice(0,10);
    const link=i=>`<button type="button" data-q="source" data-ref="${i}">${esc(label(docs[i]))}</button>`;
    const options=i=>docs.map(d=>`<option value="${d.ref}" ${d.ref===i?'selected':''}>${esc(label(d))}</option>`).join('');
    const input=(k,v,type='text')=>`<label>${esc(t(k))}<input name="${k}" type="${type}" value="${esc(v||'')}"></label>`;
    const tick=k=>`<label><input name="${k}" type="checkbox"> ${esc(t(k))}</label>`;
    const val=k=>root.querySelector('[name='+k+']');
    let preview,tab=card.mode,busy=false;
    const drafts=()=>card.issues.map(x=>t(x.field)+' · '+x.before.value+' / '+x.after.value).join('\n');
    function paint(){
      const groups=Object.entries(card.versions);
      const group=groups.find(([,v])=>v.length>1)?.[1]||[0,docs.length-1];
      const content=tab==='schedule'&&s?`
        <blockquote>${esc(s.snippet)}</blockquote>
        <select name="event">${s.old.map(r=>`<option value="${r.id}">${esc(r.title+' · '+r.start_at)}</option>`).join('')}${s.cancel?'':`<option value="0">${esc(t('new'))}</option>`}</select>
        ${s.cancel?esc(t(s.old.length?'cancel':'none')):input('name',s.title)+input('start',s.start,'datetime-local')+input('end',s.end,'datetime-local')+input('location',s.location)+tick('remind')+tick('prepare')+(card.to?tick('respond')+`<small>${esc(card.to)}</small><textarea name="body">${esc(t('yes'))}</textarea>`:'')}
        <small>${esc(t('hint'))}</small>${s.cancel&&!s.old.length?'':b('preview')}<div class="q-preview"></div>`:
        tab==='versions'?`<small>${esc(t('partial'))}</small>
        ${groups.map(([k,refs])=>`<details open><summary>${esc(k)} · ${refs.length}</summary>
        ${refs.map(i=>{const d=docs[i];return `<article>${link(i)}<small>${esc(d.sender)} · ${d.size} B</small>
        ${card.current[k]?.digest===d.digest?esc(t('current')):b('version',i)}
        <a download href="${esc(mailboxResourceUrl('/api/emails/'+d.email+'/attachments/'+d.index,owner))}">${esc(t('download'))}</a></article>`;}).join('')}</details>`).join('')}
        <select name="left">${options(group[0])}</select><select name="right">${options(group.at(-1))}</select>${b('diff')}<div class="q-preview"></div>`:
        `<small>${esc(t('scope'))}</small>${card.issues.map((x,i)=>`<article><strong>${esc(t(x.field))}</strong>${pair(x.before.value,x.after.value)}
        ${['before','after'].map(side=>`<div data-issue="${i}" data-side="${side}">${link(x[side].ref)}<small>${esc(x[side].quote)}</small></div>`).join('')}</article>`).join('')||esc(t('empty'))}
        ${card.warnings.map(w=>`<article>${esc(t(w.kind))} · ${esc(w.quote)}${link(w.ref)}</article>`).join('')}
        ${card.to&&card.issues.length?`<label>${esc(card.to)}<textarea name="body" rows="5">${esc(t('ask')+'\n'+drafts())}</textarea></label>${b('draft')}`:''}
        <details><summary>${esc(t('source'))} · ${docs.length}</summary>${docs.map(d=>link(d.ref)).join('')}</details>`;
      root.innerHTML=`<strong>${esc(card.title||t('title'))}</strong><nav>${['check','versions',...(s?['schedule']:[])].map(k=>b(k)).join('')}</nav><div class="q-view">${content}</div><div role="status"></div>${b('dismiss')}`;
      root.querySelector('[data-q='+tab+']')?.setAttribute('aria-pressed','true');
      if(val('event'))sync();
    }
    function sync(){
      const old=s.old.find(r=>r.id===Number(val('event').value));
      for(const k of ['remind','prepare'])if(val(k))val(k).checked=!!old?.link.notes?.[k];
    }
    root.oninput=e=>{
      if(e.target.name==='event')sync();
      if(tab==='schedule'&&e.target.name!=='accept'){preview=null;root.querySelector('.q-preview').replaceChildren();}
    };
    function args(){
      const data=Object.fromEntries([...root.querySelectorAll('[name]')].map(n=>[n.name,n.type==='checkbox'?n.checked:n.value]));
      return {...data,title:data.name,event:Number(data.event)};
    }
    root.onclick=async e=>{
      const btn=e.target.closest('[data-q]');
      if(!btn||busy||!current())return;
      const k=btn.dataset.q,i=Number(btn.dataset.ref),note=root.querySelector('[role=status]');
      if(['check','versions','schedule'].includes(k)){tab=k;paint();return;}
      busy=true;root.setAttribute('aria-busy','true');
      try{
        if(k==='source'){
          root.querySelector('.q-proof')?.remove();
          const row=btn.closest('[data-issue]'),d=docs[i],x=row&&card.issues[row.dataset.issue][row.dataset.side];
          const start=x?Math.max(0,d.text.indexOf(x.quote)):0;
          const at=x?d.text.indexOf(x.value,start):0;
          const proof=document.createElement('div');proof.className='q-proof';
          proof.innerHTML=esc(d.text.slice(Math.max(0,at-150),at))+'<mark>'+esc(x?.value||'')+'</mark>'+esc(d.text.slice(at+(x?.value.length||0),at+550))+b('open',i);
          btn.after(proof);proof.scrollIntoView({block:'nearest'});return;
        }
        if(k==='open'){
          const doc=docs[i],proof=btn.closest('.q-proof'),needle=proof?.querySelector('mark')?.textContent;
          await goToAssistantEmail(doc.email,{needle,index:doc.name?doc.index:undefined});
          if(!needle||doc.name||owner!==activeMailAccount()?.id||selectedEmailDetail?.id!==doc.email)return;
          const area=document.querySelector('#reading-content .email-body');
          if(!area)return;
          const walker=document.createTreeWalker(area,NodeFilter.SHOW_TEXT);
          while(walker.nextNode()){
            const n=walker.currentNode,at=n.data.indexOf(needle);
            if(at<0)continue;
            const range=document.createRange();
            range.setStart(n,at);range.setEnd(n,at+needle.length);
            n.parentElement.scrollIntoView({block:'center'});
            if(globalThis.Highlight&&CSS.highlights){
              CSS.highlights.set('mailai-evidence',new Highlight(range));
              setTimeout(()=>CSS.highlights.delete('mailai-evidence'),8000);
            }
            break;
          }
          return;
        }
        if(k==='calendar')return window.openCalendarTimeline();
        if(k==='edit'){
          const draft=await api('/api/drafts/'+i,{accountId:owner});
          if(current())openCompose({...draft,account_id:owner});return;
        }
        mood('working');
        if(k==='diff'){
          const left=Number(val('left').value),right=Number(val('right').value);
          const r=await send({action:k,left,right});
          if(current())root.querySelector('.q-preview').innerHTML=link(left)+link(right)+(r.changes.map(x=>pair(x.old,x.new)).join('')||esc(t('empty')));
          mood('waiting');return;
        }
        if(k==='preview'){
          const payload=args();
          const p=await send({...payload,action:k});
          if(!current()||JSON.stringify(payload)!==JSON.stringify(args()))return;
          preview=p;
          root.querySelector('.q-preview').innerHTML=(p.old?pair([p.old.title,p.old.start_at,p.old.end_at,p.old.location].join('\n'),p.cancel?t('cancel'):[p.title,p.start,p.end,p.location].join('\n')):esc(p.title+' · '+p.start+' – '+p.end))+
          (p.old?Object.values(p.old.link.notes||{}).map(n=>`<small>${esc(n.title)} · ${esc(n.remind_at)}</small>`).join(''):'')+
          (p.conflicts.length?`<blockquote>${esc(p.conflicts.join('\n'))}</blockquote>${tick('accept')}`:'')+b('apply',0,p.cancel?'cancel':p.old?'update':'save');
          mood(p.conflicts.length?'warn':'waiting');return;
        }
        globalThis.turnAction?.(root,'executing');
        const r=await send({...args(),action:k==='apply'?'schedule':k,preview,ref:i,confirmed:true});
        if(!current())return;
        globalThis.turnAction?.(root,k==='dismiss'?'cancelled':'applied');
        if(r.event)window.mailaiRuns?.motion(root,document.getElementById('btn-todos'));
        mood('done');
        if(k==='dismiss'){root.textContent=t('dismiss');return;}
        if(k==='version'){card.current[docs[i].family]=r.version;paint();}
        else root.querySelector('.q-view').innerHTML=`<article>${xiaoyouIcon('complete')} ${esc(t('done'))} ${r.event?b('calendar'):''}${r.draft?b('edit',r.draft):''}</article>`;
        if(r.event||r.draft)loadData({silent:true}).catch(()=>{});
      }catch(err){globalThis.turnAction?.(root,'failed',mailaiSystemMessage(err.message));mood('warn');note.textContent=mailaiSystemMessage(err.message);toast(note.textContent,'error');}
      finally{busy=false;root.removeAttribute('aria-busy');}
    };
    paint();mood('waiting');
    requestAnimationFrame(()=>{if(current()){root.scrollIntoView({block:'start'});root.dispatchEvent(new CustomEvent('mailai-case-reveal',{bubbles:true}));}});
  }
  const clear=()=>document.getElementById('q-compose')?.remove();
  function messages(c){
    if(!c)return [];
    return [...c.missing.map(x=>[t('reply'),x.question]),...c.issues.map(x=>[t(x.field),x.before.value+' → '+x.after.value]),
      ...c.files.map(x=>[t('old'),x.name]),...c.people.map(x=>[t('people'),x])];
  }
  function preflight(result,manual=false){
    const issues=messages(result.checks);
    if(!issues.length)return;
    result.issues.push(...issues.map(([message,reason])=>({message,reason,level:'danger',source:t('title')})));
    if(manual)return;
    requestAnimationFrame(()=>{
      const footer=document.querySelector('#compose-preflight footer>div');
      if(!footer)return;
      const btn=document.createElement('button');btn.type='button';btn.textContent=t('fix');
      btn.onclick=()=>{clearComposePreflight();compose(result.checks);};
      footer.prepend(btn);
    });
  }
  function compose(c){
    clear();
    if(!c||!messages(c).length&&!c.attachment)return;
    const session=draftSession,fp=composePreflightFingerprint();
    const el=document.createElement('section');el.id='q-compose';el.className='q-panel';
    el.innerHTML=`<strong>${esc(t('title'))}</strong>${messages(c).map(([k,v])=>`<div>${esc(k)} · ${esc(v)}</div>`).join('')}
      ${c.missing.length?`<textarea rows="4">${esc([...new Set(c.missing.map(x=>t('question')+'「'+x.question+'」，'+t('wait')))].join('\n'))}</textarea>${b('append')}`:''}
      ${c.attachment||c.files.length?b('attach'):''}${b('close')}`;
    document.getElementById('compose-body').before(el);
    el.onclick=e=>{
      const k=e.target.closest('[data-q]')?.dataset.q;
      if(!k)return;
      if(k==='append'&&session===draftSession&&!session.busy&&fp===composePreflightFingerprint()){
        const body=composeMessageElement(),before=composeAiEditSnapshot();
        const line=document.createElement('div');line.innerText=el.querySelector('textarea').value;
        body.append(line);rememberComposeAiEdit(before,['body'],t('append'));body.dispatchEvent(new Event('input',{bubbles:true}));
      }
      clear();
      if(k==='attach')document.getElementById('btn-add-attachment').click();
    };
  }
  return {entry,highlightSource,mount,compose,clear,preflight,bodyOf,
    literalRange:(area,quote)=>locate(area,quote,true)};
})();
