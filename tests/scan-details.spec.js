const {readFileSync} = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const {test,expect,open,configure,begin,scan} = require('./browser-fixture');
const {assertVideoCoversPreview} = require('./preview-fill');

const name = '限量版合金模型汽車附展示底座及替換零件'.repeat(7);

async function enterCompactScan(page,browserName) {
  if (browserName !== 'webkit') {
    const open = page.getByRole('button',{name:'開啟鏡頭'});
    if (await open.isVisible()) await open.click();
    return;
  }

  const clip = readFileSync(path.join(__dirname,'fixtures/preview-portrait.webm')).toString('base64');
  await page.locator('#video').evaluate(async (video,base64) => {
    document.querySelector('#camera-preview').hidden = false;
    video.parentElement.hidden = false;
    document.documentElement.classList.add('scan-compact');
    document.body.classList.add('scan-compact');
    video.loop = true;
    if (!video.getAttribute('src')) {
      const bytes = Uint8Array.from(atob(base64),character => character.charCodeAt(0));
      video.src = URL.createObjectURL(new Blob([bytes],{type:'video/webm'}));
    }
    await video.play();
  },clip);
}

for (const [width,height] of [[375,667],[390,844]]) {
  test.describe(`${width}×${height}`,() => {
    test.use({viewport:{width,height},screen:{width,height},isMobile:true,hasTouch:true,deviceScaleFactor:2});

    test.beforeEach(async ({page,browserName}) => {
      if (browserName === 'chromium') await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 240;
          const context = canvas.getContext('2d');
          const stream = canvas.captureStream(10);
          const timer = setInterval(() => context.fillRect(0,0,320,240),100);
          const track = stream.getVideoTracks()[0];
          const stop = track.stop.bind(track);
          track.stop = () => { clearInterval(timer); stop(); };
          return stream;
        };
      });
    });

    test('compact scan shows up to three title lines and preserves the original barcode',async ({page,server,browserName}) => {
      await open(page,server);
      await page.getByLabel('有商品主檔（對照帳面）').check();
      await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
        buffer:Buffer.from(`條碼,品名,帳面數量\nSAMPLE-SMP,${name},5\nDIRECT,${name},7`)});
      await expect(page.locator('#master-count')).toHaveText('已載入 2 筆');
      await page.locator('#zone').fill('A-03');
      await begin(page);

      const title = page.locator('#last-details h3');
      const code = page.locator('#last-details p');
      expect(await scan(page,'DIRECT')).toBe(true);
      await expect(code).toHaveText('DIRECT ・ A-03');
      expect(await scan(page,'SAMPLE')).toBe(true);
      await expect(code).toHaveText('原始條碼 SAMPLE → SAMPLE-SMP ・ A-03');
      await page.reload();
      await expect(code).toHaveText('原始條碼 SAMPLE → SAMPLE-SMP ・ A-03');

      await enterCompactScan(page,browserName);
      await expect(page.locator('body')).toHaveClass(/scan-compact/);
      await expect(page.locator('html')).toHaveClass(/scan-compact/);
      await assertVideoCoversPreview(page);
      await expect(title).toHaveText(name);
      const lines = await title.evaluate(element => element.clientHeight / parseFloat(getComputedStyle(element).lineHeight));
      expect(lines).toBeGreaterThan(1);
      expect(lines).toBeLessThanOrEqual(3);

      await page.locator('#last-qty').focus();
      await expect(page.locator('#confirm-qty')).toBeInViewport({ratio:1});
      const overflow = await page.evaluate(() => {
        window.scrollTo(0,100);
        const elements = [document.documentElement,document.querySelector('#scan')];
        return {pageY:window.scrollY,heights:elements.map(el => el.scrollHeight - el.clientHeight)};
      });
      expect(overflow).toEqual({pageY:0,heights:[0,0]});

      for (const [tab,section,control] of [
        ['設定開始','#start','#begin'],
        ['彙總','#summary','#search-summary'],
        ['設定','#settings','#clear-lines']
      ]) {
        await page.getByRole('button',{name:tab,exact:true}).click();
        await expect(page.locator(section)).toBeVisible();
        await expect(page.locator('#scan')).toBeHidden();
        await expect(page.locator('html.scan-compact, body.scan-compact')).toHaveCount(0);
        await page.locator(control).scrollIntoViewIfNeeded();
        await expect(page.locator(control)).toBeInViewport();
        if (section !== '#settings') {
          await page.getByRole('button',{name:'刷讀',exact:true}).click();
          await enterCompactScan(page,browserName);
          await expect(page.locator('body')).toHaveClass(/scan-compact/);
        }
      }
    });

    test('preview and card stay in place across scans and toolbar changes',async ({page,server,browserName}) => {
      await open(page,server);
      await configure(page,server);
      await page.getByRole('button',{name:'設定',exact:true}).click();
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
        ['SKU','條碼','商品名稱'],['SHORT','ALIAS','單行品名']
      ]),'Products');
      await page.locator('#alias-file').setInputFiles({
        name:'aliases.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})
      });
      await page.getByRole('button',{name:'上傳條碼對照表',exact:true}).click();
      const upload = page.getByRole('dialog',{name:'上傳條碼對照表'});
      await upload.getByLabel('管理密碼').fill('test-admin');
      await upload.getByRole('button',{name:'確定',exact:true}).click();
      await expect(upload).toBeHidden();

      await page.getByRole('button',{name:'設定開始',exact:true}).click();
      await page.getByLabel('有商品主檔（對照帳面）').check();
      await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
        buffer:Buffer.from(`條碼,品名,帳面數量
SHORT,單行品名,5
LONG,${name},7
DIRECT,一般商品,3`)});
      await expect(page.locator('#master-count')).toHaveText('已載入 3 筆');
      await begin(page);
      await enterCompactScan(page,browserName);
      const preview = page.locator('#preview');
      const placeholder = page.locator('#scan-placeholder');
      const card = page.locator('#last-scan');
      await expect(preview).toBeVisible();
      const original = await preview.boundingBox();
      const cardHeight = (await placeholder.boundingBox()).height;
      const stable = async () => {
        const box = await preview.boundingBox();
        for (const key of ['x','y','width','height']) {
          expect(Math.abs(box[key]-original[key]),key).toBeLessThan(1);
        }
        expect(Math.abs((await card.boundingBox()).height-cardHeight)).toBeLessThan(1);
      };

      for (const [code,title,detail] of [
        ['SHORT','單行品名','SHORT'],['LONG',name,'LONG'],
        ['ALIAS','單行品名','原始條碼 ALIAS → SHORT'],['DIRECT','一般商品','DIRECT']
      ]) {
        expect(await scan(page,code)).toBe(true);
        await expect(card.locator('h3')).toHaveText(title);
        await expect(card.locator('p')).toHaveText(detail);
        await stable();
      }

      const duplicate = await page.evaluate(async () => {
        const first = InventoryApp.handleScan('DIRECT','camera',1);
        const second = InventoryApp.handleScan('DIRECT','camera',1);
        return Promise.all([first,second]);
      });
      expect(duplicate).toEqual([true,false]);
      await expect(page.locator('#scan-note')).toHaveText('重複略過');
      await stable();
      expect(await scan(page,'UNKNOWN')).toBe(false);
      await expect(page.getByRole('dialog',{name:'主檔查無此商品'})).toBeVisible();
      await expect(card.locator('h3')).toHaveText('主檔查無此商品');
      await expect(page.locator('#last-controls')).toBeHidden();
      await expect(page.locator('#scan-note')).toBeEmpty();
      await stable();
      await page.locator('#cancel-unknown').click();
      await expect(page.locator('#manual-toggle')).toBeInViewport({ratio:1});
      expect(await page.locator('#scan').evaluate(section => section.scrollHeight-section.clientHeight)).toBe(0);
      await stable();

      const toolbarHeight = await page.evaluate(() => {
        const viewport = window.visualViewport;
        const height = viewport.height-45;
        Object.defineProperty(viewport,'height',{configurable:true,value:height});
        viewport.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('scroll'));
        return height;
      });
      await expect.poll(() => page.locator('body').evaluate(body => body.style.getPropertyValue('--vvh')))
        .toBe(toolbarHeight+'px');
      await stable();
    });
  });
}
