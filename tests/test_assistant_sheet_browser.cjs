// Start tests/workspace_preview.py with MAILAI_FIXTURE_PORT=19896. Synthetic accounts only.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const p=await browser.newPage({viewport:{width:1440,height:930},reducedMotion:'reduce'});
      const errors=[],writes=[];
      p.on('pageerror',e=>errors.push(e.message));
      p.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/assistant/follow/'))writes.push(r.url());});
      await p.addInitScript(()=>localStorage.setItem('mailai.onboarding.v2',JSON.stringify({deferred:true,mailboxDone:true,aiDone:true})));
      await p.goto(process.env.MAILAI_FIXTURE_URL||'http://127.0.0.1:19896');
      await p.locator('#app-preloader').waitFor({state:'detached'});
      await p.evaluate(async()=>{
        const account=_systemConfig.accounts.find(a=>a.user==='work@example.test');
        if(!account)throw Error('Missing isolated fixture');
        await openAccountMailbox(account.id,'inbox');
        _systemConfig.model={..._systemConfig.model,available:true,verified:true};
        openAssistant();
        await askAssistant('帮我起草一封催办邮件',[1]);
      });
      const button=p.locator('.tool-launch').last(),dialog=p.locator('dialog.tool-sheet').last();
      await button.click();
      await dialog.locator('textarea').fill('Saved in view');
      await p.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert(await button.evaluate(n=>document.activeElement===n));
      await button.click();
      assert.equal(await dialog.locator('textarea').inputValue(),'Saved in view');
      await dialog.locator('.tool-bar button').click();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(writes,[]);
      assert.equal(await button.getAttribute('data-settled'),null);
      assert.equal(await p.locator('.turn-flow').last().getAttribute('data-state'),'proposal');
      assert.deepEqual(errors,[]);
      console.log('PASS',engine.name(),'sheet focus, edits and dismissal');
    } finally {await browser.close();}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
