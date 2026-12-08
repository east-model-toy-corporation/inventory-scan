const fs = require('node:fs/promises');
const XLSX = require('xlsx');
const {test,expect,open,configure,begin,scan,noPreflight} = require('./browser-fixture');

const settings = page => page.getByRole('button',{name:'設定',exact:true}).click();
const uploadButton = page => page.getByRole('button',{name:'上傳條碼對照表',exact:true});
const aliasStatus = page => page.locator('#alias-status');
const state = page => page.evaluate(() => InventoryApp.getState());

test('manual input counts mixed-case barcodes with letters and hyphens',async ({page,server}) => {
  await open(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'master.csv',mimeType:'text/csv',
    buffer:Buffer.from('條碼,品名,帳面\n806334B,商品甲,3\n260918-2S,商品乙,4')});
  await expect(page.locator('#master-count')).toHaveText('已載入 2 筆');
  await begin(page);

  const barcode = page.locator('#barcode');
  await expect(barcode).toHaveAttribute('type','text');
  await expect(barcode).toHaveAttribute('inputmode','text');
  await expect(barcode).toHaveAttribute('autocapitalize','characters');
  await expect(barcode).toHaveAttribute('autocorrect','off');
  await expect(barcode).toHaveAttribute('spellcheck','false');

  for (const [raw,canonical,name] of [['806334b','806334B','商品甲'],['260918-2s','260918-2S','商品乙']]) {
    await barcode.fill(raw);
    await barcode.press('Enter');
    await expect(page.locator('#last-scan')).toContainText(name);
    expect((await state(page)).lines).toContainEqual(
      expect.objectContaining({barcode:canonical,scannedBarcode:raw,qty:1})
    );
  }
});

test('admin uploads aliases and scanning records the resolved SKU and original barcode',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await settings(page);
  await expect(aliasStatus(page)).toHaveText('尚未上傳');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['說明']]),'說明');
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    ['對照表'],['SKU','條碼','條碼2','商品名稱','狀態'],
    ['000001','000900','000901','對照商品甲','N'],['INTERNAL','000902','','對照商品丙','Y']
  ]),'Products');
  await page.locator('#alias-file').setInputFiles({
    name:'aliases.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})
  });
  await uploadButton(page).click();
  const dialog = page.getByRole('dialog',{name:'上傳條碼對照表'});
  const password = dialog.getByLabel('管理密碼');
  const submit = dialog.getByRole('button',{name:'確定'});
  await password.fill('wrong');
  await submit.click();
  await expect(dialog.getByRole('status')).toHaveText('管理密碼錯誤');
  await expect(password).toHaveValue('');
  await password.fill('test-admin');
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(aliasStatus(page)).toContainText('已上傳 3 筆 · 最後更新');

  await page.getByRole('button',{name:'設定開始'}).click();
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'master.csv',mimeType:'text/csv',
    buffer:Buffer.from('條碼,品名,帳面\n000001,商品甲,3\n000901,商品乙,4\n000900-SMP,樣品,1')});
  await expect(page.locator('#master-count')).toHaveText('已載入 3 筆');
  await begin(page);

  const card = page.locator('#last-scan');
  const barcode = page.locator('#barcode');
  await barcode.fill('000900');
  await barcode.press('Enter');
  await expect(card).toContainText('商品甲');
  await expect(card).toContainText('原始條碼 000900 → 000001');
  await expect(card).not.toContainText('帳面');
  await scan(page,'000901');
  await expect(card).toContainText('商品乙');
  await expect(card.locator('#last-details p')).toHaveText('000901');
  await scan(page,'000902');
  const unknown = page.getByRole('dialog',{name:'主檔查無此商品'});
  await expect(unknown).toContainText('條碼 000902 ／ 對應貨號 INTERNAL ／ 品名 對照商品丙 ／ 數量 1');
  await expect(unknown.getByRole('button',{name:'用品名搜尋'})).toBeVisible();
  await unknown.getByRole('button',{name:'直接計入'}).click();
  await expect(card).toContainText('INTERNAL');
  expect((await state(page)).lines).toEqual(expect.arrayContaining([
    expect.objectContaining({barcode:'000001',scannedBarcode:'000900',qty:1}),
    expect.objectContaining({barcode:'000901',qty:1}),
    expect.objectContaining({barcode:'INTERNAL',name:'對照商品丙',scannedBarcode:'000902',qty:1})
  ]));
  await expect(page.locator('#queue')).toHaveText('待上傳 0 筆');

  await page.getByRole('button',{name:'彙總',exact:true}).click();
  const row = page.locator('#item-table tbody tr').filter({hasText:'INTERNAL'});
  await expect(row.locator('td')).toHaveText(['INTERNAL','對照商品丙','1','主檔查無']);
  await page.getByRole('button',{name:'匯出 CSV',exact:true}).click();
  const exportDialog = page.getByRole('dialog',{name:'匯出盤點結果'});
  await exportDialog.getByLabel('CSV 內容').selectOption('明細');
  await exportDialog.getByLabel('管理密碼').fill('test-admin');
  const download = page.waitForEvent('download');
  await exportDialog.getByRole('button',{name:'確定'}).click();
  const csv = await fs.readFile(await (await download).path(),'utf8');
  expect(csv.split('\r\n')[0]).toMatch(/,原始條碼$/);
  expect(csv).toMatch(/,000001,商品甲,1,000900/);
  await noPreflight(server);
});

test('a device fetches aliases for no-master scans and uses its cache offline',async ({page,context,server}) => {
  const response = await fetch(server.apiUrl,{
    method:'POST',body:JSON.stringify({action:'uploadAliases',key:'test-key',password:'test-admin',
      rows:[{alias:'000903',sku:'000099',name:'離線商品'}]})
  });
  expect((await response.json()).ok).toBe(true);
  await open(page,server);
  await configure(page,server);
  await begin(page);
  await settings(page);
  await expect(aliasStatus(page)).toContainText('已上傳 1 筆');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await uploadButton(page).click();
  await expect(page.locator('#toast')).toContainText('離線時無法上傳條碼對照表');
  await page.reload();
  await expect(page.locator('#scan')).toBeVisible();
  expect(await scan(page,'000903')).toBe(true);
  await expect(page.locator('#last-scan')).toContainText('原始條碼 000903 → 000099');
  expect((await state(page)).lines).toEqual([
    expect.objectContaining({barcode:'000099',name:'離線商品',scannedBarcode:'000903',qty:1})
  ]);
});
