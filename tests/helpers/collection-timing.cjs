/* Exercise the actual confirmation form in the current notice context.
 * Never submit a task, including when a date needs manual confirmation. */
const assert=require('node:assert/strict');

module.exports=async function collectionTiming(page){
  const input=page.locator('#assistant-input'),dialog=page.locator('#agent-tasks');
  const [thu,fri]=await page.evaluate(()=>{
    const d=new Date();
    d.setHours(12,0,0,0);
    d.setDate(d.getDate()+10-(d.getDay()+6)%7);
    const iso=()=>new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
    const thursday=iso();
    d.setDate(d.getDate()+1);
    return [thursday,iso()];
  });
  const check=async (q,deadline,due,unclear=false)=>{
    await input.fill(q);
    await input.press('Enter');
    await dialog.locator('form.watch-delegation').waitFor();
    assert.equal(await dialog.locator('[name=deadline]').inputValue(),deadline,q);
    assert.equal(await dialog.locator('[name=due]').inputValue(),due,q);
    if(unclear){
      assert.equal(await dialog.locator('.watch-overview').count(),0,q);
      assert(await dialog.locator('[name=due]').isVisible(),q);
      assert.match(await dialog.locator('label:has([name=due])').innerText(),/手动设置|manually/i,q);
    }else await dialog.locator('.watch-overview').waitFor();
    await dialog.locator('[data-watch=close]').click();
  };
  await check('下周五前收齐交付安排和验收清单并在下周四上午十点提醒我',fri+'T17:00',thu+'T10:00');
  await check('收齐合同，下周四上午十点提醒我下周五下午四点半截止',fri+'T16:30',thu+'T10:00');
  await check('下周五下午四点半前收齐合同并提醒我下周四上午十点',fri+'T16:30',thu+'T10:00');
  await check('Collect contracts by next Friday and remind me next Thursday at 10 AM',fri+'T17:00',thu+'T10:00');
  await check('Collect contracts and remind me at 10 AM on next Thursday before next Friday at 3:15 PM',fri+'T15:15',thu+'T10:00');
  await check('Collect contracts by '+fri+' 13:20 and remind me on '+thu,fri+'T13:20',thu+'T17:00');
  await check('收齐合同，提醒时间为下周四上午十点，截止时间为下周五',fri+'T17:00',thu+'T10:00');
  await check('下周五前收齐合同',fri+'T17:00',fri+'T17:00');
  await check('下周五前收齐合同并提醒我',fri+'T17:00','',true);
  await check('下周五上午前收齐合同','','',true);
  await check('下周五前收齐合同并在下周三或下周四提醒我','','',true);
  await check('Collect contracts by next Friday and remind me next Thursday at 25:00',fri+'T17:00','',true);
};
