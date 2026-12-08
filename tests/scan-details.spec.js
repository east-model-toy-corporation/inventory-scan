const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test,expect,open,begin,scan} = require('./browser-fixture');
const {assertVideoCoversPreview} = require('./preview-fill');

const name = '限量版合金模型汽車附展示底座及替換零件'.repeat(7);

async function enterCompactScan(page,browserName) {
  if (browserName !== 'webkit') {
    await page.getByRole('button',{name:'開啟鏡頭'}).click();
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

    test('compact scan shows up to three title lines and preserves the original barcode',async ({page,server,browserName}) => {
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
  });
}
