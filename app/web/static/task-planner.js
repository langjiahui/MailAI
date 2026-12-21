/* Shared task editor; all entry points edit the same account-bound todo row. */
(() => {
  document.body.insertAdjacentHTML('beforeend', `<dialog id="task-planner"><form><header><div><small><span data-i18n="ui.ade31c9bd6b0">简报与待办共用一条任务</span></small><h3><span data-i18n="ui.e8ec08580add">安排任务</span></h3></div><button type="button" data-plan-close aria-label="关闭" data-i18n-aria="ui.3fd47edce45b" data-dialog-close><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg></button></header><p id="plan-source"></p><label id="plan-existing-label"><span data-i18n="ui.eda29e2e5ed0">此邮件已有任务</span><select id="plan-existing"></select></label><label><span data-i18n="ui.2479560deb33">任务名称</span><input id="plan-title" required maxlength="500"></label><div class="plan-grid"><label><span data-i18n="ui.14d614e81c9d">任务类型</span><select id="plan-kind"><option value="execution" data-i18n="ui.f93a2b033630">执行事项</option><option value="decision" data-i18n="ui.e3079522171b">决策事项</option></select></label><label><span data-i18n="ui.d2f2242680da">任务阶段</span><select id="plan-stage"><option value="active" data-i18n="ui.c6535b571547">由我推进</option><option value="waiting" data-i18n="ui.ecb9104683d3">等待反馈</option></select></label></div><div class="plan-grid"><label><span id="plan-date-label"><span data-i18n="ui.0abb39c962d1">截止日期（可选）</span></span><input id="plan-deadline" type="date"></label><label><span data-i18n="todo.recurrenceLabel">重复周期</span><select id="plan-recurrence"><option value="" data-i18n="todo.recNone">不重复</option><option value="weekly" data-i18n="todo.recWeekly">每周重复</option><option value="monthly" data-i18n="todo.recMonthly">每月重复</option></select></label></div><label><span data-i18n="ui.55e4169d5992">提醒时间（可选）</span><input id="plan-remind" type="datetime-local"></label><div class="plan-reminder-shortcuts"><button type="button" data-plan-time="later"><span data-i18n="ui.c2a29a783b63">10 分钟后</span></button><button type="button" data-plan-time="tomorrow"><span data-i18n="ui.6a1e759cb774">明天 9 点</span></button><button type="button" data-plan-time="deadline"><span data-i18n="ui.a938f999b95f">截止日 9 点</span></button><button type="button" data-plan-time="clear"><span data-i18n="ui.0f207fc4c5e1">不提醒</span></button></div><small><span data-i18n="ui.d9de63bbac7c">截止日期用于标记逾期；只有设置提醒时间，才会发送提醒。</span></small><small><span data-i18n="ui.0cb207b628eb">提醒属于这条任务；完成任务后停止提醒。桌面版在后台运行时也会发系统通知（需允许通知）；完全退出后，下次启动补提醒。浏览器版的提示方式取决于运行平台。</span></small><p id="plan-error" role="status"></p><footer><button type="button" id="plan-reopen" hidden><span data-i18n="ui.345fcbfd7446">恢复待办</span></button><button type="button" data-plan-close><span data-i18n="ui.2cd0f3be8738">取消</span></button><button id="plan-save" type="submit"><span data-i18n="ui.231530ddc697">保存安排</span></button></footer></form></dialog>`);
  const dialog = document.getElementById('task-planner');
  const get = id => document.getElementById('plan-'+id);
  let context=null, ticket=0, returnFocus=null;
  function restoreDialogFocus(){
    if(dialog.contains(document.activeElement)&&typeof document.activeElement.blur==='function')document.activeElement.blur();
    if(returnFocus&&returnFocus.isConnected&&typeof returnFocus.focus==='function')returnFocus.focus({preventScroll:true});
    returnFocus=null;
  }
  function localTime(value) {
    if (!value) return '';
    const date=new Date(value); if (!Number.isFinite(date.getTime())) return '';
    date.setMinutes(date.getMinutes()-date.getTimezoneOffset()); return date.toISOString().slice(0,16);
  }
  function paint(task) {
    context.task=task;
    get('title').value=task?.title || context.title || '';
    get('kind').value=task?.kind || context.kind || 'execution';
    get('stage').value=task?.stage || 'active';
    get('deadline').value=(task?.deadline || '').slice(0,10);
    get('recurrence').value=task?.recurrence || '';
    context.originalReminder=localTime(task?.remind_at);
    get('remind').value=context.remind ? localTime(Date.now()+3600000) : context.originalReminder;
    get('reopen').hidden=task?.status!=='done';
    get('save').disabled=task?.status==='done' || Boolean(context.saving);
    get('reopen').disabled=Boolean(context.reopening);
    if (context.saving) get('save').setAttribute('aria-busy','true'); else get('save').removeAttribute('aria-busy');
    mailaiBindUI(get('save'), 'textContent', () => context.saving ? mailaiText('保存中…') : mailaiText('保存安排'));
    mailaiBindUI(get('error'), "textContent", () => (task?.status==='done' ? mailaiText('这条任务已完成。需要继续跟进时，请先恢复。') : ''));
    mailaiBindUI(get('date-label'), "textContent", () => (get('stage').value==='waiting' ? mailaiText('跟进日期（可选）') : mailaiText('截止日期（可选）')));
  }
  window.openTaskPlanner = async ({emailId, todoId, title='', kind='execution', remind=false, accountId=activeMailAccount()?.id}={}) => {
    const currentTicket=++ticket;
    try {
      const rows=await api('/api/todos?include_done=true',{accountId});
      if (currentTicket!==ticket) return;
      let selected=rows.find(t=>t.id===Number(todoId));
      const resolvedEmailId = Number(emailId || selected?.email_id || 0) || null;
      const matches=resolvedEmailId ? rows.filter(t=>t.email_id===resolvedEmailId) : (selected ? [selected] : []);
      selected=selected || matches.find(t=>t.status!=='done') || matches[0];
      context={accountId,emailId:resolvedEmailId,title,kind,remind,matches};
      get('existing-label').hidden=!resolvedEmailId || !matches.length;
      get('existing').innerHTML=matches.map(t=>`<option value="${t.id}">${esc(t.title)}${t.status==='done'?mailaiText('（已完成）'):''}</option>`).join('');
      if (selected) get('existing').value=selected.id;
      mailaiBindUI(get('source'), "textContent", () => (((_systemConfig?.accounts || []).find(a=>a.id===accountId)?.user || '') + ' · ' + (resolvedEmailId ? (selected?.email_subject || title || mailaiText('已关联来源邮件')) : mailaiText('手动创建'))));
      returnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
      paint(selected);dialog.showModal();get('title').focus();
    } catch(e) {toast(mailaiText('无法打开任务：')+mailaiSystemMessage(e.message),'warn');}
  };
  window.mailaiTasksChanged = (accountId=activeMailAccount()?.id,{keepView=false}={}) => window.dispatchEvent(new CustomEvent('mailai-tasks-changed',{detail:{accountId,keepView}}));
  window.addEventListener('mailai-tasks-changed',async event=>{
    const accountId=event.detail.accountId;
    if(accountId===todoCenterAccountId && !document.getElementById('todo-center').classList.contains('hidden')) loadTodoCenter();
    if(accountId!==activeMailAccount()?.id)return;
    window.refreshSecretaryTasks?.(accountId,{keepView:!!event.detail.keepView});
    try {const rows=await api('/api/todos?include_done=true',{accountId});if(accountId!==activeMailAccount()?.id)return;allTodos=rows;updateSidebar();}catch(_){}
  });
  dialog.addEventListener('close', restoreDialogFocus);
  dialog.querySelectorAll('[data-plan-close]').forEach(b=>b.onclick=()=>mailaiDismissDialog(dialog));
  dialog.querySelectorAll('[data-plan-time]').forEach(button=>button.onclick=()=>{
    const action=button.dataset.planTime;get('error').textContent='';
    if(action==='clear'){get('remind').value='';return;}
    const date=new Date();
    if(action==='later')date.setMinutes(date.getMinutes()+10);
    else if(action==='tomorrow'){date.setDate(date.getDate()+1);date.setHours(9,0,0,0);}
    else {
      if(!get('deadline').value){mailaiBindUI(get('error'), "textContent", () => (mailaiText('请先选择截止或跟进日期')));return;}
      const chosen=new Date(get('deadline').value+'T09:00:00');date.setTime(chosen.getTime());
    }
    if(date.getTime()<=Date.now()){mailaiBindUI(get('error'), "textContent", () => (mailaiText('该时间已经过去，请选择将来的提醒时间')));return;}
    get('remind').value=localTime(date);
  });
  get('stage').onchange=()=>{mailaiBindUI(get('date-label'), "textContent", () => (get('stage').value==='waiting'?mailaiText('跟进日期（可选）'):mailaiText('截止日期（可选）')));};
  get('existing').onchange=()=>paint(context.matches.find(t=>t.id===Number(get('existing').value)));
  get('reopen').onclick=async()=>{
    const c=context, task=c?.task;if(!task || c.reopening)return;
    c.reopening=true;get('reopen').disabled=true;
    try {
      await api(`/api/todos/${task.id}/reopen`,{accountId:c.accountId,method:'POST'});
      task.status='open';
      if(context===c && dialog.open && c.task===task)paint(task);
      window.mailaiTasksChanged(c.accountId);
    }catch(e){if(context===c && dialog.open)get('error').textContent=mailaiSystemMessage(e.message);}
    finally{c.reopening=false;if(context===c)get('reopen').disabled=false;}
  };
  const editorValues = () => ({title:get('title').value.trim(),kind:get('kind').value,stage:get('stage').value,deadline:get('deadline').value,recurrence:get('recurrence').value,remind_at:get('remind').value});
  dialog.querySelector('form').onsubmit=async event=>{
    event.preventDefault();const c=context;if(!c || c.saving)return;
    const originalTask=c.task;
    const currentValues=editorValues(), snapshot=JSON.stringify(currentValues);
    const payload={...currentValues};
    if(payload.remind_at===c.originalReminder)delete payload.remind_at;
    const reminderChanged=Object.hasOwn(payload,'remind_at');
    const reminderValue=currentValues.remind_at;
    c.saving=true;get('save').disabled=true;get('save').setAttribute('aria-busy','true');
    mailaiBindUI(get('save'), "textContent", () => (mailaiText('保存中…')));get('error').textContent='';
    try {
      const targetUrl = originalTask ? `/api/todos/${originalTask.id}` : (c.emailId ? `/api/emails/${c.emailId}/todo` : '/api/todos');
      const result=await api(targetUrl,{accountId:c.accountId,method:originalTask?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      window.mailaiTasksChanged(c.accountId);
      if(context!==c || !dialog.open)return;
      const sameTask=c.task===originalTask;
      const saved=result.task || originalTask;
      if(saved) {
        const index=c.matches.findIndex(task=>task.id===saved.id);
        if(index<0)c.matches.push(saved);else c.matches[index]=saved;
      }
      if(sameTask) {
        c.task=saved;
        c.originalReminder=localTime(saved?.remind_at ?? reminderValue);
      }
      if(sameTask && JSON.stringify(editorValues())===snapshot) {
        dialog.close();
        const message=reminderChanged ? (reminderValue ? mailaiTemplate`已设置提醒：${reminderValue.replace('T',' ')}；请保持 MailAI 运行` : mailaiText('已取消提醒，任务仍保留')) : mailaiText('任务已保存，提醒时间未改变');
        taskNotice(message,mailaiText('查看待办'),async()=>{
          if(activeMailAccount()?.id!==c.accountId)return;
          await openTodoCenter();
        },6500);
      } else {
        mailaiBindUI(get('error'), 'textContent', () => mailaiText('刚才的安排已保存，当前编辑内容仍保留。确认后可再次保存。'));
      }
    }catch(e){if(context===c && dialog.open)get('error').textContent=mailaiSystemMessage(e.message);}
    finally{
      c.saving=false;
      if(context===c){get('save').disabled=c.task?.status==='done';get('save').removeAttribute('aria-busy');mailaiBindUI(get('save'), "textContent", () => (mailaiText('保存安排')));}
    }
  };
})();
