/* A shared model is checked with the same connection as the text draft. */
(() => {
  const el = id => document.getElementById(id);
  const mode = el('vision-mode'), provider = el('vision-provider'), name = el('multimodal-model');
  const url = el('vision-base-url'), key = el('vision-api-key'), ssl = el('vision-verify-ssl');
  const enabled = el('model-multimodal-enabled'), pdf = el('model-document-input');
  const profileId = () => provider.value.replace(/^saved:/, '');
  const saved = () => _systemConfig?.model?.profiles?.[profileId()];
  const active = () => enabled.checked || pdf.value === 'native_pdf';
  let checkedStatus = null;
  const note = el('vision-status');
  function renderVision() {
    const independent = mode.value === 'separate';
    el('vision-settings').hidden = !active();
    el('vision-service').hidden = !independent;
    el('vision-model-field').hidden = mode.value === 'shared';
    let host;
    try { host = new URL((independent ? url : el('model-base-url')).value).hostname; } catch (_) {}
    const model = mode.value === 'shared' ? el('model-name').value : name.value;
    el('vision-mismatch').hidden = host !== 'api.deepseek.com' || !/^kimi/i.test(model.trim());
    const hint = checkedStatus === 'supported' ? 'visionReady' : checkedStatus === 'text_only' ? 'visionTextOnly' :
      mode.value === 'shared' ? 'visionPending' : '';
    note.hidden = !enabled.checked || !hint || !el('vision-mismatch').hidden;
    if (!note.hidden) mailaiBindUI(note,'textContent',()=>mailaiT('model.' + hint));
  }
  function providers(value) {
    const options = [...el('model-provider').options].map(o => new Option(o.textContent, o.value));
    const stored = options.filter(o => _systemConfig?.model?.profiles?.[o.value])
      .map(o => new Option(mailaiT('model.visionSaved') + ' · ' + o.textContent, 'saved:' + o.value));
    provider.replaceChildren(...options, ...stored);
    provider.value = value;
  }
  function load(model) {
    checkedStatus = model.vision_status;
    enabled.checked = checkedStatus === 'text_only' || model.multimodal_enabled !== false;
    const service = model.vision_service;
    const specific = model.multimodal_model && model.multimodal_model !== model.model;
    mode.value = service ? 'separate' : specific ? 'model' : 'shared';
    providers(service?.provider || 'custom');
    url.value = service?.base_url || '';
    name.value = service || specific ? model.multimodal_model || '' : '';
    key.value = '';
    ssl.checked = service?.verify_ssl !== false;
    renderVision();
  }
  function payload() {
    if (!active() || mode.value === 'shared') return {multimodal_model:'', vision_service:null};
    if (!name.value.trim()) throw new Error(mailaiT('model.visionRequired'));
    const service = mode.value === 'separate' ? {
      provider:profileId(), base_url:url.value.trim(), api_key:key.value, verify_ssl:ssl.checked,
      use_saved:provider.value.startsWith('saved:') && !key.value && saved()?.base_url === url.value.trim(),
    } : null;
    return {multimodal_model:name.value.trim(), vision_service:service};
  }
  provider.addEventListener('change', () => {
    const reuse = provider.value.startsWith('saved:');
    const profile = reuse ? saved() : _systemConfig?.model?.presets?.find(p => p.id === profileId());
    url.value = profile?.base_url || '';
    name.value = (!profile?.vision_service && profile?.multimodal_model) || profile?.model || '';
    ssl.checked = profile?.verify_ssl !== false;
    key.value = '';
    renderVision();
  });
  url.addEventListener('input', () => {
    key.value = '';
    if (provider.value.startsWith('saved:')) provider.value = profileId();
  });
  function invalidate(event) {
    if (event.target === el('model-provider')) return;
    checkedStatus = null;
    renderVision();
  }
  el('model-config-form').addEventListener('input', invalidate);
  el('model-config-form').addEventListener('change', invalidate);
  document.addEventListener('mailai:language-changed', () => providers(provider.value));
  mailaiBindUI(key, 'placeholder', () => mailaiT('model.visionKeyPh'));
  window.mailaiVisionForm = {load, payload};
})();

(() => {
  const field = document.getElementById('model-api-key');
  const toggle = document.getElementById('model-key-visibility');
  if (!field || !toggle) return;
  function render() {
    const visible = field.type === 'text';
    toggle.setAttribute('aria-pressed', String(visible));
    mailaiBindUI(toggle, "@aria-label", () => (mailaiT(visible ? 'model.keyHideLabel' : 'model.keyShowLabel') || (visible ? '隐藏 API Key' : '显示 API Key')));
    mailaiBindUI(toggle.querySelector('span'), "textContent", () => (mailaiT(visible ? 'model.keyHide' : 'model.keyShow') || (visible ? '隐藏' : '显示')));
  }
  const conceal = () => { field.type = 'password'; render(); };
  toggle.addEventListener('click', () => { field.type = field.type === 'password' ? 'text' : 'password'; render(); });
  document.getElementById('model-provider').addEventListener('change', conceal, true);
  document.getElementById('model-config-form').addEventListener('submit', conceal, true);
  document.getElementById('btn-test-model').addEventListener('click', conceal, true);
  document.getElementById('btn-save-model-only').addEventListener('click', conceal, true);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-system-tab], #btn-close-system, #start-model-later, #start-enable, [data-help-settings]')) conceal();
  }, true);
  const panel = document.querySelector('[data-system-panel="ai"]');
  if (panel) new MutationObserver(() => { if (panel.classList.contains('hidden')) conceal(); }).observe(panel, {attributes:true, attributeFilter:['class']});
  document.addEventListener('mailai:language-changed', render);
  render();
})();

/* Validate and activate one immutable draft; optional diagnostic actions stay separate. */
(() => {
  const form=document.getElementById('model-config-form'),primary=document.getElementById('btn-save-model');
  const feedback=document.getElementById('model-action-feedback'),status=document.getElementById('model-status');
  const more=document.getElementById('model-more-actions');
  const copy=key=>mailaiT(`model.${key}`)||MAILAI_UI_COPY[`model.${key}`][0];
  let busy=false,dirty=false,allowReload=false;
  function message(key,phase='idle',detail=''){
    feedback.dataset.state=phase;
    feedback.setAttribute('role',phase==='error'?'alert':'status');
    mailaiBindUI(feedback,'textContent',()=>copy(key)+(detail?' '+mailaiSystemMessage(detail):''));
  }
  function badge(key,phase=''){
    status.className=`connection-status ${phase}`;
    mailaiBindUI(status,'textContent',()=>copy(key));
  }
  function changed(){
    if(busy)return;
    dirty=true;message('unsaved');badge('draftStatus');
  }
  form.addEventListener('input',changed);
  form.addEventListener('change',changed);
  window.mailaiModelForm={
    retainDraft:()=>!form.closest('#start-model')&&!allowReload&&(dirty||busy),
    loaded:()=>{dirty=false;message('actionHint');},
  };
  async function run(mode){
    if(busy||!form.reportValidity())return;
    more.open=false;
    let payload;
    try{payload=modelFormPayload();}catch(error){message('invalidDraft','error',error.message);feedback.focus();return;}
    const serialized=JSON.stringify(payload);
    const controls=[...form.elements].map(node=>[node,node.disabled]);
    busy=true;form.setAttribute('aria-busy','true');more.inert=true;
    controls.forEach(([node])=>{node.disabled=true;});
    let saving=mode==='save', textOnly=false, visionVerified=false;
    try{
      if(mode!=='save'){
        message('checking','loading');badge('checking');
        mailaiBindUI(primary.querySelector('span'),'textContent',()=>copy('checking'));
        const result=await api('/api/system/model/test',{method:'POST',headers:{'Content-Type':'application/json'},body:serialized});
        if(!result.ok)throw new Error(result.message||copy('checkFailed'));
        const vision=result.multimodal;
        textOnly=!!vision?.text_only;
        visionVerified=!!(vision?.checked && vision.supported);
        if(vision?.checked&&!vision.supported&&!textOnly)throw new Error(vision.message||copy('visionFailed'));
        if(JSON.stringify(modelFormPayload())!==serialized){dirty=true;message('changedDuringCheck','error');badge('draftStatus');return;}
        if(mode==='test'){
          message(textOnly?'visionTestOnly':'testPassed','success');
          badge('testPassedStatus','connected');return;
        }
      }
      saving=true;message('saving','loading');badge('saving');
      mailaiBindUI(primary.querySelector('span'),'textContent',()=>copy('saving'));
      const saved=await api('/api/system/model',{method:'POST',headers:{'Content-Type':'application/json'},body:serialized});
      allowReload=true;
      await loadSystemConfig(saved.config||null);
      message(mode==='save'?'savedOnly':textOnly?'visionTextOnly':visionVerified?'visionSavedBoth':'savedEnabled','success');
    }catch(error){
      message(saving?'saveFailed':'checkFailed','error',error.message);
      badge(saving?'saveFailed':'checkFailed','failed');
      feedback.focus({preventScroll:true});feedback.scrollIntoView({block:'nearest'});
    }finally{
      allowReload=false;busy=false;more.inert=false;form.removeAttribute('aria-busy');
      controls.forEach(([node,disabled])=>{node.disabled=disabled;});
      mailaiBindUI(primary.querySelector('span'),'textContent',()=>copy('validateSave'));
    }
  }
  form.addEventListener('submit',event=>{event.preventDefault();run('validate-save');});
  document.getElementById('btn-test-model').addEventListener('click',()=>run('test'));
  document.getElementById('btn-save-model-only').addEventListener('click',()=>run('save'));
  // The actions open above their trigger inside the settings scroller.
  // Reveal the full menu after keyboard activation or a window resize.
  const menu=more.querySelector('.model-action-menu');
  const revealMenu=()=>{
    if (more.open && menu.getClientRects().length) menu.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  more.addEventListener('toggle',revealMenu);
  new ResizeObserver(revealMenu).observe(form.closest('.system-panel'));
  more.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();more.open=false;more.querySelector('summary').focus();}});
  document.addEventListener('click',event=>{if(!more.contains(event.target))more.open=false;});
})();
