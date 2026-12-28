// Isolated fixture only: no real Foxmail or email server access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const browserType = require('playwright')[process.env.MAILAI_BROWSER || 'chromium'];
const {waitForImport} = require('./helpers/import-job.cjs');
const {selectDirectory} = require('./helpers/directory-input.cjs');
const stamp = `${Date.now()}-${Math.random()}`;
const raw = id => Buffer.from(`From: old@example.test\r\nTo: personal@example.test\r\nSubject: 历史导入-${stamp}-${id}\r\nMessage-ID: <${stamp}-${id}@example.test>\r\nDate: Fri, 01 Jan 1993 09:30:00 +0800\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n这是需要保留的旧邮件。\r\n`);
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
// WebKit doesn't expose an XHR File body to Playwright's route.fetch().
// Replay the selected fixture bytes in that case, and verify that the server
// accepted the upload before simulating a delayed or lost receipt.
async function fetchUpload(route, bytes) {
  const captured = route.request().postDataBuffer();
  const missing = browserType.name() === 'webkit' && !captured?.length;
  if (!missing) assert.deepEqual(captured, bytes);
  const response = await route.fetch(missing ? {postData: bytes} : {});
  assert.ok(response.ok(), `Fixture upload failed with HTTP ${response.status()}`);
  return response;
}
(async () => {
  const browser = await browserType.launch({headless:true});
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'mailai-import-browser-'));
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    const errors=[]; page.on('pageerror', e=>{errors.push(e.message); console.error('Browser error:',e.message);});
    await page.goto(process.env.MAILAI_FIXTURE_URL || 'http://127.0.0.1:18795/');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>Boolean(window.mailaiMailImport && _systemConfig?.accounts?.length));
    const accounts = await page.evaluate(()=>_systemConfig.accounts.map(a=>({id:a.id,user:a.user})));
    const active = await page.evaluate(()=>activeMailAccount().id);
    const target = accounts.find(a=>a.id!==active);
    // Reload a known batch without enumerating import history, or polling another mailbox.
    const progressPath='/api/mail/client-imports/'+'a'.repeat(32)+'?progress_only=true';
    let polls=0;
    await page.route(url=>url.pathname+url.search===progressPath,route=>{
      polls++;
      return route.fulfill({json:{token:'a'.repeat(32),state:'completed',imported:10000,failed:0}});
    });
    await page.evaluate(owner=>localStorage.setItem('mailai.import.active.'+owner,'a'.repeat(32)),active);
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(owner=>!localStorage.getItem('mailai.import.active.'+owner),active);
    assert.equal(polls,1,'A completed import needs just one lightweight request after reload');
    await page.locator('#background-import').waitFor({state:'hidden'});
    await page.evaluate(()=>showSystemView('maintenance'));
    await page.locator('#btn-import-client-mail').click();
    const dialog=page.locator('#mail-import-dialog'), action=dialog.locator('[data-import-action]');
    const fillLabel = async text => { if (!await dialog.locator('.mail-import-advanced').evaluate(n=>n.open)) await dialog.locator('.mail-import-advanced summary').click(); await dialog.locator('#mail-import-label').fill(text); };
    await dialog.waitFor({state:'visible'});
    assert.equal(await action.isDisabled(),true);
    assert.equal(await dialog.locator('[data-import-large]').count(),0);
    assert.equal(await dialog.locator('.mail-import-advanced').evaluate(n=>n.open),false);
    fs.mkdirSync('build',{recursive:true});
    await dialog.screenshot({path:'build/mail-import-simple.png'});
    assert.match(await dialog.textContent(),/本地归档/);
    await dialog.locator('.mail-import-help summary').click();
    assert.match(await dialog.locator('.mail-import-help').textContent(),/下载完整/);
    await dialog.locator('#mail-import-account').selectOption(target.id);
    await dialog.locator('.mail-import-advanced summary').click();
    await dialog.locator('[data-import-destination]').selectOption('local_archive');
    await fillLabel('Foxmail 验收-'+stamp);
    fs.mkdirSync(path.join(root,'收件箱'));
    fs.writeFileSync(path.join(root,'收件箱','原件.eml'),raw('one'));
    fs.writeFileSync(path.join(root,'收件箱','重复.eml'),raw('one'));
    fs.writeFileSync(path.join(root,'损坏.eml'),'not an email');
    fs.writeFileSync(path.join(root,'说明.txt'),'must be ignored');
    fs.writeFileSync(path.join(root,'已发送.mbox'),Buffer.concat([Buffer.from('From old@example.test Fri Jan 01 09:30:00 1993\n'),raw('two'),Buffer.from('\n')]));
    await selectDirectory(browserType,dialog.locator('#mail-import-folder'),root);
    assert.match(await dialog.locator('[data-import-selected]').textContent(),/4 个邮件文件.*跳过 1 个非邮件文件/);
    await fillLabel('无效/名称');
    assert.equal(await action.isDisabled(),true);
    assert.match(await dialog.locator('[data-import-error]').textContent(),/斜杠/);
    await fillLabel('Foxmail 验收-'+stamp);
    assert.equal(await action.isEnabled(),true);
    // Slow creation verifies double clicks and account switching are locked immediately.
    let creates=0, uploads=0;
    const headers=[];
    await page.route('**/api/mail/client-imports',async route=>{
      if (route.request().method()==='POST') { creates++; headers.push(route.request().headers()['x-mailai-account']); await sleep(180); }
      await route.continue();
    });
    page.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/client-imports/')) { uploads++; headers.push(r.headers()['x-mailai-account']); }});
    await action.evaluate(n=>{n.click();n.click();});
    assert.equal(await dialog.locator('#mail-import-account').isDisabled(),true);
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.equal(creates,1); assert.equal(uploads,4); assert(headers.every(id=>id===target.id));
    assert.equal(await dialog.locator('[data-count=found]').textContent(),'4');
    assert.equal(await dialog.locator('[data-count=duplicates]').textContent(),'1');
    assert.equal(await dialog.locator('[data-count=failed]').textContent(),'1');
    assert.equal(await page.evaluate(()=>activeMailAccount().id),active,'Scanning selected account must not switch active mailbox');
    await dialog.locator('[data-import-samples] summary').click();
    assert.match(await dialog.locator('[data-import-samples]').textContent(),/收件箱/);
    assert.equal(await dialog.locator('[data-import-errors]').getAttribute('open'), null, 'Partial problems stay collapsed until requested');
    await dialog.locator('[data-import-show-issues]').click();
    assert.match(await dialog.locator('[data-import-errors]').textContent(),/损坏.eml/);
    await dialog.locator('[data-import-folders] summary').click();
    assert.match(await dialog.locator('[data-import-folders]').textContent(),/收件箱.*1 封/s);
    assert.match(await dialog.locator('[data-import-folders]').textContent(),/已发送.*1 封/s);
    const reportRequest=page.waitForRequest(r=>r.url().includes('/report'));
    const firstDownload=page.waitForEvent('download');
    await dialog.locator('[data-import-report]').click();
    const reportUrl=(await reportRequest).url();
    assert(reportUrl.includes(encodeURIComponent(target.id)), 'Report download must pin selected account');
    const download=await firstDownload;
    assert.match(fs.readFileSync(await download.path(),'utf8'),/损坏.eml/);
    assert.equal(await dialog.locator('[data-import-samples] details').getAttribute('open'),'');
    assert.equal(await dialog.locator('[data-import-folders]').getAttribute('open'),'');
    await page.route('**/client-imports/*/report?*',r=>r.fulfill({status:507,contentType:'application/json',body:JSON.stringify({detail:'无法生成清单，请检查磁盘空间后重试'})}));
    await dialog.locator('[data-import-report]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-error]').textContent.includes('无法生成清单'));
    await page.unroute('**/client-imports/*/report?*');
    const retryDownload=page.waitForEvent('download');
    await dialog.locator('[data-import-report]').click(); await retryDownload;
    await page.waitForFunction(()=>document.querySelector('[data-import-error]').textContent==='');
    fs.mkdirSync('build',{recursive:true});
    await dialog.screenshot({path:'build/mail-import-preview.png'});
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.match(await dialog.locator('[data-import-summary]').textContent(),/已新增 2 封.*1 项未能导入/);
    await action.click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(id=>activeMailAccount()?.id===id&&currentFilter.status==='local_archive',target.id);
    await page.locator('.email-item').filter({hasText:'历史导入-'+stamp}).first().waitFor();
    assert.equal(await page.locator('.email-item').filter({hasText:'历史导入-'+stamp}).count(),2,'Very old mail must be visible in archive');
    assert.equal(await page.locator('.email-item').filter({hasText:'历史导入-'+stamp}).locator('.mail-import-origin').count(),2);
    // Archived mail is readable and collectible; unsupported server actions are explicit.
    const importedRow=page.locator('.email-item').filter({hasText:'历史导入-'+stamp}).first();
    await importedRow.click({button:'right'});
    await page.locator('#mail-context-menu').waitFor({state:'visible'});
    assert.equal(await page.locator('[data-context-action=star]').isDisabled(),true);
    assert.equal(await page.locator('[data-context-action=folders]').isDisabled(),false);
    await page.keyboard.press('Escape');
    await importedRow.click();
    await page.locator('#reading-content .meta-badges .tag').filter({hasText:'本地归档'}).waitFor();
    if (!await page.locator('[data-reading-action=favorite]').isVisible()) {
      await page.locator('.reading-more-actions > summary').click();
    }
    await page.locator('[data-reading-action=favorite]').click();
    await page.waitForFunction(()=>document.querySelector('[data-reading-action=favorite]')?.getAttribute('aria-pressed')==='true');
    assert.equal(await page.locator('#reading-content .reading-risk-group').count(),0);
    // Very old archives remain visible after favorite/delete/restore actions.
    await page.evaluate(id=>openAccountMailbox(id,'favorites'),target.id);
    const favoriteRow=page.locator('.email-item').filter({hasText:'历史导入-'+stamp});
    await favoriteRow.waitFor(); assert.equal(await favoriteRow.count(),1);
    await favoriteRow.click({button:'right'});
    await page.locator('[data-context-action=trash]').click();
    await favoriteRow.waitFor({state:'hidden'});
    await page.evaluate(id=>openAccountMailbox(id,'trash'),target.id);
    const trashRow=page.locator('.email-item').filter({hasText:'历史导入-'+stamp});
    await trashRow.waitFor();
    await trashRow.click({button:'right'});
    assert.match(await page.locator('[data-context-action=cancel_trash]').textContent(),/恢复本地邮件/);
    await page.locator('[data-context-action=cancel_trash]').click();
    await trashRow.waitFor({state:'hidden'});
    await page.evaluate(id=>openAccountMailbox(id,'local_archive'),target.id);
    await page.waitForFunction(value=>allEmails.filter(e=>e.subject.includes(value)).length===2,'历史导入-'+stamp);
    // Local inbox placement must work offline and retain very old messages.
    await importedRow.click({button:'right'});
    await page.locator('[data-context-action=folders]').click();
    await page.locator('[data-context-folder="__local_inbox__"]').click();
    await page.waitForFunction(()=>!bulkOperationActive);
    await page.evaluate(id=>openAccountMailbox(id,'inbox'),target.id);
    const localInboxRow=page.locator('.email-item').filter({hasText:'历史导入-'+stamp});
    await localInboxRow.waitFor();
    assert.equal(await localInboxRow.count(),1);
    await localInboxRow.click({button:'right'});
    assert.equal(await page.locator('[data-context-action=star]').isDisabled(),true);
    await page.keyboard.press('Escape');
    await page.locator('#bulk-folder').selectOption('__local_archive__');
    await localInboxRow.waitFor({state:'hidden'});
    await page.evaluate(id=>openAccountMailbox(id,'local_archive'),target.id);
    await page.waitForFunction(value=>allEmails.filter(e=>e.subject.includes(value)).length===2,'历史导入-'+stamp);
    // Repeated export: all duplicates, with a clear explanation and disabled apply.
    await page.evaluate(()=>window.mailaiMailImport.open());
    await dialog.locator('#mail-import-files').setInputFiles({name:'same.eml',mimeType:'message/rfc822',buffer:raw('one')});
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.equal(await action.isEnabled(),true);
    assert.match(await dialog.locator('[data-import-summary]').textContent(),/无需再次导入/);
    await dialog.locator('[data-import-reset]').click(); await page.waitForFunction(()=>document.querySelector('[data-import-select]').hidden===false && document.querySelector('[data-import-action]').textContent==='开始导入');
    // Interrupted upload must never silently import only part of the chosen batch.
    await dialog.locator('#mail-import-files').setInputFiles([
      {name:'first.eml',mimeType:'message/rfc822',buffer:raw('partial-one')},
      {name:'second.eml',mimeType:'message/rfc822',buffer:raw('partial-two')}
    ]);
    let thisUpload=0;
    await page.route('**/api/mail/client-imports/*/files?*',async route=>{
      if(++thisUpload===2) await route.fulfill({status:507,contentType:'application/json',body:JSON.stringify({detail:'磁盘空间不足，请重试'})});
      else await route.continue();
    });
    await action.click();
    try { await page.waitForFunction(()=>document.querySelector('[data-import-error]').textContent.includes('磁盘空间不足')); } catch(e) { console.error('Upload interruption state',thisUpload,await dialog.textContent()); throw e; }
    assert.equal(await action.isEnabled(),true);
    assert.match(await dialog.locator('[data-import-status]').textContent(),/1 \/ 2.*继续添加/);
    await page.unroute('**/api/mail/client-imports/*/files?*');
    // A committed upload with a lost response is retried safely, not counted twice.
    let lostResponse=true;
    const resumedIndices=[];
    await page.route('**/api/mail/client-imports/*/files?*',async route=>{
      resumedIndices.push(new URL(route.request().url()).searchParams.get('index'));
      if (lostResponse) { lostResponse=false; await fetchUpload(route,raw('partial-two')); await route.abort('failed'); }
      else await route.continue();
    });
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.deepEqual(resumedIndices,['1','1'],'Keep confirmed prefix; safely retry lost response');
    assert.equal(await dialog.locator('[data-count=found]').textContent(),'2');
    await page.unroute('**/api/mail/client-imports/*/files?*');
    await dialog.locator('[data-import-reset]').click(); await page.waitForFunction(()=>document.querySelector('[data-import-select]').hidden===false && document.querySelector('[data-import-action]').textContent==='开始导入');
    // Reload the page after a persistent network error, then recover the saved batch.
    const resumeUploadLabel='传输断点-'+stamp;
    const resumeFiles=[{name:'saved.eml',mimeType:'message/rfc822',buffer:raw('saved')},
      {name:'remaining.eml',mimeType:'message/rfc822',buffer:raw('remaining')}];
    await fillLabel(resumeUploadLabel);
    await dialog.locator('#mail-import-files').setInputFiles(resumeFiles);
    await page.route('**/api/mail/client-imports/*/files?*',async route=>{
      if (new URL(route.request().url()).searchParams.get('index')==='1') await route.abort('failed');
      else await route.continue();
    });
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-error]').textContent.includes('文件传输中断'));
    assert.match(await dialog.locator('[data-import-status]').textContent(),/1 \/ 2/);
    assert.equal(await action.isEnabled(),true);
    await page.unroute('**/api/mail/client-imports/*/files?*');
    await page.reload();
    await page.waitForFunction(()=>Boolean(window.mailaiMailImport && _systemConfig?.accounts?.length));
    await page.evaluate(id=>window.mailaiMailImport.open(id),target.id);
    await dialog.locator('[data-import-history] summary').click();
    await dialog.locator('[data-import-job]').filter({hasText:resumeUploadLabel}).click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续添加');
    assert.equal(await action.isDisabled(),true);
    await dialog.locator('#mail-import-files').setInputFiles(resumeFiles);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.equal(await dialog.locator('[data-count=found]').textContent(),'2');
    await dialog.locator('[data-import-reset]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='开始导入');
    // One bad file can be skipped without losing either healthy neighbor.
    await dialog.locator('#mail-import-files').setInputFiles([
      {name:'healthy-first.eml',mimeType:'message/rfc822',buffer:raw('skip-a')},
      {name:'empty.eml',mimeType:'message/rfc822',buffer:Buffer.alloc(0)},
      {name:'healthy-last.eml',mimeType:'message/rfc822',buffer:raw('skip-b')}
    ]);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.equal(await dialog.locator('[data-import-skip]').isVisible(),false,'Empty files are recorded automatically');
    assert.equal(await dialog.locator('[data-count=failed]').textContent(),'1');
    assert.match(await dialog.locator('[data-import-skipped]').textContent(),/已单独跳过 1 个文件/);
    await dialog.locator('[data-import-show-issues]').click();
    assert.match(await dialog.locator('[data-import-errors] > div').textContent(),/empty.eml.*已单独跳过.*处理建议：.*不为 0/s);
    const skippedDownload=page.waitForEvent('download');
    await dialog.locator('[data-import-report]').click();
    const skippedCsv=fs.readFileSync(await (await skippedDownload).path(),'utf8');
    assert.match(skippedCsv,/处理建议/);
    assert.match(skippedCsv,/已跳过,empty.eml/);
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.match(await dialog.locator('[data-import-summary]').textContent(),/已新增 2 封.*1 项未能导入/);
    await dialog.locator('[data-import-reset]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='开始导入');
    // An all-skipped batch must not offer an empty successful import.
    await dialog.locator('#mail-import-files').setInputFiles({name:'only-empty.eml',mimeType:'message/rfc822',buffer:Buffer.alloc(0)});
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='重新选择');
    assert.equal(await action.isEnabled(),true);
    assert.match(await dialog.locator('[data-import-summary]').textContent(),/没有可导入.*重新导出/);
    await dialog.locator('[data-import-reset]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='开始导入');
    // Only corrupt files must explain re-export, never claim they already exist.
    await dialog.locator('#mail-import-files').setInputFiles(Array.from({length:40},(_,i)=>({name:`broken-${i}.eml`,mimeType:'message/rfc822',buffer:Buffer.from('broken')})));
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='重新选择');
    assert.equal(await action.isEnabled(),true);
    assert.match(await dialog.locator('[data-import-summary]').textContent(),/重新导出/);
    await dialog.locator('[data-import-show-issues]').click();
    assert.match(await dialog.locator('[data-import-issues-note]').textContent(),/40 项.*前 30 项/);
    assert.equal(await dialog.locator('[data-import-errors] > div > p').count(),30);
    await page.evaluate(()=>setI18nLanguage('en'));
    assert.doesNotMatch(await dialog.locator('[data-import-errors]').innerText(),/[\u3400-\u9fff]/,'Import reasons and actionable advice must translate, including expanded rows');
    for(const width of [390,720,1440]) for(const mode of ['light','dark']) {
      await page.setViewportSize({width,height:800});
      await page.evaluate(mode=>applyTheme(mode),mode);
      const fit=await dialog.evaluate(n=>{const r=n.getBoundingClientRect(),f=n.querySelector('footer').getBoundingClientRect();return {left:r.left,right:r.right,footer:f.bottom,overflow:n.scrollWidth>n.clientWidth+1};});
      assert(fit.left>=0 && fit.right<=width+1 && fit.footer<=801 && !fit.overflow,JSON.stringify({width,mode,fit}));
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>{setI18nLanguage('zh-CN');applyTheme('light');});
    const fullDownload=page.waitForEvent('download');
    await dialog.locator('[data-import-report]').click();
    const csv=fs.readFileSync(await (await fullDownload).path(),'utf8');
    assert.equal(csv.trim().split(/\r?\n/).length,41);
    assert.match(csv,/broken-39.eml/);
    await dialog.locator('[data-import-reset]').click(); await page.waitForFunction(()=>document.querySelector('[data-import-select]').hidden===false && document.querySelector('[data-import-action]').textContent==='开始导入');
    // Pause a real large MBOX scan, close, reopen history and continue.
    const many = Buffer.concat(Array.from({length:2500},(_,i)=>Buffer.concat([
      Buffer.from('From old@example.test Fri Jan 01 09:30:00 1993\n'),raw('resume-'+i),Buffer.from('\n')
    ])));
    const resumeLabel='可继续的导入-'+stamp;
    await fillLabel(resumeLabel);
    await dialog.locator('#mail-import-files').setInputFiles({name:'many.mbox',mimeType:'application/mbox',buffer:many});
    await action.click();
    // Upload cancellation uses the same button before scanning starts.
    const pauseScan=dialog.locator('[data-import-pause]').filter({hasText:/^暂停$/});
    await pauseScan.waitFor({state:'visible'});
    const pausedResponse=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/pause'));
    await pauseScan.click();
    assert.equal((await pausedResponse).status(),200);
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续');
    assert.match(await dialog.locator('[data-import-status]').textContent(),/扫描已暂停/);
    assert.equal(await dialog.locator('[data-import-live]').isVisible(),true);
    assert.match(await dialog.locator('[data-import-live]').textContent(),/已识别.*待新增.*重复.*无法导入/);
    assert.equal(await dialog.locator('[data-import-progress-note]').textContent(),'继续后会从上次保存的位置扫描，已有邮件不会改变。');
    await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
    await page.evaluate(()=>window.mailaiMailImport.open());
    await dialog.locator('[data-import-history] summary').click();
    const historyRow=dialog.locator('[data-import-job]').filter({hasText:resumeLabel});
    await historyRow.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续');
    assert.equal(await dialog.locator('#mail-import-account').inputValue(),target.id);
    assert.equal(await dialog.locator('#mail-import-account').isDisabled(),true);
    await action.click();
    await page.waitForFunction(()=>!document.querySelector('[data-import-action]').textContent.includes('请稍候'));
    const backgroundToken=await page.evaluate(async label=>(await api('/api/mail/client-imports')).find(row=>row.label===label).token,resumeLabel);
    await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
    // The exit animation must hand off to an account-bound background indicator.
    const progress=page.locator('#background-import');
    await progress.waitFor({state:'visible'});
    assert.match(await progress.innerText(),/正在整理旧邮件|正在导入/);
    const backgroundStart=Date.now();
    const backgroundResult=await waitForImport(page,backgroundToken,60000);
    assert.equal(backgroundResult.imported,2500,'The closed dialog must finish all saved originals');
    await progress.waitFor({state:'hidden'});
    console.log(`MBOX resume: ${backgroundResult.imported} messages, ${Date.now()-backgroundStart} ms after closing the dialog`);
    await page.evaluate(()=>window.mailaiMailImport.open());
    await dialog.locator('[data-import-history] summary').click();
    await dialog.locator('[data-import-job]').filter({hasText:resumeLabel}).click();
    try { await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件'); }
    catch(error) { console.error('Completed history state:',await dialog.textContent()); throw error; }
    assert.equal(await dialog.locator('[data-count=new]').textContent(),'2,500');
    await dialog.locator('[data-import-reset]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-select]').hidden===false && document.querySelector('[data-import-action]').textContent==='开始导入');
    // Oversized files never transfer or block their healthy neighbors.
    // Stay below Linux's 255-byte filename limit while still exercising a
    // long CJK label in the narrow dialog (80 glyphs / 244 UTF-8 bytes).
    const hugePath=path.join(root,'超长文件名'.repeat(16)+'.eml');
    const hugeFd=fs.openSync(hugePath,'w');fs.ftruncateSync(hugeFd,257*1024*1024);fs.closeSync(hugeFd);
    const healthyPath=path.join(root,'auto-skip-healthy.eml');fs.writeFileSync(healthyPath,raw('auto-skip'));
    await dialog.locator('#mail-import-files').setInputFiles([hugePath,healthyPath]);
    const uploadsBefore=uploads;
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    assert.equal(uploads-uploadsBefore,1,'Oversized file should be skipped before any upload');
    assert.equal(await dialog.locator('[data-count=failed]').textContent(),'1');
    await dialog.locator('[data-import-show-issues]').click();
    assert.match(await dialog.locator('[data-import-errors]').textContent(),/257.*MB.*256.*MB/);
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    await dialog.locator('[data-import-retry-files]').click();
    await page.waitForFunction(()=>document.querySelector('[data-import-selected]').textContent.includes('已选择 1 个邮件文件'));
    assert.match(await dialog.locator('[data-import-selected]').textContent(),/已选择 1 个邮件文件/);
    assert.equal(await dialog.locator('[data-import-large]').count(),0,'No manual size mode is required');
    assert.equal(await dialog.locator('#mail-import-label').isEnabled(),true);
    await page.evaluate(()=>setI18nLanguage('en'));
    assert.match(await dialog.locator('[data-import-action]').innerText(),/Start import/);
    assert.match(await dialog.locator('.mail-import-help summary').innerText(),/Foxmail/);
    await page.setViewportSize({width:390,height:780});
    const englishLayout=await dialog.evaluate(n=>({scroll:n.scrollWidth,client:n.clientWidth,bottom:n.querySelector('footer').getBoundingClientRect().bottom}));
    assert(englishLayout.scroll<=englishLayout.client+1 && englishLayout.bottom<=780,JSON.stringify(englishLayout));
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    await page.setViewportSize({width:1440,height:1000});
    // Dark mode hover/focus and compact view must remain readable and usable.
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    await dialog.locator('#mail-import-files').setInputFiles({name:'fresh.eml',mimeType:'message/rfc822',buffer:raw('fresh')});
    for (const n of [dialog.locator('[data-import-files]'),dialog.locator('[data-import-folder]'),action]) {
      await n.hover();
      const styles=await n.evaluate(n=>({color:getComputedStyle(n).color,bg:getComputedStyle(n).backgroundColor}));
      assert.notEqual(styles.color,styles.bg);
      if(!await n.evaluate(n=>n.classList.contains('primary-action'))) assert(Math.max(...styles.bg.match(/[\d.]+/g).slice(0,3).map(Number))<100,'Dark button hover must retain dark surface');
      await page.keyboard.press('Tab'); await n.focus(); assert.equal(await n.evaluate(n=>getComputedStyle(n).outlineStyle),'solid');
    }
    await page.setViewportSize({width:390,height:780});
    const geometry=await dialog.evaluate(n=>{const r=n.getBoundingClientRect(); const b=n.querySelector('footer').getBoundingClientRect();return {left:r.left,right:r.right,scroll:n.scrollWidth,client:n.clientWidth,footer:b.bottom};});
    assert(geometry.left>=0 && geometry.right<=391 && geometry.scroll<=geometry.client+1 && geometry.footer<=780,JSON.stringify(geometry));
    await dialog.screenshot({path:'build/mail-import-dark-mobile.png'});
    await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(id=>{showSystemView('account'); selectedManagedAccountId=id; renderAccountSelection();},active);
    await page.locator('#btn-account-import-mail').click();
    await dialog.waitFor({state:'visible'});
    assert.equal(await dialog.locator('#mail-import-account').inputValue(),active,'Account shortcut must use managed account, not active mailbox');
    await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
    // Source-folder placement and a per-file retry must survive a full page reload.
    await page.evaluate(id=>window.mailaiMailImport.open(id), target.id);
    const placementLabel='文件夹归位-'+stamp;
    await fillLabel(placementLabel);
    assert.equal(await dialog.locator('[data-import-destination]').inputValue(),'auto');
    const placementRoot=fs.mkdtempSync(path.join(os.tmpdir(),'mailai-placement-'));
    for (const folder of ['收件箱','已发送','项目资料']) fs.mkdirSync(path.join(placementRoot,folder));
    fs.writeFileSync(path.join(placementRoot,'收件箱','a.eml'),raw('placement-inbox'));
    fs.writeFileSync(path.join(placementRoot,'已发送','b.eml'),raw('placement-sent'));
    fs.writeFileSync(path.join(placementRoot,'项目资料','c.eml'),raw('placement-archive'));
    fs.writeFileSync(path.join(placementRoot,'收件箱','problem.eml'),'invalid');
    const beforeCounts=await page.evaluate(id=>api('/api/mailbox/counts',{accountId:id}), target.id);
    await selectDirectory(browserType,dialog.locator('#mail-import-folder'),placementRoot);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    const afterCounts=await page.evaluate(id=>api('/api/mailbox/counts',{accountId:id}), target.id);
    for (const status of ['inbox','sent','local_archive']) assert.equal(afterCounts.totals[status],(beforeCounts.totals[status]||0)+1);
    await action.click();
    await page.waitForFunction(id=>selectedMailboxAccountId===id && !unifiedMailbox && document.getElementById('mailbox-transition').hidden,target.id);
    await page.waitForFunction(()=>document.getElementById('count-local_archive').textContent!=='0');
    assert.equal(Number(await page.locator('#count-inbox').textContent()),afterCounts.totals.inbox);
    assert.equal(Number(await page.locator('#count-sent').textContent()),afterCounts.totals.sent);
    await page.reload(); await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.waitForFunction(()=>Boolean(window.mailaiMailImport && _systemConfig?.accounts?.length));
    await page.evaluate(id=>window.mailaiMailImport.open(id), target.id);
    await dialog.locator('[data-import-history] summary').click();
    const historyItem=dialog.locator('[data-import-job]').filter({hasText:placementLabel});
    assert.match(await historyItem.textContent(),/1 项未导入/);
    await historyItem.click();
    await dialog.locator('[data-import-retry-files]').waitFor({state:'visible'});
    await dialog.locator('[data-import-show-issues]').click();
    const chooserPromise=page.waitForEvent('filechooser');
    await dialog.locator('[data-import-retry-one="收件箱/problem.eml"]').click();
    await (await chooserPromise).setFiles({name:'problem.eml',mimeType:'message/rfc822',buffer:raw('placement-repaired')});
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='开始导入');
    assert.match(await dialog.locator('[data-import-selected]').textContent(),/已选择 1 个邮件文件/);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
    const retriedCounts=await page.evaluate(id=>api('/api/mailbox/counts',{accountId:id}), target.id);
    assert.equal(retriedCounts.totals.inbox,afterCounts.totals.inbox+1,'Selecting a single source file must retain its original Inbox path');
    // A real >64 MB export works without any mode choice. Selecting Inbox
    // itself retains the folder, and per-file errors never block its neighbor.
    await dialog.locator('[data-import-reset]').click();
    const directInbox=path.join(root,'direct','收件箱');fs.mkdirSync(directInbox,{recursive:true});
    const largePath=path.join(directInbox,'large.eml');
    fs.writeFileSync(largePath,`From: old@example.test\r\nTo: personal@example.test\r\nSubject: Large attachment ${stamp}\r\nMessage-ID: <large-${stamp}@example.test>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="test-large"\r\n\r\n--test-large\r\nContent-Type: text/plain\r\n\r\nHello\r\n--test-large\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="large.bin"\r\nContent-Transfer-Encoding: binary\r\n\r\n`);
    const chunk=Buffer.alloc(1024*1024,65);
    for(let i=0;i<65;i++) fs.appendFileSync(largePath,chunk);
    fs.appendFileSync(largePath,'\r\n--test-large--\r\n');
    fs.writeFileSync(path.join(directInbox,'read-error.eml'),raw('read-error'));
    let transient=true;
    await page.route('**/api/mail/client-imports/*/files?*',async route=>{
      const name=new URL(route.request().url()).searchParams.get('name');
      if(name.endsWith('/read-error.eml')) return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({detail:'文件读取失败，请重新导出'})});
      if(transient) { transient=false; return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Temporary interruption'})}); }
      await route.continue();
    });
    await selectDirectory(browserType,dialog.locator('#mail-import-folder'),directInbox);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件',null,{timeout:60000});
    assert.equal(await dialog.locator('[data-count=new]').textContent(),'1');
    assert.equal(await dialog.locator('[data-count=failed]').textContent(),'1');
    const largeCounts=await page.evaluate(id=>api('/api/mailbox/counts',{accountId:id}),target.id);
    assert.equal(largeCounts.totals.inbox,retriedCounts.totals.inbox+1,'Direct Inbox selection and automatic large attachments must agree');
    await page.unroute('**/api/mail/client-imports/*/files?*');
    // Only accelerate the attempts deliberately held by the route below. Each
    // XHR resets its watchdog on progress, so keep the decision for its lifetime.
    // A healthy retry or another file can legitimately take longer than 120 ms.
    const simulateStalls=(attempts,index=0,slowStatus=false)=>page.evaluate(({attempts,index,slowStatus})=>{
      const originalOpen=XMLHttpRequest.prototype.open, originalTimeout=window.setTimeout;
      let stalled=false;
      XMLHttpRequest.prototype.open=function(method,url,...args){
        const target=new URL(url,location.href);
        if(method==='PUT'&&target.pathname.endsWith('/files')) {
          stalled=target.searchParams.get('index')===String(index)&&attempts>0;
          if(stalled) attempts--;
        }
        return originalOpen.call(this,method,url,...args);
      };
      window.setTimeout=(callback,delay,...args)=>{
        if(stalled&&callback?.name==='onUploadStalled'&&delay===30000) delay=120;
        if(slowStatus&&stalled&&delay===5000&&String(callback).includes('controller.abort()')) {
          slowStatus=false; delay=120;
        }
        return originalTimeout(callback,delay,...args);
      };
      window.restoreImportTimers=()=>{
        XMLHttpRequest.prototype.open=originalOpen;
        window.setTimeout=originalTimeout;
        delete window.restoreImportTimers;
      };
    },{attempts,index,slowStatus});
    for(const committed of [false,true]) {
      await dialog.locator('[data-import-reset]').click();
      const filename=committed?'stalled-receipt.eml':'stalled-transfer.eml';
      await dialog.locator('#mail-import-files').setInputFiles({name:filename,mimeType:'message/rfc822',buffer:raw(filename)});
      await simulateStalls(1);
      let attempts=0;
      await page.route('**/api/mail/client-imports/*/files?*',async route=>{
        attempts++;
        if(attempts===1) {
          if(committed) await fetchUpload(route,raw(filename));
          await sleep(600);
          await route.abort('failed').catch(()=>{});
        } else {
          // A slow but successful second response must not trigger a third PUT.
          const response=await fetchUpload(route,raw(filename));
          await sleep(200);
          await route.fulfill({response});
        }
      });
      await action.click();
      await dialog.locator('[data-import-current]').filter({hasText:filename}).waitFor({state:'visible'});
      await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
      assert.equal(attempts,2,'A stalled request must retry without another user click');
      assert.equal(await dialog.locator('[data-count=new]').textContent(),'1','A lost receipt cannot create a second mail');
      assert.equal(await dialog.locator('[data-count=failed]').textContent(),'0','Stalls must not skip a valid file');
      await page.unroute('**/api/mail/client-imports/*/files?*');
      await page.evaluate(()=>window.restoreImportTimers());
    }
    // Persistent stalls stop after bounded retries and unlock Continue. A user
    // cancellation must stop retries immediately and retain the same checkpoint.
    for(const cancel of [false,true]) {
      await dialog.locator('[data-import-reset]').click();
      const filename=cancel?'cancel-stalled.eml':'persistent-stall.eml';
      await dialog.locator('#mail-import-files').setInputFiles({name:filename,mimeType:'message/rfc822',buffer:raw(filename)});
      await simulateStalls(cancel?1:3);
      let attempts=0;
      await page.route('**/api/mail/client-imports/*/files?*',async route=>{
        attempts++; await sleep(600); await route.abort('failed').catch(()=>{});
      });
      await action.click();
      if(cancel) await dialog.locator('[data-import-pause]').click();
      await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续添加'&&!document.querySelector('[data-import-action]').disabled);
      await sleep(700);
      assert.equal(attempts,cancel?1:3,'Cancellation and exhausted retries must not leave a hanging upload');
      assert.match(await dialog.locator('[data-import-error]').textContent(),cancel?/已停止添加/:/没有进展/);
      await page.unroute('**/api/mail/client-imports/*/files?*');
      await page.evaluate(()=>window.restoreImportTimers());
      await action.click();
      await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件');
      assert.equal(await dialog.locator('[data-count=new]').textContent(),'1');
      assert.equal(await dialog.locator('[data-count=failed]').textContent(),'0');
    }
    // A long directory must survive a lost receipt around the screenshot's
    // checkpoint, slow/unavailable status reads, and an old writer releasing.
    await simulateStalls(1,439,true);
    await dialog.locator('[data-import-reset]').click();
    const bulkCount=450, bulkRaw=raw('bulk-directory');
    await dialog.locator('#mail-import-files').setInputFiles(Array.from({length:bulkCount},(_,i)=>({
      name:`bulk-${String(i).padStart(4,'0')}.eml`,mimeType:'message/rfc822',buffer:bulkRaw
    })));
    let bulkAttempts=0, statusAttempts=0, recovering=false;
    await page.route('**/api/mail/client-imports/*',async route=>{
      if(route.request().method()!=='GET'||!recovering) return route.continue();
      statusAttempts++;
      if(statusAttempts===1) { await sleep(600); await route.abort('failed').catch(()=>{}); }
      else if(statusAttempts===2) await route.fulfill({status:503,json:{detail:'temporary fixture outage'}});
      else await route.continue();
    });
    await page.route('**/api/mail/client-imports/*/files?*',async route=>{
      if(new URL(route.request().url()).searchParams.get('index')!=='439') return route.continue();
      bulkAttempts++;
      if(bulkAttempts===1) {
        await fetchUpload(route,bulkRaw); recovering=true;
        await sleep(600); await route.abort('failed').catch(()=>{});
      } else if(bulkAttempts===2) {
        await route.fulfill({status:409,headers:{'Retry-After':'1'},json:{detail:'previous writer still releasing'}});
      } else await route.continue();
    });
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='查看导入邮件',null,{timeout:120000});
    assert.equal(bulkAttempts,3,'A timed out progress read must not terminate receipt recovery');
    assert(statusAttempts>=3,'Both a timed out and a temporarily failed status read must be retried');
    assert.equal(await dialog.locator('[data-count=found]').textContent(),String(bulkCount));
    assert.equal(await dialog.locator('[data-count=duplicates]').textContent(),String(bulkCount-1));
    assert.equal(await dialog.locator('[data-count=new]').textContent(),'1');
    assert.equal(await dialog.locator('[data-count=failed]').textContent(),'0');
    await page.unroute('**/api/mail/client-imports/*/files?*');
    await page.unroute('**/api/mail/client-imports/*');
    await page.evaluate(()=>window.restoreImportTimers());

    // Same name with changed content belongs to a different batch. Do not
    // automatically skip it and proceed with the old content as if it matched.
    await dialog.locator('[data-import-reset]').click();
    const changedBatch=await page.evaluate(async ({accountId,raw})=>{
      const job=await api('/api/mail/client-imports',{accountId,method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({label:'changed-batch',expected_files:2,auto_import:true})});
      const response=await fetch('/api/mail/client-imports/'+job.token+'/files?index=0&name=changed.eml',{
        method:'PUT',headers:{'Content-Type':'application/octet-stream','X-MailAI-Account':accountId},body:raw});
      if(!response.ok) throw new Error(await response.text());
      return job;
    },{accountId:target.id,raw:raw('original-batch').toString()});
    await dialog.locator('[data-import-close]').last().click();
    await page.evaluate(id=>window.mailaiMailImport.open(id),target.id);
    await dialog.locator('[data-import-history] summary').click();
    await dialog.locator(`[data-import-job="${changedBatch.token}"]`).click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续添加'&&!document.querySelector('[data-import-files]').disabled);
    await dialog.locator('#mail-import-files').setInputFiles([
      {name:'changed.eml',mimeType:'message/rfc822',buffer:raw('different-batch')},
      {name:'remaining.eml',mimeType:'message/rfc822',buffer:raw('remaining-batch')}
    ]);
    await action.click();
    await page.waitForFunction(()=>document.querySelector('[data-import-action]').textContent==='继续添加'&&!document.querySelector('[data-import-action]').disabled);
    assert.match(await dialog.locator('[data-import-error]').textContent(),/不一致/);
    const unchangedBatch=await page.evaluate(({token,accountId})=>api('/api/mail/client-imports/'+token,{accountId}),{token:changedBatch.token,accountId:target.id});
    assert.equal(unchangedBatch.files,1,'Mismatched content must not automatically skip the ordinal');
    assert.equal(unchangedBatch.skipped_files||0,0);
    assert.equal(unchangedBatch.state,'collecting');
    await dialog.locator('[data-import-reset]').click();
    await dialog.locator('[data-import-close]').last().click();
    fs.rmSync(placementRoot,{recursive:true,force:true});
    console.log('Mail import browser: EML/MBOX, account isolation, dedup, pause/resume, corrupt files, large attachments, stalled uploads/receipts, slow status recovery, 450-file directory, batch mismatch, bounded retries, cancellation, dark/mobile UI passed');
  } finally { fs.rmSync(root,{recursive:true,force:true}); await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
