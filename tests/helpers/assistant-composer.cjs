const assert=require('node:assert/strict');

// Measure in one frame so a panel reflow cannot mix different zoom levels.
module.exports=async function checkComposer(page,{long=false}={}) {
  const layout=await page.locator('#assistant-form').evaluate(form=>{
    const input=form.querySelector('#assistant-input');
    const rect=selector=>form.querySelector(selector).getBoundingClientRect().toJSON();
    return {
      form:form.getBoundingClientRect().toJSON(),input:rect('#assistant-input'),
      image:rect('#assistant-add-image'),tools:rect('.run-context'),send:rect('#assistant-send'),
      scrollable:input.scrollHeight>input.clientHeight&&['auto','scroll'].includes(getComputedStyle(input).overflowY),
      viewport:[innerWidth,innerHeight]
    };
  });
  const {form,input,image,tools,send,viewport:[width,height]}=layout;
  const details=JSON.stringify(layout);
  assert(input.width>=form.width-2 && input.width<=form.width+2,details);
  if(long)assert(layout.scrollable,details);
  for(const button of [image,tools,send]){
    assert(button.width>=20 && button.height>=20 && button.top>=input.bottom-1,details);
    assert(button.left>=0 && button.right<=width+1 && button.bottom<=height+1,details);
    assert(Math.abs(button.y+button.height/2-send.y-send.height/2)<=2,details);
  }
  assert(image.right<=tools.left+1 && tools.right<=send.left+1,details);
  assert(Math.abs(image.left-input.left)<=3 && Math.abs(send.right-input.right)<=3,details);
};
