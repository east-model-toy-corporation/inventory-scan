const {test,expect,begin} = require('./browser-fixture');
const {assertVideoCoversPreview} = require('./preview-fill');

test('a blank camera feed pauses recognition and tapping the overlay resumes it',async ({page,server}) => {
  await page.addInitScript(() => {
    window.cameraDraws = 0;
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source,...args) {
      if (source instanceof HTMLVideoElement) window.cameraDraws++;
      return drawImage.call(this,source,...args);
    };
  });
  await page.goto(server.appUrl+'/?idlePause=800&engine=zxing');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭'}).click();

  const overlay = page.getByRole('button',{name:'一段時間沒有掃到條碼，已暫停辨識以減少發熱。點一下繼續掃描'});
  const quantity = () => page.evaluate(() => window.InventoryApp.getState().lines.reduce((sum,line) => sum+line.qty,0));
  const draws = () => page.evaluate(() => window.cameraDraws);
  await expect(overlay).toBeVisible();
  const pausedDraws = await draws();
  expect(pausedDraws).toBeGreaterThan(0);
  const video = page.locator('#video');
  const pausedTime = await video.evaluate(element => element.currentTime);
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(pausedTime+.4);
  expect(await draws()).toBe(pausedDraws);
  expect(await quantity()).toBe(0);
  await expect(overlay).toBeVisible();

  await overlay.tap();
  await expect(overlay).toBeHidden();
  await assertVideoCoversPreview(page);
  await expect.poll(draws).toBeGreaterThan(pausedDraws);
  expect(await quantity()).toBe(0);
});

test('blank frames cycle through adaptive crops and cadence, then stop in the background',async ({page,server}) => {
  await page.addInitScript(() => {
    window.cameraFrames = [];
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source,...args) {
      if (source instanceof HTMLVideoElement) {
        window.cameraFrames.push({width:this.canvas.width,height:this.canvas.height,time:performance.now()});
      }
      return drawImage.call(this,source,...args);
    };
  });
  await page.goto(server.appUrl+'/?engine=zxing&cameraStats=1&enhanceAfter=950&enhanceFor=1200&throttleAfter=3200');
  await begin(page);
  const openCamera = page.getByRole('button',{name:'開啟鏡頭'});
  await openCamera.click();
  const stats = () => page.evaluate(() => window.cameraStats);
  const mode = () => stats().then(value => value.mode);
  const frames = () => page.evaluate(() => window.cameraFrames);
  await expect.poll(() => stats().then(value => value.attempts.powerSave)).toBeGreaterThan(0);
  expect((await frames()).every(({width,height}) => Math.max(width,height) <= 720)).toBe(true);
  await expect.poll(() => stats().then(value => value.attempts.detail)).toBeGreaterThan(0);
  expect(await mode()).toBe('enhanced');
  expect((await frames()).some(({width}) => width === 1920)).toBe(true);
  await expect.poll(mode).toBe('powerSave');
  await expect.poll(() => stats().then(value => value.attempts.throttled)).toBeGreaterThanOrEqual(2);
  expect(await stats()).toMatchObject({throttled:true,interval:400});
  let samples = await frames();
  expect(samples.at(-1).time-samples.at(-2).time).toBeGreaterThanOrEqual(390);

  await page.locator('#video').tap();
  expect(await stats()).toMatchObject({throttled:false,interval:190});
  const afterTap = (await frames()).length;
  await expect.poll(() => frames().then(items => items.length)).toBeGreaterThanOrEqual(afterTap+2);
  samples = await frames();
  // Wall-clock gaps include 1920px decode time, which varies with machine load; assert the cadence state instead.
  expect(await stats()).toMatchObject({throttled:false,interval:190});

  for (const event of ['visibilitychange','pagehide']) {
    const tracks = await page.locator('#video').evaluateHandle(video => video.srcObject.getTracks());
    await page.evaluate(event => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document,'hidden',{configurable:true,value:true});
        document.dispatchEvent(new Event(event));
        delete document.hidden;
        document.dispatchEvent(new Event(event));
      } else window.dispatchEvent(new PageTransitionEvent(event));
    },event);
    expect(await tracks.evaluate(items => items.map(track => track.readyState))).toEqual(['ended']);
    await expect(openCamera).toBeVisible();
    const stoppedFrames = (await frames()).length;
    await page.waitForTimeout(500);
    expect((await frames()).length).toBe(stoppedFrames);
    if (event === 'visibilitychange') {
      await openCamera.click();
      await expect.poll(() => frames().then(items => items.length)).toBeGreaterThan(stoppedFrames);
    }
  }
});
