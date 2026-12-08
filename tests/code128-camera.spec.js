const {test,expect,begin,itemRow} = require('./browser-fixture');

test('the detail band counts a fine Code128 label that the full crop misses',async ({page,server}) => {
  const barcode = '20260308009-SMP';
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  // Observe ZXing on the live scanner crops so both attempts use the same fixture.
  await page.evaluate(() => {
    window.cameraAttempts = [];
    const reader = window.ZXing.MultiFormatReader.prototype;
    const decode = reader.decodeWithState;
    reader.decodeWithState = function (bitmap) {
      if (window.cameraAttempts.some(attempt => attempt.width === 1920)) return decode.call(this,bitmap);
      const attempt = {width:bitmap.getWidth(),text:null};
      window.cameraAttempts.push(attempt);
      const result = decode.call(this,bitmap);
      attempt.text = result.getText();
      return result;
    };
  });
  await page.getByRole('button',{name:'開啟鏡頭'}).click();
  await expect.poll(() => page.evaluate(() => window.cameraAttempts)).toEqual(expect.arrayContaining([
    {width:720,text:null},
    {width:1920,text:barcode}
  ]));
  expect(await page.evaluate(() => window.cameraAttempts[0])).toEqual({width:720,text:null});
  await page.getByRole('button',{name:'彙總',exact:true}).click();
  await expect(itemRow(page,barcode)).toBeVisible();
});
