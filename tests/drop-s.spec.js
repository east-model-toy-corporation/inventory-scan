const {test,expect,open,begin,scan} = require('./browser-fixture');

const dropS = dialog => dialog.getByRole('button',{name:/^不加S計入/});
const lines = page => page.evaluate(() => InventoryApp.getState().lines);

test.beforeEach(async ({page,server}) => {
  await open(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'master.csv',mimeType:'text/csv',
    buffer:Buffer.from([
      '條碼,品名,帳面',
      '12345,商品甲,3',
      'ABC-1,商品乙,2',
      'MULTI-SMP,去S後的樣品,1',
      'MULTI-B,去S後的B版,1',
      'MULTIS-SMP,樣品,1',
      'MULTIS-B,B版,1',
      'PICK,選擇商品,1',
      'PICKS-SMP,選擇樣品,1',
      'PICKS-D,選擇展示品,1',
      'DIRECT,去S商品,1',
      'DIRECTS,含S商品,1',
      'UNNAMED,,1'
    ].join('\n'))});
  await expect(page.locator('#master-count')).toHaveText('已載入 12 筆');
  await begin(page);
});

test('dropping S or -S counts the master product only after confirmation',async ({page}) => {
  await page.locator('#qty').fill('4');
  await page.locator('#barcode').fill('ABC-1-S');
  await page.locator('#barcode').press('Enter');
  const dialog = page.getByRole('dialog',{name:'主檔查無此商品'});
  await expect(dropS(dialog)).toBeVisible();
  expect(await lines(page)).toEqual([]);
  await dropS(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#last-scan')).toContainText('商品乙');
  await expect(page.locator('#last-scan')).toContainText('原始條碼 ABC-1-S → ABC-1');
  expect(await lines(page)).toEqual([
    expect.objectContaining({barcode:'ABC-1',name:'商品乙',scannedBarcode:'ABC-1-S',qty:4})
  ]);

  await scan(page,'12345S','camera',2);
  await expect(dropS(dialog)).toBeVisible();
  await dropS(dialog).click();
  await expect(page.locator('#last-scan')).toContainText('商品甲');
  await expect(page.locator('#last-scan')).toContainText('原始條碼 12345S → 12345');
  expect(await lines(page)).toContainEqual(
    expect.objectContaining({barcode:'12345',name:'商品甲',scannedBarcode:'12345S',qty:2})
  );

  await scan(page,'ZZZ9S');
  await expect(dialog).toBeVisible();
  await expect(dropS(dialog)).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'直接計入',exact:true})).toBeVisible();
});

test('the variant picker offers dropping S when the base is in the master',async ({page}) => {
  await scan(page,'PICKS','camera',2);
  const dialog = page.getByRole('dialog',{name:'選擇主檔商品'});
  await expect(dialog.getByRole('button',{name:/選擇樣品/})).toBeVisible();
  await expect(dropS(dialog)).toBeVisible();
  expect(await lines(page)).toEqual([]);
  await dropS(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#last-scan')).toContainText('選擇商品');
  await expect(page.locator('#last-scan')).toContainText('原始條碼 PICKS → PICK');
  expect(await lines(page)).toEqual([
    expect.objectContaining({barcode:'PICK',name:'選擇商品',scannedBarcode:'PICKS',qty:2})
  ]);

  await scan(page,'MULTIS');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button',{name:/^樣品/})).toBeVisible();
  await expect(dialog.getByRole('button',{name:/^B版/})).toBeVisible();
  await expect(dropS(dialog)).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'直接計入原條碼'})).toBeVisible();
});

test('cancelling a drop-S offer leaves both buttons hidden on scans without a target',async ({page}) => {
  const unknownButton = page.locator('#drop-s-unknown');
  const variantButton = page.locator('#drop-s-variant');

  await scan(page,'12345S');
  await expect(unknownButton).toHaveText('不加S計入：商品甲 ／ 12345');
  await expect(unknownButton).toBeVisible();
  await page.locator('#cancel-unknown').click();

  await scan(page,'MULTIS');
  await expect(page.getByRole('dialog',{name:'選擇主檔商品'})).toBeVisible();
  await expect(unknownButton).toHaveAttribute('hidden','');
  await expect(variantButton).toHaveAttribute('hidden','');
  await page.locator('#cancel-variant').click();

  await scan(page,'PICKS');
  await expect(variantButton).toBeVisible();
  await page.locator('#cancel-variant').click();

  await scan(page,'ZZZ9S');
  await expect(page.getByRole('dialog',{name:'主檔查無此商品'})).toBeVisible();
  await expect(unknownButton).toHaveAttribute('hidden','');
  await expect(variantButton).toHaveAttribute('hidden','');
  await page.locator('#cancel-unknown').click();

  await scan(page,'UNNAMEDS');
  await expect(unknownButton).toBeVisible();
  await expect(unknownButton).toHaveText('不加S計入：UNNAMED');
});

test('an S-ending master barcode still counts directly',async ({page}) => {
  await scan(page,'DIRECTS');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#last-scan')).toContainText('含S商品');
  expect(await lines(page)).toEqual([
    expect.objectContaining({barcode:'DIRECTS',name:'含S商品',qty:1})
  ]);
});
