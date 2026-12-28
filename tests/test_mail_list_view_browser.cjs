// Run against workspace_preview.py, never a real mailbox.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium, webkit} = require('playwright');
const {auditMailCardEdges}=require('./helpers/mail-card-edges.cjs');
(async () => {
  const engine = process.env.MAILAI_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
    const errors=[]; page.on('pageerror',error=>errors.push(error.message));
    await page.goto(process.env.MAILAI_TEST_URL || 'http://127.0.0.1:18797/');
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    await page.setViewportSize({width:1366,height:768});
    await page.locator('#email-list .email-item').first().waitFor();
    const initial=await page.locator('#email-list').evaluate(list=>{
      const viewport=list.getBoundingClientRect();
      const rows=[...list.querySelectorAll('.email-item')].map(node=>node.getBoundingClientRect());
      return {height:rows[0].height,visible:rows.filter(r=>r.top>=viewport.top-1&&r.bottom<=viewport.bottom+1).length};
    });
    assert(initial.height>=88&&initial.height<=96&&initial.visible>=6,'Comfortable inbox should fit six ordinary cards: '+JSON.stringify(initial));
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('.sidebar-account-folders [data-account-action="inbox"]').first().click();
    await page.locator('.email-item').first().waitFor();
    const setView=async value=>{
      await page.evaluate(()=>showSystemView('preferences'));
      await page.locator(`input[name="mail-list-view-choice"][value="${value}"]`).check();
      await page.locator('#btn-close-system').click();
    };
    await setView('cards');
    assert.equal(await page.locator('.mail-table-header').count(),0);
    assert.equal(await page.locator('.mail-sender-avatar').count(),12);
    await page.evaluate(()=>showSystemView('preferences'));
    assert.equal(await page.locator('#show-mail-list-avatars').isChecked(),true,'Avatars are shown by default');
    await page.locator('#show-mail-list-avatars').uncheck();
    await page.locator('#btn-close-system').click();
    assert.equal(await page.locator('.mail-sender-avatar:visible').count(),0);
    assert.equal(await page.evaluate(()=>localStorage.getItem('mailai-mail-list-avatars')),'false');
    for (const mode of ['light','dark']) for (const width of [1440,900,390]) for (const density of ['comfortable','compact']) {
      await page.setViewportSize({width,height:1000});
      await page.evaluate(({mode,density})=>{applyTheme(mode);document.body.dataset.density=density;},{mode,density});
      const layout=await page.locator('#email-list').evaluate(list=>{
        const row=list.querySelector('.email-item'),text=row.querySelector('.email-subject');
        return {padding:parseFloat(getComputedStyle(row).paddingLeft),textInset:text.getBoundingClientRect().left-row.getBoundingClientRect().left,overflow:list.scrollWidth>list.clientWidth+1};
      });
      assert.equal(layout.padding,density==='compact'?11:12,'Hiding avatars reclaims the text gutter');
      assert(layout.textInset<15&&!layout.overflow,JSON.stringify({mode,width,density,layout}));
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.locator('.sidebar-account-folders [data-account-action="inbox"]').first().click();
    await page.locator('.email-item').first().waitFor();
    assert.equal(await page.locator('.mail-sender-avatar:visible').count(),0,'Hidden avatars stay hidden after reload');
    await setView('table');
    await setView('cards');
    assert.equal(await page.locator('.mail-sender-avatar:visible').count(),0,'View changes retain the avatar preference');
    await page.evaluate(()=>showSystemView('preferences'));
    assert.equal(await page.locator('#show-mail-list-avatars').isChecked(),false);
    await page.evaluate(()=>setI18nLanguage('en'));
    assert.equal(await page.locator('label[for="show-mail-list-avatars"] b').textContent(),'Show mail list avatars');
    await page.locator('#show-mail-list-avatars').check();
    await page.evaluate(()=>{setI18nLanguage('zh-CN');applyTheme('light');});
    await page.locator('#btn-close-system').click();
    assert.equal(await page.locator('.mail-sender-avatar:visible').count(),12,'Avatars can be enabled again');
    const identity=await page.evaluate(()=>({a:mailSenderAvatar('项目同事','SENDER@example.test'),b:mailSenderAvatar('项目同事','sender@example.test'),safe:mailSenderAvatar('<img onerror=alert(1)>','safe@example.test')}));
    assert.equal(identity.a,identity.b,'Sender identity colors ignore address case');
    assert(!identity.safe.includes('<img'),'Avatar labels never become email-provided markup');
    const dateCases=await page.evaluate(()=>{
      const now=new Date(2026,0,1,10,0);setI18nLanguage('zh-CN');
      return [mailCardDate(new Date(2026,0,1,9,5).toISOString(),now),mailCardDate(new Date(2025,11,31,23,58).toISOString(),now),mailCardDate(new Date(2024,9,20,9,0).toISOString(),now),mailCardDate('invalid',now)];
    });
    assert.equal(dateCases[0].text,'09:05');assert.equal(dateCases[1].text,'23:58','Yesterday is calculated across local year boundaries');
    assert.match(dateCases[2].text,/2024/);assert.equal(dateCases[3].text,'—');assert(dateCases[0].title.includes('2026'));
    assert.equal(await page.locator('.email-item[data-id="1"] .email-meta .mail-list-attachment').count(),1);
    assert.equal(await page.locator('.email-item[data-id="1"] .email-tags .tag-attachment').count(),0);
    // Keep the equipped theme in the client snapshot too: language changes and
    // scheduled refreshes must exercise the same theme instead of clearing it.
    await page.evaluate(async()=>{await api('/api/companion/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});await mailaiPet.refresh();});
    const themeSnapshot=await page.evaluate(()=>api('/api/companion/growth'));
    themeSnapshot.items=themeSnapshot.items.map(item=>({...item,owned:item.slot==='theme'||item.owned}));
    let simulatedReward='';
    const mockTheme=route=>route.fulfill({contentType:'application/json',body:JSON.stringify({...themeSnapshot,equipped:{...themeSnapshot.equipped,theme:simulatedReward}})});
    await page.route('**/api/companion/growth',mockTheme);
    for(const reward of ['', 'theme_monochrome','theme_baowu'])for(const language of ['zh-CN','en'])for(const mode of ['light','dark'])for(const width of [1440,900,390]) {
      simulatedReward=reward;await page.evaluate(()=>mailaiPet.refresh());
      await page.setViewportSize({width,height:1000});await page.evaluate(({mode,language,reward})=>{applyTheme(mode);setI18nLanguage(language);reward?document.documentElement.dataset.rewardTheme=reward:delete document.documentElement.dataset.rewardTheme;},{mode,language,reward});
      for(const density of ['comfortable','compact']) {
        await page.evaluate(density=>document.body.dataset.density=density,density);
        const shape=await page.locator('#email-list').evaluate(list=>({overflow:list.scrollWidth>list.clientWidth+1,overlaps:[...list.querySelectorAll('.email-item')].some(row=>{
          const avatar=row.querySelector('.mail-sender-avatar').getBoundingClientRect(),sender=row.querySelector('.email-sender').getBoundingClientRect(),subject=row.querySelector('.email-subject').getBoundingClientRect();
          return avatar.right>sender.left-5||avatar.right>subject.left-5;
        })}));
        assert(!shape.overflow&&!shape.overlaps,JSON.stringify({reward,language,mode,width,density,shape}));
        const emptySubjects=await page.locator('#email-list').evaluate(list=>{
          const host=document.createElement('div'),rows=[];
          for(const kind of ['received','sent','draft'])for(const subject of ['',null,undefined,' \t\n\u3000']){
            const mail={...allEmails[0],id:99001,subject,summary:'Preview starts here',direction:kind==='received'?'incoming':'outgoing',_kind:kind==='received'?undefined:kind};
            host.innerHTML=renderEmailItem(mail);list.prepend(host);
            const row=host.querySelector('.email-item'),title=row.querySelector('.email-subject'),preview=row.querySelector('.email-preview'),avatar=row.querySelector('.mail-sender-avatar');
            rows.push({kind,subject:title.textContent,height:title.getBoundingClientRect().height,clear:!preview.getClientRects().length||preview.getBoundingClientRect().top>=avatar.getBoundingClientRect().bottom,preview:preview.textContent});
          }
          host.remove();return {rows,placeholder:mailaiText('（无主题）')};
        });
        assert(emptySubjects.rows.every(row=>row.subject===emptySubjects.placeholder&&row.height>0&&row.clear&&row.preview==='Preview starts here'),'Empty subjects cannot collapse the title row or place the preview under the avatar: '+JSON.stringify({reward,language,mode,width,density,emptySubjects}));
        assert(await page.locator('.email-item[data-id="1"] .mail-list-attachment').isVisible(),'Compact rows still show attachments');
        const tones=await page.locator('#email-list').evaluate((list,{reward})=>{
          const ctx=document.createElement('canvas').getContext('2d');
          const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
          const over=(fg,bg)=>fg.slice(0,3).map((v,i)=>v*fg[3]/255+bg[i]*(1-fg[3]/255)).concat(255);
          const lum=c=>c.slice(0,3).map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;}).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
          const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
          const sample=document.createElement('span');list.append(sample);
          const token=name=>{sample.style.color=`var(--${name})`;return rgba(getComputedStyle(sample).color);};
          if(reward==='theme_monochrome')for(const name of ['canvas','surface','soft','line','ink','muted','hover','selected','accent','on-accent']){
            const channels=token('reward-'+name).slice(0,3);
            if(new Set(channels).size!==1)throw Error('Monochrome UI tokens must be neutral: '+name+' '+channels);
          }
          if(reward==='theme_monochrome'){
            const dark=document.documentElement.dataset.theme==='dark';
            if(token('reward-accent')[0]!== (dark?255:0)||token('reward-on-accent')[0]!== (dark?0:255))throw Error('Monochrome primary actions need true black and white');
          }
          const paper=rgba(getComputedStyle(list).backgroundColor),selected=token('desk-selected');
          const backgrounds=['.list-pane','.list-header','#email-list','.group-header','.list-footer'].map(selector=>getComputedStyle(document.querySelector(selector)).backgroundColor);
          if(new Set(backgrounds).size!==1)throw Error('The mail column must have a continuous surface: '+JSON.stringify(backgrounds));
          const footer=list.closest('.list-pane').querySelector('.list-footer'),footerStyle=getComputedStyle(footer);
          const footerHeight=footer.getBoundingClientRect().height/(parseFloat(getComputedStyle(document.body).zoom)||1);
          if(!matchMedia('(pointer:coarse)').matches&&footerHeight>34)throw Error('Desktop history strip must stay compact: '+footerHeight);
          const footerBounds=footer.getBoundingClientRect();
          if([...footer.querySelectorAll('.fetch-actions>button,.fetch-hint')].filter(n=>n.getClientRects().length).some(n=>{const r=n.getBoundingClientRect();return r.top<footerBounds.top-1||r.bottom>footerBounds.bottom+1;}))throw Error('History controls must fit inside the status strip');
          const separator=getComputedStyle(list.querySelector('.email-group'));
          if(parseFloat(separator.borderBottomWidth)!==0)throw Error('Date groups must use spacing instead of divider lines');
          for(const selector of ['.topbar','.layout>.sidebar','.layout>.list-pane']){
            const style=getComputedStyle(document.querySelector(selector));
            if(style.display==='none'||style.visibility==='hidden')continue;
            if(style.boxShadow!=='none'||['Top','Right','Bottom','Left'].some(side=>parseFloat(style['border'+side+'Width'])>0))throw Error('Workspace regions must stay free of permanent rules: '+JSON.stringify({selector,width:innerWidth,mode:document.documentElement.dataset.theme,reward:document.documentElement.dataset.rewardTheme,shadow:style.boxShadow,borders:style.border}));
          }
          const results=[];
          for(const selector of ['.sender-name','.email-subject','.email-preview','.email-date','.group-title','.group-count','.mail-list-attachment','.email-meta .mail-priority']){
            const n=list.querySelector(selector),style=getComputedStyle(n);if(!n.getClientRects().length)continue;
            results.push({selector,ratio:Math.min(contrast(rgba(style.color),paper),contrast(rgba(style.color),selected))});
          }
          const avatar=list.querySelector('.mail-sender-avatar').cloneNode(true);list.append(avatar);
          const avatarBackgrounds=[];
          for(let tone=0;tone<6;tone++){
            avatar.dataset.avatarTone=String(tone);const style=getComputedStyle(avatar),fg=rgba(style.color),bg=over(rgba(style.backgroundColor),paper);
            results.push({selector:'avatar '+tone,ratio:contrast(fg,bg)});avatarBackgrounds.push(bg.join(','));
            const chroma=Math.max(...bg.slice(0,3))-Math.min(...bg.slice(0,3));
            if(reward==='theme_monochrome' && (chroma<8 || chroma>45))throw Error('Monochrome avatars need a muted color: '+JSON.stringify({tone,fg,bg}));
            if(reward==='theme_baowu' && [0,1,3].includes(tone) && !(fg[2]>fg[0]&&bg[2]>bg[0]))throw Error('Baowu identity marks must retain their main blue palette');
            if(reward!=='theme_monochrome' && [2,4].includes(tone) && !(bg[0]>bg[2]))throw Error('Warm accent avatars remain available in every theme');
          }
          avatar.remove();
          const host=document.createElement('div');host.innerHTML=renderEmailItem({...allEmails[0],score:90,verdict:'phishing',is_read:1});list.append(host);
          host.querySelector('.email-item').classList.add('selected');
          const selectedAvatar=host.querySelector('.mail-sender-avatar'),selectedStyle=getComputedStyle(selectedAvatar);
          results.push({selector:'selected avatar',ratio:contrast(rgba(selectedStyle.color),over(rgba(selectedStyle.backgroundColor),selected))});
          if(reward==='theme_monochrome'){
            const selectedFill=selectedStyle.backgroundColor;
            host.querySelector('.email-item').classList.remove('selected');
            if(selectedStyle.backgroundColor!==selectedFill)throw Error('Sender color must survive selection changes');
          }
          if(parseFloat(selectedStyle.borderRadius)>=parseFloat(selectedStyle.width)/2)throw Error('Sender marks should use the compact rounded-square identity shape');
          for(const n of [list.querySelector('.risk-badge.warn'),host.querySelector('.risk-badge.danger'),host.querySelector('.risk-alert-dot')]){
            const style=getComputedStyle(n),bg=over(rgba(style.backgroundColor),paper);
            results.push({selector:n.className,ratio:contrast(rgba(style.color),bg)});
          }
          const unread=list.querySelector('.unread .sender-name'),read=list.querySelector('.email-item:not(.unread) .sender-name');
          const readWeight=parseFloat(getComputedStyle(host.querySelector('.sender-name')).fontWeight),unreadWeight=unread?parseFloat(getComputedStyle(unread).fontWeight):0;
          host.remove();sample.remove();
          return {results,avatarTones:new Set(avatarBackgrounds).size,readWeight,unreadWeight};
        },{reward});
        assert(tones.results.every(item=>item.ratio>=4.5),JSON.stringify({reward,mode,language,width,density,tones}));
        assert.equal(tones.avatarTones,6,'Identity tones remain distinct within the chosen palette');
        if(tones.readWeight)assert(tones.unreadWeight>tones.readWeight,'Unread type remains stronger in every palette');
        if(width===1440&&language==='zh-CN'&&density==='comfortable') {
          const row=page.locator('#email-list .email-item').nth(2);
          await row.hover();
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const hover=await row.evaluate(n=>({bg:getComputedStyle(n).backgroundColor,hover:n.matches(':hover'),class:n.className}));
          assert(hover.bg!=='rgba(0, 0, 0, 0)',JSON.stringify({reward,mode,hover}));
          await row.focus();await page.keyboard.press('ArrowDown');
          assert(await page.locator('#email-list .email-item:focus-visible').evaluate(n=>{const s=getComputedStyle(n);return s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>=2;}),'Keyboard focus remains visible');
        }
      }
    }
    await auditMailCardEdges(page);
    simulatedReward='theme_monochrome';
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(async()=>{await mailaiPet.refresh();await selectEmail(1);});
    await page.locator('.sidebar-account.active .sidebar-account-avatar').waitFor();
    for(const mode of ['light','dark']){
      const details=await page.evaluate(mode=>{
        applyTheme(mode);
        const listAvatar=document.querySelector('#email-list .selected .mail-sender-avatar');
        const readerAvatar=document.querySelector('#reading-content .meta-avatar');
        const avatar=node=>({tone:node.dataset.avatarTone,fill:getComputedStyle(node).backgroundColor});
        const row=document.createElement('div');
        row.className='attachment';
        row.innerHTML=['sample.pdf','sample.docx','sample.xlsx'].map(name=>attachmentFileIcon({name})).join('');
        document.getElementById('reading-content').append(row);
        const fileColors=[...row.querySelectorAll('strong')].map(badge=>getComputedStyle(badge).backgroundColor);
        row.remove();
        return {
          list:avatar(listAvatar),reader:avatar(readerAvatar),fileColors,
          accounts:[...document.querySelectorAll('.sidebar-account-avatar')].map(avatar),
        };
      },mode);
      assert.deepEqual(details.list,details.reader,'The same sender uses the same color in the list and reader');
      assert(details.accounts.length>0);
      for(const {tone,fill} of details.accounts){
        assert.match(tone,/^[0-5]$/);
        const channels=fill.match(/\d+/g).slice(0,3).map(Number);
        const chroma=Math.max(...channels)-Math.min(...channels);
        assert(chroma>=8&&chroma<=45,`Account avatars use muted colors in ${mode} mode (${fill})`);
      }
      assert.deepEqual(details.fileColors,mode==='light'
        ? ['rgb(147, 73, 65)','rgb(71, 101, 140)','rgb(55, 105, 81)']
        : ['rgb(203, 146, 138)','rgb(149, 173, 206)','rgb(145, 184, 160)']);
    }
    await page.unroute('**/api/companion/growth');await page.evaluate(()=>mailaiPet.refresh());
    await page.setViewportSize({width:390,height:1000});
    const crowded=await page.evaluate(()=>{
      const list=document.getElementById('email-list'),host=document.createElement('div');
      host.innerHTML=renderEmailItem({...allEmails[0],from_name:'A very long sender name that must remain readable',counterpart_name:'',counterpart_addr:'',date:'2024-10-20T09:05:00',score:90,verdict:'phishing',is_favorite:1,is_starred:1,pending_action:'trash',attachments:[{name:'report.pdf'}]});
      list.append(host);
      const row=host.querySelector('.email-item'),bounds=row.getBoundingClientRect();
      const result={dateVisible:host.querySelector('.email-date').getBoundingClientRect().right<=bounds.right-5,riskVisible:host.querySelector('.risk-badge.danger').getBoundingClientRect().right<=bounds.right-5,senderWidth:host.querySelector('.sender-name').clientWidth};
      host.remove();return result;
    });
    assert(crowded.dateVisible&&crowded.riskVisible&&crowded.senderWidth>0,JSON.stringify(crowded));
    await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>{document.body.dataset.density='comfortable';delete document.documentElement.dataset.rewardTheme;applyTheme('light');setI18nLanguage('zh-CN');});
    await page.locator('.email-item').first().focus();await page.keyboard.press('ArrowDown');
    assert(await page.locator('.email-item').nth(1).evaluate(n=>n===document.activeElement),'Avatar layout preserves keyboard navigation');
    await page.keyboard.press(' ');assert(await page.locator('.email-item.bulk-selected').count()>0);await page.locator('#bulk-cancel').click();
    await page.locator('.email-item[data-id="1"]').click();
    await page.locator('#reading-content:not(.hidden)').waitFor();
    const detail=await page.evaluate(()=>api('/api/emails/1'));
    for(const language of ['zh-CN','en'])for(const subject of ['',null,undefined,' \t\n\u3000']) {
      const headings=await page.evaluate(async({detail,language,subject})=>{
        setI18nLanguage(language);const mail={...detail,subject,summary:' \n ',snippet:'Fallback snippet'};
        renderReadingPane(mail);
        const drawer=document.createElement('div');drawer.innerHTML=renderDigestEmailDetail({...mail});
        const summary=document.createElement('div');summary.innerHTML=mailSummaryToolbarButton(mail)+mailSummaryDisclosure(mail);
        const result={main:document.querySelector('#reading-content .reading-subject').textContent,drawer:drawer.querySelector('.reading-subject').textContent,placeholder:mailaiText('（无主题）'),preview:summary.querySelector('.summary-box').textContent.trim(),label:summary.querySelector('[data-i18n]').dataset.i18n,special:[]};
        const previous={mailbox:specialMailbox,id:selectedEmailId,detail:selectedEmailDetail};
        try {
          for(const kind of ['sent','drafts'])for(const remote of [false,true]){
            specialMailbox=kind;
            await selectSpecialMessage(99001,{...mail,id:99001,_remote:remote,remote_email_id:1,to_addr:'recipient@example.test',status:'sent',attachments:[],body_html:'',body_text:'Synthetic message'});
            result.special.push({kind,remote,title:document.querySelector('.special-mail-detail h1').textContent});
          }
        }finally{specialMailbox=previous.mailbox;selectedEmailId=previous.id;selectedEmailDetail=previous.detail;renderReadingPane(detail);syncSelectedEmailVisual(previous.id);}
        return result;
      },{detail,language,subject});
      assert.equal(headings.main,headings.placeholder);assert.equal(headings.drawer,headings.placeholder);assert.equal(headings.preview,'Fallback snippet');assert.equal(headings.label,'read.previewTitle');
      assert(headings.special.every(row=>row.title===headings.placeholder),'Local and server sent/draft details retain their empty-subject heading: '+JSON.stringify(headings));
    }
    await page.evaluate(detail=>{setI18nLanguage('zh-CN');renderReadingPane(detail);},detail);
    const selected = await page.evaluate(()=>selectedEmailId);
    await page.locator('#email-list .selection-glass-plate:not([hidden])').waitFor();
    const highlight=await page.locator('#email-list .selection-glass-plate').evaluate(n=>{const s=getComputedStyle(n);return {shadow:s.boxShadow,border:parseFloat(s.borderTopWidth),image:s.backgroundImage};});
    assert.deepEqual(highlight,{shadow:'none',border:0,image:'none'},'Mail selection must be a flat fill without a raised card frame');
    await setView('table');
    assert.equal(await page.evaluate(()=>selectedEmailId),selected,'View switches retain the open message');
    assert.equal(await page.locator('.mail-table-item').count(),12);
    const emptyTableSubjects=await page.evaluate(()=>['',null,undefined,' \t\n\u3000'].map(subject=>{
      const host=document.createElement('div');host.innerHTML=renderEmailItem({...allEmails[0],subject});
      return host.querySelector('.mail-table-subject>span').textContent;
    }));
    const emptyTablePlaceholder=await page.evaluate(()=>mailaiText('无主题'));
    assert(emptyTableSubjects.every(subject=>subject===emptyTablePlaceholder),'Table view also labels empty and whitespace-only subjects');
    assert.match(await page.locator('.mail-table-recipient').first().textContent(),/@example.test/);
    assert.equal(await page.locator('.mail-table-heading').count(),4);
    assert.equal(await page.locator('.mail-table-state,.mail-table-attachment,.table-warning').count(),0);
    await page.locator('[data-table-date-sort]').click();
    assert.equal(await page.locator('#list-sort').inputValue(),'date-asc');
    await page.locator('[data-table-date-sort]').click();
    assert.equal(await page.locator('#list-sort').inputValue(),'date-desc');
    await page.locator('.mail-table-item').first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('.mail-table-item').nth(1).evaluate(n=>n===document.activeElement),true);
    await page.keyboard.press(' ');
    assert.equal(await page.locator('.mail-table-item.bulk-selected').count(),2);
    await page.locator('#bulk-cancel').click();
    const beforeWidth=await page.locator('.mail-table-heading').nth(0).evaluate(n=>n.getBoundingClientRect().width);
    const handle=page.locator('[data-mail-column="0"]');
    assert.equal(await handle.getAttribute('aria-label'),'调整列宽 · 发件人');
    assert.match(await handle.getAttribute('title'),/拖动调整列宽/);
    const box=await handle.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+24,box.y+box.height/2,{steps:5}); await page.mouse.up();
    const afterWidth=await page.locator('.mail-table-heading').nth(0).evaluate(n=>n.getBoundingClientRect().width);
    assert(afterWidth>beforeWidth+15,'Dragging grows sender and shrinks recipient without horizontal overflow');
    await handle.focus(); await page.keyboard.press('ArrowLeft');
    const columns=await page.evaluate(()=>localStorage.getItem('mailai-mail-table-columns'));
    assert(columns,'Column sizes are persisted');
    await page.reload();
    await page.locator('#app-preloader').waitFor({state:'detached'});
    await page.locator('.mail-table-header').waitFor();
    assert.equal(await page.evaluate(()=>localStorage.getItem('mailai-mail-table-columns')),columns);
    assert.equal(await page.evaluate(()=>document.body.dataset.mailListView),'table');
    await page.locator('[data-mail-column="0"]').dblclick();
    await page.locator('[data-resizer="list"]').dblclick();
    // Pane resizing schedules a column fit through ResizeObserver and rAF.
    // Wait for its resulting geometry, including on a busy CI renderer.
    const fittedWidths=await page.waitForFunction(()=>{
      const widths=[...document.querySelectorAll('.mail-table-heading')].map(n=>n.getBoundingClientRect().width);
      return widths.length===4&&widths[2]>widths[0]&&widths[2]>widths[1] ? widths : false;
    });
    // Retain the geometry that passed. A subsequent responsive render may
    // temporarily hide these nodes between separate browser calls.
    const defaults=await fittedWidths.jsonValue();
    await fittedWidths.dispose();
    assert(defaults[2]>defaults[0]&&defaults[2]>defaults[1],`The subject gets most of the default column space: ${JSON.stringify(defaults)}`);
    fs.mkdirSync('output/mail-list-view',{recursive:true});
    for (const width of [1440,1024,900,768,390]) {
      await page.setViewportSize({width,height:1000});
      for (const scale of [1,1.25]) for (const language of ['zh-CN','en']) {
        await page.evaluate(({language,scale})=>{setI18nLanguage(language);document.body.style.zoom=scale;document.documentElement.style.setProperty('--fz',scale);},{language,scale});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        for (const theme of ['', 'theme_monochrome','theme_baowu']) for (const mode of ['light','dark']) {
          await page.evaluate(({mode,theme})=>{applyTheme(mode);theme?document.documentElement.dataset.rewardTheme=theme:delete document.documentElement.dataset.rewardTheme;},{mode,theme});
          const geometry=await page.evaluate(()=>{
            const header=document.querySelector('.mail-table-header'),row=document.querySelector('.mail-table-item');
            const h=[...header.children].map(n=>n.getBoundingClientRect().left),r=[...row.children].slice(0,4).map(n=>n.getBoundingClientRect().left);
            const list=document.querySelector('.list-pane').getBoundingClientRect(),read=document.querySelector('.reading-pane').getBoundingClientRect();
            const clippedHeadings=[...header.querySelectorAll('.mail-table-heading > span,.mail-table-heading button > span:first-child')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.textContent);
            return {overflowing:[...document.querySelectorAll(".topbar,.global-actions,.nav-action,.reading-pane,.assistant-panel")].filter(n=>n.getClientRects().length&&n.getBoundingClientRect().right>innerWidth+1).map(n=>({id:n.id,cls:n.className,right:n.getBoundingClientRect().right})),clippedHeadings,aligned:h.every((x,i)=>Math.abs(x-r[i])<2),overflow:document.documentElement.scrollWidth>innerWidth+1,listRight:list.right,readingLeft:read.left,readingWidth:read.width,listOverflow:document.querySelector('#email-list').scrollWidth>document.querySelector('#email-list').clientWidth+1};
          });
          assert(geometry.aligned&&!geometry.overflow&&!geometry.listOverflow&&!geometry.clippedHeadings.length,JSON.stringify({width,mode,language,theme,scale,geometry}));
          if(width>1024)assert(geometry.readingLeft>=geometry.listRight-1,JSON.stringify(geometry));
          else assert.equal(geometry.readingWidth,0,'The idle reader does not take list space');
          if(!theme&&scale===1&&[1440,900].includes(width)&&language==='zh-CN')await page.screenshot({path:`output/mail-list-view/${mode}-${width}-${process.env.MAILAI_BROWSER||'chromium'}.png`});
        }
      }
    }
    await page.setViewportSize({width:390,height:1000});
    await page.evaluate(()=>setI18nLanguage('zh-CN'));
    const compact=page.locator('.mail-table-item').first();
    assert.match(await compact.locator('.mail-table-date-short').innerText(),/^\d{2}:\d{2}$/);
    assert.match(await compact.locator('.mail-table-date').getAttribute('title'),/^\d{4}-\d{2}-\d{2} /);
    assert.equal((await compact.locator('.mail-table-recipient-short').innerText()).includes('@'),false);
    assert.match(await compact.locator('.mail-table-recipient').getAttribute('title'),/@example\.test/);
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>{setI18nLanguage('zh-CN');applyTheme('light');delete document.documentElement.dataset.rewardTheme;document.body.style.zoom=1;document.documentElement.style.setProperty('--fz',1);showSystemView('preferences');});
    await page.locator('.mail-list-view-settings').screenshot({path:`output/mail-list-view/settings-${process.env.MAILAI_BROWSER||'chromium'}.png`});
    await page.locator('#btn-close-system').click();
    await setView('cards');
    assert.equal(await page.locator('.mail-table-header').count(),0);
    assert(await page.locator('.email-subject').count()>0);
    await page.route('**/api/companion/growth',mockTheme);
    // Sample actual hover paint in both views while a different message stays selected.
    for (const view of ['cards','table']) {
      await setView(view);
      const rows=page.locator('#email-list .email-item');
      await rows.first().click();
      await page.locator('#email-list .email-item.selected').waitFor();
      const hover=rows.nth(1);
      for (const reward of ['', 'theme_monochrome','theme_baowu']) for (const mode of ['light','dark']) {
        simulatedReward=reward;
        await page.evaluate(async mode=>{applyTheme(mode);await mailaiPet.refresh();},mode);
        await hover.hover();
        const paint=await hover.evaluate(async row=>{
          await Promise.allSettled(row.getAnimations().map(animation=>animation.finished));
          const list=row.closest('#email-list');
          const ctx=document.createElement('canvas').getContext('2d');
          const luminance=color=>{
            ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
            return [...ctx.getImageData(0,0,1,1).data].slice(0,3).reduce((total,channel,index)=>{
              const value=channel/255;
              return total+[.2126,.7152,.0722][index]*(value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
            },.05);
          };
          const ratio=(a,b)=>Math.max(a,b)/Math.min(a,b);
          const paper=luminance(getComputedStyle(list).backgroundColor);
          const hoverFill=luminance(getComputedStyle(row).backgroundColor);
          const selected=list.querySelector('.email-item.selected');
          const plate=list.querySelector('.selection-glass-plate');
          const selectionFill=luminance(getComputedStyle(plate?.getClientRects().length?plate:selected).backgroundColor);
          const detail=row.querySelector('.email-date,.mail-table-date');
          const detailInk=luminance(getComputedStyle(detail).color);
          return {
            surface:ratio(hoverFill,paper), selection:ratio(hoverFill,selectionFill), text:ratio(hoverFill,detailInk),
            fill:getComputedStyle(row).backgroundColor, row:row.className,
          };
        });
        assert(paint.surface>=1.12 && paint.selection>=1.035 && paint.text>=4.5,
          JSON.stringify({view,reward,mode,paint}));
      }
    }
    await page.mouse.move(2,2);
    await setView('cards');
    await page.locator('[data-account-action="unified"]').click();
    await page.waitForFunction(()=>unifiedMailbox && allEmails[0]?._account_id && !document.querySelector('.list-pane[aria-busy="true"]'));
    const owners = await page.evaluate(()=>[activeMailAccount().id,_systemConfig.accounts.find(a=>!a.active).id]);
    const rowFor = owner => page.locator(`#email-list .email-item[data-id="3"][data-account-id="${owner}"]`);
    await rowFor(owners[0]).click();
    await page.waitForFunction(owner=>selectedEmailAccountId===owner && selectedEmailDetail?.id===3,owners[0]);
    let releaseActivation;
    const activation = new Promise(resolve=>{releaseActivation=resolve;});
    await page.route('**/api/system/mail/preferred', async route=>{await activation;await route.continue();});
    try {
      const other = rowFor(owners[1]);
      await other.click();
      assert.equal(await other.getAttribute('aria-current'),'true','Cross-account feedback precedes activation');
      const continuity = await page.evaluate(()=>{
        const list = document.getElementById('email-list');
        const target = list.querySelector('.email-item.selected');
        const plate = list.querySelector('.selection-glass-plate');
        const mail = allEmails.find(item=>String(item.id)===target.dataset.id && item._account_id===target.dataset.accountId);
        const savedRead = mail.is_read;
        mail.is_read = 1;
        applyFilters({silent:true,paged:true});
        const becameRead = target.dataset.readState==='read' && !target.querySelector('.unread-marker');
        mail.is_read = 0;
        applyFilters({silent:true,paged:true});
        const stable = target===list.querySelector('.email-item.selected') && target.dataset.readState==='unread' && !!target.querySelector('.unread-marker');
        mail.is_read = savedRead;
        const summary = mail.summary;
        mail.summary = 'Updated fixture preview';
        applyFilters({silent:true,paged:true});
        const row = list.querySelector('.email-item.selected');
        mail.summary = summary;
        applyFilters({silent:true,paged:true});
        return {owner:row?.dataset.accountId, id:row?.dataset.id, becameRead, stable, refreshed:row!==target,
          samePlate:!!plate && plate===list.querySelector('.selection-glass-plate')};
      });
      assert.deepEqual(continuity,{owner:owners[1], id:'3', becameRead:true, stable:true, refreshed:true, samePlate:true});
      // Reverse the selection with the keyboard while the first activation is still pending.
      await rowFor(owners[0]).focus();
      await page.keyboard.press('Enter');
      assert.equal(await rowFor(owners[0]).getAttribute('aria-current'),'true');
    } finally {releaseActivation();}
    await page.waitForFunction(owner=>!pendingUnifiedRead && activeMailAccount().id===owner &&
      selectedEmailDetail?.id===3 && selectedEmailAccountId===owner,owners[0]);
    await require('./helpers/inbox-insights.cjs')(page);
    assert.deepEqual(errors,[]);
    console.log('PASS mail views: sender identity, safe avatars, concise dates, compact attachments, 72 card layouts with theme contrast, settings, shared selection/reading, sorting, keyboard, reload and 120 table layouts, and hover in all six palettes');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
