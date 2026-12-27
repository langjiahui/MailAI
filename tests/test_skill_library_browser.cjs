// Only use workspace_preview.py. Never connect to a real account.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const {selectDirectory}=require('./helpers/directory-input.cjs');
(async()=>{
  const engine=process.env.MAILAI_BROWSER==='webkit'?webkit:chromium;
  const browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:1320,height:940},reducedMotion:'reduce'});
    const errors=[];
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(new URL(r.url()).pathname==='/api/mail/send')errors.push('unexpected send');});
    await page.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
    await page.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:19742/');
    await page.locator('#app-preloader').waitFor({state:'hidden'});
    await page.locator('#email-list .email-item').first().waitFor();
    await page.evaluate(async user=>{
      const account=_systemConfig.accounts.find(a=>a.user===user);
      await openAccountMailbox(account.id,'inbox');openAssistant();
    },engine===webkit?'personal@example.test':'work@example.test');
    const d=page.locator('#skill-library');
    const click=key=>d.locator('[data-skill='+key+']').first().click();
    const tab=page.locator('#assistant-skills'),chatTab=page.locator('[data-secretary-view=chat]');
    const input=page.locator('#assistant-input');
    const waitList=()=>d.locator('[data-skill=import-menu]').waitFor();
    async function checkPrimaryButtons(...actions){
      const host=actions.includes('download')?page.locator('#test-weekly'):d;
      const samples=await host.evaluate((panel,actions)=>{
        const root=document.documentElement,original=[root.dataset.theme,root.dataset.rewardTheme];
        function setTheme(mode,reward){
          root.dataset.theme=mode;
          if(reward)root.dataset.rewardTheme=reward;else delete root.dataset.rewardTheme;
        }
        const samples=[];
        try{
          for(const reward of ['theme_baowu','theme_monochrome','']){
            for(const mode of ['light','dark']){
              setTheme(mode,reward);
              for(const action of actions){
                const button=panel.querySelector('[data-skill='+action+']');
                const style=getComputedStyle(button);
                samples.push({reward,mode,action,ink:style.color,fill:style.backgroundColor});
              }
            }
          }
        }finally{setTheme(...original);}
        return samples;
      },actions);
      function luminance(rgb){
        const [r,g,b]=rgb.match(/\d+/g).map(n=>{const v=n/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
        return .2126*r+.7152*g+.0722*b;
      }
      for(const sample of samples){
        const {ink,fill}=sample;
        assert.match(fill,/^rgb\(/,JSON.stringify(sample));
        const a=luminance(ink),b=luminance(fill);
        assert((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,JSON.stringify(sample));
      }
    }
    const jsonFile=spec=>({name:'mailai.skill.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(spec))});
    const remove=async()=>{await click('menu');await click('remove');await click('confirm');await waitList();};
    async function choose(file,action='import'){
      if(action==='zip'||action==='import'||action==='folder')await click('import-menu');
      const ready=page.waitForEvent('filechooser');
      await click(action);
      const chooser=await ready;
      if(action==='folder'||action==='update-folder')await selectDirectory(engine,chooser,file);
      else await chooser.setFiles(file);
    }
    async function upload(file,action){
      await choose(file,action);
      await d.locator('[data-skill=install]').waitFor();
      await checkPrimaryButtons('install');
      assert.equal(await d.locator('img').count(),0);
      await click('install');
      await d.locator('[data-skill=manage]').first().waitFor();
    }
    await page.locator('#assistant-overflow').click();await page.locator('#assistant-skills').click();
    await waitList();
    assert.equal(await tab.getAttribute('aria-pressed'),'true');
    assert.equal(await d.evaluate(n=>n.tagName),'SECTION');
    assert.equal(await input.isVisible(),false);
    await d.locator('.skill-empty').waitFor();
    await checkPrimaryButtons('import-menu');
    await click('import-menu');
    assert.deepEqual(await d.locator('#skill-import-options button:visible').allTextContents(),['直接导入 ZIP','从文件导入','从 GitHub 导入','从文件夹导入']);
    await page.keyboard.press('Escape');
    assert.equal(await d.locator('[data-skill=import-menu]:focus').getAttribute('aria-expanded'),'false');
    assert.equal(await d.locator('#skill-import-options').isVisible(),false);
    await click('import-menu');await click('github');
    await d.locator('input[type=url]').fill('https://localhost/private');
    await click('fetch');await d.locator('[role=alert]').waitFor();
    assert.match(await d.locator('[role=alert]').innerText(),/GitHub/);
    await click('home');await waitList();
    await page.locator('#assistant-overflow').click();await chatTab.click();
    await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('帮我对比上周的供应商报价');});
    await page.waitForFunction(()=>document.querySelector('#assistant-messages').textContent.includes('供应商报价对比'));
    await page.locator('#assistant-overflow').click();await tab.click();await d.locator('.skill-empty').waitFor();
    assert.doesNotMatch(await d.innerText(),/模板|推荐|添加技能/);
    const getStats=d.locator('[data-skill=get][data-value=email-analytics]');
    assert.equal(await d.locator('[data-skill=get]').count(),7);
    await d.locator('[data-skill=inspect][data-value=email-analytics]').click();
    await checkPrimaryButtons('get');
    assert.match(await d.locator('.skill-origin a').first().getAttribute('href'),/^https:\/\/github.com\/microsoft\/work-iq\/blob\/[0-9a-f]{40}\//);
    assert.match(await d.innerText(),/不读正文/);
    await click('discover');
    const beforeInstall=await page.locator('#assistant-messages .user').count();
    await getStats.click();
    await d.locator('.skill-notice').waitFor();
    assert.equal(await page.locator('#assistant-messages .user').count(),beforeInstall);
    await click('talk');
    assert.match(await input.inputValue(),/谁给我发的邮件最多/);
    await input.press('Enter');
    await page.waitForFunction(()=>!assistantController&&document.querySelector('#assistant-messages').textContent.includes('共收到'));
    await page.locator('#assistant-overflow').click();await tab.click();await waitList();
    assert.equal(await d.locator('.skill-curated').count(),0);
    await click('toggle');await d.locator('[role=switch][aria-checked=false]').waitFor();
    await page.locator('#assistant-overflow').click();await chatTab.click();
    await page.evaluate(()=>askAssistant('推荐几个好用的技能？'));
    await d.locator('.skill-curated').first().waitFor();
    assert.equal(await getStats.count(),0);
    assert.equal(await d.locator('.skill-installed').innerText(),'已停用');
    await click('home');await waitList();
    await remove();await d.locator('.skill-empty').waitFor();
    assert.equal(await d.locator('[data-skill=get]').count(),7);
    const fs=require('node:fs'),path=require('node:path');
    const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mail-skill-'));
    try{
      fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: inbox-check\ntitle: 合同核对\ndescription: 整理合同信息\n---\n输出合同明细表。');
      fs.mkdirSync(path.join(folder,'references'));
      fs.writeFileSync(path.join(folder,'references','columns.md'),'需列出合同主题。');
      await upload(folder,'folder');
      await click('manage');
      assert.match(await d.innerText(),/配套资料/);
      await click('watch');
      const scheduled=page.locator('#agent-tasks');
      await scheduled.locator('.watch-plan').waitFor();
      assert.equal(await scheduled.locator('[name=mode]').inputValue(),'ai');
      assert.equal(await scheduled.locator('[name=keyword]').evaluate(n=>n.required),true);
      assert.match(await scheduled.locator('.watch-plan').innerText(),/不执行脚本/);
      await scheduled.locator('[data-watch=close]').click();
      await page.locator('#assistant-overflow').click();await chatTab.click();
      await page.evaluate(async()=>{
        resetAssistantConversation();
        Object.assign(_systemConfig.model,{available:true,verified:true});
        await askAssistant('用「合同核对」做表格');
      });
      const report=page.locator('#assistant-messages .skill-chat').filter({has:page.locator('.skill-table')}).last();
      await report.waitFor();
      assert.match(await report.innerText(),/采购合同/);
      await page.evaluate(()=>loadAssistantConversation(assistantConversationId));
      await report.waitFor();
      assert.match(await page.locator('#assistant-messages .assistant-harness-summary').last().innerText(),/合同核对/);
      const ready=page.waitForEvent('download');
      await report.getByText('Excel',{exact:true}).click();
      assert.match((await ready).suggestedFilename(),/\.xlsx$/);
      // A native WebView may silently block blob downloads. Exercise its
      // save bridge without requiring the separately distributed weekly zip.
      const runId='f'.repeat(32);
      const runPath='**/api/assistant/skills/runs/'+runId;
      await page.route(runPath,r=>r.fulfill({json:{id:runId,state:'ready',created:'2026-12-13T11:22:48',
        options:{week:'2026-12-07'},result:{},outputs:['pptx','xlsx'].map(role=>({role,filename:'周报.'+role}))}}));
      await page.route(runPath+'/pin',r=>r.fulfill({json:{ok:true}}));
      await page.route(runPath+'/unpin',r=>r.fulfill({json:{ok:true}}));
      const account=await page.evaluate(id=>{
        window.savedSkills=[];
        window.pywebview={api:{save_skill_output:async(...args)=>{
          savedSkills.push(args);
          if(args[3]==='xlsx')return {canceled:true};
          if(args[3]==='pdf')throw Error('disk full');
          return {ok:true};
        }}};
        const host=document.createElement('div');
        host.id='test-weekly';document.getElementById('assistant-messages').append(host);
        mailaiSkills.renderChat(host,{kind:'skill_chat',run_id:id});
        return activeMailAccount().id;
      },runId);
      const weekly=page.locator('#test-weekly [data-skill=download]');
      await weekly.first().waitFor();
      await checkPrimaryButtons('download');
      await page.locator('#test-weekly [data-skill=pin]').click();
      await page.locator('#test-weekly [data-skill=unpin]').click();
      await page.locator('#test-weekly [data-skill=pin]').waitFor();
      await weekly.first().click();
      await page.locator('#toast.success').getByText('文件已保存。').waitFor();
      await weekly.last().click();
      await page.locator('#toast').getByText('已取消。').waitFor();
      await report.getByText('PDF',{exact:true}).click();
      await page.locator('#toast.error').getByText(/文件未保存/).waitFor();
      assert(await report.getByText('PDF',{exact:true}).isEnabled());
      const saved=await page.evaluate(()=>{
        delete window.pywebview;document.getElementById('test-weekly').remove();
        return window.savedSkills;
      });
      assert.deepEqual(saved.slice(0,2),['pptx','xlsx'].map(ext=>[account,'runs',runId,ext]));
      assert.equal(saved.length,3);
      assert(Number.isInteger(saved[2][2])&&saved[2][2]>0);
      assert.deepEqual(saved[2],[account,'reports',saved[2][2],'pdf']);
      await page.unroute(runPath);
      await page.locator('#assistant-overflow').click();await tab.click();await waitList();
      const skillFile=path.join(folder,'SKILL.md');
      fs.writeFileSync(skillFile,fs.readFileSync(skillFile,'utf8').replace('name: inbox-check','name: inbox-check\nversion: 1.1.0'));
      await click('menu');
      await upload(folder,'update-folder');
      await click('manage');
      assert.match(await d.innerText(),/v1\.1\.0/);
      assert.match(await d.innerText(),/兼容性检查/);
      await click('home');await click('menu');await click('restore');
      await d.locator('[data-skill=install]').waitFor();
      assert.match(await d.innerText(),/v1\.1\.0 → v1\.0\.0/);
      await click('install');await waitList();
      await click('manage');
      assert.match(await d.innerText(),/v1\.0\.0/);
      await click('home');
      fs.mkdirSync(path.join(folder,'scripts'));
      fs.writeFileSync(path.join(folder,'scripts','local.py'),'print("local fixture complete")');
      const runtimeFile=path.join(folder,'mailai.runtime.json');
      const spec={protocol:1,model:'none',entrypoint:'scripts/local.py'};
      fs.writeFileSync(runtimeFile,JSON.stringify({...spec,python_modules:['unavailable_fixture_module']}));
      await click('menu');await choose(folder,'update-folder');
      await d.getByText(/依赖不完整/).waitFor();
      assert.equal(await d.locator('[data-skill=install]').count(),0);
      await click('home');await waitList();
      fs.writeFileSync(runtimeFile,JSON.stringify(spec));
      await click('menu');await choose(folder,'update-folder');
      await d.locator('[data-skill=install]').waitFor();
      assert.match(await d.innerText(),/新增要求或权限.*运行脚本/);
      await click('install');await waitList();
      assert.match(await d.innerText(),/本地脚本/);
      await click('manage');await click('talk');
      await input.press('Enter');
      const approval=page.locator('#assistant-messages .skill-approval-card').last();
      await approval.waitFor();
      assert.equal(await approval.locator('[data-approve=always]').count(),0);
      const approvalResponse=page.waitForResponse(r=>r.url().includes('/approvals/')&&r.url().endsWith('/approve'));
      await approval.locator('[data-approve=once]').click();
      assert.equal((await approvalResponse).status(),200);
      // Surface the runner's actual error instead of hiding it behind a text timeout.
      const status=approval.locator('.skill-approval-status');
      try{
        await status.waitFor({timeout:45000});
        assert.equal(await status.innerText(),'已运行完成');
        assert.match(await approval.innerText(),/local fixture complete/);
        await page.evaluate(()=>loadAssistantConversation(assistantConversationId));
        const restored=page.locator('.skill-approval-card').last();
        assert.equal(await restored.locator('.skill-approval-status').innerText(),'已运行完成');
        assert.equal(await restored.locator('[data-approve]').count(),0);
      }catch(error){
        await approval.screenshot({path:`build/skill-runtime-${engine.name()}-failure.png`});
        throw Error(`${engine.name()} skill approval state: ${JSON.stringify(await approval.innerText())}`,{cause:error});
      }
      await page.locator('#assistant-overflow').click();await tab.click();await waitList();await click('manage');
      await click('home');await waitList();await remove();await d.locator('.skill-empty').waitFor();
    }finally{fs.rmSync(folder,{recursive:true,force:true});}
    await upload({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: attachment-pdf-studio\nversion: 0.9.0\ndescription: 处理 PDF 附件\n---\n汇总 PDF 内容。')});
    await click('toggle');
    await d.locator('[role=switch][aria-checked=false]').waitFor();
    await click('discover');
    await click('curated-update');
    assert.match(await d.locator('.skill-note').last().innerText(),/v0\.9\.0 → v1\.0\.0/);
    assert.equal(await d.locator('[data-skill-allow-scripts]').isChecked(),false);
    await click('install');await waitList();
    await d.locator('[role=switch][aria-checked=false]').waitFor();
    await click('manage');
    assert.match(await d.innerText(),/v1\.0\.0/);
    assert.equal(await d.locator('[data-skill=toggle-scripts]').getAttribute('aria-checked'),'false');
    await click('home');await waitList();await remove();await d.locator('.skill-empty').waitFor();
    const drag=await page.evaluateHandle(()=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify({name:'quotes',title:'报价核对',base:'quotes',keyword:'报价'})],'mailai.skill.json'));
      return transfer;
    });
    await d.dispatchEvent('dragover',{dataTransfer:drag});
    await d.dispatchEvent('drop',{dataTransfer:drag});
    await click('install');await waitList();
    await click('menu');await page.keyboard.press('Escape');
    assert.equal(await d.locator('[data-skill=remove]').isVisible(),false);
    await click('menu');await click('remove');await click('home');await waitList();
    assert.equal(await d.locator('.skill-row').count(),1);
    await remove();
    await upload({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: test-plan\ntitle: 项目计划复盘\nbase: project\nkeyword: 项目周报\n---\n列出交付计划。<img src=x>')});
    const previousCount=await page.locator('#assistant-messages .user').count();
    await click('manage');await click('talk');
    assert.equal(await d.isVisible(),false);
    assert((await input.inputValue()).includes('项目计划复盘'));
    assert.equal(await page.locator('#assistant-messages .user').count(),previousCount);
    await page.locator('#skill-selection button').click();
    await input.fill('原有问题');
    const skillTrigger=page.locator('#assistant-skill-trigger');
    // Both mailbox and single-message conversations use the same Tools entry.
    assert(await skillTrigger.isHidden());
    await page.locator('#assistant-panel .run-context').click();
    await page.locator('.run-sheet [data-run=skills]').click();
    await page.locator('#skill-options').waitFor();
    assert.equal(await skillTrigger.getAttribute('aria-expanded'),'true');
    await page.locator('#skill-options [role=option]').first().click();
    assert.equal(await input.inputValue(),'原有问题');
    await page.locator('#skill-selection button').click();
    await input.fill('/test');
    await page.locator('#skill-options [role=option]').waitFor();
    await input.press('Enter');
    assert.equal(await input.inputValue(),'');
    assert((await page.locator('#skill-selection').innerText()).includes('项目计划复盘'));
    await input.fill('本周');
    const switchAccount=()=>page.evaluate(async()=>{
      await openAccountMailbox(_systemConfig.accounts.find(a=>!a.active).id,'inbox');
      openAssistant();
    });
    await switchAccount();
    assert.equal(await input.inputValue(),'');
    assert.equal(await page.locator('#skill-selection').isVisible(),false);
    await switchAccount();
    assert.equal(await input.inputValue(),'本周');
    assert(await page.locator('#skill-selection').isVisible());
    // Returning to a skill must not silently broaden a pinned mail to the entire mailbox.
    await page.locator('.assistant-draft-notice button').waitFor();
    assert.equal(await page.locator('#assistant-scope').inputValue(),'selected');
    await page.locator('.assistant-draft-notice button').click();
    assert.equal(await page.locator('#assistant-scope').inputValue(),'account');
    assert.equal(await input.inputValue(),'本周');
    assert(await page.locator('#skill-selection').isVisible());
    await input.press('Enter');
    await page.waitForFunction(()=>!assistantController&&document.querySelector('#assistant-messages').textContent.includes('本次分析'));
    assert.equal(await page.locator('#skill-selection').isVisible(),false);
    await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('我有哪些技能？');});
    const chat=page.locator('#assistant-messages .skill-chat');
    await chat.last().getByText('项目计划复盘').click();
    await chat.last().getByText('本周',{exact:true}).waitFor();
    await page.waitForFunction(()=>!assistantController);
    await page.evaluate(()=>askAssistant('本周'));
    await page.waitForFunction(()=>document.querySelector('#assistant-messages').textContent.includes('本次分析'));
    assert.equal(await d.isVisible(),false);
    await page.locator('#assistant-overflow').click();await page.locator('#assistant-skills').click();
    await click('toggle');
    await d.locator('[role=switch][aria-checked=false]').waitFor();
    await d.locator('[data-skill=manage]').waitFor();
    assert.equal(await d.locator('[data-skill=launch]').count(),0);
    await page.locator('#assistant-overflow').click();await chatTab.click();
    await input.fill('/test-plan');
    await page.locator('#skill-options [data-library]').waitFor();
    await input.press('Escape');
    await input.fill('');
    await page.locator('#assistant-overflow').click();await tab.click();await waitList();
    await click('menu');
    await choose(jsonFile({name:'other',keyword:'项目'}),'update');
    await d.locator('[role=alert]').getByText(/标识不匹配/).waitFor();
    await click('menu');
    await upload(jsonFile({name:'test-plan',title:'项目计划复盘',base:'project',keyword:'项目周报',version:'1.1.0',instructions:'整理计划'}),'update');
    await d.locator('[role=switch][aria-checked=false]').waitFor();
    await click('manage');
    assert.match(await d.innerText(),/1\.1\.0/);
    assert.doesNotMatch(await d.innerText(),/模板|新建持续任务|高级选项/);
    await click('toggle');
    await d.locator('[role=switch][aria-checked=true]').waitFor();
    await page.evaluate(()=>mailaiWatches.command('每周五帮我汇总一下项目周报'));
    assert.equal(await page.locator('#agent-tasks [name=binding]').inputValue(),'test-plan');
    assert.equal(await page.locator('#agent-tasks [name=keyword]').inputValue(),'项目周报');
    await page.locator('#agent-tasks [data-watch=close]').click();
    await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view=briefing]').click();
    await page.locator('[data-watch-open=new]').click();
    const w=page.locator('#agent-tasks');
    await w.locator('select[name=binding]').selectOption('test-plan');
    assert.equal(await w.locator('[name=keyword]').inputValue(),'项目周报');
    assert(await w.locator('select[name=skill]').isDisabled());
    await w.locator('input[name=start]').fill('2026-01-01');
    await w.locator('button[type=submit]').click();
    await w.locator('[data-watch=report]').click();
    await w.locator('.watch-report').waitFor();
    await w.locator('[data-watch=close]').click();
    await page.evaluate(()=>askAssistant('打开技能库'));
    await click('toggle');
    await d.locator('[data-skill=pauseLinked]').waitFor();
    await click('home');
    await d.locator('[role=switch][aria-checked=true]').waitFor();
    await click('toggle');await click('pauseLinked');
    await d.locator('[role=switch][aria-checked=false]').waitFor();
    await remove();
    await d.locator('.skill-empty').waitFor();
    await upload(jsonFile({name:'supplier',title:'供应商进度周汇总',keyword:'交期',base:'project',instructions:'列出尚未确认的交期。'}));
    await upload(jsonFile({name:'deadline',title:'交付时间核对',keyword:'交期',base:'project'}));
    await page.locator('#assistant-overflow').click();await chatTab.click();
    await page.evaluate(()=>mailaiWatches.command('每周一汇总交期'));
    assert.equal(await w.locator('[name=binding]').inputValue(),'');
    assert.match(await w.innerText(),/匹配到多个技能/);
    await w.locator('[data-watch=close]').click();
    await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('汇总上周的交期');});
    await chat.last().getByText('交付时间核对 · deadline').click();
    assert.equal(await input.inputValue(),'汇总上周的交期');
    assert.match(await page.locator('#skill-selection').innerText(),/交付时间核对/);
    await page.locator('#skill-selection button').click();
    await input.fill('');
    await page.locator('#assistant-overflow').click();await tab.click();await remove();
    if(process.env.MAILAI_SKILL_PACKAGE){
      if(process.env.MAILAI_SKILL_PREVIOUS){
        await upload(process.env.MAILAI_SKILL_PREVIOUS,'zip');
        await click('menu');
        await choose(process.env.MAILAI_SKILL_PACKAGE,'update');
        await d.locator('[data-skill=install]').waitFor();
        const versions=(await d.locator('.skill-note').last().innerText()).match(/v([\d.]+) → v([\d.]+)/);
        assert(versions&&versions[1]!==versions[2]);
        await click('install');
        const weekly=d.locator('[data-skill=manage][data-value=marketing-weekly-analysis]');
        await weekly.waitFor();
        assert((await weekly.innerText()).includes('v'+versions[2]));
        assert.equal(await d.locator('[data-skill=toggle][data-value=marketing-weekly-analysis]').getAttribute('aria-checked'),'true');
      }else await upload(process.env.MAILAI_SKILL_PACKAGE);
      await d.screenshot({path:'build/skill-list.png'});
      const weeklyLabel=await d.locator('[data-skill=manage][data-value=marketing-weekly-analysis]').innerText();
      const tiered=weeklyLabel.includes('v2.8.0')||process.env.MAILAI_TIERED_FIXTURE==='1';
      const staged=tiered||weeklyLabel.includes('v2.7.0');
      if(staged)assert.match(await d.innerText(),/本地分析 · 可选 AI/);
      await click('manage');
      assert.equal(await d.locator('[data-skill=launch],[data-skill=new]').count(),0);
      if(staged){
        assert.match(await d.innerText(),/本地生成文件，可选 AI 复核/);
        await click('toggle-review');
        await d.locator('[data-skill=toggle-review][aria-checked=true]').waitFor();
        await click('home');await waitList();
        assert.match(await d.innerText(),/AI 深度分析已开启/);
      }
      await page.locator('#assistant-overflow').click();await chatTab.click();
      await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('看看2026-11-30那周销售团队的周报交齐了没有，顺便帮我做个汇报材料');});
      await page.locator('#assistant-messages [data-skill=download][data-value=pptx]').waitFor({timeout:45000});
      await page.locator('#assistant-overflow').click();await tab.click();await click('manage');await click('records');await click('detail');
      await d.locator('[data-skill=download][data-value=pptx]').waitFor({timeout:30000});
      if(staged)assert.match(await d.innerText(),/已生成经营洞察/);
      if(tiered)assert.match(await d.innerText(),/快核 \d+，深核 \d+/);
      await d.screenshot({path:'build/skill-result.png'});
      for(const type of ['xlsx','pptx']){
        const dl=page.waitForEvent('download');
        await d.locator(`[data-skill=download][data-value=${type}]`).click();
        assert.equal(path.extname((await dl).suggestedFilename()),'.'+type);
      }
      await page.locator('#assistant-overflow').click();await chatTab.focus();await chatTab.click();
      await page.evaluate(async()=>{resetAssistantConversation();await askAssistant('请帮我生成 2026-11-30 的营销周报');});
      const deck=page.locator('#assistant-messages [data-skill=download][data-value=pptx]');
      await deck.waitFor({timeout:45000});
      assert.equal(await d.isVisible(),false);
      await page.evaluate(()=>loadAssistantConversation(assistantConversationId));
      await deck.waitFor();
      await page.locator('#assistant-messages .skill-add summary').click();
      if(staged)await page.locator('#assistant-messages .skill-add [name=ai_review]').uncheck();
      await page.locator('#assistant-messages .skill-add button[type=submit]').click();
      await deck.nth(1).waitFor({timeout:45000});
      await page.evaluate(()=>askAssistant('重点客户覆盖怎么样？'));
      await page.locator('#assistant-messages').screenshot({path:'build/skill-chat.png'});
      await page.evaluate(()=>askAssistant('每周五帮我汇总营销周报'));
      const plan=page.locator('#agent-tasks');
      assert.equal(await plan.locator('[name=binding]').inputValue(),'marketing-weekly-analysis');
      assert.equal(await plan.locator('[name=frequency]').inputValue(),'4');
      assert.equal(await plan.locator('[name=mode]').isVisible(),false);
      assert.match(await plan.locator('.watch-plan').innerText(),/Excel.*PPT/);
      await plan.locator('[data-watch=close]').click();
      assert((await page.locator('#assistant-messages .bot').last().innerText()).includes('未核验服务器'));
      // The conversation hides the tabs while scrolling down. Focusing a tab reveals them.
      await page.locator('#assistant-overflow').click();await tab.focus();await tab.click();
    }
    await waitList();
    await page.evaluate(()=>document.dispatchEvent(new Event('pointerdown')));
    await page.locator('#assistant-overflow').click();await page.locator('[data-secretary-view=briefing]').click();
    assert.equal(await d.isVisible(),false);
    await page.locator('#assistant-overflow').click();await tab.click();await waitList();
    await page.setViewportSize({width:390,height:830});
    await click('manage');
    assert(await d.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    await click('home');
    await click('menu');
    assert(await d.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    await click('remove');await click('confirm');await waitList();
    await choose(jsonFile({name:'invalid'}));
    await d.locator('[role=alert]').waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS',engine.name(),'Skill preview, import, enable, task, analysis, drag, update, mismatch, preserved switch, narrow layout, removal');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
