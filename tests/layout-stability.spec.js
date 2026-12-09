const {test,expect,begin,configure,scan} = require('./browser-fixture');
const {assertVideoCoversPreview} = require('./preview-fill');

const ean = '4904810049586';
const longName = '限量版合金模型汽車附展示底座及替換零件'.repeat(7);
const selectors = ['#camera-panel','#preview','#video','#manual-panel','#scan-note',
  '.app-header','.tabs','#camera','#flip','#queue','#scan-form button','#manual-toggle'];

function rects(page) {
  return page.evaluate(selectors => {
    const card = document.querySelector('#last-scan').hidden ? '#scan-placeholder' : '#last-scan';
    return [...selectors,card].map(selector => {
      const {top,left,width,height} = document.querySelector(selector).getBoundingClientRect();
      return {top,left,width,height};
    });
  },selectors);
}

function stable(actual,baseline) {
  for (const [index,rect] of actual.entries()) {
    for (const property of ['top','left','width','height']) {
      expect(Math.abs(rect[property]-baseline[index][property]),(selectors[index] || 'card')+' '+property)
        .toBeLessThanOrEqual(1);
    }
  }
}

async function setup(page,server) {
  const upload = await fetch(server.apiUrl,{method:'POST',body:JSON.stringify({action:'uploadAliases',key:'test-key',
    password:'test-admin',rows:[{alias:'ALIAS',sku:'SHORT',name:'別名商品'}]})});
  expect((await upload.json()).ok).toBe(true);
  await page.goto(server.appUrl+'/?engine=zxing&enhanceAfter=300&cameraStats=1&debug=1');
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
    buffer:Buffer.from(`條碼,品名,帳面數量\n${ean},一般商品,5\nSHORT,別名商品,3\nDROP,不加S商品,2\nLONG,${longName},7`)});
  await expect(page.locator('#master-count')).toHaveText('已載入 4 筆');
  await begin(page);
  await page.getByRole('button',{name:'設定',exact:true}).click();
  await expect(page.locator('#alias-status')).toContainText('已上傳 1 筆');
  await page.getByRole('button',{name:'刷讀',exact:true}).click();
}

test('scan cards, actions and chrome stay in place across scan states and tabs',async ({page,server}) => {
  await setup(page,server);
  const baseline = await rects(page);
  expect(await scan(page,ean)).toBe(true);
  stable(await rects(page),baseline);
  const alias = await page.evaluate(() => {
    const first = InventoryApp.handleScan('ALIAS','camera',1);
    const duplicate = InventoryApp.handleScan('ALIAS','camera',1);
    return Promise.all([first,duplicate]);
  });
  expect(alias).toEqual([true,false]);
  await expect(page.locator('#last-scan')).toContainText('原始條碼 ALIAS → SHORT');
  await expect(page.locator('#scan-note')).toHaveText('重複略過');
  stable(await rects(page),baseline);
  expect(await scan(page,'UNKNOWN')).toBe(false);
  await expect(page.getByRole('dialog',{name:'主檔查無此商品'})).toBeVisible();
  stable(await rects(page),baseline);
  await page.locator('#cancel-unknown').evaluate(button => button.click());
  stable(await rects(page),baseline);
  expect(await scan(page,'DROPS')).toBe(false);
  await expect(page.locator('#drop-s-unknown')).toBeVisible();
  await page.locator('#drop-s-unknown').evaluate(button => button.click());
  await expect(page.locator('#last-scan')).toContainText('原始條碼 DROPS → DROP');
  stable(await rects(page),baseline);
  await page.locator('#last-qty').evaluate(input => input.focus({preventScroll:true}));
  stable(await rects(page),baseline);
  await page.locator('#confirm-qty').evaluate(button => button.click());
  for (const tab of ['彙總','設定']) {
    await page.getByRole('button',{name:tab,exact:true}).click();
    await page.getByRole('button',{name:'刷讀',exact:true}).click();
    stable(await rects(page),baseline);
  }
  expect(await scan(page,'LONG')).toBe(true);
  await expect(page.locator('#last-details h3')).toHaveText(longName);
  stable(await rects(page),baseline);
});

test('compact camera geometry is stable during enhancement, preview checks and tab return',async ({page,server},testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-camera','Requires the camera fixture');
  await page.goto(server.appUrl+'/?engine=zxing&enhanceAfter=300&cameraStats=1&debug=1');
  await begin(page);
  await page.evaluate(() => {
    ZXing.MultiFormatReader.prototype.decodeWithState = () => { throw new ZXing.NotFoundException(); };
  });
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await assertVideoCoversPreview(page);
  const baseline = await rects(page);
  const debug = page.locator('#camera-debug');
  await expect(debug).toHaveCSS('position','fixed');
  await expect(debug).toHaveCSS('pointer-events','none');
  await expect(debug).toContainText('standard');
  const overlay = await debug.boundingBox();
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(250);
    stable(await rects(page),baseline);
  }
  expect(await page.evaluate(() => window.cameraStats.attempts.enhanced)).toBeGreaterThan(0);
  const updatedOverlay = await debug.boundingBox();
  expect(updatedOverlay).toEqual(overlay);
  for (const tab of ['設定','彙總']) {
    await page.getByRole('button',{name:tab,exact:true}).click();
    await page.getByRole('button',{name:'刷讀',exact:true}).click();
    await assertVideoCoversPreview(page);
    stable(await rects(page),baseline);
  }
});
