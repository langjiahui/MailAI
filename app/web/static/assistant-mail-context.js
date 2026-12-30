/* One mail conversation includes its body and attachments; cataloging is local. */
(() => {
  const row=document.querySelector('.assistant-context-row'),stage=document.createElement('section');
  stage.id='assistant-mail-context';stage.hidden=true;row.append(stage);
  const t=key=>mailaiT(`mailContext.${key}`)||MAILAI_UI_COPY[`mailContext.${key}`][0];
  let context=null,account='',conversation=null,ticket=0,fileMode=false,lastDifferent=false;
  // "pinned" on the wire verifies the scope for quotes. A manual reading lock
  // belongs only to this open conversation, never to every saved mail chat.
  let locked=false,pending=null;
  const choices=new Map();
  const key=id=>JSON.stringify([activeMailAccount()?.id,Number(id)]);
  const active=()=>context&&account===activeMailAccount()?.id;
  const isDifferent=()=>Boolean(active()&&selectedEmailDetail&&selectedEmailDetail.id!==context.email_id&&(!selectedEmailAccountId||selectedEmailAccountId===account));
  function snapshot(){return active()?{email_id:context.email_id,excluded:[...(context.excluded||[])],pinned:!!context.pinned}:null;}
  function close(focus=false){const trigger=stage.querySelector('[data-mail-materials]'),popup=stage.querySelector('.assistant-mail-materials');if(popup)popup.hidden=true;trigger?.setAttribute('aria-expanded','false');if(focus)trigger?.focus();}
  function openPopup({focus=false}={}){
    const popup=stage.querySelector('.assistant-mail-materials'),trigger=stage.querySelector('[data-mail-materials]');if(!popup||!trigger)return;
    const panel=document.getElementById('assistant-panel'),bounds=row.getBoundingClientRect();
    const zoom=bounds.width/row.offsetWidth||1;
    const pw=Math.min(340,row.clientWidth);
    popup.style.width=pw+'px';
    const pr=panel.getBoundingClientRect(),tr=trigger.getBoundingClientRect(),sr=stage.getBoundingClientRect();
    const targetLeft=Math.max(bounds.left,Math.min(bounds.right-pw*zoom,tr.right-pw*zoom));
    popup.style.right='auto';
    popup.style.left=Math.round((targetLeft-sr.left)/zoom)+'px';
    popup.style.maxHeight=Math.max(70,Math.min(300,(tr.top-pr.top)/zoom-16))+'px';
    popup.hidden=false;trigger.setAttribute('aria-expanded','true');
    if(focus)trigger.focus({preventScroll:true});
  }
  function updateCount(){
    const items=context.items||[],excluded=new Set(context.excluded||[]);
    const count=items.filter(item=>!excluded.has(item.index)).length;
    const parts = [];
    for(const [kind,key] of [['body_image','images'],['body_table','tables'],[undefined,'files']]){
      const group=items.filter(i=>i.body_kind===kind);
      if(!group.length)continue;
      const n=group.filter(i=>!excluded.has(i.index)).length;
      parts.push(t(key).replace('{n}',n===group.length?String(n):n+'/'+group.length));
    }
    const full=items.some(i=>i.body_kind)?[t('plain'),...parts].join(' · '):
      (excluded.size?t('selected'):t('contents')).replace('{count}',count).replace('{total}',items.length);
    const trigger=stage.querySelector('[data-mail-materials]');
    const label=context.unavailable?t('sourceGone'):context.loading?t('loading'):full;
    trigger.setAttribute('aria-label',label+' · '+t('manage'));
    trigger.querySelector('span').textContent=label;
    trigger.querySelector('small').textContent=context.unavailable||context.loading?label:excluded.size?count+'/'+items.length:count;
  }
  function materialRow(item){
    const included=!context.excluded?.includes(item.index);
    const name=item.body_kind?item.name.replace(/^正文图片 /,t('imageName')+' ').replace(/^正文表格 /,t('tableName')+' '):item.name;
    const detail=[...new Set([item.reason,item.detail].filter(Boolean))].map(text=>mailaiSystemMessage(text)).join(' ');
    const status=item.status && item.status!=='pending'?item.status:null;
    return `<label class="assistant-mail-material">
      <input type="checkbox" data-mail-include="${Number(item.index)}" ${included?'checked':''} ${assistantController?'disabled':''}>
      <span>
        <b>${esc(name)}</b>
        <small data-mail-choice>${esc(t(included?'includeNext':'excludeNext'))}</small>
        ${status?`<small data-mail-status="${esc(status)}">${esc(t(status))}</small>`:''}
        ${detail?`<small>${esc(detail)}</small>`:''}
      </span>
    </label>`;
  }
  function render(){
    stage.hidden=!active();
    row.closest('.assistant-composer').classList.toggle('has-mail-context',!stage.hidden);
    window.mailaiDrafts?.syncQuote();
    if(stage.hidden){lastDifferent=false;stage.replaceChildren();return;}
    const different=isDifferent();
    lastDifferent=different;
    window.mailaiWorkGuide?.refresh();
    const previous=stage.querySelector('.assistant-mail-materials');
    const wasOpen=previous&&!previous.hidden;
    const scrollTop=previous?.scrollTop||0;
    const focusedInclude=document.activeElement?.closest?.('[data-mail-include]')?.dataset?.mailInclude;
    const body=context.unavailable?t('sourceGone'):context.body_partial?t('bodyPartial').replace('{count}',context.body_limit):t('body');
    const pinLabel=esc(t(locked?'release':'pin'));
    stage.innerHTML=`<button type="button" data-mail-pin aria-pressed="${locked}" title="${pinLabel}" aria-label="${pinLabel}">${xiaoyouIcon('pin')}${locked?'<span>'+esc(t('locked'))+'</span>':''}</button>
      <button type="button" data-mail-materials aria-expanded="false" aria-controls="assistant-mail-materials" title="${esc(t('manage'))}">
        <span class="material-title"></span>${xiaoyouIcon('attach')}<small></small>
        ${xiaoyouIcon('down')}
      </button>
      ${different?`<button type="button" data-mail-switch title="${esc(t('switch'))}" aria-label="${esc(t('switch'))}">${esc(mailaiT('questionDraft.switch')||MAILAI_UI_COPY['questionDraft.switch'][0])}</button>`:''}
      <div id="assistant-mail-materials" class="assistant-mail-materials" hidden>
        <b>${esc(t('next'))} · ${esc(context.subject||t('thisMail'))}</b>
        <small>${esc(body)}</small>
        ${context.error?`<p role="status">${esc(t('catalogError'))}</p>`:''}
        ${(context.items||[]).map(materialRow).join('')}
        ${!context.unavailable&&!context.error?`<p>${esc(t('notice'))}</p>`:''}
        ${different?`<button type="button" data-mail-switch>${esc(t('switch'))}</button>`:''}
      </div>`;
    updateCount();
    if(wasOpen){
      openPopup({focus:false});
      stage.querySelector('.assistant-mail-materials').scrollTop=scrollTop;
      if(focusedInclude!==undefined)stage.querySelector(`[data-mail-include="${focusedInclude}"]`)?.focus({preventScroll:true});
    }
  }
  function toggle(){
    const popup=stage.querySelector('.assistant-mail-materials');if(!popup)return;
    if(!popup.hidden){close();return;}
    openPopup({focus:true});
  }
  function clear(){++ticket;locked=false;pending=null;context=null;account='';conversation=null;fileMode=false;render();}
  function restore(value,id=assistantConversationId){
    if(!active()||context.email_id!==value.email_id)locked=false;
    ++ticket;context={...value,items:(value.items||[]).map(r=>({...r}))};account=activeMailAccount()?.id||'';conversation=id;fileMode=false;window.assistantAttachments?.clear();render();
  }
  function follow(mail,owner){
    if(!mail||owner!==activeMailAccount()?.id||locked||fileMode||assistantSearchMode||
       assistantReportScope||assistantAlertContextIds.length||window.mailaiSourceVisit?.active()||
       assistantPinnedScope?.length>1||window.assistantAttachments?.snapshot().length||
       window.mailaiLibrary?.snapshot().length||window.assistantImages?.snapshot().length)return;
    if(active()&&context.email_id===Number(mail.id))return;
    const mode=document.getElementById('assistant-scope').value;
    const fresh=!assistantConversationId&&!assistantScopeKey&&!window.mailaiDrafts?.hasInput()&&mode==='account';
    if(!fresh&&!(mode==='selected'&&active()))return;
    openAssistantForEmail(mail,{automatic:true});
  }
  function bind(mail,pinned=false,resume=false){
    if(active()&&context.email_id===Number(mail.id)){if(pinned)context.pinned=true;render();return;}
    const owner=activeMailAccount()?.id||'',revision=++ticket;
    const current=()=>ticket===revision&&owner===activeMailAccount()?.id;
    locked=false;
    context={email_id:Number(mail.id),subject:mail.subject||'',excluded:choices.get(key(mail.id))||[],pinned,items:(mail.attachments||[]).map((a,index)=>({...a,index,status:'pending'})),loading:true};account=owner;conversation=null;fileMode=false;window.assistantAttachments?.clear();render();
    updateAssistantScopeControl();
    const task=api(`/api/emails/${mail.id}/assistant-context`,{accountId:owner}).then(async value=>{
      if(!current())return;
      // Keep choices made while the metadata request was in flight.
      context={...value,excluded:context.excluded||[],pinned:context.pinned};render();
      if(!resume)return;
      const latest=value.latest;
      if(!latest||window.mailaiDrafts?.hasNewMailDraft(mail.id)){
        await window.mailaiDrafts?.forMail(Number(mail.id));
        return;
      }
      try{
        const data=await api('/api/assistant/conversations/'+latest.id,{accountId:owner});
        if(!current()||assistantConversationId||data.mail_context?.email_id!==context.email_id||
           data.mail_context.unavailable||data.attachments?.length||!data.messages?.length)return;
        const keepLock=locked;
        if(choices.has(key(mail.id)))data.mail_context.excluded=choices.get(key(mail.id));
        data.mail_context.pinned=true;
        await loadAssistantConversation(latest.id,null,true,latest.title,data);
        if(assistantConversationId!==latest.id||owner!==activeMailAccount()?.id||!active())return;
        locked=keepLock;render();updateAssistantScopeControl();
        await window.mailaiDrafts?.forHistory(latest.id);
      }catch{if(current())toast(t('loadFailed'),'warn');}
    }).catch(()=>{if(current()){context.loading=false;context.error=true;render();}})
      .finally(()=>{if(pending===task)pending=null;});
    pending=task;
  }
  function request(ids,attachments,skip=false){
    if(attachments.length){clear();fileMode=true;return null;}
    if(skip||!ids||ids.length!==1){clear();return null;}
    if(fileMode)return null;
    if(!active()||context.email_id!==Number(ids[0]))bind(selectedEmailDetail?.id===Number(ids[0])?selectedEmailDetail:{id:Number(ids[0]),subject:allEmails.find(r=>r.id===Number(ids[0]))?.subject||''});
    ++ticket;context.loading=false;
    context.items=(context.items||[]).map(item=>({...item,status:'pending',detail:'',reason:''}));render();
    return snapshot();
  }
  async function persist(){
    if(!conversation||!active())return;
    try{await api(`/api/assistant/conversations/${conversation}/mail-context`,{accountId:account,method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(snapshot())});}
    catch(e){toast(mailaiSystemMessage(e.message),'warn');}
  }
  stage.addEventListener('click',event=>{
    if(event.target.closest('[data-mail-pin]')){
      locked=!locked;
      if(!locked&&isDifferent())follow(selectedEmailDetail,selectedEmailAccountId||activeMailAccount()?.id);
      render();updateAssistantScopeControl();
      stage.querySelector('[data-mail-pin]')?.focus({preventScroll:true});
      return;
    }
    if(event.target.closest('[data-mail-materials]')){toggle();return;}
    if(event.target.closest('[data-mail-switch]')&&selectedEmailDetail){openAssistantForEmail(selectedEmailDetail);return;}
  });
  stage.addEventListener('change',event=>{
    const input=event.target.closest('[data-mail-include]');
    if(!input||assistantController)return;
    const index=Number(input.dataset.mailInclude);
    context.excluded=(context.excluded||[]).filter(n=>n!==index);
    if(!input.checked)context.excluded.push(index);
    choices.set(key(context.email_id),[...context.excluded]);
    if(choices.size>100)choices.delete(choices.keys().next().value);
    input.closest('label').querySelector('[data-mail-choice]').textContent=t(input.checked?'includeNext':'excludeNext');
    updateCount();
    persist();
  });
  stage.addEventListener('keydown',event=>{if(event.key==='Escape'&&stage.querySelector('[aria-expanded="true"]')){event.preventDefault();event.stopPropagation();close(true);}});
  document.addEventListener('click',event=>{if(!stage.contains(event.target))close();});
  document.addEventListener('mailai:language-changed',render);window.addEventListener('resize',()=>close());
  new ResizeObserver(()=>{
    if(stage.querySelector('[aria-expanded="true"]'))openPopup({focus:false});
  }).observe(document.getElementById('assistant-panel'));
  new MutationObserver(()=>{if(active()&&isDifferent()!==lastDifferent)render();}).observe(document.getElementById('reading-content'),{childList:true});
  window.assistantMail={bind,clear,restore,request,snapshot,refresh:render,different:isDifferent,
    follow,locked:()=>locked,waiting:()=>pending,savedIn:id=>active()&&conversation===id,
    items:()=>active()?(context.items||[]):[],
    select(index,checked){
      const field=stage.querySelector('[data-mail-include="'+index+'"]');
      if(field&&!field.disabled){field.checked=checked;field.dispatchEvent(new Event('change',{bubbles:true}));}
    },
    id:()=>active()?context.email_id:null,subject:id=>active()&&context.email_id===Number(id)?context.subject:'',
    filesOnly:()=>{clear();fileMode=true;},include:()=>!fileMode,
    conversation:id=>{conversation=id;},coverage:items=>{if(active()){context.items=(context.items||[]).map(item=>({...item,...items.find(r=>r.index===item.index)}));render();}}};
})();
