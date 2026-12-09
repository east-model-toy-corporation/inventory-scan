const bwip = require('bwip-js');

function faintLabel({bcid,text,ink,surround,width = 720,height = 200,moduleWidth = 3,seed = 1729}) {
  const [{sbs}] = bwip.raw({bcid,text});
  const barsWidth = sbs.reduce((total,run) => total+run,0)*moduleWidth;
  const start = Math.floor((width-barsWidth)/2);
  const margin = 10;
  const label = new Uint8ClampedArray(width).fill(surround);
  label.fill(240,start-margin,start+barsWidth+margin);
  const bars = label.slice();
  let x = start;
  for (const [index,run] of sbs.entries()) {
    const end = x+run*moduleWidth;
    if (index%2 === 0) bars.fill(ink,x,end);
    x = end;
  }
  const gray = new Uint8ClampedArray(width*height);
  const center = height/2;
  for (let y = 0; y < height; y++) {
    const distance = Math.abs(y-center);
    const row = distance < 58 ? bars : distance < 76 ? label : null;
    for (let x = 0; x < width; x++) {
      const blurred = row ? (row[x]*6+row[Math.max(0,x-1)]+row[Math.min(width-1,x+1)])/8 : surround;
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      gray[y*width+x] = blurred+(seed >>> 29)-3;
    }
  }
  return gray;
}

module.exports = {faintLabel};
