/* Inline, account-bound previews. Only a separate download action saves a file. */
window.mailaiFiles = (()=>{
  const {t,button,controls,citeFile} = window.mailaiLibrary;
  function node(tag,value,cls){
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(value!==undefined)n.textContent=value;
    return n;
  }
  function downloadButton(file,accountId,active,{saved=false,compact=false}={}){
    const {filename,id}=file;
    const label = t(saved?'download':'fileDownload');
    const path = saved ? '/api/assistant/library/items/'+id+'/file' :
      '/api/assistant/skills/outputs/'+encodeURIComponent(id);
    const b = button(label,'download',btn=>saveMailaiExport({
      button:btn,accountId,active,name:filename,path,
      nativeSave:bridge=>bridge.save_skill_output(accountId,saved?'library':'outputs',id,
        saved?'':filename.split('.').pop().toLowerCase())
    }),compact);
    b.setAttribute('aria-label',label+' '+filename);
    b.classList.add('xy-download');
    return b;
  }
  function card(file,accountId,alive){
    const ext = (file.filename.split('.').pop()||'bin').toLowerCase();
    const size = file.size>=1048576?(file.size/1048576).toFixed(1)+' MB':file.size>=1024?(file.size/1024).toFixed(1)+' KB':file.size+' B';
    const row = node('div',undefined,'xy-file-entry');
    const title = button(t('preview')+' '+file.filename,null,b=>preview(b,row,'outputs',file.id,file.filename),true);
    title.className='skill-file-btn';
    title.setAttribute('aria-expanded','false');
    const type = node('span',undefined,'xy-file-icon');
    type.dataset.type=ext;
    type.innerHTML=xiaoyouIcon(/^(xlsx?|ods|csv|tsv)$/.test(ext)?'chart':/^(png|jpe?g|webp)$/.test(ext)?'image':'file');
    const info = node('span',undefined,'xy-file-info');
    const name = node('b',file.filename);
    name.setAttribute('data-user-content','');
    name.dir='auto';
    info.append(name,node('small',ext.toUpperCase()+' · '+size+' · '+t('preview')));
    title.append(type,info);
    if(file.expired){
      title.disabled=true;
      title.removeAttribute('aria-expanded');
      title.title=t('expired');
      title.setAttribute('aria-label',file.filename+' '+title.title);
      info.lastElementChild.textContent=t('expired');
      row.append(title);
      return row;
    }
    const download = downloadButton(file,accountId,alive);
    const extras = node('div',undefined,'xy-file-options');
    extras.hidden=true;
    const more = button(t('fileMore'),'more',b=>{
      extras.hidden=!extras.hidden;
      b.setAttribute('aria-expanded',String(!extras.hidden));
    },true);
    more.setAttribute('aria-expanded','false');
    controls(extras,false,file.id);
    for(const b of extras.querySelectorAll('[data-keep]')){
      b.classList.remove('xy-icon-only','assistant-turn-btn');
      b.append(node('span',b.title));
    }
    extras.append(button(t('citeFile'),'link',()=>citeFile(row,file)));
    row.append(title,download,more,extras);
    row.addEventListener('keydown',e=>{
      if(e.key!=='Escape')return;
      if(!extras.hidden){more.click();more.focus();}
      else if(row.querySelector('.xy-preview')){title.click();title.focus();}
      else return;
      e.preventDefault();e.stopPropagation();
    });
    return row;
  }
  function preview(trigger,host,source,key,name){
    const old = host.querySelector('.xy-preview');
    trigger.setAttribute('aria-expanded',String(!old));
    if(old){old.remove();return;}
    const accountId=activeMailAccount()?.id;
    const box = node('section',undefined,'xy-preview');
    box.setAttribute('aria-label',t('preview')+' '+name);
    if(host.classList.contains('xy-reader'))host.querySelector('.xy-options').after(box);
    else host.append(box);
    const toolbar = node('div',undefined,'xy-preview-tools');
    const body = node('div',undefined,'xy-preview-body');
    body.tabIndex=0;
    box.append(toolbar,body);
    const close = button(t('collapse'),'close',()=>{trigger.click();trigger.focus({preventScroll:true});},true);
    const note=node('small');
    async function show(page=0){
      toolbar.replaceChildren(note,close);
      note.textContent=t('loading');
      body.replaceChildren();
      try{
        const data=await api('/api/assistant/library/preview/'+source+'/'+encodeURIComponent(key)+'?page='+page,{accountId,timeoutMs:25000});
        if(!box.isConnected||accountId!==activeMailAccount()?.id)return;
        note.textContent=data.message?mailaiSystemMessage(data.message):t('preview');
        if(data.kind==='image'||data.kind==='pdf'){
          const img=node('img');
          img.alt=name;
          img.src='data:image/png;base64,'+data.data;
          body.append(img);
          if(data.kind==='pdf'){
            const prev=button(mailaiText('上一页'),'previous',()=>show(page-1),true);
            const next=button(mailaiText('下一页'),'next',()=>show(page+1),true);
            prev.disabled=page===0;next.disabled=page>=data.page_count-1;
            note.textContent=(page+1)+' / '+data.page_count;
            toolbar.replaceChildren(prev,note,next,close);
          }
        } else if(data.kind==='spreadsheet'){
          const tabs=node('select');
          tabs.setAttribute('aria-label',mailaiText('工作表'));
          for(const [i,sheet] of data.sheets.entries())tabs.add(new Option(sheet.name,String(i)));
          tabs.onchange=()=>{
            const grid=node('table');
            for(const [i,values] of data.sheets[Number(tabs.value)].rows.entries()){
              const row=grid.insertRow();
              for(const value of values)row.append(node(i?'td':'th',value));
            }
            body.replaceChildren(grid);
            body.scrollTop=0;
          };
          toolbar.prepend(tabs);
          if(data.sheets.length)tabs.onchange();
        } else if(data.kind==='document'){
          // The same sanitized allowlist as the local Word attachment reader.
          const paper=node('article');
          paper.innerHTML=data.html;
          body.append(paper);
        } else if(data.kind==='text' && /\.pptx$/i.test(name)){
          const pages=data.text.split(/(?=^幻灯片 \d+\n)/m);
          note.textContent=t('slideText');
          const choose=node('select');
          choose.setAttribute('aria-label',note.textContent);
          pages.forEach((s,i)=>choose.add(new Option((i+1)+' / '+pages.length,String(i))));
          choose.onchange=()=>{body.replaceChildren(node('pre',pages[Number(choose.value)]));body.scrollTop=0;};
          toolbar.prepend(choose);choose.onchange();
        } else if(data.kind==='text')body.append(node('pre',data.text));
        else note.textContent=data.message||t('unavailable');
        body.scrollTop=0;
      } catch(e){
        if(box.isConnected && accountId===activeMailAccount()?.id)note.textContent=mailaiSystemMessage(e.message);
      }
    }
    show();
  }
  return {card,preview,downloadButton};
})();
