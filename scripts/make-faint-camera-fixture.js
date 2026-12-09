const {openSync,writeSync,closeSync} = require('node:fs');
const path = require('node:path');
const {faintLabel} = require('../tests/fixtures/faint-label');

const width = 1280, height = 720;
const gray = faintLabel({bcid:'code128',text:'20260307022-SMP',ink:160,surround:40,width,height});
const luma = Buffer.from(gray.map(value => 16+Math.round(value*219/255)));
const chroma = Buffer.alloc(width*height/2,128);
const fd = openSync(path.join(__dirname,'../tests/fixtures/code128-faint-camera.y4m'),'w');
try {
  writeSync(fd,`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\n`);
  for (let frame = 0; frame < 30; frame++) {
    writeSync(fd,'FRAME\n');
    writeSync(fd,luma);
    writeSync(fd,chroma);
  }
} finally {
  closeSync(fd);
}
