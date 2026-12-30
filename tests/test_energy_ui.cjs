const i18nContext = require('./helpers/i18n.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('app/web/static/energy-ui.js','utf8');
let now=0,id=0,focus=true;const timers=new Map(),windowEvents={},docEvents={};
const attributes=new Set();
const document={documentElement:{toggleAttribute(name,on){if(on)attributes.add(name);else attributes.delete(name);}},body:{},hidden:false,hasFocus:()=>focus,querySelectorAll:()=>[],getElementById:()=>null,addEventListener:(name,fn)=>docEvents[name]=fn,dispatchEvent:event=>docEvents[event.type]?.(event)};
const motionPaused=()=>attributes.has('data-ui-motion-paused');
const window={addEventListener:(name,fn)=>windowEvents[name]=fn};
function desktopTier(hardwareConcurrency,deviceMemory,{native=true,initial}={}) {
  const root={...document.documentElement,dataset:{perfTier:initial},classList:{contains:name=>native && name==='desktop-native-window'}};
  vm.runInNewContext(code,{
    document:{...document,documentElement:root,addEventListener(){}},window:{addEventListener(){}},
    MutationObserver:class{observe(){}},navigator:{hardwareConcurrency,deviceMemory}
  });
  return root.dataset.perfTier;
}
assert.equal(desktopTier(2,4),'low');
assert.equal(desktopTier(4,2),'low');
assert.equal(desktopTier(2,undefined),'low');
assert.equal(desktopTier(8,undefined),undefined,'WebKit may omit the memory hint');
assert.equal(desktopTier(undefined,undefined),undefined);
assert.equal(desktopTier(8,8),undefined);
assert.equal(desktopTier(2,4,{native:false}),undefined);
assert.equal(desktopTier(2,4,{initial:'high'}),'high');
const context=vm.createContext(i18nContext({document,window,CustomEvent:class {constructor(type,options){this.type=type;this.detail=options.detail;}},MutationObserver:class{observe(){}},Date:{now:()=>now},setTimeout:(fn,ms)=>{const key=++id;timers.set(key,{fn,at:now+ms});return key},clearTimeout:key=>timers.delete(key),console}));
vm.runInContext(code,context);
const advance=async(ms)=>{const target=now+ms;while(true){const next=[...timers.entries()].filter(([,t])=>t.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].fn();await Promise.resolve();await Promise.resolve();}now=target;};
(async()=>{
 let mail=0,tasks=0,open=false;
 window.mailaiEnergy.register('mail',()=>mail++,30000);
 window.mailaiEnergy.register('tasks',()=>tasks++,60000,()=>open);
 assert.equal(timers.size,1,'All visible refreshes share one timer');
 assert.equal(motionPaused(),false);
 await advance(60000);assert.equal(mail,2);assert.equal(tasks,0,'Closed panels issue no requests');
 focus=false;windowEvents.blur();assert.equal(timers.size,0);await advance(60000);assert.equal(mail,2);
 let requested=false;window.mailaiEnergy.register('force',force=>requested=force,30000);
 window.mailaiEnergy.run('force',true);assert.equal(requested,false);
 focus=true;windowEvents.focus();await Promise.resolve();assert(requested,'A background change is delivered on focus');
 const beforeFocus=mail;
 for(let n=0;n<5;n++){focus=false;windowEvents.blur();focus=true;windowEvents.focus();await Promise.resolve();}
 assert.equal(mail,beforeFocus,'Quick focus switches preserve refresh deadlines instead of issuing fresh reads');
 document.hidden=true;docEvents.visibilitychange();assert.equal(timers.size,0);
 assert.equal(motionPaused(),true);
 document.hidden=false;docEvents.visibilitychange();await Promise.resolve();assert(timers.size<=1);
 open=true;window.mailaiEnergy.refresh();await advance(60000);assert(tasks>0);
 window.mailaiEnergy.pause();assert.equal(timers.size,0);
 window.mailaiEnergy.resume();await Promise.resolve();assert(timers.size<=1);
 let visibleSignal;document.addEventListener('mailai:foreground-changed',event=>visibleSignal=event.detail.visible);
 window.mailaiEnergy.nativeVisibility(2,false);assert.equal(visibleSignal,false);assert.equal(timers.size,0);
 windowEvents.focus();await Promise.resolve();assert.equal(timers.size,0,'Browser focus cannot override native window hiding');
 assert.equal(motionPaused(),true);
 window.mailaiEnergy.nativeVisibility(3,true);assert.equal(visibleSignal,true);await Promise.resolve();assert(timers.size<=1);
 assert.equal(motionPaused(),false);
 window.mailaiEnergy.nativeVisibility(2,false);await Promise.resolve();assert(window.mailaiEnergy.active(),'A delayed hide callback cannot disable a restored window');
 // Exercise the real update job with the same fake clock and foreground
 // scheduler as the mailbox. Repeated events must not create extra polls.
 const hour=3600000,quarter=hour/4;
 let checks=0,result={available:false};
 context.navigator={onLine:true};
 context.appUpdateLastCheck=null;
 context.checkForAppUpdate=manual=>{assert.equal(manual,false);checks++;return result;};
 vm.runInContext(fs.readFileSync('app/web/static/energy-updates.js','utf8'),context);
 assert.equal(timers.size,1,'Update discovery shares the existing timer');
 await advance(1799);assert.equal(checks,0);
 await advance(1);assert.equal(checks,1);
 for(let i=0;i<5;i++){windowEvents.online();windowEvents.focus();windowEvents.pageshow();}
 await advance(hour-1);assert.equal(checks,1);
 await advance(1);assert.equal(checks,2);
 window.mailaiEnergy.nativeVisibility(4,false);
 await advance(6*hour);assert.equal(checks,2);
 window.mailaiEnergy.nativeVisibility(5,true);windowEvents.focus();
 await advance(100);assert.equal(checks,3,'Only one catch-up after six missed hours');
 context.navigator.onLine=false;
 await advance(2*hour);assert.equal(checks,3);
 context.navigator.onLine=true;
 result=null;
 windowEvents.online();windowEvents.online();windowEvents.pageshow();
 await advance(100);assert.equal(checks,4,'Reconnect triggers only the overdue check');
 await advance(quarter-1);assert.equal(checks,4);
 await advance(1);assert.equal(checks,5,'One quiet retry after 15 minutes');
 await advance(hour-1);assert.equal(checks,5,'Persistent failure returns to hourly checks');
 result={available:false};
 await advance(1);assert.equal(checks,6);
 const dailyStart=checks;
 await advance(24*hour);
 assert.equal(checks-dailyStart,24,'An active day adds exactly one check per hour');
 context.appUpdateLastCheck={development:true};
 await advance(hour);assert.equal(checks,dailyStart+24,'Source runs do not keep polling for a desktop release');
 assert.equal(timers.size,1);
 const app=fs.readFileSync('app/web/static/app.js','utf8');
 let alerts=0;
 Object.assign(context,{mailboxRefreshTimer:0,refreshMailboxIfChanged(){},loadAssistantAlerts(){alerts++;},
   activeMailAccount:()=>({id:'test'})});
 document.body.classList={contains:()=>false};
 document.querySelector=()=>null;
 vm.runInContext(app.slice(app.indexOf('function startMailboxAutoRefresh()'),app.indexOf('window.mailaiMailboxUpdated =')),context);
 context.startMailboxAutoRefresh();context.startMailboxAutoRefresh();
 await advance(60000);assert.equal(alerts,1,'Mailbox startup registers a single alert refresh');
 window.mailaiEnergy.nativeVisibility(6,false);
 await advance(180000);assert.equal(alerts,1,'Hidden window does not poll alerts');
 window.mailaiEnergy.nativeVisibility(7,true);
 await advance(100);assert.equal(alerts,2,'Resume catches up once');
 assert.equal(timers.size,1,'Mailbox and assistant alerts share the foreground timer');
 const workspace=fs.readFileSync('app/web/static/workspace.js','utf8');
 const slice=workspace.slice(workspace.indexOf('async function refreshTaskCenter('),workspace.indexOf('function updateFilterChips('));
 let requests=0;
 const blocked=vm.createContext(i18nContext({document:{getElementById:()=>({classList:{contains:()=>true}})},api:()=>requests++}));
 vm.runInContext(slice,blocked);await blocked.refreshTaskCenter();assert.equal(requests,0);
 console.log('PASS energy UI: one timer, closed panels, focus/visibility pause, hourly updates, wake, reconnect and bounded retry');
})().catch(e=>{console.error(e);process.exitCode=1;});
