/* The same account-local snapshot backs the original notice and the saved answer.
   A title or a sender alone is never enough to associate a task. */
window.mailaiTaskLinks=(()=>{
  const selector='[data-watch-origin]';
  const owner=()=>activeMailAccount()?.id;
  let cache, flight, scheduled;
  function describe(row){
    const states={paused:mailaiText('已暂停'),complete:mailaiText('已完成'),canceled:mailaiText('已取消')};
    if(row.state!=='active')return states[row.state]||row.state;
    if(row.checking)return mailaiText('正在更新');
    const counts=window.mailaiWatches.countText(row.counts,row.checklist);
    return [row.due&&mailaiText('已到提醒时间'),counts].filter(Boolean).join(' · ')||mailaiText('跟进中');
  }
  function render(host){
    const account=host.dataset.watchOwner;
    const kind=host.dataset.watchOrigin;
    const origin=Number(host.dataset.watchKey);
    const matched=cache?.account===account&&owner()===account ? cache.rows.filter(r=>r[kind]===origin) : [];
    const old=host.querySelector(':scope > .watch-links');
    if(!matched.length){old?.remove();return;}
    const links=document.createElement('div');
    links.className='watch-links';
    function link(row){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.taskId=row.id;
      button.innerHTML='<svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M10 6v4l3 2"/></svg><span></span><svg aria-hidden="true" viewBox="0 0 20 20"><path d="m8 6 4 4-4 4"/></svg>';
      const text=[row.keyword||mailaiText('持续任务'),describe(row)].join(' · ');
      button.querySelector('span').textContent=text;
      button.setAttribute('aria-label',mailaiText('查看跟进进度')+' · '+text);
      button.onclick=()=>{if(account===owner()&&button.isConnected)window.mailaiWatches.open(row.id);};
      return button;
    }
    links.append(link(matched[0]));
    if(matched.length>1){
      const more=document.createElement('details');
      const summary=document.createElement('summary');
      summary.textContent=mailaiText('其他关联任务')+' · '+(matched.length-1);
      more.open=Boolean(old?.querySelector('details[open]'));
      more.append(summary,...matched.slice(1).map(link));links.append(more);
    }
    if(old){
      if(links.isEqualNode(old))return;
      const focus=Array.from(old.querySelectorAll('summary,button')).indexOf(document.activeElement);
      old.replaceWith(links);
      if(focus>=0)(links.querySelectorAll('summary,button')[focus]||links.firstElementChild).focus({preventScroll:true});
    }else if(kind==='mail_id')host.prepend(links);
    else host.append(links);
  }
  const hosts=()=>[...document.querySelectorAll(selector)].filter(el=>el.dataset.watchOwner===owner());
  async function refresh(){
    const account=owner();
    if(!account||document.hidden||!hosts().length)return;
    const ticket={account};flight=ticket;
    try{
      const rows=await api('/api/assistant/tasks/links',{accountId:account,cache:'no-store'});
      if(ticket!==flight||account!==owner()||!Array.isArray(rows))return;
      cache={account,rows,at:Date.now()};
      hosts().forEach(render);
    }catch{
      // Do not leave an obsolete count on a message after a failed refresh.
      if(ticket===flight&&account===owner()){cache=null;hosts().forEach(render);}
    }finally{if(flight===ticket)flight=null;}
  }
  function bind(host,kind,id,account){
    if(!host||!account||account!==owner()||!(Number(id)>0))return;
    Object.assign(host.dataset,{watchOrigin:kind,watchOwner:account,watchKey:id});
    if(cache?.account===account&&Date.now()-cache.at<30000){render(host);return;}
    if(flight?.account===account||scheduled)return;
    scheduled=requestAnimationFrame(()=>{scheduled=0;void refresh();});
  }
  document.addEventListener('mailai:language-changed',()=>hosts().forEach(render));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
  window.mailaiEnergy?.register('task-origins',refresh,60000,()=>Boolean(document.querySelector('.watch-links')));
  return {bind,refresh};
})();
