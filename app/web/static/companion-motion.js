/* Brief reactions and sparse ambient gestures, suspended outside the foreground. */
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.getElementById('mail-assistant');
  const orb = document.getElementById('assistant-orb');
  const names = ['figure','heading','look','torso','head','foot-left','foot-right','arm-left','carry','leaves','shadow','tail','flight-left','flight-right'];
  // x, y, rotation, horizontal scale, vertical scale, in SVG coordinates.
  const neutral = [0,0,0,1,1];
  const pose = (x=0,y=0,r=0,sx=1,sy=1) => [x,y,r,sx,sy];
  const profiles = {
    nature: {micro:['breathe','tilt'],gestures:['peek','stretch','step','preen','doze'],reactions:{}},
    ranger: {micro:['nod','alert'],gestures:['survey','ready','swim','doze'],
      reactions:{peek:'survey',greet:'finWave',work:'rangerWork',happy:'bubbleJoy'}},
  };
  const style = svg => {
    const route=svg?.closest('[data-style-preview]')?.dataset.stylePreview || document.body.dataset.petStyle;
    return Object.hasOwn(profiles,route)?route:'nature';
  };
  // The free wing grips the outgoing letter. The other wing keeps the equipped bag.
  // Hold the result for a beat, draw the letter in, push off, release, then land.
  const releaseBeat = .64;
  const postLetter = (side,duration=1500) => ({duration,frames:[
    [0,{}], [.22,{}],
    [.32,{head:pose(1,1.5,4),torso:pose(1,1,-side*3), 'arm-left':pose(0,0,-14)}],
    [.48,{figure:pose(-side*4,2,-side*7),torso:pose(0,2,-side*3),head:pose(0,1,-side*3), 'arm-left':pose(0,0,-26),bag:pose(0,0,9)}],
    [releaseBeat,{figure:pose(side*5,-6,side*9),head:pose(side,-1,side*4), 'arm-left':pose(0,0,38),
      'foot-left':pose(0,-1,-8),'foot-right':pose(0,-2,10), 'flight-left':pose(0,0,9),'flight-right':pose(0,0,-8),
      bag:pose(0,0,-11),shadow:pose(0,0,0,.88,.95)}],
    [.75,{figure:pose(side*5,-2,side*6), head:pose(side,-1,side*3), 'arm-left':pose(0,0,28),
      'foot-right':pose(0,-1,6),bag:pose(0,0,-6)}],
    [.85,{figure:pose(side,1,side*2),torso:pose(0,1), 'arm-left':pose(0,0,8)}],
    [.94,{head:pose(side,0,side*2)}], [1,{}],
  ]});
  // Couriers shift their weight onto the leading foot (or fin) and reach out.
  // Star messengers rise first, glide through the handoff, then brake and land.
  function courierFrames(side, fish) {
    return [
      [0,{}], [.14,{}],
      [.29,{head:pose(0,1,4),torso:pose(-side,2,-side*6),'arm-left':pose(0,0,-20),tail:pose(0,0,fish?-9:3)}],
      [.43,{figure:pose(-side*3,fish?1:2,-side*6),'foot-left':pose(-1,-3,-12),bag:pose(0,0,8),'arm-left':pose(0,0,-24)}],
      [.55,{figure:pose(side*4,fish?-2:-1,side*5),torso:pose(side,0,side*4),'arm-left':pose(0,0,9),'foot-right':pose(0,-2,8),tail:pose(0,0,fish?9:4)}],
      [.64,{figure:pose(side*10,fish?-3:0,side*11),head:pose(side,0,-side*4),'arm-left':pose(0,0,38),'foot-right':pose(1,-4,16),bag:pose(0,0,-10)}],
      [.73,{figure:pose(side*9,fish?-2:1,side*8),'arm-left':pose(0,0,32),head:pose(side,1,3)}],
      [.86,{figure:pose(side*3,1,side*2),'arm-left':pose(0,0,8),tail:pose(0,0,fish?-7:-3)}],
      [.95,{head:pose(0,1,3)}], [1,{}],
    ];
  }
  function starFrames(side, fish) {
    return [
      [0,{}], [.12,{}],
      [.26,{figure:pose(-side,3,-side*5),head:pose(0,1,3),'arm-left':pose(0,0,-16),tail:pose(0,0,fish?-10:4)}],
      [.40,{figure:pose(-side*3,fish?-6:-10,-side*9),'flight-left':pose(0,0,-15),'flight-right':pose(0,0,15),'arm-left':pose(0,0,-22),'foot-left':pose(0,-3,-12),'foot-right':pose(0,-3,12),shadow:pose(0,0,0,.77,.84)}],
      [.54,{figure:pose(side*2,fish?-14:-16,side*2),head:pose(side,-1,-3),'arm-left':pose(0,0,5),tail:pose(0,0,fish?10:6),shadow:pose(0,0,0,.64,.76)}],
      [.68,{figure:pose(side*10,-12,side*11),'arm-left':pose(0,0,38),bag:pose(0,0,-10),'foot-left':pose(0,-3,-9),'foot-right':pose(0,-3,12),shadow:pose(0,0,0,.72,.8)}],
      [.79,{figure:pose(side*7,fish?-7:-5,side*6),'arm-left':pose(0,0,25),tail:pose(0,0,fish?-9:-5),shadow:pose(0,0,0,.88,.94)}],
      [.88,{figure:pose(side*2,fish?0:2,-side*3),torso:pose(0,1),head:pose(0,1,3)}],
      [.96,{figure:pose(0,fish?-1:0,0)}], [1,{}],
    ];
  }
  // The mailbird pushes down once, then keeps its flight feathers open on a
  // low glide. The mailfish starts with the tail and opens its fins at the apex.
  function cloudBirdFrames(side) {
    return [
      [0,{}], [.12,{head:pose(side,-1,-side*3)}],
      [.27,{figure:pose(-side*3,3,-side*5),'arm-left':pose(0,0,-18),sail:pose(0,0,22,.93,.98)}],
      [.39,{figure:pose(side*2,-5,side*5),'foot-left':pose(0,-2,-11),'foot-right':pose(0,-4,13),'arm-left':pose(0,0,-22),sail:pose(0,0,-22,1.05,.94),tail:pose(0,0,-6)}],
      [.51,{figure:pose(side*8,-10,side*8),'arm-left':pose(0,0,2),sail:pose(0,0,9,1.14,.94),shadow:pose(side*6,0,0,.82,.9)}],
      [.66,{figure:pose(side*17,-9,side*10),head:pose(side,-1,-side*4),'arm-left':pose(0,0,38),bag:pose(0,0,-9),sail:pose(0,0,11,1.16,.92),shadow:pose(side*12,0,0,.82,.9)}],
      [.77,{figure:pose(side*19,-6,side*4),'arm-left':pose(0,0,24),sail:pose(0,0,20,1.03,1),shadow:pose(side*13,0,0,.91,.95)}],
      [.89,{figure:pose(side*5,1,-side*3),torso:pose(0,1),sail:pose(0,0,-5,.79,.82)}], [1,{}],
    ];
  }
  function cloudFishFrames(side) {
    return [
      [0,{}], [.13,{tail:pose(0,0,-8),head:pose(side,0,side*2)}],
      [.28,{figure:pose(-side*3,4,-side*11),tail:pose(0,0,10),sail:pose(0,0,-17,.65,.72),'arm-left':pose(0,0,-20)}],
      [.40,{figure:pose(side*2,-6,-side*16),tail:pose(0,0,-10),sail:pose(0,0,-8,.77,.85),'arm-left':pose(0,0,-18),shadow:pose(side,0,0,.81,.87)}],
      [.54,{figure:pose(side*7,-20,-side*8),tail:pose(0,0,-5),sail:pose(0,0,17,1.03,.97),'arm-left':pose(0,0,5),shadow:pose(side*4,0,0,.63,.76)}],
      [.62,{figure:pose(side*12,-23,side*4),head:pose(side,1,side*4),tail:pose(0,0,7),sail:pose(0,0,20,1.07,1),'arm-left':pose(0,0,38),shadow:pose(side*8,0,0,.61,.73)}],
      [.73,{figure:pose(side*15,-15,side*14),tail:pose(0,0,10),sail:pose(0,0,3,.87,.94),'arm-left':pose(0,0,24),shadow:pose(side*10,0,0,.74,.83)}],
      [.84,{figure:pose(side*9,2,side*10),tail:pose(0,0,-8),sail:pose(0,0,-16,.71,.8)}],
      [.93,{figure:pose(side*3,-2,-side*3),tail:pose(0,0,5),sail:pose(0,0,-6,.75,.79)}], [1,{}],
    ];
  }
  const deliveries = {
    post:{prefix:'courier',frames:courierFrames,duration:1400,release:releaseBeat},
    star:{prefix:'star',frames:starFrames,duration:1550,release:.68},
    cloud:{prefix:'cloud',frames:(side,fish)=>fish?cloudFishFrames(side):cloudBirdFrames(side),duration:1620,release:.66},
  };
  function deliveryClip(collection, route, side, quick=false) {
    const outfit = deliveries[collection]?.prefix || '';
    const swimmer = outfit && route==='ranger' ? 'Fish' : '';
    const direction = side<0 ? 'Left' : 'Right';
    if (!outfit) return (quick?'quickPost':'post')+direction;
    return outfit+swimmer+'Post'+direction+(quick?'Quick':'');
  }
  // Only the full-size welcome portrait enters from the envelope. Keep the
  // feet, carried letter and shadow on the same timeline as the paper folds.
  const arrival = {duration:2360,frames:[
    [0,{figure:pose(0,0,0,.32,.32)}],
    [.125,{figure:pose(0,0,0,.32,.32)}],
    [.215,{figure:pose(-1,-12,-5,.69,.69),head:pose(-1,-1,-3),leaves:pose(0,0,12)}],
    [.25,{figure:pose(-1,-8,-4,.68,.68),head:pose(0,1,1),'arm-left':pose(0,0,-18),tail:pose(0,0,-8)}],
    [.345,{figure:pose(2,-18,4),head:pose(1,-1,2),'arm-left':pose(0,0,54),bag:pose(0,0,11),
      'foot-left':pose(-1,-3,-15),'foot-right':pose(1,-4,15),leaves:pose(0,0,-18),tail:pose(0,0,10),shadow:pose(1,0,0,.63,.72)}],
    [.43,{figure:pose(0,1,1),torso:pose(0,2,2),head:pose(0,1.5,3),'arm-left':pose(0,0,10),
      bag:pose(0,0,-12),leaves:pose(0,0,15),tail:pose(0,0,-9),shadow:pose(0,0,0,1.1,1)}],
    [.485,{figure:pose(0,-2,-3),torso:pose(0,-1,-2),head:pose(-1,-1,-3),'arm-left':pose(0,0,48),leaves:pose(0,0,-8)}],
    [.54,{figure:pose(-1,0,-4),head:pose(-1,0,-2),'arm-left':pose(0,0,76),bag:pose(0,0,7),tail:pose(0,0,6)}],
    [.605,{figure:pose(0,0,-2),head:pose(0,.5,-1),'arm-left':pose(0,0,33),tail:pose(0,0,-4)}],
    [.67,{figure:pose(-1,0,-4),head:pose(-1,-1,-3),'arm-left':pose(0,0,71),bag:pose(0,0,6),tail:pose(0,0,5)}],
    [.745,{head:pose(0,1,0),'arm-left':pose(0,0,5),bag:pose(0,0,-6)}],
    [.825,{figure:pose(0,0,4),head:pose(1,-1,4),'arm-left':pose(0,0,-9),bag:pose(0,0,10),leaves:pose(0,0,-7)}],
    [.90,{figure:pose(0,0,3),head:pose(1,-1,4),'arm-left':pose(0,0,-7),bag:pose(0,0,8)}],
    [1,{}],
  ]};
  function unfoldLetter(rig) {
    const {svg,parts}=rig;
    const layer=(before,markup)=>{
      const node=document.createElementNS('http://www.w3.org/2000/svg','g');
      node.innerHTML=markup;
      svg.insertBefore(node,before);
      return node;
    };
    const back=layer(parts.figure,`
      <rect x="12" y="47" width="88" height="54" rx="6" fill="#dec9a5"/>
      <g class="welcome-flap">
        <path d="M12 52Q12 47 18 47H94Q100 47 100 52L61 79Q56 83 51 79Z" fill="url(#pet-letter)" stroke="#ceb688"/>
        <path d="M21 51H91" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
      </g>`);
    const front=layer(null,`
      <path d="M12 52L51 78Q56 81 61 78L100 52V95Q100 101 94 101H18Q12 101 12 95Z" fill="url(#pet-letter)" stroke="#cfba96"/>
      <path d="M14 99L46 75M98 99L66 75" stroke="#dfcba6" stroke-width="1.2"/>
      <path d="M20 96H92" stroke="#79adce" stroke-width="2.7" stroke-dasharray="6 12"/>
      <path d="M29 96H95" stroke="#e39981" stroke-width="2.7" stroke-dasharray="6 12"/>
      <circle cx="56" cy="78" r="7.5" fill="url(#pet-wax)"/>
      <path d="M56 82Q49 77 53 75Q55 74 56 76Q57 74 59 75Q63 77 56 82" fill="#fff2cf"/>`);
    const accents=layer(null,`
      <path d="M9 25Q10 33 17 34Q10 35 9 43Q8 35 1 34Q8 33 9 25M20 19l1.2 3.8L25 24l-3.8 1.2L20 29l-1.2-3.8L15 24l3.8-1.2Z" fill="#f3b85e"/>
      <path d="M100 32Q101 38 107 39Q101 40 100 46Q99 40 93 39Q99 38 100 32M109 23l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z" fill="#76bddf"/>
      <g transform="translate(7 -2)"><g class="welcome-reply">
        <path d="M89 11H108A11 11 0 0 1 108 33H96L87 39L88 33A11 11 0 0 1 89 11Z" fill="#f6fcff" stroke="#83bade" stroke-width="1.2"/>
        <g fill="#428bc2"><circle cx="91" cy="22" r="2.1"/><circle cx="98.5" cy="22" r="2.1"/><circle cx="106" cy="22" r="2.1"/></g>
      </g></g>`);
    rig.welcomeArt=[back,front,accents];
    // All effects belong to the rig, so dismissal cancels even a half-open flap.
    const animate=(node,frames,origin)=>{
      if(origin)node.style.transformOrigin=origin;
      const keys=frames.map(([offset,transform,opacity])=>{
        const key={offset,easing:'ease-in-out'};
        if(transform)key.transform=transform;
        if(opacity!=null)key.opacity=opacity;
        return key;
      });
      if(keys[0].offset>0)keys.unshift({...keys[0],offset:0});
      if(keys.at(-1).offset<1)keys.push({...keys.at(-1),offset:1});
      rig.animations.push(node.animate(keys,{duration:arrival.duration,fill:'both'}));
    };
    const fade=(node,frames)=>animate(node,frames.map(([offset,opacity])=>[offset,null,opacity]));
    for(const paper of [back,front]) animate(paper,[
      [0,'translateY(4px) rotate(-6deg) scale(.86)',.5],[.08,'rotate(2deg)',1],
      [.17,'rotate(-2deg)',1],[.245,'none',1],[.33,'scale(1.08,.16)',1],[.39,'scale(.78,.03)',0],
    ],'56px 101px');
    animate(back.querySelector('.welcome-flap'),[[0,'none'],[.065,'none'],[.155,'scaleY(-1)']],'56px 49px');
    fade(parts.figure,[[.12,0],[.145,1]]);
    // The equipped aura and orbit sit outside the body. Let them emerge with it.
    for(const effect of svg.querySelectorAll(':scope > :is(.growth-aura,.growth-orbit,.growth-stars,.growth-lightning,.growth-berry)')) {
      if(getComputedStyle(effect).display!=='none')fade(effect,[[.25,0],[.39,1]]);
    }
    for(const [i,star] of accents.querySelectorAll(':scope > path').entries()) {
      const t=.255+i*.035;
      animate(star,[[t,'translateY(14px) scale(.2)',0],[t+.08,'none',1],[t+.19,'translateY(-10px) scale(.4)',0]],i?'100px 39px':'9px 34px');
    }
    const reply=accents.querySelector('.welcome-reply');
    animate(reply,[[.705,'scale(.25) rotate(-9deg)',0],[.79,'scale(1.06)',1],[.825,'none',1],[.91,'none',1],[.99,'translateY(-5px) scale(.92)',0]],'88px 35px');
    reply.querySelectorAll('circle').forEach((dot,i)=>{
      const t=.78+i*.035;
      animate(dot,[[t,'none'],[t+.035,'translateY(-3px)'],[t+.075,'none']]);
    });
    const face=name=>svg.querySelector('.companion-'+name);
    animate(face('eyes'),[[.395,'none',1],[.43,'scaleY(.12)',0],[.685,'scaleY(.12)',0],[.725,'none',1]]);
    fade(face('happy-eyes'),[[.415,0],[.44,1],[.68,1],[.705,0]]);
    fade(face('smile'),[[.29,1],[.32,0],[.685,0],[.72,1]]);
    fade(face('grin'),[[.29,0],[.32,1],[.685,1],[.72,0]]);
  }
  const clips = {
    postLeft:postLetter(-1), postRight:postLetter(1),
    quickPostLeft:postLetter(-1,800), quickPostRight:postLetter(1,800),
    fitCap: {duration:1150,frames:[
      [0,{}],
      [.18,{torso:pose(0,1,2),head:pose(-1,1,3)}],
      [.47,{torso:pose(0,-1,-4),head:pose(-1,1,-4),'arm-left':pose(0,0,36)}],
      [.69,{torso:pose(0,-1,-2),head:pose(0,1,3),'arm-left':pose(0,0,30)}],
      [.87,{torso:pose(0,0,1),'arm-left':pose(0,0,8)}], [1,{}],
    ]},
    adjustGlasses: {duration:840,frames:[
      [0,{}],[.28,{head:pose(1,1,3),torso:pose(0,0,-2)}],
      [.55,{head:pose(-1,-1.2,-3),'arm-left':pose(0,0,18)}],[1,{}],
    ]},
    fitCollar: {duration:820,frames:[
      [0,{}],[.32,{torso:pose(0,1,2),head:pose(0,1.4,2)}],
      [.62,{torso:pose(0,-1,-2),head:pose(0,-1,-2)}],[1,{}],
    ]},
    fitClothes: {duration:910,frames:[
      [0,{}],[.32,{torso:pose(0,0,-5),'arm-left':pose(0,0,20)}],
      [.65,{torso:pose(0,-1,3),head:pose(0,0,-2),'arm-left':pose(0,0,8)}],[1,{}],
    ]},
    settleBag: {duration:930,frames:[
      [0,{}],[.28,{torso:pose(-1,1,-4),'arm-left':pose(0,0,18)}],
      [.56,{torso:pose(1,-1,4),'arm-left':pose(0,0,12)}],[1,{}],
    ]},
    showWings: {duration:1120,frames:[
      [0,{}],[.24,{figure:pose(0,1,2),'flight-left':pose(0,0,4),'flight-right':pose(0,0,-4)}],
      [.53,{figure:pose(0,-3,-3),'flight-left':pose(0,0,-12),'flight-right':pose(0,0,12),shadow:pose(0,0,0,.87,.9)}],[1,{}],
    ]},
    showFinish: {duration:1480,frames:[
      [0,{}],
      [.18,{figure:pose(0,1.5,2,1.03,.96),head:pose(-1,1,-3)}],
      [.42,{figure:pose(0,-4.5,-4,.98,1.03),torso:pose(0,-1,-3),head:pose(1,-1.2,4),'arm-left':pose(0,0,26),'flight-left':pose(0,0,-10),'flight-right':pose(0,0,10),shadow:pose(0,0,0,.82,.88)}],
      [.68,{figure:pose(0,-1.5,3),torso:pose(0,-.5,2),head:pose(-1,0,-2),'arm-left':pose(0,0,12)}],
      [.86,{figure:pose(0,.8,-1),torso:pose(0,.4)}],
      [1,{}],
    ]},
    settleOutfit: {duration:550,frames:[
      [0,{}],[.35,{torso:pose(0,1,1),head:pose(0,1,-1)}],[1,{}],
    ]},
    openMantle: {collection:'star',duration:1260,frames:[
      [0,{}],[.2,{head:pose(0,2,4),torso:pose(0,2)}],
      [.5,{head:pose(0,-1,-3),torso:pose(0,-2,-3),'arm-left':pose(0,-1,32)}],
      [.76,{head:pose(1,0,-3),'arm-left':pose(0,0,20)}],[1,{}],
    ]},
    foldWings: {collection:'cloud',duration:1250,frames:[
      [0,{}],[.18,{head:pose(1,0,-3),sail:pose(0,-1,8,1,.98)}],
      [.45,{torso:pose(0,1,3),sail:pose(0,-1,14,1.08,1)}],
      [.75,{head:pose(0,1,4),sail:pose(0,1,-13,.64,.72)}],[1,{}],
    ]},
    collectionPost: {duration:2800,frames:[
      [0,{}], [.18,{head:pose(0,2,5),carry:pose(0,-1,-5)}],
      [.38,{torso:pose(0,-2),carry:pose(0,-3,-10),'arm-left':pose(0,0,12)}],
      [.62,{figure:pose(0,-4),head:pose(0,-1,-3),carry:pose(0,-3,-12),'arm-left':pose(0,0,25)}],
      [.8,{figure:pose(0,-1),carry:pose(0,-1,-4)}], [1,{}],
    ]},
    dispatch: {duration:2100,frames:[
      [0,{}], [.2,{torso:pose(0,-1),head:pose(0,2,5),wave:pose(-2,0,-24)}],
      [.42,{head:pose(2,1,3),wave:pose(-3,-1,-38),bag:pose(0,-2,-12)}],
      [.65,{head:pose(0,-2,-3),wave:pose(0,-3,-68),'arm-left':pose(0,0,10)}],
      [.8,{wave:pose(0,-3,-68),torso:pose(0,-1)}], [1,{}],
    ]},
    launch: {duration:2400,frames:[
      [0,{}], [.16,{figure:pose(0,2,0,1.02,.96),head:pose(0,1,3)}],
      [.36,{figure:pose(0,-8),wave:pose(0,-1,-25),'arm-left':pose(0,-1,25),'foot-left':pose(-1,-2,-8),'foot-right':pose(1,-2,8),shadow:pose(0,0,0,.65,.75)}],
      [.62,{figure:pose(0,-8),head:pose(2,-1,4),wave:pose(0,-1,-35),'arm-left':pose(0,-1,35),shadow:pose(0,0,0,.65,.75)}],
      [.82,{figure:pose(0,2,0,1.04,.94),head:pose(0,1,2)}], [1,{}],
    ]},
    guard: {duration:1900,frames:[
      [0,{}], [.2,{torso:pose(0,-1),head:pose(0,-1,-2),wave:pose(-3,-1,-40),'arm-left':pose(2,0,35)}],
      [.46,{torso:pose(0,-1),head:pose(0,2,5),wave:pose(-3,-1,-40),'arm-left':pose(2,0,35)}],
      [.7,{head:pose(0,-1,-2),wave:pose(-2,-3,-50)}], [1,{}],
    ]},
    beacon: {duration:2500,frames:[
      [0,{}], [.18,{figure:pose(0,1,-3),wave:pose(-2,0,-20)}],
      [.38,{figure:pose(0,-4,-4),wave:pose(0,-4,-85),'arm-left':pose(0,0,18),head:pose(0,-2,-5),shadow:pose(0,0,0,.8,.9)}],
      [.64,{figure:pose(0,-4,-4),wave:pose(0,-4,-85),'arm-left':pose(0,0,18),head:pose(0,-2,-5),shadow:pose(0,0,0,.8,.9)}],
      [.8,{figure:pose(0,1,0,1.02,.98),wave:pose(-1,-2,-42)}], [1,{}],
    ]},
    deliver: {duration:2200,frames:[
      [0,{}], [.18,{figure:pose(0,2,-4,1.04,.94),head:pose(-2,1,-8)}],
      [.4,{figure:pose(0,-4,4),head:pose(2,-1,6),wave:pose(-2,-3,-60),'arm-left':pose(0,-2,28),bag:pose(0,-4,-16)}],
      [.62,{figure:pose(0,-2,2),wave:pose(-2,-3,-38),head:pose(1,0,-4)}],
      [.8,{figure:pose(0,1,0,1.04,.96),wave:pose(0,0,-18)}], [1,{}],
    ]},
    glide: {duration:2600,frames:[
      [0,{}], [.16,{figure:pose(0,3,0,1.06,.92)}],
      [.35,{figure:pose(-5,-7,-10),'flight-left':pose(0,0,-16),'flight-right':pose(0,0,16),'arm-left':pose(0,0,12),'foot-left':pose(-1,-2,-18),'foot-right':pose(1,-2,16),shadow:pose(0,0,0,.72,.8)}],
      [.61,{figure:pose(5,-6,10),head:pose(1,-1,4),'flight-left':pose(0,0,8),'flight-right':pose(0,0,-8),'arm-left':pose(0,0,8),shadow:pose(0,0,0,.76,.8)}],
      [.82,{figure:pose(0,2,0,1.06,.93)}], [1,{}],
    ]},
    bow: {duration:2100,frames:[
      [0,{}], [.2,{head:pose(0,-2,-3),wave:pose(-2,-2,-40)}],
      [.46,{figure:pose(0,2,0,1.04,.95),head:pose(0,4,9),torso:pose(0,1,5),wave:pose(-3,0,-28)}],
      [.66,{head:pose(0,4,9),torso:pose(0,1,5)}], [.84,{head:pose(0,-1,-3)}], [1,{}],
    ]},
    star: {duration:2700,frames:[
      [0,{}], [.15,{figure:pose(0,3,-5,1.07,.91)}],
      [.33,{figure:pose(-3,-7,-12),wave:pose(0,-2,-68),'arm-left':pose(0,-2,48),head:pose(-1,-2,-5),shadow:pose(0,0,0,.7,.8)}],
      [.53,{figure:pose(3,-5,12),wave:pose(0,-2,-48),'arm-left':pose(0,-2,68),head:pose(1,-2,5)}],
      [.7,{figure:pose(0,2,0,1.08,.92)}], [.85,{wave:pose(0,-1,-42),head:pose(0,-1,-4)}], [1,{}],
    ]},
    nod: {duration:1400,frames:[
      [0,{}], [.3,{head:pose(0,2.6,5),torso:pose(0,.8)}],
      [.58,{head:pose(0,-1,-3),wave:pose(0,0,-8)}], [1,{}],
    ]},
    alert: {duration:1800,frames:[
      [0,{}], [.3,{head:pose(2,-1,5),torso:pose(.5,0,2)}], [.62,{head:pose(-1.8,-.6,-5)}], [1,{}],
    ]},
    survey: {duration:2000,frames:[
      [0,{}], [.2,{head:pose(2,-1,4),torso:pose(.5,0,1)}],
      [.42,{head:pose(2,-1,4),wave:pose(0,0,-8)}],
      [.68,{head:pose(-2,-.5,-4),torso:pose(-.5,0,-1)}], [1,{}],
    ]},
    ready: {duration:1900,frames:[
      [0,{}], [.22,{figure:pose(0,.7,0,1.01,.99),head:pose(0,1,3)}],
      [.48,{torso:pose(0,-.8),head:pose(0,-1,-2),'arm-left':pose(0,0,12),wave:pose(0,0,-16)}],
      [.72,{torso:pose(0,-.3),head:pose(0,-.5,-1),wave:pose(0,0,-6)}], [1,{}],
    ]},
    salute: {duration:1500,frames:[
      [0,{}], [.22,{torso:pose(0,-.5,-1),head:pose(0,-.6,-2),wave:pose(-2,-3,-42)}],
      [.46,{torso:pose(0,-.5,-1),head:pose(0,.6,2),wave:pose(-2,-3,-42)}],
      [.7,{head:pose(0,-.3,-1),wave:pose(-1,-1,-20)}], [1,{}],
    ]},
    rangerWork: {duration:1600,frames:[
      [0,{}], [.22,{head:pose(0,1,4),torso:pose(0,.4),wave:pose(-1,0,-18)}],
      [.45,{head:pose(1,.5,2),wave:pose(-1,-1,-28),'arm-left':pose(0,0,4)}],
      [.7,{head:pose(-1,.5,-2),wave:pose(0,0,-14)}], [1,{}],
    ]},
    victory: {duration:1500,frames:[
      [0,{}], [.2,{figure:pose(0,.8,0,1.02,.98),head:pose(0,1,2)}],
      [.42,{figure:pose(0,-2,-2),wave:pose(0,-2,-48),'arm-left':pose(0,0,12),head:pose(0,-.6,-3)}],
      [.65,{figure:pose(0,-1,-1),wave:pose(0,-2,-42),head:pose(0,.5,2)}],
      [.82,{wave:pose(0,0,-12)}], [1,{}],
    ]},
    breathe: {duration:1900,frames:[
      [0,{}], [.45,{torso:pose(0,-1.4,0,1.025,1.035),head:pose(0,-1.6,-3),wave:pose(0,0,-9)}], [1,{}],
    ]},
    perchShift: {duration:2500,frames:[
      [0,{}], [.25,{torso:pose(-.6,0,-1.5),head:pose(0,.7,2)}],
      [.42,{torso:pose(-1,-.3,-2),'foot-right':pose(0,-1.3,5)}],
      [.63,{torso:pose(-.5,0,-1),'foot-right':pose(.4,-.3,1)}], [1,{}],
    ]},
    finDrift: {duration:2800,frames:[
      [0,{}],[.14,{tail:pose(0,0,-7),head:pose(-.4,.3,-1)}],
      [.31,{tail:pose(0,0,5),figure:pose(-.9,-.7,-1),'arm-left':pose(0,0,5)}],
      [.5,{tail:pose(0,0,-5),figure:pose(-1.6,-1.35,-.4),head:pose(0,-.5,1),'arm-left':pose(0,0,-4)}],
      [.68,{tail:pose(0,0,4),figure:pose(-1.3,-.8,1),'arm-left':pose(0,0,3)}],
      [.86,{tail:pose(0,0,-2),figure:pose(-.45,-.25,.45)}],[1,{}],
    ]},
    perchHop: {duration:1700,frames:[
      [0,{}], [.18,{torso:pose(0,1),head:pose(.8,0,2)}],
      [.34,{figure:pose(2,-3,2),'foot-left':pose(0,-1,-4),'foot-right':pose(0,-1,4),shadow:pose(2,0,0,.8,.9)}],
      [.46,{figure:pose(3,0,1),torso:pose(0,1),shadow:pose(3)}],
      [.58,{figure:pose(3),shadow:pose(3)}],
      [.74,{figure:pose(1.5,-2.5,-2),shadow:pose(1.5,0,0,.85,.92)}],
      [.85,{torso:pose(0,.7)}], [1,{}],
    ]},
    perchLook: {duration:680,frames:[
      [0,{}], [.36,{head:pose(-1,-2,-6)}], [.62,{head:pose(-1,-1.5,-5)}], [1,{}],
    ]},
    tilt: {duration:1800,frames:[
      [0,{}], [.35,{head:pose(1.5,-1,8),torso:pose(0,0,3),wave:pose(0,0,-12)}],
      [.65,{head:pose(1.5,-1,8)}], [1,{}],
    ]},
    preen: {duration:2380,frames:[
      [0,{}],[.16,{head:pose(-1,1,-4),torso:pose(0,0,-4),'arm-left':pose(0,0,-14)}],
      [.33,{head:pose(-1.5,1.4,-4),'arm-left':pose(0,0,-27),tail:pose(0,0,8)}],
      [.5,{head:pose(-1,0,-2),'arm-left':pose(0,0,-18)}],
      [.66,{head:pose(-1.5,1.2,-4),'arm-left':pose(0,0,-28),tail:pose(0,0,5)}],
      [.86,{torso:pose(0,-.5,2),head:pose(0,-.5,1)}],[1,{}],
    ]},
    doze: {duration:3200,frames:[
      [0,{}],[.21,{head:pose(1,1.4,4),torso:pose(0,1,2)}],
      [.47,{head:pose(1,1,4),torso:pose(0,0,2),tail:pose(0,0,-4)}],
      [.72,{head:pose(1,1.5,3),torso:pose(0,1,2)}],
      [.86,{head:pose(0,-1,-2),torso:pose(0,-.5,-1)}],[1,{}],
    ]},
    // Read the letter, glance up, adjust the frame, then return to the page.
    work: {duration:4200,frames:[
      [0,{}],[.12,{torso:pose(0,1,1),head:pose(1,1.4,4),bag:pose(0,0,-17)}],
      [.32,{head:pose(-.5,1.3,2),bag:pose(0,0,-14)}],
      [.46,{head:pose(1,1,3),bag:pose(0,0,-16)}],
      [.57,{head:pose(-1,-.5,-3),torso:pose(0,-.5,-2)}],
      [.69,{head:pose(-.5,-1,-3),'arm-left':pose(0,0,-27)}],
      [.74,{head:pose(0,-1.4,-2),'arm-left':pose(0,0,-28)}],
      [.85,{head:pose(0,.5,1),'arm-left':pose(0,0,-6)}],[1,{}],
    ]},
    peek: {duration:2000, frames:[
      [0,{}], [.12,{head:pose(-2,0,-6)}],
      [.28,{torso:pose(-2,0,-5),head:pose(-3,-1,-7),wave:pose(0,0,9)}],
      [.5,{torso:pose(-2,0,-5),head:pose(-3,-1,-7)}],
      [.65,{head:pose(2,0,5),torso:pose(0,0,2)}],
      [.84,{head:pose(0,0,-2),torso:pose(0,0,-1)}], [1,{}],
    ]},
    stretch: {duration:2300,frames:[
      [0,{}], [.16,{figure:pose(0,2,0,1.05,.94),head:pose(0,1,2)}],
      [.36,{figure:pose(0,-2,0,.96,1.05),'arm-left':pose(0,-1,38),wave:pose(0,-1,-40),head:pose(0,-2,-4)}],
      [.55,{figure:pose(0,-2,-3,.97,1.04),'arm-left':pose(0,-1,32),wave:pose(0,-1,-45)}],
      [.76,{figure:pose(0,1,1,1.035,.97),'arm-left':pose(0,0,-8),wave:pose(0,0,8)}], [1,{}],
    ]},
    greet: {duration:1600,frames:[
      [0,{}], [.1,{figure:pose(0,2,2,1.05,.94),head:pose(-1,1,-4)}],
      [.25,{figure:pose(-2,-3,-5,.98,1.02),head:pose(-2,-1,-5),wave:pose(0,-1,-48),'foot-left':pose(-1,-3,-16)}],
      [.39,{figure:pose(-2,-2,-5),wave:pose(0,0,-18)}],
      [.51,{figure:pose(-2,-2,-4),wave:pose(0,0,-55)}],
      [.63,{wave:pose(0,0,-20),figure:pose(-1,-1,-3)}],
      [.76,{wave:pose(0,0,-42),figure:pose(0,0,-2)}],
      [.9,{figure:pose(0,1,1,1.02,.98),wave:pose(0,0,6)}], [1,{}],
    ]},
    think: {duration:2500,frames:[
      [0,{}], [.14,{head:pose(-2,-1,-7)}],
      [.33,{torso:pose(-1,0,-4),head:pose(-2,-1,-8),wave:pose(-1,-2,-36),'arm-left':pose(0,0,6)}],
      [.53,{torso:pose(-1,0,-4),head:pose(-1,0,-5),wave:pose(-1,-2,-32)}],
      [.69,{head:pose(0,-1,2),wave:pose(0,0,-19)}],
      [.84,{torso:pose(0,0,1),head:pose(0,0,-1),wave:pose(0,0,4)}], [1,{}],
    ]},
    happy: {duration:1500,frames:[
      [0,{}], [.13,{figure:pose(0,3,2,1.09,.88),head:pose(0,1,3)}],
      [.29,{figure:pose(-1,-8,-7,.96,1.04),'foot-left':pose(-2,-2,-18),'foot-right':pose(2,-2,18),'arm-left':pose(0,0,27),wave:pose(0,0,-45),shadow:pose(0,0,0,.7,.8)}],
      [.44,{figure:pose(0,2,1,1.08,.91),shadow:pose(0,0,0,1.08,1)}],
      [.59,{figure:pose(1,-3,4,.99,1.02),wave:pose(0,0,-26),shadow:pose(0,0,0,.87,.9)}],
      [.73,{figure:pose(0,1,-1,1.035,.97),head:pose(0,1.5,3)}],
      [.87,{figure:pose(0,-.5,.5),head:pose(0,-.6,-1)}], [1,{}],
    ]},
  };
  // Fish locomotion and the two final forms use the same bounded scheduler.
  Object.assign(clips, {
    finWave:{duration:1700,frames:[
      [0,{}],[.2,{figure:pose(0,-2,-3),wave:pose(0,-1,-28),tail:pose(0,0,12)}],
      [.4,{figure:pose(0,-2,-3),wave:pose(0,0,-8),tail:pose(0,0,-9)}],
      [.6,{figure:pose(0,-1,2),wave:pose(0,-1,-35),tail:pose(0,0,12)}],[1,{}],
    ]},
    bubbleJoy:{duration:1800,frames:[
      [0,{}],[.18,{figure:pose(0,2,0,1.04,.95)}],
      [.4,{figure:pose(0,-6,-5),wave:pose(0,0,-30),'arm-left':pose(0,0,30),tail:pose(0,0,18),shadow:pose(0,0,0,.75,.8)}],
      [.65,{figure:pose(0,-3,5),tail:pose(0,0,-14)}],[1,{}],
    ]},
    dive:{duration:2500,frames:[
      [0,{}],[.2,{figure:pose(-3,2,-10),tail:pose(0,0,18)}],
      [.43,{figure:pose(0,-7,8),tail:pose(0,0,-15),'flight-left':pose(0,0,-10),'flight-right':pose(0,0,10),shadow:pose(0,0,0,.7,.8)}],
      [.68,{figure:pose(4,-3,5),tail:pose(0,0,12),'flight-left':pose(0,0,-6),'flight-right':pose(0,0,6)}],[1,{}],
    ]},
    soar:{duration:2600,frames:[
      [0,{}],[.18,{figure:pose(0,2,0,1.03,.96)}],
      [.38,{figure:pose(-4,-6,-6),'flight-left':pose(0,0,-16),'flight-right':pose(0,0,16),tail:pose(0,0,-10),shadow:pose(0,0,0,.7,.8)}],
      [.65,{figure:pose(4,-6,6),'flight-left':pose(0,0,-8),'flight-right':pose(0,0,8),tail:pose(0,0,10)}],[1,{}],
    ]},
    phoenix:{duration:2900,frames:[
      [0,{}],[.16,{figure:pose(0,3,0,1.05,.94)}],
      [.34,{figure:pose(-2,-7,-4),'flight-left':pose(0,0,-18),'flight-right':pose(0,0,18),'arm-left':pose(0,0,12),wave:pose(0,0,-6),tail:pose(0,0,-12),leaves:pose(0,0,-7),shadow:pose(0,0,0,.65,.8)}],
      [.5,{figure:pose(0,-7,0),'flight-left':pose(0,0,12),'flight-right':pose(0,0,-12),tail:pose(0,0,7)}],
      [.67,{figure:pose(2,-6,4),'flight-left':pose(0,0,-16),'flight-right':pose(0,0,16),tail:pose(0,0,12)}],
      [.85,{figure:pose(0,1,0,1.03,.97),'arm-left':pose(0,0,20),wave:pose(0,0,-20)}],[1,{}],
    ]},
    kunpeng:{duration:3000,frames:[
      [0,{}],[.17,{figure:pose(-2,2,-3,1.03,.97),tail:pose(0,0,15)}],
      [.35,{figure:pose(-3,-7,-6),'flight-left':pose(0,0,-18),'flight-right':pose(0,0,18),wave:pose(0,0,-20),tail:pose(0,0,-12),shadow:pose(0,0,0,.65,.8)}],
      [.53,{figure:pose(0,-8,0),'flight-left':pose(0,0,-10),'flight-right':pose(0,0,10),tail:pose(0,0,12)}],
      [.72,{figure:pose(4,-5,6),'flight-left':pose(0,0,-18),'flight-right':pose(0,0,18),tail:pose(0,0,-10)}],
      [.87,{figure:pose(0,1,0,1.03,.97)}],[1,{}],
    ]},
  });
  // Compile smooth travel curves once. Playback stays browser-driven: no frame
  // callback or repeated easing that brakes at every intermediate keyframe.
  const smooth = t => { t=Math.max(0,Math.min(1,t)); return t*t*t*(t*(t*6-15)+10); };
  const headingAt = t => 1-2*smooth((t-.30)/.14)+2*smooth((t-.72)/.14);
  // Body weight follows the look, with the tail projection settling last.
  // A rigid shoulder/hip turn carries the chest, wings and letter together.
  const turnWeight = t => {
    for(const [start,direction] of [[.285,1],[.705,-1]]) {
      const u=(t-start)/.15;
      if(u>0 && u<1)return direction*Math.sin(Math.PI*u)**2;
    }
    return 0;
  };
  const travelFrames = swimming => Array.from({length:101},(_,i)=>{
    const t=i/100;
    const legs=[[0,.30,0,-6,1],[.44,.72,-6,6,1],[.86,1,6,0,.5]];
    const leg=legs.find(([a,b])=>t>=a && t<=b);
    let x=t<.44?-6:6, y=0, lean=0, swing=0, left=neutral, right=neutral, tail=0;
    if(leg) {
      const [a,b,from,to,cycles]=leg, u=(t-a)/(b-a), direction=Math.sign(to-from);
      const envelope=Math.sin(Math.PI*u)**2, phase=u*Math.PI*2*cycles;
      x=from+(to-from)*smooth(u);
      if(swimming) {
        y=-1.7*envelope*envelope;
        lean=direction*2.2*envelope;
        tail=8*Math.sin(phase-.45)*envelope;
        swing=6*Math.sin(phase)*envelope;
      } else {
        const stride=Math.sin(phase), lift=2.6*envelope;
        y=-.9*Math.sin(phase)**2*envelope;
        lean=direction*2*envelope;
        left=pose(-direction*1.5*Math.cos(phase)*envelope,-lift*Math.max(0,stride)**2,-7*stride*envelope);
        right=pose(direction*1.5*Math.cos(phase)*envelope,-lift*Math.max(0,-stride)**2,7*stride*envelope);
        swing=-7*stride*envelope;
      }
    }
    const heading=headingAt(t), look=headingAt(Math.min(1,t+.035));
    const weight=turnWeight(t), bodyHeading=headingAt(Math.min(1,t+.015));
    const active=smooth(t/.08)*(1-smooth((t-.92)/.08));
    const roll=(swimming?3.8:4.8)*weight-1.1*bodyHeading*active;
    // Pivot at the hips so the shoulder line, chest and attached objects follow
    // the new direction without flattening the body or sliding the shoulders.
    const torso=pose(.45*weight-.35*bodyHeading*active,
      (swimming?-.65:.45)*Math.abs(weight),roll);
    if(swimming && !leg) {
      // The tail follows the body into a turn and pushes back before release.
      const lag=turnWeight(Math.max(0,t-.035));
      tail=9*lag-4*weight;
      swing=-5*weight;
      y=-.85*Math.abs(weight);
    }
    if(!swimming && !leg) {
      // Keep the supporting foot planted; the other heel follows the weight.
      left=pose(0,-.7*Math.max(0,weight),-2*Math.max(0,weight));
      right=pose(0,.7*Math.min(0,weight),-2*Math.min(0,weight));
    }
    return [t,{heading,look,figure:pose(x,y,lean),torso,
      'foot-left':left,'foot-right':right,
      'arm-left':pose(0,0,swing-roll*.45),tail:pose(0,0,tail)}];
  });
  for (const [collection,delivery] of Object.entries(deliveries)) {
    for (const route of ['nature','ranger']) {
      const fish = route==='ranger';
      for (const side of [-1,1]) {
        const frames = delivery.frames(side,fish);
        const release = collection==='cloud' && fish ? .62 : delivery.release;
        const clip = {frames,collection,release,duration:delivery.duration};
        clips[deliveryClip(collection,route,side)] = clip;
        clips[deliveryClip(collection,route,side,true)] = {...clip,duration:800};
      }
    }
  }
  clips.step={duration:3200,directional:true,frames:travelFrames(false)};
  clips.march={duration:3000,directional:true,frames:clips.step.frames};
  clips.swim={duration:3600,directional:true,frames:travelFrames(true)};
  // The preloader owns the entire flight and landing. Keep the ambient rig off it.
  const rigs = [];
  const enabled = () => !document.hidden && !reduced.matches && !document.body.classList.contains('companion-still') && !document.body.classList.contains('companion-paused') && !document.body.classList.contains('companion-dragging');
  const visible = rig => rig.svg.isConnected && rig.intersecting &&
    (!document.querySelector('dialog[open]') || !!rig.svg.closest('dialog[open]')) &&
    (document.body.classList.contains('assistant-visible') || !rig.svg.closest('#assistant-panel')) &&
    !(orb.contains(rig.svg) && document.body.classList.contains('assistant-visible')) &&
    rig.svg.getClientRects().length && getComputedStyle(rig.svg).visibility !== 'hidden';
  let awakeUntil = 0, awakeTimer = 0, ambientTimer = 0;
  const randomDelay = (min,max) => min + Math.random() * (max-min);
  let gestureAt = performance.now() + randomDelay(22000,34000);
  let activityAt = performance.now();
  // Reading, typing and scrolling postpone larger gestures, without a per-frame loop.
  for (const type of ['pointerdown','keydown','input','scroll']) {
    document.addEventListener(type,()=>{activityAt=performance.now();},{capture:true,passive:true});
  }
  const choose = (items,last) => {
    const choices=items.filter(name=>name!==last);
    return choices[Math.floor(Math.random()*choices.length)];
  };
  const stop = (rig,rest=false) => {
    // Preserve continuous turn progress on interruption, including a partly
    // occluded tail and a face already looking toward the next direction.
    if(!rest) for(const part of ['heading','look']) {
      const node=rig.parts[part], value=getComputedStyle(node).transform;
      node.style.transform=value;
    }
    clearTimeout(rig.timer);
    rig.finite=false;rig.settling=false;
    rig.animations.forEach(anim=>anim.cancel()); rig.animations=[];
    if(rig.welcomeArt) {
      rig.welcomeArt.forEach(node=>node.remove());
      delete rig.welcomeArt;
    }
    if(rest) for(const part of ['heading','look']) rig.parts[part].style.removeProperty('transform');
    delete rig.svg.dataset.motionKind;
    delete rig.svg.dataset.motionClip;
    delete rig.svg.dataset.expression;
    if (rig.svg.dataset.motionActive !== 'false') rig.svg.dataset.motionActive = 'false';
  };
  const transform = p => `translate(${p[0]}px,${p[1]}px) rotate(${p[2]}deg) scale(${p[3]},${p[4]})`;
  const motionKeys = new Map();
  // Match velocity across poses without overshooting a shoulder or grip limit.
  // These bounded samples are cached; the browser still drives every frame.
  const fluidKeys = (keys,duration) => {
    const spans=keys.slice(1).map((key,i)=>key.offset-keys[i].offset);
    const slopes=neutral.map((_,axis)=>{
      const speeds=spans.map((span,i)=>(keys[i+1].value[axis]-keys[i].value[axis])/span);
      return keys.map((_,i)=>{
        if(i===0 || i===keys.length-1 || speeds[i-1]*speeds[i]<=0)return 0;
        const a=2*spans[i]+spans[i-1], b=spans[i]+2*spans[i-1];
        return (a+b)/(a/speeds[i-1]+b/speeds[i]);
      });
    });
    const count=Math.ceil(duration/30);
    const offsets=[...new Set([...keys.map(key=>key.offset),...Array.from({length:count+1},(_,i)=>i/count)])].sort((a,b)=>a-b);
    let segment=0;
    return offsets.map(offset=>{
      while(segment<keys.length-2 && offset>keys[segment+1].offset)segment++;
      const h=spans[segment], t=(offset-keys[segment].offset)/h, t2=t*t, t3=t2*t;
      const value=neutral.map((_,axis)=>(2*t3-3*t2+1)*keys[segment].value[axis]+
        (t3-2*t2+t)*h*slopes[axis][segment]+(-2*t3+3*t2)*keys[segment+1].value[axis]+
        (t3-t2)*h*slopes[axis][segment+1]);
      return {offset,transform:transform(value.map(n=>Math.round(n*1e6)/1e6)),easing:'linear'};
    });
  };
  // A visible reaction has a landing, not a hard cancel. All body parts share
  // one bounded release; the holding wing and letter remain on their carry rig.
  const settle = rig => {
    const priority=['peek','happy'].includes(rig.mode) ? rig.mode : 'off';
    const outfit=[...rig.svg.querySelectorAll('.pet-reward-motion')].filter(node=>node.getClientRects().length);
    const parts=[...new Set([...Object.values(rig.parts),rig.svg.querySelector('.companion-eyes'),...outfit])].filter(Boolean);
    const poseOf=node=>{const css=getComputedStyle(node);return {transform:css.transform,opacity:css.opacity};};
    const starts=parts.map(poseOf);
    const expression=rig.svg.dataset.expression;
    // Outfit loops have their own clocks. Release them with the body instead
    // of freezing a wing, scarf or effect at an arbitrary CSS animation frame.
    rig.svg.dataset.outfitRest='true';
    stop(rig,true);rig.mode='settling';rig.settling=true;
    rig.svg.dataset.motionActive='true';rig.svg.dataset.motionKind='reaction';
    rig.svg.dataset.motionClip='settle';
    if(expression)rig.svg.dataset.expression=expression;
    parts.forEach((node,index)=>{
      const target=poseOf(node);
      if(starts[index].transform===target.transform && starts[index].opacity===target.opacity)return;
      rig.animations.push(node.animate([starts[index],target],
        {duration:420,easing:'cubic-bezier(.22,.65,.3,1)',fill:'none'}));
    });
    rig.timer=setTimeout(()=>{stop(rig,true);rig.mode=priority;refresh();},445);
  };
  const play = (rig,name,entrance=false) => {
    // A direct reaction may share a task with a style change; observe its new route now.
    rig.style=style(rig.svg);
    const start=Object.fromEntries(names.map(part=>[part,getComputedStyle(rig.parts[part]).transform]));
    stop(rig);
    if(!enabled() || !visible(rig)) return;
    delete rig.svg.dataset.outfitRest;
    rig.svg.dataset.motionKind = rig.mode === 'ambient' ? 'ambient' : 'reaction';
    const clipName=profiles[rig.style].reactions[name] || name;
    rig.svg.dataset.motionClip = clipName;
    rig.svg.dataset.motionActive = 'true';
    const clip=entrance ? arrival : clips[clipName];
    rig.finite=name!=='work';
    if (rig.finite && clip.duration>=620 && rig.mode!=='ambient')
      window.mailaiPetDetail?.sampleGesture(rig.svg);
    const finStage=Math.max(1,Math.min(7,Number(rig.stage || document.body.dataset.petStage || 1)));
    rig.svg.dataset.expression = entrance ? 'welcome' : ['greet','salute','happy','victory','deliver','glide','star','bow','beacon','finWave','bubbleJoy','phoenix','kunpeng','soar','showFinish'].includes(clipName) ? 'joy' : ['work','rangerWork','think','dispatch','guard'].includes(clipName) ? 'focus' : 'curious';
    for(const part of names) {
      if(getComputedStyle(rig.parts[part]).display==='none') continue;
      if(['heading','look'].includes(part) && !clip.directional) continue;
      if(part.startsWith('flight-') && Number(rig.stage || document.body.dataset.petStage || 1)<4) continue;
      // Accessories lag the body's turn and rebound after it settles.
      const cacheKey=`${entrance?"arrival":clipName}:${rig.style}:${finStage}:${part}`;
      let keys=motionKeys.get(cacheKey);
      if(!keys) {
        const poses=clip.frames.map(([offset,frame],index)=>{
          let value=frame[part] || neutral;
          if(part==='heading') value=pose(0,0,0,frame.heading,1);
          if(part==='look') value=pose(-2.8*frame.look,0,0);
          if(part==='shadow' && frame.figure && !frame.shadow) {
            const [x,y,roll]=frame.figure;
            const height=Math.min(1,Math.max(0,-y/10));
            value=pose(x*.7+roll*.08,0,0,1-height*.26,1-height*.32);
          }
          // The round body stays rigid; only the face nods inside its silhouette.
          if(['figure','torso','head'].includes(part)) {
            value=[...value];
            value[3]=value[4]=Math.sqrt(value[3]*value[4]);
            if(part==='head') {
              value[0]=Math.max(-1.5,Math.min(1.5,value[0]));
              value[1]=Math.max(-1.5,Math.min(1.5,value[1]));
              value[2]=Math.max(-4,Math.min(4,value[2]));
            }
          }
          // The free wing greets. The holding wing and letter are children of
          // one shoulder rig, so interruption and settling cannot split the grip.
          if(part==='arm-left' && !frame[part] && frame.wave) {
            value=pose(0,frame.wave[1]*.35,Math.max(-28,Math.min(38,-frame.wave[2])));
          }
          if(part==='arm-left') {
            // The free wing also pivots at its shoulder instead of sliding off it.
            value=pose(0,0,Math.max(-28,Math.min(entrance?76:38,value[2])));
            // Longer fins need a smaller stroke: the tip travels farther without
            // making the shoulder jerk or pulling the front fin off the body.
            if(rig.style==='ranger') value[2]*=1-(finStage-1)*.045;
          }
          if(part.startsWith('flight-') && rig.style==='ranger') {
            const stroke=finStage===4 ? .62 : finStage===5 ? .78 : .9;
            value=pose(0,0,value[2]*stroke);
          }
          if(part==='carry') {
            // Never translate a shoulder away from the body. Small rotations lift
            // the letter as a unit; the torso supplies travel, bounce and turns.
            const angle=frame.bag ? frame.bag[2]*.45 : (frame.torso?.[2] || 0)*-.35;
            value=pose(0,0,Math.max(-8,Math.min(5,angle)));
          }
          if((part==='leaves' || part==='tail') && !frame[part]) {
            const previous=clip.frames[Math.max(0,index-1)][1];
            const turn=(previous.figure?.[2] || 0)+(previous.torso?.[2] || 0);
            value=index===clip.frames.length-1 ? neutral : pose(0,0,-turn*(part==='leaves' ? .35 : .8));
          }
          if(part==='tail' && rig.style==='ranger') {
            // A continuous tailstock stays buried in the body as the flukes sway.
            // Translation or large whole-tail swings would expose the root seam.
            value=pose(0,0,Math.max(-10,Math.min(10,value[2])));
          }
          return {offset,value};
        });
        keys=clip.directional ? poses.map(({offset,value})=>({offset,transform:transform(value),easing:'linear'})) : fluidKeys(poses,clip.duration);
        // Keep the shared cache small when trying many stages and outfits.
        if(motionKeys.size>=96)motionKeys.delete(motionKeys.keys().next().value);
        motionKeys.set(cacheKey,keys);
      }
      // Leave stationary parts alone; retain interrupted parts until they settle.
      if((start[part]==='none' || start[part]==='matrix(1, 0, 0, 1, 0, 0)') &&
        keys.every(key=>key.transform===transform(neutral))) continue;
      // Each playback owns its keys: interrupted poses must not enter the cache.
      keys=keys.map(key=>({...key}));
      let entryKeys=null,entryDuration=0;
      // Blend an interrupted pose through the first part of any clip; replacing
      // only its first dense sample would cause a one-frame jump on interaction.
      if(clip.directional || (start[part]!=='none' && start[part]!=='matrix(1, 0, 0, 1, 0, 0)')) {
        const initial=new DOMMatrixReadOnly(start[part]);
        let blendKeys=keys,blendEnd=.08;
        if(name==='work') {
          // Enter a work loop once. Baking an interrupted pose into its repeating
          // keys would snap back to that pose at the start of every cycle.
          const end=keys.findIndex(key=>key.offset>=.08);
          blendKeys=keys.slice(0,end+1).map(key=>({...key}));
          blendEnd=blendKeys.at(-1).offset;
          entryDuration=blendEnd*clip.duration;
          entryKeys=blendKeys;
        }
        blendKeys.forEach(key=>{
          const amount=smooth(key.offset/blendEnd);
          if(amount>=1)return;
          const target=new DOMMatrixReadOnly(key.transform);
          key.transform=`matrix(${['a','b','c','d','e','f'].map(k=>initial[k]+(target[k]-initial[k])*amount).join(',')})`;
        });
        if(entryKeys)entryKeys.forEach(key=>{key.offset/=blendEnd;});
      }
      if(!entrance && name!=='work')keys[0].transform=start[part];
      // Save orientation at the end before releasing its browser animation.
      const anim=rig.parts[part].animate(keys,{duration:clip.duration,fill:['heading','look'].includes(part)?'forwards':'none',iterations:name==='work'?Infinity:1});
      rig.animations.push(anim);
      if(entryKeys)rig.animations.push(rig.parts[part].animate(entryKeys,{duration:entryDuration,fill:'none'}));
    }
    // Add the envelope's small delayed rotation at the grip, and move the
    // reflection opposite to the head turn. Both end with the parent clip.
    if (!entrance && rig.finite && document.documentElement.dataset.petRender==='full'
        && rig.svg.closest('.pet-hero,.assistant-welcome-portrait')) {
      // Independent rotation preserves the fitted scale and each piece's
      // original hinge. The extra motion ends with the initiating gesture.
      if(!clip.collection && CSS.supports('rotate','1deg')) {
        const lag=clip.frames.map(([offset,frame],index,frames)=>{
          const prev=frames[Math.max(0,index-1)][1];
          const tilt=f=>(f.figure?.[2]||0)+(f.torso?.[2]||0)+.4*(f.head?.[2]||0);
          const speed=(tilt(prev)-tilt(frame))*.45+((prev.figure?.[1]||0)-(frame.figure?.[1]||0))*.34;
          return [offset,index && index<frames.length-1?Math.max(-5,Math.min(5,speed)):0];
        });
        for(const [selector,factor] of [['.growth-cap',.38],['.pet-scarf-tail',1.15],['.portrait-satchel',.95],['[data-outfit-piece="pendant"]',.8],['.pet-wing-left',.75],['.pet-wing-right',-.75]]) {
          const piece=rig.svg.querySelector(selector);
          if(!piece?.getClientRects().length || !lag.some(([,v])=>Math.abs(v)>.1))continue;
          const keys=lag.map(([offset,v])=>({offset,rotate:(factor*v)+'deg',easing:'ease-in-out'}));
          rig.animations.push(piece.animate(keys,{duration:clip.duration}));
        }
      }
      if(['peek','think','survey','nod'].includes(clipName) && !document.body.matches('.companion-quiet,.companion-reading')) {
        // Look toward the subject before the head turns, then refocus once.
        const x=clipName==='think'?-.52:.47,y=clipName==='nod'?.42:-.38;
        for(const pupil of rig.svg.querySelectorAll('.portrait-pupil')) {
          rig.animations.push(pupil.animate([0,.12,.53,.72,1].map((offset,i)=>({
            offset,transform:i===1||i===2?`translate(${x}px,${y}px)`:'translate(0,0)',easing:'ease-out'
          })),{duration:clip.duration}));
        }
        const eyes=rig.svg.querySelector('.companion-eyes');
        if(eyes)rig.animations.push(eyes.animate([{scale:'1 1'},{scale:'1 .13',offset:.42},{scale:'1 1'}],
          {duration:148,delay:Math.round(clip.duration*.64),easing:'ease-in-out'}));
      }
      const envelope=rig.svg.querySelector('.companion-bag');
      const glasses=rig.svg.querySelectorAll('.portrait-lens');
      const animate=(node,fn)=>{
        if (!node?.getClientRects().length) return;
        const keys=clip.frames.map(([offset,frame],index)=>{
          const amount=index===0||index===clip.frames.length-1 ? 0 : fn(frame,clip.frames[index-1][1]);
          return {offset,...(node===envelope?{transformOrigin:'78px 79px'}:{}),transform:node===envelope?`rotate(${amount}deg)`:`translateX(${amount}px)`,easing:'ease-in-out'};
        });
        if(keys.some(key=>key.transform!==keys[0].transform))
          rig.animations.push(node.animate(keys,{duration:clip.duration}));
      };
      animate(envelope,(frame,last)=>Math.min(3,Math.max(-3,
        ((last.bag?.[2] || last.torso?.[2] || 0)-(frame.bag?.[2] || frame.torso?.[2] || 0))*.22)));
      for (const glint of glasses) animate(glint,frame=>Math.min(2.1,Math.max(-1.1,
        -(frame.head?.[2]||0)*.25-(frame.figure?.[2]||0)*.13)));
    }
    if(clipName==='doze') {
      const eyes=rig.svg.querySelector('.companion-eyes');
      if(eyes)rig.animations.push(eyes.animate([0,.15,.22,.7,.81,1].map((offset,i)=>({
        offset,transform:'scaleY('+(i===2 || i===3 ? .08 : 1)+')',transformOrigin:'55px 54px',
      })),{duration:clip.duration}));
    }
    if(entrance)unfoldLetter(rig);
    if (clip.collection==='cloud') {
      // Both wings use the same local shoulder axes under mirrored parents.
      // Drive the worn feathers, which replace the native flight wings.
      const rest = pose(0,0,-10,.7,.76);
      // The authored clip table is finite. Cache feather samples alongside each
      // clip so replaying it or trying another outfit allocates no new curves.
      clip.sailKeys ??= fluidKeys(clip.frames.map(([offset,frame])=>({offset,value:frame.sail || rest})),clip.duration)
        .filter(key=>key.offset>=clip.frames[1][0]);
      for (const wing of rig.svg.querySelectorAll('.pet-wing-left,.pet-wing-right')) {
        const first = {offset:0,transform:getComputedStyle(wing).transform};
        rig.animations.push(wing.animate([first,...clip.sailKeys],{duration:clip.duration,fill:'forwards'}));
      }
    } else if (clip.collection) {
      const star = clip.collection==='star';
      const fabric = rig.svg.querySelector(star?'.pet-star-mantle':'.pet-scarf-tail');
      const fabricKeys = star ? [
        {offset:0,transform:'scale(1)'},{offset:.26,transform:'scale(.80,.96)'},
        {offset:.5,transform:'scale(1.15,.79)'},{offset:.68,transform:'scale(1.13,.85)'},
        {offset:.88,transform:'scale(.96,1.04)'},{offset:1,transform:'scale(1)'}
      ] : [
        {offset:0,transform:getComputedStyle(fabric).transform},{offset:.40,transform:'rotate(6deg)'},
        {offset:.62,transform:'rotate(21deg)'},{offset:.79,transform:'rotate(12deg)'},
        {offset:.91,transform:'rotate(-5deg)'},{offset:1,transform:'rotate(-2deg)'}
      ];
      rig.animations.push(fabric.animate(fabricKeys.map(key=>({...key,easing:'ease-in-out',
        transformOrigin:star?'56px 65px':'39px 77px'})),{duration:clip.duration}));
    }
    if(rig.mode==='ambient' && clipName!=='doze') {
      const eyes=rig.svg.querySelector('.companion-eyes');
      if(eyes) rig.animations.push(eyes.animate([
        {offset:0,transform:'scaleY(1)'},{offset:.35,transform:'scaleY(1)'},
        {offset:.40,transform:'scaleY(.12)'},{offset:.46,transform:'scaleY(1)'},
        {offset:1,transform:'scaleY(1)'},
      ],{duration:clip.duration,fill:'none'}));
    }
    if(name!=='work')rig.timer=setTimeout(()=>{
      if(rig.mode!=='ambient' && rig.mode!=='preview' && enabled() && visible(rig)) {
        settle(rig);return;
      }
      if(rig.mode==='ambient') {
        stop(rig,true);rig.mode='off';refresh();
      } else {
        // Keep the state priority until it expires, but release every animation.
        stop(rig,true);
        if(rig.mode==='manual' || (rig.mode==='peek' && performance.now()>=awakeUntil)) rig.mode='off';
        refresh();
      }
    },clip.duration+25);
  };
  const quiet=()=>document.body.classList.contains('companion-quiet');
  let perchBlink;
  const blinkAtLedge=(svg,delay=0)=>{
    const eyes=svg.querySelector('.companion-eyes');
    if(eyes) perchBlink=eyes.animate([{scale:'1 1'},{scale:'1 .12'},{scale:'1 1'}],
      {duration:150,delay,easing:'ease-in-out'});
  };
  const idleRigs = () => enabled() && !quiet() && !document.body.matches('.companion-no-idle,.companion-reading') ? rigs.filter(rig=>!rig.welcome && !rig.svg.closest('.compose-perch.active') && visible(rig) && rig.mode==='off'
    && (document.documentElement.dataset.petRender!=='economy' || rig.svg.closest('.pet-showcase'))) : [];
  let scheduledHabitat = null;
  const scheduleAmbient = () => {
    const candidates = idleRigs();
    const habitat = candidates.find(rig => rig.svg.closest('.pet-showcase .pet-hero'));
    if (habitat !== scheduledHabitat) {
      clearTimeout(ambientTimer); ambientTimer=0; scheduledHabitat=habitat;
    }
    if(!candidates.length || rigs.some(rig=>rig.mode!=='off') || previewRig) {
      clearTimeout(ambientTimer);ambientTimer=0;return;
    }
    if(ambientTimer) return;
    const detail = document.documentElement.dataset.petRender;
    const interval = detail==='economy' ? [14000,19000] : detail==='balanced' ? [4500,7400] : [950,2200];
    const delay = habitat ? (habitat.lastMicro ? randomDelay(...interval) : 260) : randomDelay(8000,15000);
    ambientTimer=setTimeout(()=>{
      ambientTimer=0;
      const candidates=idleRigs();
      const rig=habitat || candidates.find(item=>item.svg.closest('.pet-hero-portrait,.compose-perch')) || candidates[0];
      if(!candidates.includes(rig) || previewRig) return;
      const now=performance.now(), route=style(rig.svg);
      if(rig.svg.closest('.compose-perch')) {
        // A quiet blink between edits, never a full-body idle gesture.
        if(now-activityAt>3000) blinkAtLedge(rig.svg);
        scheduleAmbient();return;
      }
      const browsing=rig.svg.closest('[data-pet-view="shop"]');
      const large=now>=gestureAt && now-activityAt>=15000 && !browsing;
      const profile=profiles[route];
      let choices=large ? profile.gestures : profile.micro;
      if (habitat) {
        if (large) choices=route==='ranger' ? ['swim','survey','doze'] : ['perchHop','peek','preen','doze'];
        else choices=route==='ranger' ? ['finDrift','nod'] : ['breathe','tilt','perchShift'];
      }
      const name=habitat && !rig.lastMicro && !large ? choices[0] : choose(choices,large ? rig.lastGesture : rig.lastMicro);
      if(large) {rig.lastGesture=name;gestureAt=now+randomDelay(22000,34000);}
      else rig.lastMicro=name;
      rig.mode='ambient';play(rig,name);
      if(large) document.dispatchEvent(new CustomEvent('mailai:companion-idle',{detail:{svg:rig.svg}}));
    },delay);
  };
  const refresh = () => {
    rigs.forEach(rig=>{
      if (rig === previewRig) {
        if (enabled() && visible(rig)) return;
        stopPreview();
      }
      if((quiet() && !rig.svg.closest('#companion-growth-dialog') && rig.mode!=='posting') ||
          (rig.mode==='ambient' && document.body.matches('.companion-no-idle,.companion-reading'))) {
        rig.welcomePending=0;rig.svg.removeAttribute('data-welcome-pending');
        if(rig.mode!=='off'||rig.svg.dataset.motionActive==='true'){rig.mode='off';stop(rig,true);}
        return;
      }
      const nextStyle=style(rig.svg), changed=rig.style!==nextStyle;
      rig.style=nextStyle;
      // The welcome portrait is event-driven: one greeting per opening, then
      // no ambient timer, background work loop or shared wake reaction.
      if(rig.welcomePending && (!enabled() || performance.now()>rig.welcomePending)) rig.welcomePending=0;
      if(rig.welcome) {
        // IntersectionObserver can arrive a paint after opening. Avoid flashing
        // the resting pose before the closed envelope on a recreated view.
        const ready=rig.welcomePending && visible(rig);
        rig.svg.toggleAttribute('data-welcome-pending',!!rig.welcomePending && !rig.intersecting);
        if(ready) {
          rig.welcomePending=0;rig.reactedAt=performance.now();
          rig.mode='manual';play(rig,'greet',!rig.svg.closest('.assistant-conversation-guide'));return;
        }
      }
      let mode='off';
      if(!enabled() || !visible(rig)) mode='off';
      else if(rig.mode==='posting' && !changed) mode='posting';
      else if(rig.welcome) mode=rig.mode==='manual' && !changed ? 'manual' : 'off';
      else if(document.body.classList.contains('companion-working') || rig.svg.closest('.state-thinking,.compose-ai-panel.is-thinking')) mode='work';
      else if(rig.svg.closest('.companion-finished')) mode='happy';
      else if(performance.now() < awakeUntil) mode='peek';
      else if(rig.mode==='manual' && !changed) mode='manual';
      else if(rig.mode==='ambient' && !changed) mode='ambient';
      if(mode===rig.mode && !changed) return;
      if(mode==='off' && enabled() && visible(rig) && !changed) {
        // State expiry must not cut a wave, swim or landing in half. Hidden,
        // reduced-motion and background states still cancel immediately.
        if(rig.settling || (rig.finite && rig.svg.dataset.motionActive==='true')) return;
        if(rig.svg.dataset.motionActive==='true') {settle(rig);return;}
      }
      rig.mode=mode;
      if(mode==='off') {stop(rig,true);return;}
      play(rig,mode);
    });
    scheduleAmbient();
  };
  const wake = () => {
    if (!enabled() || quiet()) return;
    // A new interaction can arrive after a finite peek ends but before its
    // wake window expires. Restart only on this explicit wake, never in idle.
    for(const rig of rigs) if(rig.mode==='peek' && rig.svg.dataset.motionActive==='false') rig.mode='off';
    awakeUntil = performance.now() + 3500;
    clearTimeout(awakeTimer);
    awakeTimer = setTimeout(() => { awakeUntil = 0; refresh(); }, 3500);
    refresh();
  };
  const signature = (stage=Number(document.body.dataset.petStage)||1,route=style()) =>
    (route==='ranger' ? ['finWave','swim','dispatch','bubbleJoy','dive','soar','kunpeng'] : ['greet','step','deliver','happy','glide','bow','phoenix'])[Math.max(0,Math.min(6,stage-1))];
  const react = (name='greet', target) => {
    if(!enabled()) return false;
    const rig=rigs.find(item=>visible(item) && (!target || target.contains(item.svg)) && item.svg.closest('.pet-hero-portrait')) ||
      rigs.find(item=>visible(item) && (!target || target.contains(item.svg)));
    if(!rig || (quiet() && !rig.svg.closest('#companion-growth-dialog')) || rig.mode==='work' || rig.mode==='posting' || document.body.classList.contains('companion-working')) return false;
    const clip=name==='signature' ? signature() : name;
    if(!clips[clip]) return false;
    awakeUntil=0;clearTimeout(awakeTimer);clearTimeout(ambientTimer);ambientTimer=0;
    rig.mode='manual';play(rig,clip);return true;
  };
  // On the habitat stage a try-on temporarily owns the existing rig, so its
  // delivery can blend from the current pose without two clocks animating it.
  let previewRig=null;
  const stopPreview=svg=>{
    if(!previewRig || (svg && previewRig.svg!==svg))return;
    const current=previewRig;
    previewRig=null;
    const fitting=current.svg.closest('[data-wardrobe-stage]');
    if (fitting) fitting.dataset.previewPlaying='false';
    stop(current,true);
    current.mode='off';
    delete current.stage;
    if (!rigs.includes(current)) delete current.svg.dataset.motionActive;
    scheduleAmbient();
  };
  const preview=(svg,stage,name='signature')=>{
    stopPreview();
    if(!enabled() || !svg?.isConnected || svg.dataset.rewardVisible!=='true')return false;
    const collection = svg.closest('[data-collection-look]')?.dataset.collectionLook ?? document.body.dataset.petCollection;
    const route=style(svg);
    const dressDelivery = ['deliver','collectionPost'].includes(name) && Object.hasOwn(deliveries,collection);
    const clip = dressDelivery ? deliveryClip(collection,route,-1) :
      name==='signature'?signature(stage,route):name==='travel'?(route==='ranger'?'swim':'march'):name;
    if(!clips[profiles[route].reactions[clip] || clip])return false;
    previewRig=rigs.find(rig=>rig.svg===svg) || {svg,parts:Object.fromEntries(names.map(part=>[part,svg.querySelector(`.companion-${part}`)])),animations:[],timer:0,intersecting:true};
    previewRig.intersecting=true;
    previewRig.stage=stage;
    previewRig.mode='preview';
    play(previewRig,clip);
    const fitting=svg.closest('[data-wardrobe-stage]');
    if (fitting) fitting.dataset.previewPlaying='true';
    const current=previewRig;
    if (dressDelivery) void holdLetter(current,clip).released.then(letter=>{
      if (letter && previewRig===current && enabled()) flyFromWing(current,letter,-1);
    });
    setTimeout(()=>{if(previewRig===current && current.animations.length===0)stopPreview();},clips[profiles[route].reactions[clip] || clip].duration+40);
    return true;
  };
  function post(target, destination, quick=false, paperArt='') {
    const rig=rigs.find(item=>target.contains(item.svg) && visible(item));
    if(!rig || !enabled())return null;
    const bounds=target.getBoundingClientRect();
    const side=destination.x < bounds.left+bounds.width/2 ? -1 : 1;
    const name=deliveryClip(document.body.dataset.petCollection,style(),side,quick);
    rig.mode='posting';
    play(rig,name);
    const {released,draw}=holdLetter(rig,name,paperArt);
    return {released,cancel(){
      if(rig.mode==='posting' && rig.animations.includes(draw)){
        stop(rig,true);rig.mode='off';refresh();
      }
    }};
  }
  function holdLetter(rig,name,paperArt='') {
    const beat = clips[name].release ?? releaseBeat;
    const arm=rig.parts['arm-left'];
    const ns='http://www.w3.org/2000/svg';
    const grip=document.createElementNS(ns,'g');
    grip.setAttribute('transform','translate(-2 72)');
    grip.innerHTML='<g class="companion-post-letter"><rect x=".6" y=".6" width="26.8" height="17.8" rx="2.4" fill="#fff4ce" stroke="#658d80" stroke-width="1.2"/><path d="m1.5 2 12.5 9L26.5 2" fill="#fff9e7" stroke="#789b88" stroke-width="1.2" stroke-linejoin="round"/><circle cx="14" cy="10.5" r="1.8" fill="#cc9061"/></g>';
    arm.prepend(grip);
    const paper=grip.firstElementChild;
    if(paperArt)paper.innerHTML=paperArt;
    const letter=rig.svg.querySelector('.companion-bag');
    const seal=rig.svg.querySelector('.growth-collection-seal');
    // The satchel is its own outfit slot. Take only the letter and its seal.
    const from=new DOMPoint(68,80).matrixTransform(letter.getScreenCTM()).matrixTransform(grip.getScreenCTM().inverse());
    const pickup=`translate(${from.x-14}px,${from.y-9.5}px) rotate(8deg)`;
    if(!paperArt && seal.getClientRects().length && getComputedStyle(seal).display!=='none'){
      const badge=seal.cloneNode(true);
      badge.removeAttribute('class');
      badge.setAttribute('transform','translate(-55 -71)');
      badge.style.setProperty('--pet-seal-color',getComputedStyle(seal).getPropertyValue('--pet-seal-color'));
      paper.lastElementChild.replaceWith(badge);
    }
    const duration=clips[name].duration;
    for(const node of [letter,seal]){
      rig.animations.push(node.animate([
        {opacity:1,offset:0},{opacity:1,offset:.25},{opacity:0,offset:.33},
        {opacity:0,offset:.86},{opacity:1,offset:1},
      ],{duration}));
    }
    const draw=paper.animate([
      {opacity:0,transform:pickup,offset:0},
      {opacity:0,transform:pickup,offset:.25/beat},
      {opacity:1,transform:pickup,offset:.33/beat,easing:'cubic-bezier(.3,0,.2,1)'},
      {opacity:1,transform:'rotate(-8deg)',offset:.51/beat},
      {opacity:1,transform:'none',offset:1},
    ],{duration:duration*beat,fill:'both'});
    rig.animations.push(draw);
    const released=draw.finished.then(()=>{
      const matrix=paper.getScreenCTM();
      if(!matrix || !paper.isConnected || !['posting','preview'].includes(rig.mode))return null;
      const {x,y}=new DOMPoint(14,9.5).matrixTransform(matrix);
      return {x,y,width:28*Math.hypot(matrix.a,matrix.b),angle:Math.atan2(matrix.b,matrix.a)*180/Math.PI,art:paper.innerHTML};
    },()=>null).finally(()=>grip.remove());
    return {released,draw};
  }
  // The fitting room has no mailbox destination. Follow through for a short
  // distance in SVG coordinates, so the letter also scales with its portrait.
  function flyFromWing(rig,letter,side) {
    const svg=rig.svg;
    const ns='http://www.w3.org/2000/svg';
    const matrix=svg.getScreenCTM();
    if (!matrix) return;
    const point=new DOMPoint(letter.x,letter.y).matrixTransform(matrix.inverse());
    const paper=document.createElementNS(ns,'g');
    paper.innerHTML=letter.art;
    const scale=letter.width/(28*Math.hypot(matrix.a,matrix.b));
    const angle=letter.angle-Math.atan2(matrix.b,matrix.a)*180/Math.PI;
    const origin=`translate(${point.x}px,${point.y}px)`;
    const shape=`rotate(${angle}deg) scale(${scale}) translate(-14px,-9.5px)`;
    svg.append(paper);
    const flight=paper.animate([{transform:origin+' '+shape,opacity:1},
      {transform:origin+` translate(${side*48}px,-22px) `+shape,opacity:0}],
      {duration:360,easing:'ease-out'});
    rig.animations.push(flight);
    flight.finished.then(()=>paper.remove(),()=>paper.remove());
  }
  async function rehearseCorner() {
    const rig=rigs.find(item=>orb.contains(item.svg) && visible(item));
    if (!rig || !enabled()) return;
    const side=orb.getBoundingClientRect().x>innerWidth/2?-1:1;
    const gesture=post(orb,{x:side<0?0:innerWidth});
    const letter=await gesture?.released;
    if (letter && rig.mode==='posting' && visible(rig)) flyFromWing(rig,letter,side);
  }
  window.mailaiCompanionMotion = {wake,react,post,signature,preview,stopPreview,rehearseCorner,scan:()=>scan()};
  let greetingAt=-Infinity;
  const greet=event=>{
    if(quiet())return;
    const rig=rigs.find(item=>item.svg.closest('#assistant-orb,.assistant-mini,.compose-perch,.assistant-welcome-portrait')?.contains(event.target));
    if(rig?.svg.closest('.compose-perch')) {
      if(!enabled() || !visible(rig) || rig.mode!=='off' || performance.now()-rig.reactedAt<1200) return;
      rig.reactedAt=performance.now();
      rig.mode='manual';play(rig,'perchLook');return;
    }
    if(rig?.welcome) {
      if(!enabled() || !visible(rig) || rig.mode!=='off' || performance.now()-rig.reactedAt<3000) return;
      rig.welcomePending=0;rig.reactedAt=performance.now();
      rig.mode='manual';play(rig,style()==='ranger'?'nod':'tilt');return;
    }
    if(!rig || !enabled() || !visible(rig) || rig.mode==='posting' || rig.mode==='work' || rig.mode==='happy' ||
      (rig.mode==='manual' && rig.finite && rig.svg.dataset.motionActive==='true') || performance.now()-greetingAt<2200) return;
    // Greet is the wake gesture here. Don't start and immediately discard a peek.
    greetingAt=performance.now();rig.mode='peek';play(rig,'greet');wake();
  };
  // The artwork intentionally ignores pointer events. Listen on its actual
  // button as well so a real mouse/keyboard greeting works, not just SVG events.
  orb.addEventListener('pointerenter',greet);
  orb.addEventListener('focusin',greet);
  // The launcher still occupies a rectangle when its opacity is zero. Combine
  // actual viewport intersection with the chat state before running any rig.
  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const rig = rigs.find(item=>item.svg===entry.target);
      if (rig) rig.intersecting = entry.isIntersecting;
    }
    refresh();
  });
  function scan() {
    for(let i=rigs.length-1;i>=0;i--) if(!rigs[i].svg.isConnected) {
      stop(rigs[i]);intersection.unobserve(rigs[i].svg);rigs.splice(i,1);
    }
    document.querySelectorAll('.companion-art .mail-companion,.assistant-mini .mail-companion,.compose-perch .mail-companion,.pet-hero-portrait .mail-companion').forEach(svg=>{
      if(svg.closest('.app-preloader') || rigs.some(rig=>rig.svg===svg)) return;
      const rig={svg,parts:Object.fromEntries(names.map(name=>[name,svg.querySelector(`.companion-${name}`)])),animations:[],timer:0,mode:'off',style:'',intersecting:false,lastMicro:'',lastGesture:''};
      rig.welcome=!!svg.closest('.assistant-welcome-portrait');
      rig.reactedAt=-Infinity;
      rig.welcomePending=rig.welcome && enabled() && document.body.classList.contains('assistant-visible') && svg.getClientRects().length ? performance.now()+2000 : 0;
      rigs.push(rig);stop(rig);intersection.observe(svg);
      const host=svg.closest('.companion-art,.assistant-mini,.compose-perch');
      host?.addEventListener('pointerenter',greet);host?.addEventListener('focusin',greet);
    });
    refresh();
  }
  let chatOpen = document.body.classList.contains('assistant-visible');
  // Lift the portrait behind the ledge once per compose session. Paws stay
  // planted, and resuming the app or changing an outfit never replays it.
  let composing=false, perchArrival;
  const sync = () => {
    const writing=document.body.classList.contains('compose-open');
    if(!writing || !enabled() || quiet()) {
      perchArrival?.cancel();perchBlink?.cancel();
      perchArrival=perchBlink=undefined;
    } else if(!composing && document.documentElement.dataset.petRender!=='economy') {
      const portrait=document.querySelector('#btn-compose-ai .mail-companion');
      if(portrait?.getClientRects().length) {
        perchArrival=portrait.animate([
          {translate:'0 58%'},{translate:'0 -2%',offset:.77},{translate:'0 0'}
        ],{duration:340,easing:'cubic-bezier(.22,.7,.28,1)'});
        blinkAtLedge(portrait,245);
      }
    }
    composing=writing;
    const open = document.body.classList.contains('assistant-visible');
    const opened = open && !chatOpen;
    chatOpen = open;
    if (!enabled()) {
      stopPreview();
      clearTimeout(awakeTimer); awakeTimer = 0; awakeUntil = 0;
      gestureAt=performance.now()+randomDelay(22000,34000);
    }
    for(const rig of rigs) if(rig.welcome) {
      if(!open || !enabled() || ((opened || rig.welcomePending) && !rig.svg.getClientRects().length)) rig.welcomePending=0;
      else if(opened) rig.welcomePending=performance.now()+2000;
    }
    if (opened && !rigs.some(rig=>rig.welcome)) wake();
    refresh();
  };
  // Ignore panel sizing and transition markers. Only hiding the panel
  // or switching its content can change which portrait is visible.
  const panelView=classes=>(classes||'').split(/\s+/).filter(name=>name==='hidden'||name.startsWith('secretary-show-')).join(' ');
  const observer=new MutationObserver(records=>{
    if(records.some(({target,oldValue})=>target.id!=='assistant-panel' || panelView(oldValue)!==panelView(target.className))) sync();
  });
  observer.observe(document.body,{attributes:true,attributeFilter:['class','data-pet-style']});
  observer.observe(root,{attributes:true,attributeFilter:['class']});
  document.querySelectorAll('.assistant-panel,.compose-ai-panel').forEach(el=>observer.observe(el,{attributes:true,attributeFilter:['class'],attributeOldValue:true}));
  reduced.addEventListener('change',sync);
  document.addEventListener('visibilitychange',sync);
  document.addEventListener('mailai:foreground-changed',sync);
  window.addEventListener('resize',refresh);
  document.addEventListener('mailai:pet-detail',event=>{
    if (!event.detail?.change) return;
    clearTimeout(ambientTimer);ambientTimer=0;
    scheduleAmbient();
  });
  document.addEventListener('mailai:companion-journal',scan);
  document.addEventListener('mailai:assistant-portrait',scan);
  scan();
  sync();
})();
