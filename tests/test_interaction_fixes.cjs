const i18nContext = require('./helpers/i18n.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('app/web/static/app.js','utf8');
const extract=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
(async()=>{
 const body=JSON.stringify({subject:'中文主题📦',attachments:[{data_base64:'A'.repeat(1024*1024)}]});
 const options={method:'POST',headers:{'Content-Type':'application/json'},accountId:'test',body};
 const uploads=[];
 const transport=vm.createContext({Blob,API:'',window:{},AbortController,clearTimeout,
   fetch:async (_,opts)=>{uploads.push(opts.body);return {ok:true,json:async()=>({undo_token:'undo'})}},
   describeMailUndo:(_,original)=>assert.equal(original,body),offerUndo(){}});
 vm.runInContext(extract('async function api(path,','async function postWithAccountGuardRetry('),transport);
 for (const url of ['/api/drafts','/api/mail/outbox','/api/mail/send']) {
   await transport.api(url,options);
   assert.ok(uploads.at(-1) instanceof Blob);
   assert.equal(await uploads.at(-1).text(),body);
 }
 for (const url of ['/api/mail/client-imports','/api/mail/preflight']) {
   await transport.api(url,options);
   assert.equal(uploads.at(-1),body);
 }
 transport.Blob=undefined;
 await transport.api('/api/drafts',options);
 assert.equal(uploads.at(-1),body);
 const warnings=[];const c={Blob,crypto:require('node:crypto').webcrypto,draftSession:{},composeAccountId:'one',composeAttachments:[],readFileAsBase64:async file=>Buffer.from(await file.arrayBuffer()).toString('base64'),renderComposeAttachments(){},queueDraftSave(){},clearComposePreflight(){},toast:x=>warnings.push(x)};
 c.addLargeSharedFiles=async files=>warnings.push(`${files.length} file routed to sharing`);
 vm.createContext(i18nContext(c));vm.runInContext(extract('async function addComposeAttachments(','async function addLargeSharedFiles('),c);
 let reads=0;
 const file={name:'a',size:20*1024*1024,arrayBuffer(){reads++;return new ArrayBuffer(this.size)}};
 await Promise.all([c.addComposeAttachments([file]),c.addComposeAttachments([file])]);assert.equal(c.composeAttachments.length,1);assert.equal(warnings.length,1);
 assert.equal(reads,1);assert.ok(Object.isFrozen(c.composeAttachments[0]));
 assert.equal(c.composeAttachments[0].sha256,require('node:crypto').createHash('sha256').update(Buffer.from(c.composeAttachments[0].data_base64,'base64')).digest('hex'));
 let release;c.composeAttachments=[];
 const reading=c.addComposeAttachments([{name:'old',size:1,arrayBuffer:()=>new Promise(r=>release=r)}]);c.draftSession={};c.composeAttachments=[];release(new ArrayBuffer(1));await reading;assert.equal(c.composeAttachments.length,0);
 c.readFileAsBase64=()=>Promise.reject(Error('read failure'));await c.addComposeAttachments([{name:'bad',size:1,arrayBuffer:()=>new ArrayBuffer(1)}]);assert.equal(c.draftSession.attachmentBytes,0);assert.equal(c.draftSession.attachmentReads,0);
 const images={draftSession:{},composeAccountId:'one',toast(){},readFileAsBase64:()=>new Promise(r=>release=r),document:{execCommand(){throw Error('stale image inserted')}},restoreComposeSelection(){},rememberComposeSelection(){},clearComposePreflight(){},queueDraftSave(){},esc:x=>x};
 vm.createContext(i18nContext(images));vm.runInContext(extract('async function insertComposeImage(','function openComposePreview('),images);
 const imageRead=images.insertComposeImage({type:'image/png',size:1,name:'old.png'});images.draftSession={};release('ok');await imageRead;
 const paging={api:async path=>Array.from({length:Math.min(1000,1500-Number(path.split('offset=')[1]))},(_,i)=>({id:i+Number(path.split('offset=')[1])}))};vm.createContext(i18nContext(paging));vm.runInContext(extract('async function loadMailPages(','async function loadData('),paging);assert.equal((await paging.loadMailPages('/api/emails?limit=1000')).length,1500);
 let rows, matches;const sort={searchResults:null,mailaiT:()=>null,specialMailbox:'sent',savedDrafts:[],sentMessages:[{id:2,status:'sent',subject:'other',sent_at:'2026-09-08'},{id:1,status:'sent',subject:'needle',sent_at:'2026-09-01',to_addr:'person@example.test',counterpart_name:'张三',counterpart_addr:'person@example.test',counterpart_count:1}],recipientEmails:value=>String(value||'').split(',').filter(Boolean),currentFilter:{search:'',sort:'date-asc',days:9999},renderEmailList:r=>rows=r,renderMailSearchStatus:count=>matches=count,document:{getElementById:()=>({})}};vm.createContext(i18nContext(sort));vm.runInContext(extract('function specialMailboxRows()','// ===== 渲染邮件列表 ====='),sort);sort.renderSpecialMailbox();assert.equal(rows[0].id,1);assert.equal(rows[0].counterpart_name,'张三');sort.currentFilter.search='needle';sort.renderSpecialMailbox();assert.deepEqual(Array.from(rows,r=>r.id),[1]);assert.equal(matches,1);sort.searchResults=[sort.sentMessages[0]];sort.renderSpecialMailbox();assert.deepEqual(Array.from(rows,r=>r.id),[2],'Interpreted results must not be filtered again as literal keywords');
 console.log('PASS attachments session/size/failure, 1500 result paging, sent search/sort');
})();
