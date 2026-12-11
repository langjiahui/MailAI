/* Client-wide pet journal. Foreground activity only; no email content is sent. */
(() => {
  const t = (name, ...args) => {
    const key = `pet.${name}`;
    const copy = mailaiT(key) || MAILAI_UI_COPY[key]?.[0] || name;
    return copy.replace(/\{(\d+)\}/g, (_, index) => String(args[index] ?? ''));
  };
  const owner = () => activeMailAccount()?.id || '';
  const label = (name, ...args) => esc(t(name, ...args));
  const stageName = stage => t(`${state?.style === 'ranger' ? 'rangerStage' : 'stage'}${stage}`);
  const stageHint = stage => label(`${state?.style === 'ranger' ? 'rangerHint' : 'stageHint'}${stage}`);
  const numerals = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  const duration = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const dateLabel = (value, dayOnly = false) => {
    const date = new Date(dayOnly ? value+'T12:00:00' : value);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(currentI18nLanguage(), dayOnly ? {dateStyle:'medium'} : {dateStyle:'medium',timeStyle:'short'}).format(date);
  };
  const post = body => ({method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  let appearanceReturn = null;
  let state = null, account = '', revision = 0, tab = 'home', dialog, returnFocus;
  let dressTab = 'shop', growthTab = 'today';
  const spaceFor = name => ['shop','wardrobe'].includes(name) ? 'dress' : ['today','journey','history'].includes(name) ? 'growth' : name;
  const focusTab = name => (dialog.querySelector(`[data-pet-tab="${name}"]`) || dialog.querySelector(`[data-pet-section="${spaceFor(name)}"]`))?.focus({preventScroll:true});
  let busy = false, tickBusy = false, pending = null, clicks = 0, lastClick = 0;
  let outfitPending = null, shopReceipt = null, earnReturn = false, shopReturnScroll = 0;
  let lastInput = performance.now(), lastSample = performance.now(), reading = null;
  let lastRefresh = 0, refreshAccount = '', purchaseIntent = null, feedback = null, renderKey = '';
  let previewItem = 'sparkles', previewPlaying = true, previewOpen = false, previewStage = null, shopFilter = 'all', shopCategory = 'all', previewMode = 'combined', previewAdvanced = false;
  let collectionId = 'post', shopPage = 0, journeyStage = null, shelfSize = 6, previewOrigin = null;
  const decorSlots = ['frame','typeface','pointer'];
  const isWorkspaceItem = item => item.slot === 'theme' || decorSlots.includes(item.slot);
  let selectedDecor = 'stamp_edge';
  const decorChangeKey = 'mailai-workspace-decor-changed';
  let decorDirty = false;
  const outfitSlots = ['head','face','neck','body','bag','back'];
  const itemSlot = item => item.equip_slot || state?.items.find(entry=>entry.id===item.id)?.equip_slot || item.slot;
  const outfits = look => outfitSlots.map(slot=>look[slot]).filter(Boolean).join(' ') || look.accessory || '';
  const collectionFor = look => state?.collections?.find(set=>set.items.every(id=>Object.values(look).includes(id)))?.id || '';
  const collection = () => state?.collections?.find(set=>set.id===collectionId);
  const shelfCapacity = () => { const width=dialog.getBoundingClientRect().width; return width>860?9:width>680?6:4; };
  let giftDraft = '', giftPreview = null, giftError = '', giftErrorKey = '', giftBusy = false;
  let giftPending = '', giftFileName = '', giftReadRevision = 0, giftOperation = '';
  let giftOutfitItems=[];
  let wardrobeSelected='', wardrobeTrials={}, lastTrialItem='', wardrobeConfirm='', wardrobeOrigin=null, outfitUndo=null, collectionActual=false;
  let comparingTrial = false, stagePetIndex = 0;
  let studioStyle = '', cornerScale = false;
  const activeTrials = () => [...wardrobeSlots,'consumable'].map(slot => {
    const id = wardrobeTrials[slot];
    return id && state?.items.find(entry => entry.id === id && !entry.owned && itemSlot(entry) === slot);
  }).filter(Boolean);
  const clearTrials = () => { wardrobeTrials = {}; lastTrialItem = ''; comparingTrial = false; };
  function flashWardrobeStage() {
    if (!motionAllowed()) return;
    const flash = dialog?.querySelector('.pet-stage-flash');
    flash?.animate([
      {opacity:0, transform:'scale(.72)'},
      {opacity:.88, offset:.32},
      {opacity:0, transform:'scale(1.18)'}
    ], {duration:460, easing:'cubic-bezier(.2,.8,.2,1)'});
  }
  const cleanGiftCode = code => String(code).replace(/\s+/g,'').replace(/^\uFEFF+/,'');
  try { giftPending = localStorage.getItem('mailai-companion-gift-pending') || ''; giftDraft = giftPending; } catch (_) {}
  const saveGiftPending = code => {
    giftPending = code;
    try { code ? localStorage.setItem('mailai-companion-gift-pending',code) : localStorage.removeItem('mailai-companion-gift-pending'); } catch (_) {}
  };
  function editGift(code = '', file = '') {
    ++giftReadRevision; giftDraft = code; giftFileName = file; giftPreview = null;
    giftError = ''; giftErrorKey = ''; previewOpen = false; message('');
  }
  function focusGift(selector, scroll = false) {
    if (!dialog?.open || tab !== 'gifts') return;
    const node = dialog.querySelector(selector);
    if (scroll) node?.scrollIntoView({block:'nearest'});
    node?.focus({preventScroll:true});
  }
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const motionAllowed = () => !motionPreference.matches && !document.body.classList.contains('companion-still');
  // Keep the original decoration ID so equipped and purchased copies remain valid.
  const paperPressId = 'ink_ripple';
  const paperPresses = new Map();
  let heldPress;
  const shadeControls = [
    '.email-item', '.nav-item', '.sidebar-account-head', '.saved-account', 'summary',
    '[role="tab"]', '[role="option"]', '[role^="menuitem"]', '[aria-haspopup="menu"]',
    '#system-tabs button', '.secretary-tabs button', '.pet-decor-options button',
    '.pet-primary-nav button', '.pet-backpack-item'
  ].join(',');
  function clearPaperPresses() {
    for (const press of paperPresses.values()) removePaperPress(press);
  }
  function removePaperPress(press) {
    if (paperPresses.get(press.button) !== press) return;
    press.animation?.cancel();
    press.shade?.remove();
    delete press.button.dataset.paperPress;
    paperPresses.delete(press.button);
    if (heldPress === press) heldPress = undefined;
  }
  function paperShade(button, bounds, style) {
    const shade = document.createElement('span');
    shade.className = 'workspace-paper-shade';
    shade.setAttribute('aria-hidden', 'true');
    (button.closest('dialog[open]') || document.body).append(shade);
    const origin = shade.getBoundingClientRect();
    const scale = origin.width || 1;
    Object.assign(shade.style, {
      left:(bounds.left - origin.left) / scale + 'px', top:(bounds.top - origin.top) / scale + 'px',
      width:bounds.width / scale + 'px', height:bounds.height / scale + 'px',
      borderRadius:style.borderRadius, color:style.color
    });
    return shade;
  }
  function startPaperPress(button, pointerId) {
    if (!button || document.hidden) return;
    if (pointerId !== undefined && heldPress) removePaperPress(heldPress);
    const previous = paperPresses.get(button);
    if (previous) removePaperPress(previous);
    const bounds = button.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const style = getComputedStyle(button);
    const compact = button.offsetWidth <= 48;
    const icon = compact && button.querySelector('svg');
    const hasLabel = button.textContent.trim();
    const useShade = motionPreference.matches || button.matches(shadeControls) || (compact && !icon && !hasLabel);
    const mode = useShade ? 'shade' : icon ? 'icon' : 'button';
    const shade = mode === 'shade' ? paperShade(button, bounds, style) : null;
    const target = shade || icon || button;
    const rest = shade ? {opacity:0} : icon ? {translate:'0 0'} :
      {translate:'0 0',scale:1,filter:'brightness(1)'};
    const down = shade ? {opacity:.13} : icon ? {translate:'0 1px'} :
      {translate:'0 1px',scale:.982,filter:'brightness(.94)'};
    const press = {button, target, shade, rest, down, pointerId};
    button.dataset.paperPress = mode;
    paperPresses.set(button, press);
    if (pointerId !== undefined) {
      heldPress = press;
      press.animation = target.animate([rest, down], {duration:60, easing:'ease-out', fill:'forwards'});
      return;
    }
    press.animation = target.animate([rest, {...down,offset:.27}, rest], {duration:205, easing:'ease-out'});
    press.animation.finished.then(() => removePaperPress(press), () => {});
  }
  function releasePaperPress(event) {
    const press = heldPress;
    if (!press || press.pointerId !== event.pointerId) return;
    heldPress = undefined;
    const current = getComputedStyle(press.target);
    const from = Object.fromEntries(Object.keys(press.down).map(key => [key,current[key]]));
    press.animation.cancel();
    press.animation = press.target.animate([from,press.rest], {duration:150, easing:'ease-out'});
    press.animation.finished.then(() => removePaperPress(press), () => {});
  }
  function paperPressFeedback(event) {
    const pointer = event.type === 'pointerdown';
    if (pointer ? !event.isPrimary || event.button !== 0 : event.detail !== 0 || !event.isTrusted) return;
    const sample = event.target.closest?.('[data-pet-press-sample]');
    if (!sample && document.documentElement.dataset.pointer !== paperPressId) return;
    if (event.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[draggable="true"]')) return;
    const button = event.target.closest?.('button,[role="button"],summary,.email-item');
    if (!button || button.matches(':disabled,[aria-disabled="true"],[aria-busy="true"],[role="switch"],[role="checkbox"],[role="radio"],[role="menuitemcheckbox"],[role="menuitemradio"],.compose-perch,[data-pet-equip=""][data-pet-slot="pointer"]')) return;
    startPaperPress(button, pointer ? event.pointerId : undefined);
  }
  document.addEventListener('pointerdown', paperPressFeedback, {capture:true,passive:true});
  document.addEventListener('pointerup', releasePaperPress, true);
  document.addEventListener('pointercancel', releasePaperPress, true);
  document.addEventListener('click', paperPressFeedback, true);
  window.addEventListener('blur', clearPaperPresses);
  document.addEventListener('scroll', () => {
    for (const press of paperPresses.values()) {
      if (press.shade) removePaperPress(press);
    }
  }, {capture:true,passive:true});
  const previewNote = () => previewMode === 'current' ? 'fittingCurrentHint' : motionAllowed() ? tab === 'gifts' ? 'giftPreviewSafe' : 'previewSafe' : 'previewStatic';
  const motionHosts = new Set();
  const motionVisibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const svg = entry.target;
      svg.dataset.rewardVisible = String(entry.isIntersecting);
      if (!entry.isIntersecting) window.mailaiCompanionMotion?.stopPreview(svg);
      const action = svg.dataset.tryOnAction;
      if (action && entry.isIntersecting) {
        delete svg.dataset.tryOnAction;
        if (dialog?.open && motionAllowed()) window.mailaiCompanionMotion?.preview(svg,state.stage,action);
      }
    }
  });
  function watchRewardMotion() {
    for (const svg of motionHosts) if (!svg.isConnected) { motionVisibility.unobserve(svg); motionHosts.delete(svg); }
    for (const svg of document.querySelectorAll('.mail-companion')) {
      svg.classList.toggle('pet-preview-svg', !!svg.closest('.pet-item-art'));
      if (!motionHosts.has(svg)) {
        svg.dataset.rewardVisible = 'false'; motionHosts.add(svg); motionVisibility.observe(svg);
      }
    }
  }
  function updatePreviewMotion() {
    if(!previewPlaying || !motionAllowed())window.mailaiCompanionMotion?.stopPreview();
    dialog?.querySelectorAll('[data-pet-try-action],[data-pet-set-action],[data-pet-studio-action],[data-pet-corner-post]').forEach(n=>n.disabled=!motionAllowed());
    const art = dialog?.querySelector('.pet-live-art');
    const button = dialog?.querySelector('[data-pet-preview-play]');
    if (art && !art.closest('.pet-backpack-companion')) art.dataset.previewPlaying = String(previewPlaying && motionAllowed());
    if (button) {
      button.disabled = !motionAllowed();
      button.textContent = t(previewPlaying && motionAllowed() ? 'previewPause' : 'previewPlay');
      button.setAttribute('aria-pressed', String(previewPlaying && motionAllowed()));
    }
    const note = dialog?.querySelector('[data-pet-motion-note]');
    if (note) note.textContent = t(previewNote());
  }
  const intents = new Map();
  const intentKey = () => 'mailai-companion-purchase:client';
  function saveIntent(id, intent) {
    intent ? intents.set('client',intent) : intents.delete('client');
    purchaseIntent = intent;
    try {
      intent ? localStorage.setItem(intentKey(),JSON.stringify(intent)) : localStorage.removeItem(intentKey());
      localStorage.removeItem(`mailai-companion-purchase:${id}`);
    } catch (_) {}
  }
  function loadIntent(id) {
    if (intents.has('client')) return intents.get('client');
    try {
      const value = JSON.parse(localStorage.getItem(intentKey()) || localStorage.getItem(`mailai-companion-purchase:${id}`) || 'null');
      if (value && /^[a-z_]+$/.test(value.item) && /^[a-zA-Z0-9-]{8,80}$/.test(value.token)) {
        saveIntent(id,value); return value;
      }
    } catch (_) {}
    return null;
  }
  async function request(path, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    try { return await api(`/api/companion/${path}`,{...options,signal:controller.signal}); }
    catch (error) {
      if (controller.signal.aborted) throw new Error(t('requestTimeout'));
      throw error;
    } finally { clearTimeout(timeout); }
  }
  const learning = new Map();
  const launched = document.getElementById('companion-growth-launch');
  const level = document.getElementById('companion-level');

  function applyRewardTheme(theme) {
    const root=document.documentElement,previous=root.dataset.rewardTheme;
    if (theme) root.dataset.rewardTheme=theme;
    else delete root.dataset.rewardTheme;
    if (previous!==theme) document.dispatchEvent(new CustomEvent('mailai:reward-themechange'));
  }
  function effectiveDecor(slot) {
    if (outfitPending?.path === 'equip' && outfitPending.slot === slot && outfitPending.account === account) return outfitPending.item;
    return state?.equipped[slot];
  }
  function applyDecorations(items = []) {
    for (const slot of decorSlots) {
      const id = effectiveDecor(slot);
      if (id && items.some(item => item.id === id && item.slot === slot && item.owned)) {
        document.documentElement.dataset[slot] = id;
      } else {
        if (slot === 'pointer' && document.documentElement.dataset.pointer) clearPaperPresses();
        delete document.documentElement.dataset[slot];
      }
    }
  }
  function resetAppearance() {
    applyDecorations();
    for (const key of ['petStage','petPalette','petAccessory','petEffect','petStyle','petOutfits','petCollection','petSeal','petHead','petFace','petNeck','petBody','petBag','petBack']) delete document.body.dataset[key];
    applyRewardTheme();
    const themeSummary = document.getElementById('companion-theme-summary');
    if (themeSummary) themeSummary.textContent = t('themeDefault');
    level.textContent = t('level',1);
  }
  function paint() {
    if (!state || account !== owner()) return;
    const body = document.body.dataset;
    body.petStage = String(state.stage);
    body.petStyle = state.style || 'nature';
    body.petPalette = state.equipped.palette || 'mint';
    body.petAccessory = state.equipped.accessory || 'none';
    body.petOutfits = outfits(state.equipped);
    for(const slot of outfitSlots)body['pet'+slot[0].toUpperCase()+slot.slice(1)]=state.equipped[slot] || 'none';
    body.petCollection = collectionFor(state.equipped);
    body.petSeal = state.collections?.find(set=>set.id===body.petCollection)?.complete ? body.petCollection : '';
    body.petEffect = state.equipped.effect || 'none';
    applyDecorations(state.items);
    const theme = state.equipped.theme;
    applyRewardTheme(theme && state.items.some(item=>item.id === theme && item.slot === 'theme' && item.owned) ? theme : undefined);
    const themeSummary = document.getElementById('companion-theme-summary');
    if (themeSummary) {
      themeSummary.removeAttribute('data-i18n');
      themeSummary.textContent = theme ? t('themeCurrent',t(`item.${theme}`)) : t('themeDefault');
    }
    level.textContent = t('level',state.stage);
    if (dialog?.open) render();
  }
  function accept(result, id, rev) {
    if (id !== owner() || id !== account || rev !== revision) return false;
    const previous = state;
    state = result;
    if(outfitUndo&&!sameLook(wardrobeLook(result.equipped),outfitUndo.after))outfitUndo=null;
    if (!result.enabled || (previous && previous.enabled !== result.enabled)) {
      // A preference change in another window must also discard buffered activity.
      clicks = 0; pending = null; learning.clear(); lastSample = 0;
    }
    let notice = '', milestone = null;
    if (previous && result.stage > previous.stage) {
      milestone = {evolved:true};
      const unlocked = result.items.filter(item=>item.stage > previous.stage && item.stage <= result.stage).length;
      notice = t('evolved',stageName(result.stage),unlocked);
      feedback = {copy:notice,until:Date.now()+20000};
      if (!dialog?.open) toast(notice,'success');
    } else if (previous) {
      const goals = result.quests.filter(q=>q.complete && (result.day !== previous.day || !previous.quests.some(old=>old.id === q.id && old.complete)));
      if (goals.length) notice = t('goalsCompleted',goals.map(q=>t(`quest.${q.id}`)).join(' · '));
      else if (result.xp > previous.xp || result.earned > previous.earned) notice = t('earnedNow',Math.max(0,result.xp-previous.xp),Math.max(0,result.earned-previous.earned));
      if (goals.length) milestone = {evolved:false};
      if (goals.length) feedback = {copy:notice,until:Date.now()+20000};
    }
    paint();
    if (milestone) document.dispatchEvent(new CustomEvent('mailai:companion-milestone',{detail:milestone}));
    // Passive rewards update the wallet and milestones without replacing an explicit receipt.
    if (notice && dialog?.open && !shopReceipt && !milestone && spaceFor(tab)==='growth') message(notice);
    return true;
  }
  async function refresh() {
    const id = owner();
    if (!id || busy || refreshAccount === id) return;
    decorDirty = false;
    refreshAccount = id; lastRefresh = performance.now();
    const rev = ++revision;
    try { accept(await request('growth', {accountId:id}), id, rev); }
    catch (error) { if (id === owner() && rev === revision && dialog?.open) message(mailaiSystemMessage(error.message), true); }
    finally {
      if (refreshAccount === id) refreshAccount = '';
      if (decorDirty) void refresh();
    }
  }
  window.addEventListener('storage', event => {
    if (event.key !== decorChangeKey) return;
    decorDirty = true;
    void refresh();
  });
  function checkAccount() {
    const id = owner();
    if (id === account) return;
    account = id; ++revision; pending = null; clicks = 0; reading = null;
    learning.clear(); outfitUndo=null; wardrobeSelected=''; clearTrials(); wardrobeConfirm='';wardrobeOrigin=null; feedback = null; shopReceipt = null; earnReturn = false; renderKey = ''; lastSample = 0; lastRefresh = 0;
    purchaseIntent = loadIntent(id);
    if (id) { paint(); void refresh(); }
    else { state = null; resetAppearance(); if (dialog?.open) dialog.close(); }
  }
  function message(copy, error = false) {
    const node = dialog?.querySelector('[data-pet-message]');
    if (node) { node.textContent = copy; node.classList.toggle('is-error', error); }
  }
  function ensureDialog() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.id = 'companion-growth-dialog';
    dialog.className = 'pet-journal';
    dialog.setAttribute('aria-labelledby', 'pet-journal-title');
    dialog.innerHTML = `<header class="pet-journal-head"><div><h2 id="pet-journal-title"></h2><span class="pet-space-subtitle"></span></div><div class="pet-header-wallet pet-shop-wallet"></div><button type="button" class="modern-close" data-pet-close data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><div class="pet-journal-body"></div><footer class="pet-journal-footer"><span data-pet-message role="status" aria-live="polite"></span><button type="button" class="pet-outfit-undo" data-pet-undo-outfit hidden></button><button type="button" data-pet-appearance-back hidden></button></footer>`;
    document.body.append(dialog);
    new ResizeObserver(()=>{
      if(!dialog.open)return;
      const size=shelfCapacity();
      if(size!==shelfSize){shelfSize=size;shopPage=0;if(tab==='wardrobe'&&!previewOpen){renderKey='';render();}}
    }).observe(dialog);
    dialog.addEventListener('click', async event => {
      if (event.target === dialog) {
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) mailaiDismissDialog(dialog);
        return;
      }
      const button = event.target.closest('button');
      if (!button) {
        if (busy || !state) return;
        const portraitHost = event.target.closest('.pet-home-hero .pet-hero-portrait, .pet-showcase .pet-set-portrait, .pet-backpack-companion .pet-live-art .pet-portrait');
        if (portraitHost) {
          if (tab === 'home') {
            window.mailaiCompanionLife?.pet?.(portraitHost);
          } else {
            const svg = portraitHost.querySelector('.mail-companion');
            const actions = ['greet', 'happy', 'deliver', 'signature'];
            playFittingMotion(actions[stagePetIndex++ % actions.length], svg);
            flashWardrobeStage();
          }
        }
        return;
      }
      if (button.hasAttribute('data-pet-appearance-back')) {
        restoreAppearanceOrigin();render();
        (dialog.querySelector('[data-pet-gift-themes], [data-pet-gift-outfits]') || dialog.querySelector('[data-pet-close]')).focus({preventScroll:true});
        return;
      }
      if (button.dataset.petGo==='themes') {
        await openThemes();
        return;
      }
      if(button.hasAttribute('data-pet-set-compare')) {
        collectionActual=!collectionActual;
        studioStyle='';
        render();
        return;
      }
      if (button.hasAttribute('data-pet-studio-scale') || button.dataset.petPreviewStyle) {
        if (button.dataset.petPreviewStyle) {studioStyle=button.dataset.petPreviewStyle;collectionActual=false;}
        else cornerScale=!cornerScale;
        render();
        return;
      }
      if (button.dataset.petDecor) {
        selectedDecor = button.dataset.petDecor;
        render();
        return;
      }
      if (button.hasAttribute('data-pet-close')) return mailaiDismissDialog(dialog);
      if (button.dataset.petSection) {
        const section=button.dataset.petSection;
        tab=section==='dress'?dressTab:section==='growth'?growthTab:'home';
        const bodyHost = dialog.querySelector('.pet-journal-body');
        if (bodyHost) bodyHost.dataset.petRenderedTab = '';
        previewOpen=false;previewOrigin=null;previewStage=null;earnReturn=false;renderKey='';render();
        dialog.querySelector('.pet-tab-content')?.scrollTo(0,0);
        dialog.querySelector(`[data-pet-section="${section}"]`)?.focus({preventScroll:true});return;
      }
      if (button.dataset.petGo==='shop' && tab==='home') {
        collectionId=button.dataset.petHomeCollection || collectionFor(state.equipped) || collectionId;
        studioStyle='';
      }
      if (button.dataset.petTab || button.dataset.petGo) {
        if (appearanceReturn) restoreAppearanceOrigin();
        if(button.dataset.petTab==='wardrobe'&&button.closest('.pet-task-nav'))shopFilter='all';
        const bodyHost = dialog.querySelector('.pet-journal-body');
        if (bodyHost) bodyHost.dataset.petRenderedTab = '';
        earnReturn=false;tab = button.dataset.petTab || button.dataset.petGo; previewOpen=false;previewOrigin=null;previewStage=null;if(tab==='shop')collectionActual=false;renderKey='';render();
        dialog.querySelector('.pet-tab-content')?.scrollTo(0,0);
        focusTab(tab);
        return;
      }
      if (button.hasAttribute('data-pet-retry')) return refresh();
      if (button.hasAttribute('data-pet-compare-look')) {
        comparingTrial = !comparingTrial;
        render();
        return;
      }
      if (button.dataset.petStudioAction) {
        playFittingMotion(button.dataset.petStudioAction);
        return;
      }
      if(button.hasAttribute('data-pet-trial-end')) {
        if(busy)return;
        const current=state.items.find(i=>i.id===wardrobeSelected);
        const item=(current&&wardrobeTrials[itemSlot(current)])||lastTrialItem||Object.values(wardrobeTrials).at(-1)||'';
        clearTrials();wardrobeConfirm='';renderKey='';render();
        (dialog.querySelector(`[data-pet-preview="${item}"]`)||dialog.querySelector('[data-pet-shop-filter="all"]'))?.focus({preventScroll:true});
        return;
      }
      if(button.dataset.petTrialDrop) {
        if(busy)return;
        const slot=button.dataset.petTrialDrop, dropped=wardrobeTrials[slot];
        delete wardrobeTrials[slot];
        if(!Object.keys(wardrobeTrials).length) clearTrials();
        else if(wardrobeSelected===dropped) wardrobeSelected=Object.values(wardrobeTrials).at(-1)||'';
        wardrobeConfirm='';renderKey='';render();
        (dialog.querySelector(`[data-pet-preview="${wardrobeSelected || dropped}"]`)||dialog.querySelector('[data-pet-shop-filter="all"]'))?.focus({preventScroll:true});
        return;
      }
      if(button.dataset.petTrialSelect) {
        if(busy)return;
        chooseWardrobe(button.dataset.petTrialSelect);
        return;
      }
      if(button.hasAttribute('data-pet-purchase-cancel')) {const item=wardrobeConfirm;wardrobeConfirm='';renderKey='';render();dialog.querySelector(`[data-pet-purchase-open="${item}"]`)?.focus({preventScroll:true});return;}
      if(button.dataset.petPurchaseOpen) {const item=state.items.find(i=>i.id===button.dataset.petPurchaseOpen);if(!item||shopItemState(item).disabled)return;wardrobeConfirm=item.id;renderKey='';render();dialog.querySelector('[data-pet-purchase-cancel]')?.focus({preventScroll:true});return;}
      if(button.dataset.petWardrobeSlot) {const nextSlot=button.dataset.petWardrobeSlot;shopCategory=shopCategory===nextSlot?'all':nextSlot;shopPage=0;wardrobeSelected=shopCategory==='all'?(Object.values(wardrobeTrials).at(-1)||''):(wardrobeTrials[shopCategory]||state.equipped[shopCategory]||'');wardrobeConfirm='';renderKey='';render();dialog.querySelector(`[data-pet-wardrobe-slot="${nextSlot}"]`)?.focus({preventScroll:true});return;}
      if(button.dataset.petBackpackSeries || button.hasAttribute('data-pet-back-collection')) {if(button.dataset.petBackpackSeries){collectionId=button.dataset.petBackpackSeries;collectionActual=false;}tab='shop';clearTrials();wardrobeConfirm='';renderKey='';render();focusTab(tab);return;}

      if (button.hasAttribute('data-pet-gift-context-close')) {giftOutfitItems=[];renderKey='';render();return;}
      if (button.dataset.petShopFilter || button.hasAttribute('data-pet-browse-all')) { if(button.closest('.pet-task-nav')){tab='wardrobe';previewOpen=false;previewOrigin=null;previewStage=null;}shopFilter=button.dataset.petShopFilter || 'all'; if(button.hasAttribute('data-pet-browse-all'))shopCategory='all';shopPage=0;renderKey='';render();dialog.querySelector(`[data-pet-shop-filter="${shopFilter}"]`)?.focus({preventScroll:true});return; }
      if (button.hasAttribute('data-pet-page')) { shopPage=Number(button.dataset.petPage);renderKey='';render();dialog.querySelector('[data-pet-page-select]')?.focus({preventScroll:true});return; }
      if (button.dataset.petSeries) { collectionActual=false;collectionId=button.dataset.petSeries;previewOpen=false;renderKey='';render();dialog.querySelector(`[data-pet-series="${collectionId}"]`)?.focus({preventScroll:true});return; }
      if (button.hasAttribute('data-pet-corner-post')) {
        if (!motionAllowed() || !await mailaiDismissDialog(dialog)) return;
        if (document.body.classList.contains('assistant-visible')) await closeAssistant();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        if (!dialog.open) await window.mailaiCompanionMotion?.rehearseCorner();
        return;
      }
      if (button.dataset.petSetAction) {
        const set=state?.collections.find(s=>s.id===button.dataset.petSetAction);
        if(set && motionAllowed())window.mailaiCompanionMotion?.preview(dialog.querySelector('.pet-set-portrait svg'),state.stage,'collectionPost');
        return;
      }
      if (button.dataset.petJourneyStage || button.dataset.petNextChapter) { journeyStage=Number(button.dataset.petJourneyStage || button.dataset.petNextChapter);renderKey='';render();dialog.querySelector(`[data-pet-journey-stage="${journeyStage}"]`)?.focus({preventScroll:true});return; }
      if (button.hasAttribute('data-pet-back-shelf')) return leavePreview();
      if (button.hasAttribute('data-pet-earn')) {
        shopReturnScroll=dialog.querySelector('.pet-tab-content').scrollTop;
        earnReturn=true;tab='today';renderKey='';render();
        dialog.querySelector('.pet-earn-return')?.scrollIntoView({block:'start'});
        dialog.querySelector('[data-pet-return-shop]')?.focus({preventScroll:true});return;
      }
      if (button.hasAttribute('data-pet-return-shop')) {
        earnReturn=false;tab='wardrobe';renderKey='';render();
        dialog.querySelector('.pet-tab-content').scrollTop=shopReturnScroll;
        const target=previewOpen ? dialog.querySelector('[data-pet-earn],[data-pet-preview-action]:not(:disabled)') || dialog.querySelector('[data-pet-preview-select]') : dialog.querySelector(`[data-pet-shop-filter="${shopFilter}"]`);
        target?.focus({preventScroll:true});return;
      }
      if (button.hasAttribute('data-pet-reset-stage')) {
        previewStage=null;selectPreview(previewItem);
        dialog.querySelector('[data-pet-preview-select]')?.focus({preventScroll:true});return;
      }
      if (button.hasAttribute('data-pet-receipt-close')) {
        shopReceipt=null;renderKey='';render();message('');
        dialog.querySelector(previewOpen?'[data-pet-preview-action]':'[data-pet-tab="shop"]')?.focus({preventScroll:true});return;
      }
      if (button.dataset.petPreviewMode) {
        const playing=previewPlaying;
        selectPreview(previewItem,false,null,button.dataset.petPreviewMode);
        previewPlaying=playing;updatePreviewMotion();
        dialog.querySelector(`[data-pet-preview-mode="${button.dataset.petPreviewMode}"]`)?.focus({preventScroll:true});return;
      }
      if (button.dataset.petTryStage || button.dataset.petJourneyItem) {
        const item = button.dataset.petJourneyItem;
        const stage = Number(button.dataset.petTryStage || button.closest('article').dataset.stage);
        previewOrigin = {tab, scroll:dialog.querySelector('.pet-tab-content').scrollTop,
          selector:item ? `[data-pet-journey-item="${item}"]` : `[data-pet-try-stage="${stage}"]`};
        previewStage = stage;
        previewAdvanced = true;
        previewOpen = true;
        selectPreview(item || '', true, null, item ? 'single' : 'combined');
        return;
      }
      if (button.dataset.petTryAction) {
        previewPlaying=true;updatePreviewMotion();
        window.mailaiCompanionMotion?.preview(dialog.querySelector('.pet-live-art svg'),previewStage || state.stage,button.dataset.petTryAction);return;
      }
      if (button.dataset.petCollection) return selectPreview(button.dataset.petCollection,true,button);
      if (button.dataset.petPreview) return selectPreview(button.dataset.petPreview, true);
      if (button.hasAttribute('data-pet-preview-close')) return leavePreview();
      if (button.hasAttribute('data-pet-preview-play')) {
        previewPlaying = !previewPlaying; updatePreviewMotion(); return;
      }
      if (button.hasAttribute('data-pet-gift-copy')) {
        try { await navigator.clipboard.writeText(state.claim_code); message(t('giftCopied')); }
        catch (_) { dialog.querySelector('[data-pet-claim-code]')?.focus(); dialog.querySelector('[data-pet-claim-code]')?.select(); message(t('giftCopyFallback')); }
        return;
      }
      if (button.hasAttribute('data-pet-gift-import')) return dialog.querySelector('[data-pet-gift-file]')?.click();
      if (button.hasAttribute('data-pet-gift-preview')) return runGift('preview');
      if (button.hasAttribute('data-pet-gift-claim')) return runGift('claim');
      if (button.hasAttribute('data-pet-gift-reconcile')) {
        if (busy || !giftPending) return;
        editGift(giftPending); return runGift('preview');
      }
      if (button.hasAttribute('data-pet-gift-clear')) {
        if (busy) return; editGift(); renderKey = ''; render(); focusGift('[data-pet-gift-code]'); return;
      }
      if (button.hasAttribute('data-pet-gift-wear')) {
        return visitOutfits(giftPreview?.items.map(item=>item.id) || []);
      }
      if (button.dataset.petGiftOutfits) return visitOutfits(state.gifts.find(gift=>gift.id===button.dataset.petGiftOutfits)?.items || []);
      if (busy || !state) return;
      if(button.classList.contains('pet-backpack-item')&&button.dataset.petEquip){wardrobeSelected=button.dataset.petEquip;clearTrials();wardrobeConfirm='';if(state.equipped[button.dataset.petSlot]===button.dataset.petEquip){renderKey='';render();return;}}
      const previewTarget = state.items.find(item => item.id === button.dataset.petPreviewAction);
      if (previewTarget && shopItemState(previewTarget).disabled) return;
      if(previewTarget&&!previewTarget.owned){chooseWardrobe(previewTarget.id);wardrobeConfirm=previewTarget.id;renderKey='';render();dialog.querySelector('[data-pet-purchase-cancel]')?.focus({preventScroll:true});return;}
      let path, payload, notice;
      if(button.hasAttribute('data-pet-undo-outfit')) {
        if(!outfitUndo)return;path='outfit/restore';payload={look:outfitUndo.before,expected:outfitUndo.after};notice=t('backpackUndone');
      } else if (button.hasAttribute('data-pet-enabled')) {
        path = 'preferences'; payload = {enabled:!state.enabled}; notice = payload.enabled ? t('resumed') : t('paused');
        // Discard activity gathered under the previous preference.
        clicks = 0; pending = null; learning.clear(); lastSample = performance.now();
      } else if (button.dataset.petWearCollection) {
        if (wearingCollection(collection())) return;
        path = 'collection'; payload = {collection:button.dataset.petWearCollection}; notice = t('setWorn');
      } else if (button.dataset.petStyle) {
        if(button.dataset.petStyle===state.style)return;
        path = 'style'; payload = {style:button.dataset.petStyle}; notice = t('styleUpdated');
      } else if (button.dataset.petBuy || button.hasAttribute('data-pet-reconcile') || (previewTarget && !previewTarget.owned)) {
        if (purchaseIntent && !button.hasAttribute('data-pet-reconcile')) return;
        path = 'purchase';
        payload = purchaseIntent || {item:button.dataset.petBuy || previewTarget.id,token:crypto.randomUUID()};
        saveIntent(account,payload);
        notice = t(payload.item === 'berry' ? 'fed' : state.items.find(item=>item.id === payload.item)?.slot === 'theme' ? 'themeBought' : 'bought');
      } else if (button.dataset.petSlot || previewTarget?.owned) {
        path = 'equip'; payload = previewTarget ? {slot:itemSlot(previewTarget), item:state.equipped[itemSlot(previewTarget)] === previewTarget.id ? '' : previewTarget.id} : {slot:button.dataset.petSlot, item:button.dataset.petEquip || ''}; notice = t(payload.slot === 'theme' ? payload.item ? 'themeApplied' : 'themeRestored' : 'equipped');
      } else return;
      const previousLook=wardrobeLook(state.equipped);
      let wearClip = '';
      shopReceipt = null;
      const receiptItem = state.items.find(item=>item.id === (path === 'purchase' ? payload.item : path === 'equip' ? payload.item || state.equipped[payload.slot] : ''));
      busy = true; button.disabled = true; button.setAttribute('aria-busy', 'true');
      if ((path === 'equip' && payload.slot !== 'theme') || path === 'purchase') {
        outfitPending = {id:receiptItem?.id || '', item:payload.item, slot:payload.slot, account, path};
      }
      if (path === 'equip' && decorSlots.includes(payload.slot)) applyDecorations(state.items);
      renderKey = ''; render();
      const id = account, rev = ++revision, actionItem = button.dataset.petItemAction || (path==='purchase' ? payload.item : '');
      try {
        const result = await request(path, {...post(payload), accountId:id});
        if (path === 'purchase') saveIntent(id,null);
        if (receiptItem && decorSlots.includes(receiptItem.slot)) {
          try { localStorage.setItem(decorChangeKey, crypto.randomUUID()); } catch (_) {}
        }
        const accepted = accept(result, id, rev);
        if(accepted) {
          if(path==='collection' && tab==='shop' && collectionId===payload.collection) {collectionActual=true;studioStyle='';}
          const after=wardrobeLook(result.equipped);
          if(path==='outfit/restore')outfitUndo=null;
          else if(['equip','purchase','collection'].includes(path)&&!sameLook(previousLook,after))outfitUndo={before:previousLook,after};
          const wornSet=collectionFor(result.equipped);
          if (!sameLook(previousLook,after)) {
            if (wornSet && ['collection','equip','purchase'].includes(path)) wearClip=collectionFittingClips[wornSet];
            else if (path==='outfit/restore' || (path==='equip' && !payload.item)) wearClip='settleOutfit';
            else if (receiptItem) wearClip=fittingClips[itemSlot(receiptItem)];
          }
          if(receiptItem?.id===wardrobeSelected||path==='purchase'||path==='collection'){clearTrials();wardrobeConfirm='';}
        }
        if (accepted && previewOpen && tab === 'wardrobe' && receiptItem?.id === previewItem && receiptItem.slot !== 'consumable') {
          // The completed action must show its saved result, rather than silently
          // trying the selected item back on after it has just been removed.
          previewMode = 'current'; previewStage = null;
        }
        if (id === account && id === owner()) {
          if (receiptItem && decorSlots.includes(receiptItem.slot)) {
            notice = t(result.equipped[receiptItem.slot] === receiptItem.id ? 'decorApplied' : 'decorRemoved', t('item.' + receiptItem.id));
          } else if (receiptItem && receiptItem.slot!=='theme') {
            shopReceipt={item:receiptItem.id,kind:path==='purchase' ? receiptItem.slot==='consumable'?'fed':'bought' : payload.item?'worn':'removed',cost:path==='purchase'?receiptItem.cost:0,balance:result.stamps};
            notice=receiptCopy();
          }
          if (dialog.open) message(notice);
        }
      } catch (error) {
        // Only business/validation rejection resolves this intent. A permission
        // or rate-limit error on a retry says nothing about the original commit.
        if (path === 'purchase' && [400,422].includes(error.status)) saveIntent(id,null);
        if (path === 'equip' && decorSlots.includes(payload.slot)) decorDirty = true;
        if(path==='outfit/restore'&&error.status===400)outfitUndo=null;
        if (id === account && id === owner() && dialog.open) message(path === 'purchase' && purchaseIntent ? t('purchaseUncertain') : mailaiSystemMessage(error.message), true);
      } finally {
        busy = false;
        outfitPending = null;
        if (decorSlots.includes(payload.slot) && state) applyDecorations(state.items);
        renderKey = '';
        if (dialog.open && id === account && id === owner()) {
          render();
          if(wearClip && ((tab==='shop' && collectionActual && collectionId===payload.collection) || (tab==='wardrobe' && !activeTrials().length))) {
            const svg=dialog.querySelector('.pet-hero .mail-companion');
            if(svg && tab==='shop')svg.scrollIntoView({block:'nearest'});
            playFittingMotion(wearClip,svg);
            flashWardrobeStage();
          }
          if(path==='outfit/restore'){const target=dialog.querySelector(tab==='shop'?`[data-pet-wear-collection="${collectionId}"]`:`.pet-shop [data-pet-item-action="${wardrobeSelected}"]`);if(target?.getClientRects().length)target.focus({preventScroll:true});else focusTab(tab);}
          if(path==='collection')dialog.querySelector(`[data-pet-wear-collection="${payload.collection}"]`)?.focus({preventScroll:true});
          if (actionItem && [document.body,dialog].includes(document.activeElement)) {
            const card=dialog.querySelector(`[data-pet-item="${CSS.escape(actionItem)}"]`);
            const target=(previewOpen&&tab==='wardrobe'?dialog.querySelector('[data-pet-preview-action]'):null) || card?.querySelector('button[data-pet-item-action],button[data-pet-buy],button[data-pet-slot]');
            (target && !target.disabled ? target : dialog.querySelector(`[data-pet-shop-filter="${shopFilter}"]`))?.focus({preventScroll:true});
          }
        }
        if (button.isConnected) { button.disabled = false; button.removeAttribute('aria-busy'); }
        if (decorDirty || id !== account || path==='outfit/restore') void refresh();
      }
    });
    dialog.addEventListener('input', event => {
      if (!event.target.matches('[data-pet-gift-code]') || busy) return;
      editGift(event.target.value);
      dialog.querySelector('.pet-gift-result')?.remove();
      const error = dialog.querySelector('[data-pet-gift-error]'); if (error) error.textContent = '';
      const verify = dialog.querySelector('[data-pet-gift-preview]'); if (verify) verify.disabled = !giftDraft.trim();
      const clear = dialog.querySelector('[data-pet-gift-clear]'); if (clear) clear.disabled = !giftDraft;
      event.target.setAttribute('aria-invalid','false');
      const hint = dialog.querySelector('.pet-gift-source summary small'); if (hint) hint.textContent = t('giftInputHint');
    });
    dialog.addEventListener('keydown', event => {
      if (event.target.matches('[data-pet-gift-code]') && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault(); void runGift('preview');
      }
    });
    dialog.addEventListener('change', async event => {
      if (event.target.matches('[data-pet-category]')) {
        shopCategory = event.target.value;
        shopPage = 0;
        const selected = state.items.find(item=>item.id===wardrobeSelected);
        if (selected && !belongsToCategory(selected, shopCategory)) {
          wardrobeSelected = ''; wardrobeConfirm = '';
        }
        renderKey = ''; render();
        dialog.querySelector('[data-pet-category]')?.focus({preventScroll:true});
        return;
      }
      if(event.target.matches('[data-pet-page-select]')) {shopPage=Number(event.target.value);renderKey='';render();dialog.querySelector('[data-pet-page-select]')?.focus({preventScroll:true});return;}
      if (event.target.matches('[data-pet-gift-file]')) {
        const file = event.target.files?.[0]; event.target.value = '';
        if (!file || busy) return;
        editGift(); const read = giftReadRevision, id = account;
        if (file.size > 8192) { giftErrorKey = 'giftFileLarge'; renderKey = ''; render(); focusGift('[data-pet-gift-code]'); return; }
        try {
          const text = await file.text();
          if (read !== giftReadRevision || id !== account || busy) return;
          editGift(text,file.name); renderKey = ''; render();
          await runGift('preview');
        } catch (_) {
          if (read !== giftReadRevision || id !== account) return;
          giftErrorKey = 'giftFileError'; renderKey = ''; render(); focusGift('[data-pet-gift-code]');
        }
        return;
      }
      if (event.target.matches('[data-pet-preview-stage]')) { previewStage=Number(event.target.value);selectPreview(previewItem);dialog.querySelector('[data-pet-preview-stage]')?.focus();return; }
      if (event.target.matches('[data-pet-preview-select]')) selectPreview(event.target.value);
    });
    dialog.addEventListener('close', () => {
      window.mailaiCompanionMotion?.stopPreview();
      document.dispatchEvent(new Event('mailai:companion-journal'));
      if (appearanceReturn) restoreAppearanceOrigin();
      if(tab==='gifts'){tab='home';previewOpen=false;previewOrigin=null;previewStage=null;}
      studioStyle='';
      if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
    });
  }
  function visitOutfits(items) {
    giftOutfitItems=[...items];
    const decor = items.find(id => state.items.some(item => item.id === id && decorSlots.includes(item.slot)));
    if (decor) selectedDecor = decor;
    const first=items.find(id=>state.items.some(item=>item.id===id&&!isWorkspaceItem(item)));
    shopFilter = 'all'; shopCategory='all';previewOpen=false;shopPage=Math.max(0,Math.floor(state.items.filter(item=>!isWorkspaceItem(item)).findIndex(item=>item.id===first)/shelfSize));renderKey = ''; if(first){tab='wardrobe';render();}else openThemes();
    const cards = items.map(item=>dialog.querySelector(`[data-pet-item="${CSS.escape(item)}"]`)).filter(Boolean);
    for (const card of cards) { card.setAttribute('data-gift-focus','true'); card.tabIndex = -1; }
    const card = cards[0];
    card?.scrollIntoView({block:'center'});
    const button = card?.querySelector('button[data-pet-slot]');
    (button && !button.disabled ? button : card)?.focus({preventScroll:true});
  }
  async function runGift(mode) {
    if (busy || !state) return;
    if (!giftDraft.trim()) { giftErrorKey = 'giftEmpty'; renderKey = ''; render(); focusGift('[data-pet-gift-code]'); return; }
    if (mode === 'claim' && (!giftPreview || giftPreview.claimed)) return;
    if (mode === 'claim' && giftPending && cleanGiftCode(giftPending) !== cleanGiftCode(giftDraft)) {
      giftErrorKey = 'giftResolveFirst'; renderKey = ''; render(); focusGift('[data-pet-gift-reconcile]'); return;
    }
    busy = true; giftBusy = true; giftOperation = mode; giftError = ''; giftErrorKey = '';
    const id = account, rev = ++revision, code = giftDraft;
    const isPending = () => giftPending && cleanGiftCode(giftPending) === cleanGiftCode(code);
    if (mode === 'claim') saveGiftPending(code);
    renderKey = ''; render();
    try {
      const result = await request(`gifts/${mode}`, {...post({code}),accountId:id});
      if (id !== account || id !== owner() || rev !== revision) return;
      if (mode === 'preview') {
        if (result.claimed) accept(await request('growth',{accountId:id}),id,rev);
        if (id !== account || id !== owner() || rev !== revision) return;
        giftPreview = result;
      } else {
        accept(result,id,rev); giftPreview = {...giftPreview,claimed:true}; message(t('giftClaimed'));
      }
      if (isPending()) saveGiftPending('');
      if (giftPreview?.claimed) giftPreview.items = giftPreview.items.map(item=>({...item,owned:state.items.some(entry=>entry.id===item.id && entry.owned)}));
    } catch (error) {
      // A definite business rejection must not leave the client unable to use another voucher.
      // Server receipts still prevent duplicates if the original voucher is entered again.
      if ([400,422].includes(error.status) && isPending()) saveGiftPending('');
      if (id === account && id === owner()) giftError = error.message;
    } finally {
      busy = false; giftBusy = false; giftOperation = ''; renderKey = '';
      if (dialog.open) render();
      if (decorDirty || id !== account) void refresh();
      else focusGift(giftError || giftErrorKey ? '[data-pet-gift-code]' : giftPreview?.claimed ? '[data-pet-gift-wear]' : '[data-pet-gift-claim]', true);
    }
  }
  function giftsView() {
    const card = item => {
      const owned = state.items.some(entry=>entry.id === item.id && entry.owned), wearing = state.equipped[itemSlot(item)] === item.id;
      return `<article tabindex="0">${decorSlots.includes(item.slot) ? decorSample(item) : item.slot === 'theme' ? `<div class="pet-theme-preview" data-theme-preview="${item.id}" aria-hidden="true"><div class="pet-theme-mini-bar"><i></i><i></i><i></i></div><div class="pet-theme-mini-nav"><i></i><i></i><i></i></div><div class="pet-theme-mini-mail"><i></i><i></i><i></i></div>${avatar('pet-theme-mini-pet')}</div>` : `<button type="button" class="pet-preview-icon" data-pet-preview="${item.id}" title="${label('previewIcon',t(`item.${item.id}`))}" aria-label="${label('previewIcon',t(`item.${item.id}`))}"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.5"/></svg></button><div class="pet-item-art" data-item-preview="${item.id}" aria-hidden="true">${avatar()}</div>`}<b>${label(`item.${item.id}`)}</b><small>${label(giftPreview.claimed ? 'giftOwned' : owned ? 'giftAlreadyOwned' : 'giftPermanent')}</small>${giftPreview.claimed ? `<button type="button" data-pet-slot="${item.slot}" data-pet-equip="${item.id}" ${busy || !owned || wearing ? 'disabled' : ''}>${label(wearing ? isWorkspaceItem(item) ? 'themeActive' : 'wearing' : decorSlots.includes(item.slot) ? 'decorOn' : item.slot === 'theme' ? 'themeUse' : 'wear')}</button>` : ''}</article>`;
    };
    const error = giftErrorKey ? t(giftErrorKey) : mailaiSystemMessage(giftError);
    const step = giftPreview?.claimed ? 3 : giftPreview ? 2 : 1;
    const preview = giftPreview ? `<section class="pet-gift-result" aria-labelledby="pet-gift-result-title"><div class="pet-gift-success" ${giftPreview.claimed ? '' : 'hidden'} role="status"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg><div><b>${label('giftSuccessTitle')}</b><small>${label('giftSuccessHint')}</small></div></div><div class="pet-section-title"><h3 id="pet-gift-result-title">${esc(giftPreview.title)}</h3><span class="pet-gift-kind">${label(giftPreview.exclusive ? 'giftExclusive' : 'giftCampaign')}</span></div><p class="pet-note">${giftPreview.expires ? label('giftDeadline',new Date(giftPreview.expires*1000).toLocaleString(currentI18nLanguage())) : label('giftNoDeadline')}</p><div class="pet-gift-items">${giftPreview.items.map(card).join('')}</div><section class="pet-live-preview" aria-labelledby="pet-preview-title" ${previewOpen ? '' : 'hidden'}>${previewView()}</section><div class="pet-gift-confirm"><p>${label(giftPreview.claimed ? 'giftSlotHint' : 'giftSafe')}</p><button type="button" class="pet-gift-primary" ${giftPreview.claimed ? 'data-pet-gift-wear' : 'data-pet-gift-claim'} ${busy || (giftPending && cleanGiftCode(giftPending)!==cleanGiftCode(giftDraft)) ? 'disabled' : ''}>${label(giftBusy && giftOperation === 'claim' ? 'giftClaiming' : giftPreview.claimed ? 'giftWearNow' : 'giftClaim')}</button></div></section>` : '';
    return `<section class="pet-gift-panel"><div class="pet-section-title"><span class="pet-gift-free">${label('giftFree')}</span></div><p class="pet-note">${label('giftIntro')}</p><ol class="pet-gift-steps" aria-label="${label('giftSteps')}">${['giftStepCode','giftStepPreview','giftStepWear'].map((name,index)=>`<li ${step===index+1 ? 'aria-current="step"' : ''} class="${index+1<step ? 'is-done' : ''}"><span>${index+1<step ? '✓' : index+1}</span>${label(name)}</li>`).join('')}</ol>${giftPending ? `<div class="pet-gift-pending" role="status"><p>${label(cleanGiftCode(giftPending) !== cleanGiftCode(giftDraft) ? 'giftResolveFirst' : 'giftPending')}</p><button type="button" data-pet-gift-reconcile ${busy ? 'disabled' : ''}>${label('giftReconcile')}</button></div>` : ''}<details class="pet-gift-source" ${!giftPreview || error ? 'open' : ''}><summary>${label(giftPreview ? 'giftChange' : 'giftCode')}<small>${giftFileName ? esc(giftFileName) : label('giftInputHint')}</small></summary><label class="pet-visually-hidden" for="pet-gift-code">${label('giftCode')}</label><textarea id="pet-gift-code" data-pet-gift-code maxlength="8192" spellcheck="false" autocomplete="off" aria-describedby="pet-gift-error" aria-invalid="${!!error}" placeholder="${label('giftCodePlaceholder')}" ${busy ? 'disabled' : ''}>${esc(giftDraft)}</textarea><div class="pet-gift-actions"><input type="file" data-pet-gift-file accept=".mailaigift,.txt" hidden><button type="button" data-pet-gift-import ${busy ? 'disabled' : ''}>${label('giftImport')}</button><button type="button" data-pet-gift-clear ${busy || !giftDraft ? 'disabled' : ''}>${label('giftClear')}</button><button type="button" class="pet-gift-primary" data-pet-gift-preview ${busy || !giftDraft.trim() ? 'disabled' : ''}>${label(giftBusy && giftOperation === 'preview' ? 'giftChecking' : 'giftVerify')}</button></div></details><p id="pet-gift-error" class="pet-gift-error" data-pet-gift-error role="alert">${esc(error)}</p>${preview}<details class="pet-gift-identity"><summary>${label('giftIdentitySummary')}<small>${label('giftIdentityRequest')}</small></summary><label for="pet-claim-code">${label('giftIdentity')}</label><div><input id="pet-claim-code" data-pet-claim-code readonly value="${esc(state.claim_code)}" aria-label="${label('giftIdentity')}"><button type="button" data-pet-gift-copy>${label('giftCopy')}</button></div><small>${label('giftIdentityHint')}</small></details></section><div class="pet-section-title pet-purchase-title"><h3>${label('giftHistory')}</h3><span>${label('giftHistoryLimit')}</span></div>${state.gifts.length ? `<div class="pet-history">${state.gifts.map(gift=>`<article><div><b>${esc(gift.title)}</b><small>${gift.items.map(item=>label(`item.${item}`)).join(' · ')}</small><time>${esc(dateLabel(gift.claimed_at))}</time></div><button type="button" data-pet-gift-outfits="${esc(gift.id)}" aria-label="${label('giftViewOutfitsNamed',gift.title)}">${label('giftViewOutfits')}</button></article>`).join('')}</div>` : `<p class="pet-empty">${label('giftHistoryEmpty')}</p>`}`;
  }
  async function open(opener = document.activeElement) {
    checkAccount(); ensureDialog();
    if (dialog.hasAttribute('data-dialog-exit')) await mailaiWaitForDialogClose(dialog);
    returnFocus = opener;
    if (!dialog.open) dialog.showModal();
    render();
    document.dispatchEvent(new Event('mailai:companion-journal'));
    await refresh();
  }
  function avatar(extra = '', stage = null) {
    let art = window.mailaiCompanionArt || '';
    if (stage !== null) art = art.replace('<svg ', `<svg data-evolution-stage="${stage}" `);
    return `<div class="pet-portrait ${extra}">${art}</div>`;
  }
  function fittedLook(item) {
    const look = previewMode === 'single' ? {} : {...state.equipped};
    if(look.accessory&&!outfitSlots.some(slot=>look[slot])) { const old=state.items.find(i=>i.id===look.accessory);if(old)look[itemSlot(old)]=old.id; }
    if (previewMode !== 'current' && item.slot !== 'consumable') look[itemSlot(item)] = item.id;
    return look;
  }
  function fittedArt(item) {
    const look=item ? fittedLook(item) : {}, stage=previewStage || state.stage;
    return `<div class="pet-live-art pet-item-art" data-fitting-outfits="${outfits(look)}" data-fitting-accessory="${look.accessory || ''}" data-fitting-palette="${look.palette || ''}" data-fitting-effect="${look.effect || ''}" data-collection-look="${collectionFor(look)}" data-fitting-seal="${previewMode === 'current' ? document.body.dataset.petSeal || '' : ''}" data-item-preview="${previewMode === 'current' ? '' : item?.id || ''}" data-preview-playing="${previewPlaying && motionAllowed()}">${avatar('',stage)}<span class="pet-fitting-stage">${esc(stageName(stage))}</span></div>`;
  }
  function previewView() {
    const items = state.items.filter(item => !isWorkspaceItem(item) && (tab !== 'gifts' || giftPreview?.items.some(gift=>gift.id===item.id)));
    if (!items.length) return '';
    const stage=previewStage || state.stage;
    const extras=`<details class="pet-fitting-extras" ${previewAdvanced?'open':''}><summary>${label('fittingExtras')}</summary><div class="pet-fitting-controls"><label>${label('fittingStage')}<select data-pet-preview-stage>${state.stages.map((_,i)=>`<option value="${i+1}" ${stage===i+1?'selected':''}>${numerals[i]} · ${esc(stageName(i+1))}</option>`).join('')}</select></label><div class="pet-fitting-actions">${['greet','travel','signature'].map(action=>`<button type="button" data-pet-try-action="${action}" ${!motionAllowed()?'disabled':''}>${label('try.'+action)}</button>`).join('')}</div></div></details>`;
    const stageNotice = stage!==state.stage?`<div class="pet-fitting-stage-notice"><span>${label('futureStagePreview',stageName(state.stage))}</span><button type="button" data-pet-reset-stage>${label('resetStagePreview')}</button></div>`:'';
    const choices = `<select data-pet-preview-select aria-label="${label('previewChoose')}">${previewOrigin?.tab==='journey'?`<option value="">${label('naturalForm')}</option>`:''}${items.map(entry=>`<option value="${entry.id}" ${entry.id===previewItem?'selected':''}>${label('item.'+entry.id)}</option>`).join('')}</select>`;
    if (previewOrigin?.tab === 'journey' && !previewItem) {
      return `<div class="pet-preview-copy"><div class="pet-preview-heading"><h4 id="pet-preview-title">${esc(stageName(stage))}</h4></div>
        <p>${stageHint(stage)}</p>${stageNotice}${extras}
        <div class="pet-preview-controls">${choices}</div></div>`;
    }
    const item = items.find(item => item.id === previewItem) || items[0];
    previewItem = item.id;
    return `${tab==='gifts' ? fittedArt(item) : ''}
    <div class="pet-preview-copy">
      <div class="pet-preview-heading"><h4 id="pet-preview-title">${label(`item.${item.id}`)}</h4><div class="pet-preview-tools"><small>${label(previewMode === 'current' ? 'fittingMode.current' : 'previewTitle')}</small>${tab==='gifts'?`<button type="button" data-pet-preview-close title="${label('previewClose')}" aria-label="${label('previewClose')}">×</button>`:''}</div></div>
      <p>${label(`itemHint.${item.id}`)}</p>
      <div class="pet-fitting-mode" role="group" aria-label="${label('fittingMode')}">${['current','combined','single'].map(mode=>`<button type="button" data-pet-preview-mode="${mode}" aria-pressed="${previewMode===mode}">${label('fittingMode.'+mode)}</button>`).join('')}</div>
      <p class="pet-fitting-context">${label(previewMode === 'current' ? 'fittingCurrentHint' : previewMode === 'combined' ? 'fittingCombinedHint' : 'fittingSingleHint')}</p>
      <div class="pet-preview-controls">${choices}<button type="button" data-pet-preview-play aria-pressed="${previewPlaying && motionAllowed()}" ${!motionAllowed() ? 'disabled' : ''}>${label(previewPlaying && motionAllowed() ? 'previewPause' : 'previewPlay')}</button></div>
      ${stageNotice}
      ${tab==='wardrobe'?previewAction(item):''}
      ${extras}
      <p class="pet-preview-footnote" data-pet-motion-note ${previewMode === 'current' ? 'hidden' : ''}>${label(previewNote())}</p>
    </div>`;
  }
  function leavePreview() {
    const origin=previewOrigin;
    previewOpen=false;previewStage=null;previewOrigin=null;
    if(tab!=='gifts')tab=origin?.tab || 'wardrobe';
    window.mailaiCompanionMotion?.stopPreview();renderKey='';render();message('');
    const selector=origin?.selector || `[data-pet-preview="${previewItem}"]`;
    let target=dialog.querySelector(selector);
    const card=target?.closest('.pet-shop-item[hidden]');
    // A resized fitting room may have changed the shelf's page capacity.
    if(card){shopPage=Math.floor([...card.parentElement.children].indexOf(card)/shelfSize);renderKey='';render();target=dialog.querySelector(selector);}
    dialog.querySelector('.pet-tab-content').scrollTop=origin?.scroll || 0;
    (target || dialog.querySelector(tab==='wardrobe'?`[data-pet-shop-filter="${shopFilter}"]`:`[data-pet-tab="${tab}"]`))?.focus({preventScroll:true});
  }
  function selectPreview(item, scroll = false, source = null, mode = previewMode === 'current' ? 'combined' : previewMode) {
    const naturalForm = item === '' && previewOrigin?.tab === 'journey';
    if (!naturalForm && !state?.items.some(entry => entry.id === item && !isWorkspaceItem(entry))) return;
    if(tab!=='gifts'&&previewOrigin?.tab!=='journey')return chooseWardrobe(item,source);
    previewMode = mode;
    if (mode === 'current') previewStage = null;
    if (tab !== 'gifts') {
      const previous=dialog?.querySelector('.pet-fitting-extras');
      if(previous)previewAdvanced=previous.open;
      if(!previewOpen)previewOrigin={tab,scroll:dialog.querySelector('.pet-tab-content').scrollTop,selector:source?.dataset.petCollection?`[data-pet-collection="${item}"]`:`[data-pet-preview="${item}"]`};
      previewItem=item;previewOpen=true;previewPlaying=true;tab='wardrobe';renderKey='';render();
      dialog.querySelector('.pet-tab-content').scrollTop=0;
      if(scroll)dialog.querySelector('[data-pet-preview-select]')?.focus({preventScroll:true});
      message(naturalForm ? '' : t('previewing',t(`item.${item}`)));return;
    }
    let host = dialog?.querySelector('.pet-live-preview');
    if (!host) return;
    if(!previewOpen)previewOrigin={tab,scroll:dialog.querySelector('.pet-tab-content').scrollTop,selector:source?.dataset.petCollection?`[data-pet-collection="${item}"]`:`[data-pet-preview="${item}"]`};
    const focused = document.activeElement?.matches('[data-pet-preview-select]');
    previewAdvanced=host.querySelector('.pet-fitting-extras')?.open ?? previewAdvanced;
    window.mailaiCompanionMotion?.stopPreview();
    previewItem = item; previewPlaying = true; previewOpen = true;
    if (tab==='shop' && shopReceipt) { renderKey='';render();host=dialog.querySelector('.pet-live-preview'); }
    else { host.hidden = false; host.innerHTML = previewView(); }
    watchRewardMotion();
    if (focused) host.querySelector('[data-pet-preview-select]').focus({preventScroll:true});
    if (scroll) { host.scrollIntoView({block:'start'}); host.querySelector('[data-pet-preview-select]').focus({preventScroll:true}); }
    message(t('previewing',t(`item.${item}`)));
  }
  function reward(xp, stamps) { return `<span class="pet-reward">+${xp} ${label('growth')} · +${stamps} ${label('stamps')}</span>`; }
  function todayView() {
    const s = state;
    return `${earnReturn?`<div class="pet-earn-return"><div><b>${label('earnForOutfit')}</b><p>${label('earnForOutfitHint')}</p></div><button type="button" data-pet-return-shop>${label('returnToOutfits')}</button></div>`:''}<div class="pet-section-title"><h3>${label('daily')}</h3><span>${label('autoReward')}</span></div><div class="pet-quests">${s.quests.map(q => `<article class="pet-quest ${q.complete ? 'is-complete' : ''}"><span class="pet-quest-check" aria-hidden="true">${q.complete ? '✓' : '○'}</span><div><b>${label(`quest.${q.id}`)}</b>${reward(q.xp,q.stamps)}<progress value="${q.progress}" max="${q.target}" aria-label="${label(`quest.${q.id}`)}"></progress></div><small>${q.complete ? label('complete') : q.metric === 'active' ? duration(q.progress)+' / '+duration(q.target) : `${q.progress} / ${q.target}`}</small></article>`).join('')}</div>
    <details class="pet-activity-details"><summary>${label('activities')}<span>${label('todayGain',s.today.xp,s.today.stamps)}</span></summary>
    <div class="pet-activities">${Object.entries(s.rules).map(([kind,r]) => {
      const value = s.today.counts[kind] || 0, timed = ['active','reading'].includes(kind);
      return `<article><div><b>${label(`activity.${kind}`)}</b><strong>${timed ? duration(value) : value}</strong></div><progress value="${Math.min(value,r.cap)}" max="${r.cap}" aria-label="${label(`activity.${kind}`)}"></progress><small>${label(timed ? 'timeRule' : 'countRule',r.unit,r.xp,r.stamps,r.cap)}</small></article>`;
    }).join('')}</div><p class="pet-note">${label('timingNote')}</p></details><div class="pet-daily-collection"><span>${label('dailyCollectionHint')}</span><button type="button" data-pet-go="shop">${label('seeCollections')} ↗</button></div><section class="pet-settings pet-growth-preference"><div class="pet-setting-row"><div><b id="pet-growth-setting-label">${label('growthTracking')}</b><p>${label('growthTrackingHint')}</p></div><button type="button" class="pet-switch" role="switch" aria-labelledby="pet-growth-setting-label" aria-checked="${state.enabled}" data-pet-enabled ${busy?'disabled':''}><span class="pet-switch-track" aria-hidden="true"></span><span>${label(state.enabled?'settingOn':'settingOff')}</span></button></div></section>`;
  }
  function stageStudy(stage) {
    const phases = stage === 1 ? [stage] : [stage-1,stage];
    return phases.map(phase=>`<figure>${avatar('',phase)}<figcaption>${numerals[phase-1]} · ${esc(stageName(phase))}</figcaption></figure>`).join('');
  }
  function journeyView() {
    const selected = journeyStage || state.stage;
    const selector = state.stages.map((_,i)=>`<button type="button" data-pet-journey-stage="${i+1}" aria-label="${esc(stageName(i+1))}" aria-pressed="${selected===i+1}">${numerals[i]}<small>${esc(stageName(i+1))}</small>${state.stage===i+1?'<i></i>':''}</button>`).join('');
    const chapters = state.stages.map((floor,index)=>{
      const stage = index+1, current = state.stage === stage, reached = state.stage >= stage;
      const pieces = state.items.filter(item=>item.stage===stage && !isWorkspaceItem(item) && item.slot!=='consumable');
      const unlocks = pieces.map(item=>`<button type="button" data-pet-journey-item="${item.id}"><b>${label('item.'+item.id)}</b><span>${item.owned ? label('state.owned') : label('stampPrice',item.cost)}</span></button>`).join('');
      const status = reached ? label(current?'current':'unlocked') : label('growthShortage',(floor-state.xp).toLocaleString());
      return `<article data-stage="${stage}" ${stage!==selected?'hidden':''} class="${reached?'is-unlocked':''} ${current?'is-current':''}">
        <div class="pet-evolution-preview pet-stage-study pet-live-art pet-item-art" data-fitting-outfits="" data-fitting-palette="" data-fitting-effect="" data-fitting-seal="" data-collection-look="">${stage===selected?stageStudy(stage):''}</div>
        <div class="pet-chapter-copy"><small>${label('threshold',floor.toLocaleString())} · ${status}</small><b>${esc(stageName(stage))}</b><p>${stageHint(stage)}</p>
        <p class="pet-stage-ability">${label('life.'+(state.style==='ranger'?'rangerStage':'stage')+stage)}</p>
        <button type="button" data-pet-try-stage="${stage}">${label('tryStage')}</button>
        ${unlocks?`<section class="pet-stage-rewards"><h4>${label('stageOutfits')}</h4><div class="pet-unlock-list">${unlocks}</div></section>`:''}</div></article>`;
    }).join('');
    const next = state.stage+1;
    const nextChapter = state.next_stage_xp && selected === state.stage
      ? `<button type="button" class="pet-next-chapter" data-pet-next-chapter="${next}"><span>${label('nextChapter',stageName(next))}</span><span>${label('growthShortage',(state.next_stage_xp-state.xp).toLocaleString())} →</span></button>` : '';
    return `<div class="pet-page-heading"><small>${label('journeyEyebrow')}</small><h3>${label('journey')}</h3><p>${label('journeyNote')}</p></div><div class="pet-stage-selector" role="group" aria-label="${label('journey')}">${selector}</div><div class="pet-journey">${chapters}</div>${nextChapter}<p class="pet-note">${label('streakNote')}</p>`;
  }
  function shopItemState(item) {
    const equipped = state.equipped[itemSlot(item)] === item.id;
    const locked = !item.owned && state.stage < item.stage;
    const shortage = !item.owned && state.stamps < item.cost;
    const depleted = item.id === 'berry' && state.berry_today >= 3;
    const pending = outfitPending?.id === item.id;
    const status = equipped ? 'equipped' : item.owned ? 'owned' : locked ? 'locked' : depleted ? 'depleted' : shortage ? 'short' : 'available';
    const hint = item.owned ? t('sameSlotHint') : locked ? t('stageRequired',stageName(item.stage)) : depleted ? t('berryLimit') : shortage ? t('stampShortage',item.cost-state.stamps) : t(item.slot === 'consumable' ? 'consumableHint' : 'redeemWear');
    const caption = pending ? t(outfitPending.path==='purchase' ? 'redeeming' : outfitPending.item ? 'equipping' : 'removing') : equipped ? t('remove') : item.owned ? t('wear') : depleted ? t('berryLimit') : locked ? t('stageRequired',stageName(item.stage)) : shortage ? t('stampShortage',item.cost-state.stamps) : t(item.id === 'berry' ? 'feedPrice' : 'redeemWearPrice',item.cost);
    return {equipped, locked, shortage, status, hint, caption, pending,
      disabled:locked || (!item.owned && shortage) || depleted || busy || (!!purchaseIntent && !item.owned)};
  }
  function previewAction(item) {
    const view = shopItemState(item);
    const stageReady=item.owned || state.stage>=item.stage, balanceReady=item.owned || state.stamps>=item.cost;
    const conditions=item.owned ? '' : `<div class="pet-fitting-requirements"><div data-requirement="stage" data-ready="${stageReady}"><small>${label('growthRequirement')}</small><b>${stageReady?'✓ ':''}${esc(stageName(item.stage))}</b><span>${stageReady?label('stageReady'):label('growthShortage',Math.max(0,state.stages[item.stage-1]-state.xp))}</span></div><div data-requirement="balance" data-ready="${balanceReady}"><small>${label('stampRequirement')}</small><b>${balanceReady?'✓ ':''}${label('stampPrice',item.cost)}</b><span>${label(balanceReady?'stampAfter':'stampShortage',Math.abs(state.stamps-item.cost))}</span></div></div>`;
    return `${conditions}${shopReceipt?.item===item.id ? receiptView() : ''}<div class="pet-preview-purchase"><div><span>${label('state.'+view.status)}</span><small>${esc(view.hint)}</small></div><button type="button" data-pet-preview-action="${item.id}" ${view.pending ? 'aria-busy="true"' : ''} ${view.disabled ? 'disabled' : ''}>${esc(view.caption)}</button></div>${!item.owned && (view.shortage || view.locked)?`<button type="button" class="pet-earn-link" data-pet-earn>${label('earnStamps')}</button>`:''}`;
  }
  function receiptCopy() {
    if (!shopReceipt) return '';
    const r=shopReceipt;
    return t('receipt.'+r.kind,t('item.'+r.item),r.cost,r.balance);
  }
  function receiptView() {
    return `<div class="pet-shop-receipt" role="status"><span aria-hidden="true">✓</span><p>${esc(receiptCopy())}</p><button type="button" data-pet-receipt-close aria-label="${label('receiptClose')}">×</button></div>`;
  }
  function seriesShelf() {
    return `<div class="pet-series-selector" role="group" aria-label="${label('collectionsTitle')}">${state.collections.map(set=>{
      const emblem=state.items.find(item=>set.items.includes(item.id)&&['head','face'].includes(itemSlot(item)));
      return `<button type="button" data-pet-series="${set.id}" aria-pressed="${collectionId===set.id}">
        <span class="pet-equipment-art" aria-hidden="true">${emblem?wardrobeThumb(emblem):''}</span>
        <span><b>${label('collection.'+set.id)}</b><small>${label('piecesCollected',set.owned,set.items.length)}</small></span></button>`;
    }).join('')}</div>`;
  }
  function wearingCollection(set) {
    const owned = set?.items.filter(id=>state.items.some(item=>item.id===id && item.owned));
    if (!owned?.length) return false;
    const equipped = Object.values(wardrobeLook(state.equipped)).filter(Boolean);
    return equipped.length === owned.length && owned.every(id=>equipped.includes(id));
  }
  function collectionView() {
    const set=collection();
    if(!set)return '';
    const wearingDeliverySet = set.complete && collectionFor(state.equipped)===set.id;
    const exactLook = wearingCollection(set);
    const pieces=set.items.map(id=>state.items.find(item=>item.id===id)).sort((a,b)=>a.stage-b.stage||a.cost-b.cost);
    const missing=pieces.filter(item=>!item.owned);
    const next=missing.find(item=>item.stage<=state.stage&&item.cost<=state.stamps)||missing[0];
    return `<section class="pet-series-detail" data-series="${set.id}" data-piece-count="${pieces.length}"><div class="pet-section-title"><div><small>${label(set.id==='star'?'flagship':'collectionSeries')}</small><h3>${label('collection.'+set.id)}</h3></div><strong>${set.owned}<span> / ${set.items.length}</span></strong></div><p>${label('collection.'+set.id+'.tag')}</p><progress max="${set.items.length}" value="${set.owned}" aria-label="${label('collectionProgress',set.owned,set.items.length)}"></progress>
    <div class="pet-series-pieces">${pieces.map(item=>{const id=item.id,view=shopItemState(item);return `<button type="button" data-pet-preview="${id}" data-owned="${item.owned}"><span class="pet-equipment-art" aria-hidden="true">${wardrobeThumb(item)}</span><span><b>${label('item.'+id)}</b><small>${item.owned?label(view.equipped?'state.equipped':'state.owned'):label('stampPrice',item.cost)}</small></span><span class="pet-piece-link">${label(item.owned?'viewPiece':'tryOn')} ↗</span></button>`;}).join('')}</div>
    <div class="pet-series-completion ${set.complete?'is-complete':''}"><span class="pet-collection-stamp" aria-hidden="true">${set.complete?'✦':'◇'}</span><div><b>${label(set.complete?'setComplete':'setKeepsake')}</b><small>${set.complete?label('setCompletedOn',dateLabel(set.completed_at)):label('setKeepsakeHint')}</small></div></div>
    <div class="pet-series-actions">${set.owned?`<button type="button" class="pet-primary" data-pet-wear-collection="${set.id}" aria-disabled="${exactLook||busy}" title="${label('setWearHint')}" ${busy?'disabled':''}>${label(exactLook?'state.equipped':set.complete?'wearSet':'wearCollected')}</button>`:''}${next?`<button type="button" ${set.owned?'':'class="pet-primary"'} data-pet-collection="${next.id}">${label('tryPieceNamed',t('item.'+next.id))}</button>`:''}${wearingDeliverySet?`<button type="button" class="pet-primary" data-pet-corner-post ${!motionAllowed()?'disabled':''}>${label('cornerPost')}</button>`:''}</div>${set.owned&&!exactLook?`<p class="pet-set-wear-note">${label('setWearHint')}</p>`:''}</section>`;
  }
  function giftOutfitContext(themes=false) {
    if(!giftOutfitItems.length)return '';
    const linked=state.items.some(item=>giftOutfitItems.includes(item.id)&&(themes?!isWorkspaceItem(item):isWorkspaceItem(item)));
    return `<div class="pet-gift-wardrobe-context"><span>${label('giftOutfitContext')}</span>${linked?`<button type="button" data-pet-go="${themes?'wardrobe':'themes'}" ${themes?'data-pet-gift-wardrobe':'data-pet-gift-themes'}>${label(themes?'giftViewOutfits':'giftViewThemes')} ↗</button>`:''}<button type="button" data-pet-gift-context-close aria-label="${label('close')}">×</button></div>`;
  }
  function stageFittingView() {
    return `<section class="pet-live-preview" aria-labelledby="pet-preview-title"><button type="button" class="pet-back-shelf" data-pet-back-shelf data-pet-preview-close>← ${label('backToJourney')}</button>${previewView()}</section>`;
  }
  const wardrobeSlots = [...outfitSlots,'palette','effect'];
  const belongsToCategory = (item, category) => category === 'all' || itemSlot(item) === category;
  const wardrobeLook = equipped => {
    const look=Object.fromEntries(wardrobeSlots.map(slot=>[slot,equipped[slot] || '']));
    if(equipped.accessory&&!outfitSlots.some(slot=>look[slot])) {const old=state?.items.find(i=>i.id===equipped.accessory);if(old)look[itemSlot(old)]=old.id;}
    return look;
  };
  const sameLook = (a,b) => wardrobeSlots.every(slot=>a[slot]===b[slot]);
  const collectionFittingClips = {post:'fitCap',star:'openMantle',cloud:'foldWings'};
  const fittingClips = {head:'fitCap',face:'adjustGlasses',neck:'fitCollar',body:'fitClothes',
    bag:'settleBag',back:'showWings',palette:'showFinish',effect:'showFinish'};
  function playFittingMotion(action, svg = dialog.querySelector('.pet-backpack-companion .mail-companion')) {
    if (!svg || !action || !motionAllowed()) return;
    if (svg.dataset.rewardVisible==='true') window.mailaiCompanionMotion?.preview(svg,state.stage,action);
    else svg.dataset.tryOnAction=action;
  }
  function chooseWardrobe(item, source = null) {
    const selected = state.items.find(i=>i.id===item&&!isWorkspaceItem(i));
    if(busy || !selected)return;
    const browsing=tab==='wardrobe'&&!previewOpen;
    if(tab==='shop')wardrobeOrigin='shop';
    else if(tab!=='wardrobe')wardrobeOrigin=null;
    const slot=itemSlot(selected), prevInSlot=wardrobeTrials[slot];
    const changed = (selected.owned ? Boolean(prevInSlot) : prevInSlot !== item) || comparingTrial;
    comparingTrial=false;
    wardrobeSelected=item;
    if(selected.owned) {
      delete wardrobeTrials[slot];
    } else {
      if(slot!=='consumable') delete wardrobeTrials.consumable;
      wardrobeTrials={...wardrobeTrials,[slot]:item};
      lastTrialItem=item;
    }
    wardrobeConfirm='';previewOpen=false;previewStage=null;tab='wardrobe';
    if(!browsing){shopFilter='all';shopCategory='all';const all=state.items.filter(i=>!isWorkspaceItem(i));shopPage=Math.floor(all.findIndex(i=>i.id===item)/shelfCapacity());}
    renderKey='';render();
    if (changed && !selected.owned) {
      playFittingMotion(fittingClips[slot]);
      flashWardrobeStage();
    }
    dialog.querySelector(`[data-pet-preview="${item}"],[data-pet-item-action="${item}"]`)?.focus({preventScroll:true});
  }
  const wardrobeThumbs=new Map();
  function wardrobeThumb(item) {
    if(item.slot==='palette')return `<span class="pet-equipment-swatch" data-palette="${item.id}" aria-hidden="true"><svg viewBox="14 20 84 82" fill="none"><path class="pet-swatch-body" d="M18 64C18 42 34 26 55 26c24 0 39 16 39 38 0 21-16 31-39 31-24 0-37-11-37-31Z"/><path class="pet-swatch-belly" d="M22 66c1-15 13-25 30-25 18 0 30 12 31 27 1 11-2 17-7 21-6 3-13 4-21 4-21 0-33-9-33-27Z"/><circle cx="44" cy="54" r="2.6" fill="currentColor" opacity=".72"/><circle cx="66" cy="54" r="2.6" fill="currentColor" opacity=".72"/></svg></span>`;
    if(!wardrobeThumbs.has(item.id)) {
      const template=document.createElement('template');template.innerHTML=window.mailaiCompanionArt || '';
      const parts={scarf:['.growth-scarf','-1 61 91 39'],cap:['.growth-cap','3 3 85 48'],satchel:['.growth-postbag','5 73 39 31'],jacket:['.growth-jacket','19 60 73 38'],visor:['.growth-visor','20 30 73 34'],armor:['.growth-armor','20 61 72 42'],wings:['.growth-wings','0 20 115 87'],mech_wings:['.growth-mech-wings','0 17 115 93'],star_crest:['.growth-star-crest','18 -3 76 54'],sparkles:['.growth-stars','0 0 115 110'],orbit:['.growth-orbit','0 0 115 110'],aurora:['.growth-aura','0 0 115 110'],lightning:['.growth-lightning','0 0 115 110'],berry:['.growth-berry','20 40 75 65']};
      const part = parts[item.id];
      const node = template.content.querySelector(part?.[0] || `[data-outfit-piece="${item.id}"]`);
      const box = part?.[1] || node?.dataset.thumbnailBox;
      let mannequin = '';
      if (item.id !== 'berry' && box) {
        const [vx, vy, vw, vh] = box.split(/\s+/).map(Number);
        mannequin = `<svg x="${vx}" y="${vy}" width="${vw}" height="${vh}" viewBox="${box}" overflow="hidden"><g mask="url(#pet-mannequin-mask)"><rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="transparent"/><path class="pet-mannequin-silhouette" vector-effect="non-scaling-stroke" d="M16 65C16 42 33 25 55 25c25 0 41 17 41 40 0 22-17 33-41 33-25 0-39-12-39-33Z"/></g></svg>`;
      }
      wardrobeThumbs.set(item.id,node?`<svg class="pet-equipment-svg" viewBox="${box}" aria-hidden="true">${mannequin}${node.outerHTML}</svg>`:avatar());
    }
    return wardrobeThumbs.get(item.id);
  }
  function wardrobePortrait(reuseArt) {
    const trials = activeTrials();
    const shownTrials = comparingTrial ? [] : trials;
    const primaryTrial = shownTrials.find(entry => entry.id === wardrobeSelected) || shownTrials.at(-1) || null;
    const look = wardrobeLook(state.equipped);
    if (outfitPending?.path==='equip' && outfitPending.account===account && wardrobeSlots.includes(outfitPending.slot))
      look[outfitPending.slot] = outfitPending.item;
    for (const entry of shownTrials) {
      if (entry.slot !== 'consumable') look[itemSlot(entry)] = entry.id;
    }
    const set = collectionFor(look), sealed = state.collections.find(entry => entry.id === set)?.complete;
    const selectedSlot = itemSlot(state.items.find(entry=>entry.id===(primaryTrial?.id || wardrobeSelected)) || {});
    const replaySlot = look[selectedSlot] ? selectedSlot : ['effect','back',...wardrobeSlots].find(slot=>look[slot]);
    const replay = comparingTrial ? '' : set && !shownTrials.length ? collectionFittingClips[set] : fittingClips[replaySlot];
    const travelLabel = state.style === 'ranger' ? 'try.swim' : 'try.walk';
    const wearableTrials = shownTrials.filter(entry => entry.slot !== 'consumable');
    const lookStatus = wearableTrials.length > 1
      ? label('backpackTrialMix', t('item.' + (primaryTrial?.slot !== 'consumable' ? primaryTrial : wearableTrials.at(-1)).id), wearableTrials.length)
      : wearableTrials.length === 1
        ? label('backpackTrialItem', t('item.' + wearableTrials[0].id))
        : label('backpackCurrent');
    const backdrop = `<svg class="pet-postal-landscape" viewBox="0 0 320 200" preserveAspectRatio="xMidYMax slice" aria-hidden="true" fill="none">
      <circle class="pet-stage-sun" cx="240" cy="51" r="19"/>
      <path class="pet-stage-stars" d="m52 36 1.3 3.7L57 41l-3.7 1.3L52 46l-1.3-3.7L47 41l3.7-1.3Zm211 53 1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/>
      <path class="pet-stage-ridge-far" d="M-9 111Q40 61 68 89T145 103Q184 72 211 93T277 87Q300 69 336 87V201H-9Z" fill="var(--ridge-far)"/>
      <path class="pet-stage-ridge-near" d="M-4 123Q45 97 79 117T159 123Q196 106 234 118T329 103V201H-4Z" fill="var(--ridge-near)"/>
      <path d="M-5 157Q49 133 112 149T214 146Q270 131 325 142V201H-5Z" fill="var(--stage-ground)"/>
      <path d="M-12 168Q22 146 49 154t64 4q29-6 65-1t80-4q36-7 71-1" stroke="var(--route-ink)" stroke-opacity=".28" stroke-dasharray="3 4"/>
      <g class="pet-stage-plane"><path d="M20 77q27 11 44-9t28-13" stroke="var(--route-ink)" stroke-dasharray="2 4" stroke-linecap="round"/>
      <path d="m91 55 14-7-4 11-4-4-3 2 .4-3" fill="var(--stage-paper)" stroke="var(--route-ink)" stroke-width=".8" stroke-linejoin="round"/></g>
    </svg><span class="pet-stage-flash" aria-hidden="true"></span>`;
    return `<aside class="pet-center-companion pet-backpack-companion">
      <div class="pet-backpack-look-label" data-trying="${Boolean(shownTrials.length)}"><span role="status">${lookStatus}</span>${trials.length?`<button type="button" data-pet-trial-end ${busy?'disabled':''}>${label('backpackEndTrial')}</button>`:''}</div>
      <div class="pet-hero"><div class="pet-live-art pet-item-art" data-wardrobe-stage="${state.stage}" data-fitting-outfits="${outfits(look)}" data-fitting-accessory="" data-fitting-palette="${look.palette}" data-fitting-effect="${look.effect}" data-collection-look="${set}" data-fitting-seal="${!shownTrials.length&&sealed?set:''}" data-item-preview="${primaryTrial?.id || ''}" data-preview-playing="false">${reuseArt?'<div class="pet-portrait"></div>':avatar('',state.stage)}${backdrop}</div>
        <div class="pet-hero-copy">${esc(stageName(state.stage))} · ${label('level',state.stage)}</div>
      </div>
      <div class="pet-studio-controls">
        ${trials.length?`<button type="button" data-pet-compare-look aria-pressed="${comparingTrial}">${label('compareLook')}</button>`:''}
        ${replay?`<button type="button" data-pet-studio-action="${replay}" ${!motionAllowed()?'disabled':''}>${label('backpackPlayFitting')}</button>`:''}
        ${['travel','deliver'].map(action=>`<button type="button" data-pet-studio-action="${action}" ${!motionAllowed()?'disabled':''}>${label(action==='travel'?travelLabel:'try.deliver')}</button>`).join('')}
      </div>
      <div class="pet-backpack-slots" aria-label="${label('currentLook')}">${wardrobeSlots.map(slot=>{const slotTrying=shownTrials.some(entry=>itemSlot(entry)===slot);return `<button type="button" data-pet-wardrobe-slot="${slot}" ${busy?'disabled':''} aria-pressed="${shopCategory===slot}"><small>${label('slot.'+slot)}</small><b>${look[slot]?label('item.'+look[slot]):label('slotEmpty')}</b>${slotTrying?`<span class="pet-slot-trial">${label('backpackTrying')}</span>`:''}</button>`;}).join('')}</div>
    </aside>`;
  }
  function wardrobeDetail() {
    const trials=activeTrials();
    const mixBar=trials.length>1?`<div class="pet-trial-mix"><small>${label('backpackTrialSummary',trials.reduce((sum,t)=>sum+t.cost,0))}</small><div class="pet-trial-chips">${trials.map(entry=>`<span class="pet-trial-chip" data-active="${entry.id===wardrobeSelected}"><button type="button" data-pet-trial-select="${entry.id}">${label('item.'+entry.id)}</button><button type="button" data-pet-trial-drop="${itemSlot(entry)}" aria-label="${label('backpackDropTrial',t('item.'+entry.id))}">×</button></span>`).join('')}</div></div>`:'';
    const item=state.items.find(i=>i.id===wardrobeSelected);
    if(!item)return `${mixBar}<p class="pet-backpack-guide">${label('backpackGuide')}</p>`;
    const view=shopItemState(item),trial=wardrobeTrials[itemSlot(item)]===item.id;
    if(wardrobeConfirm===item.id&&!item.owned) return `<section class="pet-backpack-confirm" aria-label="${label('backpackConfirmTitle')}"><div><b>${label('backpackConfirmTitle')}</b><p>${label('item.'+item.id)}</p></div><dl><div><dt>${label('backpackCost')}</dt><dd>${label('stampPrice',item.cost)}</dd></div><div><dt>${label('backpackBalance')}</dt><dd>${label('stampPrice',Math.max(0,state.stamps-item.cost))}</dd></div></dl><div class="pet-backpack-detail-actions"><button type="button" data-pet-purchase-cancel ${busy?'disabled':''}>${label('backpackCancel')}</button><button type="button" class="pet-primary" data-pet-buy="${item.id}" ${view.disabled?'disabled':''}>${label(item.slot==='consumable'?'backpackConfirmFeed':'backpackConfirmWear',item.cost)}</button></div></section>`;
    const set=state.collections.find(s=>s.items.includes(item.id));
    const replaced = trial && wardrobeLook(state.equipped)[itemSlot(item)];
    return `<section class="pet-backpack-detail" aria-label="${label('item.'+item.id)}">${mixBar}<div class="pet-backpack-detail-heading"><div><h4>${label('item.'+item.id)}</h4><small>${wardrobeSlots.includes(itemSlot(item))?label('slot.'+itemSlot(item))+' · ':''}${label(item.owned?(view.equipped?'state.equipped':'state.owned'):trial?'backpackTrial':'state.'+view.status)}</small></div>${item.owned&&view.equipped?`<button type="button" data-pet-item-action="${item.id}" data-pet-slot="${itemSlot(item)}" data-pet-equip="" ${busy?'disabled':''}>${label('remove')}</button>`:''}</div><p>${label('itemHint.'+item.id)}</p>${replaced?`<p class="pet-backpack-replaces">${label('backpackSwapItem',t('item.'+replaced))}</p>`:''}${!item.owned?`<div class="pet-backpack-detail-actions"><span>${label('stampPrice',item.cost)} · ${esc(view.hint)}</span><button type="button" class="pet-primary" data-pet-purchase-open="${item.id}" ${view.disabled?'disabled':''}>${esc(view.caption)}</button>${view.locked||view.shortage?`<button type="button" class="pet-earn-link" data-pet-earn>${label('earnStamps')}</button>`:''}</div>`:''}${set?`<button type="button" class="pet-backpack-series-link" data-pet-backpack-series="${set.id}">${label('backpackSeeSet',t('collection.'+set.id))} ↗</button>`:''}</section>`;
  }
  function backpackView() {
    const all=state.items.filter(item=>!isWorkspaceItem(item));
    const available=item=>!item.owned&&state.stage>=item.stage&&state.stamps>=item.cost&&!(item.id==='berry'&&state.berry_today>=3);
    const matches=(item,filter)=>belongsToCategory(item,shopCategory)&&(filter==='all'||filter==='owned'&&item.owned||filter==='available'&&available(item));
    const items=all.filter(item=>matches(item,shopFilter)),pages=Math.max(1,Math.ceil(items.length/shelfSize));shopPage=Math.min(shopPage,pages-1);
    return `${giftOutfitContext()}${wardrobeOrigin==='shop'?`<button type="button" class="pet-back-shelf" data-pet-back-collection>← ${label('backToCollections')}</button>`:''}<section class="pet-wardrobe-overview"><div class="pet-wardrobe-heading"><h3>${label('backpackTitle')}</h3><span>${label('backpackOwned',all.filter(i=>i.owned).length)}</span></div></section><div class="pet-shop-toolbar"><div class="pet-shop-filters" role="group" aria-label="${label('shopFilter')}">${['all','owned','available'].map(filter=>`<button type="button" data-pet-shop-filter="${filter}" aria-pressed="${shopFilter===filter}">${label('filter.'+filter)}<span>${all.filter(item=>matches(item,filter)).length}</span></button>`).join('')}</div><select data-pet-category aria-label="${label('category')}">${['all',...wardrobeSlots,'consumable'].map(category=>`<option value="${category}" ${shopCategory===category?'selected':''}>${label(category==='all'?'allCategories':category==='consumable'?'backpackSupplies':'slot.'+category)}</option>`).join('')}</select></div><div class="pet-shop pet-backpack-grid" data-page-size="${shelfSize}">${items.map((item,index)=>{
      const view=shopItemState(item),trial=wardrobeTrials[itemSlot(item)]===item.id,action=item.owned?`data-pet-item-action="${item.id}" data-pet-slot="${itemSlot(item)}" data-pet-equip="${item.id}"`:`data-pet-preview="${item.id}"`;
      return `<article ${Math.floor(index/shelfSize)!==shopPage?'hidden':''} data-pet-item="${item.id}" data-item-state="${view.status}" class="pet-shop-item ${view.equipped?'is-equipped':''}"><button type="button" class="pet-backpack-item" ${action} data-trying="${trial}" data-selected="${wardrobeSelected===item.id}" aria-busy="${view.pending}" aria-pressed="${view.equipped}" aria-label="${label('item.'+item.id)} · ${label('state.'+view.status)}${trial?' · '+label('backpackTrying'):''}" ${busy?'disabled':''}><span class="pet-equipment-art" data-item-preview="${item.id}" aria-hidden="true">${wardrobeThumb(item)}</span><b>${label('item.'+item.id)}</b><small>${view.pending?label(outfitPending.item?'equipping':'removing'):(view.equipped?'✓ ':'')+(item.owned?label('state.'+view.status):(trial?label('backpackTrying')+' · ':'')+label('stampPrice',item.cost))}</small></button></article>`;
    }).join('')}</div>${!items.length?`<div class="pet-shop-empty"><b>${label(shopFilter==='owned'?'wardrobeEmpty':'noAvailable')}</b><p>${label(shopFilter==='owned'?'ownedEmptyHint':'availableEmptyHint')}</p><button type="button" data-pet-browse-all>${label('browseAll')}</button></div>`:''}<nav class="pet-shelf-pages" ${pages===1?'hidden':''} aria-label="${label('wardrobePages')}"><select data-pet-page-select aria-label="${label('wardrobePages')}">${Array.from({length:pages},(_,i)=>`<option value="${i}" ${i===shopPage?'selected':''}>${label('pageOf',i+1,pages)}</option>`).join('')}</select><button type="button" data-pet-page="${shopPage-1}" ${shopPage===0?'disabled':''} aria-label="${label('previousPage')}">←</button><button type="button" data-pet-page="${shopPage+1}" ${shopPage===pages-1?'disabled':''} aria-label="${label('nextPage')}">→</button></nav>${wardrobeDetail()}`;
  }

  function shopView() {return previewOpen&&previewOrigin?.tab==='journey'?stageFittingView():backpackView();}
  function decorSample(item, show = true) {
    const look = show ? {[item.slot]: item.id} : {};
    const hasPaperPress = look.pointer === paperPressId;
    return `<div class="pet-decor-stage"><article class="pet-decor-letter" data-frame="${esc(look.frame || '')}" data-typeface="${esc(look.typeface || '')}" aria-label="${label('decorSample')}">
      <div class="pet-decor-byline"><span class="pet-decor-envelope" aria-hidden="true"></span><small>${label('decorFrom')}</small></div><h4>${label('decorSubject')}</h4>
      ${look.frame === 'stamp_edge' ? `<div class="letterhead-score security-success"><i class="letterhead-art" aria-hidden="true"></i><small class="score-caption">${esc(mailaiT('rules.riskScore') || '风险分')}</small><b>${esc(getRiskLabel(15, 'clean').text)}</b><em>15</em></div>` : ''}
      <p>${label('decorBody')}</p>
      ${hasPaperPress ? `<button type="button" data-pet-press-sample="${item.id}">${label('decorTryClick')}</button>` : ''}
    </article></div>`;
  }
  function decorShopView() {
    const items = state.items.filter(item => decorSlots.includes(item.slot));
    if (!items.length) return '';
    const item = items.find(entry => entry.id === selectedDecor) || items[0];
    const active = effectiveDecor(item.slot) === item.id;
    const shortage = !item.owned && state.stamps < item.cost;
    const action = item.owned ? `data-pet-slot="${item.slot}" data-pet-equip="${active ? '' : item.id}"` : `data-pet-buy="${item.id}"`;
    const caption = item.owned ? label(active ? 'decorOff' : 'decorOn') : label('decorBuy', item.cost);
    return `<section class="pet-decor-shop" aria-labelledby="pet-decor-title">
      <div class="pet-section-title"><h3 id="pet-decor-title">${label('decorTitle')}</h3></div>
      <p class="pet-note">${label('decorHint')}</p>
      <div class="pet-decor-options" role="group" aria-label="${label('decorTitle')}">${items.map(entry => `<button type="button" data-pet-decor="${entry.id}" aria-pressed="${entry.id === item.id}">${label('slot.'+entry.slot)}</button>`).join('')}</div>
      <div class="pet-decor-detail" data-pet-item="${item.id}">${decorSample(item, !item.owned || active)}
        <div class="pet-decor-order"><h4>${label('item.'+item.id)}</h4><p>${label('itemHint.'+item.id)}</p>
          <button type="button" data-pet-item-action="${item.id}" ${action} ${busy || shortage || (!item.owned && purchaseIntent) ? 'disabled' : ''}>${caption}</button>
          ${shortage ? `<small>${label('stampShortage', item.cost-state.stamps)}</small>` : ''}
        </div>
      </div>
    </section>`;
  }
  function themeShopView() {
    const s = state;
    const themes = `<section class="pet-theme-shop"><div class="pet-section-title pet-themes-title"><h3>${label('themeRoomTitle')}</h3><button type="button" data-pet-slot="theme" ${!s.equipped.theme || busy ? 'disabled' : ''}>${label('themeReset')}</button></div><p class="pet-note pet-theme-note">${label('themeRoomHint')}</p><div class="pet-theme-grid">${s.items.filter(item=>item.slot === 'theme').map(item=>{
      const active = s.equipped.theme === item.id;
      const disabled = busy || active || (!item.owned && (s.stamps < item.cost || !!purchaseIntent || s.stage < item.stage));
      return `<article data-pet-item="${item.id}" class="pet-theme-card ${active ? 'is-current' : ''}"><div class="pet-theme-preview" data-theme-preview="${item.id}" aria-hidden="true"><div class="pet-theme-mini-bar"><i></i><i></i><i></i></div><div class="pet-theme-mini-nav"><i></i><i></i><i></i></div><div class="pet-theme-mini-mail"><i></i><i></i><i></i></div>${avatar('pet-theme-mini-pet')}</div><div class="pet-theme-copy"><b>${label(`item.${item.id}`)}</b><p>${label(`itemHint.${item.id}`)}</p><small>${label('themePermanent')}</small></div><button type="button" ${item.owned ? `data-pet-slot="theme" data-pet-equip="${item.id}"` : `data-pet-buy="${item.id}"`} ${disabled ? 'disabled' : ''}>${active ? label('themeActive') : item.owned ? label('themeUse') : label('buyPrice',item.cost)}</button></article>`;
    }).join('')}</div></section>`;
    return (appearanceReturn?.fromPet ? giftOutfitContext(true) : '') + themes + decorShopView();
  }
  function historyView() {
    return `<div class="pet-record-panels"><section><div class="pet-section-title"><h3>${label('historyTitle')}</h3><span>${label('last14')}</span></div>${state.history.length ? `<div class="pet-history">${state.history.map(day=>`<article><time>${esc(dateLabel(day.day,true))}</time>${reward(day.xp,day.stamps)}</article>`).join('')}</div>` : `<div class="pet-record-empty"><p>${label('historyEmpty')}</p><button type="button" data-pet-go="today">${label('viewGrowth')} →</button></div>`}</section>
    <section><div class="pet-section-title"><h3>${label('purchaseHistory')}</h3><span>${label('last20')}</span></div>${(state.purchases || []).length ? `<div class="pet-history">${state.purchases.map(item=>`<article><div><b>${label(`item.${item.item}`)}</b><time>${esc(dateLabel(item.created_at))}</time></div><span>${label('purchaseCost',item.cost)}${item.xp ? ' · '+label('purchaseGrowth',item.xp) : ''}</span></article>`).join('')}</div>` : `<div class="pet-record-empty"><p>${label('purchaseEmpty')}</p><button type="button" data-pet-go="shop">${label('seeCollections')} →</button></div>`}</section></div><details class="pet-record-privacy"><summary>${label('recordPrivacy')}</summary><p class="pet-note">${label('privacyNote')}</p></details>`;
  }

  function collectionArt(set, extra = '') {
    const look={};
    set.items.forEach(id=>{const item=state.items.find(i=>i.id===id);look[itemSlot(item)]=id;});
    return `<div class="pet-live-art pet-item-art pet-set-portrait ${extra}" data-fitting-outfits="${outfits(look)}" data-fitting-accessory="" data-fitting-palette="${look.palette||''}" data-fitting-effect="" data-collection-look="${set.id}" data-fitting-seal="${set.complete?set.id:''}">${avatar(extra?'':'pet-hero-portrait')}</div>`;
  }
  function homeView() {
    const set=state.collections.find(s=>s.id===collectionFor(state.equipped)) || state.collections.find(s=>s.owned&&!s.complete) || state.collections[0];
    const done=state.quests.filter(q=>q.complete).length;
    return `<div class="pet-home-hero">${companionStageView()}<div class="pet-home-copy"><span class="pet-space-eyebrow">${label('yourCompanion')}</span><h3>${label('homeGreeting')}</h3><p>${label('homeMessage')}</p>${window.mailaiCompanionLife?.controls('home')||''}<button type="button" class="pet-home-dress" data-pet-go="shop">${label('changeLook')} ↗</button></div></div><div class="pet-home-followup"><div class="pet-home-progress"><div><b>${label('homeGoals',done,state.quests.length)}</b><small>${label('homeProgressHint')}</small></div><button type="button" data-pet-go="today">${label('viewGrowth')} →</button><progress max="${state.quests.length||1}" value="${done}" aria-label="${label('homeGoals',done,state.quests.length)}"></progress></div>${set?`<div class="pet-home-collection">${collectionArt(set,'pet-home-mini')}<div><b>${label('collection.'+set.id)} · ${label('piecesCollected',set.owned,set.items.length)}</b><p>${label(set.complete?'homeSetComplete':'homeSetMissing',set.items.length-set.owned)}</p></div><button type="button" data-pet-go="shop" data-pet-home-collection="${set.id}">${label('viewSet')} →</button></div>`:''}</div><section class="pet-settings pet-home-preferences" aria-labelledby="pet-interaction-title"><h4 id="pet-interaction-title">${label('settingsPreferences')}</h4>${window.mailaiCompanionLife?.controls('settings')||''}</section>`;
  }
  function companionChoices() {
    const choices=['nature','ranger'].map(style=>`<button type="button" class="pet-settings-style pet-item-art" data-pet-style="${style}" data-style-preview="${style}" data-fitting-outfits="" data-fitting-palette="" data-fitting-effect="" data-collection-look="" aria-pressed="${state.style===style}" ${busy?'disabled':''}>
      <span class="pet-route-portrait" aria-hidden="true">${(window.mailaiCompanionArt||'').replace('<svg ',`<svg data-evolution-stage="${state.stage}" `)}</span>
      <b>${label('style.'+style)}</b><span class="pet-route-state"><i aria-hidden="true"></i>${label(state.style===style?'settingsSelected':'settingsChoose')}</span></button>`).join('');
    return `<section class="pet-settings pet-wardrobe-companions" aria-labelledby="pet-companions-title">
      <h4 id="pet-companions-title">${label('settingsAppearance')}</h4><div class="pet-settings-styles" role="group" aria-label="${label('styleChoice')}">${choices}</div>
      <p class="pet-settings-note">${label('settingsLocalHint')}</p></section>`;
  }
  function taskNavigation() {
    const group=spaceFor(tab);
    const names=group==='dress'?['shop','wardrobe']:group==='growth'?['today','journey','history']:[];
    if(!names.length)return '';
    const selected=previewOpen&&tab==='wardrobe'&&previewOrigin?.tab==='shop'?'shop':tab;
    return `<nav class="pet-task-nav" aria-label="${label(group==='dress'?'dressContents':'growthContents')}">${names.map(name=>`<button type="button" data-pet-tab="${name}" aria-pressed="${selected===name}">${label('task.'+name)}</button>`).join('')}</nav>`;
  }
  function growthSummary() {
    const next=state.next_stage_xp, progress=next?(state.xp-state.stage_floor)/(next-state.stage_floor)*100:100;
    return `<div class="pet-growth-summary">${avatar()}<div><h3>${esc(stageName(state.stage))} · ${label('level',state.stage)}</h3><progress max="100" value="${progress}" aria-label="${label('growth')}"></progress><p>${label('growth')} ${state.xp.toLocaleString()} · ${next?label('next',next-state.xp):label('maxStage')}</p></div></div>`;
  }
  function bindHabitatDepth(stage) {
    let frame = 0, x = 0, y = 0;
    stage.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || !motionAllowed()) return;
      x = event.clientX;
      y = event.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!stage.isConnected || !dialog.open) return;
        const box = stage.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const nx = (x - box.left) / box.width - 0.5;
        const ny = (y - box.top) / box.height - 0.5;
        stage.style.setProperty('--stage-x', nx.toFixed(3));
        stage.style.setProperty('--stage-y', ny.toFixed(3));
        stage.style.setProperty('--look-x', `${(nx * 4.2).toFixed(2)}px`);
        stage.style.setProperty('--look-y', `${(ny * 3).toFixed(2)}px`);
      });
    });
    stage.addEventListener('pointerleave', () => {
      cancelAnimationFrame(frame);
      frame = 0;
      stage.style.removeProperty('--stage-x');
      stage.style.removeProperty('--stage-y');
      stage.style.removeProperty('--look-x');
      stage.style.removeProperty('--look-y');
    });
  }
  function companionStageView(reuseFitting) {
    let portrait=avatar('pet-hero-portrait'), caption=stageName(state.stage)+' · '+t('level',state.stage);
    if(tab==='shop' && collection()) {
      portrait=collectionActual?avatar('pet-hero-portrait pet-set-portrait'):collectionArt(collection());
      caption=t(collectionActual?'backpackCurrent':'fullSetPreview');
    } else if(tab==='wardrobe' && !previewOpen) { return wardrobePortrait(reuseFitting);
    } else if(tab==='wardrobe' && previewOpen) {
      portrait=fittedArt(state.items.find(i=>i.id===previewItem));caption=t(previewMode === 'current' ? 'fittingMode.current' : 'previewTitle');
    }
    const scene=tab==='shop'&&!collectionActual?collection()?.id:collectionFor(state.equipped);
    if(tab==='shop' || tab==='home') {
      const fitting=tab==='shop';
      const route=fitting && !collectionActual && studioStyle ? studioStyle : state.style;
      return `<aside class="pet-center-companion pet-showcase" data-scene="${scene||'home'}" data-habitat="${route === 'ranger' ? 'pool' : 'bank'}" data-corner-scale="${fitting&&cornerScale}" ${fitting&&studioStyle&&!collectionActual?`data-style-preview="${route}"`:''}>
        <section class="pet-hero"><div class="pet-habitat-back" aria-hidden="true"></div>${portrait}
          ${fitting?`<div class="pet-stage-routes" role="group" aria-label="${label('studioSpecies')}">${['nature','ranger'].map(id=>`<button type="button" data-pet-preview-style="${id}" aria-pressed="${route===id}">${label('studio.'+id)}</button>`).join('')}</div>
          <button type="button" class="pet-stage-scale" data-pet-studio-scale aria-pressed="${cornerScale}">${label('studioScale')}</button>`:''}
        </section>${fitting?`<div class="pet-stage-actions"><small>${label(collectionActual?'backpackCurrent':'fullSetPreview')}</small><button type="button" data-pet-set-compare aria-pressed="${collectionActual}">${label('compareLook')}</button><button type="button" data-pet-set-action="${collectionId}" ${!motionAllowed()?'disabled':''}>${label('studioDelivery')}</button></div>`
          :`<div class="pet-stage-caption"><strong>${scene?label('collection.'+scene):esc(stageName(state.stage))}</strong><small>${label('level',state.stage)}</small></div>`}
      </aside>`;
    }
    return `<aside class="pet-center-companion"><section class="pet-hero">${portrait}<div class="pet-hero-copy"><span>${tab==='home'?esc(stageName(state.stage))+' · '+label('level',state.stage):esc(caption)}</span>${tab==='home'||(tab==='shop'&&collectionActual)||(tab==='wardrobe'&&previewMode==='current')?'':`<p>${label('setPreviewSafe')}</p>`}</div></section></aside>`;
  }
  function render() {
    if (!dialog) return;
    dialog.querySelector('#pet-journal-title').textContent = t(appearanceReturn ? 'themeSettings' : tab==='gifts'?'giftTitle':'spaceTitle');
    dialog.querySelector('.pet-space-subtitle').textContent=t('spaceSubtitle');
    const space=spaceFor(tab);dialog.dataset.petSpace=space;dialog.setAttribute('aria-busy',String(busy));
    if(space==='dress'&&!previewOpen)dressTab=tab;
    if(space==='growth')growthTab=tab;
    const appearanceBack=dialog.querySelector('[data-pet-appearance-back]');
    appearanceBack.hidden=!appearanceReturn?.fromPet;
    appearanceBack.textContent=t('backToSpace');
    dialog.dataset.petView = tab;
    shelfSize=shelfCapacity();
    const close = dialog.querySelector('[data-pet-close]');
    close.setAttribute('aria-label',t(appearanceReturn ? 'closeAppearance' : tab==='gifts'?'closeGifts':'close'));
    const milestoneHint=feedback&&Date.now()<feedback.until?`<span class="pet-milestone" role="status">${esc(feedback.copy)}</span>`:'';
    dialog.querySelector('.pet-header-wallet').innerHTML=state?`${milestoneHint}<span class="pet-wallet-label">${label('stamps')}</span><b>${state.stamps.toLocaleString()}</b>`:'';
    const host = dialog.querySelector('.pet-journal-body');
    const undo=dialog.querySelector('[data-pet-undo-outfit]');undo.textContent=t('backpackUndo');undo.hidden=!!appearanceReturn || tab==='gifts' || !outfitUndo;undo.disabled=busy;
    if (!state) {
      window.mailaiCompanionMotion?.stopPreview();
      host.innerHTML = `<p class="pet-empty">${label(account ? 'loading' : 'login')}</p><button type="button" data-pet-retry>${label('retry')}</button>`;
      return;
    }
    if (!activeTrials().length || tab !== 'wardrobe') comparingTrial=false;
    const key = JSON.stringify([studioStyle,cornerScale,comparingTrial,selectedDecor,wardrobeSelected,wardrobeTrials,wardrobeConfirm,wardrobeOrigin,outfitUndo,collectionActual,state.items.map(item=>[item.id,item.owned]),state.collections,state.gifts,giftOutfitItems,shelfSize,collectionId,journeyStage,shopPage,shopFilter,shopCategory,previewOpen,previewItem,previewMode,previewStage,tab === 'gifts' ? [giftDraft,giftPreview,giftError,giftErrorKey,giftBusy,giftPending,giftFileName] : null,tab,state.style,state.xp,state.stamps,state.earned,state.streak,state.enabled,state.equipped,state.berry_today,state.day,purchaseIntent,busy,outfitPending,shopReceipt,earnReturn,feedback && Date.now()<feedback.until ? feedback.copy : '',['home','today'].includes(tab) ? [state.today,state.quests] : tab === 'history' ? [state.history,state.purchases] : null]);
    if (key === renderKey) return;
    renderKey = key;
    const focus = document.activeElement;
    const giftSelection = focus?.matches('[data-pet-gift-code],[data-pet-claim-code]') ? [focus.selectionStart,focus.selectionEnd] : null;
    const identityOpen = host.querySelector('.pet-gift-identity')?.open;
    const equippedOpen=host.querySelector('.pet-equipped-details')?.open;
    const collectionsOpen = host.querySelector('.pet-collection-discovery')?.open;
    previewAdvanced=host.querySelector('.pet-fitting-extras')?.open ?? previewAdvanced;
    const focusKey = focus?.closest('.pet-journal') ? Object.entries(focus.dataset).find(([key])=>['petDecor','petPressSample','petSection','petEnabled','petCategory','petPageSelect','petLifeAction','petLifeChatter','petTab','petGo','petPage','petSeries','petJourneyStage','petJourneyItem','petNextChapter','petWearCollection','petSetAction','petCornerPost','petGiftContextClose','petBuy','petItemAction','petEquip','petSlot','petStyle','petGiftCode','petGiftPreview','petGiftClaim','petGiftWear','petGiftCopy','petGiftReconcile','petGiftOutfits','petClaimCode','petPreview','petPreviewSelect','petPreviewPlay','petPreviewClose','petPreviewStage','petPreviewAction','petPreviewMode','petResetStage','petEarn','petReturnShop','petReceiptClose','petTryAction','petShopFilter','petTryStage','petCollection','petPurchaseOpen','petPurchaseCancel','petTrialEnd','petTrialDrop','petTrialSelect','petCompareLook','petSetCompare','petStudioScale','petPreviewStyle','petStudioAction','petWardrobeSlot','petBackCollection','petBackpackSeries','petUndoOutfit'].includes(key)) : null;
    const scroll = host.querySelector('.pet-tab-content')?.scrollTop || 0;
    // Progress, receipts and tab updates must not replace the live animation rig or ephemeral life status on the same tab.
    const prevLifeStatus = host.dataset.petRenderedTab === tab && host.querySelector('[data-pet-life-status][data-i18n]');
    const portrait = host.querySelector('.pet-hero>.pet-hero-portrait');
    const fitting = host.querySelector('[data-wardrobe-stage]');
    const fittingArt = fitting?.querySelector('.pet-portrait');
    const fittingRig = fittingArt?.querySelector('.mail-companion');
    const reuseFitting = fittingRig && Number(fitting.dataset.wardrobeStage) === state.stage;
    window.mailaiCompanionMotion?.stopPreview();
    if (fittingRig) delete fittingRig.dataset.tryOnAction;
    const navButton=name=>`<button type="button" data-pet-section="${name}" aria-pressed="${space===name}">${label('section.'+name)}</button>`;
    const view=({home:homeView,today:todayView,journey:journeyView,shop:collectionView,wardrobe:shopView,gifts:giftsView,themes:themeShopView,history:historyView})[tab];
    const task=view();
    const wardrobeShelf = tab === 'wardrobe' && !previewOpen;
    const body=space==='dress'?`<div class="pet-dress-layout ${wardrobeShelf?'pet-backpack-layout':''}">${companionStageView(reuseFitting)}<div class="pet-task-panel">${task}${wardrobeShelf?companionChoices():''}</div>${tab==='shop'?seriesShelf():''}</div>`:space==='growth'?`${tab==='journey'?'':growthSummary()}${task}`:task;
    host.innerHTML=`<div class="pet-tabs"><nav class="pet-primary-nav" aria-label="${label('tabs')}">${['home','dress','growth'].map(navButton).join('')}</nav>${taskNavigation()}</div><main class="pet-center-main"><div class="pet-center-notices">${purchaseIntent&&!busy?`<div class="pet-pending" role="status"><span>${label('purchasePending',t('item.'+purchaseIntent.item))}</span><button type="button" data-pet-reconcile>${label('reconcile')}</button></div>`:''}${!state.enabled?`<p class="pet-paused">${label('paused')}</p>`:''}</div><section class="pet-tab-content" aria-label="${label('nav.'+tab)}"><div class="pet-view-body">${body}</div></section></main>`;
    host.dataset.petRenderedTab = tab;
    if (prevLifeStatus) host.querySelector('[data-pet-life-status]')?.replaceWith(prevLifeStatus);
    const livePortrait=host.querySelector('.pet-hero>.pet-hero-portrait');
    if (portrait?.querySelector('.mail-companion')&&livePortrait) {portrait.className=livePortrait.className;livePortrait.replaceWith(portrait);}
    const nextFitting = host.querySelector('[data-wardrobe-stage]');
    if (reuseFitting && nextFitting) nextFitting.querySelector('.pet-portrait').replaceWith(fittingArt);
    const stage = host.querySelector('.pet-showcase .pet-hero, .pet-backpack-companion .pet-hero');
    if (stage) bindHabitatDepth(stage);
    for(const id of giftOutfitItems)host.querySelector(`[data-pet-item="${CSS.escape(id)}"]`)?.setAttribute('data-gift-focus','true');
    if(shopReceipt)message(receiptCopy());
    watchRewardMotion();
    window.mailaiCompanionMotion?.scan();
    if(equippedOpen&&host.querySelector('.pet-equipped-details'))host.querySelector('.pet-equipped-details').open=true;
    if (collectionsOpen) host.querySelector('.pet-collection-discovery')?.setAttribute('open','');
    if (identityOpen) { const identity = host.querySelector('.pet-gift-identity'); if (identity) identity.open = true; }
    host.querySelector('.pet-tab-content').scrollTop=scroll;
    if (focusKey && focus?.isConnected === false) {
      const [key,value] = focusKey;
      const attr = key.replace(/[A-Z]/g,char=>'-'+char.toLowerCase());
      const replacement = host.querySelector(`[data-${attr}="${CSS.escape(value)}"]`);
      if (giftSelection && replacement && !replacement.disabled) {
        replacement.closest('details').open = true;
        replacement.setSelectionRange(...giftSelection);
      }
      replacement?.focus({preventScroll:true});
    }
  }

  const activity = () => {
    const now = performance.now(), wasIdle = now-lastInput >= 90000;
    lastInput = now;
    if (wasIdle) {
      lastSample = now; // Never count the quiet interval as reading time.
      window.mailaiEnergy.reschedule('companion-growth', 10000);
    }
  };
  for (const event of ['pointerdown','keydown','wheel','touchstart']) document.addEventListener(event,activity,{passive:true});
  document.addEventListener('click',event => {
    const now = performance.now();
    // Exclude pet controls from mailbox-click rewards, debounce rapid clicking.
    if (event.isTrusted && state?.enabled && account === owner() && isForeground() && now-lastClick >= 600 && !event.target.closest('.pet-journal, #companion-growth-launch, #companion-growth-settings, #companion-gift-settings')) {
      lastClick = now; clicks = Math.min(10, clicks+1);
    }
  });
  document.addEventListener('toggle',event => {
    const details = event.target;
    if (!details.matches?.('.help-topic details, details.help-faq')) return;
    if (!state?.enabled || account !== owner() || !isForeground()) return;
    const name = details.querySelector('summary [data-i18n]')?.dataset.i18n;
    if (name) details.open ? learning.set(name,{node:details,since:performance.now()}) : learning.delete(name);
  },true);
  const isForeground = () => window.mailaiEnergy?.active() ?? (!document.hidden && document.hasFocus());
  const resetClock = () => { lastSample = 0; learning.clear(); clicks = 0; };
  window.addEventListener('blur',resetClock);
  window.addEventListener('focus',() => { resetClock(); activity(); updateLetterheadSky(); });
  document.addEventListener('visibilitychange', () => {
    resetClock();
    if (!document.hidden) updateLetterheadSky();
  });
  document.addEventListener('mailai:foreground-changed', event => {
    resetClock();
    if (event.detail.visible) updateLetterheadSky();
  });

  // Meeus, Astronomical Algorithms, ch. 48. The signed elongation gives
  // both the illuminated fraction and which limb is bright (north up).
  function letterheadMoonMask(now) {
    const days = now / 86400000 - 10957.5; // Days since J2000.0 (UTC noon).
    const rad = Math.PI / 180;
    const elongation = (297.8501921 + 12.19074912 * days) * rad;
    const solarAnomaly = (357.5291092 + .98560028 * days) * rad;
    const lunarAnomaly = (134.9633964 + 13.06499295 * days) * rad;
    const angle = elongation + rad * (
      6.289 * Math.sin(lunarAnomaly) - 2.1 * Math.sin(solarAnomaly)
      + 1.274 * Math.sin(2 * elongation - lunarAnomaly) + .658 * Math.sin(2 * elongation)
      + .214 * Math.sin(2 * lunarAnomaly) + .11 * Math.sin(elongation)
    );
    const waxing = Math.sin(angle) >= 0;
    const terminator = Math.cos(angle);
    const outerArc = waxing ? 1 : 0;
    const innerArc = terminator >= 0 ? 1 - outerArc : outerArc;
    const radiusX = (5 * Math.abs(terminator)).toFixed(4);
    const path = `M5 0A5 5 0 0 ${outerArc} 5 10A${radiusX} 5 0 0 ${innerArc} 5 0Z`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="${path}"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  let lastSkyMinute;
  function updateLetterheadSky() {
    const local = new Date();
    const instantMinute = Math.floor(local.getTime() / 60000);
    if (instantMinute === lastSkyMinute) return;
    lastSkyMinute = instantMinute;
    const minute = local.getHours() * 60 + local.getMinutes();
    const night = minute < 360 || minute >= 1080;
    const progress = Math.max(0, Math.min(1, (minute - 360) / 720));
    const height = Math.sin(progress * Math.PI);
    const daylight = Math.min(1, progress * 24, (1 - progress) * 24);
    const root = document.documentElement;
    root.dataset.letterheadSky = night ? 'moon' : 'sun';
    root.style.setProperty('--letterhead-sun-x', `${(13 + progress * 80).toFixed(2)}%`);
    root.style.setProperty('--letterhead-sun-y', `${(14 - height * 9.5).toFixed(2)}px`);
    root.style.setProperty('--letterhead-sun-opacity', daylight.toFixed(3));
    if (night) root.style.setProperty('--letterhead-moon-mask', letterheadMoonMask(local.getTime()));
  }

  async function tick() {
    updateLetterheadSky();
    checkAccount();
    const now = performance.now(), elapsed = lastSample ? Math.min(10,Math.max(0,Math.floor((now-lastSample)/1000))) : 0;
    lastSample = now;
    // Keep accurate reading/activity batches while in use. Once idle, only
    // check for server-side rewards once a minute; input restores the cadence.
    window.mailaiEnergy.reschedule('companion-growth',
      !state || (state.enabled && now-lastInput < 90000) || pending ? 10000 : 60000);
    if (!account || tickBusy || busy) return;
    if (!state || !state.enabled) {
      if (now-lastRefresh >= (state ? 30000 : 10000)) void refresh();
      return;
    }
    const foreground = isForeground(), active = foreground && now-lastInput < 90000 ? elapsed : 0;
    const id = account;
    const pane = document.querySelector('.reading-pane');
    const rect = pane?.getBoundingClientRect();
    const readerVisible = reading?.account === id && selectedEmailDetail?.id === reading.id &&
      !document.querySelector('dialog[open], .modal:not(.hidden)') && rect?.width && rect.right > 0 && rect.left < innerWidth && getComputedStyle(pane).visibility !== 'hidden' && !document.querySelector('.layout')?.classList.contains('hidden');
    const readingSeconds = active && readerVisible ? Math.min(active,Math.floor((now-reading.since)/1000)) : 0;
    const lesson = foreground && !dialog?.open ? [...learning.entries()].find(([,entry]) => {
      const bounds = entry.node.getBoundingClientRect();
      return entry.node.open && now-entry.since >= 8000 && bounds.height && bounds.top < innerHeight && bounds.bottom > 0 && getComputedStyle(entry.node).visibility !== 'hidden';
    }) : null;
    if (lesson) learning.delete(lesson[0]);
    if (pending && (pending.account !== id || Date.now()-pending.at > 30000)) pending = null;
    if (!pending && (active || clicks || lesson)) {
      pending = {account:id,at:Date.now(),payload:{token:crypto.randomUUID(),active,reading:readingSeconds,clicks:foreground ? clicks : 0,email_id:readingSeconds ? reading.id : null,learn:lesson?.[0] || ''}};
      clicks = 0;
    }
    if (!pending) {
      // Pick up server-side incoming/sent/tool rewards without active timers.
      if (foreground && now-lastRefresh >= 30000) void refresh();
      return;
    }
    const batch = pending, rev = ++revision;
    tickBusy = true;
    try {
      const result = await request('heartbeat',{...post(batch.payload),accountId:id});
      if (pending === batch) pending = null;
      accept(result,id,rev);
    } catch (_) { /* Retry the same token within 30 seconds; never accrue offline time. */ }
    finally { tickBusy = false; }
  }
  function restoreAppearanceOrigin() {
    ({tab, previewOpen, previewOrigin, previewStage} = appearanceReturn);
    appearanceReturn=null;
    delete dialog.dataset.appearanceSettings;
    renderKey='';
  }
  async function openThemes() {
    ensureDialog();
    if (dialog.hasAttribute('data-dialog-exit')) await mailaiWaitForDialogClose(dialog);
    if (appearanceReturn) return;
    appearanceReturn={tab,previewOpen,previewOrigin,previewStage,fromPet:dialog.open};
    dialog.dataset.appearanceSettings='';
    tab='themes';previewOpen=false;previewOrigin=null;previewStage=null;renderKey='';
    if(dialog.open) render();
    else await open();
    const content=dialog.querySelector('.pet-tab-content');
    if(content)content.scrollTop=0;
    if(appearanceReturn?.fromPet)dialog.querySelector('[data-pet-close]').focus({preventScroll:true});
  }
  window.mailaiPet = {open, openThemes, refresh, openedEmail(id,accountId) { checkAccount(); reading = {id,account:accountId,since:performance.now()}; }};
  launched.addEventListener('click',event=>open(event.currentTarget));
  document.getElementById('companion-growth-settings').addEventListener('click',event=>open(event.currentTarget));
  document.getElementById('companion-gift-settings').addEventListener('click',async event=>{
    event.currentTarget.focus({preventScroll:true});
    ensureDialog();
    if (dialog.hasAttribute('data-dialog-exit')) await mailaiWaitForDialogClose(dialog);
    tab='gifts';previewOpen=false;previewOrigin=null;previewStage=null;renderKey='';
    message('');
    await open();
  });
  document.getElementById('companion-theme-settings')?.addEventListener('click',event=>{
    event.currentTarget.focus({preventScroll:true});
    void openThemes();
  });
  document.addEventListener('mailai:language-changed',() => { feedback = null; renderKey = ''; message(''); paint(); if (!state) level.textContent = t('level',1); });
  new MutationObserver(checkAccount).observe(document.getElementById('account-mailbox-nav'),{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
  window.mailaiEnergy.register('companion-growth',tick,10000);
  motionPreference.addEventListener('change', () => {
    clearPaperPresses();
    updatePreviewMotion();
  });
  document.addEventListener('mailai:assistant-portrait',watchRewardMotion);
  new MutationObserver(updatePreviewMotion).observe(document.body,{attributes:true,attributeFilter:['class']});
  watchRewardMotion();
  updateLetterheadSky();
  checkAccount();
})();
