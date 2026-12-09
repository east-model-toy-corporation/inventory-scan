const {test,expect,begin,itemRow} = require('./browser-fixture');

test('a faint Code128 label with a dark surround is counted from the camera',async ({page,server}) => {
  await page.goto(server.appUrl+'/?engine=zxing&debug=1');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await expect(page.locator('#camera-debug')).toContainText(/enhance \d+ \/ [1-9]\d* 成功/);
  await page.getByRole('button',{name:'彙總',exact:true}).click();
  await expect(itemRow(page,'20260307022-SMP')).toBeVisible();
});

test('the dark faint label is missed with both retry paths disabled',async ({page,server}) => {
  await page.goto(server.appUrl+'/?engine=zxing&faintRetry=0&quietRepair=0&cameraStats=1');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.cameraStats.attempts.detail)).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => InventoryApp.getState().lines)).toHaveLength(0);
});
