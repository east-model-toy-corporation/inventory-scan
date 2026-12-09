const {test,expect,begin} = require('./browser-fixture');
const {assertVideoCoversPreview} = require('./preview-fill');

async function useNativeCameraSize(page) {
  // Keep the fake camera's native orientation even when the app requests landscape.
  await page.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => getUserMedia({
      ...constraints,video:{...constraints.video,resizeMode:{exact:'none'}}
    });
  });
}

test('portrait camera fills the compact preview and counts the barcode',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭'}).click();
  await expect(page.locator('body')).toHaveClass(/\bscan-compact\b/);

  await assertVideoCoversPreview(page);
  expect(await page.locator('#video').evaluate(video => video.videoHeight > video.videoWidth)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const line = window.InventoryApp.getState().lines.find(item => item.barcode === '4904810049586');
    return line ? line.qty : 0;
  })).toBeGreaterThanOrEqual(1);
});

test('portrait preview stays covered on reopen, camera switch and scan tab return',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);

  const openCamera = page.getByRole('button',{name:'開啟鏡頭',exact:true});
  await openCamera.click();
  await assertVideoCoversPreview(page);

  await page.getByRole('button',{name:'停止',exact:true}).click();
  await openCamera.click();
  await assertVideoCoversPreview(page);

  await page.getByRole('button',{name:'切換前後鏡頭',exact:true}).click();
  await assertVideoCoversPreview(page);

  const video = page.locator('#video');
  await video.evaluate(element => {
    element.setAttribute('width',String(element.videoWidth));
    element.setAttribute('height',String(element.videoHeight));
    element.style.width = '1px';
    element.dispatchEvent(new Event('resize'));
  });
  expect(await video.evaluate(element => [
    element.getAttribute('width'),element.getAttribute('height'),element.style.width
  ])).toEqual([null,null,'100%']);
  await assertVideoCoversPreview(page);

  await page.getByRole('button',{name:'設定開始',exact:true}).click();
  expect(await video.evaluate(element => element.srcObject === null)).toBe(true);
  await page.getByRole('button',{name:'刷讀',exact:true}).click();
  await openCamera.click();
  await assertVideoCoversPreview(page);
});

test('portrait camera recovers when the scan section is hidden with a live stream',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await assertVideoCoversPreview(page);

  const sameStream = await page.locator('#video').evaluate(async video => {
    const scan = document.querySelector('#scan');
    const stream = video.srcObject;
    scan.hidden = true;
    video.style.width = '55%';
    video.style.minWidth = '55%';
    video.dispatchEvent(new Event('resize'));
    // The first retry runs while the section is still hidden.
    await new Promise(resolve => requestAnimationFrame(resolve));
    scan.hidden = false;
    return video.srcObject === stream && stream.active;
  });
  expect(sameStream).toBe(true);
  await assertVideoCoversPreview(page);
});

test('portrait preview stays covered through viewport resize and scroll',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await assertVideoCoversPreview(page);

  const viewport = page.viewportSize();
  const video = page.locator('#video');
  const preview = page.locator('#preview');
  const original = await preview.boundingBox();
  await video.evaluate(element => {
    window.previewStyleChanges = 0;
    new MutationObserver(records => { window.previewStyleChanges += records.length; })
      .observe(element,{attributes:true,attributeFilter:['style']});
  });
  await page.setViewportSize({...viewport,height:viewport.height-100});
  await page.evaluate(() => window.visualViewport.dispatchEvent(new Event('scroll')));
  await expect.poll(() => page.locator('body').evaluate(body => body.style.getPropertyValue('--vvh')))
    .toBe((viewport.height-100)+'px');
  expect(await preview.boundingBox()).toEqual(original);
  expect(await page.evaluate(() => window.previewStyleChanges)).toBe(0);
  await assertVideoCoversPreview(page);

  await page.setViewportSize({...viewport,width:viewport.width+30});
  await expect.poll(() => page.evaluate(() => window.previewStyleChanges)).toBeGreaterThan(0);
  expect((await preview.boundingBox()).width).toBeGreaterThan(original.width);
  await assertVideoCoversPreview(page);
});

test('a visible live preview repairs a centred 55% video box and reads EAN',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  await page.evaluate(() => {
    const reader = window.ZXing.MultiFormatReader.prototype;
    const decode = reader.decodeWithState;
    reader.decodeWithState = function (bitmap) {
      if (!window.allowCameraRead) throw new window.ZXing.NotFoundException();
      return decode.call(this,bitmap);
    };
  });
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await assertVideoCoversPreview(page);
  const original = await page.locator('#preview').boundingBox();
  const ratio = await page.locator('#video').evaluate(video => {
    video.style.width = '55%';
    video.style.minWidth = '55%';
    video.style.margin = 'auto';
    const ratio = video.getBoundingClientRect().width/video.parentElement.getBoundingClientRect().width;
    document.dispatchEvent(new Event('visibilitychange'));
    window.allowCameraRead = true;
    return ratio;
  });
  expect(ratio).toBeCloseTo(.55,2);
  await assertVideoCoversPreview(page);
  expect(await page.locator('#preview').boundingBox()).toEqual(original);
  await expect.poll(() => page.evaluate(() => window.InventoryApp.getState().lines
    .some(item => item.barcode === '4904810049586'))).toBe(true);
});

test('a persistently narrow video uses its actual box for the EAN crop',async ({page,server}) => {
  await useNativeCameraSize(page);
  await page.goto(server.appUrl+'/?engine=zxing');
  await begin(page);
  await page.addStyleTag({content:`
    #preview #video { width:55% !important; min-width:55% !important; margin:auto; }
  `});
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source,...args) {
      if (source.id === 'video') {
        const [x,y,width,height] = args;
        const box = source.getBoundingClientRect();
        const preview = source.parentElement.getBoundingClientRect();
        window.narrowCrop = {
          ratio:box.width/preview.width,
          centered:Math.abs((box.left+box.right)-(preview.left+preview.right)) <= 2,
          fullWidth:x === 0 && width === source.videoWidth,
          inBounds:x >= 0 && y >= 0 && x+width <= source.videoWidth && y+height <= source.videoHeight
        };
      }
      return draw.call(this,source,...args);
    };
  });
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.InventoryApp.getState().lines
    .some(item => item.barcode === '4904810049586'))).toBe(true);
  const crop = await page.evaluate(() => window.narrowCrop);
  expect(crop.ratio).toBeCloseTo(.55,2);
  expect(crop).toMatchObject({centered:true,fullWidth:true,inBounds:true});
});
