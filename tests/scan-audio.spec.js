const {test,expect,open,begin,scan} = require('./browser-fixture');

test('scan beeps recover across audio interruptions and respect the beep switch',async ({page,server}) => {
  await page.addInitScript(() => {
    const probe = window.audioProbe = {contexts:[],starts:[],gains:[],plays:[],resumes:0,elapsed:0};
    const now = Date.now.bind(Date);
    Date.now = () => now()+probe.elapsed;
    HTMLAudioElement.prototype.play = function() {
      probe.plays.push({muted:this.muted,src:this.src});
      return Promise.resolve();
    };
    HTMLAudioElement.prototype.pause = function() {};

    class AudioContextStub {
      constructor() {
        this.state = 'suspended';
        this.currentTime = 1;
        this.destination = {};
        probe.contexts.push(this);
      }
      async resume() {
        probe.resumes++;
        if (this.rejectResume) throw new Error('Resume failed');
        if (probe.resumeGate) await probe.resumeGate;
        if (!this.staySuspended) this.state = 'running';
      }
      async close() { this.state = 'closed'; }
      createOscillator() {
        if (this.failPlayback) throw new Error('Playback failed');
        return {
          frequency:{value:0},
          connect() {},
          start(time) { probe.starts.push([this.frequency.value,time]); },
          stop() {}
        };
      }
      createGain() { return {gain:{value:0,setValueAtTime(value,time) { probe.gains.push([value,time]); }},connect() {}}; }
    }
    window.AudioContext = undefined;
    window.webkitAudioContext = AudioContextStub;
  });
  const starts = () => page.evaluate(() => audioProbe.starts);
  await open(page,server);
  await page.getByLabel('有商品主檔（對照帳面）').check();
  await page.locator('#master-file').setInputFiles({name:'stock.csv',mimeType:'text/csv',
    buffer:Buffer.from('JAN,商品名稱,庫存\n000001,模型甲,5')});
  await expect(page.locator('#master-count')).toHaveText('已載入 1 筆');
  await begin(page);
  const manualToggle = page.locator('#manual-toggle');
  if (await manualToggle.isVisible() && await manualToggle.getAttribute('aria-expanded') === 'false') {
    await manualToggle.click();
  }
  const barcode = page.locator('#barcode');
  await barcode.fill('000001');
  await barcode.press('Enter');
  await expect.poll(starts).toEqual([[850,1]]);

  const before = await page.evaluate(() => {
    audioProbe.contexts[0].state = 'interrupted';
    audioProbe.resumeGate = new Promise(resolve => { audioProbe.releaseResume = resolve; });
    return audioProbe.resumes;
  });
  expect(await scan(page,'000001')).toBe(true);
  expect(await page.evaluate(() => audioProbe.resumes)).toBeGreaterThan(before);
  expect(await starts()).toEqual([[850,1]]);
  await page.evaluate(() => {
    audioProbe.releaseResume();
    audioProbe.resumeGate = null;
  });
  await expect.poll(starts).toEqual([[850,1],[850,1]]);

  await page.evaluate(() => {
    audioProbe.contexts[0].state = 'suspended';
    document.body.click();
  });
  await expect.poll(() => page.evaluate(() => audioProbe.contexts[0].state)).toBe('running');

  await page.evaluate(() => {
    audioProbe.contexts[0].state = 'suspended';
    audioProbe.contexts[0].rejectResume = true;
  });
  const plays = () => page.evaluate(() => audioProbe.plays);
  expect((await plays()).map(play => play.muted)).toEqual([true,true]);
  await scan(page,'UNKNOWN');
  await expect(page.getByRole('dialog',{name:'主檔查無此商品'})).toBeVisible();
  await expect.poll(async () => (await plays()).filter(play => !play.muted)).toEqual([
    {muted:false,src:(await plays())[1].src}
  ]);
  expect((await plays())[1].src).toMatch(/^data:audio\/wav;base64,/);
  expect(await starts()).toHaveLength(2);
  expect(await page.evaluate(() => audioProbe.contexts.length)).toBe(1);

  await page.evaluate(() => { audioProbe.elapsed += 3100; });
  await page.locator('#cancel-unknown').click();
  await expect.poll(() => page.evaluate(() => audioProbe.contexts.map(context => context.state)))
    .toEqual(['closed','running']);

  await scan(page,'UNKNOWN');
  await expect.poll(starts).toEqual([[850,1],[850,1],[220,1]]);
  expect(await page.evaluate(() => audioProbe.gains.slice(-4))).toEqual([[.12,1],[0,1.15],[.12,1.25],[0,1.4]]);
  await page.locator('#cancel-unknown').click();

  const normalFallback = {muted:false,src:(await plays())[0].src};
  await page.evaluate(() => {
    audioProbe.contexts[1].state = 'suspended';
    audioProbe.contexts[1].staySuspended = true;
  });
  expect(await scan(page,'000001')).toBe(true);
  await expect.poll(async () => (await plays()).at(-1)).toEqual(normalFallback);
  await page.evaluate(() => {
    audioProbe.contexts[1].state = 'running';
    audioProbe.contexts[1].failPlayback = true;
  });
  expect(await scan(page,'000001')).toBe(true);
  await expect.poll(async () => (await plays()).slice(-2)).toEqual([normalFallback,normalFallback]);
  expect(await starts()).toHaveLength(3);
  expect(await page.evaluate(() => audioProbe.contexts.length)).toBe(2);

  await page.evaluate(() => {
    audioProbe.elapsed += 3100;
    audioProbe.contexts[1].state = 'closed';
  });
  expect(await scan(page,'000001')).toBe(true);
  await expect.poll(starts).toEqual([[850,1],[850,1],[220,1],[850,1]]);

  await page.getByRole('button',{name:'設定',exact:true}).click();
  await page.getByLabel('嗶聲').uncheck();
  await page.evaluate(() => {
    audioProbe.elapsed += 3100;
    audioProbe.contexts[2].state = 'closed';
  });
  await page.getByRole('button',{name:'刷讀',exact:true}).click();
  expect(await scan(page,'000001')).toBe(true);
  expect(await page.evaluate(() => audioProbe.contexts.length)).toBe(3);
  expect(await starts()).toHaveLength(4);
  expect(await plays()).toHaveLength(5);
});
