const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DECODE_INTERVALS,cropDrawSize,detailBandRect,detailBandDrawSize} = require('../js/scanner');

test('ZXing has a longer decode interval than BarcodeDetector',() => {
  assert.ok(DECODE_INTERVALS.barcodeDetector >= 100 && DECODE_INTERVALS.barcodeDetector <= 125);
  assert.ok(DECODE_INTERVALS.zxing >= 180 && DECODE_INTERVALS.zxing <= 200);
});

test('crop draw size caps the longest side and preserves aspect ratio',() => {
  assert.deepEqual(cropDrawSize(1920,1080),{width:720,height:405});
  assert.deepEqual(cropDrawSize(1080,1920),{width:405,height:720});
  assert.deepEqual(cropDrawSize(1440,1440),{width:720,height:720});
  assert.deepEqual(cropDrawSize(720,250),{width:720,height:250});
  assert.deepEqual(cropDrawSize(480,270),{width:480,height:270});
  assert.deepEqual(cropDrawSize(1920,1),{width:720,height:1});
});

test('detail band takes the middle half of the padded crop',() => {
  assert.deepEqual(detailBandRect({x:20,y:30,width:901,height:403}),
    {x:20,y:130.75,width:901,height:201.5});
});

test('detail band drawing scales to 1920 pixels wide and preserves aspect ratio',() => {
  assert.deepEqual(detailBandDrawSize(960,120),{width:1920,height:240});
  assert.deepEqual(detailBandDrawSize(1920,240),{width:1920,height:240});
  assert.deepEqual(detailBandDrawSize(2560,320),{width:1920,height:240});
  assert.deepEqual(detailBandDrawSize(960,101),{width:1920,height:202});
  assert.deepEqual(detailBandDrawSize(3840,1),{width:1920,height:1});
});

const {scanState} = require('../js/scanner');

test('enhancement starts after 1.8 seconds and cycles back after 9 seconds',() => {
  const initial = scanState(null,0,'reset');
  assert.equal(scanState(initial,1799,'tick').mode,'powerSave');
  const enhanced = scanState(initial,1800,'tick');
  assert.equal(enhanced.mode,'enhanced');
  assert.equal(scanState(enhanced,10799,'tick').mode,'enhanced');
  const cooled = scanState(enhanced,10800,'tick');
  assert.equal(cooled.mode,'powerSave');
  assert.equal(scanState(cooled,12599,'tick').mode,'powerSave');
  assert.equal(scanState(cooled,12600,'tick').mode,'enhanced');
});

test('a decoded barcode restarts both timers in power-save mode',() => {
  const initial = scanState(null,0,'reset');
  const enhanced = scanState(initial,24800,'tick');
  const throttled = scanState(enhanced,25000,'tick');
  assert.equal(throttled.throttled,true);
  const read = scanState(throttled,25200,'read');
  assert.deepEqual(read,{mode:'powerSave',modeSince:25200,lastActivityAt:25200,throttled:false});
  assert.equal(scanState(read,26999,'tick').mode,'powerSave');
  assert.equal(scanState(read,27000,'tick').mode,'enhanced');
});

test('activity restores normal cadence for another 25 seconds and preserves the mode',() => {
  const initial = scanState(null,0,'reset');
  assert.equal(scanState(initial,24999,'tick').throttled,false);
  const throttled = scanState(initial,25000,'tick');
  assert.equal(throttled.throttled,true);
  const active = scanState(throttled,26000,'activity');
  assert.equal(active.mode,throttled.mode);
  assert.equal(active.modeSince,throttled.modeSince);
  assert.equal(active.throttled,false);
  assert.equal(scanState(active,50999,'tick').throttled,false);
  assert.equal(scanState(active,51000,'tick').throttled,true);
});
