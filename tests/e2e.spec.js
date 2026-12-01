const fs = require('node:fs/promises');
const XLSX = require('xlsx');
const {test,expect,open,configure,begin,scan,itemRow,noPreflight} = require('./browser-fixture');
const button = (page,name) => page.getByRole('button',{name,exact:true});
const queue = (page,count) => expect(page.locator('#queue')).toHaveText('待上傳 '+count+' 筆',{timeout:15000});
const summary = page => button(page,'彙總').click();
const active = page => page.evaluate(() => InventoryApp.getState().active);
const sessionApi = (server,action,code) => server.apiUrl+'?key=test-key&action='+action+'&session='+encodeURIComponent(code);
async function submitExport(page,password = 'test-admin') {
  const dialog = page.getByRole('dialog',{name:'匯出盤點結果'});
  await dialog.getByLabel('管理密碼').fill(password);
  await button(dialog,'確定').click();
}
async function downloadSummary(page,name) {
  const pending = page.waitForEvent('download');
  await button(page,name).click();
  await submitExport(page);
  return pending;
}
const uploadStock = page => page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
  buffer:Buffer.from('JAN,商品名稱,庫存\n000001,模型甲,5')});

test('camera dedupe, keyboard wedge, edits, deletion and persisted lines',async ({page,server}) => {
  await open(page,server);
  await button(page,'設定').click();
  await page.getByLabel('防重複間隔（毫秒）').fill('300');
  await button(page,'設定開始').click();
  await begin(page);
  // Keep the first two scans within one browser task.
  const duplicates = await page.evaluate(async () => {
    const app = window.InventoryApp;
    const first = app.handleScan('ABC','camera');
    const second = app.handleScan('ABC','camera');
    return Promise.all([first,second]);
  });
  expect(duplicates).toEqual([true,false]);
  await expect(page.locator('#scan-note')).toHaveText('重複略過');
  await expect.poll(() => scan(page,'ABC','camera')).toBe(true);
  const barcode = page.locator('#barcode');
  await barcode.fill('ABC');
  await barcode.press('Enter');
  await expect(barcode).toBeFocused();
  const card = page.locator('#last-scan');
  const qty = card.locator('#last-qty');
  await expect(card).toContainText('ABC');
  await expect(qty).toHaveValue('3');
  await button(card,'增加一件').click();
  await expect(qty).toHaveValue('4');
  await button(card,'減少一件').click();
  await expect(qty).toHaveValue('3');
  await qty.fill('7');
  await button(card,'確定，繼續掃描').click();
  await expect(qty).toHaveValue('7');

  await scan(page,'DELETE');
  await expect(card).toContainText('DELETE');
  await expect(qty).toHaveValue('1');
  await qty.fill('0');
  const [message] = await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      await dialog.accept();
      return dialog.message();
    }),
    qty.press('Enter')
  ]);
  expect(message).toBe('確定刪除此筆刷讀明細？');
  await expect(card).toBeHidden();

  await page.reload();
  await expect(page.locator('#scan')).toBeVisible();
  await summary(page);
  await expect(itemRow(page,'ABC').locator('td').nth(2)).toHaveText('7');
  await expect(itemRow(page,'DELETE')).toHaveCount(0);
  const lines = await page.evaluate(() => InventoryApp.getState().lines);
  expect(lines).toHaveLength(2);
  expect(lines).toEqual(expect.arrayContaining([
    expect.objectContaining({barcode:'ABC',qty:7,deleted:false}),
    expect.objectContaining({barcode:'DELETE',qty:0,deleted:true})
  ]));
});

test('offline queue, HTTP failure retries and idempotent sync without preflight',async ({page,context,server}) => {
  await open(page,server);
  await configure(page,server);
  await begin(page);
  const statsUrl = new URL('/__stats',server.apiUrl), failUrl = new URL('/__fail?on=1',server.apiUrl);
  await context.setOffline(true);
  for (let i=1;i<=5;i++) expect(await scan(page,'OFF-'+i)).toBe(true);
  await queue(page,5);
  await context.setOffline(false);
  await queue(page,0);
  const {code} = await active(page);
  const getSummary = () => fetch(sessionApi(server,'summary',code)).then(response => response.json());
  expect((await getSummary()).totals.lines).toBe(5);
  await fetch(failUrl);
  await scan(page,'RETRY');
  await expect(page.locator('#sync-status')).toContainText('將自動重試');
  await queue(page,1);
  const failed = await fetch(statsUrl).then(response => response.json());
  await expect.poll(async () => (await fetch(statsUrl).then(response => response.json())).posts,{timeout:10000}).toBeGreaterThan(failed.posts);
  failUrl.searchParams.set('on','0');
  await fetch(failUrl);
  await queue(page,0);
  await page.evaluate(() => window.InventoryApp.syncNow());
  expect((await getSummary()).totals.lines).toBe(6);
  const stats = await noPreflight(server);
  expect(stats.posts).toBeGreaterThan(3);
  expect(stats.detailRows).toBe(6);
});

test('two devices join and aggregate people, devices and overlapping barcodes',async ({page,browser,server}) => {
  await open(page,server);
  await configure(page,server);
  const secondContext = await browser.newContext();
  try {
    const second = await secondContext.newPage();
    await open(second,server);
    await configure(second,server);
    await Promise.all([begin(page),begin(second,{counter:'小陳'})]);
    expect((await active(second)).code).toBe((await active(page)).code);
    await scan(page,'SHARED','manual',2);
    await queue(page,0);
    expect(await second.evaluate(() => InventoryApp.getState().device)).not.toBe(await page.evaluate(() => InventoryApp.getState().device));
    await scan(second,'SHARED','manual',3);
    await scan(second,'SECOND','manual',4);
    await queue(second,0);
    await summary(page);
    await button(page,'重新整理').click();
    await expect(page.locator('#summary-source')).toContainText('已載入全場資料');
    await expect(page.locator('#summary-totals')).toContainText('總件數9');
    await expect(itemRow(page,'SHARED').locator('td').nth(2)).toHaveText('5');
    for (const [title,name,qty] of [['依盤點人','小林','2'],['依盤點人','小陳','7']]) {
      const group = page.locator('#summary-groups .panel').filter({has:page.getByRole('heading',{name:title})});
      const row = group.getByRole('row').filter({has:page.getByRole('cell',{name,exact:true})});
      await expect(row.locator('td').last()).toHaveText(qty);
    }
    const devices = page.locator('#summary-groups .panel').filter({has:page.getByRole('heading',{name:'依裝置'})});
    await expect(devices.locator('tbody tr td:last-child')).toHaveText(['2','7']);
    await noPreflight(server);
  } finally { await secondContext.close(); }
});

test('Excel, CSV and cloud master preserve barcodes and show counted items',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  const upload = page.locator('#master-file');
  const count = page.locator('#master-count');
  await upload.setInputFiles({name:'master.csv',mimeType:'text/csv',buffer:Buffer.from('JAN,商品名稱,庫存\n000001,模型甲,5')});
  await expect(count).toHaveText('已載入 1 筆');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    ['barcode','name','qty'],['000001','模型甲',5],['000002','模型乙',2]
  ]),'商品');
  await upload.setInputFiles({name:'master.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
  await expect(count).toHaveText('已載入 2 筆');
  await upload.setInputFiles({name:'replace.csv',mimeType:'text/csv',buffer:Buffer.from('JAN,商品名稱,庫存\n000003,暫存,1')});
  await expect(count).toHaveText('已載入 1 筆');
  // Big5 encoding of JAN,商品名稱,庫存 followed by two rows.
  await upload.setInputFiles({name:'big5.csv',mimeType:'text/csv',buffer:Buffer.concat([
    Buffer.from('4a414e2cb0d3ab7ea657bad92cae77a6730a3030303030342cbcd2abac2c33','hex'),
    Buffer.from('\n000005,ABC,2')
  ])});
  await expect(count).toHaveText('已載入 2 筆');
  await upload.setInputFiles({name:'bom.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFFJAN,商品名稱,庫存\n000006,模型,1')});
  await expect(count).toHaveText('已載入 1 筆');
  await upload.setInputFiles({name:'master.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
  await expect(count).toHaveText('已載入 2 筆');
  await begin(page);
  await expect(page.locator('#toast')).toHaveText('主檔已上傳到場次（2 筆）');
  await scan(page,'000001','manual',2);
  await expect(page.locator('#last-scan')).toContainText('模型甲');
  await expect(page.locator('#last-scan')).not.toContainText(/帳面|差異|盤盈|盤虧|相符|未盤/);
  await scan(page,'UNKNOWN');
  await page.getByRole('button',{name:'直接計入',exact:true}).click();
  await expect(page.locator('#last-scan')).toContainText('主檔查無');
  await queue(page,0);
  await summary(page);
  await button(page,'重新整理').click();
  await expect(page.locator('#summary-source')).toContainText('已載入全場資料');
  await expect(itemRow(page,'000002')).toHaveCount(0);
  await expect(itemRow(page,'UNKNOWN')).toContainText('主檔查無');
  await noPreflight(server);
});

test('a fresh joiner automatically loads the session master and can reload it',async ({page,browser,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
    buffer:Buffer.from('JAN,商品名稱,庫存\n000001,模型甲,5\n000002,模型乙,2')});
  await expect(page.locator('#master-count')).toHaveText('已載入 2 筆');
  await begin(page);
  const endpoint = sessionApi(server,'master',(await active(page)).code);
  await expect.poll(async () => (await (await fetch(endpoint)).json()).source).toBe('session');
  const context = await browser.newContext();
  try {
    const joiner = await context.newPage();
    await open(joiner,server);
    await configure(joiner,server);
    await expect(joiner.locator('#session-info')).toContainText('主檔 2 筆');
    await expect(joiner.locator('#master-controls')).toBeHidden();
    await begin(joiner,{counter:'小陳'});
    await scan(joiner,'000001','manual',2);
    await expect(joiner.locator('#last-scan')).toContainText('模型甲');
    await expect(joiner.locator('#last-scan')).not.toContainText(/帳面|差異|盤盈|盤虧|相符|未盤/);
    await summary(joiner);
    await expect(itemRow(joiner,'000001').locator('td').last()).toBeEmpty();
    await expect(itemRow(joiner,'000002')).toHaveCount(0);
    await button(joiner,'重新載入場次主檔').click();
    await expect(joiner.locator('#summary-source')).toContainText('已載入全場資料');
    await summary(page);
    page.once('dialog',dialog => dialog.accept());
    await button(page,'重新上傳主檔到此場次').click();
    await expect(page.locator('#toast')).toHaveText('主檔已上傳到場次（2 筆）');
    await noPreflight(server);
  } finally { await context.close(); }
});

test('pending session master survives a reload and uploads after cloud recovery',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
    buffer:Buffer.from('JAN,商品名稱,庫存\n000001,模型甲,5')});
  await expect(page.locator('#master-count')).toHaveText('已載入 1 筆');
  await fetch(new URL('/__fail?on=1&action=master',server.apiUrl));
  await begin(page);
  const {code} = await active(page);
  await expect(page.locator('#sync-status')).toContainText('主檔待上傳');
  await expect(page.locator('#sync-status')).toContainText('將自動重試');
  await page.reload();
  await expect(page.locator('#sync-status')).toContainText('主檔待上傳');
  await scan(page,'000001');
  await expect(page.locator('#last-scan')).not.toContainText(/帳面|差異|盤盈|盤虧|相符|未盤/);
  await fetch(new URL('/__fail?on=0',server.apiUrl));
  await expect(page.locator('#sync-status')).not.toContainText('主檔待上傳',{timeout:15000});
  const result = await fetch(sessionApi(server,'master',code)).then(response => response.json());
  expect(result).toMatchObject({source:'session',count:1});
  await queue(page,0);
});

test('optional zone changes apply only to subsequent scans and persist on the start screen',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.locator('#zone').fill('A-01');
  await begin(page);
  await scan(page,'000123','camera');
  const chip = page.locator('#zone-chip');
  const zoneDialog = page.getByRole('dialog',{name:'變更區域'});
  await expect(chip).toHaveText('區域：A-01');
  await chip.click();
  await zoneDialog.locator('#scan-zone').fill('B-02');
  await zoneDialog.getByRole('button',{name:'確定',exact:true}).click();
  await scan(page,'000123','camera');
  await expect(chip).toHaveText('區域：B-02');
  await expect(page.locator('#last-scan')).toContainText('B-02');
  await expect(page.locator('#last-qty')).toHaveValue('1');
  await summary(page);
  const zones = page.locator('#summary-groups .panel').filter({has:page.getByRole('heading',{name:'依區域'})});
  await expect(zones.locator('tbody tr')).toHaveCount(2);
  for (const zone of ['A-01','B-02']) await expect(zones.getByRole('cell',{name:zone,exact:true})).toBeVisible();
  await button(page,'刷讀').click();
  await chip.click();
  await zoneDialog.locator('#scan-zone').fill('取消的區域');
  await zoneDialog.getByRole('button',{name:'取消'}).click();
  await expect(chip).toHaveText('區域：B-02');
  await chip.click();
  await zoneDialog.getByRole('button',{name:'清除'}).click();
  await expect(chip).toHaveText('區域：未填');
  await scan(page,'000123');
  await queue(page,0);
  const code = (await active(page)).code;
  const cloud = await fetch(sessionApi(server,'summary',code)).then(response => response.json());
  expect(cloud.details.map(line => line.zone).sort()).toEqual(['','A-01','B-02']);
  await summary(page);
  await button(page,'重新整理').click();
  await expect(zones.locator('tbody tr')).toHaveCount(3);
  for (const zone of ['A-01','B-02','未填區域']) await expect(zones.getByRole('cell',{name:zone,exact:true})).toBeVisible();

  const download = await downloadSummary(page,'匯出 Excel');
  const book = XLSX.read(await fs.readFile(await download.path()));
  const details = XLSX.utils.sheet_to_json(book.Sheets.明細,{header:1});
  expect(details[0][4]).toBe('區域');
  expect(details.slice(1).map(row => row[4]).sort()).toEqual(['','A-01','B-02']);

  await button(page,'刷讀').click();
  await chip.click();
  await zoneDialog.locator('#scan-zone').fill('B-02');
  await zoneDialog.getByRole('button',{name:'確定',exact:true}).click();
  await page.reload();
  await expect(chip).toHaveText('區域：B-02');
  await button(page,'設定開始').click();
  await expect(page.locator('#zone')).toHaveValue('B-02');
  await expect(page.locator('#recent-zones option')).toHaveCount(2);
});

test('summary search combines with status while totals, groups and downloads cover the full session',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
    buffer:Buffer.from('JAN,商品名稱,庫存\n490123-SMP,模型工程車,5\n490456,模型消防車,2\n490789,恐龍,3\n490999,火車,1\n490100,積木,1')});
  await expect(page.locator('#master-count')).toHaveText('已載入 5 筆');
  await begin(page);
  await scan(page,'490123-SMP','manual',6);
  await scan(page,'490456');
  await scan(page,'490999','manual',2);
  await scan(page,'490100');
  await scan(page,'UNKNOWN');
  await button(page,'直接計入').click();
  await summary(page);

  const search = page.getByRole('searchbox',{name:'條碼／關鍵字查詢'});
  const status = page.locator('#filter-summary');
  const rows = page.locator('#item-table tbody tr');
  const totals = page.locator('#summary-totals');
  const groups = page.locator('#summary-groups');
  await expect(rows).toHaveCount(5);
  await expect(page.locator('#item-table th')).toHaveText(['條碼','品名','實盤','狀態']);
  await expect(page.locator('#item-table')).not.toContainText(/帳面|差異|盤盈|盤虧|未盤|相符/);
  await expect(itemRow(page,'490789')).toHaveCount(0);
  await expect(status.locator('option')).toHaveText(['全部','主檔查無']);
  await expect(search).toHaveCSS('font-size','16px');
  const fullTotals = await totals.innerText();
  const fullGroups = await groups.innerText();

  for (const query of ['490123','-smp','工程']) {
    await search.fill(query);
    await expect(rows).toHaveCount(1);
    await expect(itemRow(page,'490123-SMP')).toBeVisible();
  }
  await search.fill('模型');
  await expect(rows).toHaveCount(2);
  await status.selectOption('主檔查無');
  await expect(rows).toHaveCount(0);
  await search.fill('unknown');
  await expect(rows).toHaveCount(1);
  await expect(itemRow(page,'UNKNOWN')).toContainText('主檔查無');
  await search.evaluate(input => {
    input.value = '';
    input.dispatchEvent(new Event('search'));
  });
  await expect(rows).toHaveCount(1);
  await search.fill('工程');
  await expect(rows).toHaveCount(0);
  await expect(totals).toHaveText(fullTotals,{useInnerText:true});
  await expect(groups).toHaveText(fullGroups,{useInnerText:true});

  for (const [name,extension] of [['匯出 Excel','xlsx'],['匯出 CSV','csv']]) {
    const download = await downloadSummary(page,name);
    const data = await fs.readFile(await download.path());
    const book = extension === 'xlsx' ? XLSX.read(data) :
      XLSX.read(data.toString('utf8').slice(1),{type:'string',raw:true});
    const [header,...exported] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1});
    expect(header).toEqual(['條碼','品名','帳面','實盤','差異','狀態','場次名稱']);
    expect(Object.fromEntries(exported.map(row => [row[0],row[5]]))).toEqual({
      '490100':'相符','490123-SMP':'盤盈','490456':'盤虧','490789':'未盤','490999':'盤盈',UNKNOWN:'主檔查無'
    });
    expect(exported).toHaveLength(6);
  }
});

test('summary export requires online admin verification and supports cancelling',async ({page,context,server}) => {
  await open(page,server);
  await configure(page,server);
  await begin(page);
  await scan(page,'000123');
  await summary(page);
  const downloads = [];
  page.on('download',download => downloads.push(download));
  const trigger = button(page,'匯出 Excel');
  const dialog = page.getByRole('dialog',{name:'匯出盤點結果'});
  const password = dialog.getByLabel('管理密碼');

  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(password).toBeFocused();
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('type','password');
  await expect(password).toHaveAttribute('autocomplete','current-password');
  await password.press('Shift+Tab');
  await expect(button(dialog,'取消')).toBeFocused();
  await button(dialog,'取消').press('Tab');
  await expect(password).toBeFocused();
  await submitExport(page,'wrong');
  await expect(page.locator('#toast')).toHaveText('管理密碼錯誤');
  await expect(password).toHaveValue('');
  expect(downloads).toHaveLength(0);
  await button(dialog,'取消').click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await password.press('Escape');
  await expect(dialog).toBeHidden();
  await context.setOffline(true);
  await trigger.click();
  await expect(page.locator('#toast')).toHaveText('匯出需要連線並輸入管理密碼，請恢復連線後再試');
  await expect(dialog).toBeHidden();
  expect(downloads).toHaveLength(0);
});

test('no-master summary only shows counted items with the 全部 filter',async ({page,server}) => {
  await open(page,server);
  await begin(page);
  await scan(page,'000123');
  await summary(page);

  const status = page.locator('#filter-summary');
  await expect(itemRow(page,'000123')).toBeVisible();
  await status.selectOption('主檔查無');
  await expect(page.locator('#item-table tbody tr')).toHaveCount(0);
  await status.selectOption('all');
  await expect(itemRow(page,'000123')).toContainText('無主檔');
});

test('downloads contain expected spreadsheet cells and CSV BOM',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  await expect(page.locator('#zone')).toHaveValue('');
  await begin(page);
  await expect(page.locator('#zone-chip')).toHaveText('區域：未填');
  await scan(page,'000123','manual',12);
  await summary(page);
  for (const [name,extension] of [['匯出 Excel','xlsx'],['匯出 CSV','csv']]) {
    const download = await downloadSummary(page,name);
    expect(download.suggestedFilename()).toMatch(new RegExp('^盤點_萬年總店_\\d{4}-\\d{2}-\\d{2}_\\d{8}-\\d{4}\\.'+extension+'$'));
    const data = await fs.readFile(await download.path());
    if (extension === 'xlsx') {
      const book = XLSX.read(data);
      expect(book.SheetNames).toEqual(['彙總','明細','依人員','依區域']);
      const zip = XLSX.CFB.read(data,{type:'buffer'});
      const xmlAt = path => Buffer.from(XLSX.CFB.find(zip,path).content).toString('utf8');
      expect(xmlAt('/xl/workbook.xml')).toContain('<bookViews><workbookView/></bookViews>');
      for (const [index,label] of book.SheetNames.entries()) {
        const sheet = book.Sheets[label];
        const xml = xmlAt('/xl/worksheets/sheet'+(index+1)+'.xml');
        expect(xml).toContain('<autoFilter ref="'+sheet['!ref']+'"/>');
        expect(xml).toMatch(/<pane\b(?=[^>]*\bySplit="1")(?=[^>]*\btopLeftCell="A2")(?=[^>]*\bstate="frozen")[^>]*\/>/);
      }
      expect(book.Sheets.彙總.A2.v).toBe('000123');
      expect(book.Sheets.彙總.D2.v).toBe(12);
      expect(book.Sheets.彙總.F1.v).toBe('狀態');
      expect(book.Sheets.彙總.F2.v).toBe('無主檔');
      expect(XLSX.utils.sheet_to_json(book.Sheets.明細,{header:1})[0]).toEqual(
        ['時間','場次名稱','門市','盤點人','區域','裝置','條碼','品名','數量']);
      expect(book.Sheets.明細.I2.v).toBe(12);
      expect(book.Sheets.依區域.A2.v).toBe('未填區域');
      expect(book.Sheets.明細.B2.v).toBe((await active(page)).name);
      expect(book.Sheets.彙總.G2.v).toBe((await active(page)).name);
    } else {
      expect([...data.subarray(0,3)]).toEqual([239,187,191]);
      const book = XLSX.read(data.toString('utf8').slice(1),{type:'string',raw:true});
      const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1});
      expect(rows[0][5]).toBe('狀態');
      expect(rows[1][0]).toBe('000123');
      expect(Number(rows[1][3])).toBe(12);
      expect(rows[1][5]).toBe('無主檔');
    }
  }
});

test('camera starts with a fake camera or displays a readable error',async ({page,server,browserName}) => {
  test.skip(browserName !== 'chromium','以 Chromium 模擬鏡頭');
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await open(page,server);
  await begin(page);
  await button(page,'開啟鏡頭').click();
  await expect.poll(async () => page.evaluate(() => {
    const video = document.querySelector('video');
    const error = document.querySelector('#camera-note').textContent;
    return (!video.paused && video.readyState >= 2) || /相機|鏡頭|HTTPS/.test(error);
  })).toBe(true);
  const stop = button(page,'停止');
  if (await stop.isVisible()) {
    await stop.click();
    await expect(page.locator('#preview')).toBeHidden();
  }
  expect(errors).toEqual([]);
});

async function endSession(page,password = 'test-admin') {
  await button(page,'設定').click();
  await button(page,'結束盤點').click();
  const dialog = page.getByRole('dialog',{name:'結束盤點'});
  await expect(dialog.locator('#end-session-name')).toHaveText((await active(page)).name);
  await dialog.getByLabel('管理密碼').fill(password);
  await dialog.getByRole('button',{name:'確定',exact:true}).click();
  await expect(page.locator('#admin-password')).toHaveValue('');
}

test('ending flushes data, preserves summary and starts a new session under a new code',async ({page,server}) => {
  await open(page,server);
  await configure(page,server);
  const setServerDate = day => fetch(new URL('/__clock?time=2026-11-'+day+'T16:30:00Z',server.apiUrl));
  await setServerDate(24);
  await begin(page,{store:'武昌'});
  const previous = await active(page);
  expect(previous.name).toBe('武昌 2026/11/25');
  await setServerDate(25);
  await scan(page,'FINAL','manual',4);
  await endSession(page,'wrong');
  await expect(page.locator('#toast')).toHaveText('管理密碼錯誤');
  expect((await active(page)).code).toBe(previous.code);
  await endSession(page);
  await expect(page.locator('#start')).toBeVisible();
  expect(await active(page)).toBeNull();
  await summary(page);
  await button(page,'重新整理').click();
  await expect(page.locator('#summary-source')).toContainText('已載入全場資料');
  await expect(page.locator('#summary-session')).toHaveText(previous.name);
  await expect(itemRow(page,'FINAL')).toContainText('4');
  const download = await downloadSummary(page,'匯出 CSV');
  expect(await fs.readFile(await download.path(),'utf8')).toContain('FINAL');
  await button(page,'設定開始').click();
  await expect(page.locator('#session-info')).toContainText('將建立新場次：武昌');
  await begin(page);
  const next = await active(page);
  expect(next.code).not.toBe(previous.code);
  expect(next.name).toBe('武昌 2026/11/26');
});

test('another device ending a session rejects offline lines and exposes a persistent backup',async ({page,browser,context,server}) => {
  await open(page,server);
  await configure(page,server);
  await begin(page);
  const secondContext = await browser.newContext();
  try {
    const second = await secondContext.newPage();
    await open(second,server);
    await configure(second,server);
    await begin(second,{counter:'小陳'});
    await context.setOffline(true);
    await scan(page,'LATE','manual',3);
    await queue(page,1);
    await endSession(second);
    await expect(second.locator('#start')).toBeVisible();
    await context.setOffline(false);
    await expect(page.locator('#toast')).toHaveText('場次已結束，1 筆未上傳');
    await queue(page,0);
    await expect(page.locator('#start')).toBeVisible();
    await page.reload();
    await expect(page.locator('#rejected-backup')).toBeVisible();
    const download = page.waitForEvent('download');
    await page.locator('#rejected-backup').click();
    const backup = JSON.parse(await fs.readFile(await (await download).path(),'utf8'));
    expect(backup.lines).toMatchObject([{barcode:'LATE',qty:3,dirty:false,rejected:'場次已結束'}]);
    expect((await noPreflight(server)).detailRows).toBe(0);
  } finally { await secondContext.close(); }
});

test('offline start uses a cached session and ending requires reconnection and preserves offline scans',async ({page,context,server}) => {
  await open(page,server);
  await configure(page,server);
  await begin(page);
  const {code} = await active(page);
  await button(page,'切換').click();
  await context.setOffline(true);
  await page.locator('#store').selectOption('華山');
  await expect(page.locator('#session-info')).toHaveText('需連線才能開始新場次');
  await button(page,'開始盤點').click();
  await expect(page.locator('#toast')).toHaveText('需連線才能開始新場次');
  await begin(page,{store:'萬年總店'});
  expect((await active(page)).code).toBe(code);
  await scan(page,'OFFLINE-END');
  await button(page,'設定').click();
  await button(page,'結束盤點').click();
  await expect(page.locator('#toast')).toHaveText('請恢復連線後再輸入管理密碼，以結束盤點');
  await expect(page.locator('#end-overlay')).toBeHidden();
  await queue(page,1);
  const offlineLines = await page.evaluate(() => InventoryApp.getState().lines);
  expect(offlineLines).toMatchObject([{barcode:'OFFLINE-END',dirty:true}]);
  expect((await active(page)).code).toBe(code);
  await context.setOffline(false);
  await queue(page,0);
  await endSession(page);
  await expect(page.locator('#start')).toBeVisible();
  const get = await fetch(server.apiUrl+'?action=session&key=test-key&code='+code).then(response => response.json());
  expect(get.session.status).toBe('已結束');
});

test('a later participant supplies the missing master for an open session',async ({page,browser,server}) => {
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await begin(page);
  const {code} = await active(page);
  const context = await browser.newContext();
  try {
    const second = await context.newPage();
    await open(second,server);
    await configure(second,server);
    await expect(second.locator('#session-info')).toContainText('主檔 0 筆');
    await expect(second.locator('#master-file')).toBeVisible();
    await uploadStock(second);
    await expect(second.locator('#master-count')).toHaveText('已載入 1 筆');
    await begin(second);
    expect((await active(second)).code).toBe(code);
    await expect(second.locator('#toast')).toHaveText('主檔已上傳到場次（1 筆）');
  } finally { await context.close(); }
});

test('local-only sessions reopen by store and refuse summary export',async ({page,server}) => {
  await open(page,server);
  await begin(page,{store:'大江'});
  const previous = await active(page);
  await scan(page,'LOCAL','manual',2);
  await button(page,'切換').click();
  await expect(page.locator('#session-info')).toContainText('將加入進行中場次：'+previous.name);
  await begin(page);
  expect((await active(page)).code).toBe(previous.code);
  await button(page,'設定').click();
  await button(page,'結束盤點').click();
  await expect(page.locator('#toast')).toHaveText('此場次僅存於本機，無法連線驗證管理密碼');
  await page.reload();
  expect((await active(page)).code).toBe(previous.code);
  await summary(page);
  await expect(itemRow(page,'LOCAL')).toContainText('2');
  await button(page,'匯出 CSV').click();
  await expect(page.locator('#toast')).toHaveText('此場次未連上雲端，無法驗證管理密碼');
  await expect(page.locator('#export-overlay')).toBeHidden();
});

test('two devices pressing 開始盤點 at the same time for one store share a single open session',async ({page,browser,server}) => {
  await open(page,server);
  await configure(page,server);
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await open(other,server);
    await configure(other,server);
    for (const [p,name] of [[page,'甲'],[other,'乙']]) {
      await p.locator('#store').selectOption('大江');
      await p.getByLabel('盤點人').fill(name);
    }
    await Promise.all([page,other].map(p => button(p,'開始盤點').click()));
    await Promise.all([page,other].map(p => expect(p.locator('#scan')).toBeVisible()));
    const [a,b] = await Promise.all([active(page),active(other)]);
    expect(a.code).toBe(b.code);
    expect(a.name).toMatch(/^大江 \d{4}\/\d{2}\/\d{2}$/);
  } finally { await otherContext.close(); }
});

test('POS BIFF8 import reports exceptions and counts under the selected master code',async ({page,server}) => {
  const {makePosFixture} = require('../scripts/make-pos-fixture');
  await open(page,server);
  await configure(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'pos-synthetic.xls',mimeType:'application/vnd.ms-excel',
    buffer:makePosFixture()});
  await expect(page.locator('#master-count')).toHaveText('已讀取 30 筆（表頭第 4 列，略過合計列 1 列）');
  const report = page.locator('#master-report');
  await expect(report).toContainText('庫點：測試門市');
  await expect(report).toContainText('庫點與所選門市');
  for (const [label,code] of [['負庫存 1 筆','DEMO11'],['重複條碼 1 筆','0000000000003']]) {
    await report.getByText(label,{exact:true}).click();
    await expect(report.getByText(code,{exact:true})).toBeVisible();
  }
  await begin(page);
  const manual = async code => {
    const input = page.locator('#barcode');
    await input.fill(code);
    await input.press('Enter');
  };
  await manual('POSSINGLE');
  await expect(page.locator('#last-scan')).toContainText('測試商品06');
  await expect(page.locator('#last-scan')).toContainText('對應到 POSSINGLE-SMP');
  await expect(page.locator('#last-qty')).toHaveValue('1');
  await manual('POSMULTI');
  const picker = page.getByRole('dialog',{name:'選擇主檔商品'});
  await expect(picker.getByRole('button',{name:/POSMULTI-SMP/})).toBeVisible();
  await expect(picker).not.toContainText('帳面');
  await expect(picker.getByRole('button',{name:/POSMULTI-B/})).toBeVisible();
  await expect(picker.getByRole('button',{name:'直接計入原條碼'})).toBeVisible();
  expect(await page.evaluate(() => InventoryApp.getState().scannerPaused)).toBe(true);
  await picker.getByRole('button',{name:/POSMULTI-B/}).click();
  await expect(picker).toBeHidden();
  await expect(page.locator('#last-scan')).toContainText('POSMULTI-B');
  await expect(page.locator('#last-qty')).toHaveValue('1');
  await manual('POSBASE');
  await expect(picker.getByRole('button',{name:/\bPOSBASE\b(?!-SMP)/})).toBeVisible();
  await expect(picker.getByRole('button',{name:/POSBASE-SMP/})).toBeVisible();
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  expect(await page.evaluate(() => InventoryApp.getState().lines.map(line => line.barcode).sort()))
    .toEqual(['POSMULTI-B','POSSINGLE-SMP']);
  await manual('POSMULTI');
  await picker.getByRole('button',{name:'直接計入原條碼'}).click();
  await expect(page.locator('#last-scan')).toContainText('POSMULTI');
  await expect(page.locator('#last-qty')).toHaveValue('1');
  await queue(page,0);
  await summary(page);
  await button(page,'重新整理').click();
  await expect(page.locator('#summary-source')).toContainText('已載入全場資料');
  await expect(itemRow(page,'POSSINGLE-SMP').locator('td').nth(2)).toHaveText('1');
  await expect(itemRow(page,'POSMULTI-B').locator('td').nth(2)).toHaveText('1');
  await expect(itemRow(page,'POSMULTI')).toContainText('主檔查無');

  const download = await downloadSummary(page,'匯出 Excel');
  const book = XLSX.read(await fs.readFile(await download.path()));
  const details = XLSX.utils.sheet_to_json(book.Sheets.明細,{header:1});
  expect(details.slice(1).map(row => row[6]).sort()).toEqual(['POSMULTI','POSMULTI-B','POSSINGLE-SMP']);
});
