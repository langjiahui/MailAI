/* Local personality: bounded reactions and opt-in, disposable audio. No polling. */
(() => {
  const t = key => mailaiT(`pet.life.${key}`) || MAILAI_UI_COPY[`pet.life.${key}`]?.[0] || '';
  const ranger = () => document.body.dataset.petStyle === 'ranger';
  const stored = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; } };
  const soundKey = 'mailai-companion-sound', chatterKey = 'mailai-companion-chatter';
  let sound = stored(soundKey,'off') === 'on', chatter = stored(chatterKey,'on') !== 'off';
  let bubbleTimer = 0, lastSpoken = -Infinity, lastSound = -Infinity, audio = null, audioTimer = 0;
  let line = '', idleLine = 0, lastInteraction = -Infinity, lastAction = '';
  let reactionEpoch = 0;
  const focusKey='mailai.pet.focusUntil';
  const habitsKey='mailai.pet.focus.v2';
  const durations=['15','30','60','today'];
  function readHabits() {
    let value;
    try {value=JSON.parse(stored(habitsKey,'{}'));}catch{}
    const time=(v,fallback)=>typeof v==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)?v:fallback;
    return {duration:durations.includes(value?.duration)?value.duration:'30',
      start:time(value?.start,'09:00'),end:time(value?.end,'18:00'),
      schedule:value?.schedule===true,gestures:value?.gestures!==false,
      skip:Number(value?.skip)||0};
  }
  let habits=readHabits(), focusUntil=Number(stored(focusKey,0)), focusTimer, lastArrival=-Infinity;
  let quietUntil=0;
  const quiet=()=>quietUntil>Date.now();
  function saveHabits() {
    try {localStorage.setItem(habitsKey,JSON.stringify(habits));}
    catch {say('focusLocal',true);}
  }
  function scheduledWindow(now) {
    if(!habits.schedule||habits.start===habits.end)return {};
    const at=(value,day)=>{
      const date=new Date(now);
      date.setDate(date.getDate()+day);
      date.setHours(...value.split(':').map(Number),0,0);
      return date.getTime();
    };
    const overnight=habits.start>habits.end;
    for(const day of [-1,0,1]) {
      const start=at(habits.start,day), end=at(habits.end,day+Number(overnight));
      if(now<start)return {next:start};
      if(now<end)return {end:habits.skip===end?0:end,next:end};
    }
    return {};
  }
  function focusLabel() {
    const minutes=Math.max(1,Math.ceil((quietUntil-Date.now())/60000));
    return quiet()?t('resumeFocus')+' · '+t('minutesLeft').replace('{0}',minutes):t('focusStart');
  }
  const clockLabel=time=>new Intl.DateTimeFormat(currentI18nLanguage(),{hour:'2-digit',minute:'2-digit'}).format(time);
  function syncFocus() {
    clearTimeout(focusTimer);
    const now=Date.now(),slot=scheduledWindow(now);
    if(!Number.isFinite(focusUntil)||focusUntil<=now||focusUntil-now>26*3600000)focusUntil=0;
    quietUntil=Math.max(focusUntil,slot.end||0);
    document.body.classList.toggle('companion-quiet',quiet());
    document.body.classList.toggle('companion-no-idle',!habits.gestures);
    const button=document.querySelector('[data-pet-life-action="focus"]');
    let next=slot.next||Infinity;
    if(quiet()) {
      ++reactionEpoch;dismiss();silence();
      next=Math.min(next,quietUntil);
      if(button?.closest('dialog[open]') && foreground())next=Math.min(next,now+(quietUntil-now)%60000+20);
    }
    if(Number.isFinite(next)&&foreground())focusTimer=setTimeout(syncFocus,Math.max(30,next-now));
    if(button) {
      button.setAttribute('aria-pressed',String(quiet()));
      const panel=button.closest('.pet-focus');
      const scheduled=!!slot.end;
      const skipped=slot.next && habits.skip===slot.next;
      const note=panel.querySelector('[data-pet-focus-info]');
      note.hidden=!quiet()&&!skipped;
      note.textContent=quiet()?t(scheduled && focusUntil<=slot.end?'focusAuto':'focusManual').replace('{0}',clockLabel(quietUntil)):
        skipped?t('focusSkipped').replace('{0}',clockLabel(slot.next)):'';
      button.textContent=scheduled?t('skipScheduled'):focusLabel();
      panel.querySelector('[data-pet-stop-schedule]').hidden=!scheduled;
      panel.querySelector('select').hidden=quiet();
      for(const el of panel.querySelectorAll('[data-pet-habit]')) {
        const value=habits[el.dataset.petHabit];
        if(el.type==='checkbox')el.checked=value;
        else if(document.activeElement!==el)el.value=value;
        if(el.matches('select'))el.disabled=quiet();
      }
    }
  }
  function focusControls() {
    const field=(key,type)=>`<label>${esc(t('focus.'+key))}<input type="${type}" data-pet-habit="${key}" ${type==='checkbox'?(habits[key]?'checked':''):`value="${habits[key]}"`}></label>`;
    return `<div class="pet-setting-row pet-focus"><div><b>${esc(t('focus'))}</b><p>${esc(t('focusHelp'))}</p></div>
      <div class="pet-focus-times"><select aria-label="${esc(t('duration'))}" data-pet-habit="duration" ${quiet()?'disabled':''}>
        ${durations.map(d=>`<option value="${d}" ${d===habits.duration?'selected':''}>${esc(t('focus.'+d))}</option>`).join('')}
      </select><button type="button" data-pet-life-action="focus" aria-pressed="${quiet()}">${esc(focusLabel())}</button></div>
      <div class="pet-focus-session"><small data-pet-focus-info role="status" hidden></small>
        <button type="button" data-pet-life-action="unschedule" data-pet-stop-schedule hidden>${esc(t('unschedule'))}</button></div>
      <details class="pet-habits"><summary data-pet-habits>${esc(t('habits'))}</summary>
        ${field('gestures','checkbox')}${field('schedule','checkbox')}
        <div>${field('start','time')}${field('end','time')}</div>
        <small>${esc(t('hoursHint'))}</small>
      </details></div>`;
  }
  document.addEventListener('change',event=>{
    const field=event.target,key=field.dataset?.petHabit;
    if(!key||!Object.hasOwn(habits,key))return;
    if(field.type==='time'&&!field.value){field.value=habits[key];return;}
    habits[key]=field.type==='checkbox'?field.checked:field.value;
    if(['start','end','schedule'].includes(key))habits.skip=0;
    saveHabits();syncFocus();
  });
  // Keep manual controls available while the reader or editor is active.
  let quietWorkTimer=0;
  function readingOrTyping(event) {
    if(!event.target.closest?.('.reading-pane,#compose-modal'))return;
    document.body.classList.add('companion-reading');
    dismiss();clearTimeout(quietWorkTimer);
    quietWorkTimer=setTimeout(()=>document.body.classList.remove('companion-reading'),35000);
  }
  document.addEventListener('input',readingOrTyping,true);
  document.addEventListener('scroll',readingOrTyping,{capture:true,passive:true});
  const resting=()=>document.body.matches('.companion-reading,.companion-no-idle');
  function arrival() {
    if(!foreground() || quiet() || resting() || !motionAllowed() || performance.now()-lastArrival<90000 ||
       document.documentElement.dataset.petRender==='economy' ||
       document.body.matches('.assistant-visible,.companion-working') ||
       document.querySelector('dialog[open],#compose-modal:not(.hidden)') ||
       root.matches('.state-thinking,.state-danger,.state-warn,.companion-finished')) return;
    if(window.mailaiCompanionMotion?.react('deliver',orb)) lastArrival=performance.now();
  }
  const orb = document.getElementById('assistant-orb');
  const root = document.getElementById('mail-assistant');
  const bubble = document.createElement('span');
  bubble.className = 'companion-life-bubble'; bubble.hidden = true;
  // The launcher's accessible name already describes its function. Ambient
  // copy is decorative; deliberate interactions use the journal's live status.
  bubble.setAttribute('aria-hidden','true'); orb.append(bubble);
  const foreground = () => !document.hidden && !document.body.classList.contains('companion-paused');
  const dismiss = () => { clearTimeout(bubbleTimer); bubbleTimer=0; bubble.hidden=true; };
  const silence = () => {
    clearTimeout(audioTimer); audioTimer=0;
    const previous=audio; audio=null;
    if(previous && previous.state!=='closed') void previous.close().catch(()=>{});
  };
  function say(key, deliberate=false) {
    if(!foreground()) return;
    const status=document.querySelector('#companion-growth-dialog[open] [data-pet-life-status]');
    if(deliberate && status) {
      status.dataset.i18n = `pet.life.${key}`;
      status.textContent = t(key);
      return;
    }
    if(quiet() || document.body.classList.contains('companion-reading') || !chatter || document.querySelector('dialog[open],.assistant-nudge:not(.hidden),#companion-update:not([hidden])') || document.body.classList.contains('assistant-visible') ||
       root.matches('.state-thinking,.state-warn,.state-danger') || document.body.classList.contains('companion-working') ||
       getComputedStyle(orb).visibility==='hidden' || !orb.getClientRects().length || performance.now()-lastSpoken<90000) return;
    line=key;lastSpoken=performance.now();bubble.textContent=t(key);bubble.hidden=false;
    clearTimeout(bubbleTimer);bubbleTimer=setTimeout(dismiss,4800);
  }
  async function chime(kind='hello', deliberate=false) {
    if(quiet() || !sound || !foreground() || audio || (!deliberate && performance.now()-lastSound<15000)) return false;
    const Audio=window.AudioContext || window.webkitAudioContext;
    if(!Audio) return false;
    let context;
    try {
      context=new Audio();audio=context;lastSound=performance.now();
      // Closing even a suspended context bounds the device lifetime.
      audioTimer=setTimeout(silence,1300);
      await context.resume();
      if(audio!==context || !foreground() || !sound || context.state!=='running') return false;
      const notes=kind==='evolved' ? [523.25,659.25,783.99] : kind==='done' ? [659.25,783.99] : [523.25,659.25];
      notes.forEach((frequency,index)=>{
        const start=context.currentTime+index*.12, gain=context.createGain(), oscillator=context.createOscillator();
        oscillator.type=ranger() ? 'triangle' : 'sine';oscillator.frequency.value=frequency*(ranger() ? .75 : 1);
        gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(ranger() ? .025 : .035,start+.018);
        gain.gain.exponentialRampToValueAtTime(.0001,start+.19);
        oscillator.connect(gain);gain.connect(context.destination);oscillator.start(start);oscillator.stop(start+.21);
        oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
      });
      return true;
    } catch (_) { if(audio===context) silence(); return false; }
  }
  const motionAllowed = () => !matchMedia('(prefers-reduced-motion: reduce)').matches && !document.body.classList.contains('companion-still');
  const afterLayout = callback => {
    const epoch=++reactionEpoch;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(epoch===reactionEpoch && foreground()) callback();
    }));
  };
  function controls(mode = 'all') {
    if(mode==='home')return `<section class="pet-life pet-life-home" aria-label="${esc(t('title'))}"><p class="pet-life-status" data-pet-life-status role="status" aria-live="polite"></p><div class="pet-life-actions"><button type="button" class="pet-primary" data-pet-life-action="hello">${xiaoyouIcon('smile')}${esc(t('hello'))}</button><button type="button" data-pet-life-action="signature">${xiaoyouIcon('spark')}${esc(t('signature'))}</button></div></section>`;
    if(mode==='settings')return `<section class="pet-life-settings" aria-label="${esc(t('title'))}">${focusControls()}<div class="pet-setting-row"><div><b>${esc(t('soundLabel'))}</b><p>${esc(t('soundHelp'))}</p></div><button type="button" class="pet-switch" data-pet-life-action="sound" aria-label="${esc(t('soundLabel'))}" aria-pressed="${sound}"><span class="pet-switch-track" aria-hidden="true"></span><span data-pet-switch-label>${esc(t(sound?'on':'off'))}</span></button></div><label class="pet-setting-row pet-chatter-setting"><span><b>${esc(t('chatter'))}</b><small>${esc(t('chatterHelp'))}</small></span><span class="pet-toggle"><input type="checkbox" role="switch" data-pet-life-chatter ${chatter?'checked':''}><span class="pet-switch-track" aria-hidden="true"></span></span></label></section>`;
    return `<section class="pet-life" aria-label="${esc(t('title'))}"><div class="pet-life-heading"><b>${esc(t('title'))}</b><span>${esc(t('rhythm'))}</span></div><p class="pet-life-status" data-pet-life-status role="status" aria-live="polite">${esc(t('intro'))}</p><div class="pet-life-actions"><button type="button" data-pet-life-action="hello">${xiaoyouIcon('smile')}${esc(t('hello'))}</button><button type="button" data-pet-life-action="signature">${xiaoyouIcon('spark')}${esc(t('signature'))}</button><button type="button" data-pet-life-action="sound" aria-pressed="${sound}">${esc(t(sound?'soundOn':'soundOff'))}</button></div><label class="pet-life-preference"><input type="checkbox" data-pet-life-chatter ${chatter?'checked':''}>${esc(t('chatter'))}</label><small>${esc(t('energy'))}</small></section>`;
  }
  function syncControls() {
    const button=document.querySelector('[data-pet-life-action="sound"]');
    if(button) {
      const label=button.querySelector('[data-pet-switch-label]');
      if(label)label.textContent=t(sound?'on':'off');else button.textContent=t(sound?'soundOn':'soundOff');
      button.setAttribute('aria-pressed',String(sound));
    }
    const checkbox=document.querySelector('[data-pet-life-chatter]');if(checkbox)checkbox.checked=chatter;
  }
  function save(key,value) {
    try {localStorage.setItem(key,value?'on':'off');return true;}
    catch (_) {say('saveFailed',true);return false;}
  }
  document.addEventListener('click', event=>{
    const button=event.target.closest('[data-pet-life-action]');
    if(!button || !foreground()) return;
    const action=button.dataset.petLifeAction;
    if(action==='unschedule') {
      habits.schedule=false;habits.skip=0;saveHabits();syncFocus();
      document.querySelector('[data-pet-life-action="focus"]')?.focus();return;
    }
    if(action==='focus') {
      if(quiet()) {
        focusUntil=0;habits.skip=scheduledWindow(Date.now()).end||0;saveHabits();
      } else {
        focusUntil=habits.duration==='today'?new Date().setHours(24,0,0,0):Date.now()+Number(habits.duration)*60000;
      }
      try {localStorage.setItem(focusKey,String(focusUntil));} catch {say('focusLocal',true);}
      syncFocus();
      return;
    }
    if(action==='sound') {
      if(!save(soundKey,!sound)) return;
      sound=!sound;syncControls();
      say(sound?'soundEnabled':'soundDisabled',true);
      if(sound&&!quiet()) void chime('hello',true).then(played=>{if(!played && sound && foreground()) say('soundUnavailable',true);});
      else silence();
      return;
    }
    if(action===lastAction && performance.now()-lastInteraction<1800) return;
    lastAction=action;
    lastInteraction=performance.now();
    const stage=Math.max(1,Math.min(7,Number(document.body.dataset.petStage)||1));
    if(!motionAllowed()) {say('still',true);return;}
    if(document.body.classList.contains('companion-working')) {say('busy',true);return;}
    const portrait=document.querySelector('.pet-hero-portrait');
    portrait?.scrollIntoView({block:'nearest',behavior:'instant'});
    // Let visibility observers see the newly revealed portrait before playing.
    // Audio is unlocked directly by the click, within the browser's gesture.
    void chime('hello',true);
    afterLayout(()=>{
      if(!portrait?.isConnected || !portrait.closest('dialog[open]')) return;
      if(!window.mailaiCompanionMotion?.react(action==='signature'?'signature':'greet',portrait)) {
        say(motionAllowed()?'busy':'still',true);
        return;
      }
      say(action==='signature'?`${ranger()?'rangerStage':'stage'}${stage}`:ranger()?'rangerHelloReply':'helloReply',true);
    });
  });
  document.addEventListener('change',event=>{
    if(!event.target.matches('[data-pet-life-chatter]')) return;
    if(save(chatterKey,event.target.checked)) chatter=event.target.checked;
    syncControls();if(!chatter)dismiss();
  });
  // All automatic feedback comes from existing app state, never a new timer.
  document.addEventListener('mailai:companion-idle',event=>{
    if(event.detail?.svg.closest('#assistant-orb')) say(`${ranger()?'rangerIdle':'idle'}${idleLine++%3}`);
  });
  document.addEventListener('mailai:companion-milestone',event=>{
    dismiss();
    if(quiet() || document.body.classList.contains('companion-reading'))return;
    if(!event.detail?.evolved && habits.gestures)afterLayout(()=>window.mailaiCompanionMotion?.react('happy'));
    say(event.detail?.wish?'wish':event.detail?.evolved?'evolved':'goal',true);
    void chime(event.detail?.evolved?'evolved':'done');
  });
  let finished=false;
  new MutationObserver(()=>{
    const now=root.classList.contains('companion-finished');
    if(now && !finished) {say('done');void chime('done');}
    finished=now;
    if(document.body.classList.contains('companion-working') || root.matches('.state-thinking,.state-warn,.state-danger')) dismiss();
  }).observe(root,{attributes:true,attributeFilter:['class']});
  const pause=()=>{if(!foreground()) {++reactionEpoch;dismiss();silence();}};
  new MutationObserver(()=>{
    pause();
    if(document.body.classList.contains('assistant-visible') || document.body.classList.contains('companion-working')) dismiss();
  }).observe(document.body,{attributes:true,attributeFilter:['class']});
  document.addEventListener('visibilitychange',pause);
  document.addEventListener('mailai:foreground-changed',pause);
  window.addEventListener('pagehide',()=>{dismiss();silence();});
  document.addEventListener('mailai:companion-journal',()=>{++reactionEpoch;dismiss();silence();});
  document.addEventListener('mailai:language-changed',()=>{syncFocus();syncControls();if(!bubble.hidden)bubble.textContent=t(line);});
  window.addEventListener('storage',event=>{
    if(event.key===habitsKey || event.key===null) {habits=readHabits();syncFocus();}
    if(event.key===focusKey || event.key===null) {
      focusUntil=Number(stored(focusKey,0));syncFocus();
    }
    if(event.key!==soundKey && event.key!==chatterKey && event.key!==null) return;
    sound=stored(soundKey,'off')==='on';chatter=stored(chatterKey,'on')!=='off';
    if(!sound)silence();if(!chatter)dismiss();syncControls();
  });
  let petStep = 0;
  function pet(portrait = document.querySelector('.pet-hero-portrait')) {
    if (!foreground() || performance.now() - lastInteraction < 900) return false;
    lastInteraction = performance.now();
    const stage = Math.max(1, Math.min(7, Number(document.body.dataset.petStage) || 1));
    if (!motionAllowed()) { say('still', true); return false; }
    if (document.body.classList.contains('companion-working')) { say('busy', true); return false; }
    const clips = ranger() ? ['finWave', 'bubbleJoy', 'nod', 'signature'] : ['greet', 'happy', 'tilt', 'signature'];
    const lines = ranger() ? ['rangerHelloReply', 'rangerIdle0', 'rangerIdle1', `rangerStage${stage}`] : ['helloReply', 'idle0', 'idle1', `stage${stage}`];
    const index = petStep++ % clips.length;
    void chime(clips[index] === 'signature' ? 'done' : 'hello', true);
    afterLayout(() => {
      if (!portrait?.isConnected || !portrait.closest('dialog[open]')) return;
      // Keep the spoken response without interrupting a nuzzle already in progress.
      if (!portrait.querySelector('[data-pat-side]') && !window.mailaiCompanionMotion?.react(clips[index], portrait)) {
        say(motionAllowed() ? 'busy' : 'still', true);
        return;
      }
      say(lines[index], true);
    });
    return true;
  }
  syncFocus();
  document.addEventListener('visibilitychange',syncFocus);
  window.addEventListener('focus',syncFocus);
  window.addEventListener('blur',()=>clearTimeout(focusTimer));
  document.addEventListener('mailai:companion-journal',syncFocus);
  document.addEventListener('mailai:foreground-changed',syncFocus);
  window.mailaiCompanionLife={controls,pet,arrival,syncFocus};
})();
