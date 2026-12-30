/* Follow live output until the reader chooses an earlier part of the chat. */
(() => {
  const host=document.getElementById('assistant-messages');
  const jump=document.getElementById('assistant-jump-latest');
  let following=true;
  let lastScrollTop=host.scrollTop;
  let smoothFollowing=false;
  const maxScroll=()=>Math.max(0,host.scrollHeight-host.clientHeight);
  let pinnedEnd=maxScroll();
  const atEnd=()=>maxScroll()-host.scrollTop<=24;
  const smoothAllowed=()=>!matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !document.body.classList.contains('companion-still') &&
    document.documentElement.dataset.perfTier!=='low' &&
    !document.documentElement.classList.contains('windows-performance');
  function update(){
    const shouldHide=!host.querySelector('.assistant-message') || following || atEnd();
    if(jump.hidden!==shouldHide)jump.hidden=shouldHide;
  }
  function pinToEnd(){
    const target=maxScroll();
    if(Math.abs(host.scrollTop-target)>0.5)host.scrollTop=target;
    pinnedEnd=target;
    lastScrollTop=host.scrollTop;
  }
  function changed(){
    if(following && !host.classList.contains('is-welcome')){
      if(smoothFollowing){
        if(maxScroll()!==pinnedEnd || host.querySelector('.assistant-message.is-streaming')){
          smoothFollowing=false;
          pinToEnd();
        }
      }else{
        pinToEnd();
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
  function follow(options){
    following=true;
    smoothFollowing=false;
    update();
    const streaming=Boolean(host.querySelector('.assistant-message.is-streaming'));
    if(options?.smooth && !streaming && smoothAllowed() && typeof host.scrollTo==='function' && maxScroll()-host.scrollTop>24){
      smoothFollowing=true;
      lastScrollTop=host.scrollTop;
      pinnedEnd=maxScroll();
      host.scrollTo({top:pinnedEnd,behavior:'smooth'});
    }else{
      changed();
    }
  }
  function pause(){
    following=false;
    if(smoothFollowing)host.scrollTop=host.scrollTop;
    smoothFollowing=false;
    lastScrollTop=host.scrollTop;
    update();
  }
  function restore(top){
    following=false;
    smoothFollowing=false;
    host.scrollTop=top;
    lastScrollTop=host.scrollTop;
    update();
  }
  host.addEventListener('scroll',()=>{
    const top=host.scrollTop;
    const max=maxScroll();
    const end=max-top<=2;
    if(smoothFollowing){
      if(end){
        smoothFollowing=false;
        pinnedEnd=max;
      }else if(top<lastScrollTop-2){
        smoothFollowing=false;
        following=false;
      }
      lastScrollTop=top;
      update();
      return;
    }
    if(following){
      // A shrinking progress panel can clamp scrollTop before the file card
      // expands. That layout change must not be mistaken for scrolling up.
      if(end)pinnedEnd=max;
      else if(max!==pinnedEnd)scheduleChanged();
      else if(top<lastScrollTop-2)following=false;
    }else if(end && top>lastScrollTop){
      following=true;
      pinnedEnd=max;
    }
    lastScrollTop=top;
    update();
  },{passive:true});
  // Opening evidence is a reading action. Following the bottom of a long list
  // would skip the first references and scroll the disclosure out of reach.
  host.addEventListener('click',event=>{
    const summary=event.target.closest('details.assistant-sources:not([open]) > summary');
    if(!summary)return;
    const fold=summary.parentElement,top=host.scrollTop;
    pause();
    requestAnimationFrame(async()=>{
      await Promise.allSettled(fold.getAnimations().map(animation=>animation.finished));
      if(!fold.isConnected || !fold.open || following || Math.abs(host.scrollTop-top)>1)return;
      const list=fold.querySelector('.assistant-source-list');
      const row=list?.children[2] || list?.lastElementChild;
      if(!row)return;
      // The jump button occupies part of the viewport once the list opens.
      update();
      const bounds=host.getBoundingClientRect();
      const delta=Math.min(row.getBoundingClientRect().bottom-bounds.bottom+16,
        summary.getBoundingClientRect().top-bounds.top-16);
      if(delta>0)host.scrollBy({top:delta*host.clientHeight/bounds.height,behavior:smoothAllowed()?'smooth':'instant'});
    });
  });
  // Wheel/touch intent is available before the first scroll event or a new token.
  function readingUp(target){
    if(!following || host.scrollTop<=0)return;
    // A wheel inside an independently scrolling preview belongs to the preview.
    for(let el=target;el && el!==host;el=el.parentElement){
      if(el.scrollTop>0 && /auto|scroll/.test(getComputedStyle(el).overflowY))return;
    }
    pause();
  }
  host.addEventListener('wheel',event=>{
    if(event.ctrlKey)return;
    if(event.deltaY<0)readingUp(event.target);
    else if(event.deltaY>0 && !following && atEnd())follow();
  },{passive:true});
  let touchY;
  host.addEventListener('touchstart',event=>{touchY=event.touches[0]?.clientY;},{passive:true});
  host.addEventListener('touchmove',event=>{
    const next=event.touches[0]?.clientY;
    if(next>touchY+1)readingUp(event.target);
    touchY=next;
  },{passive:true});
  host.addEventListener('keydown',event=>{
    if(event.target===host && ['ArrowUp','PageUp','Home'].includes(event.key))readingUp(host);
    if(event.target===host && event.key==='End'){event.preventDefault();follow();}
    if(event.target===host&&event.key==='Home'&&!event.altKey&&!event.metaKey&&!event.ctrlKey){
      event.preventDefault();restore(0);
    }
  });
  jump.addEventListener('click',()=>{follow({smooth:true});host.focus({preventScroll:true});});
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
