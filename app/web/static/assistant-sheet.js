/* Keep the conversation readable. Only mount a detailed tool on explicit request.
   Closing a sheet preserves edits and never confirms the underlying proposal. */
window.mailaiSheet=(()=>{
  const t=k=>mailaiT(k)||MAILAI_UI_COPY[k]?.[0]||k;
  let active;
  function close(){active?.close();document.querySelector('.run-sheet[open]')?.close();}
  function launcher(host,owner,key,render){
    const button=document.createElement('button');
    button.className='tool-launch';button.type='button';button.setAttribute('aria-haspopup','dialog');
    button.textContent=t(key);
    const dialog=document.createElement('dialog');
    dialog.className='tool-sheet';dialog.setAttribute('aria-label',t(key));
    dialog.innerHTML=`<div class="tool-bar"><strong>${esc(t(key))}</strong><button type="button" autofocus data-dialog-close aria-label="${esc(t('sheet.close'))}" title="${esc(t('sheet.close'))}">${xiaoyouIcon('close')}</button></div><div class="tool-body"></div>`;
    const body=dialog.lastElementChild;
    host.append(button,dialog);
    dialog.querySelector('button').onclick=()=>mailaiDismissDialog(dialog);
    dialog.onclose=()=>{
      if(active===dialog)active=null;
      button.setAttribute('aria-expanded','false');

    };
    dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.stopPropagation();});
    dialog.addEventListener('click',e=>{
      if(e.target.closest('[data-case=source],[data-case=draft],[data-source-id],[data-follow=editDraft],[data-follow=tasks],[data-desk=mail],[data-desk=calendar],[data-desk=tasks],[data-desk=todo],[data-desk=edit],[data-q=open],[data-q=calendar],[data-q=edit]'))dialog.close();
    },true);
    button.onclick=()=>{
      if(!owner||activeMailAccount()?.id!==owner)return toast(mailaiText('邮箱账号已切换，请重新开始。'),'error');
      if(active!==dialog)close();
      button.focus({preventScroll:true});mailaiKeepDialogOpen(dialog);active=dialog;dialog.showModal();button.setAttribute('aria-expanded','true');
      if(!body.childElementCount)render(body);
    };
    return button;
  }
  function offer(host,action,account){
    const key=action.type==='work_desk'?'desk.'+action.mode:
      action.type==='quality_review'?'sheet.check':action.type==='case_center'?action.token?'sheet.case':'sheet.cases':
      action.type==='follow_status'?'sheet.follow':action.plan?.batch?'sheet.batch':
      action.plan?.steps?.length>1?'sheet.plan':['files','chase'].includes(action.work?.kind)?'sheet.'+action.work.kind:null;
    if(!key)return false;
    launcher(host,account?.id,key,body=>renderAssistantActionCard(body,action,account));
    return true;
  }
  function openReview(host,owner,id){
    launcher(host,owner,'sheet.check',body=>window.mailaiReview.mount(body,owner,null,[id])).click();
  }
  return {offer,openReview,close,launcher};
})();
