const i18nContext = require('./helpers/i18n.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
let now=0,items=[],next,initial,notices=0,fetches=0,visible=true;
const callbacks={},callback=()=>callbacks.reminders(),events={},seen=new Map(),window={mailaiEnergy:{active:()=>visible,register:(name,fn)=>callbacks[name]=fn,
  reschedule:(name,delay)=>next=delay,run:name=>visible?callbacks[name]():undefined},addEventListener:(name,fn)=>events[name]=fn};
const context=vm.createContext(i18nContext({window,Date:Object.assign(class extends Date {},{now:()=>now}),
 activeMailAccount:()=>({id:'a'}),initialLoad:{then:fn=>initial=fn},
 api:async()=>{fetches++;return items},sessionStorage:{getItem:k=>seen.get(k),setItem:(k,v)=>seen.set(k,v)},
 taskNotice:()=>notices++}));
vm.runInContext(fs.readFileSync('app/web/static/energy-reminders.js','utf8'),context);
(async()=>{
 items=[{account_id:'a',todo_id:1,email_id:5,at:new Date(5000).toISOString()}];
 await initial();assert.equal(next,5000);assert.equal(notices,0);
 now=5000;await callback();assert.equal(notices,1,'Due notices work without opening the task panel');
 await callback();assert.equal(notices,1,'A submitted in-app notice is not duplicated');
 items=[];events['mailai-tasks-changed']();await Promise.resolve();assert.equal(next,60000);
 const readers=[];context.api=()=>new Promise(resolve=>readers.push(resolve));
 const pending=callback();events['mailai-tasks-changed']();
 readers[0]([{account_id:'a',todo_id:2,at:new Date(0).toISOString()}]);
 await pending;assert.equal(notices,1,'An outdated response cannot revive an edited task');
 readers[1]([]);await Promise.resolve();await Promise.resolve();
 const late=callback();visible=false;
 readers[2]([{account_id:'a',todo_id:3,at:new Date(0).toISOString()}]);
 await late;assert.equal(notices,1,'Hidden windows must not consume unseen alerts');
 visible=true;context.api=async()=>[{account_id:'a',todo_id:3,at:new Date(0).toISOString()}];
 await callback();assert.equal(notices,2,'The alert is still available when the window returns');
 const result={task_id:'local',conversation_id:17,last_at:'2026-12-11T17:30:00',state:'ready'};
 context.localStorage=context.sessionStorage;
 let account='a',visit,target;
 context.activeMailAccount=()=>({id:account});
 context.api=async path=>{assert.equal(path,'/api/assistant/tasks/notices');return [result];};
 context.taskNotice=(text,label,action)=>{notices++;visit=action;};
 window.mailaiOpenTaskReminder=value=>target=value;
 const checkReports=callbacks['watch-notices'];
 visible=false;await checkReports();assert.equal(notices,2);
 visible=true;await checkReports();await checkReports();assert.equal(notices,3);
 account='b';visit();assert.equal(target,undefined,'A stale action cannot switch accounts');
 await checkReports();assert.equal(notices,4,'A receipt belongs to one account');
 visit();assert.equal(target.accountId,'b');assert.equal(target.conversationId,17);
 result.last_at='2026-12-18T17:30:00';await checkReports();assert.equal(notices,5);
 console.log('PASS energy reminders: deadline scheduling, closed-panel delivery, deduplication and task changes');
})().catch(e=>{console.error(e);process.exitCode=1;});
