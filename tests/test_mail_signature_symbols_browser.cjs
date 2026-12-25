const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium,webkit}=require('playwright');
(async()=>{
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch();
  try{
   const page=await browser.newPage();
   await page.setContent('<iframe sandbox="allow-same-origin"></iframe>');
   await page.evaluate(()=>{window.mdToHtml=text=>text;window.mailaiT=k=>({'read.historyHeader':'Previous message details','read.historyDetails':'Details','read.historyThread':'History','read.historyThreadCount':'History ({0})','read.historyEtAl':'{0} et al.'}[k]||'');});
   await page.addScriptTag({path:'app/web/static/mail-reading-folds.js'});
   const result=await page.evaluate(async()=>{
    const frame=document.querySelector('iframe');
    await new Promise(resolve=>{frame.onload=resolve;frame.srcdoc='<p id="normal">Normal (text) *</p><p>Signature <span style="font-family:Wingdings">&#xf028; &#xf02a; A</span><a href="mailto:sender@example.test">sender@example.test</a></p><div id="divRplyFwdMsg"><b>From:</b> prior@example.test<br><b>Subject:</b> Old mail</div><p id="quote">Complete previous body</p><blockquote>Generic quote remains visible</blockquote>';});
    const doc=frame.contentDocument;
    mailaiPrepareReadingMarkup(doc);mailaiPrepareReadingMarkup(doc);
    const header=doc.querySelector('[data-mailai-history-header]');
    const before=doc.getElementById('quote').getBoundingClientRect().height;
    return {normal:doc.getElementById('normal').textContent,signature:doc.querySelectorAll('p')[1].textContent,
     icons:[...doc.querySelectorAll('span span')].map(node=>doc.defaultView.getComputedStyle(node).fontFamily),
     headers:doc.querySelectorAll('details').length,open:header.open,stored:header.textContent,
     bodyVisible:before>0,genericVisible:doc.querySelector('blockquote').getBoundingClientRect().height>0,
     link:doc.querySelector('a').getAttribute('href')};
   });
   assert.equal(result.normal,'Normal (text) *');
   assert.match(result.signature,/☎ ✉ A/);assert(result.icons.every(font=>/Arial/.test(font)));
   assert.equal(result.headers,1);assert.equal(result.open,false);assert.match(result.stored,/prior@example.test/);
   assert(result.bodyVisible&&result.genericVisible);assert.equal(result.link,'mailto:sender@example.test');
   await page.frameLocator('iframe').locator('summary').click();
   assert(await page.frameLocator('iframe').locator('#divRplyFwdMsg').isVisible());
   const pasted=await page.evaluate(()=>{
    const doc=document.querySelector('iframe').contentDocument;
    const section=doc.createElement('section');
    section.innerHTML='<p><img width="10" height="20"><img width="18" height="14"><img width="18" height="14" alt="Logo"><img width="180" height="140"></p><blockquote><div><div style="background:#efefef"><div><b>发件人：</b> sender@example.test</div><div><b>发送时间：</b> 2026-01-01</div><div><b>收件人：</b> recipient@example.test</div><div><b>主题：</b> Prior mail</div></div></div><p id="prior-body">Previous body stays visible</p><div id="non-header"><div>From: regular example</div><div>To: regular example</div><div>Subject: regular example</div><p>Actual content prevents folding</p></div></blockquote>';
    doc.body.append(section);mailaiPrepareReadingMarkup(doc);mailaiPrepareReadingMarkup(doc);
    const visible=node=>doc.defaultView.getComputedStyle(node).display!=='none';
    const thread=section.querySelector('[data-mailai-history-thread]');
    const collapsed=Boolean(thread && !thread.open);
    const threadSummary=thread?.querySelector(':scope > summary')?.textContent || '';
    if(thread)thread.open=true;
    const innerHeader=thread?.querySelector('[data-mailai-history-header]');
    const detailInitiallyHidden=Boolean(innerHeader && !innerHeader.open);
    if(innerHeader)innerHeader.open=true;
    const detailOpened=Boolean(innerHeader && innerHeader.open);
    return {hidden:[...section.querySelectorAll('img')].map(visible),
     collapsed,threadSummary,detailInitiallyHidden,detailOpened,
     body:doc.getElementById('prior-body').getBoundingClientRect().height>0,
     nonHeader:!doc.getElementById('non-header').closest('[data-mailai-history-header]')};
   });
   assert.deepEqual(pasted.hidden,[false,false,true,true]);
   assert.equal(pasted.collapsed,true);assert.match(pasted.threadSummary,/sender@example\.test/);
   assert.match(pasted.threadSummary,/Prior mail/);
   assert.equal(pasted.detailInitiallyHidden,true);assert.equal(pasted.detailOpened,true);
   assert(pasted.body&&pasted.nonHeader);
   // Verify English mode formats ISO dates cleanly without Chinese month/day suffixes.
   const enCheck=await page.evaluate(()=>{
    const doc=document.querySelector('iframe').contentDocument;
    window.currentI18nLanguage=()=>'en';
    const box=doc.createElement('section');
    box.innerHTML='<blockquote><div><div><b>From:</b> alice@example.test</div><div><b>Sent:</b> 2026-11-30 12:04:55</div><div><b>To:</b> bob@example.test</div><div><b>Subject:</b> Re: Project plan</div></div><p>Earlier message body</p></blockquote>';
    doc.body.append(box);mailaiPrepareReadingMarkup(doc);
    return {
     summary:box.querySelector('[data-mailai-history-thread] > summary')?.textContent || '',
     detailLabel:box.querySelector('[data-mailai-compact-header] .mailai-hist-more')?.textContent || '',
    };
   });
   assert.match(enCheck.summary,/History/);
   assert.match(enCheck.summary,/Nov 30 12:04/);
   assert(!/[月日]|历史往来|收发详情/.test(enCheck.summary));
   assert.equal(enCheck.detailLabel,'Details');
   // Deep empty border-left wrappers (>80 levels) must not create a vertical
   // barcode, collapsed history quotes must not leak height to scrollHeight,
   // and completely empty nested quote shells must be hidden without a toggle.
   const edgeCheck=await page.evaluate(()=>{
    const doc=document.querySelector('iframe').contentDocument;
    doc.body.innerHTML='';
    let head=doc.head;
    if(!head){head=doc.createElement('head');doc.documentElement.prepend(head);}
    const st=doc.createElement('style');
    st.textContent='html,body{margin:0;padding:0;overflow:hidden}'+(window.MAILAI_READER_HISTORY_CSS||'');
    head.append(st);
    const intro=doc.createElement('p');intro.textContent='Current reply message';doc.body.append(intro);
    let wrap=doc.body;
    for(let i=0;i<130;i++){const d=doc.createElement('div');d.setAttribute('style',i%2?'border-left:solid 3px #eaeaea;padding-left:10px':'padding-left:0');wrap.append(d);wrap=d;}
    let bq=wrap;
    for(let i=0;i<52;i++){const q=doc.createElement('blockquote');q.setAttribute('style','margin-left:0.5em');bq.append(q);bq=q;}
    const tall=doc.createElement('div');tall.style.height='1200px';tall.textContent='Deep quote body';bq.append(tall);
    window.mailaiPrepareReadingMarkup(doc);
    const thread=doc.querySelector('[data-mailai-history-thread]');
    const summaryRect=thread.querySelector(':scope > summary').getBoundingClientRect();
    const outerBq=thread.querySelector(':scope > blockquote');
    const collapsedDisplay=doc.defaultView.getComputedStyle(outerBq).display;
    const collapsedHeight=doc.body.scrollHeight;
    const remainingBars=[...doc.body.querySelectorAll('div')].filter(d=>!thread.contains(d)&&parseFloat(doc.defaultView.getComputedStyle(d).borderLeftWidth)>0).length;
    thread.open=true;
    const expandedHeight=doc.body.scrollHeight;

    // Empty 52-layer nested quote shell with 130 ancestor wrappers
    doc.body.innerHTML='';
    const intro2=doc.createElement('p');intro2.textContent='Current reply only';doc.body.append(intro2);
    let eWrap=doc.body;
    for(let i=0;i<130;i++){const d=doc.createElement('div');d.setAttribute('style',i%2?'border-left:solid 3px #eaeaea;padding-left:10px':'padding-left:0');eWrap.append(d);eWrap=d;}
    let eBq=eWrap;
    for(let i=0;i<52;i++){const q=doc.createElement('blockquote');eBq.append(q);eBq=q;}
    window.mailaiPrepareReadingMarkup(doc);
    const emptyThreadCount=doc.querySelectorAll('[data-mailai-history-thread]').length;
    const emptyRemainingBars=[...doc.body.querySelectorAll('div')].filter(d=>parseFloat(doc.defaultView.getComputedStyle(d).borderLeftWidth)>0).length;
    const emptyHeight=doc.body.scrollHeight;

    return {summaryLeft:summaryRect.left,summaryWidth:summaryRect.width,collapsedDisplay,collapsedHeight,expandedHeight,remainingBars,emptyThreadCount,emptyRemainingBars,emptyHeight};
   });
   assert.equal(edgeCheck.remainingBars,0,'Ancestor empty border-left wrappers (>80 deep) must be flattened');
   assert(edgeCheck.summaryLeft<=16,'Collapsed summary stays flush on the left: '+edgeCheck.summaryLeft);
   assert(edgeCheck.summaryWidth>=80,'Collapsed summary is not crushed: '+edgeCheck.summaryWidth);
   assert.equal(edgeCheck.collapsedDisplay,'none','Closed thread blockquote uses display:none');
   assert(edgeCheck.collapsedHeight<220,'Closed tall quote must not leak blank height: '+edgeCheck.collapsedHeight);
   assert(edgeCheck.expandedHeight>=1200,'Opening thread restores full height: '+edgeCheck.expandedHeight);
   assert.equal(edgeCheck.emptyThreadCount,0,'Empty nested quote shell must not render a phantom history toggle');
   assert.equal(edgeCheck.emptyRemainingBars,0,'Empty nested quote shell wrappers must be flattened');
   assert(edgeCheck.emptyHeight<120,'Empty nested quote shell must not add blank height: '+edgeCheck.emptyHeight);
   console.log(`PASS ${engine.name()}: signature compatibility, preserved text/links, native header disclosure and visible quote body`);
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
