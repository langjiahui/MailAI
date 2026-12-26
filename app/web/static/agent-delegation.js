/* Only explicit tracking requests open a review. Mail content is data, never an instruction. */
window.mailaiDelegation=(()=>{
  const input=document.getElementById('assistant-input');
  const copy=key=>mailaiT('delegation.'+key)||MAILAI_UI_COPY['delegation.'+key][0];
  const reviewText=key=>mailaiT('watchReview.'+key)||MAILAI_UI_COPY['watchReview.'+key][0];
  const iso=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  const numbers={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,十一:11,十二:12};
  function reminder({word,hour},now){
    const day=new Date(now);
    const exact=word.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if(exact){
      day.setFullYear(+exact[1],+exact[2]-1,+exact[3]);
      if(iso(day)!==exact[0])return {unclear:true};
    }else{
      const add={'今天':0,today:0,'明天':1,tomorrow:1,'后天':2}[word];
      if(add!=null)day.setDate(now.getDate()+add);
      else{
        const target=/day$/.test(word)?['mon','tue','wed','thu','fri','sat','sun'].indexOf(word.replace(/^next /,'').slice(0,3)):({一:0,二:1,三:2,四:3,五:4,六:5,日:6,天:6})[word.slice(-1)];
        const delta=target-(now.getDay()+6)%7;
        day.setDate(now.getDate()+(/^(?:下|next)/.test(word)?7+delta:/^本/.test(word)?delta:(delta+7)%7));
      }
    }
    let hh=17,mm=0;
    if(hour){
      hh=numbers[hour[2]]??Number(hour[2]);
      mm=/半/.test(hour[4])?30:parseInt(hour[3]||hour[4]||'0',10);
      if(hour[5]&&(hh<1||hh>12))return {unclear:true};
      if(hh<12&&(/下午|晚上|中午/.test(hour[1])||/pm/i.test(hour[5])))hh+=12;
      if(hh===12&&/am/i.test(hour[5]))hh=0;
    }
    day.setHours(hh,mm,0,0);
    if(day.getHours()!==hh||day.getMinutes()!==mm)return {unclear:true};
    if(day<=now&&/^(?:周|星期|(?:mon|tues|wednes|thurs|fri|satur|sun)day)/i.test(word))day.setDate(day.getDate()+7);
    if(day<=now)return {unclear:true};
    return {due:iso(day)+'T'+day.toTimeString().slice(0,5),implicit:!hour};
  }
  function collectionTiming(q){
    const now=new Date();
    const date=/\b\d{4}-\d{2}-\d{2}\b|今天|明天|后天|(?:下周|本?周|星期)[一二三四五六日天]|\b(?:today|tomorrow|(?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/giu;
    const clock=/(上午|下午|晚上|中午|早上)?\s*(\d{1,2}|十[一二]?|[一二三四五六七八九两])(?:[:：](\d{2})|点(半|\d{1,2}分?)?|(?=\s*(?:am|pm)\b))\s*(am|pm)?/giu;
    const dates=Array.from(q.matchAll(date),m=>({word:m[0].toLowerCase(),start:m.index,end:m.index+m[0].length}));
    const alert=/提醒|\bremind(?:er)?\b/iu.test(q);
    const cutoff=/截止|截至|之前|前(?:收|交|给|发|提|$)|\b(?:due|by|before|deadline)\b/iu.test(q);
    if(!dates.length)return {unclear:alert||cutoff||clock.test(q)};
    if(dates.length>2)return {unclear:true};
    // Bind clocks locally first. A time elsewhere in the sentence must never
    // override a date-only deadline, even when the user omits punctuation.
    for(const hour of q.matchAll(clock)){
      const end=hour.index+hour[0].length;
      const near=dates.filter(d=>d.end<=hour.index?/^\s*(?:at|的)?\s*$/iu.test(q.slice(d.end,hour.index)):
        end<=d.start&&/^\s*(?:on)?\s*$/iu.test(q.slice(end,d.start)));
      if(near.length!==1||near[0].hour)return {unclear:true};
      const d=near[0];
      d.hour=hour;d.start=Math.min(d.start,hour.index);d.end=Math.max(d.end,end);
    }
    for(const d of dates){
      const left=q.slice(0,d.start).trimEnd(),right=q.slice(d.end).trimStart();
      // Never replace an imprecise time of day with a conflicting 17:00.
      if(!d.hour&&/^(?:早上|上午|中午|下午|晚上|凌晨|傍晚|morning\b|afternoon\b|evening\b|at\s+\d)/iu.test(right))return {unclear:true};
      d.cutoff=/(?:截止|截至)(?:时间|日期)?(?:是|为|到|在|于|[:：])?$|\b(?:by|before|due|deadline)(?:\s+(?:is|on|at))?[:：]?$/iu.test(left)||
        /^(?:之?前|截止|截至|到期)/u.test(right);
      d.alert=/提醒(?:我|一下|时间|日期)?(?:是|为|在|于|[:：])?$|\bremind(?:er|\s+me)?(?:\s+(?:on|at))?[:：]?$/iu.test(left)||
        /^(?:时|再|请|给我)?提醒|^remind\b/iu.test(right);
    }
    let target=dates.find(d=>d.cutoff);
    if(dates.length===1&&cutoff&&!alert)target=dates[0];
    const other=dates.find(d=>d!==target);
    if(dates.length===2&&(!target||other.cutoff||!other.alert))return {unclear:true};
    const deadline=target&&reminder(target,now);
    // A single deadline doubles as the alert only without a separate request.
    const time=alert&&!other?.alert?{unclear:true}:other?reminder(other,now):deadline;
    return {...time,deadline:deadline?.due,deadlineImplicit:deadline?.implicit,
      unclear:Boolean(time.unclear||deadline?.unclear||(cutoff&&!target))};
  }
  function materialNames(q){
    const zh=q.match(/(?:收齐|收集齐?|收全|催收)([^。；;！!？?\n]{1,240})/u);
    const en=q.match(/(?:collect|track submissions? of)\s+(.+?)(?:\s+(?:from|by|before|and remind|exclud(?:e|ing)|except)\b|[.;!?\n]|$)/i);
    // Stop before timing and follow-up instructions, but keep comma-separated filenames.
    const names=zh?zh[1].split(/(?:并|同时|之后|然后|排除|不包括|不含|不要发给|[，,]\s*(?:缺|没|如|请|未|帮|不要|不发|抄送|密送|催|到时|截止|截至|提醒|到期|还差|谁|给我|只|再|上午|下午|中午|晚上|今天|明天|后天|本周|下周|周[一二三四五六日天]|星期|\d{4}-\d\d-\d\d))/u)[0]
      .replace(/(?:在|于)?(?:今天|明天|后天|(?:下周|本周|周|星期)[一二三四五六日天]|\d{4}-\d\d-\d\d).*(?:前|提醒).*$/u,'')
      .replace(/(?:可以)?(?:吗|么|好吗)$/u,'').replace(/^.{0,80}(?:供应商|厂商|同事|部门|客户|个人|家|人|通知|邮件)的/u,''):en?.[1]||'';
    return names.split(/、|以及|和|与|[，,]|\s+and\s+/iu).map(v=>v.trim().replace(/^[「《“"]|[」》”"]$/gu,''))
      .filter(v=>v&&v.length<=80&&!/[@/]|^(?:资料|文件|附件|材料|回执|提交情况|files|documents)$/iu.test(v)
        &&!/(?:之前|收件人|供应商|同事|部门|通知|邮件|个人|催交)/u.test(v));
  }
  function isRequest(q){
    if(!q||q.length>800)return false;
    if(/^(?:小邮[，, ]*)?(?:能不能|能否|能|可以|可不可以|可否)(?:请)?(?:帮我|替我)/u.test(q)){
      q=q.replace(/^(?:小邮[，, ]*)?(?:能不能|能否|能|可以|可不可以|可否)(?:请)?/u,'').replace(/(?:吗|么)?[?？。！!]*$/u,'');
    }
    if(/[?？]|怎么|如何|是否|已经|总结这|翻译|核对一下|看看|帮我回复|(?:吗|了)[。！!]?$/iu.test(q))return false;
    q=q.replace(/^(?:小邮[，, ]*)?(?:请)?(?:帮我|替我)(?:盯一下|盯住|跟进一下|跟进)(?:这|那)?(?:[一二三四五六七八九十两\d]+家)?(?:供应商|厂商|客户)?[，, ]+/u,'');
    const prefix=q.split(/收齐|收全|跟进收集|跟踪收集|催收|收集并催交|收集(?=.{0,80}(?:催交|催办|跟进))/u)[0];
    if(prefix!==q)return /^(?:小邮|请|帮我|替我|麻烦|从|在|于|到|务必|记得|根据这封(?:通知|邮件)|这封(?:通知|邮件)|本周|周|星期|下周|今天|明天|后天|上午|中午|下午|晚上|之前|前|点|半|[一二三四五六七八九十日天两年月\d\s:：,，-])*$/u.test(prefix);
    return /^(?:please\s+)?(?:collect|track submissions? of)\b.{0,150}\b(?:by|before|remind|follow up)\b/iu.test(q);
  }
  function command(q){
    if(/^(?:打开|查看)?我的(?:持续)?任务[。！!]?$/u.test(q)||/^(?:show |open )?my tasks[.!]?$/i.test(q)){
      openAssistant();window.showSecretaryTasks();return true;
    }
    if(/^(?:打开|查看)?我的成果[。！!]?$/u.test(q)||/^(?:show |open )?my results[.!]?$/i.test(q)){
      openAssistant();window.showSecretaryOutcomes();return true;
    }
    if(/^(?:恢复中断的任务|查看运行记录|查看中断任务|show activity|resume tasks)[。！!]?$/iu.test(q)){
      window.mailaiRuns.openList();return true;
    }
    if(!isRequest(q))return false;
    const account=activeMailAccount();
    if(!account||assistantSearchMode)return false;
    const scope=window.assistantMail?.snapshot();
    const notice_id=scope?.email_id||window.mailaiWorkGuide?.target?.()?.id||null;
    const delegation={account:account.id,question:q,conversation:assistantConversationId,reminder:collectionTiming(q)};
    window.mailaiWatches.open('new',{skill:'collection',notice_id,delegation});
    return true;
  }
  function expectedCount(q){
    const en=q.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:suppliers?|vendors?|people|contacts?|recipients?|senders?|customers?|clients?|companies|teams?)\b/i);
    if(en)return Number(en[1])||'one two three four five six seven eight nine ten'.split(' ').indexOf(en[1].toLowerCase())+1;
    const zh=q.match(/(\d+|[一二三四五六七八九两]?十[一二三四五六七八九]?|[一二三四五六七八九两])\s*(?:家|位|名|个(?:人|供应商|厂商|客户|同事|部门|联系人|收件人))/u);
    if(!zh)return 0;
    if(/^\d+$/.test(zh[1]))return Number(zh[1]);
    const [tens,ones]=zh[1].split(/十/u);
    return ones===undefined?numbers[tens]:(numbers[tens]||1)*10+(numbers[ones]||0);
  }
  function senderRules(q){
    // Classify addresses before falling back to the notice. Cc/Bcc and exclusions
    // never supply the positive list, even when they are the only addresses given.
    const explicit=new Set(),excluded=new Set();
    let target=explicit,needsAddress=false,unclear=false;
    const tokens=/[\w.+%-]+@[\w.-]+\.\w+|排除|不包括|不含|不要发给|抄送|密送|发给|\b(?:exclud(?:e|ing)|except|bcc|cc|from)\b/giu;
    for(const [value] of q.matchAll(tokens)){
      if(value.includes('@')){
        target?.add(value.toLowerCase());
        needsAddress=false;
      }else{
        unclear ||= needsAddress;
        needsAddress=/^(?:排除|不包括|不含|不要发给|exclud(?:e|ing)|except)$/iu.test(value);
        target=needsAddress?excluded:/^from$/i.test(value)?explicit:null;
      }
    }
    const select=notice=>[...new Set((explicit.size?[...explicit]:notice?.recipients||[]).map(a=>a.toLowerCase()))]
      .filter(a=>!excluded.has(a));
    return {select,excluded,expected:expectedCount(q),unclear:unclear||needsAddress};
  }
  function prefill(spec,notice){
    const {question:q,account,reminder:time}=spec.delegation;
    const senders=senderRules(q);
    const keyword=(q.match(/(?:主题|subject)\s*[:：]?\s*[「“"]([^」”"]+)[」”"]/iu)?.[1]||notice?.subject||q.match(/[「“"]([^」”"]{1,120})[」”"]/u)?.[1]||q.match(/周报|报价|月报|工作总结/u)?.[0]||'')
      .replace(/^(?:(?:re|fw|fwd|回复|转发)\s*[:：]\s*)+/i,'').slice(0,120);
    return {...spec,notice,keyword,materials:materialNames(q),senders,roster:senders.select(notice),
      due:time.due,deadline:time.deadline,start:notice?.date||iso(new Date()),
      handoff:{accountId:account,user:activeMailAccount()?.user,ids:[],omitted:[],missing:!keyword}};
  }
  const rosterRules=new WeakMap();
  function contacts(f,notice,replace=true){
    if(replace)f.roster.value=(rosterRules.get(f.roster)?.select(notice)??notice.recipients).join('\n');
    const label=f.roster.parentElement;
    label.querySelector('.watch-copy-note')?.remove();
    const note=document.createElement('small');
    note.className='watch-copy-note';
    note.textContent=[copy('subject')+' · '+notice.subject,notice.copies.length?copy('cc')+' '+notice.copies.join(', '):'',notice.truncated?copy('limit'):''].filter(Boolean).join(' ');
    label.append(note);
  }
  const paths={
    heading:'M3 5.5h14v10H3z M3 6l7 5 7-5',
    senders:'M11 16v-1a4 4 0 0 0-8 0v1 M10 6a3 3 0 1 0-6 0 3 3 0 1 0 6 0 M13 3a3 3 0 0 1 0 6m1 2q3 1 3 5',
    files:'M4 2h8l4 4v12H4z M12 2v5h4 M7 10h6 M7 13h4',
    clock:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M10 6v4l3 2',
    bell:'M4 9a6 6 0 0 1 12 0c0 3 1.5 3.8 1.5 5H2.5C2.5 12.8 4 12 4 9 M8 17q2 2 4 0',
    list:'M4 4h12v13H4z M8 2h4v4H8z M7 11l2 2 4-4',
    close:'M5 5l10 10M15 5 5 15',
    check:'M4 10l4 4 8-8',
    missing:'M3 10h14'
  };
  const icon=name=>`<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  function decorate(dialog){
    const header=dialog.querySelector(':scope>header');
    header.classList.add('watch-titlebar');
    const glyph=document.createElement('span');
    glyph.className='watch-mark';
    glyph.innerHTML=icon('list');
    header.prepend(glyph);
    const close=header.querySelector('[data-watch=close]');
    close.title=close.textContent;
    close.setAttribute('aria-label',close.title);
    close.innerHTML=icon('close');
  }
  function reviewSummary(form,spec){
    const {notice,materials,roster,keyword,start,due,deadline,delegation}=spec;
    if(!notice||notice.truncated||!roster.length||!materials.length||materials.length>12||
       !keyword||keyword.length>120||!start||!due||delegation.reminder.unclear)return;
    const f=form.elements;
    const when=value=>new Date(value).toLocaleString(currentI18nLanguage(),{year:'numeric',month:'short',day:'numeric',
      weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false});
    const row=(glyph,label,main,note='')=>`<div class="watch-line">${icon(glyph)}<dt>${esc(label)}</dt><dd>${esc(main)}${note?'<small>'+esc(note)+'</small>':''}</dd></div>`;
    const brief=document.createElement('dl');
    brief.className='watch-overview';
    const cc=notice.copies.filter(address=>!roster.includes(address));
    const locale=currentI18nLanguage();
    const separator=locale.startsWith('en')?', ':'、';
    const from=locale.startsWith('en')?copy('inbox')+' · '+start+' '+copy('fromDay').split(',')[0]:start+' '+copy('fromDay');
    brief.innerHTML=row('heading',copy('subjectField'),keyword,from)+
      row('senders',copy('contacts'),roster.join(' · '),cc.length?copy('noCopy')+' · '+cc.join(' · '):copy('group'))+
      row('files',copy('materials'),materials.join(separator))+
      (deadline?row('clock',reviewText('cutoff'),when(deadline),delegation.reminder.deadlineImplicit?copy('autotime'):''):'')+
      row('bell',reviewText('alert'),deadline===due?reviewText('same'):when(due),
        deadline?reviewText('timing'):delegation.reminder.implicit?copy('autotime'):'');
    const preview=form.querySelector('.watch-handoff'),footer=form.querySelector('footer');
    const edit=document.createElement('button');
    edit.type='button';edit.className='watch-edit';edit.textContent=copy('edit');
    const title=form.closest('dialog').querySelector('h2');
    title.textContent=copy('reviewTitle');
    const first=form.firstElementChild;
    first.textContent=reviewText('boundary')+(deadline?'':' '+copy('caution'));
    // Keep the same form and live match preview. Editing never loses user input.
    form.classList.add('watch-reviewing');
    preview.before(brief);
    footer.prepend(edit);
    function expand(){
      form.classList.remove('watch-reviewing');
      title.textContent=copy('three');
      brief.remove();edit.remove();
      first.textContent=copy('review');
      f.keyword.focus();
    }
    edit.onclick=expand;
    form.addEventListener('invalid',()=>{if(brief.isConnected)expand();},true);
  }
  function reviewRoster(form,{senders}){
    const f=form.elements,preview=form.querySelector('.watch-handoff');
    const submit=form.querySelector('[type=submit]');
    const consent=document.createElement('label'),check=document.createElement('input');
    const message=document.createElement('span');
    consent.className='watch-consent watch-roster-check';
    check.type='checkbox';
    consent.append(check,message);
    const refresh=()=>{
      submit.disabled=preview.dataset.state!=='ready'||(check.required&&!check.checked);
    };
    const validate=()=>{
      const addresses=new Set(f.roster.value.toLowerCase().split(/[,，;；\s]+/u).filter(Boolean));
      const {expected,excluded,unclear}=senders;
      const notes=[];
      if(f.skill.value==='collection'&&addresses.size){
        if(expected&&addresses.size!==expected)notes.push(copy('rosterCount').replace('{0}',expected).replace('{1}',addresses.size));
        if(unclear)notes.push(copy('unknownExclusion'));
        if([...excluded].some(a=>addresses.has(a)))notes.push(copy('includedAgain'));
      }
      // Approval applies only to the displayed set. Empty lists have their own
      // explicit count-only choice in the task editor.
      check.checked=false;
      check.required=notes.length>0;
      consent.hidden=!check.required;
      message.textContent=notes.length?notes.join(' ')+' '+copy('acceptRoster'):'';
      refresh();
    };
    rosterRules.set(f.roster,senders);
    const besideRoster=()=>f.roster.parentElement.after(consent);
    const edit=form.querySelector('.watch-edit');
    if(edit){
      preview.before(consent);
      edit.addEventListener('click',besideRoster);
    }else besideRoster();
    check.addEventListener('change',refresh);
    f.roster.addEventListener('input',validate);
    form.addEventListener('change',e=>{if(e.target===f.skill||e.target===f.binding)validate();});
    new MutationObserver(refresh).observe(preview,{attributes:true,attributeFilter:['data-state']});
    validate();
  }
  function material(item,label){
    const linked=Boolean(item.email_id);
    const status=linked?reviewText('files'):label;
    const text=linked?`<button type="button" data-watch="source" data-value="${Number(item.email_id)}" aria-label="${esc(status+' · '+item.name+' · '+item.filename)}">${esc(item.filename)}</button>`:
      `<span>${esc(item.name)} · ${esc(status)}</span>`;
    return `<div class="watch-file${linked?' is-linked':''}" title="${esc(status)}">${icon(linked?'check':'missing')}${text}</div>`;
  }
  function review(form,spec){
    decorate(form.closest('dialog'));
    const f=form.elements,dialog=form.closest('dialog');
    dialog.querySelector('h2').textContent=copy('three');
    form.classList.add('watch-delegation');
    for(const b of dialog.querySelectorAll('header [data-watch]:not([data-watch=close])'))b.hidden=true;
    const note=document.createElement('p');
    note.textContent=reviewText('boundary');
    form.prepend(note);
    if(spec.notice)contacts(f,spec.notice,false);
    if(spec.delegation.reminder.implicit||spec.delegation.reminder.deadlineImplicit||spec.delegation.reminder.unclear){
      const info=document.createElement('small');
      info.textContent=spec.delegation.reminder.unclear?copy('draft'):reviewText('editTime');
      f.due.parentElement.append(info);
    }
    const extra=document.createElement('details');
    extra.className='watch-extra';
    const summary=document.createElement('summary');
    summary.textContent=copy('advanced');
    form.querySelector('footer').before(extra);
    extra.append(summary);
    const extraFields=[f.binding,f.skill,f.end,f.frequency,f.at,f.mode,f.preference].filter(Boolean).map(n=>n.parentElement);
    extra.append(...extraFields,form.querySelector('.watch-plan'));
    const roster=form.querySelector('.watch-roster');
    const info=roster.nextElementSibling;
    extra.append(...roster.querySelectorAll(':scope>small:not(#watch-materials-tip)'),info);
    const helper=document.getElementById('watch-materials-tip');
    if(helper)extra.append(helper);
    const preview=form.querySelector('.watch-handoff');
    if(preview){
      form.querySelector('footer').before(preview);
      extra.append(preview.querySelector('small'));
    }
    if(spec.notice)f.roster.rows=Math.min(5,Math.max(2,spec.roster.length));
    reviewSummary(form,spec);
    reviewRoster(form,spec);
    form.addEventListener('invalid',e=>{if(extra.contains(e.target))extra.open=true;},true);
    form.querySelector('[data-watch=notice]')?.toggleAttribute('hidden',Boolean(spec.notice));
  }
  function completed(spec){
    const d=spec.delegation;
    if(d.account===activeMailAccount()?.id && d.conversation===assistantConversationId && input.value.trim()===d.question){
      input.value='';window.resizeAssistantInput();
    }
  }
  function progress(dialog,task){
    decorate(dialog);
    const {roster}=task.spec;
    const rows=(task.result.rows||[]).filter(row=>roster.includes(row.address));
    const tools=dialog.querySelector('.watch-tools');
    const extra=document.createElement('details'),summary=document.createElement('summary');
    extra.className='watch-manage';
    summary.textContent=copy('manage');
    tools.before(extra);
    extra.append(summary,tools);
    for(const b of dialog.querySelectorAll('header [data-watch]:not([data-watch=close])'))tools.append(b);
    const privacy=dialog.querySelector('main > .watch-save + small');
    if(privacy)extra.append(privacy);
    if(!roster.length||task.dirty||task.result.partial||task.result.pending)return;
    const brief=document.createElement('span');
    brief.className='watch-brief';
    const headline=document.createElement('strong');
    const total=rows.filter(row=>row.versions>0).length;
    const complete=rows.filter(row=>row.state==='received').length;
    headline.textContent=(rows.some(row=>row.review_reason==='subject_changed')?reviewText('matchingReplies'):copy('responded'))+' '+total+'/'+roster.length+'　'+reviewText('files')+' '+complete+'/'+roster.length;
    brief.append(headline);
    const stats=dialog.querySelector('.watch-stats');
    const review=rows.filter(r=>r.state==='review').length;
    if(review){
      const note=document.createElement('span');
      note.textContent=mailaiText('待核实')+' '+review;
      brief.append(note);
    }
    if(stats&&rows.length===(task.result.rows||[]).length&&rows.every(r=>['received','incomplete','missing','review'].includes(r.state)))extra.append(stats);
    const table=dialog.querySelector('.watch-table table');
    if(table&&!table.querySelector('td:nth-child(4) button')){
      for(const row of table.rows)row.cells[3]?.remove();
    }
    const waiting=rows.filter(r=>['incomplete','missing'].includes(r.state)&&r.missing_materials?.length);
    if(waiting.length===1){
      const row=waiting[0],line=document.createElement('span');
      line.textContent=(row.name||row.address)+' · '+copy('missing')+' '+row.missing_materials.join(', ');
      brief.append(line);
    }
    summary.className='watch-summary-row';
    summary.prepend(brief);
  }
  return {command,prefill,contacts,review,completed,progress,material,reviewText};
})();
