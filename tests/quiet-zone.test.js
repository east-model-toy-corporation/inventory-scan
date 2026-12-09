const {test} = require('node:test');
const assert = require('node:assert/strict');
const bwip = require('bwip-js');
const z = require('../vendor/zxing-library.min.js');
const {repairQuietZone} = require('../js/scanner');

const width = 720, height = 200;
function darkLabel(bcid,text,moduleWidth) {
  const [{sbs}] = bwip.raw({bcid,text});
  const barsWidth = sbs.reduce((sum,run) => sum+run,0)*moduleWidth;
  const start = Math.floor((width-barsWidth)/2);
  const margin = 8*moduleWidth;
  const gray = new Uint8ClampedArray(width*height).fill(40);
  for (let y = 25; y < height-25; y++) {
    const row = y*width;
    gray.fill(255,row+start-margin,row+start+barsWidth+margin);
    if (y < 45 || y >= height-45) continue;
    let x = row+start;
    for (const [index,run] of sbs.entries()) {
      const end = x+run*moduleWidth;
      if (index%2 === 0) gray.fill(0,x,end);
      x = end;
    }
  }
  return gray;
}

function read(gray) {
  const reader = new z.MultiFormatReader();
  reader.setHints(new Map([
    [z.DecodeHintType.POSSIBLE_FORMATS,[z.BarcodeFormat.CODE_128,z.BarcodeFormat.EAN_13]],
    [z.DecodeHintType.TRY_HARDER,true]
  ]));
  const source = new z.RGBLuminanceSource(gray,width,height);
  return reader.decodeWithState(new z.BinaryBitmap(new z.HybridBinarizer(source))).getText();
}

test('quiet-zone repair makes a Code128 label on a dark background readable',() => {
  const barcode = '20260307022-SMP';
  const gray = darkLabel('code128',barcode,2);
  assert.throws(() => read(gray),z.NotFoundException);
  assert.equal(repairQuietZone(gray,width,height),true);
  assert.equal(read(gray),barcode);
  assert.equal(gray[0],255);
  assert.equal(gray[gray.length-1],255);
});

test('quiet-zone repair leaves flat, isolated-edge and random-noise frames untouched',() => {
  const flat = new Uint8ClampedArray(width*height).fill(40);
  const edges = flat.slice();
  for (let y = 0; y < height; y++) edges.fill(255,y*width+180,y*width+540);
  let seed = 17;
  const noise = Uint8ClampedArray.from(flat,() => {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    return seed >>> 24;
  });
  for (const image of [flat,edges,noise]) {
    const original = image.slice();
    assert.equal(repairQuietZone(image,width,height),false);
    assert.deepEqual(image,original);
  }
});

test('an EAN-13 label is still readable after quiet-zone repair',() => {
  const barcode = '4904810049586';
  const gray = darkLabel('ean13',barcode,2);
  assert.equal(repairQuietZone(gray,width,height),true);
  assert.equal(read(gray),barcode);
});
