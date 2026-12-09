const {test,expect,begin} = require('./browser-fixture');

const settings = page => page.getByRole('button',{name:'設定',exact:true}).click();
const resolution = page => page.getByLabel('鏡頭解析度');

test('camera resolution defaults to standard and persists after reload',async ({page,server}) => {
  await page.goto(server.appUrl);
  await settings(page);
  await expect(resolution(page)).toHaveValue('standard');
  await resolution(page).selectOption('high');
  await page.reload();
  await settings(page);
  await expect(resolution(page)).toHaveValue('high');
});

test('changing an active camera to high stops the old stream before one restart',async ({page,server}) => {
  await page.addInitScript(() => {
    window.cameraEvents = [];
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      window.cameraEvents.push(constraints.video);
      const stream = await getUserMedia(constraints);
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          window.cameraEvents.push(track.readyState);
        };
      }
      return stream;
    };
  });
  await page.goto(server.appUrl+'/?debug=1');
  await begin(page);
  await page.getByRole('button',{name:'開啟鏡頭',exact:true}).click();
  const debug = page.locator('#camera-debug');
  await expect(debug).toContainText('standard');
  const panel = page.locator('#camera-panel');
  const before = await panel.boundingBox();
  await settings(page);
  await resolution(page).selectOption('high');
  await expect.poll(() => page.evaluate(() => window.cameraEvents.length)).toBe(3);
  await page.getByRole('button',{name:'刷讀',exact:true}).click();
  await expect(debug).toContainText('high');
  const after = await panel.boundingBox();
  for (const key of ['x','y','width','height']) expect(Math.abs(after[key]-before[key])).toBeLessThanOrEqual(1);
  const constraints = (width,height) => ({
    facingMode:{ideal:'environment'},width:{ideal:width,max:1920},
    height:{ideal:height,max:1920},aspectRatio:{ideal:16/9}
  });
  const firstRestart = [constraints(1280,720),'ended',constraints(1920,1080)];
  expect(await page.evaluate(() => window.cameraEvents)).toEqual(firstRestart);

  await settings(page);
  await resolution(page).evaluate(control => {
    for (const value of ['standard','high','standard']) {
      control.value = value;
      control.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
  await page.getByRole('button',{name:'刷讀',exact:true}).click();
  await expect(debug).toContainText('standard');
  expect(await page.evaluate(() => window.cameraEvents)).toEqual([...firstRestart,'ended',constraints(1280,720)]);
});
