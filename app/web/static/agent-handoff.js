/* A chat turn can suggest a watch. Only the existing editor can submit one. */
(() => {
  const day=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  function dates(question,stamp,conditions) {
    // Structured refinements take priority, including a date removed by a later search.
    if(conditions)return {start:conditions.after,end:conditions.before};
    const base=new Date(stamp||Date.now());
    if(!Number.isFinite(base.getTime()))return {};
    const offset=n=>day(new Date(base.getFullYear(),base.getMonth(),base.getDate()+n));
    const monday=-(base.getDay()+6)%7;
    const explicit=question.match(/\b\d{4}-\d\d-\d\d\b/g);
    if(explicit)return {start:explicit[0],end:explicit[1]};
    if(/昨天|昨日|yesterday/i.test(question))return {start:offset(-1),end:offset(-1)};
    if(/今天|今日|本日|\btoday\b/i.test(question))return {start:offset(0)};
    if(/上周|上星期|last week/i.test(question))return {start:offset(monday-7),end:offset(monday-1)};
    if(/本周|这周|这星期|this week/i.test(question))return {start:offset(monday)};
    if(/本月|这个月|this month/i.test(question))return {start:offset(1-base.getDate())};
    const days=question.match(/(?:最近?|过去|last|past)\s*(\d{1,3})\s*(?:天|days?)/i);
    if(days&&+days[1])return {start:offset(1-Number(days[1]))};
    if(/近一周|过去一周|近七天|过去七天/.test(question))return {start:offset(-6)};
    return {};
  }
  function workType(q,conditions) {
    if(conditions?conditions.unread:/未读|\bunread\b/i.test(q))
      return /通知|订阅|notifications?|newsletters?/i.test(q)?'cleanup':'unread';
    if(/催交|收齐|应交|缺交|收集|collect\b|submissions?/i.test(q))return 'collection';
    if(/报价|比价|quotes?\b|quotations?\b/i.test(q))return 'quotes';
    if(/周报|weekly\s+(?:report|update)/i.test(q))return 'weekly';
    if(/项目|进展|进度|合同|跟进|project|contract|progress|follow.up/i.test(q))return 'project';
    return 'weekly';
  }
  function subject(q,conditions,keywords,titles) {
    if(conditions?.subject)return conditions.subject;
    if(keywords.length)return keywords.find(word=>titles.some(title=>title.toLowerCase().includes(word.toLowerCase())))||keywords[0];
    const quoted=q.match(/[「“"《]([^」”"》]+)[」”"》]/)?.[1];
    if(quoted&&!conditions)return quoted;
    const topic=q.match(/(?:项目|工作|销售|营销)?周报|日报|月报|采购合同|报价|合同|验收单|发票|周会|weekly report|quotation|invoice|contract/ig);
    if(topic&&!conditions)return topic.find(word=>titles.some(title=>title.toLowerCase().includes(word.toLowerCase())))||topic[0];
    if(conditions || /未读|\bunread\b/i.test(q))return '';
    // Never put the entire instruction into a literal subject filter.
    const exact=titles.find(title=>title.length>1&&q.toLowerCase().includes(title.toLowerCase()));
    return exact || (titles.length===1?titles[0]:'');
  }
  function openTurn(node,question,sourceIds,run){
    const account=activeMailAccount();
    const turn=node._watchTurn;
    const sources=[...node.querySelectorAll('[data-source-account]:not(.turn-previous *)')];
    if(!account || [turn?.account,run?.account,...sources.map(s=>s.dataset.sourceAccount)].some(id=>id&&id!==account.id))
      return toast(mailaiText('邮箱账号已切换，请重新开始。'),'warn');
    const ids=[...new Set([...(run?.source_ids||[]),...sourceIds,...(turn?.ids||[])])].filter(i=>Number.isSafeInteger(i)&&i>0);
    const titles=[...new Set([...(run?.sources||[]).map(s=>s.subject),
      ...sources.map(s=>s.dataset.sourceSubject||s.querySelector('.source-subject')?.textContent)]
      .filter(s=>s&&s!==mailaiText('（无主题）')).map(s=>s.replace(/^(?:(?:re|fw|fwd|回复|转发)\s*[:：]\s*)+/i,'').trim()))];
    const fields=run?.conditions && Object.fromEntries(run.conditions.map(c=>[c.field,c.value]));
    const q=run?.question||question;
    const terms=run?.keywords||[];
    const value=subject(q,fields,terms,titles).trim();
    const keyword=value.length<=120?value:'';
    const skill=workType(q+' '+keyword,fields);
    const range=dates(q,node.dataset.turnAt,fields);
    const labels={sender:mailaiText('发件人'),recipient:mailaiText('收件人'),filename:mailaiText('附件名'),
      correspondent:mailaiText('往来联系人'),category:mailaiText('分类'),state:mailaiText('处理状态'),
      has_attachment:mailaiText('有附件'),mailbox:mailaiText('邮件范围')};
    const omitted=Object.keys(fields||{}).filter(k=>!['subject','after','before'].includes(k)
      &&!(k==='mailbox'&&fields[k]==='inbox')&&!(k==='unread'&&skill==='unread'&&fields[k]===true))
      .map(k=>labels[k]||mailaiText('其他条件'));
    if(!fields && /发来|发件人|寄来|来自|from\b/i.test(q))omitted.push(labels.sender);
    if(!fields && /附件|attachment/i.test(q))omitted.push(labels.has_attachment);
    if(turn?.ids?.length||run?.excluded_count||run?.handoff)omitted.push(mailaiText('所选邮件'));
    if(terms.length)omitted.push(mailaiText('内容线索'));
    const handoff={accountId:account.id,ids:ids.slice(0,100),omitted,limited:ids.length>100,
      origin_mid:Number(node.dataset.messageId)||null,
      origin_mail_id:turn?.ids?.length===1 && turn.ids[0]>0 ? Number(turn.ids[0]) : null,
      fallback:!range.start,missing:!keyword&&!['unread','cleanup'].includes(skill)};
    window.mailaiWatches.open('new',{skill,keyword,...range,handoff});
  }
  function mount(form,context){
    const {accountId,ids,omitted}=context;
    const f=form.elements,box=document.createElement('section');
    box.className='watch-handoff';
    const note=document.createElement('small'),status=document.createElement('strong'),sample=document.createElement('details');
    status.setAttribute('role','status');
    box.append(note,status,sample);
    const consent=document.createElement('label'),check=document.createElement('input');
    consent.className='watch-consent';
    check.type='checkbox';
    consent.append(check,window.mailaiDelegation.reviewText(omitted.length?'omitted':'limit'));
    box.append(consent);
    // A changed search is a new scope. Never carry over approval from a prior preview.
    function scopeChange(changed){
      check.checked=false;
      check.required=changed;
      consent.hidden=!changed;
    }
    const needsConsent=Boolean(omitted.length||context.limited);
    scopeChange(needsConsent);
    form.querySelector('.watch-roster').before(box);
    const initialStart=f.start.value,initialEnd=f.end.value;
    const description=()=>[mailaiText('按本轮对话预填，仅核对已同步的收件箱。'),
      context.fallback && f.start.value===initialStart?mailaiText('未识别开始日期，默认从本周一开始。'):'',
      initialEnd && f.end.value===initialEnd?mailaiText('已沿用结束日期，清空可持续跟进。'):'',
      context.limited?mailaiText('仅核对本轮前 100 封邮件。'):'',
      context.missing && !f.keyword.value.trim()?mailaiText('未识别主题，请核对邮件范围。'):'',
      omitted.length?mailaiTemplate`未沿用的条件包括 ${[...new Set(omitted)].join(' / ')}。`:''].filter(Boolean).join(' ');
    let revision=0,timer;
    function update(delay){
      const ticket=++revision;
      const current=()=>ticket===revision && form.isConnected && accountId===activeMailAccount()?.id;
      clearTimeout(timer);
      note.textContent=description();
      sample.hidden=true;
      sample.replaceChildren();
      box.dataset.state='pending';
      scopeChange(needsConsent);
      check.disabled=true;
      const data={skill:f.skill.value,keyword:f.keyword.value.trim(),start:f.start.value,end:f.end.value,ids};
      if(data.skill==='collection'&&f.notice_id.value)data.notice_id=Number(f.notice_id.value);
      if(!data.start || (data.end && data.start>data.end)){
        status.textContent=data.start?mailaiText('开始日期不能晚于结束日期'):mailaiText('请填写开始日期');
        return;
      }
      if(f.keyword.required&&!data.keyword){
        status.textContent=mailaiText('请填写任务的主题关键词');
        return;
      }
      status.textContent=mailaiText('正在核对…');
      timer=setTimeout(async()=>{
        if(!current())return;
        try{
          const result=await api('/api/assistant/tasks/preview',{accountId,method:'POST',
            headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
          if(!current())return;
          const matched=result.matched_ids.length;
          const total=mailaiTemplate`收件箱匹配 ${result.count} 封`;
          const overlap=ids.length?mailaiTemplate`本轮邮件匹配 ${matched}/${ids.length} 封`:'';
          status.textContent=[total,overlap].filter(Boolean).join(' · ');
          box.dataset.state='ready';
          scopeChange(needsConsent||Boolean(ids.length&&(matched!==ids.length||result.count>matched)));
          check.disabled=false;
          if(!result.items.length)return;
          const heading=document.createElement('summary');
          heading.textContent=mailaiText('查看匹配示例');
          sample.append(heading);
          for(const item of result.items.slice(0,3)){
            const line=document.createElement('small');
            line.textContent=[item.subject||mailaiText('（无主题）'),item.from_name||item.from_addr,item.date?.slice(0,10)].filter(Boolean).join(' · ');
            sample.append(line);
          }
          sample.hidden=false;
        }catch(error){
          if(!current())return;
          box.dataset.state='error';
          status.textContent=mailaiText('暂时无法预览匹配邮件，请核对条件。');
          const retry=document.createElement('button');
          retry.type='button';retry.textContent=mailaiText('重试');
          retry.onclick=()=>update(0);
          status.append(retry);
        }
      },delay);
    }
    form.addEventListener('input',event=>{
      if([f.keyword,f.start,f.end].includes(event.target))update(200);
    });
    form.addEventListener('change',event=>{
      if([f.binding,f.skill].includes(event.target))update(0);
    });
    form.addEventListener('submit',event=>{
      if(box.dataset.state!=='ready'||accountId!==activeMailAccount()?.id){
        event.preventDefault();
        event.stopImmediatePropagation();
        status.tabIndex=-1;
        status.focus();
      }
    },true);
    update(0);
  }
  window.mailaiAgentHandoff={openTurn,mount};
})();
