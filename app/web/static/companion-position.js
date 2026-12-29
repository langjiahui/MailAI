/* Free placement for the floating pet; save once on release, never per frame. */
(() => {
  const root=document.getElementById('mail-assistant'),orb=document.getElementById('assistant-orb');
  if(!root || !orb)return;
  const key='mailai-companion-position-v1';
  let preferred=null,drag=null,suppressClick=false,settleTimer=0,snapAnimations=[],releaseAnimations=[],releaseTimer=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const art=orb.querySelector('.companion-art');
  const visitArea=document.createElement('span');
  visitArea.className='companion-visit-area';
  visitArea.setAttribute('aria-hidden','true');
  orb.prepend(visitArea);
  let visitTimer=0;
  let answerVisit=null, flight=null;
  const contact=document.createElement('span');contact.className='companion-edge-contact';contact.setAttribute('aria-hidden','true');root.append(contact);
  const poseNodes=[...orb.querySelectorAll('.companion-facing,.companion-dock-free,.companion-dock-carry,.companion-dock-tail')];
  let noticeFrame = 0;
  const localNotices = new Set();
  const systemNotices = new Set();

  function positionNotices() {
    noticeFrame = 0;
    const composeBlocking = document.body.classList.contains('compose-open') &&
      !document.body.classList.contains('productivity-compose-minimized');
    const anchorVisible = !composeBlocking && !document.body.classList.contains('security-flyout-open') &&
      getComputedStyle(orb).visibility === 'visible' && orb.getClientRects().length;
    const notices = [...localNotices, ...systemNotices].filter(notice => {
      const visible = anchorVisible && notice.offsetHeight && getComputedStyle(notice).visibility === 'visible';
      notice.toggleAttribute('data-companion-anchored', Boolean(visible));
      if (!visible) notice.style.removeProperty('inset');
      return visible;
    });
    if (!notices.length) return;

    const scale = parseFloat(getComputedStyle(document.body).zoom) || 1;
    const orbBox = orb.getBoundingClientRect();
    const rawBox = root.dataset.petVisit ? visitArea.getBoundingClientRect() : orbBox;
    const box = {
      left: Math.min(rawBox.left, orbBox.left),
      right: Math.max(rawBox.right, orbBox.right),
      top: Math.min(rawBox.top, orbBox.top),
      bottom: Math.max(rawBox.bottom, orbBox.bottom),
      width: Math.max(rawBox.right, orbBox.right) - Math.min(rawBox.left, orbBox.left),
      height: Math.max(rawBox.bottom, orbBox.bottom) - Math.min(rawBox.top, orbBox.top),
    };
    const margin = 12;
    const gap = 12 * scale;
    const topLimit = Math.max(margin, (document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0) + 8);
    const bottomLimit = innerHeight - margin;
    let above = box.top - gap;
    let below = box.bottom + gap;
    const placements = notices.map(notice => {
      const width = notice.offsetWidth * scale;
      const height = notice.offsetHeight * scale;
      const useAbove = above - height >= topLimit ||
        (below + height > bottomLimit && above - topLimit > bottomLimit - below);
      const x = Math.max(margin, Math.min(innerWidth - margin - width, (box.left + box.right - width) / 2));
      const y = Math.max(topLimit, Math.min(bottomLimit - height, useAbove ? above - height : below));
      if (useAbove) above = y - gap;
      else below = y + height + gap;
      const origin = localNotices.has(notice) ? notice.offsetParent?.getBoundingClientRect() : {left:0, top:0};
      const tip = Math.max(12, Math.min(notice.offsetWidth - 12, (box.left + box.width / 2 - x) / scale));
      return {notice, side:useAbove ? 'above' : 'below', tip, inset:`${(y - (origin?.top || 0)) / scale}px auto auto ${(x - (origin?.left || 0)) / scale}px`};
    });
    for (const {notice, side, tip, inset} of placements) {
      notice.style.inset = inset;
      if (localNotices.has(notice)) {
        notice.dataset.bubbleSide = side;
        notice.style.setProperty('--companion-tip-x', tip + 'px');
      }
    }
    if (snapAnimations.length) scheduleNotices();
  }

  function scheduleNotices() {
    if (!noticeFrame) noticeFrame = requestAnimationFrame(positionNotices);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const resize = new ResizeObserver(scheduleNotices);
    const visibility = new MutationObserver(()=>{
      if(document.body.classList.contains('assistant-visible'))resetVisit();
      if(answerVisit && !canVisitAnswer()) answerVisit.leave(false);
      scheduleNotices();
    });
    for (const selector of ['#mail-action-bubble', '#assistant-nudge', '#companion-update', '#reading-assistant-tip',
      '.companion-life-bubble', '#companion-caption', '#toast', '#workspace-notice']) {
      const notice = document.querySelector(selector);
      if (!notice) continue;
      (root.contains(notice) ? localNotices : systemNotices).add(notice);
      resize.observe(notice);
      visibility.observe(notice, {attributes:true, attributeFilter:['class','hidden']});
    }
    visibility.observe(root, {attributes:true, attributeFilter:['class','style','data-pet-edge-x','data-pet-edge-y']});
    visibility.observe(document.body, {attributes:true, attributeFilter:['class']});
    for (const event of ['pointerenter','pointerleave','focus','blur'])
      orb.addEventListener(event, scheduleNotices);
    scheduleNotices();
  }, {once:true});

  const stopSnap=()=>{
    clearTimeout(settleTimer);snapAnimations.forEach(a=>a.cancel());snapAnimations=[];
    root.classList.remove('companion-snapping');
    scheduleNotices();
  };
  const stopRelease=()=>{
    clearTimeout(releaseTimer);releaseAnimations.forEach(a=>a.cancel());releaseAnimations=[];
    root.classList.remove('companion-releasing');
  };
  const canAnimate=()=>!reduced.matches && !document.body.classList.contains('companion-still');
  function resetVisit() {
    clearTimeout(visitTimer);
    if(!root.dataset.petVisit)return;
    delete root.dataset.petVisit;
    orb.style.removeProperty('--visit-x');
    orb.style.removeProperty('--visit-y');
    scheduleNotices();
  }
  function startVisit() {
    if(drag || !root.dataset.petDock || document.hidden || document.body.matches('.assistant-visible,.companion-paused') ||
       snapAnimations.length)return;
    if(!root.dataset.petVisit) {
      const {box,scale}=geometry(),edge=root.dataset.petDock;
      const side=edge==='left' || edge==='right';
      const x=side ? (edge==='left'?1:-1)*box.width*.55 : (box.left<innerWidth/2?1:-1)*8*scale;
      const y=side ? (box.top<innerHeight/2?1:-1)*8*scale : (edge==='top'?1:-1)*box.height*.55;
      const bounds=art.getBoundingClientRect();
      const inside=(delta,start,end,limit)=>Math.max(4-start,Math.min(delta,limit-end-4))/scale;
      const dx=inside(x,bounds.left,bounds.right,innerWidth);
      const dy=inside(y,bounds.top,bounds.bottom,innerHeight);
      orb.style.setProperty('--visit-x',dx+'px');
      orb.style.setProperty('--visit-y',dy+'px');
      // Include the artwork's overhang as well as the stationary button.
      const gap=value=>Math.min(0,value/scale)+'px';
      visitArea.style.inset=[
        gap(bounds.top+dy*scale-box.top),gap(box.right-bounds.right-dx*scale),
        gap(box.bottom-bounds.bottom-dy*scale),gap(bounds.left+dx*scale-box.left)
      ].join(' ');
    }
    root.dataset.petVisit='out';
    scheduleNotices();
  }
  orb.addEventListener('pointerenter',event=>{
    if(event.pointerType!=='mouse' || event.buttons)return;
    clearTimeout(visitTimer);
    if(root.dataset.petVisit)startVisit();
    else visitTimer=setTimeout(startVisit,90);
  });
  orb.addEventListener('pointerleave',()=>{
    clearTimeout(visitTimer);
    if(!root.dataset.petVisit)return;
    visitTimer=setTimeout(()=>{
      root.dataset.petVisit='return';
      if(canAnimate())visitTimer=setTimeout(resetVisit,450);
      else resetVisit();
    },500);
  });
  const undock=()=>{
    const edge=root.dataset.petVisit==='out'?null:root.dataset.petDock;
    const from=poseNodes.map(n=>getComputedStyle(n).transform);
    if(root.dataset.petVisit) {
      const before=art.getBoundingClientRect();
      resetVisit();
      const after=art.getBoundingClientRect();
      drag.left+=before.left-after.left;
      drag.top+=before.top-after.top;
    }
    stopSnap();stopRelease();root.classList.add('companion-dock-measuring');
    delete root.dataset.petDock;document.body.classList.add('companion-dragging');
    const to=poseNodes.map(n=>getComputedStyle(n).transform);
    root.classList.remove('companion-dock-measuring');
    if(!edge || !canAnimate())return;
    root.classList.add('companion-releasing');
    poseNodes.forEach((n,i)=>{
      const body=n.classList.contains('companion-facing');
      // The shoulder releases first. The torso follows a beat later, while
      // root placement continues to track the pointer without spring lag.
      const start=edge==='top' && n.classList.contains('companion-dock-free')?'rotate(105deg)':from[i];
      releaseAnimations.push(n.animate([
        {transform:start,offset:0},{transform:start,offset:body?.16:0.04,easing:'cubic-bezier(.2,.65,.3,1)'},
        {transform:to[i],offset:body?1:.8},{transform:to[i],offset:1}
      ],{duration:380}));
    });
    if(edge==='top') {
      const grip=orb.querySelector('.companion-edge-grip'),wing=orb.querySelector('.companion-rest-wing');
      // Counter the free-wing rotation at the first frame, then uncurl and
      // blend into its resting silhouette. Both remain rooted at the shoulder.
      releaseAnimations.push(grip.animate([
        {opacity:1,transform:'rotate(-105deg)'},{opacity:0,transform:'rotate(-65deg)'}
      ],{duration:160}));
      releaseAnimations.push(wing.animate([{opacity:0},{opacity:1}],{duration:180}));
    }
    releaseTimer=setTimeout(stopRelease,400);
  };
  const contactPoint=()=>{
    const fish=document.body.dataset.petStyle==='ranger',edge=root.dataset.petDock;
    let selector='.companion-facing',x=56,y=101.5;
    if(edge==='left') {selector='.companion-arm-left';x=fish?17:12;y=fish?77:79;}
    if(edge==='right') {selector=fish?'.evolution-fish-body':'.companion-torso';x=fish?91:96;y=fish?66:65;}
    if(edge==='bottom' && fish) {selector='.evolution-fish-body';y=97;}
    if(edge==='top') {selector='.companion-arm-left';x=9;y=41;}
    return new DOMPoint(x,y).matrixTransform(orb.querySelector(selector).getScreenCTM());
  };
  const edges=['left','right','top','bottom'];
  const valid=value=>value?.version===1 && Number.isFinite(value.x) && Number.isFinite(value.y) &&
    value.x>=0 && value.x<=1 && value.y>=0 && value.y<=1 && (!value.dock || edges.includes(value.dock));
  try { const value=JSON.parse(localStorage.getItem(key));if(valid(value))preferred=value; } catch (_) {}
  const geometry=()=>{
    const scale=parseFloat(getComputedStyle(document.body).zoom)||1;
    const box=orb.getBoundingClientRect(),margin=16;
    return {scale,box,minX:margin,minY:margin,
      spanX:Math.max(0,innerWidth-box.width-margin*2),spanY:Math.max(0,innerHeight-box.height-margin*2)};
  };
  const place=(x,y,g=geometry())=>{
    // While pulling away from an edge, keep the grabbed point under the mouse
    // instead of jumping immediately to the normal 16 px free-placement margin.
    x=Math.max(drag?-g.box.width*.5:g.minX,Math.min(drag?innerWidth-g.box.width*.5:g.minX+g.spanX,x));
    y=Math.max(drag?-g.box.height*.5:g.minY,Math.min(drag?innerHeight-g.box.height*.5:g.minY+g.spanY,y));
    root.style.left=`${x/g.scale}px`;root.style.top=`${y/g.scale}px`;
    root.style.right='auto';root.style.bottom='auto';
    root.dataset.petEdgeX=x+g.box.width/2<innerWidth/2?'left':'right';
    root.dataset.petEdgeY=y<120?'top':'bottom';
    return {version:1,x:g.spanX?Math.max(0,Math.min(1,(x-g.minX)/g.spanX)):0,y:g.spanY?Math.max(0,Math.min(1,(y-g.minY)/g.spanY)):0};
  };
  const restore=(animate=false)=>{
    // Placement and docking measure the unscaled button at its home position.
    if(answerVisit) return answerVisit.align();
    flight?.cancel();
    delete root.dataset.snapPreview;
    resetVisit();
    // Only a drag-to-dock animation needs both sets of pose measurements.
    const snapping=animate && preferred?.dock && canAnimate();
    const from=snapping && orb.getBoundingClientRect();
    const fromPoses=snapping && poseNodes.map(n=>getComputedStyle(n).transform);
    const wingNodes=snapping && [orb.querySelector('.companion-edge-grip'),orb.querySelector('.companion-rest-wing')];
    const fromWings=snapping && wingNodes.map(n=>getComputedStyle(n).opacity);
    stopSnap();if(!animate || preferred?.dock)stopRelease();root.classList.add('companion-dock-measuring');
    if(preferred) {
      const g=geometry(),x=preferred.dock==='left'?0:preferred.dock==='right'?1:preferred.x;
      const y=preferred.dock==='top'?0:preferred.dock==='bottom'?1:preferred.y;
      place(g.minX+x*g.spanX,g.minY+y*g.spanY,g);
      if(preferred.dock) {
        root.dataset.petDock=preferred.dock;
        const point=contactPoint(),box=orb.getBoundingClientRect(),edge=preferred.dock;
        // Align actual anatomy with the viewport, not the transparent SVG or
        // button box. A small amount of transparent box may sit offscreen.
        let dx=edge==='left'?.75-point.x:edge==='right'?innerWidth-.75-point.x:0;
        if(edge==='top') {
          // Leaning moves the head sideways. Preserve its full silhouette
          // near either corner without changing the saved preferred location.
          const head=orb.querySelector('.growth-body').getBoundingClientRect();
          if(head.left<6)dx=6-head.left;
          else if(head.right>innerWidth-6)dx=innerWidth-6-head.right;
        }
        const dy=edge==='top'?.75-point.y:edge==='bottom'?innerHeight-.75-point.y:0;
        root.style.left=`${(box.left+dx)/g.scale}px`;root.style.top=`${(box.top+dy)/g.scale}px`;
        const touch=contactPoint(),vertical=edge==='left'||edge==='right';
        contact.style.width=`${(vertical?2:24)/g.scale}px`;contact.style.height=`${(vertical?20:2)/g.scale}px`;
        contact.style.left=`${(vertical?(edge==='left'?0:innerWidth-2):touch.x-12)/g.scale}px`;
        contact.style.top=`${(vertical?touch.y-10:(edge==='top'?0:innerHeight-2))/g.scale}px`;
      } else delete root.dataset.petDock;
    } else {
      for(const name of ['left','top','right','bottom'])root.style.removeProperty(name);
      delete root.dataset.petEdgeX;delete root.dataset.petEdgeY;delete root.dataset.petDock;
    }
    const to=snapping && orb.getBoundingClientRect();
    const toPoses=snapping && poseNodes.map(n=>getComputedStyle(n).transform);
    root.classList.remove('companion-dock-measuring');
    if(snapping) {
      const scale=geometry().scale,edge=preferred.dock;
      const recoilX=edge==='left'?1:edge==='right'?-1:0,recoilY=edge==='top'?1:edge==='bottom'?-1:0;
      const position=(x,y)=>({left:`${x/scale}px`,top:`${y/scale}px`});
      root.classList.add('companion-snapping');
      snapAnimations.push(root.animate([
        {...position(from.x,from.y),offset:0,easing:'cubic-bezier(.25,.7,.3,1)'},
        {...position(to.x,to.y),offset:.68,easing:'ease-out'},
        {...position(to.x+recoilX,to.y+recoilY),offset:.82,easing:'ease-in-out'},
        {...position(to.x,to.y),offset:1}
      ],{duration:440}));
      poseNodes.forEach((n,i)=>snapAnimations.push(n.animate([
        {transform:fromPoses[i],offset:0,easing:'cubic-bezier(.25,.7,.3,1)'},
        {transform:toPoses[i],offset:.58},{transform:toPoses[i],offset:1}
      ],{duration:440})));
      wingNodes.forEach((n,i)=>snapAnimations.push(n.animate([{opacity:fromWings[i]},{opacity:getComputedStyle(n).opacity,offset:.58},{opacity:getComputedStyle(n).opacity}],{duration:440})));
      snapAnimations.push(contact.animate([{opacity:0,offset:0},{opacity:0,offset:.6},{opacity:.28,offset:.8},{opacity:.28,offset:1}],{duration:440}));
      settleTimer=setTimeout(stopSnap,460);
    }
  };
  // Move the live button, including its current outfit, without changing its
  // saved position. Only the button travels, never the panel or the reader.
  const canVisitAnswer=()=>canAnimate() && !window.mailaiMotion?.reduce() &&
    !document.body.matches('.assistant-visible,.companion-quiet,.companion-paused,.compose-open');
  function hop(from, to, arriving) {
    flight?.cancel();
    const zoom=parseFloat(getComputedStyle(document.body).zoom)||1;
    const dx=(from.x+from.width/2-to.x-to.width/2)/zoom;
    const dy=(from.y+from.height/2-to.y-to.height/2)/zoom;
    const distance=Math.hypot(dx,dy);
    if(!canVisitAnswer() || distance<10 || !to.width) return;
    const height=Math.min(72,distance*.14,Math.max(0,Math.min(from.y,to.y)/zoom-8));
    const lean=Math.sign(dx)*-6;
    const end=getComputedStyle(orb);
    const scale=parseFloat(end.scale)||1;
    // Start from the current on-screen pose, even if a close interrupts takeoff.
    const [left=0,top=0]=end.translate.split(' ').map(n=>parseFloat(n)||0);
    const pose=(t,lift,angle,size)=>({
      translate:`${left+dx*(1-t)}px ${top+dy*(1-t)-height*lift}px`,
      rotate:angle+'deg',scale:String(scale*size)
    });
    const start=from.width/to.width;
    // Sample a continuous arc once. No frame loop or pause at the apex.
    const arc=Array.from({length:13},(_,i)=>{
      const u=i/12,t=u*u*(3-2*u);
      return {...pose(t,4*t*(1-t),lean*Math.sin(Math.PI*u*1.1),start+(1-start)*t),offset:u*.86};
    });
    arc.push({...pose(1,0,0,.965),offset:.91},pose(1,0,0,1));
    const animation=flight=orb.animate(arc,{id:'mailai-answer-hop',duration:Math.min(arriving?460:340,255+distance*.23)});
    const done=()=>{if(flight===animation)flight=null;};
    animation.oncancel=done;
    animation.onfinish=()=>{
      if(flight!==animation)return;
      done();scheduleNotices();
      if(arriving && answerVisit) window.mailaiCompanionMotion?.react('nod',orb);
    };
  }
  window.mailaiVisitAnswer=seat=>{
    const pane=seat.closest('.reading-pane');
    const nav=pane?.querySelector('.reading-narrow-nav');
    if(!pane || drag || !canVisitAnswer() || !orb.offsetWidth || getComputedStyle(orb).visibility!=='visible') return;
    answerVisit?.leave(false);
    const from=orb.getBoundingClientRect();
    flight?.cancel();resetVisit();stopSnap();stopRelease();
    delete root.dataset.petDock;
    root.dataset.inlineVisit='';
    seat.dataset.occupied='';
    const resize=new ResizeObserver(align);
    const removed=new MutationObserver(()=>{if(!seat.isConnected)leave();});
    let lastX,lastY,lastSize;
    function align() {
      if(answerVisit?.leave!==leave)return;
      const box=seat.getBoundingClientRect(),view=pane.getBoundingClientRect();
      const top=Math.max(view.top,nav?.getBoundingClientRect().bottom||0);
      if(!box.width || box.top<top || box.bottom>view.bottom || box.x<view.x || box.right>view.right) {
        leave();return;
      }
      const home=root.getBoundingClientRect(),zoom=parseFloat(getComputedStyle(document.body).zoom)||1;
      const x=(box.x+box.width/2-home.x-home.width/2)/zoom;
      const y=(box.y+box.height/2-home.y-home.height/2)/zoom;
      const size=box.width/home.width;
      if(Math.abs(x-lastX)<.5 && Math.abs(y-lastY)<.5 && size===lastSize)return;
      flight?.cancel();
      orb.style.translate=x+'px '+y+'px';
      orb.style.scale=String(size);
      lastX=x;lastY=y;lastSize=size;
      scheduleNotices();
    }
    function leave(animate=true) {
      if(answerVisit?.leave!==leave)return;
      answerVisit=null;
      resize.disconnect();removed.disconnect();
      pane.removeEventListener('scroll',align);
      const before=animate && orb.getBoundingClientRect();
      delete seat.dataset.occupied;
      delete root.dataset.inlineVisit;
      orb.style.removeProperty('translate');
      orb.style.removeProperty('scale');
      restore();
      if(before)hop(before,orb.getBoundingClientRect(),false);
    }
    answerVisit={align,leave};
    pane.addEventListener('scroll',align,{passive:true});
    for(const node of [pane,seat,seat.closest('.reading-main')])resize.observe(node);
    removed.observe(document.getElementById('reading-content'),{childList:true});
    align();
    if(answerVisit)hop(from,orb.getBoundingClientRect(),true);
    return leave;
  };
  const finish=commit=>{
    if(!drag)return;
    const previous=drag;drag=null;
    delete root.dataset.snapPreview;
    document.body.classList.remove('companion-dragging');
    if(orb.hasPointerCapture(previous.id))orb.releasePointerCapture(previous.id);
    if(!previous.moved)return;
    suppressClick=true;
    if(commit) {
      const g=geometry(),position={...previous.position};
      const distances=[position.x*g.spanX,(1-position.x)*g.spanX,position.y*g.spanY,(1-position.y)*g.spanY];
      const nearest=Math.min(...distances);
      if(nearest<=32) {
        position.dock=edges[distances.indexOf(nearest)];
        if(position.dock==='left')position.x=0;
        if(position.dock==='right')position.x=1;
        if(position.dock==='top')position.y=0;
        if(position.dock==='bottom')position.y=1;
      }
      try { localStorage.setItem(key,JSON.stringify(position));preferred=position; }
      catch (_) { restore();return; } // The local preference adapter reports disk errors.
      restore(true);
    } else restore();
  };
  orb.addEventListener('pointerdown',event=>{
    if(event.button!==0 || !event.isPrimary || drag || document.body.classList.contains('assistant-visible'))return;
    suppressClick=false;
    clearTimeout(visitTimer);
    const box=orb.getBoundingClientRect();
    if(snapAnimations.length) {
      const scale=geometry().scale;stopSnap();
      root.style.left=`${box.left/scale}px`;root.style.top=`${box.top/scale}px`;
    }
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:box.left,top:box.top,moved:false};
    orb.setPointerCapture(event.pointerId);
  });
  orb.addEventListener('pointermove',event=>{
    if(!drag || event.pointerId!==drag.id)return;
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    if(!drag.moved && Math.hypot(dx,dy)<5)return;
    event.preventDefault();
    if(!drag.moved) {
      if(answerVisit || flight) {
        answerVisit?.leave(false);
        flight?.cancel();
        drag.left=drag.x-orb.getBoundingClientRect().width/2;
        drag.top=drag.y-orb.getBoundingClientRect().height/2;
      }
      drag.moved=true;undock();
    }
    const g=geometry();
    drag.position=place(drag.left+dx,drag.top+dy,g);
    const distances=[drag.position.x*g.spanX,(1-drag.position.x)*g.spanX,drag.position.y*g.spanY,(1-drag.position.y)*g.spanY];
    const nearest=Math.min(...distances);
    if(nearest<=32) {
      const edge=edges[distances.indexOf(nearest)],vertical=edge==='left'||edge==='right',b=orb.getBoundingClientRect();
      root.dataset.snapPreview=edge;
      contact.style.width=`${(vertical?3:36)/g.scale}px`;contact.style.height=`${(vertical?36:3)/g.scale}px`;
      contact.style.left=`${(vertical?(edge==='left'?0:innerWidth-3):Math.max(8,Math.min(innerWidth-44,b.left+b.width/2-18)))/g.scale}px`;
      contact.style.top=`${(vertical?Math.max(8,Math.min(innerHeight-44,b.top+b.height/2-18)):(edge==='top'?0:innerHeight-3))/g.scale}px`;
    } else delete root.dataset.snapPreview;
    scheduleNotices();
  });
  orb.addEventListener('pointerup',event=>{if(event.pointerId===drag?.id)finish(true);});
  orb.addEventListener('pointercancel',event=>{if(event.pointerId===drag?.id)finish(false);});
  orb.addEventListener('lostpointercapture',event=>{if(event.pointerId===drag?.id)finish(false);});
  orb.addEventListener('dragstart',event=>event.preventDefault());
  // Capture phase precedes the existing click-to-open handler. A drag never
  // opens the assistant, while mouse clicks and keyboard activation still do.
  orb.addEventListener('click',event=>{
    resetVisit();
    if(suppressClick && event.detail!==0) {event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && drag) {event.preventDefault();event.stopPropagation();finish(false);}
  },true);
  const suspend=()=>{resetVisit();finish(false);if(snapAnimations.length || releaseAnimations.length)restore();};
  window.addEventListener('blur',suspend);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();});
  document.addEventListener('mailai:foreground-changed',event=>{if(event.detail?.visible===false)suspend();});
  window.addEventListener('resize',()=>{finish(false);restore();});
  // A font-scale change updates CSS zoom without a window resize. The button
  // observer adjusts placement only when its rendered size changes.
  let orbResizeFrame = 0;
  new ResizeObserver(() => {
    if (orbResizeFrame || drag) return;
    orbResizeFrame = requestAnimationFrame(() => {
      orbResizeFrame = 0;
      if (!drag) restore();
    });
  }).observe(orb);
  new MutationObserver(()=>{if(!drag)restore();}).observe(document.body,{attributes:true,attributeFilter:['style']});
  new MutationObserver(()=>{if(!drag)restore();}).observe(document.body,{attributes:true,attributeFilter:['data-pet-style','data-pet-stage']});
  reduced.addEventListener('change',()=>{
    if(!reduced.matches)return;
    answerVisit?.leave(false);flight?.cancel();
    if(snapAnimations.length || releaseAnimations.length)restore();
  });
  restore();
})();
