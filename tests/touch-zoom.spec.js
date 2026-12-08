const {test,expect,open,begin,scan} = require('./browser-fixture');

test('mobile viewport and form controls prevent zoom on taps and focus',async ({page,server}) => {
  await open(page,server);
  const viewport = page.locator('meta[name="viewport"]');
  for (const setting of ['maximum-scale=1','user-scalable=no','viewport-fit=cover']) {
    await expect(viewport).toHaveAttribute('content',new RegExp(setting));
  }
  await expect(page.locator('body')).toHaveCSS('touch-action','manipulation');
  await expect(page.getByRole('button',{name:'開始盤點'})).toHaveCSS('touch-action','manipulation');

  // All four tabs and the dialogs are mounted even when hidden.
  const undersized = () => page.locator('input,select,textarea').evaluateAll(controls =>
    controls.filter(control => parseFloat(getComputedStyle(control).fontSize) < 16)
      .map(control => control.id || control.name));
  expect(await undersized()).toEqual([]);
  await begin(page);
  await scan(page,'ABC');
  await expect(page.locator('#last-qty')).toBeVisible();
  expect(await undersized()).toEqual([]);
});

test('rapid quantity taps each count and tabs still respond',async ({page,server}) => {
  await open(page,server);
  await begin(page);
  await scan(page,'ABC');
  const qty = page.locator('#last-qty');
  await expect(qty).toHaveValue('1');
  const plus = page.getByRole('button',{name:'增加一件',exact:true});
  await plus.scrollIntoViewIfNeeded();
  const {x,y,width,height} = await plus.boundingBox();
  for (let tap = 0; tap < 5; tap++) {
    await page.touchscreen.tap(x+width/2,y+height/2);
    if (tap < 4) await new Promise(resolve => setTimeout(resolve,50));
  }
  await expect(qty).toHaveValue('6');
  await page.getByRole('button',{name:'彙總',exact:true}).tap();
  await expect(page.locator('#summary')).toBeVisible();
});

test('the touchend guard cancels nearby repeats and leaves field taps alone',async ({page,server}) => {
  await open(page,server);
  await begin(page);
  await scan(page,'ABC');
  const result = await page.evaluate(() => {
    const heading = document.querySelector('#scan h2');
    const field = document.querySelector('#last-qty');
    const button = document.querySelector('[data-adjust="1"]');
    const tap = (target,x) => {
      const touch = {identifier:1,clientX:x,clientY:20};
      target.dispatchEvent(Object.assign(new Event('touchstart',{bubbles:true}),{touches:[touch]}));
      return target.dispatchEvent(Object.assign(new Event('touchend',{bubbles:true,cancelable:true}),{
        touches:[],changedTouches:[touch]
      }));
    };
    return [tap(heading,10),tap(heading,12),tap(field,12),tap(field,12),tap(button,12),tap(button,12)];
  });
  expect(result).toEqual([true,false,true,true,true,false]);
  await expect(page.locator('#last-qty')).toHaveValue('2');
});
