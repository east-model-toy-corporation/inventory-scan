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
