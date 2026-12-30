/* An unsent question belongs to its account, conversation and sources. Keep
   only window-local text and references, never image data or mailbox bodies. */
window.mailaiDrafts=(()=>{
  const input=document.getElementById('assistant-input'),scope=document.getElementById('assistant-scope');
  const owner=()=>activeMailAccount()?.id;
  const t=key=>mailaiT('questionDraft.'+key)||MAILAI_UI_COPY['questionDraft.'+key][0];
  const notice=document.createElement('div');
  notice.className='assistant-draft-notice';
  notice.hidden=true;
  notice.setAttribute('role','status');
  input.closest('.assistant-composer').querySelector('.assistant-context-row').after(notice);
  const saved=new Map(),returning=new Map();
  const drafts=()=>saved.get(owner())||[];
  let restoring=null,warning='',filtered=null;
  const hasInput=()=>Boolean(input.value||quote||window.mailaiSkillPicker?.draft()||window.assistantImages?.snapshot().length);
  // The selected sentence lives only with this unsent draft. The reader may
  // navigate to a different message while the conversation stays pinned.
  const source=document.getElementById('assistant-quote');
  const toggle=source.querySelector('[data-quote-toggle]'),line=toggle.querySelector('span');
  let quote=null;
  function showQuote(expanded=false){
    toggle.setAttribute('aria-expanded',String(expanded));
    if(!quote){
      source.hidden=true;line.textContent='';
      toggle.removeAttribute('aria-label');toggle.removeAttribute('title');
      return;
    }
    const {text,key}=quote;
    const at=text.indexOf(key);
    // Prefer the deadline over a long introduction, even at narrow widths.
    const start=at>5?text.slice(0,at).search(/(?:请在|请于|请|by |before )$/i):-1;
    const offset=start>=0?start:at>5?at:0;
    line.textContent=expanded||!offset?text:'…'+text.slice(offset);
    line.scrollTop=0;
    toggle.title=mailaiInbox.text(expanded?'collapseQuote':'expandQuote');
    toggle.setAttribute('aria-label',toggle.title+' · '+text);
    source.hidden=false;
  }
  function setQuote(value){
    if(!quote&&!value)return;
    quote=value;
    showQuote();
    if(quote)window.mailaiMotion?.reveal(source);
    render();
  }
  function syncQuote(){
    if(quote && (quote.account!==owner() || quote.email_id!==window.assistantMail?.id() ||
       !window.assistantMail.snapshot()?.pinned))setQuote(null);
  }
  function cite(emailId,cue){
    if(!window.assistantMail?.snapshot()?.pinned || window.assistantMail.id()!==Number(emailId))return;
    const next={account:owner(),email_id:Number(emailId),text:cue.raw,key:cue.key};
    if(restoring)restoring.draft.quote=next;
    else setQuote(next);
  }
  toggle.onclick=()=>{
    showQuote(toggle.getAttribute('aria-expanded')!=='true');
    window.mailaiMotion?.reveal(line);
  };
  toggle.onkeydown=event=>{
    if(toggle.getAttribute('aria-expanded')!=='true')return;
    if(event.key==='Escape')toggle.click();
    else if(event.key==='ArrowDown'||event.key==='ArrowUp')line.scrollBy(0,event.key==='ArrowDown'?24:-24);
    else return;
    event.preventDefault();event.stopPropagation();
  };
  source.querySelector('[data-quote-remove]').onclick=()=>{
    setQuote(null);
    input.focus({preventScroll:true});
  };
  document.addEventListener('mailai:language-changed',()=>{
    if(quote)showQuote(toggle.getAttribute('aria-expanded')==='true');
  });
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const catalog=items=>items.map(file=>[file.index,file.name,file.size]);
  function render(){
    const skill=window.mailaiSkillPicker?.draft();
    const needsMailbox=!warning&&skill&&skill.base!=='instruction'&&scope.value!=='account';
    notice.replaceChildren();
    notice.hidden=!warning&&!needsMailbox&&(!drafts().length||hasInput());
    if(notice.hidden)return;
    if(warning||needsMailbox){
      const label=document.createElement('span');
      label.textContent=t(warning||'skill');
      notice.append(label);
      if(warning==='checking')return;
    }
    const action=document.createElement('button');
    action.type='button';
    action.textContent=t(warning?'choose':needsMailbox?'useAccount':'resume');
    action.onclick=event=>{
      if(needsMailbox){
        scope.value='account';
        scope.onchange();
      }else if(warning){
        event.stopPropagation();
        const picker=document.getElementById('assistant-scope-picker');
        picker.open=true;
        requestAnimationFrame(()=>{
          if(picker.open)(picker.querySelector('button[aria-pressed=true]:enabled')||
            picker.querySelector('button:enabled'))?.focus({preventScroll:true});
        });
      }else if(!hasInput()&&!assistantController){
        const prior=drafts().at(-1);
        if(!prior)return;
        resetAssistantConversation({focus:false});
        resume(prior);
        input.focus();
      }
    };
    notice.append(action);
  }
  function scopeChosen(){
    restoring=null;warning='';
    filtered=scope.value==='filtered'&&input.value?assistantFilteredMailIds():null;
    render();
  }
  function park(leavingAccount=false){
    const account=owner();
    if(leavingAccount)returning.delete(account);
    if(account&&hasInput()){
      const mail=window.assistantMail?.snapshot();
      const ids=assistantPinnedScope?.slice()||(mail?[mail.email_id]:null);
      const draft=restoring?.draft||{
        account,cid:assistantConversationId,mode:scope.value,ids,
        mail,quote,items:catalog(window.assistantMail?.items()||[]),
        files:(window.assistantAttachments?.snapshot()||[]).map(({email_id,index,digest})=>({email_id,index,digest})),
        filesOnly:window.assistantMail?.include()===false,
        filter:scope.value==='filtered'?filtered||assistantFilteredMailIds():null,
        search:assistantSearchMode,warning:window.assistantImages?.snapshot().length?'image':warning
      };
      draft.text=input.value;
      draft.skill=window.mailaiSkillPicker?.draft();
      const list=drafts().filter(d=>d!==draft&&(!draft.cid||draft.cid!==d.cid));
      saved.set(account,[...list.slice(-15),draft]);
      if(leavingAccount)returning.set(account,draft);
    }
    input.value='';
    setQuote(null);
    window.mailaiSkillPicker?.reset();
    resizeAssistantInput();
    scopeChosen();
    filtered=null;
    if(leavingAccount)notice.hidden=true;
  }
  async function resume(draft,fromHistory=false){
    if(!draft||draft.account!==owner()||hasInput())return;
    saved.set(draft.account,drafts().filter(d=>d!==draft));
    // A quick A → B → A may start a second restore of the very same draft.
    const request={draft};
    restoring=request;warning='checking';
    const current=()=>restoring===request&&draft.account===owner();
    input.value=draft.text;
    resizeAssistantInput();
    window.mailaiSkillPicker?.restoreDraft(draft.skill);
    assistantHistoryLoaded=true;
    render();
    try{
      if(draft.cid&&!fromHistory)await loadAssistantConversation(draft.cid,null,true);
      if(!current())return;
      if(draft.cid!==assistantConversationId||draft.warning==='changed'||
         (draft.mode==='selected'&&!draft.ids?.length)||
         (draft.search&&!window.mailaiAssistantSearch?.base()))throw new Error();
      let context,verified=[];
      if(draft.mail){
        context=await api('/api/emails/'+draft.mail.email_id+'/assistant-context',{accountId:draft.account});
        if(!current())return;
        if(context.unavailable||context.email_id!==draft.mail.email_id||
           !same(catalog(context.items),draft.items)||
           draft.mail.excluded.some(i=>!context.items.some(row=>row.index===i)))throw new Error();
      }
      if(draft.files.length){
        verified=await Promise.all(draft.files.map(f=>api('/api/emails/'+f.email_id+'/assistant-attachments/'+f.index+'/reference',{accountId:draft.account})));
        if(!current())return;
        if(verified.some((r,i)=>r.unavailable||!r.digest||r.digest!==draft.files[i].digest))throw new Error();
      }
      scope.value=draft.mode;
      assistantPinnedScope=draft.ids;
      assistantSearchMode=draft.search;
      filtered=draft.filter;
      assistantScopeKey=JSON.stringify([draft.account,draft.mode,draft.filter||draft.ids,draft.search]);
      if(context)window.assistantMail.restore({...context,...draft.mail});
      else if(draft.filesOnly)window.assistantMail.filesOnly();
      else window.assistantMail.clear();
      window.assistantAttachments.restore(verified);
      if(context&&draft.quote?.email_id===context.email_id&&draft.mail.pinned)setQuote(draft.quote);
      warning=draft.warning||'';
    }catch{
      if(!current())return;
      warning='changed';
    }
    restoring=null;
    updateAssistantScopeControl();
    render();
    resizeAssistantInput();
  }
  function blocked(){
    if(!warning&&filtered&&scope.value==='filtered'&&!same(filtered,assistantFilteredMailIds()))warning='changed';
    if(!warning)return false;
    if(warning==='image'&&window.assistantImages?.snapshot().length){scopeChosen();return false;}
    render();
    notice.querySelector('button')?.focus();
    return true;
  }
  input.addEventListener('input',()=>{
    if(!input.value){filtered=null;if(!restoring)warning='';}
    else if(scope.value==='filtered')filtered??=assistantFilteredMailIds();
    render();
  });
  document.addEventListener('mailai:language-changed',render);
  return {park,scopeChosen,blocked,hasInput,render,cite,syncQuote,
    hasNewMailDraft:id=>drafts().some(d=>!d.cid&&d.mail?.email_id===Number(id)),
    quote:()=>quote,clearQuote:()=>setQuote(null),
    forMail:id=>resume(drafts().findLast(d=>!d.cid&&d.mail?.email_id===id)),
    forHistory:id=>resume(drafts().findLast(d=>d.cid===id),true),
    forAccount(){
      const draft=returning.get(owner());
      returning.delete(owner());
      if(draft)return resume(draft);
      render();
    }};
})();
