const {test} = require('node:test');
const assert = require('node:assert/strict');
const z = require('../vendor/zxing-library.min.js');
const {enhanceFaint} = require('../js/scanner');
const {faintLabel} = require('./fixtures/faint-label');

const width = 720, height = 200;
const code = '20260307022-SMP';
const ean = '4904810049586';

function read(gray,format,global = false) {
  const reader = format === 'code128' ? new z.Code128Reader() : new z.EAN13Reader();
  const hints = new Map([[z.DecodeHintType.TRY_HARDER,true]]);
  const source = new z.RGBLuminanceSource(gray,width,height);
  const binarizer = global ? new z.GlobalHistogramBinarizer(source) : new z.HybridBinarizer(source);
  try { return reader.decode(new z.BinaryBitmap(binarizer),hints).getText(); }
  catch (error) {
    if (error instanceof z.NotFoundException || error instanceof z.ChecksumException || error instanceof z.FormatException) return null;
    throw error;
  }
}

for (const surround of [40,200]) {
  test('faint Code128 with surround '+surround+' decodes after enhancement',() => {
    let baselineReads = 0;
    for (const ink of [110,140,160,180]) {
      const gray = faintLabel({bcid:'code128',text:code,ink,surround});
      const baseline = read(gray,'code128');
      if (baseline === code) baselineReads++;
      assert.equal(enhanceFaint(gray,width,height),true);
      assert.equal(read(gray,'code128') || read(gray,'code128',true),code,'ink '+ink);
    }
    if (surround === 40) assert.equal(baselineReads,0);
  });
}

test('normal and faint EAN-13 remain readable with the shared retry',() => {
  for (const ink of [0,170]) {
    const gray = faintLabel({bcid:'ean13',text:ean,ink,surround:200});
    if (ink === 0) assert.equal(read(gray,'ean13'),ean);
    assert.equal(enhanceFaint(gray,width,height),true);
    assert.equal(read(gray,'ean13') || read(gray,'ean13',true),ean);
  }
});

test('RGBA uses green luminance and leaves alpha intact',() => {
  const gray = faintLabel({bcid:'code128',text:code,ink:160,surround:40});
  const rgba = new Uint8ClampedArray(gray.length*4);
  for (let i = 0; i < gray.length; i++) rgba.set([5,gray[i],10,220],i*4);
  assert.equal(enhanceFaint(gray,width,height),true);
  assert.equal(enhanceFaint(rgba,width,height,4),true);
  for (let i = 0; i < gray.length; i++) {
    assert.equal(rgba[i*4+1],gray[i]);
    assert.equal(rgba[i*4+3],220);
  }
});

test('blank, solid and staggered text strokes do not pass the stripe check',() => {
  const text = new Uint8ClampedArray(width*height).fill(240);
  for (let y = 70; y < 130; y += 20) {
    for (let x = 190+y%30; x < 500; x += 12) {
      for (let row = y; row < y+9; row++) {
        text.fill(60,row*width+x,row*width+x+2);
        if (row === y || row === y+4) text.fill(60,row*width+x,row*width+x+7);
      }
    }
  }
  for (const gray of [new Uint8ClampedArray(width*height).fill(255),new Uint8ClampedArray(width*height).fill(48),text]) {
    const original = gray.slice();
    assert.equal(enhanceFaint(gray,width,height),false);
    assert.deepEqual(gray,original);
  }
});
