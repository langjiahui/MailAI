/* One vector character shared by the launcher, chat and writing assistant. */
(() => {
  // Borrow real pane geometry, never mailbox content. Saved pane widths,
  // font zoom and narrow layouts therefore share exactly the same silhouette.
  const startup = document.getElementById('app-preloader');
  if (startup) {
    startup.tossCompanion = tossCompanion;
    const frames = [...startup.querySelectorAll('[data-startup-pane]')];
    const sidebar = document.querySelector('.layout > .sidebar');
    const rail = document.querySelector('.layout > #mailbox-rail');
    const sidebarFrame = startup.querySelector('[data-startup-pane="sidebar"]');
    const shortcuts = rail?.querySelector('.rail-shortcuts');
    frames.forEach(frame => {
      const count = frame.dataset.startupPane === 'reading-pane' ? 3 : 5;
      for (let index = 0; index < count; index++) {
        const row = document.createElement('span');
        row.className = 'preloader-skeleton-row';
        row.innerHTML = '<i></i><b></b><em></em>';
        frame.appendChild(row);
      }
    });
    const railMarks = Array.from(shortcuts?.querySelectorAll('button') || [], button => {
      const mark = document.createElement('span');
      mark.className = 'preloader-rail-mark';
      sidebarFrame.append(mark);
      return {button, mark};
    });
    const alignFrames = () => {
      const zoom = Number(getComputedStyle(document.body).zoom) || 1;
      const origin = startup.getBoundingClientRect();
      const railRect = rail?.getBoundingClientRect();
      const compact = !!railRect?.width && getComputedStyle(rail).position !== 'absolute';
      const navigation = compact ? rail : sidebar;
      const navigationRect = compact ? railRect : sidebar?.getBoundingClientRect();
      sidebarFrame.toggleAttribute('data-startup-compact', compact);
      if (compact) {
        const clip = shortcuts.getBoundingClientRect();
        for (const {button, mark} of railMarks) {
          const rect = button.getBoundingClientRect();
          const center = rect.top + rect.height / 2;
          mark.hidden = !rect.height || center < clip.top || center >= clip.bottom;
          mark.style.top = `${(center - railRect.top) / zoom}px`;
        }
      }
      if (document.documentElement.matches('.desktop-native-window,.integrated-workspace')) {
        const railRight = navigationRect?.width && getComputedStyle(navigation).position !== 'fixed'
          ? Math.max(0, (navigationRect.right-origin.left)/zoom) : 0;
        startup.style.setProperty('--startup-rail-right', `${railRight}px`);
        const header = document.querySelector('.topbar')?.getBoundingClientRect();
        if (header?.height) startup.style.setProperty('--startup-header-height', `${header.height/zoom}px`);
        const reading = document.querySelector('.layout > .reading-pane')?.getBoundingClientRect();
        const list = document.querySelector('.layout > .list-pane')?.getBoundingClientRect();
        if (reading?.width && reading.left >= 0 && reading.left < innerWidth && reading.right <= innerWidth+1) {
          startup.style.setProperty('--startup-center', `${(reading.left+reading.width/2-origin.left)/zoom}px`);
          startup.style.setProperty('--startup-reading-left', `${(reading.left-origin.left)/zoom}px`);
        } else {
          startup.style.setProperty('--startup-center', '50%');
          startup.style.setProperty('--startup-reading-left', '0px');
        }
        if (list?.width) startup.style.setProperty('--startup-list-right', `${(list.right-origin.left)/zoom}px`);
        const brand = document.querySelector('.topbar .brand strong')?.getBoundingClientRect();
        const signature = startup.querySelector('.preloader-brand');
        const signatureText = signature?.querySelector('strong')?.getBoundingClientRect();
        if (brand?.width && signatureText?.width) {
          const signatureRect = signature.getBoundingClientRect();
          Object.assign(signature.style, {
            left:`${(signatureRect.left-origin.left+brand.left-signatureText.left)/zoom}px`,
            top:`${(signatureRect.top-origin.top+brand.top-signatureText.top)/zoom}px`,
          });
        }
      }
      frames.forEach(frame => {
        const isNavigation = frame === sidebarFrame;
        const pane = isNavigation ? navigation : document.querySelector(`.layout > .${frame.dataset.startupPane}`);
        const rect = isNavigation ? navigationRect : pane?.getBoundingClientRect();
        frame.hidden = !rect || !rect.width || !rect.height || rect.right <= 0 || rect.left >= innerWidth;
        if (frame.hidden) return;
        Object.assign(frame.style, {
          left:`${(rect.left-origin.left)/zoom}px`, top:`${(rect.top-origin.top)/zoom}px`,
          width:`${rect.width/zoom}px`, height:`${rect.height/zoom}px`,
          borderRadius:getComputedStyle(pane).borderRadius,
        });
      });
    };
    // Responsive panes can slide without changing their measured size. Track
    // the short layout transition too, then stop sampling once it settles.
    let frameRequest = 0, followUntil = 0;
    const followLayout = () => {
      alignFrames();
      frameRequest = performance.now() < followUntil ? requestAnimationFrame(followLayout) : 0;
    };
    const scheduleAlignment = () => {
      followUntil = performance.now() + 500;
      if (!frameRequest) frameRequest = requestAnimationFrame(followLayout);
    };
    const geometry = new ResizeObserver(scheduleAlignment);
    document.querySelectorAll('.layout,.layout > :is(.sidebar,#mailbox-rail,.list-pane,.reading-pane),.topbar').forEach(el => geometry.observe(el));
    if (shortcuts) geometry.observe(shortcuts);
    window.addEventListener('resize', scheduleAlignment);
    const cleanup = new MutationObserver(() => {
      if (startup.isConnected) return;
      geometry.disconnect();
      window.removeEventListener('resize', scheduleAlignment);
      cancelAnimationFrame(frameRequest);
      cleanup.disconnect();
    });
    cleanup.observe(startup.parentNode, {childList:true});
    alignFrames();
  }
  // Travel in viewport coordinates, rotate around the body, and animate the
  // face in the existing rig. All three tracks share the preloader's lifetime.
  function tossCompanion(source,target,duration,animations,lift) {
    const from=source.getBoundingClientRect(), to=target.getBoundingClientRect();
    if(!from.width || !to.width)return;
    const zoom=Number(getComputedStyle(document.body).zoom)||1;
    const dx=(to.left+to.width/2-from.left-from.width/2)/zoom;
    const dy=(to.bottom-from.bottom)/zoom;
    const side=dx<0?-1:1, scale=to.width/from.width;
    const svg=source.querySelector('.mail-companion');
    if (!svg) return;
    const part=name=>svg.querySelector('.companion-'+name);
    const animate=(node,keys)=>animations.push(node.animate(keys,{duration,fill:'both'}));
    const transform=(node,poses)=>animate(node,poses.map(([offset,transform,easing='ease-in-out'])=>({offset,transform,easing})));
    const opacity=(node,poses)=>animate(node,poses.map(([offset,opacity])=>({offset,opacity})));
    const rotate=degrees=>'rotate('+degrees+'deg)';
    const place=(x,y,s)=>'translate3d('+x+'px,'+y+'px,0) scale('+s+')';
    // Continue from the exact shoulder and gaze positions reached while loading.
    const joints=['torso','foot-left','foot-right','arm-left','carry','heading','look'];
    const start=Object.fromEntries(joints.map(name=>[name,getComputedStyle(part(name)).transform]));
    const move=(name,poses)=>transform(part(name),[[0,start[name]||'none'],...poses,[1,'none']]);
    source.classList.add('arriving');
    Object.assign(source.style,{
      left:from.left/zoom+'px',top:from.top/zoom+'px',bottom:'auto',
      width:from.width/zoom+'px',height:from.height/zoom+'px',transform:'none',
    });

    // Leave space for the stars at a saved screen edge. On a high dock the
    // curve peaks near the destination instead of throwing the bird offscreen.
    const inset=(value,low,high)=>Math.max(low,Math.min(high,value))-value;
    const landX=dx+inset(to.left+to.width/2,to.width*.72,innerWidth-to.width*.72)/zoom;
    const landY=dy+inset(to.bottom,to.height*1.48,innerHeight-4)/zoom;
    const rise=Math.min(200,Math.hypot(landX,landY)*.28+50,Math.max(0,Math.min(from.top,to.top)/zoom-12));
    const arc=(Math.sqrt(rise+Math.max(0,-landY))+Math.sqrt(rise+Math.max(0,landY)))**2;
    const contact=.55, ramp=.24, landingScale=scale*1.16;
    const path=[[0,place(0,0,1)]];
    // Feet stay planted through the wind-up. Integrate a short acceleration
    // ramp so both axes start at rest and join the arc without a velocity cut.
    for(let i=0;i<=48;i++) {
      const u=i/48;
      const t=(u<ramp ? u*u/(2*ramp) : u-ramp/2)/(1-ramp/2);
      const travel=t+t*t*(1-t)*.78;
      path.push([lift+(contact-lift)*u,place(landX*travel,landY*t-arc*t*(1-t),
        1+(landingScale-1)*t*t*(3-2*t)),i===48?'ease-out':'linear']);
    }
    path.push([.60,place(landX,landY-11,landingScale),'ease-in'],
      [.645,place(landX,landY,landingScale)],[.82,place(landX,landY,landingScale)],
      [.945,place(dx,dy,scale)],[1,place(dx,dy,scale)]);
    transform(source,path);
    // Contract around the feet, holding the lowest pose for a beat. Keep both
    // axes equal so the face and clothes travel together without distortion.
    move('figure',[[.035,'scale(1)'],[.134,'scale(.905)'],[lift,'scale(.9)'],
      [.223,'scale(1.035)'],[.29,'none'],[.51,'none'],[contact,'scale(.966)'],[.603,'none']]);
    // Push up and forward first. Angular momentum builds after toe-off.
    transform(svg,[[0,rotate(0)],[.22,rotate(0),'cubic-bezier(.30,0,.68,.95)'],
      [contact,rotate(side*733)],[.605,rotate(side*710)],[.65,rotate(side*728)],
      [.7,rotate(side*715)],[.8,rotate(side*720)],[1,rotate(side*720)]]);
    const facing='scaleX('+(-side)+')';
    move('heading',[[.125,facing],[.225,facing],[.365,'none']]);
    move('look',[[.075,'translate('+side*3+'px,-1px)'],[.18,'translate('+side*3+'px,-2px)'],[.32,'none']]);
    move('torso',[[.035,rotate(side*3)],[.137,'translateY(1.5px) '+rotate(-side*8)],
      [lift,'translateY(1.8px) '+rotate(-side*8)],
      [.23,'translateY(-1.5px) '+rotate(side*6)],[.32,'none'],[.48,'none'],
      [contact,'translateY(3px)'],[.6,'none'],[.645,'translateY(1px)'],
      [.69,rotate(5)],[.725,rotate(-7)],[.759,rotate(6)],[.795,rotate(-3)],[.835,'none']]);
    move('head',[[.06,rotate(-side*3)],[lift,'translateY(1px) '+rotate(side*4)],
      [.226,'translateY(-1px) '+rotate(-side*4)],[.31,'none'],[contact,rotate(4)],[.605,rotate(-5)],
      [.67,rotate(5)],[.705,rotate(-9)],[.74,rotate(8)],[.775,rotate(-6)],[.81,rotate(3)],[.86,'none']]);
    move('leaves',[[.15,rotate(side*12)],[.23,rotate(-side*22)],[.48,rotate(-side*8)],[.56,rotate(side*25)],
      [.63,rotate(-side*14)],[.7,rotate(12)],[.745,rotate(-17)],[.78,rotate(14)],[.84,'none']]);
    for(const [foot,angle] of [['foot-left',-18],['foot-right',18]]) {
      move(foot,[[lift,'none'],[.19,'translateY(1px)'],[.26,'translateY(-4px) '+rotate(angle)],
        [.45,'translateY(-4px) '+rotate(angle)],[.53,'none'],[.59,rotate(angle*.5)],[.64,'none']]);
    }
    move('arm-left',[[.052,rotate(6)],[lift,rotate(-21)],[.23,rotate(46)],[.33,rotate(-18)],[.46,rotate(-12)],
      [contact,rotate(46)],[.63,rotate(6)],[.73,rotate(-12)],[.85,rotate(42)],[.945,'none']]);
    move('carry',[[lift,rotate(4)],[.22,rotate(-8)],[.475,rotate(-7)],[.55,rotate(5)],[.62,rotate(-5)],[.68,'none']]);
    opacity(part('shadow'),[[0,.16],[lift,.23],[.2,0],[.5,0],[contact,.22],[.59,.08],[.64,.16],[1,.16]]);

    // The swirls follow the shaking face. Stars orbit independently above it.
    const dizzy=document.createElementNS(svg.namespaceURI,'g');
    dizzy.setAttribute('class','startup-dizzy');
    dizzy.innerHTML=[43,67].map(x=>`<path transform="translate(${x} 54)" d="M0 0c-1-2-4 0-2 2s6 0 5-3-6-4-8 0 2 8 6 7 6-5 4-9" fill="none" stroke="#29536b" stroke-width="1.9" stroke-linecap="round"/>`).join('');
    part('gaze').append(dizzy);
    opacity(dizzy,[[0,0],[.505,0],[.53,1],[.7,1],[.72,0],[1,0]]);
    const stars=document.createElementNS(svg.namespaceURI,'g');
    stars.setAttribute('class','startup-stars');
    stars.innerHTML='<ellipse cx="56" cy="9" rx="33" ry="7" stroke="#eeb75c" stroke-opacity=".7" stroke-width="1.5"/>';
    svg.append(stars);
    opacity(stars,[[0,0],[.52,0],[.565,1],[.69,1],[.75,0],[1,0]]);
    for(let n=0;n<3;n++) {
      const star=document.createElementNS(svg.namespaceURI,'path');
      star.setAttribute('d','M0-8Q1-1 8 0Q1 1 0 8Q-1 1-8 0Q-1-1 0-8Z');
      star.setAttribute('fill',n===1?'#ffdc72':'#ffb844');
      star.setAttribute('stroke','#d68b34');
      star.setAttribute('stroke-width','.8');
      stars.append(star);
      const orbit=[];
      for(let i=0;i<=24;i++) {
        const a=2*Math.PI*(i/24+n/3);
        orbit.push([.52+.23*i/24,place(56+33*Math.cos(a),9+7*Math.sin(a),.9+.28*Math.sin(a)),'linear']);
      }
      transform(star,orbit);
    }
    // Blink into the swirls and reopen from the smile before the hand-off.
    move('eyes',[[.10,'none'],[.142,'scaleY(.23)'],[lift,'scaleY(.23)'],[.195,'none'],
      [.485,'none'],[.52,'scaleY(.15)'],[.92,'scaleY(.15)'],[.963,'none']]);
    opacity(part('eyes'),[[0,1],[.505,1],[.525,0],[.925,0],[.943,1],[1,1]]);
    opacity(part('happy-eyes'),[[0,0],[.7,0],[.72,1],[.925,1],[.943,0],[1,0]]);
    opacity(part('smile'),[[0,1],[.78,1],[.81,0],[.925,0],[.945,1],[1,1]]);
    opacity(part('grin'),[[0,0],[.78,0],[.81,1],[.925,1],[.945,0],[1,0]]);

    // Match a saved hanging/perching pose before revealing the actual button.
    if(target.closest('[data-pet-dock]')) {
      for(const name of ['facing','dock-free','dock-tail','dock-carry']) {
        const style=getComputedStyle(target.querySelector('.companion-'+name));
        part(name).style.transformOrigin=style.transformOrigin;
        transform(part(name),[[0,'none'],[.815,'none'],[.945,style.transform],[1,style.transform]]);
      }
      for(const name of ['edge-grip','rest-wing']) {
        const end=getComputedStyle(target.querySelector('.companion-'+name)).opacity;
        opacity(part(name),[[0,name==='edge-grip'?0:1],[.87,name==='edge-grip'?0:1],[.945,end],[1,end]]);
      }
    }
    opacity(source,[[0,1],[.975,1],[1,0]]);
    opacity(target,[[0,0],[.945,0],[.975,1],[1,1]]);
    startup.classList.add('handoff-active');
  }
  // Mirrored local rigs keep the shoulder fixed while distal feathers and panels lag.
  const featherWing = side => `<g transform="${side === 'right' ? 'translate(112 0) scale(-1 1)' : ''}"><g class="pet-reward-motion pet-wing-${side}">
    <path d="M34 62C23 52 10 44 9 49c-2 12 11 24 27 26Z" fill="url(#pet-messenger-feather)"/>
    <g class="pet-reward-motion pet-feather-fan">
      <path d="M34 70C22 63 2 63-1 68c-3 9 18 15 37 8Z" fill="url(#pet-messenger-feather)"/>
      <path d="M33 66C20 55-9 45-10 52c-2 13 24 24 46 23Z" fill="url(#pet-messenger-feather)"/>
      <path d="M34 62C25 47-10 26-14 34c-5 13 24 35 48 37Z" fill="url(#pet-messenger-feather)"/>
      <path d="M30 64Q10 53 1 43" stroke="#FFFDF1" stroke-width="1.1" opacity=".7"/>
    </g>
    <path d="M32 62q-10-6-11-1 1 7 13 10Z" fill="var(--pet-body)"/><path d="M32 62q-10-6-11-1 1 7 13 10Z" fill="url(#pet-feather-light)"/>
  </g></g>`;
  // The existing back-slot reward becomes a continuous cape. Joint names stay
  // stable so owned pieces, shoulder anchors and bounded motion keep working.
  const mechWing = side => `<g transform="${side === 'right' ? 'translate(112 0) scale(-1 1)' : ''}"><g class="pet-reward-motion pet-mech-${side}">
    <path d="M36 64Q26 60 22 68l12 10Z" fill="#344968" stroke="#C4AB78" stroke-width=".6"/>
    <g class="pet-reward-motion pet-mech-panel">
      <g class="pet-reward-motion pet-mech-feather pet-mech-feather-upper"><path class="pet-star-feather" d="M30 64C17 68 13 82 10 99l15-5 10 11 10-29Z" fill="#344968"/><path d="M29 67C20 72 18 86 14 95l12-5 8 10 8-23" fill="none" stroke="#C4AB78" stroke-width="1" stroke-linejoin="round"/></g>
      <g class="pet-reward-motion pet-mech-feather pet-mech-feather-middle"><path d="M30 69Q19 82 18 92l10-5 7 10 7-19Z" fill="url(#pet-glass)" opacity=".25"/></g>
      <g class="pet-reward-motion pet-mech-feather pet-mech-feather-lower"><path d="m23 81 1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1Z" fill="#E9D9AE"/><path class="pet-reward-motion pet-mech-charge" d="M19 92q8-4 15 6" pathLength="100" fill="none" stroke="#E6E9D9" stroke-width=".65" opacity=".6"/></g>
    </g>
    <g class="pet-star-fin companion-ranger-only"><path d="M32 65C17 68 13 84 10 99l16-6 10 11 8-29Z" fill="#344968" stroke="#C4AB78" stroke-width=".7"/><path d="M27 72q-7 11-10 21l10-5 8 10" fill="none" stroke="#A6C4D7" stroke-width="1.2" opacity=".6"/></g>
    <path d="M32 64q-8-3-11 2 2 7 12 9Z" fill="url(#pet-pearl)" stroke="#B7CEDD" stroke-width=".45"/>
    <circle cx="27" cy="68" r="2.5" fill="#344968" stroke="#C4AB78" stroke-width=".85"/><circle class="pet-reward-motion pet-mech-led" cx="27" cy="68" r="1.1" fill="#F2FCFF"/>
  </g></g>`;
  // Both halves share the same dash timeline. The rear half sits behind the body.
  const orbit = rear => `<g class="growth-orbit pet-orbit-${rear ? 'rear' : 'front'}"><g transform="rotate(-22 56 65)">
    <ellipse class="pet-orbit-track" cx="56" cy="65" rx="50" ry="20" stroke="#719fba" stroke-width=".8" opacity=".46"/>
    <ellipse class="pet-reward-motion pet-orbit-stream pet-orbit-halo" cx="56" cy="65" rx="50" ry="20" pathLength="100" stroke="#a2d6df" stroke-width="4" stroke-opacity=".24"/>
    <ellipse class="pet-reward-motion pet-orbit-stream" cx="56" cy="65" rx="50" ry="20" pathLength="100" stroke="#8dbfd6" stroke-width="1.2"/>
    <ellipse class="pet-reward-motion pet-orbit-stream pet-orbit-satellite" cx="56" cy="65" rx="50" ry="20" pathLength="100" stroke="#eac984" stroke-width="3"/>
  </g></g>`;
  // Shared, static paint servers: no textures, blur filters or render loop.
  const paints = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  paints.setAttribute('aria-hidden', 'true');
  paints.setAttribute('width', '0'); paints.setAttribute('height', '0');
  paints.id = 'companion-creature-paints';
  paints.style.cssText = 'position:absolute;pointer-events:none;overflow:hidden';
  paints.innerHTML = `<defs>
    <radialGradient id="pet-ivory" cx="36%" cy="32%" r="74%"><stop stop-color="#FFFEFB"/><stop offset=".48" stop-color="#FFFCF5"/><stop offset=".76" stop-color="#EDF1EF"/><stop offset="1" stop-color="#BBD1E1"/></radialGradient>
    <linearGradient id="pet-coat" x1="0" y1="0" x2=".12" y2="1"><stop stop-color="#FFFEFB"/><stop offset=".45" stop-color="#FFFCF5"/><stop offset=".65" stop-color="#FFFCF5" stop-opacity=".98"/><stop offset=".83" stop-color="#F1F6F8" stop-opacity=".55"/><stop offset="1" stop-color="#EDF6FC" stop-opacity=".18"/></linearGradient>
    <radialGradient id="pet-volume" cx="37%" cy="30%" r="72%"><stop stop-color="#FFFFFF" stop-opacity=".3"/><stop offset=".45" stop-color="#FFFFFF" stop-opacity="0"/><stop offset=".72" stop-color="#96AABE" stop-opacity=".06"/><stop offset=".88" stop-color="#728DA7" stop-opacity=".14"/><stop offset="1" stop-color="#557D9C" stop-opacity=".26"/></radialGradient>
    <radialGradient id="pet-blue" cx="32%" cy="20%" r="85%"><stop stop-color="#D8EEFF"/><stop offset=".46" stop-color="#AED6FA"/><stop offset=".8" stop-color="#8AB8E4"/><stop offset="1" stop-color="#739BCB"/></radialGradient>
    <radialGradient id="pet-feather-light" cx="30%" cy="15%" r="88%"><stop stop-color="#FFFFFF" stop-opacity=".62"/><stop offset=".4" stop-color="#FFFFFF" stop-opacity=".08"/><stop offset=".7" stop-color="#5D91C0" stop-opacity=".12"/><stop offset="1" stop-color="#467BAB" stop-opacity=".34"/></radialGradient>
    <linearGradient id="pet-gold" x1="0" y1="1" x2=".7" y2="0"><stop stop-color="#9FCBF0"/><stop offset=".42" stop-color="#BDDFF4"/><stop offset=".78" stop-color="#FFF1CE"/><stop offset="1" stop-color="#F5D18D"/></linearGradient>
    <linearGradient id="pet-starlight" x1=".7" y1="1" x2=".1" y2="0"><stop stop-color="#E3F3FF"/><stop offset=".44" stop-color="#BBDDF9"/><stop offset=".8" stop-color="#ABC3F4"/><stop offset="1" stop-color="#AAA5E3"/></linearGradient>
    <radialGradient id="pet-peng-feather" cx="70%" cy="80%" r="87%"><stop stop-color="#FFFEF7"/><stop offset=".42" stop-color="#F6F6F5"/><stop offset=".68" stop-color="#C4DCF7"/><stop offset="1" stop-color="#B4ADEB"/></radialGradient>
    <radialGradient id="pet-glint"><stop stop-color="#FFFFFF" stop-opacity=".24"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>
    <linearGradient id="pet-messenger-feather" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#F8DCA3"/><stop offset=".22" stop-color="#FFF7DC"/><stop offset=".55" stop-color="#D6EBF8"/><stop offset="1" stop-color="#97BCDF"/></linearGradient><linearGradient id="pet-aurora-silk" x1="0" y1="0" x2="1" y2=".3"><stop stop-color="#58bbaa" stop-opacity=".25"/><stop offset=".28" stop-color="#75cdb6"/><stop offset=".62" stop-color="#99b7e8"/><stop offset="1" stop-color="#b391d9" stop-opacity=".44"/></linearGradient><radialGradient id="pet-berry-jam" cx="30%" cy="20%" r="90%"><stop stop-color="#FFD2D7"/><stop offset=".5" stop-color="#E7A1B0"/><stop offset="1" stop-color="#C97991"/></radialGradient><radialGradient id="pet-pearl" cx="30%" cy="20%" r="90%"><stop stop-color="#FFFEF6"/><stop offset=".48" stop-color="#E3EEF8"/><stop offset="1" stop-color="#9BBEDC"/></radialGradient>
    <linearGradient id="pet-metal" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#EDF7FE"/><stop offset=".5" stop-color="#C4DCEE"/><stop offset="1" stop-color="#9EB6D4"/></linearGradient>
    <radialGradient id="pet-joint" cx="30%" cy="20%" r="80%"><stop stop-color="#A4C6DB"/><stop offset="1" stop-color="#6B8FAC"/></radialGradient>
    <linearGradient id="pet-glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#C2E7FA"/><stop offset=".55" stop-color="#99C3E5"/><stop offset="1" stop-color="#879FCB"/></linearGradient>
    <linearGradient id="pet-visor-lens" x1="0" y1="0" x2=".25" y2="1"><stop stop-color="#AFDDEE" stop-opacity=".26"/><stop offset=".5" stop-color="#D5F0F7" stop-opacity=".06"/><stop offset="1" stop-color="#99C6DC" stop-opacity=".2"/></linearGradient>
    <linearGradient id="pet-satchel" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#FBE8BE"/><stop offset=".6" stop-color="#E7C994"/><stop offset="1" stop-color="#CEAE79"/></linearGradient>
    <linearGradient id="pet-peach" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FFD3AC"/><stop offset="1" stop-color="#EC9D79"/></linearGradient>
    <linearGradient id="pet-eye" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#183F54"/><stop offset="1" stop-color="#346C80"/></linearGradient>
    <radialGradient id="pet-blush"><stop stop-color="#FFC7B6" stop-opacity=".8"/><stop offset=".65" stop-color="#FFD0BF" stop-opacity=".65"/><stop offset="1" stop-color="#FFD0BF" stop-opacity="0"/></radialGradient>
    <radialGradient id="pet-ground"><stop stop-color="#63869E"/><stop offset=".55" stop-color="#63869E" stop-opacity=".45"/><stop offset="1" stop-color="#63869E" stop-opacity="0"/></radialGradient>
    <linearGradient id="pet-tide-tip" x1="0" y1="0" x2=".8" y2="1"><stop stop-color="#7494ba"/><stop offset=".42" stop-color="#99d4ce"/><stop offset=".77" stop-color="#e2ecdf"/><stop offset="1" stop-color="#b8c8df"/></linearGradient>
    <linearGradient id="pet-wax" x2=".7" y2="1"><stop stop-color="#edbd89"/><stop offset=".42" stop-color="#cb795f"/><stop offset="1" stop-color="#914c4a"/></linearGradient>
    <linearGradient id="pet-collar" x2="0" y2="1"><stop stop-color="#fff7de"/><stop offset=".57" stop-color="#e4f0e9"/><stop offset="1" stop-color="#a3c9cb"/></linearGradient>
    <linearGradient id="pet-letter" x1="0" y1="0" x2=".3" y2="1"><stop stop-color="#FFFCF0"/><stop offset="1" stop-color="#F3E7C9"/></linearGradient>
    <radialGradient id="pet-mannequin-fade" cx="50%" cy="50%" r="50%"><stop offset=".42" stop-color="#fff"/><stop offset=".78" stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <mask id="pet-mannequin-mask" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#pet-mannequin-fade)"/></mask>
  </defs>`;
  document.body.appendChild(paints);
  const babyWing = `<path d="M25 59C17 60 10 72 12 79q2 4 6-1-1 7 5 3 8-5 9-15 0-8-7-7Z" fill="var(--pet-body)"/><path d="M25 59C17 60 10 72 12 79q2 4 6-1-1 7 5 3 8-5 9-15 0-8-7-7Z" fill="url(#pet-feather-light)"/>`;
  // Rounded, overlapping feathers stay readable at toolbar scale. The wing rig
  // sits behind the body, so the small front flipper can keep holding the letter.
  const naturalFlightWing = route => {
    const fill = route === 'nature' ? 'pet-blue' : 'pet-peng-feather';
    const feathers = ['M35 70C23 65 3 63 3 70c1 10 17 12 33 7Z', 'M35 65C20 58-5 49-4 58c2 13 20 20 40 17Z', 'M35 60C20 49-9 36-8 45c2 14 21 26 44 27Z', 'M36 58C26 44-3 24-7 30c-6 10 15 29 40 38Z'];
    return feathers.map(d=>`<path d="${d}" fill="url(#${fill})"/>${route === 'nature' ? `<path class="evolution-gold" d="${d}" fill="url(#pet-gold)"/>` : ''}<path d="${d}" fill="url(#pet-feather-light)" opacity=".35"/>`).join('');
  };
  // Fins grow from a soft paddle into a lateral feather fan, with a broad root
  // buried in the body. Each silhouette keeps the same shoulder/contact point.
  const fishFinSurface = (d,fill='var(--pet-body)') => `<path d="${d}" fill="${fill}"/><path d="${d}" fill="url(#pet-feather-light)"/>`;
  const fishFlipper = [
    ['baby','M31 63C25 60 17 66 16 73c-1 4 3 8 7 8 7 0 12-10 8-18Z'],
    ['growing','M31 63C25 60 20 63 17 67c-4 5-5 12 0 15 5 3 12-1 15-7 2-4 2-9-1-12Z'],
    ['flowing','M31 63C25 60 20 63 17 68c-4 6-6 13-2 17 5 5 13-1 17-8 3-5 3-10-1-14Z'],
    ['feather','M31 63C24 60 19 65 17 70c-3 5-6 13-3 16 2 2 4 0 6-2 0 4 3 4 6 1 6-5 11-16 5-22Z'],
  ].map(([phase,d])=>`<g class="evolution-flipper-${phase}">${fishFinSurface(d)}</g>`).join('');
  const fishFlightWing = `<g class="evolution-peng-bud">${fishFinSurface('M36 65C23 61 1 45-4 51c-5 9 11 23 28 25l13 0Z','url(#pet-peng-feather)')}${fishFinSurface('M36 72C23 68 5 61 4 68c-1 9 14 15 33 11Z','url(#pet-peng-feather)')}</g><g class="evolution-peng-fan">${[
    ['base','M36 70C24 68 10 64 9 70c-1 8 14 13 28 8Z'],
    ['middle','M36 65C22 60 3 50 0 56c-3 11 16 22 37 19Z'],
    ['outer','M36 61C24 53 2 33-5 39c-7 10 14 29 41 33Z'],
    ['tip','M36 59C24 47-2 25-10 31c-8 12 17 30 46 37Z'],
  ].map(([layer,d])=>`<g class="evolution-peng-${layer}">${fishFinSurface(d,layer==='tip'?'url(#pet-tide-tip)':'url(#pet-peng-feather)')}</g>`).join('')}</g>`;
  const creatureFlightWing = side => `<g class="companion-flight-${side}"><g transform="${side === 'right' ? 'translate(112 0) scale(-1 1)' : ''}"><g class="companion-nature-only"><g class="evolution-wing-grown">${naturalFlightWing('nature')}</g></g><g class="companion-ranger-only"><g class="evolution-peng-wing">${fishFlightWing}</g></g></g></g>`;
  const outfitArt = (item, box, paths) => `<g data-outfit-piece="${item}" data-thumbnail-box="${box}" fill="none" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`;
  const bagStrap = (edge, band, width) => {
    const path = 'M88 65C82 71 72 74 61 77S43 81 34 85';
    return `<g class="pet-bag-strap" fill="none" stroke-linecap="round">
      <path d="${path}" stroke="${edge}" stroke-width="${width}"/>
      <path d="${path}" stroke="${band}" stroke-width="${width - 1.2}"/>
    </g>`;
  };
  const art = `<svg class="mail-companion" viewBox="0 0 112 112" fill="none" aria-hidden="true">
    <ellipse class="companion-shadow" cx="56" cy="102" rx="30" ry="4.5" fill="url(#pet-ground)" opacity=".16"/>
    ${orbit(true)}
    <g class="growth-aura" fill="none" stroke-linecap="round">
      <path class="pet-reward-motion pet-aurora-ripple" d="M3 72C4 40 21 14 43 16c18 2 23 15 39 13 11-1 18-6 24-18-1 21-12 28-25 29-17 1-24-16-42-16S10 49 3 72Z" fill="url(#pet-aurora-silk)"/>
      <path class="pet-reward-motion pet-aurora-ribbon" d="M5 64c7-24 20-43 36-43 15 0 23 16 40 16 10 0 19-6 23-15" stroke="url(#pet-aurora-silk)" stroke-width="2.3"/>
      <path d="M12 43c10-15 17-18 25-18m57 12q8-4 12-11" stroke="#82b9b5" stroke-width=".8" opacity=".6"/>
    </g>
    <g class="companion-figure">
      <g class="companion-facing">
      <g class="companion-foot-left companion-nature-only" fill="url(#pet-peach)"><ellipse cx="40" cy="98" rx="2.2" ry="3"/><ellipse cx="43.5" cy="98.5" rx="2.3" ry="3"/><ellipse cx="46.5" cy="98" rx="2" ry="2.6"/></g>
      <g class="companion-foot-right companion-nature-only" fill="url(#pet-peach)"><ellipse cx="66" cy="98" rx="2.1" ry="2.7"/><ellipse cx="69.5" cy="98.5" rx="2.3" ry="3"/><ellipse cx="73" cy="98" rx="2.1" ry="3"/></g>
      <g class="companion-torso">
        <g class="companion-dock-tail"><g class="companion-heading"><g class="companion-tail">
          <g class="companion-nature-only">
            <g class="evolution-tail-bud"><path d="M77 88c10-4 20-14 26-12 4 3-4 11-12 14 7-1 12-2 12 1-2 6-18 8-26 3Z" fill="var(--pet-body)"/><path d="M77 88c10-4 20-14 26-12 4 3-4 11-12 14 7-1 12-2 12 1-2 6-18 8-26 3Z" fill="url(#pet-feather-light)"/></g>
            <g class="evolution-tail-long"><path d="M75 91C90 96 101 94 109 88c10-8 11 0 4 6-11 7-26 6-38 1Z" fill="url(#pet-gold)"/><path d="M74 90C89 91 97 86 104 77c7-11 13-6 7 4-8 14-23 17-37 13Z" fill="url(#pet-gold)"/><path d="M75 90C86 86 90 77 94 69c5-10 11-7 8 3-5 16-17 23-27 22Z" fill="url(#pet-gold)"/></g>
            <path class="evolution-tail-curl" d="M78 93c20 2 29-7 30-17 1-9-5-12-7-8-2 4 4 6 4 2 3 6-5 8-7 2-3-9 7-14 13-7 10 14-5 35-33 30Z" fill="url(#pet-gold)"/>
          </g>
          <g class="companion-ranger-only"><g class="evolution-fish-tail">
            <g class="evolution-fish-young"><path d="M76 79C86 78 91 87 99 81c-5-4-5-13-1-14 4-1 6 6 5 10 5-7 11-8 11-4 0 7-6 12-12 11-5 10-15 13-26 8Z" fill="var(--pet-body)"/><path d="M76 79C86 78 91 87 99 81c-5-4-5-13-1-14 4-1 6 6 5 10 5-7 11-8 11-4 0 7-6 12-12 11-5 10-15 13-26 8Z" fill="url(#pet-feather-light)"/></g>
            <g class="evolution-fish-mature"><path d="M76 79C86 78 91 87 99 80c-6-6-5-16-1-17 6-1 8 9 6 14 7-9 16-12 16-6 0 10-8 16-16 14-6 11-17 13-28 7Z" fill="var(--pet-body)"/><path d="M76 79C86 78 91 87 99 80c-6-6-5-16-1-17 6-1 8 9 6 14 7-9 16-12 16-6 0 10-8 16-16 14-6 11-17 13-28 7Z" fill="url(#pet-feather-light)"/></g>
          </g></g>
          <g class="growth-star-tail" stroke-linejoin="round">
            <g class="companion-nature-only">
              <path d="M77 88c17-3 30 12 44 7l-6 8c-18 0-23-12-38-11Zm0 0c17 1 24-16 38-13l-2 7c-12-2-20 14-35 11Z" fill="#40537d" stroke="#d1b178" stroke-width="1.2"/>
            </g>
            <g class="companion-ranger-only">
              <path d="M79 84q15 2 22-7-1-14 8-20 4 7 3 17 4-5 10-7 1 14-11 20-11 10-32 7Z" fill="#4c6c93" stroke="#e3c48a" stroke-width="1.5"/>
              <path d="M95 88q10-3 13-11l.5-12m0 14 9-7" fill="none" stroke="#b2dadf" stroke-width="1.7" stroke-linecap="round"/>
            </g>
          </g>
        </g>
        </g></g>
        ${creatureFlightWing('left')}${creatureFlightWing('right')}
        ${outfitArt('leaf_cape','0 46 112 58',`
          ${[false,true].map(mirror=>`<g transform="${mirror?'translate(112 0) scale(-1 1)':''}"><g class="pet-reward-motion pet-leaf-drape">
            <path d="M41 63C28 47 14 49 4 55c7 17 14 25 28 26-9 2-16 7-21 17 15 0 27-7 31-17Z" fill="#81966c" stroke="#4c654d" stroke-width="1.15"/>
            <path d="M36 74C25 63 18 59 7 56c11 0 24 2 32 11Z" fill="#c4c88a"/>
            <path d="M37 70Q21 66 8 57m23 12-5-11m-3 8-8 1m22 15Q21 86 14 96m14-11-2 6" stroke="#e2d3a2" stroke-width=".95"/>
          </g></g>`).join('')}
        `)}
        <g class="growth-wings">${featherWing('left')}${featherWing('right')}</g>
        <g class="growth-mech-wings">
          <g class="pet-star-mantle" stroke-linejoin="round">
            <path class="companion-nature-only" d="M33 61Q20 66 12 81L3 94l13-2-4 12 16-8 8 5 11-29Zm46 0q13 5 21 20l9 13-13-2 4 12-16-8-8 5-11-29Z" fill="#39496f" stroke="#e3c48a" stroke-width="1.8"/>
            <path class="companion-ranger-only" d="M34 60Q15 66 3 79l10 2-9 13q21 0 34-14l8-11Zm44 0q19 6 31 19l-10 2 9 13q-21 0-34-14l-8-11Z" fill="#39496f" stroke="#e3c48a" stroke-width="1.8"/>
          </g>
          ${mechWing('left')}${mechWing('right')}
        </g>
          <g class="growth-body">
            <g class="companion-nature-only">
              <path d="M16 65C16 42 33 25 55 25c25 0 41 17 41 40 0 22-17 33-41 33-25 0-39-12-39-33Z"/>
              <path class="companion-face" d="M16 65C16 42 33 25 55 25c25 0 41 17 41 40 0 22-17 33-41 33-25 0-39-12-39-33Z" fill="url(#pet-coat)"/>
              <path d="M16 65C16 42 33 25 55 25c25 0 41 17 41 40 0 22-17 33-41 33-25 0-39-12-39-33Z" fill="url(#pet-volume)"/>
            </g>
            <g class="companion-ranger-only evolution-fish-body">
              <path d="M18 65C18 42 34 27 54 27c23-1 37 17 37 39 0 19-10 31-35 31-25 0-39-10-38-32Z"/>
              <path d="M18 65C18 42 34 27 54 27c23-1 37 17 37 39 0 19-10 31-35 31-25 0-39-10-38-32Z" fill="url(#pet-feather-light)"/>
              <path class="ranger-face" d="M18 65C19 47 29 35 46 35c20-1 32 14 35 32 2 13-1 21-6 25-6 4-12 5-19 5-25 0-39-10-38-32Z" fill="url(#pet-ivory)"/>
            </g>
          </g>
          <g class="companion-nature-only">
            <path d="M31 69q8 2 12-2 5 6 12 4 7 2 13-4 6 4 12 1-1 8-9 11l1-5q-6 7-15 9l1-4q-9 2-16-5l1 4q-8-2-12-9Z" fill="url(#pet-collar)"/>
            <path d="M36 71q5 4 9 3m5 2q4 2 8 0m6-2q4 0 8-3" stroke="#fffcf0" stroke-width="1.2" stroke-linecap="round"/>
          </g>
          <g class="companion-ranger-only" fill="none" stroke="var(--pet-outline)" stroke-width="1.5" stroke-linecap="round" opacity=".66">
            <path d="M26 62q3 1 5-1m-4 5q3 1 5-1m45-3q3 2 6 0m-6 4q2 2 5 1"/>
          </g>
          <ellipse class="pet-reward-motion pet-palette-shine" cx="46" cy="41" rx="19" ry="12" fill="url(#pet-glint)"/>
          <g class="companion-leaves companion-nature-only evolution-crest">
            <g class="evolution-crest-one"><path d="M58 25C60 18 66 12 72 13c5 2-5 11-14 12Z" fill="var(--pet-body)"/><path d="M58 25C60 18 66 12 72 13c5 2-5 11-14 12Z" fill="url(#pet-feather-light)"/></g>
            <path class="evolution-crest-two" d="M60 25C64 16 76 11 79 15c1 6-11 12-19 10Z" fill="url(#pet-gold)"/>
            <g class="evolution-crest-three"><path d="M61 26C70 21 80 15 84 20c3 6-10 12-23 6Z" fill="var(--pet-body)"/><path d="M61 26C70 21 80 15 84 20c3 6-10 12-23 6Z" fill="url(#pet-feather-light)"/></g>
            <g class="evolution-crown-plumes">
              <path d="M54 28C53 20 58 7 72 3c4-1 7-1 8 0-8 1-9 7-12 12-3 5-9 9-14 13Z" fill="url(#pet-blue)"/>
              <path d="M59 22q5-13 14-17" fill="none" stroke="url(#pet-gold)" stroke-width="2" stroke-linecap="round"/>
            </g>
          </g>
          <g class="companion-ranger-only evolution-fish-fin">
            ${fishFinSurface('M60 32C62 27 68 19 74 21q-3 5-2 13Z')}
            <g class="evolution-sail">${fishFinSurface('M58 31C59 25 64 15 74 13c-2 4-4 8-2 12 2 3 4 6 3 9Z')}</g>
            <g class="evolution-sky-fin">
              <path d="M54 30C57 20 68 7 84 7c-6 3-9 9-10 15-1 5 0 9 2 13Z" fill="url(#pet-peng-feather)"/>
              <path d="M61 27q7-12 16-16m-8 18 3-9" fill="none" stroke="#d8eee9" stroke-width="1.5" stroke-linecap="round"/>
            </g>
          </g>
          <path class="companion-ranger-only evolution-star-mark" d="m55 32 1.2 3.5L60 37l-3.8 1.2L55 42l-1.2-3.8L50 37l3.8-1.5Z" fill="url(#pet-gold)"/>
          <g class="evolution-hat-plumes">
            <g class="companion-nature-only">
              <path d="M73 28C82 22 92 17 95 22c2 5-9 11-22 9Z" fill="url(#pet-blue)"/>
              <path class="evolution-gold" d="M74 31C84 27 93 25 94 29c1 4-10 7-21 5Z" fill="url(#pet-gold)"/>
              <path d="M76 27q9-5 15-5" fill="none" stroke="url(#pet-gold)" stroke-width="1.35" stroke-linecap="round"/>
            </g>
            <g class="companion-ranger-only">
              <path d="M71 31C80 24 90 20 93 25c-4 3-7 7-9 10-4 1-9-1-13-4Z" fill="url(#pet-peng-feather)"/>
              <path d="M75 29q8-5 14-4" fill="none" stroke="#d8eee9" stroke-width="1.25" stroke-linecap="round"/>
            </g>
          </g>
          <g class="growth-cap">
            <path d="M25 30C20 23 24 17 34 14q16-6 33-2 13 3 14 13l-5 6q-26 6-51-1Z" fill="var(--pet-cloth)" stroke="var(--pet-cloth-edge)" stroke-width="1.3"/>
            <path d="M26 23q7-10 24-10 13-1 22 3" fill="none" stroke="#b4cbd2" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M25 27q26 6 54-2l-2 7q-26 7-51 0Z" fill="var(--pet-cloth-edge)"/>
            <path d="M25 30q25 6 52-2" fill="none" stroke="#e9bc71" stroke-width="2.5"/>
            <path d="M24 31q15 4 35 3-11 9-32 9-15 0-18-4-1-3 15-8Z" fill="var(--pet-cloth-edge)" stroke="#273e53" stroke-width="1"/>
            <path d="M12 39q12 5 32 0" fill="none" stroke="#eed297" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M45 17q7-2 14 0l-1 9-6 3-6-3Z" fill="#d5aa69" stroke="#ffebbe" stroke-width="1"/>
            <path class="pet-reward-motion pet-cap-shine" d="M47.5 19h9v5.6h-9Z" fill="#fff2d5"/><path d="m48 19.5 4 3 4-3" fill="none" stroke="#846846" stroke-width="1"/>
          </g>
          <g class="growth-star-crest" stroke-linejoin="round">
            <path d="M24 20q13 6 23 8l8-6 8 6q12-3 24-11l-7 18-14 2-11 6-12-6-13-1Z" fill="#354368" stroke="#f1cd83" stroke-width="1.6"/>
            <path d="m28 24 8 7 10 2m18 0 12-4 6-7" fill="none" stroke="#a6cce7" stroke-width="1.8"/>
            <path d="m55 5 5.3 14.7L73 25l-12.8 5.6L55 44l-5.4-13.4L37 25l12.8-5.3Z" fill="#f3c26d" stroke="#5d4c63" stroke-width="1.2"/>
            <path d="m55 9 3.8 13L69 25l-10.2 3.8L55 40l-3.8-11.2L41 25l10.2-3Z" fill="#fff0be"/>
            <path class="pet-reward-motion pet-cap-shine" d="m55 16 4 9-4 9-4-9Z" fill="#6c95c5" stroke="#fff5d6" stroke-width="1"/>
          </g>
          ${outfitArt('linen_beret','18 9 75 36',`
            <path d="M26 30c-5-9 5-16 22-18 18-2 32 2 35 12 2 8-9 11-25 11-14 0-25-1-32-5Z" fill="#c38e6d" stroke="#785741" stroke-width="1.25"/>
            <path d="M26 29q9 5 32 4 15 0 24-5l-4 6q-23 7-50 1Z" fill="#97674e" stroke="#785741" stroke-width=".8"/>
            <path d="M30 23q8-8 23-8m-1-3 2-2 3 1m-24 22q15 4 32 1" stroke="#f2c9a0" stroke-width="1.2"/>
            <path class="pet-reward-motion pet-trim-glint" d="M70 27q1-7 8-7-1 6-8 7Z" fill="#f3d992" stroke="#886845" stroke-width=".65"/>
          `)}
        <g class="companion-look"><g class="companion-head">
          <g class="companion-gaze">
            <g class="companion-eyes" fill="url(#pet-eye)">
              <path d="M38.8 54q0-5.5 4.5-5.7 4.2.1 4 5.7-.2 5.2-4.2 5.2-4.3 0-4.3-5.2Zm24 0q0-5.5 4.3-5.7 4.4.1 4.2 5.7-.2 5.2-4.3 5.2-4.2 0-4.2-5.2Z"/>
              <path d="M41 56q2 2.6 4.5-.2m19.5.2q2.1 2.6 4.5-.2" fill="none" stroke="#83c9c3" stroke-width="1.15" stroke-linecap="round"/>
              <g fill="#fffdf4"><ellipse cx="41.8" cy="51.5" rx="1.35" ry="1.55"/><ellipse cx="65.8" cy="51.5" rx="1.35" ry="1.55"/></g>
            </g>
            <g class="companion-happy-eyes" stroke="#2B5365" stroke-width="1.8" stroke-linecap="round"><path d="M39 55q4-5 8 0m16 0q4-5 8 0"/></g>
            <g class="companion-smile"><g class="companion-nature-only"><path d="M50.5 59q4.5-4 9 0-1 6-4.5 6t-4.5-6Z" fill="url(#pet-peach)"/><path d="M51.5 59.5q3.5 2 7 0" stroke="#E19B75" stroke-width=".6"/></g><path class="companion-ranger-only" d="M50 60q5 4 10 0-1 5-5 5t-5-5Z" fill="#C46F58" stroke="none"/></g>
            <g class="companion-grin"><path d="M50 60q5 2 10 0-1 7-5 7t-5-7Z" fill="#B87766"/><path d="M52 64.5q3-2 6 0-3 4-6 0" fill="#F3B698"/><path class="companion-nature-only" d="M50 59q5-3 10 0-5 3-10 0Z" fill="url(#pet-peach)"/></g>
            <ellipse class="companion-cheek" cx="35" cy="63" rx="5" ry="3.5" fill="url(#pet-blush)"/><ellipse class="companion-cheek" cx="76" cy="63" rx="5" ry="3.5" fill="url(#pet-blush)"/>
          </g>
          <g class="growth-visor" stroke-linecap="round" stroke-linejoin="round">
            <path d="M24 50q4-2 9-1v6q-5 0-8 2Z M75 49q5-1 9 1l-1 7q-4-2-8-2Z" fill="var(--pet-cloth-edge)"/>
            <path d="M25 51q4-1 7-1M77 50l6 1" fill="none" stroke="#F9F6E9" stroke-width=".65" opacity=".8"/>
            <path d="M50 49q4-5 8 0" fill="none" stroke="#AABCC6" stroke-width="3"/>
            <path d="M50 48.7q4-4 8 0" fill="none" stroke="#F1DFB9" stroke-width="1.8"/>
            ${[0,24].map(x => `<g transform="translate(${x} 0)">
              <path d="M35 44q7-2 13 1 5 2 3 9-2 7-9 7t-10-7q-2-7 3-10Z" fill="url(#pet-visor-lens)" stroke="var(--pet-goggle-rim,#8eaebe)" stroke-width="3.05"/>
              <path d="M35 44q7-2 13 1 5 2 3 9-2 7-9 7t-10-7q-2-7 3-10Z" fill="none" stroke="url(#pet-pearl)" stroke-width="1.6"/>
              <path d="M34 45q6-3 14 1" fill="none" stroke="#FFF7DF" stroke-width=".95"/>
              <path d="M34 55q1 4 5 5" fill="none" stroke="#DFEFF5" stroke-width=".65"/>
              <path d="m35 48 1.6 3" fill="none" stroke="#FFFFFF" stroke-width="1.25" opacity=".65"/>
            </g>`).join('')}
            <path d="M30 49v5M78 49v5" fill="none" stroke="#D8B783" stroke-width="2"/>
            <circle cx="30" cy="50.5" r=".65" fill="#FFF7DF"/><circle cx="78" cy="50.5" r=".65" fill="#FFF7DF"/>
            <path class="pet-reward-motion pet-visor-scan" d="m36 46 2 4m22-4 2 4" fill="none" stroke="#FFFFFF" stroke-width="1.2"/>
          </g>
          ${outfitArt('bronze_frames','23 39 65 28',`
            <path d="M29 48l5 2m41 0 5-2M51 51q4-3 8 0" stroke="#775840" stroke-width="1.45"/>
            <circle cx="43" cy="54" r="8.3" fill="#fff0cf" fill-opacity=".13" stroke="#775840" stroke-width="1.65"/>
            <circle cx="67" cy="54" r="8.3" fill="#fff0cf" fill-opacity=".13" stroke="#775840" stroke-width="1.65"/>
            <path class="pet-reward-motion pet-trim-glint" d="M37 51q2-4 6-4m18 4q2-4 6-4" stroke="#e6b977" stroke-width="1.15"/>
          `)}
          ${outfitArt('silver_frames','23 39 65 28',`
            <path d="M28 48l6 2m42 0 6-2M52 51q3-3 6 0" stroke="#637887" stroke-width="1.6"/>
            <path d="M35 47q6-2 15 0l2 3-1 7q-1 4-5 4h-7q-4 0-5-4l-1-7Zm24 0q6-2 15 0l2 3-1 7q-1 4-5 4h-7q-4 0-5-4l-1-7Z" fill="#c4e6ef" fill-opacity=".17" stroke="#637887" stroke-width="1.7"/>
            <path class="pet-reward-motion pet-trim-glint" d="M36 49q4-2 9-1m15 1q4-2 9-1" stroke="#f3fbfb" stroke-width="1.2"/>
          `)}
        </g>
        </g>
        <g class="growth-jacket" stroke-linecap="round" stroke-linejoin="round">
          <path d="M32 66q10-2 15 3l8 7 8-7q5-5 15-3l9 15q-8 10-25 11l-6-8-7 8q-17-1-25-11Z" fill="#416779" stroke="#2c4e60" stroke-width="1.35"/>
          <path d="M32 66q8 0 15 6l8 7-5 3-13-9-10 8-3-1Zm46 0q-8 0-15 6l-8 7 5 3 13-9 11 8 3-1Z" fill="#71979e"/>
          <path d="M28 82q8 6 20 7m15 0q12-1 20-7" fill="none" stroke="#c9d8ce" stroke-width="1.35"/>
          <path class="pet-reward-motion pet-jacket-trace" d="M33 68q8 1 15 8m29-8q-8 1-15 8" fill="none" stroke="#fff2d5" stroke-width="1" pathLength="38"/>
          <path d="m36 78 6-2 6 3-1 4-6 2-6-3Z" fill="#d6a86d" stroke="#6d5644" stroke-width=".8"/>
          <path d="m37 79 4 2 5-2" fill="none" stroke="#fff2d5" stroke-width=".9"/>
        </g>
        <g class="growth-armor" stroke-linejoin="round" stroke-linecap="round">
          <path d="M25 74q2-6 9-8l9 5 12 3 12-3 9-5q8 2 10 8l-6 10-5 1q-3 9-20 13-16-4-20-13l-5-1Z" fill="var(--pet-armor-base,#3d5871)" stroke="#2d435a" stroke-width="1.35"/>
          <path d="m27 73 7-6 10 5-4 6-9 2Zm56 0-7-6-10 5 4 6 9 2Z" fill="url(#pet-metal)" stroke="#5d7991" stroke-width="1"/>
          <path d="m36 81 8-8 11 4 11-4 8 8-5 8-14 6-14-6Z" fill="url(#pet-pearl)" stroke="var(--pet-armor-trim,#718da1)" stroke-width="1.1"/>
          <path d="m41 86 14 5 14-5-3 4-11 5-11-5Z" fill="#829db4"/>
          <path d="m30 73 5-4 6 3m28 0 6-3 6 4m-38 7 6 2m12 0 6-2" fill="none" stroke="#fff8e5" stroke-width="1"/>
          <path d="m39 85 5 2m22 0 5-2" stroke="#5e748c" stroke-width=".85"/>
          <g class="pet-reward-motion pet-armor-core">
            <path d="m47 74 4.8 3.4-1.5 5h-6.6l-1.5-5Z" fill="#496982" stroke="#d7b77b" stroke-width=".9"/>
            <circle class="pet-reward-motion pet-core-ring" cx="47" cy="78.5" r="3" fill="none" stroke="#a5d4e0" stroke-width=".65" pathLength="100"/>
            <path d="m47 76.1.65 1.75 1.85.65-1.85.65-.65 1.8-.65-1.8-1.85-.65 1.85-.65Z" fill="#fff3d0"/>
          </g>
        </g>
        ${outfitArt('raincoat','20 60 71 43',`
          <path d="M31 72q4-4 10-5l14 6 14-6q6 1 10 5l6 14q-4 10-14 12-16 4-32-1-10-2-14-11Z" fill="#71874f" stroke="#496342" stroke-width="1.35"/>
          <path d="M30 73q4-7 10-8 8 4 15 4t15-4q6 1 10 8l-7 5-7-5-10 6-11-6-8 5Z" fill="#afba7d" stroke="#58714b" stroke-width="1"/>
          <path d="m55 77-3 7v14q-9-1-15-4l1-13 8-7Z" fill="#95a665"/>
          <path d="M54 79q-3 3-3 8v10m-17-8 5 2m32 0 5-2" stroke="#4c653b" stroke-width="1"/>
          <path d="M33 92q18 9 44 0m-44-19q5-5 10-4m24 0q5-1 10 4" stroke="#d5d9a5" stroke-width=".9"/>
          <path class="pet-reward-motion pet-trim-glint" d="M47 82h7m-7 5h7m-7 5h7" stroke="#efdcb0" stroke-width="1.45"/>
        `)}
        <g class="growth-postbag" stroke-linejoin="round">
          ${bagStrap('#704d36','#b9824c',3.5)}
          <g transform="rotate(6 24 87)">
            <rect x="10" y="78" width="29" height="22" rx="4" fill="#a56a40" stroke="#725039" stroke-width="1.6"/>
            <path d="M10 80q15-4 29-1v9q-15 8-29 0Z" fill="#cd9960" stroke="#805738" stroke-width="1.3"/>
            <path d="M13 92v4q12 3 23 0v-4" fill="none" stroke="#f5d3a0" stroke-width="1" stroke-dasharray="2 1.5"/>
            <rect class="pet-reward-motion pet-trim-glint" x="21" y="86" width="6" height="7" rx="1.4" fill="#f7d896" stroke="#785936" stroke-width=".9"/>
            <rect x="32" y="81" width="4.8" height="4" rx="1" fill="none" stroke="#f2cf9c" stroke-width="1"/>
          </g>
        </g>
        ${outfitArt('canvas_bag','7 75 37 27',`
          ${bagStrap('#857553','#cab38a',2.85)}
          <path d="M15 82q12-3 23 0l-1 12q-1 3-4 3H17q-4-1-4-4Z" fill="#e6d7ac" stroke="#897652" stroke-width="1.2"/>
          <path d="M15 82q11-3 23 0l-3 6-18 1Z" fill="#d4bd91" stroke="#a38b60" stroke-width=".8"/>
          <path d="M17 91v2q6 2 16 0" stroke="#a58f61" stroke-width=".65" stroke-dasharray="1 1.5"/>
          <rect x="23" y="85" width="6" height="4.5" rx="1" fill="#a85547"/>
          <path class="pet-reward-motion pet-trim-glint" d="m24 86 2 1.5 2-1.5" stroke="#fff0cc" stroke-width=".8"/>
          <rect x="33" y="82" width="3.7" height="3.6" rx="1" stroke="#f4e4b9" stroke-width=".85"/>
        `)}
        ${outfitArt('field_case','8 74 37 29',`
          ${bagStrap('#364a64','#8194ad',3.2)}
          <path d="M17 80q-3 0-3 4v9q0 5 4 5h17q4 0 4-4V83q0-4-4-4Z" fill="#536c89" stroke="#334762" stroke-width="1.35"/>
          <path d="m14 84 25-1-3 6-19 1Z" fill="#788fa9" stroke="#334762" stroke-width=".8"/>
          <path d="M18 93v2h17v-3" stroke="#bbc9d7" stroke-width=".8" stroke-dasharray="1 1.5"/>
          <rect class="pet-reward-motion pet-trim-glint" x="24" y="87" width="5.5" height="4.5" rx="1" fill="#ebca86" stroke="#675641" stroke-width=".7"/>
          <rect x="33" y="81.4" width="4.3" height="3.8" rx="1" stroke="#d4e0e9" stroke-width=".9"/>
        `)}
        <g class="growth-scarf">
          <g class="pet-reward-motion pet-scarf-tail">
            <path d="M37 72Q26 76 21 71 14 64 5 66l5 7-7 3q12 7 21 3l13 1Z" fill="var(--pet-scarf-shadow,#d39b78)"/>
            <g class="pet-reward-motion pet-scarf-tip"><path d="M36 74Q26 83 14 83l5 4-4 4q17 1 24-12Z" fill="var(--pet-scarf-color,#e5af8b)"/><path d="m19 83 3 6" stroke="#ffe6bf" stroke-width="1.5"/></g>
          </g>
          <path d="M27 68q27 11 57 0l-2 9q-26 11-53 0Z" fill="var(--pet-scarf-color,#edb18f)"/>
          <path d="M30 71q24 8 50 0" fill="none" stroke="#ffe0b0" stroke-width="1.3"/>
          <path d="M32 72q-5 6 1 9l8-1q4-5-1-8Z" fill="var(--pet-scarf-shadow,#d39b78)" stroke="#f0bf94" stroke-width=".8"/>
        </g>
        ${outfitArt('ribbon','32 61 46 24',`
          <path d="M43 68q6 0 12 5 6-5 12-5l1 10q-5 2-13-2-8 5-13 2Z" fill="#507b91" stroke="#304f65" stroke-width="1.1"/>
          <path class="pet-reward-motion pet-trim-glint" d="M44 70q4 0 8 3m6 0q4-3 7-3" stroke="#bbdbe1" stroke-width=".9"/>
          <circle cx="55" cy="74" r="2.45" fill="#efdaa6" stroke="#85704d" stroke-width=".65"/>
        `)}
        ${outfitArt('pendant','26 62 60 24',`
          <path d="M31 66q24 15 48 0" stroke="#a9804c" stroke-width="1.3"/>
          <path d="M31 65.7q24 15 48 0" stroke="#ffe6ab" stroke-width=".55"/>
          <g class="pet-reward-motion pet-pendant-sway"><circle cx="55" cy="74" r="1" stroke="#997746" stroke-width=".8"/><path d="M57 75a4.6 4.6 0 1 0 3 6.7c-3.5 0-4.6-3.4-3-6.7Z" fill="#ecd39c" stroke="#a57c42" stroke-width=".8"/></g>
        `)}
        <g class="companion-dock-free"><g class="companion-arm-left"><g class="companion-rest-wing"><g class="companion-nature-only">${babyWing}</g><g class="companion-ranger-only">${fishFlipper}</g></g><g class="companion-edge-grip"><path d="M31 63C21 64 8 56 7 48C5 43 8 40 12 41C11 37 16 35 20 39C22 35 27 38 26 43C30 40 34 44 31 49C28 54 37 57 35 61Q34 64 31 63Z" fill="var(--pet-body)"/><path d="M31 63C21 64 8 56 7 48C5 43 8 40 12 41C11 37 16 35 20 39C22 35 27 38 26 43C30 40 34 44 31 49C28 54 37 57 35 61Q34 64 31 63Z" fill="url(#pet-feather-light)"/><path d="M13 43q3 5 7 7M23 43q1 4 4 6" stroke="#EAF6FF" stroke-width=".8" stroke-linecap="round" opacity=".7"/></g></g>
        </g>
        <g class="companion-dock-carry"><g class="companion-carry">
          <g class="companion-bag"><g transform="rotate(8 67 79)"><rect x="56" y="69" width="24" height="22" rx="3.3" fill="url(#pet-letter)" stroke="#E4D7B7" stroke-width=".35"/><path d="m57 71 11 9 11-9" stroke="#DDCBA2" stroke-width=".8" stroke-linejoin="round"/><g class="companion-airmail" transform="translate(56 69)">
              <path d="m1 18 5-4m12 0 5 4" stroke="#d3be97" stroke-width=".75"/>
              <path d="m2 2 3.2.1m3 0h3.3" stroke="#789b9d" stroke-width="1.25"/><path d="M5.3 2h2.8M12 2h2.8" stroke="#ce8b74" stroke-width="1.25"/>
              <path d="M8.5 10q.4-2.6 3-2.7 2.8 0 3.4 2.8.1 2.8-3.2 3.2-3.1-.3-3.2-3.3Z" fill="url(#pet-wax)"/><path d="m10 10.1 1.4 1 2-1.8" stroke="#fbd8a1" stroke-width=".65"/>
            </g><path class="growth-satchel-details" d="M57 70h22v9q-10 6-22 0Z" fill="url(#pet-satchel)" stroke="#CDAE78" stroke-width=".45"/><path class="growth-satchel-details" d="M66 78h4v5h-4Z" fill="#FFF0C7" stroke="#BA9C68" stroke-width=".45"/><path class="growth-satchel-details" d="M60 83h5v5h-5Z" fill="#F8E4BA" stroke="#CCAB77" stroke-width=".6" stroke-dasharray=".8 .8"/><path class="pet-reward-motion pet-satchel-glint" d="m58 70 9 18m-4-18 9 18" stroke="#FFFDF2" stroke-width="1" stroke-linecap="round"/></g></g>
<g class="growth-collection-seal"><circle cx="69" cy="81" r="3" fill="var(--pet-seal-color,#40537D)" stroke="#D1B178" stroke-width=".6"/><path d="m69 78.8 .7 1.5 1.5.7-1.5.7-.7 1.5-.7-1.5-1.5-.7 1.5-.7Z" fill="#FFF0CB"/></g>
          <g class="companion-wave"><g class="companion-nature-only"><path d="M82 65C89 62 95 69 92 77c-2 7-9 10-16 9-5-1-6-4-2-6-3-1-1-4 3-5 6-1 8-5 5-10Z" fill="var(--pet-body)"/><path d="M82 65C89 62 95 69 92 77c-2 7-9 10-16 9-5-1-6-4-2-6-3-1-1-4 3-5 6-1 8-5 5-10Z" fill="url(#pet-feather-light)"/></g><g class="companion-ranger-only"><path d="M82 65C89 62 95 69 92 77c-2 7-9 10-16 9-6-1-6-6-1-9 7-2 10-6 7-12Z" fill="var(--pet-body)"/><path d="M82 65C89 62 95 69 92 77c-2 7-9 10-16 9-6-1-6-6-1-9 7-2 10-6 7-12Z" fill="url(#pet-feather-light)"/></g></g>
        </g></g>
      </g>
      </g>
    </g>
    <g class="growth-stars" fill="#d6a25c" color="#f3ce8f">
      <g class="pet-reward-motion pet-star"><circle cx="17" cy="33" r="6" fill="currentColor" opacity=".1"/><path d="m17 27 1.4 4.6L23 33l-4.6 1.4L17 39l-1.4-4.6L11 33l4.6-1.4Z"/><path class="pet-reward-motion pet-star-ray" d="M17 24v18M8 33h18" stroke="currentColor" stroke-width=".5"/><circle cx="17" cy="33" r=".9" fill="#FFFAE8"/></g>
      <g class="pet-reward-motion pet-star"><circle cx="96" cy="78" r="5" fill="currentColor" opacity=".1"/><path d="m96 73 1.2 3.8L101 78l-3.8 1.2L96 83l-1.2-3.8L91 78l3.8-1.2Z"/><circle cx="96" cy="78" r=".7" fill="#FFFAE8"/></g>
      <circle class="pet-reward-motion pet-star pet-stardust" cx="87" cy="12" r="1.3"/><circle class="pet-reward-motion pet-star pet-stardust" cx="15" cy="78" r="1"/>
      <path class="pet-reward-motion pet-star-trail" d="M70 20q12-7 25-9" pathLength="100" stroke="#F4D98C" stroke-width="1.1" stroke-linecap="round"/>
      <circle class="pet-reward-motion pet-star pet-stardust" cx="101" cy="49" r=".8"/><circle class="pet-reward-motion pet-star pet-stardust" cx="34" cy="9" r=".9"/>
    </g>
    ${orbit(false)}
    <g class="growth-berry pet-reward-motion pet-berry-float"><path d="M88 65q-8-9-10 0q-1 9 10 13q11-4 10-13q-2-9-10 0Z" fill="url(#pet-berry-jam)" stroke="#CF8C9D" stroke-width=".6"/><path d="M88 63q-9-3-6-7 6-1 6 7Zm0 0q-4-8 3-9 4 6-3 9Z" fill="#5AA584"/><circle cx="84" cy="69" r="1" fill="#FFF5D9"/><circle cx="90" cy="72" r="1" fill="#FFF5D9"/></g>
    <g class="growth-lightning" fill="none" stroke-linecap="round">
      <path d="M16 29Q7 38 6 51m91 31q9-10 10-21" stroke="#6aa9bd" stroke-width=".85" opacity=".56"/>
      <path class="pet-reward-motion pet-bolt" d="M20 32Q12 40 11 56m82 26q8-8 9-22" stroke="#67b5cd" stroke-width="1.55"/>
      <path class="pet-reward-motion pet-bolt" d="M19 27Q7 39 7 57m88 28q11-10 12-25" stroke="#959ed2" stroke-width="1.05"/>
    </g>
    <g class="companion-thinking" fill="#5B9477"><circle cx="85" cy="23" r="2"/><circle cx="92" cy="17" r="2.7"/><circle cx="101" cy="14" r="3.3"/></g>
    <g class="companion-alert"><circle cx="92" cy="32" r="8" fill="currentColor"/><path d="M92 28v4M92 35h.01" stroke="white" stroke-width="2" stroke-linecap="round"/></g>
  </svg>`;
  window.mailaiCompanionArt = art;
  // Owner gift previews reuse this rig without starting the mail assistant.
  if (document.currentScript?.hasAttribute('data-art-only')) return;
  document.querySelectorAll('.companion-art, .assistant-mini').forEach(host => {
    host.classList.add('companion-avatar');
    host.innerHTML = art;
    if (host.classList.contains('preloader-companion')) {
      host.classList.add('introducing');
      startup.dataset.introUntil = String(performance.now() + 1750);
      // Greet with the free wing; the letter and holding wing stay in one rig.
      setTimeout(() => {
        if (!host.isConnected) return;
        host.classList.remove('introducing');
      }, 1500);
    }
  });
  // New conversations clone the welcome template after initial artwork setup.
  // Observe only transcript children, never the streamed message subtree.
  new MutationObserver(() => {
    const host = document.querySelector('.assistant-welcome-portrait');
    if (host && !host.querySelector('.mail-companion')) {
      host.classList.add('companion-avatar');
      host.innerHTML = art;
    }
    document.dispatchEvent(new Event('mailai:assistant-portrait'));
  }).observe(document.getElementById('assistant-messages'), {childList:true});
  const root = document.getElementById('mail-assistant');
  const orb = document.getElementById('assistant-orb');
  // Each actual model request owns its finish callback. Overlapping requests
  // cannot stop each other's animation, and abort releases its activity at once.
  const work = new Set();
  window.mailaiCompanionWork = {
    begin(signal) {
      const token = {};
      const finish = () => {
        signal?.removeEventListener('abort',finish);
        if (!work.delete(token)) return;
        document.body.classList.toggle('companion-working',work.size>0);
      };
      if (signal?.aborted) return finish;
      work.add(token);
      document.body.classList.add('companion-working');
      signal?.addEventListener('abort',finish,{once:true});
      return finish;
    },
  };
  const caption = document.getElementById('companion-caption-copy');
  const toggle = document.getElementById('companion-motion');
  const key = 'mailai-companion-motion';
  try { toggle.checked = localStorage.getItem(key) !== 'off'; } catch (_) {}
  const applyMotion = () => document.body.classList.toggle('companion-still', !toggle.checked);
  applyMotion();
  toggle.addEventListener('change', () => {
    applyMotion();
    try { localStorage.setItem(key, toggle.checked ? 'on' : 'off'); } catch (_) {}
  });
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const perch = document.getElementById('btn-compose-ai');
  const perchArt = perch?.querySelector('.compose-perch-art');
  if (perchArt) {
    // Keep the body behind the ledge, while wings and effects can extend beyond
    // the cropped portrait viewport. Both wings still follow the shared torso rig.
    const perchClaw = '<svg class="perch-claw-svg" viewBox="0 0 18 10" fill="none" aria-hidden="true"><g class="perch-claw-bird" fill="url(#pet-peach)" stroke="#D68C69" stroke-width=".65"><ellipse cx="4.3" cy="5.2" rx="2.2" ry="3.2"/><ellipse cx="9" cy="5.8" rx="2.4" ry="3.4"/><ellipse cx="13.7" cy="5.2" rx="2.2" ry="3.2"/></g><path class="perch-claw-fish" d="M2 5.2C2.4 2.2 6 1.2 9.2 1.4c3.3.2 6.5 1.5 6.8 4.2.2 2.2-2.6 3.3-6.8 3.3-4.3 0-7.4-1.3-7.2-3.7Z" fill="var(--pet-body)" stroke="var(--pet-outline)" stroke-width=".85"/><path class="perch-claw-fish" d="M4.5 3.6q4.5-1.3 9 .2" stroke="#FFFDF6" stroke-width=".8" stroke-linecap="round" opacity=".62"/></svg>';
    perchArt.innerHTML = art.replace('viewBox="0 0 112 112"', 'viewBox="15 6 82 70"') + `<i class="perch-paw perch-paw-left">${perchClaw}</i><i class="perch-paw perch-paw-right">${perchClaw}</i>`;
    const perchSvg = perchArt.querySelector('.mail-companion');
    perchSvg.insertAdjacentHTML('afterbegin', '<defs><clipPath id="mailai-perch-body-clip" clipPathUnits="userSpaceOnUse"><rect x="-112" y="-112" width="336" height="188"/></clipPath></defs>');
    const perchTorso = perchSvg.querySelector('.companion-torso');
    const perchBody = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    perchBody.setAttribute('class', 'companion-perch-body');
    perchBody.setAttribute('clip-path', 'url(#mailai-perch-body-clip)');
    for (const part of Array.from(perchTorso.children)) {
      if (!part.matches('.growth-wings,.growth-mech-wings,[data-outfit-piece="leaf_cape"]')) perchBody.appendChild(part);
    }
    perchTorso.appendChild(perchBody);
    const resetLook = () => { perch.style.removeProperty('--look-x'); perch.style.removeProperty('--look-y'); };
    document.querySelector('.compose-card').addEventListener('pointermove', event => {
      if (!toggle.checked || reducedMotion.matches || event.pointerType === 'touch') return resetLook();
      const bounds = perch.getBoundingClientRect();
      perch.style.setProperty('--look-x', `${Math.max(-3, Math.min(3, (event.clientX - bounds.left - bounds.width / 2) / 55))}px`);
      perch.style.setProperty('--look-y', `${Math.max(-2, Math.min(2, (event.clientY - bounds.top - bounds.height / 2) / 65))}px`);
    });
    document.querySelector('.compose-card').addEventListener('pointerleave', resetLook);
    toggle.addEventListener('change', resetLook);
    reducedMotion.addEventListener('change', resetLook);
  }
  orb.addEventListener('pointermove', event => {
    if (!toggle.checked || reducedMotion.matches || event.pointerType === 'touch' || event.buttons) return;
    const bounds = orb.getBoundingClientRect();
    orb.style.setProperty('--look-x', `${Math.max(-2, Math.min(2, (event.clientX - bounds.left - bounds.width / 2) / 12))}px`);
    orb.style.setProperty('--look-y', `${Math.max(-1.5, Math.min(1.5, (event.clientY - bounds.top - bounds.height / 2) / 18))}px`);
  });
  const resetOrbGaze = () => { orb.style.removeProperty('--look-x'); orb.style.removeProperty('--look-y'); };
  for (const type of ['pointerleave','pointerdown','pointercancel']) orb.addEventListener(type, resetOrbGaze);
  toggle.addEventListener('change', resetOrbGaze);
  reducedMotion.addEventListener('change', resetOrbGaze);
  let previous = '', successTimer, wasWorking = false;
  const sync = () => {
    const working = document.body.classList.contains('companion-working');
    const state = working ? 'thinking' : ['thinking', 'danger', 'warn'].find(value => root.classList.contains(`state-${value}`)) || 'calm';
    if (state !== previous) {
      clearTimeout(successTimer);
      root.classList.remove('companion-finished');
      if (previous === 'thinking' && state === 'calm' && root.dataset.answerComplete === 'true' && !wasWorking) {
        root.classList.add('companion-finished');
        successTimer = setTimeout(() => { root.classList.remove('companion-finished'); sync(); }, 3000);
      }
      previous = state;
    }
    wasWorking = working;
    const label = root.classList.contains('companion-finished') ? mailaiText('整理好了，来看看') : {
      get calm() { return mailaiText('小邮在这里'); }, get thinking() { return mailaiText('正在帮你整理'); }, get warn() { return mailaiText('有邮件需要留意'); }, get danger() { return mailaiText('有高风险邮件待核实'); },
    }[state];
    const workLabel = root.dataset.workLabel || label;
    mailaiBindUI(caption, 'textContent', () => workLabel);
    mailaiBindUI(orb, "@aria-label", () => (mailaiTemplate`${workLabel}，打开 MailAI 邮件助手`));
    orb.setAttribute('aria-expanded', String(document.body.classList.contains('assistant-visible')));
  };
  new MutationObserver(sync).observe(root, {attributes:true, attributeFilter:['class','data-work-label']});
  new MutationObserver(sync).observe(document.body, {attributes:true, attributeFilter:['class']});
  document.addEventListener('mailai:language-changed', sync);
  let nativeHidden = false, focused = document.hasFocus();
  const syncPaused = () => document.body.classList.toggle('companion-paused',
    document.hidden || nativeHidden || !focused);
  window.addEventListener('blur', () => { focused = false; syncPaused(); });
  window.addEventListener('focus', () => { focused = true; syncPaused(); });
  document.addEventListener('visibilitychange', syncPaused);
  document.addEventListener('mailai:foreground-changed', event => {
    nativeHidden = event.detail?.visible === false; syncPaused();
  });
  syncPaused();
  sync();
})();
