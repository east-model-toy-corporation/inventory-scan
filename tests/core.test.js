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
