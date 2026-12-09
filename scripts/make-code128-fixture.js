const {execFileSync} = require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const bwip = require('bwip-js');

async function main() {
  const temp = mkdtempSync(path.join(tmpdir(),'inventory-code128-'));
  try {
    const png = path.join(temp,'code128.png');
    writeFileSync(png,await bwip.toBuffer({bcid:'code128',text:'20260308009-SMP',scale:1,height:12}));
    // Composite bwip's transparent PNG onto white before converting to camera YUV.
    execFileSync('ffmpeg',[
      '-y','-loglevel','error','-f','lavfi','-i','color=white:s=1280x720',
      '-i',png,'-filter_complex','[0][1]overlay=(W-w)/2:(H-h)/2:format=rgb,format=yuv420p',
      '-frames:v','15',path.join(__dirname,'../tests/fixtures/code128.y4m')
    ],{stdio:'inherit'});
    const fixtures = path.join(__dirname,'../tests/fixtures');
    execFileSync('ffmpeg',[
      '-y','-loglevel','error','-loop','1','-i',path.join(fixtures,'code128-dark-label-portrait.png'),
      '-pix_fmt','yuv420p','-frames:v','30',path.join(fixtures,'code128-dark-label-portrait.y4m')
    ],{stdio:'inherit'});
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
