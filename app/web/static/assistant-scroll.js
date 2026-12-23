/* Follow live output until the reader chooses an earlier part of the chat. */
(() => {
  const host=document.getElementById('assistant-messages');
  const jump=document.getElementById('assistant-jump-latest');
  let following=true;
  let dampFrame=0;
  const maxScroll=()=>Math.max(0,host.scrollHeight-host.clientHeight);
  const atEnd=()=>maxScroll()-host.scrollTop<=24;
  const smoothAllowed=()=>!matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !document.body.classList.contains('companion-still') &&
    document.documentElement.dataset.perfTier!=='low' &&
    !document.documentElement.classList.contains('windows-performance');
  function cancelDamp(){
    if(dampFrame){cancelAnimationFrame(dampFrame);dampFrame=0;}
  }
  function update(){
    const shouldHide=!host.querySelector('.assistant-message') || atEnd();
    if(jump.hidden!==shouldHide)jump.hidden=shouldHide;
  }
  function stepDamp(){
    dampFrame=0;
    if(!following || host.classList.contains('is-welcome') || document.body.classList.contains('assistant-width-adjusting')){
      update();
      return;
    }
    const target=maxScroll();
    const diff=target-host.scrollTop;
    if(diff<=1.5 || diff>280 || !smoothAllowed()){
      host.scrollTop=target;
      update();
      return;
    }
    host.scrollTop+=Math.max(1.5,diff*0.28);
    update();
    dampFrame=requestAnimationFrame(stepDamp);
  }
  function changed(){
    if(following && !host.classList.contains('is-welcome')){
      const streaming=Boolean(host.querySelector('.assistant-message.is-streaming'));
      const target=maxScroll();
      const diff=target-host.scrollTop;
      if(streaming && smoothAllowed() && diff>1.5 && diff<=280){
        if(!dampFrame)dampFrame=requestAnimationFrame(stepDamp);
      }else{
        cancelDamp();
        host.scrollTop=target;
      }
    }
    update();
  }
  let syncFrame=0;
  function scheduleChanged(){
    if(document.body.classList.contains('assistant-width-adjusting') || syncFrame)return;
    syncFrame=requestAnimationFrame(()=>{
      syncFrame=0;
      if(!document.body.classList.contains('assistant-width-adjusting'))changed();
    });
  }
  function follow(){
    following=true;
    cancelDamp();
    if(smoothAllowed() && typeof host.scrollTo==='function' && maxScroll()-host.scrollTop>24){
      host.scrollTo({top:maxScroll(),behavior:'smooth'});
      update();
    }else{
      changed();
    }
  }
  function pause(){following=false;cancelDamp();}
  function restore(top){
    following=false;
    cancelDamp();
    host.scrollTop=top;
    update();
  }
  host.addEventListener('scroll',()=>{if(!dampFrame)following=atEnd();update();},{passive:true});
  // Wheel/touch intent is available before the first scroll event or a new token.
  host.addEventListener('wheel',event=>{if(event.deltaY<0)pause();},{passive:true});
  host.addEventListener('touchstart',()=>{if(host.querySelector('.assistant-message.is-streaming'))pause();},{passive:true});
  host.addEventListener('keydown',event=>{
    if(event.target===host && ['ArrowUp','PageUp','Home'].includes(event.key))pause();
    if(event.target===host&&event.key==='Home'&&!event.altKey&&!event.metaKey&&!event.ctrlKey){
      event.preventDefault();restore(0);
    }
  });
  jump.addEventListener('click',()=>{follow();host.focus({preventScroll:true});});
  const resize=new ResizeObserver(scheduleChanged);
  resize.observe(host);
  const observed=new Set();
  new MutationObserver(()=>{
    for(const node of observed)if(node.parentElement!==host){resize.unobserve(node);observed.delete(node);}
    for(const node of host.children)if(!observed.has(node)){resize.observe(node);observed.add(node);}
    scheduleChanged();
  }).observe(host,{childList:true,subtree:true,characterData:true});
  window.mailaiAssistantScroll={changed,follow,pause,restore,isFollowing:()=>following};
})();
