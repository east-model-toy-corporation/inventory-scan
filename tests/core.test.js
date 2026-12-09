const {test} = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core');

const guide = {left:40,top:30,width:240,height:120};

test('guide maps to a landscape stream in a landscape preview',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:1280,videoH:720,boxW:320,boxH:180,guide}),
    {x:160,y:120,width:960,height:480});
});

test('guide maps into the visible middle of a portrait stream in a landscape preview',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:720,videoH:1280,boxW:320,boxH:180,guide}),
    {x:90,y:505,width:540,height:270});
});

test('guide maps into the visible middle of a landscape stream in a portrait preview',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:1280,videoH:720,boxW:180,boxH:360,
    guide:{left:15,top:90,width:150,height:180}}),{x:490,y:180,width:300,height:360});
});

test('guide extending outside the source is clamped on every side',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:1280,videoH:720,boxW:320,boxH:180,
    guide:{left:-10,top:-10,width:340,height:200}}),{x:0,y:0,width:1280,height:720});
});

test('parseMaster handles BOM, aliases and barcode representations; the last duplicate wins',() => {
  const items = C.parseMaster([
    ['\uFEFF  JAN','商品名稱','庫存','sku'],
    ['000123','舊品名','1','OLD'],
    [],
    ['', '無條碼', '5'],
    [4904810049586,'模型甲',3,'A'],
    ['4.90481E+12','模型乙',2,'B'],
    ['000123','新品名','1,200','NEW']
  ]);
  assert.deepEqual(items,[
    {barcode:'000123',name:'新品名',bookQty:1200,sku:'NEW'},
    {barcode:'4904810049586',name:'模型甲',bookQty:3,sku:'A'},
    {barcode:'4.90481E+12',name:'模型乙',bookQty:2,sku:'B'}
  ]);
});

test('findProduct matches UPC-A and zero-prefixed EAN-13, with exact matches preferred',() => {
  const upc = {barcode:'123456789012'}, ean = {barcode:'0123456789012'};
  assert.equal(C.findProduct(C.masterIndex([upc]),ean.barcode),upc);
  assert.equal(C.findProduct(C.masterIndex([ean]),upc.barcode),ean);
  assert.equal(C.findProduct(C.masterIndex([ean,upc]),upc.barcode),upc);
  assert.equal(C.findProduct(C.masterIndex([ean]),'1123456789012'),undefined);
});

test('upsertScan increments the existing line only within its scope',() => {
  const scope = {session:'S1',store:'萬年總店',counter:'小林',device:'D1'};
  const first = C.upsertScan([],scope,'000123','模型',2,1000);
  const updated = C.upsertScan([first],scope,'000123','模型',3,2000);
  assert.equal(updated.id,first.id);
  assert.equal(updated.createdAt,first.createdAt);
  assert.ok(updated.updatedAt > first.updatedAt);
  assert.equal(updated.qty,5);
  assert.equal(updated.dirty,true);
  const otherCounter = C.upsertScan([updated],{...scope,counter:'小陳'},'000123','模型',1,3000);
  assert.notEqual(otherCounter.id,first.id);
  assert.equal(otherCounter.qty,1);
});

test('scans accumulate by zone and legacy lines belong to the blank zone',() => {
  const scope = {session:'S1',store:'萬年總店',counter:'小林',device:'D1'};
  const legacy = C.upsertScan([],scope,'123','模型',1,1000);
  delete legacy.zone;
  const blank = C.upsertScan([legacy],{...scope,zone:''},'123','模型',1,2000);
  const first = C.upsertScan([blank],{...scope,zone:'A-01'},'123','模型',2,3000);
  const second = C.upsertScan([blank,first],{...scope,zone:'B-02'},'123','模型',3,4000);
  const again = C.upsertScan([blank,first,second],{...scope,zone:'A-01'},'123','模型',4,5000);
  assert.equal(blank.id,legacy.id);
  assert.equal(new Set([blank.id,first.id,second.id]).size,3);
  assert.equal(again.id,first.id);
  assert.equal(again.qty,6);
});

test('sessionCode includes store prefix, local MMDD and an unambiguous suffix',() => {
  const date = new Date(2026,10,24);
  assert.match(C.sessionCode('萬年總店',date),/^WN-1124-[A-HJ-NP-Z2-9]{3}$/);
  assert.match(C.sessionCode('自訂門市',date),/^ST-1124-[A-HJ-NP-Z2-9]{3}$/);
});

test('csv starts with a UTF-8 BOM and retains leading zeros and escaped fields',() => {
  const csv = C.csv([['條碼','品名'],['000123','模型,"甲"']]);
  assert.deepEqual([...Buffer.from(csv).subarray(0,3)],[0xef,0xbb,0xbf]);
  assert.equal(csv,'\uFEFF條碼,品名\r\n000123,"模型,""甲"""');
});

test('searchMaster matches all terms across name, barcode and SKU and caps results',() => {
  const first = {name:'Tomica 合金工程車',barcode:'4904810049586',sku:'ENG-A'};
  const second = {name:'Tomica 合金消防車',barcode:'4904810049807',sku:'FIRE-B'};
  const items = [first,second];
  assert.deepEqual(C.searchMaster(items,'  tOmIcA  工程 '),[first]);
  assert.deepEqual(C.searchMaster(items,'0498 fire-b'),[second]);
  assert.deepEqual(C.searchMaster(items,'合金',1),[first]);
  assert.deepEqual(C.searchMaster(items,'工程 FIRE-B'),[]);
  assert.deepEqual(C.searchMaster(items,'  '),[]);
});

test('itemStatus distinguishes an uncounted item from a counted shortage',() => {
  assert.equal(C.itemStatus(5,6),'盤盈');
  assert.equal(C.itemStatus(5,1),'盤虧');
  assert.equal(C.itemStatus(5,5),'相符');
  assert.equal(C.itemStatus(5,0),'未盤');
  assert.equal(C.itemStatus('',1),'主檔查無');
});

test('no-master summaries and exports label counted items 無主檔',() => {
  const session = {code:'S1',mode:'none',name:'測試場次'};
  const scope = {session:session.code,store:'萬年總店',counter:'小林',device:'D1'};
  const line = C.upsertScan([],scope,'000123','模型',2,1000);
  const master = C.masterIndex([{barcode:'000123',name:'模型',bookQty:5}]);
  const summary = C.summarize(session,[line],master,scope.device);
  assert.equal(summary.items[0].status,'無主檔');
  assert.equal(summary.items[0].diff,'');
  assert.deepEqual(C.exportRows(summary).彙總,[
    ['條碼','品名','帳面','實盤','差異','狀態','場次名稱'],
    ['000123','模型','',2,'','無主檔','測試場次']
  ]);
});

test('filterSummaryItems matches all terms across barcode and name',() => {
  const first = {barcode:'490123-SMP',name:'Tomica 工程車'};
  const second = {barcode:'490456',name:'Tomica 消防車'};
  const items = [first,second];
  assert.deepEqual(C.filterSummaryItems(items,''),items);
  assert.deepEqual(C.filterSummaryItems(items,'  '),items);
  assert.deepEqual(C.filterSummaryItems(items,'tOmIcA'),items);
  assert.deepEqual(C.filterSummaryItems(items,'490123'),[first]);
  assert.deepEqual(C.filterSummaryItems(items,'-smp'),[first]);
  assert.deepEqual(C.filterSummaryItems(items,'  490123\t工程  '),[first]);
  assert.deepEqual(C.filterSummaryItems(items,'490123 消防'),[]);
  assert.deepEqual(C.filterSummaryItems(items,'ABC'),[]);
});

test('screenItems shows only counted items and safe fields while export retains book data',() => {
  const session = {code:'S1',mode:'master',name:'測試場次'};
  const scope = {session:session.code,store:'萬年總店',counter:'小林',device:'D1'};
  const master = C.masterIndex([
    {barcode:'A',name:'模型',bookQty:5},
    {barcode:'B',name:'積木',bookQty:3}
  ]);
  const lines = [C.upsertScan([],scope,'A','模型',2,1000),C.upsertScan([],scope,'X','',1,1000)];
  const summary = C.summarize(session,lines,master,scope.device);
  assert.deepEqual(C.screenItems(summary.items),[
    {barcode:'A',name:'模型',countedQty:2,status:''},
    {barcode:'X',name:'',countedQty:1,status:'主檔查無'}
  ]);
  assert.deepEqual(C.screenItems(C.summarize({...session,mode:'none'},lines,master,scope.device).items),[
    {barcode:'A',name:'模型',countedQty:2,status:'無主檔'},
    {barcode:'X',name:'',countedQty:1,status:'無主檔'}
  ]);
  assert.deepEqual(C.exportRows(summary).彙總,[
    ['條碼','品名','帳面','實盤','差異','狀態','場次名稱'],
    ['A','模型',5,2,-3,'盤虧','測試場次'],
    ['B','積木',3,0,-3,'未盤','測試場次'],
    ['X','','',1,'','主檔查無','測試場次']
  ]);
});

test('parses alias CSV with a preamble, leading zeros and both barcode columns',() => {
  const XLSX = require('xlsx');
  const book = XLSX.read('商品資料\n\n狀態,主商品貨號,條碼1,條碼2,商品名稱\nN, 00017 ,00123.0,00999,模型\n\nY,,00333,\nY,00017,00123,',
    {type:'string',raw:true});
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,range:0,defval:''});
  assert.deepEqual(C.parseAliases(rows),[{alias:'00123',sku:'00017',name:'模型'},{alias:'00999',sku:'00017',name:'模型'}]);
  assert.deepEqual(C.parseAliases([['SKU','條碼2'],['B','0002']]),[{alias:'0002',sku:'B',name:''}]);
  assert.throws(() => C.parseAliases([['貨號','條碼'],['A','0001'],['B','0001.0']]),/多個貨號：0001/);
  assert.throws(() => C.parseAliases([...Array.from({length:20},() => []),['SKU','條碼']]),/找不到/);
});

test('resolves direct master, alias, then suffix and uses UPC alternates',() => {
  const items = ['BASE','BASE-SMP','MATCH-SMP','VARIANT-SMP','0002','0123456789012'].map(barcode => ({barcode}));
  const indexes = {master:C.masterIndex(items),suffixes:C.suffixIndex(items)};
  const aliases = C.aliasIndex([['BASE','0002'],['MATCH','0002','對照品名'],['0123456789012','0002'],
    ['0987654321098','123456789012'],['MISSING','INTERNAL']].map(([alias,sku,name]) => ({alias,sku,name})));
  assert.equal(C.resolveScan('BASE',aliases,indexes).product.barcode,'BASE');
  assert.equal(C.resolveScan('123456789012',aliases,indexes).product.barcode,'0123456789012');
  assert.equal(C.resolveScan('MATCH',aliases,indexes).barcode,'0002');
  assert.equal(C.resolveScan('VARIANT',aliases,indexes).barcode,'VARIANT-SMP');
  assert.equal(C.resolveScan('987654321098',aliases,indexes).product.barcode,'0123456789012');
  assert.equal(C.resolveScan('MISSING',aliases,indexes).product,undefined);

  const scan = C.resolveScan('MATCH',aliases);
  assert.equal(scan.aliasName,'對照品名');
  const line = C.upsertScan([],{device:'device'},scan.barcode,'',1,100,'MATCH');
  assert.equal(line.barcode,'0002');
  assert.equal(line.scannedBarcode,'MATCH');
  assert.equal(C.upsertScan([line],{device:'device'},'0002','',1,101).scannedBarcode,'MATCH');
  assert.equal(C.upsertScan([],{device:'device'},'0002','',1,101).scannedBarcode,undefined);
  const seen = new Map();
  assert.equal(C.deduped(seen,scan.barcode,'camera',1500,100),false);
  assert.equal(C.deduped(seen,'0002','camera',1500,101),true);
});

test('matches alphanumeric barcodes without changing master, alias, or scan spelling',() => {
  const items = ['806334B','PT-sp80','260918-2S','HRC-05','PR640390'].map(barcode => ({barcode}));
  const indexes = {master:C.masterIndex(items),suffixes:C.suffixIndex(items)};
  const aliases = C.aliasIndex([{alias:'Vendor-05',sku:'hrc-05'},{alias:'Pt-SP80',sku:'OTHER'}]);

  for (const [raw,barcode] of [['806334b','806334B'],['pt-sp80','PT-sp80'],
    ['260918-2s','260918-2S'],['pr640390','PR640390']]) {
    assert.equal(C.resolveScan(raw,aliases,indexes).barcode,barcode);
  }
  assert.equal(C.resolveScan('VENDOR-05',aliases,indexes).product.barcode,'HRC-05');
  assert.equal(C.resolveScan('VENDOR-05',aliases,indexes).barcode,'HRC-05');
  assert.equal(C.resolveScan('vendor-05',aliases).barcode,'hrc-05');
  assert.equal(C.resolveScan('hrc',aliases,indexes).barcode,'HRC-05');
  assert.equal(C.resolveScan('not-found-2s',aliases,indexes).barcode,'not-found-2s');
});

test('keeps exact case matches and leaves ambiguous case-insensitive matches unresolved',() => {
  const items = ['AbC-05','ABC-05'].map(barcode => ({barcode}));
  const indexes = {master:C.masterIndex(items),suffixes:C.suffixIndex(items)};
  const aliases = C.aliasIndex([{alias:'Vendor',sku:'AbC-05'},{alias:'VENDOR',sku:'ABC-05'}]);
  assert.equal(C.resolveScan('AbC-05',aliases,indexes).product,items[0]);
  assert.equal(C.resolveScan('ABC-05',aliases,indexes).product,items[1]);
  assert.equal(C.resolveScan('abc-05',aliases,indexes).product,undefined);
  assert.deepEqual(C.resolveScan('abc',aliases,indexes).variants,items);
  assert.equal(C.resolveScan('VENDOR',aliases,indexes).product,items[1]);
  assert.equal(C.resolveScan('vendor',aliases,indexes).product,undefined);
});


test('summary maps historical aliases while preserving direct master matches and stored details',() => {
  const master = C.masterIndex([{barcode:'SKU-1',name:'主檔品名',bookQty:5},
    {barcode:'0123456789012',name:'直接命中',bookQty:1}]);
  const aliases = C.aliasIndex(C.parseAliases([
    ['SKU','條碼','條碼2','品名'],
    ['sku-1','TEMP','123456789012','對照品名'],['SKU-2','OLD','','主檔外'],['SKU-3','OTHER','','備用品名']
  ]));
  const session = {code:'S1',mode:'master'};
  const lines = [['temp',2,'舊品名'],['SKU-1',3,''],['123456789012',1,''],['OLD',4,''],['OTHER',1,'明細品名']]
    .map(([barcode,qty,name]) => ({session:session.code,device:'D1',barcode,qty,name}));
  const original = structuredClone(lines);
  const result = C.summarize(session,lines,master,'D1',aliases);
  assert.deepEqual(result.items.map(({barcode,name,countedQty,status}) => [barcode,name,countedQty,status]),[
    ['0123456789012','直接命中',1,'相符'],['SKU-1','主檔品名',5,'相符'],
    ['SKU-2','主檔外',4,'主檔查無'],['SKU-3','明細品名',1,'主檔查無']
  ]);
  assert.deepEqual(result.details,original);
  assert.deepEqual(lines,original);
});

test('dropSTarget strips one S or -S and resolves only master and alias matches',() => {
  const item = {barcode:'ABC-1',name:'商品甲'};
  const ean = {barcode:'0123456789012',name:'商品乙'};
  const shortSku = {barcode:'112345678901',name:'商品丙'};
  const items = [item,ean,shortSku,{barcode:'SAMPLE-SMP'}];
  const indexes = {master:C.masterIndex(items),suffixes:C.suffixIndex(items)};
  const aliases = C.aliasIndex([
    {alias:'VENDOR',sku:item.barcode},
    {alias:'0987654321098',sku:'0112345678901'},
    {alias:'MISSING',sku:'ABSENT'}
  ]);

  for (const raw of ['ABC-1S','ABC-1-S','ABC-1s','ABC-1-s','VENDORS']) {
    assert.equal(C.dropSTarget(raw,aliases,indexes),item,raw);
  }
  assert.equal(C.dropSTarget('123456789012S',aliases,indexes),ean);
  assert.equal(C.dropSTarget('987654321098S',aliases,indexes),shortSku);
  for (const raw of ['ABC-1','ABSENTS','MISSINGS','SAMPLES','S','-s','']) {
    assert.equal(C.dropSTarget(raw,aliases,indexes),undefined,raw);
  }
});

test('cover maps the guide against the actual centred 55% video box',() => {
  // The 400px preview starts at x=0 and the 220px video starts at x=90.
  assert.deepEqual(C.guideToVideoRect({videoW:720,videoH:1280,boxW:220,boxH:220,
    guide:{left:30-90,top:55,width:340,height:110}}),{x:0,y:460,width:720,height:360});
});

test('contain maps only the intersection with the centred video content',() => {
  const box = {videoW:640,videoH:480,boxW:320,boxH:180,fit:'contain'};
  assert.deepEqual(C.guideToVideoRect({...box,guide:{left:20,top:30,width:80,height:60}}),
    {x:0,y:80,width:160,height:160});
  assert.deepEqual(C.guideToVideoRect({...box,guide:{left:0,top:0,width:30,height:180}}),
    {x:0,y:0,width:0,height:480});
});

test('fill maps and clamps each axis independently',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:640,videoH:480,boxW:320,boxH:120,fit:'fill',
    guide:{left:-20,top:20,width:120,height:130}}),{x:0,y:80,width:200,height:400});
});

test('cover clamps to the visible box even if there are source pixels outside it',() => {
  assert.deepEqual(C.guideToVideoRect({videoW:720,videoH:1280,boxW:360,boxH:180,
    guide:{left:-10,top:-30,width:400,height:260}}),{x:0,y:460,width:720,height:360});
});
