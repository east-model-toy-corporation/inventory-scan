const {test,expect,begin,itemRow} = require('./browser-fixture');

const barcode = '20260307022-SMP';

async function openCamera(page,server,query) {
  await page.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => getUserMedia({
      ...constraints,video:{...constraints.video,resizeMode:{exact:'none'}}
    });
  });
  await page.goto(server.appUrl+'/?engine=zxing&'+query);
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
}

test('ZXing repairs the dark label quiet zone and reports it in debug mode',async ({page,server}) => {
  await openCamera(page,server,'debug=1');
  const debug = page.locator('#camera-debug');
  await expect(debug).toContainText('ZXing');
  await expect(debug).toHaveText(/靜區修復 \d+ 次 \/ [1-9]\d* 成功/);
  await page.getByRole('button',{name:'彙總',exact:true}).click();
  await expect(itemRow(page,barcode)).toBeVisible();
  await expect(debug).toHaveText('off');
});

test('ZXing misses the dark label for three seconds with quiet repair disabled',async ({page,server}) => {
  await openCamera(page,server,'quietRepair=0&cameraStats=1');
  await expect(page.locator('#camera-debug')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.cameraStats.attempts.full)).toBeGreaterThan(0);
  await page.waitForTimeout(3000);
  const result = await page.evaluate(barcode => ({
    enhanced:window.cameraStats.attempts.enhanced,
    counted:window.InventoryApp.getState().lines.some(item => item.barcode === barcode)
  }),barcode);
  expect(result.enhanced).toBeGreaterThan(0);
  expect(result.counted).toBe(false);
});
