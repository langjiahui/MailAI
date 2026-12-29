// Run only against tests/workspace_preview.py, never a real mailbox server.
// NODE_PATH=<playwright node_modules> node tests/prepublish_browser.cjs
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

(async () => {
  const browser = await chromium.launch({headless: true, ...(process.env.CI ? {} : {channel:'chrome'})});
  const page = await browser.newPage({viewport:{width:1440,height:1000}, reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  const errors = [], checks = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = name => page.screenshot({path:path.join(__dirname,'../build',`release-${name}.png`)});
  const count = n => page.waitForFunction(n => document.querySelectorAll('#email-list .email-item').length === n, n);
  const pass = text => {checks.push(text);console.log('PASS', text);};
  try {
    await page.goto(process.env.MAILAI_TEST_URL||'http://127.0.0.1:18795/');
    await count(24);
    const config = await page.evaluate(() => api('/api/system/config'));
    assert.ok(config.accounts.every(a => a.user.endsWith('@example.test')), 'Only the isolated fixture may be tested');
    const sidebarAccounts = page.locator('[data-sidebar-account]');
    const sidebarOrder = () => sidebarAccounts.evaluateAll(rows => rows.map(row => row.dataset.sidebarAccount));
    const order = await sidebarOrder();
    const account = sidebarAccounts.first();
    await account.locator('.account-menu summary').click();
    assert.equal(await account.locator('[data-account-move="up"]').count(), 0);
    await account.getByRole('button', {name:'下移邮箱',exact:true}).click();
    assert.deepEqual(await sidebarOrder(), [...order].reverse());
    assert(await sidebarAccounts.last().locator('.account-menu summary').evaluate(el => el === document.activeElement));
    assert.equal(await page.locator('#account-mailbox-nav > :first-child').getAttribute('data-account-action'), 'unified');
    await page.reload();
    await count(24);
    assert.deepEqual(await sidebarOrder(), [...order].reverse());
    const moved = sidebarAccounts.last();
    await moved.locator('.account-menu summary').click();
    assert.equal(await moved.locator('[data-account-move="down"]').count(), 0);
    await moved.getByRole('button', {name:'上移邮箱',exact:true}).click();
    assert.deepEqual(await sidebarOrder(), order);
    pass('左侧邮箱可上下移动，刷新后保留顺序');
    const historyControls = await page.evaluate(() => {
      const footer = document.getElementById('list-footer').getBoundingClientRect();
      const actions = document.querySelector('.fetch-actions').getBoundingClientRect();
      const pane = document.querySelector('.list-pane').getBoundingClientRect();
      const fetchAll = document.getElementById('btn-fetch-all');
      const allBox = fetchAll.getBoundingClientRect();
      const hint = document.getElementById('fetch-hint').getBoundingClientRect();
      return {
        footerHeight: footer.height,
        paneWidth: pane.width,
        actionsWidth: actions.width,
        hintBeforeActions: hint.right <= actions.left,
        allWidth: allBox.width,
        moreName: document.getElementById('btn-fetch-more').getAttribute('aria-label'),
        allName: fetchAll.getAttribute('aria-label'),
      };
    });
    assert.ok(historyControls.hintBeforeActions, 'Loaded count should lead the quiet footer actions');
    assert.ok(historyControls.moreName && historyControls.allName, 'History actions need accessible names');
    assert.ok(historyControls.footerHeight <= 44, 'Quiet history controls consume too much list height');
    assert.ok(historyControls.actionsWidth <= 160, 'Quiet history actions are too wide');
    assert.ok(historyControls.allWidth <= 76, 'All-history action is too visually prominent');
    assert.match(await page.locator('#fetch-hint').innerText(), /已载入/);
    assert.match(await page.locator('#btn-fetch-more').innerText(), /继续载入/);
    assert.match(await page.locator('#btn-fetch-all').innerText(), /全部拉取/);
    await page.locator('#btn-fetch-all').click();
    assert.equal(await page.locator('#fetch-all-confirm').isVisible(), true);
    assert.match(await page.locator('#fetch-all-confirm').innerText(), /最早的邮件/);
    await page.locator('[data-close-history-sync][data-dialog-close]').click();
    assert.equal(await page.locator('#fetch-all-confirm').isVisible(), false);
    pass('历史载入状态与轻量操作同排，主次清晰且具备可访问名称');
    await shot('home');
    await page.locator('#email-list .email-item').first().click();
    await page.locator('#reading-content .body-section').waitFor();
    await page.waitForFunction(() => document.querySelector('#email-list .email-item')?.dataset.readState === 'read');
    pass('统一收件箱打开邮件并更新已读');

    const folders = page.locator('.sidebar-account-folders');
    await folders.first().locator('[data-account-action="sent"]').click();
    await page.waitForSelector('#email-list .outgoing-mail');
    assert.equal(await page.locator('#email-list .unread').count(),0);
    await page.locator('#email-list .email-item').first().click();
    await page.waitForFunction(() => document.querySelector('#reading-content').textContent.includes('项目交付时间确认'));
    await folders.nth(1).locator('[data-account-action="drafts"]').click();
    await count(0);
    assert.ok(!(await page.locator('#reading-content').innerText()).includes('项目交付时间确认'));
    pass('跨账号已发送/草稿切换，阅读区清空且已发送无未读样式');

    await page.locator('[data-account-action="unified"]').click(); await count(24);
    await page.locator('#btn-filter-panel').click();
    await page.locator('label[for="filter-attachments"]').click(); await count(2);
    await page.locator('#filter-priority [data-value="低"]').click(); await count(0);
    await page.locator('#btn-reset-filter').click(); await count(24);
    pass('附件/重要程度组合筛选及无结果重置');

    await page.locator('#btn-preferences').click();
    for (const tab of ['preferences','account','maintenance','guide']) {
      await page.locator(`[data-system-tab="${tab}"]`).click();
      await page.waitForTimeout(200);
    assert.ok(await page.locator(`[data-system-panel="${tab}"]`).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1),`${tab} page horizontal overflow`);
      await shot(`settings-${tab}`);
    }
    pass('设置四个分页可用，页面没有横向溢出');
    await page.locator('#btn-close-system').click();

    await page.locator('#email-list .email-item[data-id="1"]').first().click();
    assert.equal(await page.locator('[data-assistant-attachments],[data-file-analyze]').count(),0);
    await page.evaluate(()=>assistantAttachments.open(1));
    await page.locator('#attachment-picker-list input:not(:disabled)').first().check();
    await page.waitForFunction(() => !document.getElementById('attachment-picker-add').disabled);
    await page.locator('#attachment-picker-preview summary').click();
    await page.waitForFunction(()=>document.querySelector('#attachment-picker-preview pre')?.textContent.includes('项目组'));
    assert.ok((await page.locator('#attachment-picker-preview').innerText()).includes('项目组'));
    assert.equal(await page.locator('#attachment-picker-list input:disabled').count(),1);
    assert.equal(await page.locator('.attachment-picker-item', {hasText:'旧版资料.xls'}).locator('input').isEnabled(),true);
    await shot('attachment-preview');
    await page.route('**/api/assistant/ask-stream',route=>route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'meta',conversation_id:901})+'\n'+JSON.stringify({type:'delta',content:'项目交付安排已核对。'})+'\n'+JSON.stringify({type:'done'})+'\n'}));
    await page.locator('#attachment-picker-add').click();
    await page.locator('#assistant-attachment-stage').waitFor();
    await page.locator('#assistant-new').click();
    assert.equal(await page.locator('#assistant-attachment-stage').isVisible(),false);
    await page.locator('#assistant-close').click();
    await page.unroute('**/api/assistant/ask-stream');
    pass('邮件附件本地提取、XLS 支持、危险旧格式禁选、加入对话及清除');

    await page.locator('#btn-compose').click();
    await page.locator('[data-contact-target="compose-to"]').click();
    await page.locator('#contact-picker-footer').waitFor();
    const picker=page.locator('#compose-modal > #contact-center .contact-center-card');
    const pickColleague=picker.locator('[data-contact-pick="colleague@example.test"]');
    await pickColleague.waitFor();
    const draftBox=await page.locator('#compose-modal > .compose-card').boundingBox();
    assert.ok(draftBox && draftBox.x+draftBox.width<=(await picker.boundingBox()).x+1,'通讯录应在写信区右侧');
    await shot('contact-picker');
    await pickColleague.click();
    assert.equal(await pickColleague.getAttribute('aria-pressed'),'true');
    assert.ok((await page.locator('#compose-to').inputValue()).includes('colleague@example.test'));
    await page.locator('#compose-subject').fill('发布验收草稿');
    assert.ok(await picker.isVisible(),'写信和选人可以同时操作');
    await page.locator('#btn-apply-contacts').click();
    assert.ok((await page.locator('#compose-to').inputValue()).includes('colleague@example.test'));
    assert.equal(await page.locator('#compose-subject').inputValue(),'发布验收草稿');
    await page.locator('#compose-message').fill('您好，项目排期已确认，谢谢。');
    await page.locator('#compose-subject').press('Control+s');
    await page.waitForTimeout(400);
    pass('通讯录选择入口与草稿保存');
    let releasePreflight, seenPreflight;
    const barrier = new Promise(resolve=>{releasePreflight=resolve;});
    const requested = new Promise(resolve=>{seenPreflight=resolve;});
    const preflightRoute = async route => {
      const data = route.request().postDataJSON(); seenPreflight(); await barrier;
      await route.fulfill({contentType:'application/json',body:JSON.stringify({issues:[],recipients:{to_addr:data.to_addr,cc_addr:'',bcc_addr:''}})});
    };
    await page.route('**/api/mail/preflight',preflightRoute);
    await page.locator('#btn-send-mail').click(); await requested;
    await page.locator('#compose-to').fill('updated@example.test');
    releasePreflight();
    await page.waitForFunction(() => !document.getElementById('btn-send-mail').disabled);
    assert.equal(await page.locator('#compose-to').inputValue(),'updated@example.test','Old preflight overwrote the new recipient');
    assert.equal((await page.evaluate(() => api('/api/mail/outbox'))).length,0,'Stale preflight queued mail');
    await page.unroute('**/api/mail/preflight',preflightRoute);
    pass('延迟安全检查不能覆盖修改后的收件人或自动发送');
    // A genuinely dangerous finding still opens a single confirmation step.
    await page.locator('#compose-to').fill('colleague@example.test');
    const dangerRoute = route => {
      const data = route.request().postDataJSON();
      return route.fulfill({contentType:'application/json',body:JSON.stringify({issues:[{level:'danger',code:'MISSING_ATTACHMENT',message:'正文提到了附件，但尚未添加附件',reason:'建议添加附件后再发送。',source:'本地检查'}],recipients:{to_addr:data.to_addr,cc_addr:'',bcc_addr:''}})});
    };
    await page.route('**/api/mail/preflight',dangerRoute);
    await page.locator('#btn-send-mail').click();
    await page.locator('[data-preflight-send]').waitFor();
    assert.equal(await page.locator('#compose-preflight-ack').count(),0);
    await page.locator('[data-preflight-edit]').last().click();
    await page.unroute('**/api/mail/preflight',dangerRoute);
    // Routine external mail goes straight to the outbox and can be undone.
    await page.locator('#btn-send-mail').click();
    await page.getByRole('button',{name:'撤销发送',exact:true}).click();
    await page.waitForFunction(async () => (await api('/api/mail/outbox')).some(row=>row.status==='canceled'));
    pass('发送前检查、保存入队与撤销发送闭环');

    await page.locator('#btn-compose').click();
    await page.locator('#compose-to').fill('colleague@example.test');
    await page.locator('#compose-subject').fill('短暂发送提示');
    await page.locator('#compose-message').fill('你好，这是一封测试邮件。');
    await page.locator('#btn-send-mail').click();
    await page.getByRole('button',{name:'撤销发送',exact:true}).waitFor();
    // The notice intentionally pauses dismissal while hovered.
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.getElementById('workspace-notice').classList.contains('hidden'), null, {timeout:8000});
    assert.equal(await page.locator('#toast').evaluate(el => el.classList.contains('hidden')),true,'Queued send should not show a duplicate success toast');
    pass('可撤销发送提示自动收起且没有重复提示');

    await page.locator('#assistant-orb').click();
    await page.locator('#assistant-input').fill(('请核对附件中的负责人、截止时间和差异。\n').repeat(16));
    const dimensions = await page.locator('#assistant-input').evaluate(el => ({h:el.clientHeight, scroll:el.scrollHeight, overflow:getComputedStyle(el).overflowY}));
    assert.ok(dimensions.h <= 130 && dimensions.scroll > dimensions.h && dimensions.overflow === 'auto');
    await page.evaluate(() => appendAssistantMessage('assistant','| 对比维度 | 邮件正文 | 附件说明 | 差异说明 |\n|---|---|---|---|\n| 参会人员 | 张三 李四 | 张三 李四 王五 | 附件多一人，需要核实名单 |\n| 时间 | 09:30 | 11:38 | 相差一小时 |'));
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.assistant-table-wrap table').count(),1);
    const send = await page.locator('#assistant-send').boundingBox();
    assert.ok(Math.abs(send.width-send.height)<2,'Send button distorted');
    await shot('assistant-table');
    await page.route('**/api/assistant/ask-stream', route => route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'测试连接暂不可用'})}));
    await page.locator('#assistant-input').fill('请总结近期重要邮件');
    await page.locator('#assistant-send').click();
    await page.locator('.turn-retry').waitFor({state:'visible'});
    await page.locator('#assistant-new').click();
    assert.equal(await page.locator('.turn-retry').count(),0);
    assert.equal(await page.locator('#assistant-retry').isVisible(),false);
    assert.equal(await page.locator('#assistant-stop').isVisible(),false);
    assert.equal(await page.locator('#assistant-send').isDisabled(),false);
    assert.equal(await page.locator('#mail-assistant.state-thinking').count(),0);
    pass('小邮表格、长输入、发送按钮比例及失败后新建会话复位');
    for(const width of [1280,1024,760]) {
      await page.setViewportSize({width,height:900});await page.waitForTimeout(250);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth+1),`Overflow at ${width}`);
      if (width <= 1024) {
        const compactHeader = await page.evaluate(() => ({
          height: document.querySelector('.topbar').getBoundingClientRect().height,
          searchDisplay: getComputedStyle(document.querySelector('.global-search')).display,
          wrapped: getComputedStyle(document.querySelector('.topbar')).flexWrap,
          controlsFit: [...document.querySelectorAll('.topbar button')].every(button => {
            const r = button.getBoundingClientRect();
            const header = document.querySelector('.topbar').getBoundingClientRect();
            return !r.width || (r.left >= 0 && r.right <= innerWidth + 1 && r.top >= header.top - 1 && r.bottom <= header.bottom + 1);
          }),
        }));
        assert.ok(compactHeader.height <= (width <= 760 ? 110 : 66), `Topbar is too tall at ${width}`);
        assert.equal(compactHeader.searchDisplay, 'flex', `Search should remain available at ${width}`);
        assert(compactHeader.controlsFit, `Header controls must fit at ${width}`);
        assert.equal(await page.locator('#btn-compose').isVisible(), true);
        assert.equal(compactHeader.wrapped, width <= 760 ? 'wrap' : 'nowrap', `Topbar should use the responsive layout at ${width}`);
      }
      await shot(`responsive-${width}`);
    }
    pass('1280/1024/760 三档布局无页面横向溢出');
    assert.deepEqual(errors,[]);
    pass('浏览器无未处理 JavaScript 异常');
  } catch (error) {
    await shot('failed-step');
    console.error('UI state:', await page.locator('#compose-preflight').innerText(), await page.locator('#toast').innerText());
    throw error;
  } finally {
    fs.writeFileSync(path.join(__dirname,'../build/prepublish-browser-results.json'), JSON.stringify({checks,errors},null,2));
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
