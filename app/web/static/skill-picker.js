/* A selection applies to the next question only. The server checks its digest again. */
(() => {
  const input=document.getElementById('assistant-input');
  const menu=document.getElementById('skill-options');
  const chip=document.getElementById('skill-selection');
  const trigger=document.getElementById('assistant-skill-trigger');
  if(!input||!menu||!chip||!trigger)return;
  let bound=null,items=[],matches=[],index=0,ticket=0,fetching=false,browsing=false;
  const owner=()=>activeMailAccount()?.id;
  // Only retain unsent questions in this window. Never persist them in browser storage.
  const drafts=new Map();
  const query=()=>input.value.match(/^\/([^\s/]*)$/u)?.[1];
  let releaseMenu;
  const dismiss=()=>{
    releaseMenu?.();releaseMenu=null;
    ++ticket;fetching=false;browsing=false;trigger.setAttribute('aria-expanded','false');items=[];matches=[];
    menu.hidden=true;menu.replaceChildren();
    input.removeAttribute('aria-activedescendant');
    input.removeAttribute('aria-controls');
  };
  function reset(){
    dismiss();bound=null;chip.hidden=true;chip.replaceChildren();
  }
  function renderChip(s){
    chip.innerHTML=`<button type="button" aria-label="${esc(mailaiText('取消指定技能'))} · ${esc(s.base==='workiq'?mailaiText(s.title):s.title)}"><span>${esc(s.base==='workiq'?mailaiText(s.title):s.title)}</span><span aria-hidden="true">×</span></button>`;
    chip.hidden=false;
    if(s.invalid)chip.querySelector('button').classList.add('is-stale');
  }
  function switchAccount(next){
    const previous=owner();
    if(previous===next)return;
    if(previous&&(input.value||bound))drafts.set(previous,{text:input.value,bound});
    const draft=drafts.get(next);
    drafts.delete(next);
    reset();
    input.value=draft?.text||'';
    if(draft?.bound?.account===next){
      bound=draft.bound;
      renderChip(bound);
    }
    window.resizeAssistantInput?.();
  }
  function select(s,example=''){
    if(!s?.enabled||!owner())return;
    const previous=input.value;
    const text=query()!==undefined||!previous.trim()||previous===bound?.example?example:previous;
    window.showSecretaryChat?.();
    reset();
    bound={name:s.name,base:s.base||'',title:s.base==='workiq'?mailaiText(s.title):s.title,digest:s.digest,account:owner(),example};
    renderChip(s);
    input.value=text;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.focus();
    input.setSelectionRange(text.length,text.length);
  }
  function highlight(n){
    if(!matches.length)return;
    index=(n+matches.length)%matches.length;
    const buttons=menu.querySelectorAll('[role=option]');
    buttons.forEach((b,i)=>b.setAttribute('aria-selected',String(i===index)));
    input.setAttribute('aria-activedescendant',buttons[index].id);
    buttons[index].scrollIntoView({block:'nearest'});
  }
  function render(){
    const q=browsing?'':query()?.toLowerCase();
    if(q===undefined)return dismiss();
    matches=items.filter(s=>s.enabled&&(s.title+' '+s.name+' '+(s.base==='workiq'?mailaiText(s.title):'')).toLowerCase().includes(q));
    menu.hidden=false;trigger.setAttribute('aria-expanded','true');
    input.setAttribute('aria-controls',menu.id);
    input.removeAttribute('aria-activedescendant');
    menu.innerHTML=matches.map((s,i)=>`<button type="button" role="option" id="skill-option-${i}" data-index="${i}"><span>${esc(s.base==='workiq'?mailaiText(s.title):s.title)}</span><small>${esc(s.name)}</small></button>`).join('')||
      `<button type="button" data-library>${esc(mailaiText('未找到启用的技能，前往技能页'))}</button>`;
    for(const option of menu.querySelectorAll('button'))option.prepend(mailaiMenuIcon('skill'));
    releaseMenu??=anchorComposerSurface(menu,trigger);
    highlight(0);
  }
  async function update(){
    if((!browsing&&query()===undefined)||!owner())return dismiss();
    if(fetching)return;
    if(!menu.hidden&&items.length)return render();
    const t=++ticket,accountId=owner();
    fetching=true;
    try{
      const rows=await api('/api/assistant/skills',{accountId});
      if(t!==ticket||accountId!==owner())return;
      items=rows;render();
    }catch(e){
      if(t===ticket&&accountId===owner())toast(mailaiSystemMessage(e.message),'error');
    }finally{if(t===ticket)fetching=false;}
  }
  trigger.addEventListener('click',()=>{
    if(!menu.hidden||fetching){dismiss();return;}
    document.getElementById('assistant-scope-picker').open=false;
    browsing=true;
    input.focus();
    update();
  });
  chip.addEventListener('click',()=>{reset();input.focus();});
  menu.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b)return;
    if(b.hasAttribute('data-library')){
      if(query()!==undefined)input.value='';
      window.resizeAssistantInput?.();
      window.mailaiSkills.open();
    }else select(matches[Number(b.dataset.index)]);
  });
  input.addEventListener('input',e=>{browsing=false;if(!e.isComposing)update();});
  input.addEventListener('compositionend',update);
  input.addEventListener('focus',()=>{if(query()!==undefined)update();});
  input.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229)return;
    if(menu.hidden&&!fetching)return;
    if(e.key==='Escape')dismiss();
    else if(e.key==='ArrowDown'||e.key==='ArrowUp')highlight(index+(e.key==='ArrowDown'?1:-1));
    else if(e.key==='Enter'&&!e.shiftKey){
      if(matches.length)select(matches[index]);
      else if(!fetching&&query()==='skills')return;
    }else return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  document.addEventListener('pointerdown',e=>{
    if((!menu.hidden||fetching)&&e.target!==input&&!menu.contains(e.target)&&!trigger.contains(e.target))dismiss();
  },true);
  function selection(){
    if(query()!==undefined&&query()!=='skills'){
      if(matches.length)select(matches[index]);else update();
      return false;
    }
    if(!bound)return undefined;
    if(bound.account!==owner()){reset();return false;}
    if(bound.invalid){toast(mailaiText('技能已停用、移除或更新，请重新打开技能库'),'warn');return false;}
    const allowScoped = bound.base === 'instruction';
    if((!allowScoped && (document.getElementById('assistant-scope').value!=='account'||assistantPinnedScope?.length))||
        window.assistantImages?.snapshot()?.length||window.assistantAttachments?.snapshot()?.length){
      toast(allowScoped ? mailaiText('通用技能暂不支持输入框附加的图片或文件，请先移除后再试。') : mailaiText('使用技能前，请切换到当前邮箱范围并移除附加材料。'),'warn');
      return false;
    }
    return {name:bound.name,digest:bound.digest};
  }
  function disabled(name){
    if(bound?.name!==name)return;
    bound.invalid=true;
    chip.querySelector('button').classList.add('is-stale');
  }
  window.mailaiSkillPicker={select,selection,dismiss,reset,disabled,switchAccount};
})();
