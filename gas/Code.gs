const HEADERS = {
  主檔: ['場次','門市','條碼','品名','帳面數量','貨號'],
  場次: ['場次代碼','場次名稱','門市','模式','建立者','建立時間','狀態','結束時間','結束者'],
  刷讀明細: ['時間','場次','門市','盤點人','區域','裝置','條碼','品名','數量','id','更新時間','狀態','原始條碼'],
  條碼對照: ['條碼','SKU','商品名稱'],
  彙總: ['場次','門市','條碼','品名','帳面數量','實盤數量','差異','狀態','盤點人數','最後更新']
};
const DETAIL_ID_INDEX = HEADERS.刷讀明細.indexOf('id');
const clean = value => String(value == null ? '' : value).trim();
const stamp = value => new Date(value).toISOString();
const taipeiTime = value => Utilities.formatDate(new Date(value),'Asia/Taipei','yyyy-MM-dd HH:mm:ss');
const readTaipeiTime = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d /.test(value) ?
  stamp(value.replace(' ', 'T') + '+08:00') : stamp(value);
const byBarcode = (a, b) => a.barcode.localeCompare(b.barcode);
function locked(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const result = work();
    SpreadsheetApp.flush();
    return result;
  } finally { lock.releaseLock(); }
}
function inventoryBook() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SPREADSHEET_ID');
  const book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error('請先執行 setup');
  return book;
}
function sheets(readOnly, ...names) {
  const book = inventoryBook();
  return Object.fromEntries(Object.entries(HEADERS).filter(([name]) => !names.length || names.includes(name)).map(([name, headers]) => {
    const sheet = book.getSheetByName(name) || book.insertSheet(name);
    if (!sheet.getLastRow()) {
      ensureSize(sheet, 1, headers.length);
      sheet.getRange(1,1,1,headers.length).setValues([headers]).setFontWeight('bold').setBackground('#e5f1ee');
      sheet.setFrozenRows(1);
    } else if (name === '主檔' && sheet.getRange(1,1).getValues()[0][0] === '門市') {
      sheet.insertColumnBefore(1);
      sheet.getRange(1,1).setValue('場次').setFontWeight('bold').setBackground('#e5f1ee');
      sheet.setFrozenRows(1);
    } else if (name === '場次' && !readOnly && sheet.getLastColumn() < headers.length) {
      // 這項舊版遷移會更新歷史場次，只在持鎖時執行。
      ensureSize(sheet,1,headers.length);
      sheet.getRange(1,8,1,2).setValues([headers.slice(7)]).setFontWeight('bold').setBackground('#e5f1ee');
      // 舊版允許同一門市開多個場次。保留最後建立的場次及所有歷史明細。
      const rows = sheet.getDataRange().getValues();
      const openStores = new Set();
      const endedAt = taipeiTime(Date.now());
      for (let i = rows.length - 1; i > 0; i--) {
        const store = clean(rows[i][2]);
        if (rows[i][6] !== '進行中') continue;
        if (openStores.has(store)) sheet.getRange(i+1,7,1,3).setValues([['已結束',endedAt,'系統']]);
        openStores.add(store);
      }
    } else if (name === '條碼對照' && sheet.getLastColumn() < headers.length) {
      ensureSize(sheet,1,headers.length);
      sheet.getRange(1,3).setValue(headers[2]).setFontWeight('bold').setBackground('#e5f1ee');
    } else if (name === '刷讀明細') {
      migrateDetails(sheet,headers);
    }
    return [name, sheet];
  }));
}
function migrateDetails(sheet, headers) {
  const previous = sheet.getRange(1,1,1,sheet.getLastColumn()).getValues()[0];
  const legacy = headers.slice(0,-1);
  const withoutZone = legacy.filter(header => header !== '區域');
  if (headers.every((header,index) => header === previous[index])) return;
  if (!legacy.every((header,index) => header === previous[index])) {
    const oldFourthColumn = withoutZone.every((header,index) => header === previous[index < 3 ? index : index + 1]);
    if (oldFourthColumn && previous[3] === '區域') {
      sheet.moveColumns(sheet.getRange(1,5),4);
    } else {
      if (oldFourthColumn) sheet.deleteColumn(4);
      else if (!withoutZone.every((header,index) => header === previous[index])) return;
      sheet.insertColumnBefore(5);
      sheet.getRange(1,5).setValue('區域').setFontWeight('bold').setBackground('#e5f1ee');
    }
  }
  ensureSize(sheet,1,headers.length);
  sheet.getRange(1,headers.length).setValue(headers[headers.length-1]).setFontWeight('bold').setBackground('#e5f1ee');
}
function setup() {
  return locked(() => {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    if (book) PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', book.getId());
    sheets();
  });
}
function ensureSize(sheet, rows, cols) {
  if (rows > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (cols > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
}
function write(sheet, start, rows, textCols) {
  if (!rows.length) return;
  ensureSize(sheet, start + rows.length - 1, rows[0].length);
  for (const col of textCols) sheet.getRange(start,col,rows.length,1).setNumberFormat('@');
  sheet.getRange(start,1,rows.length,rows[0].length).setValues(rows.map(row =>
    row.map(value => typeof value === 'string' && /^[=']/.test(value) ? "'" + value : value)));
}
function replaceRows(sheet, rows, cols) {
  const previous = sheet.getLastRow();
  write(sheet, 2, rows, cols);
  if (previous > rows.length + 1) sheet.getRange(rows.length + 2, 1, previous - rows.length - 1, sheet.getLastColumn()).clearContent();
}
const read = sheet => sheet.getDataRange().getValues().slice(1).filter(row => row.some(value => value !== ''));
const deviceId = value => clean(value).split('｜',1)[0];
const barcodeText = value => clean(value).replace(/^(\d+)\.0+$/, '$1');
function indexMaster(rows) {
  const sessions = new Map(), stores = new Map();
  for (const [session, store, code, name, qty, sku] of rows) {
    const barcode = barcodeText(code);
    if (!barcode) continue;
    const scope = clean(session);
    const index = scope ? sessions : stores;
    const key = scope || clean(store);
    if (!index.has(key)) index.set(key,new Map());
    index.get(key).set(barcode,{barcode,name:clean(name),bookQty:Number(qty) || 0,sku:clean(sku)});
  }
  return {sessions,stores};
}
function masterFor({sessions,stores}, code, store) {
  if (sessions.has(code)) return {master:sessions.get(code),source:'session'};
  const master = new Map([...(stores.get('') || []), ...(stores.get(store) || [])]);
  return {master,source:master.size ? 'store' : 'none'};
}
function asSession([code,name,store,mode,createdBy,createdAt,status,endedAt,endedBy]) {
  return {code,name,store,mode,createdBy,createdAt:createdAt ? readTaipeiTime(createdAt) : '',status,
    endedAt:endedAt ? readTaipeiTime(endedAt) : '',endedBy:clean(endedBy)};
}
const openForStore = (rows,store) => rows.find(row => clean(row[2]) === store && row[6] === '進行中');
function openSessionResult(s,row) {
  if (!row) return {session:null,masterCount:0};
  const session = asSession(row);
  const masterCount = session.mode === 'master' ?
    masterFor(indexMaster(read(s.主檔)),session.code,session.store).master.size : 0;
  return {session,masterCount};
}
function startSession(s,body) {
  const store = clean(body.store);
  const createdBy = clean(body.createdBy);
  if (!store || !createdBy) throw new Error('場次資料不完整');
  const rows = read(s.場次);
  const open = openForStore(rows,store);
  if (open) return {...openSessionResult(s,open),joined:true};
  if (!['master','none'].includes(body.mode)) throw new Error('場次資料不完整');
  const time = taipeiTime(Date.now());
  const date = time.slice(0,10);
  const prefixes = new Map([['萬年總店','WN'],['華山','HS'],['夢時代','DM'],['武昌','WC'],['大江','DJ']]);
  const codes = new Set(rows.map(row => clean(row[0])));
  let code;
  do {
    code = (prefixes.get(store) || 'ST')+'-'+date.replace(/-/g,'')+'-'+Math.random().toString(36).slice(2,10).toUpperCase();
  } while (codes.has(code));
  const row = [code,store+' '+date.replace(/-/g,'/'),store,body.mode,createdBy,time,'進行中','',''];
  write(s.場次,s.場次.getLastRow()+1,[row],[1,6,8]);
  return {...openSessionResult(s,row),joined:false};
}
function endSession(s,body) {
  const code = clean(body.code);
  const endedBy = clean(body.endedBy);
  if (!code || !endedBy) throw new Error('場次資料不完整');
  const rows = s.場次.getDataRange().getValues();
  const index = rows.findIndex((row,i) => i > 0 && clean(row[0]) === code);
  if (index < 0) throw new Error('場次不存在');
  verifyAdminPassword(code,body.password);
  const row = rows[index];
  if (row[6] !== '已結束') {
    row.splice(6,3,'已結束',taipeiTime(Date.now()),endedBy);
    write(s.場次,index+1,[row.slice(0,9)],[1,6,8]);
  }
  return {session:asSession(row)};
}
function asLine([createdAt,session,store,counter,zone,device,barcode,name,qty,id,updatedAt,status,scannedBarcode]) {
  if (typeof createdAt === 'string' && /^\d{4}-\d\d-\d\d /.test(createdAt)) {
    createdAt = stamp(createdAt.replace(' ', 'T') + '+08:00');
  }
  barcode = barcodeText(barcode);
  scannedBarcode = clean(scannedBarcode);
  const trace = scannedBarcode && scannedBarcode !== barcode ? {scannedBarcode} : {};
  return {...trace,createdAt,session,store,counter,zone:clean(zone),device,barcode,name,qty:Number(qty),id,
    updatedAt: stamp(updatedAt),deleted:status === '已刪除'};
}
function asRow(line) {
  return [taipeiTime(line.createdAt),
    line.session,line.store,line.counter,line.zone,line.device,line.barcode,line.name,line.qty,line.id,
    line.updatedAt,line.deleted ? '已刪除' : '有效',line.scannedBarcode || ''];
}
function itemStatus(bookQty, count) {
  if (bookQty === '') return '主檔查無';
  if (!count) return '未盤';
  return count > bookQty ? '盤盈' : count < bookQty ? '盤虧' : '相符';
}
function barcodeLookup(entries, same = (a,b) => a === b) {
  const exact = new Map(entries), uppercase = new Map();
  for (const [barcode,value] of exact) {
    const key = barcode.toUpperCase();
    uppercase.set(key,uppercase.has(key) && !same(uppercase.get(key),value) ? undefined : value);
  }
  return code => {
    const alternate = /^0\d{12}$/.test(code) ? code.slice(1) : /^\d{12}$/.test(code) ? '0' + code : '';
    return exact.get(code) || (alternate && exact.get(alternate)) || uppercase.get(code.toUpperCase());
  };
}
function calculateSummary(session, lines, master, device, findAlias) {
  const compare = session && session.mode === 'master';
  const findProduct = barcodeLookup(master);
  const groups = ['counter','device','zone'];
  const buckets = groups.map(() => new Map());
  const items = new Map(), aliasNames = new Map();
  const details = [], tombstones = [];
  const deviceNames = new Map();
  let qty = 0;
  let updatedAt = '';
  for (const line of lines) {
    if (line.updatedAt > updatedAt) updatedAt = line.updatedAt;
    if (line.deleted) { tombstones.push(line); continue; }
    details.push(line);
    const direct = compare && findProduct(line.barcode);
    const alias = direct ? undefined : findAlias(line.barcode);
    const product = direct || (compare && alias && findProduct(alias.sku));
    const barcode = product ? product.barcode : alias?.sku || line.barcode;
    if (!items.has(barcode)) items.set(barcode, {barcode, name: product ? product.name : line.name || '',
      bookQty: product ? product.bookQty : '', countedQty:0, mineQty:0, counters:new Set(), updatedAt:''});
    const item = items.get(barcode);
    if (!product && alias?.name && !aliasNames.has(barcode)) aliasNames.set(barcode,alias.name);
    if (!product && alias && !item.name) item.name = line.name || '';
    item.countedQty += line.qty;
    if (deviceId(line.device) === deviceId(device)) item.mineQty += line.qty;
    item.counters.add(line.counter);
    if (line.updatedAt > item.updatedAt) item.updatedAt = line.updatedAt;
    qty += line.qty;
    groups.forEach((key, index) => {
      const bucket = buckets[index];
      const value = key === 'device' ? deviceId(line.device) : line[key] || '';
      if (key === 'device' && line.device.includes('｜')) deviceNames.set(value,line.device);
      if (!bucket.has(value)) bucket.set(value, {[key]:value, lines:0,qty:0});
      bucket.get(value).lines++;
      bucket.get(value).qty += line.qty;
    });
  }
  const totals = {lines:details.length, qty, items:items.size};
  if (compare) for (const product of master.values()) {
    if (!items.has(product.barcode)) items.set(product.barcode, {...product,countedQty:0,mineQty:0,counters:new Set(),updatedAt:''});
  }
  const [byCounter,byDevice,zones] = buckets.map(bucket => [...bucket.values()]);
  const byZone = zones.map(row => ({...row,zone:row.zone || '未填區域'}));
  return {session, totals, byCounter, byZone, byDevice:byDevice.map(row => ({...row,device:deviceNames.get(row.device) || row.device})), details, tombstones, updatedAt,
    items:[...items.values()].sort(byBarcode).map(({counters,...item}) => ({
      ...item, name:item.name || aliasNames.get(item.barcode) || '', counterCount:counters.size, diff:item.bookQty === '' ? '' : item.countedQty - item.bookQty,
      status:compare ? itemStatus(item.bookQty,item.countedQty) : ''
    }))};
}
function summaryAliases(sheet) {
  return barcodeLookup(readAliases(sheet).filter(row => row.alias && row.sku)
    .map(({alias,sku,name}) => [alias,{sku,name}]),(a,b) => a?.sku === b.sku);
}
function sessionSummary(s, code, device) {
  let session = null;
  for (const row of read(s.場次)) {
    if (clean(row[0]) === code) session = asSession(row);
  }
  const lines = read(s.刷讀明細).filter(row => row[DETAIL_ID_INDEX] && row[1] === code).map(asLine);
  if (!session && lines.length) session = {code,store:lines[0].store,mode:'none'};
  if (!session) return calculateSummary(null,[],new Map(),device);
  const master = masterFor(indexMaster(read(s.主檔)),code,session.store).master;
  return calculateSummary(session,lines,master,device,summaryAliases(s.條碼對照));
}
const SUMMARY_REFRESH_STARTED = 'SUMMARY_REFRESH_STARTED';
const SUMMARY_REFRESH_RESUME = 'SUMMARY_REFRESH_RESUME';
const SUMMARY_PENDING_PREFIX = 'SUMMARY_PENDING:';
const SUMMARY_BUDGET_MS = 270000;
const SUMMARY_EXPIRY_MS = 360000;
const compareCodes = (a,b) => a < b ? -1 : a > b ? 1 : 0;

function refreshOpenSummaries() {
  return refreshSummarySections();
}

function refreshSummarySections(onlyCode) {
  const started = Date.now();
  const props = PropertiesService.getScriptProperties();
  const isBusy = () => {
    const previous = props.getProperty(SUMMARY_REFRESH_STARTED);
    return previous !== null && started - Number(previous.split(':')[0]) < SUMMARY_EXPIRY_MS;
  };
  if (isBusy()) return;
  const token = started + ':' + Utilities.getUuid();
  const ownsRefresh = () => props.getProperty(SUMMARY_REFRESH_STARTED) === token;
  const lock = LockService.getDocumentLock();
  if (lock && !lock.tryLock(3000)) return;
  try {
    if (isBusy()) return;
    // Web App 可能沒有 DocumentLock，仍用共用執行標記確認本次更新的所有權。
    props.setProperty(SUMMARY_REFRESH_STARTED,token);
    const book = inventoryBook();
    const [sessions,details,master,aliases,sheet] = ['場次','刷讀明細','主檔','條碼對照','彙總']
      .map(name => book.getSheetByName(name));
    if (![sessions,details,master,aliases,sheet].every(Boolean)) throw new Error('請先執行 setup');

    const pending = props.getProperties();
    const targets = new Map();
    // 先讀場次狀態，再讀明細。已結束場次的明細在標記之後不再接受上傳。
    for (const row of read(sessions)) {
      const code = clean(row[0]);
      const pendingKey = SUMMARY_PENDING_PREFIX + code;
      if (code && (onlyCode ? code === onlyCode && row[6] === '已結束' :
          row[6] === '進行中' || (row[6] === '已結束' && pending[pendingKey]))) {
        targets.set(code,asSession(row));
      }
    }
    if (!targets.size) return;
    const detailRows = details.getDataRange().getValues();
    if (!HEADERS.刷讀明細.slice(0,-1).every((header,index) => detailRows[0][index] === header)) {
      throw new Error('請先執行 setup');
    }
    const groups = new Map([...targets.keys()].map(code => [code,[]]));
    for (const row of detailRows.slice(1)) {
      if (row[DETAIL_ID_INDEX] && groups.has(row[1])) groups.get(row[1]).push(asLine(row));
    }
    const masterRows = master.getDataRange().getValues();
    const legacyMaster = masterRows[0][0] === '門市';
    const masters = indexMaster(masterRows.slice(1).map(row => legacyMaster ? ['',...row] : row));
    const findAlias = summaryAliases(aliases);

    const lastRow = sheet.getLastRow();
    if (!lastRow) throw new Error('請先執行 setup');
    const codes = lastRow > 1 ? sheet.getRange(2,1,lastRow-1,1).getValues().map(([code]) => clean(code)) : [];
    const sections = [...targets.keys()].map(code => {
      const first = codes.indexOf(code);
      if (first < 0) {
        const next = codes.findIndex(other => other && other > code);
        return {code,start:next < 0 ? lastRow+1 : next+2,count:0};
      }
      let end = first + 1;
      while (codes[end] === code) end++;
      if (codes.indexOf(code,end) >= 0) throw new Error('彙總場次列不連續');
      return {code,start:first+2,count:end-first};
    }).sort((a,b) => b.start - a.start || compareCodes(b.code,a.code));

    const resume = onlyCode ? -1 : sections.findIndex(section => section.code === pending[SUMMARY_REFRESH_RESUME]);
    const remaining = sections.slice(Math.max(0,resume));
    let sheetEnd = lastRow;
    const stop = code => {
      if (!ownsRefresh()) return true;
      if (Date.now() - started < SUMMARY_BUDGET_MS) return false;
      if (!onlyCode) props.setProperty(SUMMARY_REFRESH_RESUME,code);
      return true;
    };
    const times = new Map();
    for (const {code,start,count} of remaining) {
      if (stop(code)) return;
      const session = targets.get(code);
      const summary = calculateSummary(session,groups.get(code),masterFor(masters,code,session.store).master,'',findAlias);
      const rows = summary.items.map(item => {
        if (item.updatedAt && !times.has(item.updatedAt)) times.set(item.updatedAt,taipeiTime(item.updatedAt));
        return [code,session.store,item.barcode,item.name,item.bookQty,item.countedQty,item.diff,
          item.status,item.counterCount,times.get(item.updatedAt) || ''];
      });
      if (stop(code)) return;

      const change = rows.length - count;
      const inserted = change > 0 && start+count <= sheetEnd;
      if (inserted) sheet.insertRowsBefore(start+count,change);
      try {
        write(sheet,start,rows,[1,3,10]);
      } catch (error) {
        if (inserted) sheet.deleteRows(start+count,change);
        throw error;
      }
      if (change < 0) sheet.deleteRows(start+rows.length,-change);
      sheetEnd += change;
      SpreadsheetApp.flush();
      if (session.status === '已結束') props.deleteProperty(SUMMARY_PENDING_PREFIX + code);
    }
    if (!onlyCode && ownsRefresh()) props.deleteProperty(SUMMARY_REFRESH_RESUME);
  } finally {
    try {
      if (ownsRefresh()) props.deleteProperty(SUMMARY_REFRESH_STARTED);
    } finally {
      if (lock) lock.releaseLock();
    }
  }
}

function installSummaryTrigger() {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(3000)) throw new Error('正在安裝彙總觸發器，請稍後再試');
  try {
    const summaryTriggers = () => ScriptApp.getProjectTriggers().filter(trigger =>
      trigger.getHandlerFunction() === 'refreshOpenSummaries' && trigger.getEventType() === ScriptApp.EventType.CLOCK);
    const triggers = summaryTriggers();
    if (!triggers.length) ScriptApp.newTrigger('refreshOpenSummaries').timeBased().everyMinutes(10).create();
    for (const trigger of triggers.slice(1)) ScriptApp.deleteTrigger(trigger);
    return {count:summaryTriggers().length};
  } finally {
    lock.releaseLock();
  }
}
function validateLine(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('明細格式錯誤');
  const line = {};
  for (const key of ['id','session','store','counter','device','barcode','name']) {
    if (typeof raw[key] !== 'string' && key !== 'name') throw new Error('欄位錯誤：' + key);
    line[key] = clean(raw[key]);
    if ((!line[key] && key !== 'name') || line[key].length > (key === 'barcode' ? 64 : 500)) throw new Error('欄位錯誤：' + key);
  }
  if (raw.zone !== undefined && (typeof raw.zone !== 'string' || raw.zone.length > 100)) throw new Error('欄位錯誤：zone');
  line.zone = clean(raw.zone);
  if (raw.scannedBarcode !== undefined) {
    if (typeof raw.scannedBarcode !== 'string' || raw.scannedBarcode.length > 64) throw new Error('欄位錯誤：scannedBarcode');
    const scannedBarcode = clean(raw.scannedBarcode);
    if (scannedBarcode && scannedBarcode !== line.barcode) line.scannedBarcode = scannedBarcode;
  }
  if (!Number.isInteger(raw.qty) || raw.qty < 0 || raw.qty > 999999) throw new Error('數量錯誤');
  if (raw.deleted !== undefined && typeof raw.deleted !== 'boolean') throw new Error('狀態錯誤');
  for (const key of ['createdAt','updatedAt']) {
    if (!['string','number'].includes(typeof raw[key]) || !Number.isFinite(new Date(raw[key]).getTime())) throw new Error('時間錯誤');
    line[key] = stamp(raw[key]);
  }
  return {...line,qty:raw.qty,deleted:raw.deleted === true};
}
function upload(s, body) {
  if (!Array.isArray(body.lines) || body.lines.length > 500) throw new Error('每次最多上傳 500 筆');
  const sheet = s.刷讀明細;
  const lines = sheet.getDataRange().getValues().slice(1).map(row => row[DETAIL_ID_INDEX] ? asLine(row) : null);
  const positions = new Map();
  lines.forEach((line,i) => { if (line) positions.set(line.id,i); });
  const ended = new Set(read(s.場次).filter(row => row[6] === '已結束').map(row => clean(row[0])));
  const changes = new Set();
  const acks = [], rejected = [];
  for (const raw of body.lines) {
    let line;
    try { line = validateLine(raw); }
    catch (error) { rejected.push({id:raw && raw.id,error:error.message}); continue; }
    let index = positions.get(line.id);
    if (ended.has(line.session) || (lines[index] && ended.has(lines[index].session))) {
      rejected.push({id:line.id,error:'場次已結束'});
      continue;
    }
    const old = lines[index];
    let status = 'inserted';
    if (old) status = line.updatedAt > old.updatedAt ? 'updated' : line.updatedAt === old.updatedAt ? 'unchanged' : 'stale';
    if (status === 'inserted' || status === 'updated') {
      if (!old) { index = lines.length; positions.set(line.id,index); }
      if (old && old.barcode === line.barcode && old.scannedBarcode && !line.scannedBarcode) {
        line.scannedBarcode = old.scannedBarcode;
      }
      lines[index] = line;
      changes.add(index);
    }
    acks.push({id:line.id,updatedAt:lines[index].updatedAt,status});
  }
  const sorted = [...changes].sort((a,b) => a-b);
  for (let i=0; i<sorted.length;) {
    const start = sorted[i++];
    let end = start + 1;
    while (sorted[i] === end) { i++; end++; }
    write(sheet,start+2,lines.slice(start,end).map(asRow),[1,2,5,7,10,11,13]);
  }
  // 不在上傳時重建「彙總」分頁：整張重寫所有場次會讓寫入持鎖 20 秒以上，造成其他上傳鎖定逾時。
  return {acks,rejected};
}
function readAliases(sheet) {
  return read(sheet).map(([alias,sku,name]) => ({alias:barcodeText(alias),sku:barcodeText(sku),name:clean(name)}));
}
function fetchAliases(sheet, since) {
  const updatedAt = PropertiesService.getScriptProperties().getProperty('ALIASES_UPDATED_AT') || '';
  const count = Math.max(0,sheet.getLastRow()-1);
  if (since !== undefined && since === updatedAt) return {updatedAt,count,unchanged:true};
  return {updatedAt,count,rows:readAliases(sheet)};
}
function uploadAliases(sheet, body) {
  verifyAdminPassword('aliases',body.password);
  if (!Array.isArray(body.rows) || body.rows.length > 30000) throw new Error('條碼對照表格式錯誤，每次最多 30000 筆');
  const entries = new Map();
  for (const row of body.rows) {
    const alias = row && barcodeText(row.alias), sku = row && barcodeText(row.sku);
    if (!alias || !sku || alias.length > 64 || sku.length > 64) throw new Error('條碼對照表欄位錯誤');
    const name = row.name === undefined ? '' : row.name;
    if (typeof name !== 'string' || name.length > 500) throw new Error('商品名稱須為文字且最多 500 字');
    const previous = entries.get(alias);
    if (previous && previous[1] !== sku) throw new Error('同一條碼對應多個貨號：'+alias);
    entries.set(alias,[alias,sku,clean(name) || previous?.[2] || '']);
  }
  replaceRows(sheet,[...entries.values()],[1,2,3]);
  const props = PropertiesService.getScriptProperties();
  const previous = Date.parse(props.getProperty('ALIASES_UPDATED_AT')) || 0;
  const updatedAt = stamp(Math.max(Date.now(),previous+1));
  props.setProperty('ALIASES_UPDATED_AT',updatedAt);
  return {updatedAt,count:entries.size};
}
function route(body, post) {
  if (body.action === 'aliases') return fetchAliases(sheets(true,'條碼對照').條碼對照,body.updatedAt);
  if (post && body.action === 'uploadAliases') return uploadAliases(sheets(false,'條碼對照').條碼對照,body);
  if (!post) {
    switch (body.action) {
      case 'ping': return {version:'1.0',time:stamp(Date.now())};
      case 'master': {
        const s = sheets(true,'場次','主檔');
        const code = clean(body.session);
        const session = code && read(s.場次).find(row => clean(row[0]) === code);
        const {master,source} = masterFor(indexMaster(read(s.主檔)),code,clean(session ? session[2] : body.store));
        return {items:[...master.values()],source,count:master.size};
      }
      case 'openSession': {
        const s = sheets(true,'場次','主檔');
        return openSessionResult(s,openForStore(read(s.場次),clean(body.store)));
      }
      case 'session': {
        const row = read(sheets(true,'場次').場次).find(row => row[0] === clean(body.code));
        return {session:row ? asSession(row) : null};
      }
      case 'summary': return sessionSummary(sheets(true,'主檔','場次','刷讀明細','條碼對照'),clean(body.session),clean(body.device));
    }
    throw new Error('未知的操作');
  }
  if (body.action === 'installSummaryTrigger') return installSummaryTrigger();
  const s = sheets();
  switch (body.action) {
    case 'upload': return upload(s,body);
    case 'master': {
      const code = clean(body.session);
      const session = code && read(s.場次).find(row => clean(row[0]) === code);
      if (!session) throw new Error('場次不存在');
      if (session[6] === '已結束') throw new Error('場次已結束');
      if (!Array.isArray(body.items) || body.replace !== true) throw new Error('主檔格式錯誤');
      if (body.items.length > 30000) throw new Error('每次最多上傳 30000 筆主檔');
      const rows = body.items.map(item => {
        const barcode = item && barcodeText(item.barcode);
        if (!barcode || barcode.length > 64 || !Number.isFinite(Number(item.bookQty))) throw new Error('主檔欄位錯誤');
        return [code,session[2],barcode,clean(item.name),Number(item.bookQty),clean(item.sku)];
      });
      const previous = read(s.主檔);
      if (body.ifMissing && indexMaster(previous).sessions.has(code)) {
        throw new Error('場次已有主檔');
      }
      replaceRows(s.主檔,[...previous.filter(row => clean(row[0]) !== code),...rows],[1,3,6]);
      return {count:rows.length};
    }
    case 'createSession':
    case 'startSession': return startSession(s,body);
    case 'endSession': return endSession(s,body);
    case 'verifyAdmin': {
      const code = clean(body.code);
      if (!code || !read(s.場次).some(row => clean(row[0]) === code)) throw new Error('場次不存在');
      verifyAdminPassword(code,body.password);
      return {verified:true};
    }
  }
  throw new Error('未知的操作');
}
function sha256hex(key) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,key,Utilities.Charset.UTF_8)
    .map(byte => (byte & 255).toString(16).padStart(2,'0')).join('');
}
function verifyAdminPassword(code,password) {
  const cache = typeof CacheService === 'undefined' ? null : CacheService.getScriptCache();
  const props = cache ? null : PropertiesService.getScriptProperties();
  const key = 'admin_end_'+sha256hex(code);
  const raw = cache ? cache.get(key) : props.getProperty(key);
  const now = Date.now();
  const lockoutSeconds = 600;
  const saved = raw && JSON.parse(raw);
  const attempts = saved && saved.until > now ? saved : {count:0};
  if (attempts.count >= 5) throw new Error('嘗試次數過多，請稍後再試');

  let valid = false;
  if (typeof password === 'string' && password &&
      typeof ADMIN_PASSWORD_SALT === 'string' && typeof ADMIN_PASSWORD_SHA256 === 'string') {
    const digest = sha256hex(ADMIN_PASSWORD_SALT+password);
    let difference = digest.length ^ ADMIN_PASSWORD_SHA256.length;
    for (let i = 0; i < digest.length; i++) {
      difference |= digest.charCodeAt(i) ^ ADMIN_PASSWORD_SHA256.charCodeAt(i);
    }
    valid = difference === 0;
  }
  if (valid) {
    if (cache) cache.remove(key);
    else if (raw) props.deleteProperty(key);
    return;
  }

  const failure = JSON.stringify({count:attempts.count+1,until:now+lockoutSeconds*1000});
  if (cache) cache.put(key,failure,lockoutSeconds);
  else props.setProperty(key,failure);
  throw new Error('管理密碼錯誤');
}
function authorize(key) {
  const props = PropertiesService.getScriptProperties();
  const stored = props.getProperty('API_KEY');
  if (stored && key === stored) return;
  if (!stored && typeof API_KEY_SHA256 !== 'undefined' && typeof key === 'string' && key &&
      sha256hex(key) === API_KEY_SHA256) {
    props.setProperty('API_KEY',key);
    return;
  }
  throw new Error('unauthorized');
}
function respond(e, post) {
  let result;
  try {
    const body = post ? JSON.parse(e.postData.contents) : e.parameter || {};
    const work = () => {
      authorize(body.key);
      return {ok:true,...route(body,post)};
    };
    result = post && !['aliases','installSummaryTrigger'].includes(body.action) ? locked(work) : work();
    if (post && body.action === 'endSession' && result.ok && result.session) {
      const code = clean(result.session.code);
      try {
        PropertiesService.getScriptProperties().setProperty(SUMMARY_PENDING_PREFIX + code,'1');
        refreshSummarySections(code);
      } catch (error) {
        Logger.log('結束盤點後的彙總更新失敗');
      }
    }
  } catch (error) { result = {ok:false,error:error.message}; }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}
function doGet(e) { return respond(e,false); }
function doPost(e) { return respond(e,true); }
