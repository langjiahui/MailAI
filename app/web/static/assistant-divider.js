/* Viewport clamps never overwrite the user's preferred dock width. Floating sizes stay independent. */
(() => {
  const key='mailai.assistant.dockWidth.v1',defaultWidth=420;
  const handle=document.getElementById('assistant-dock-divider'),panel=document.getElementById('assistant-panel');
  const pane=document.querySelector('.reading-pane'),layout=document.querySelector('.layout');
  const messages=document.getElementById('assistant-messages');
  const widthTargets=[layout,panel,handle];
  let preferred=defaultWidth,drag=null,limits={min:320,max:720},effective=defaultWidth,expanded=false;
  const expandBtn=()=>document.getElementById('assistant-expand');
  try { const value=Number(localStorage.getItem(key));if(Number.isFinite(value)&&value>=240&&value<=720)preferred=value; } catch (_) {}
  const scale=()=>Number.parseFloat(getComputedStyle(document.body).zoom)||1;
  const enabled=()=>document.body.matches('.assistant-visible:is(.assistant-split,.assistant-docked)')&&!panel.classList.contains('hidden');
  function syncExpandButton(){
    const btn=expandBtn();
    if(!btn)return;
    const label=expanded?mailaiText('恢复标准宽度'):mailaiText('展开宽视图');
    btn.setAttribute('aria-pressed',String(expanded));
    btn.title=label;
    btn.setAttribute('aria-label',label);
    document.body.classList.toggle('assistant-expanded',expanded);
  }
  function setExpanded(next){
    const value=Boolean(next);
    if(expanded===value)return;
    expanded=value;
    syncExpandButton();
    if(document.body.classList.contains('assistant-floating')){
      const current=readAssistantLayout();
      const targetWidth=expanded?Math.min(860,Math.floor(innerWidth/scale()-48)):defaultWidth;
      applyAssistantLayout({...current,width:targetWidth},false);
    }else{
      update();
    }
  }
  function saveImmediately(){
    pendingPanePreferences.set(key, preferred===defaultWidth ? null : String(preferred));
    try { savePanePreferences(); }
    catch (_) { toast(mailaiText('显示偏好未保存，请稍后重试'),'warn'); }
  }
  function applyWidth(width){
    effective=Math.round(Math.max(limits.min,Math.min(limits.max,width)));
    const cssWidth=effective+'px';
    if(handle.style.getPropertyValue('--assistant-dock-width')!==cssWidth){
      for(const target of widthTargets)target.style.setProperty('--assistant-dock-width',cssWidth);
    }
    const value=String(effective);
    if(handle.getAttribute('aria-valuenow')!==value){
      handle.setAttribute('aria-valuenow',value);
      updateWidthLabel();
    }
  }
  function updateWidthLabel(){
    handle.setAttribute('aria-valuetext',mailaiTemplate`${effective} 像素`);
  }
  function update(){
    handle.hidden=!enabled();
    if(handle.hidden){if(drag)finish(false);return;}
    if(layout.classList.contains('pane-resize-preview'))return;
    const zoom=scale(),style=getComputedStyle(layout),box=layout.getBoundingClientRect();
    const fixed=[...layout.children].filter(node=>node!==pane&&node.getClientRects().length&&
      !node.matches('.rail-flyout,.sidebar-resize-preview > #mailbox-rail'));
    const reserved=fixed.reduce((sum,node)=>sum+node.getBoundingClientRect().width/zoom,0)
      +(parseFloat(style.columnGap)||0)*fixed.length+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0);
    limits.max=Math.max(240,Math.min(expanded?920:720,Math.floor(innerWidth/zoom-box.left/zoom-reserved-(expanded?300:440))));
    limits.min=Math.min(320,limits.max);
    const readingTop=pane.scrollTop;
    const heldTop=window.mailaiAssistantScroll?.isFollowing()===false?messages.scrollTop:null;
    const rect=panel.getBoundingClientRect();
    handle.style.setProperty('--assistant-divider-top',rect.top/zoom+'px');
    handle.style.setProperty('--assistant-divider-height',rect.height/zoom+'px');
    handle.setAttribute('aria-valuemin',String(limits.min));handle.setAttribute('aria-valuemax',String(limits.max));
    applyWidth(expanded?Math.max(preferred,Math.min(800,limits.max)):preferred);
    pane.scrollTop=readingTop;if(heldTop!==null)messages.scrollTop=heldTop;
  }
  function flushDrag(){
    drag.frame=0;
    applyWidth(drag.width+(drag.x-drag.latestX)/drag.zoom);
  }
  function finish(commit){
    if(!drag)return;
    const previous=drag;
    cancelAnimationFrame(previous.frame);
    if(commit&&enabled()&&Math.abs(previous.latestX-previous.x)>2){
      flushDrag();
      if(effective!==previous.width){
        if(expanded&&effective<560){expanded=false;syncExpandButton();}
        preferred=Math.min(720,effective);
        pendingPanePreferences.set(key, preferred===defaultWidth ? null : String(preferred));
      }
    }
    applyWidth(expanded?Math.max(preferred,effective):preferred);
    drag=null;
    handle.classList.remove('is-dragging');document.body.classList.remove('assistant-width-adjusting');
    if(handle.hasPointerCapture(previous.pointerId))handle.releasePointerCapture(previous.pointerId);
    pane.scrollTop=previous.readingTop;
    if(previous.heldTop!==null)window.mailaiAssistantScroll?.restore(previous.heldTop);
    else window.mailaiAssistantScroll?.follow();
    endPaneResizePreview(layout);
  }
  function reset(){expanded=false;syncExpandButton();preferred=defaultWidth;update();saveImmediately();}
  handle.addEventListener('pointerdown',event=>{
    if(!enabled()||event.button!==0||!event.isPrimary||drag||layout.classList.contains('pane-resize-preview'))return;
    event.preventDefault();handle.focus({preventScroll:true});
    update();
    drag={
      x:event.clientX,latestX:event.clientX,width:effective,zoom:scale(),pointerId:event.pointerId,frame:0,
      readingTop:pane.scrollTop,heldTop:window.mailaiAssistantScroll?.isFollowing()===false?messages.scrollTop:null,
    };
    handle.setPointerCapture(event.pointerId);handle.classList.add('is-dragging');document.body.classList.add('assistant-width-adjusting');
    layout.classList.add('pane-resize-preview');
  });
  handle.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    drag.latestX=event.clientX;
    if(!drag.frame)drag.frame=requestAnimationFrame(flushDrag);
  });
  handle.addEventListener('pointerup',event=>{
    if(event.pointerId!==drag?.pointerId)return;
    drag.latestX=event.clientX;
    finish(true);
  });
  handle.addEventListener('pointercancel',event=>{if(event.pointerId===drag?.pointerId)finish(false);});
  handle.addEventListener('lostpointercapture',()=>finish(false));
  handle.addEventListener('dblclick',()=>{finish(false);reset();});
  handle.addEventListener('keydown',event=>{
    if(event.isComposing||event.ctrlKey||event.metaKey||event.altKey)return;
    if(event.key==='Escape'&&drag){event.preventDefault();event.stopPropagation();finish(false);return;}
    if(!enabled()||drag||!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Enter'){reset();return;}
    const step=event.shiftKey?48:16;
    preferred=event.key==='Home'?limits.min:event.key==='End'?limits.max:effective+(event.key==='ArrowLeft'?step:-step);
    preferred=Math.max(limits.min,Math.min(limits.max,preferred));update();saveImmediately();
  });
  window.addEventListener('blur',()=>finish(false));
  window.addEventListener('resize',()=>{finish(false);update();});
  document.addEventListener('mailai:language-changed',()=>{updateWidthLabel();syncExpandButton();});
  expandBtn()?.addEventListener('click',()=>setExpanded(!expanded));
  let layoutFrame=0;
  const schedule=()=>{if(!layoutFrame)layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;update();});};
  window.addEventListener('mailai:pane-resize-end',schedule);
  window.mailaiAssistantDivider={update:schedule,setExpanded,toggleExpanded:()=>setExpanded(!expanded),isExpanded:()=>expanded};
  syncExpandButton();
  update();
})();
