(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InvCore = factory();
})(typeof self === 'undefined' ? this : self, function () {
  const clean = value => String(value == null ? '' : value).trim();
  const random = (length, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') =>
    Array.from({length}, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  const pad = value => String(value).padStart(2,'0');
  const dateParts = date => [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate()),pad(date.getHours()),pad(date.getMinutes())];
  const taipeiDate = date => new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
  const sessionName = session => session.name || (session.createdAt ?
    session.store+' '+taipeiDate(new Date(session.createdAt)) : session.store);
  function sessionCode(store, date = new Date()) {
    const initials = new Map([['萬年總店','WN'],['華山','HS'],['夢時代','DM'],['武昌','WC'],['大江','DJ']]);
    const parts = dateParts(date);
    return (initials.get(store) || clean(store).replace(/[^a-z0-9]/gi,'').slice(0,4).toUpperCase() || 'ST') +
      '-' + parts.slice(1,3).join('') + '-' + random(3);
  }
  function barcodeText(value) {
    if (typeof value === 'number' && Number.isInteger(value)) return value.toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:0});
    const text = clean(value);
    const match = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d{1,3})$/.exec(text);
    if (!match) return text;
    const digits = match[1] + (match[2] || '');
    const point = match[1].length + Number(match[3]);
    if (point > digits.length || point < 1 || /[1-9]/.test(digits.slice(point))) return text;
    return digits.slice(0,point);
  }
  const uppercaseIndexes = new WeakMap();
  function uppercaseIndex(index, same = (a,b) => a === b) {
    const uppercase = new Map();
    for (const [code,value] of index) {
      const key = code.toUpperCase();
      uppercase.set(key,uppercase.has(key) && !same(uppercase.get(key),value) ? undefined : value);
    }
    return uppercase;
  }
  function indexedMap(entries, same) {
    const index = new Map(entries);
    uppercaseIndexes.set(index,uppercaseIndex(index,same));
    return index;
  }
  const masterIndex = items => indexedMap(items.map(item => [item.barcode,item]));
  const aliasIndex = rows => indexedMap(rows.map(({alias,sku,name = ''}) => [alias,{sku,name}]),
    (a,b) => a?.sku === b.sku);
  const upcAlternate = code => /^0\d{12}$/.test(code) ? code.slice(1) : /^\d{12}$/.test(code) ? '0' + code : '';
  function findExactOrUPC(index, code) {
    const alternate = upcAlternate(code);
    return index.get(code) || (alternate ? index.get(alternate) : undefined);
  }
  function findProduct(master, code) {
    return findExactOrUPC(master,code) ||
      (uppercaseIndexes.get(master) || uppercaseIndex(master)).get(code.toUpperCase());
  }
  function suffixIndex(items) {
    const index = new Map();
    const uppercase = new Map();
    for (const item of items) {
      const code = item.barcode;
      for (let split = code.indexOf('-',1); split !== -1 && split < code.length-1; split = code.indexOf('-',split+1)) {
        const base = code.slice(0,split);
        if (!index.has(base)) index.set(base,[]);
        index.get(base).push(item);
        const key = base.toUpperCase();
        if (!uppercase.has(key)) uppercase.set(key,[]);
        uppercase.get(key).push(item);
      }
    }
    uppercaseIndexes.set(index,uppercase);
    return index;
  }
  function findVariants(suffixes, code) {
    const exact = [...(suffixes.get(code) || []),...(suffixes.get(upcAlternate(code)) || [])];
    return exact.length ? exact : (uppercaseIndexes.get(suffixes)?.get(code.toUpperCase()) || []);
  }
  function parseAliases(rows) {
    const columns = rows.slice(0,20).map(row => {
      const headers = row.map(value => clean(value).toLowerCase());
      return [headers.findIndex(header => ['sku','貨號','主商品貨號'].includes(header)),
        headers.findIndex(header => ['條碼','條碼1'].includes(header)),headers.indexOf('條碼2'),
        headers.findIndex(header => ['商品名稱','品名'].includes(header))];
    });
    const header = columns.findIndex(([sku,first,second]) => sku >= 0 && (first >= 0 || second >= 0));
    if (header < 0) throw new Error('找不到 SKU 或條碼欄位');
    const [skuCol,first,second,nameCol] = columns[header];
    const aliasCols = [first,second];
    const normalize = value => barcodeText(value).replace(/^(\d+)\.0+$/,'$1');
    const entries = new Map(), conflicts = new Set();
    for (const row of rows.slice(header+1)) {
      const sku = normalize(row[skuCol]);
      if (!sku) continue;
      const name = clean(row[nameCol]).slice(0,500);
      for (const col of aliasCols) {
        const alias = normalize(row[col]);
        if (!alias) continue;
        if (alias.length > 64 || sku.length > 64) throw new Error('條碼與貨號最多 64 字');
        const previous = entries.get(alias);
        if (previous && previous.sku !== sku) conflicts.add(alias);
        else entries.set(alias,{alias,sku,name:name || previous?.name || ''});
      }
    }
    if (conflicts.size) throw new Error('同一條碼對應多個貨號：'+[...conflicts].slice(0,5).join('、')+
      (conflicts.size > 5 ? '（共 '+conflicts.size+' 筆）' : ''));
    return [...entries.values()];
  }
  function resolveScan(raw, aliases, indexes) {
    const {master,suffixes} = indexes || {};
    const direct = master && findProduct(master,raw);
    if (direct) return {barcode:direct.barcode,product:direct};
    const alias = findProduct(aliases,raw);
    if (alias) {
      const {sku,name:aliasName} = alias;
      const product = master && findProduct(master,sku);
      return {barcode:product ? product.barcode : sku,product,sku,aliasName};
    }
    const variants = suffixes ? findVariants(suffixes,raw) : [];
    if (variants.length === 1) return {barcode:variants[0].barcode,product:variants[0],variant:true};
    return {barcode:raw,variants};
  }
  function dropSTarget(raw, aliases, indexes) {
    const base = raw.replace(/-?s$/i,'');
    const master = indexes?.master;
    if (!master || !base || base === raw) return undefined;
    return resolveScan(base,aliases,{master}).product;
  }
  function parseMaster(rows, sheet = '') {
    const aliases = [
      ['商品型號','型號','商品條碼','條碼','國際條碼','barcode','jan','ean'],
      ['品名規格','品名','商品名稱','name'],
      ['合計','庫存量','庫存','帳面數量','帳面','數量','qty'],
      ['貨號','sku'], ['單價'], ['庫點'], ['架號']
    ];
    const headerColumns = row => {
      const headers = (row || []).map(value => clean(String(value ?? '').replace(/\uFEFF/g,'')).toLowerCase());
      return aliases.map(options => headers.findIndex(header => options.includes(header)));
    };
    const candidates = rows.slice(0,20).map(headerColumns);
    const header = candidates.findIndex(columns => columns.slice(0,3).every(index => index !== -1));
    if (header === -1) throw new Error('找不到條碼、品名或帳面數量欄位');
    const [code,name,qty,sku,price,location,shelf] = candidates[header];
    const items = new Map(), duplicates = new Set(), locations = new Set(), negativeQty = new Set();
    const report = {headerRow:header+1,sheet,totalRows:rows.length-header-1,skippedTotals:0,blankBarcode:0};
    for (const row of rows.slice(header+1)) {
      if (!row || !row.some(value => clean(value))) continue;
      const barcode = barcodeText(row[code]);
      if (!barcode) { report.blankBarcode++; continue; }
      if (['合計','總計','小計'].includes(barcode)) { report.skippedTotals++; continue; }
      if (barcode.length > 64) throw new Error('條碼最多 64 字');
      const bookQty = Number(clean(row[qty]).replace(/,/g,''));
      if (!Number.isFinite(bookQty)) throw new Error('帳面數量格式錯誤：' + barcode);
      if (bookQty < 0) negativeQty.add(barcode);
      if (items.has(barcode)) duplicates.add(barcode);
      const item = {barcode,name:clean(row[name]),bookQty,sku:clean(row[sku])};
      if (price !== -1) {
        const value = clean(row[price]).replace(/,/g,'');
        const amount = Number(value);
        item.price = value && Number.isFinite(amount) ? amount : value;
      }
      if (location !== -1) {
        item.location = clean(row[location]);
        if (item.location) locations.add(item.location);
      }
      if (shelf !== -1) item.shelf = clean(row[shelf]);
      items.set(barcode,item);
    }
    const result = [...items.values()];
    Object.assign(report,{negativeQty:[...negativeQty],duplicates:[...duplicates],locations:[...locations],
      suffixed:result.filter(item => /.-.+/.test(item.barcode)).length});
    Object.defineProperty(result,'report',{value:report});
    return result;
  }
  const sameScope = (line, scope) => ['session','store','counter','device'].every(key => line[key] === scope[key]) && (line.zone || '') === (scope.zone || '');
  function upsertScan(lines, scope, barcode, name, qty, now = Date.now(), raw = barcode, fallbackName = '') {
    const old = lines.find(line => !line.deleted && line.barcode === barcode && sameScope(line,scope));
    const trace = raw !== barcode && !(old && old.scannedBarcode) ? {scannedBarcode:raw} : {};
    if (old) return editLine(old,{...trace,zone:old.zone || '',qty:old.qty+qty,name:name || old.name || fallbackName},now);
    const createdAt = new Date(now).toISOString();
    return {...scope,zone:scope.zone || '',id:scope.device+'-'+now.toString(36)+'-'+random(8),barcode,name:name || fallbackName,qty,
      ...trace,createdAt,updatedAt:createdAt,deleted:false,dirty:true};
  }
  function editLine(line, patch, now = Date.now()) {
    return {...line,...patch,dirty:true,updatedAt:new Date(Math.max(now,Date.parse(line.updatedAt)+1)).toISOString()};
  }
  function deduped(seen, code, source, windowMs, now = Date.now()) {
    if (source !== 'camera' || !windowMs) return false;
    for (const [key,time] of seen) if (now-time >= windowMs) seen.delete(key);
    if (seen.has(code)) return true;
    seen.set(code,now);
    return false;
  }
  const batch = lines => lines.filter(line => line.dirty).slice(0,200);
  const acknowledged = (line, ack, sent) => line && sent && line.updatedAt === sent.updatedAt &&
    ack.id === line.id && Date.parse(ack.updatedAt) >= Date.parse(line.updatedAt);
  function itemStatus(bookQty, qty) {
    if (bookQty === '') return '主檔查無';
    if (qty === 0) return '未盤';
    return qty > bookQty ? '盤盈' : qty < bookQty ? '盤虧' : '相符';
  }
  const deviceId = value => value.split('｜',1)[0];
  function summarize(session, lines, master, device, aliases = aliasIndex([])) {
    const compare = session.mode === 'master';
    const groups = ['counter','device','zone'];
    const buckets = groups.map(() => new Map());
    const items = new Map(), aliasNames = new Map();
    const details = lines.filter(line => line.session === session.code && !line.deleted);
    const deviceNames = new Map();
    let qty = 0;
    for (const line of details) {
      const direct = compare && findProduct(master,line.barcode);
      const alias = direct ? undefined : findProduct(aliases,line.barcode);
      const product = direct || (compare && alias && findProduct(master,alias.sku));
      const barcode = product ? product.barcode : alias?.sku || line.barcode;
      if (!items.has(barcode)) items.set(barcode,{barcode,name:product ? product.name : line.name || '',
        bookQty:product ? product.bookQty : '',countedQty:0,mineQty:0});
      const item = items.get(barcode);
      if (!product && alias?.name && !aliasNames.has(barcode)) aliasNames.set(barcode,alias.name);
      if (!product && alias && !item.name) item.name = line.name || '';
      item.countedQty += line.qty;
      if (deviceId(line.device) === deviceId(device)) item.mineQty += line.qty;
      qty += line.qty;
      groups.forEach((key,index) => {
        const value = key === 'device' ? deviceId(line.device) : line[key] || '';
        if (key === 'device' && line.device.includes('｜')) deviceNames.set(value,line.device);
        const bucket = buckets[index];
        if (!bucket.has(value)) bucket.set(value,{[key]:value,lines:0,qty:0});
        bucket.get(value).lines++;
        bucket.get(value).qty += line.qty;
      });
    }
    const totals = {lines:details.length,qty,items:items.size};
    if (compare) for (const product of master.values()) {
      if (!items.has(product.barcode)) items.set(product.barcode,{...product,countedQty:0,mineQty:0});
    }
    const [byCounter,byDevice,zones] = buckets.map(bucket => [...bucket.values()]);
    const byZone = zones.map(row => ({...row,zone:row.zone || '未填區域'}));
    return {session,totals,byCounter,byZone,byDevice:byDevice.map(row => ({...row,device:deviceNames.get(row.device) || row.device})),details,
      items:[...items.values()].sort((a,b) => a.barcode.localeCompare(b.barcode)).map(item => ({
        ...item,name:item.name || aliasNames.get(item.barcode) || '',diff:item.bookQty === '' ? '' : item.countedQty-item.bookQty,
        status:compare ? itemStatus(item.bookQty,item.countedQty) : '無主檔'
      }))};
  }
  function screenItems(items) {
    return items.filter(item => item.countedQty > 0 || item.status === '主檔查無')
      .map(({barcode,name,countedQty,status}) => ({barcode,name,countedQty,
        status:status === '主檔查無' || status === '無主檔' ? status : ''}));
  }
  const itemRows = items => [['條碼','品名','帳面','實盤','差異','狀態'],...items.map(item =>
    [item.barcode,item.name,item.bookQty,item.countedQty,item.diff,item.status])];
  const groupRows = (rows,key,label) => [[label,'筆數','件數'],...rows.map(row => [row[key],row.lines,row.qty])];
  function exportRows(summary) {
    const name = sessionName(summary.session);
    const [head,...items] = itemRows(summary.items);
    return {
      彙總:[[...head,'場次名稱'],...items.map(row => [...row,name])],
      明細:[['時間','場次名稱','門市','盤點人','區域','裝置','條碼','品名','數量','原始條碼'],...summary.details.map(line =>
        [line.createdAt,name,line.store,line.counter,line.zone || '',line.device,line.barcode,line.name,line.qty,line.scannedBarcode || ''])],
      依人員:groupRows(summary.byCounter,'counter','盤點人'),
      依區域:groupRows(summary.byZone,'zone','區域')
    };
  }
  function csv(rows) {
    return '\uFEFF'+rows.map(row => row.map(value => {
      const text = String(value == null ? '' : value);
      const safe = typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
      return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g,'""') + '"' : safe;
    }).join(',')).join('\r\n');
  }
  function filename(session, extension, date = new Date()) {
    const parts = dateParts(date);
    return '盤點_'+session.replace(/[\\/:*?"<>|]/g,'-').replace(/\s+/g,'_')+'_'+parts.slice(0,3).join('')+'-'+parts.slice(3).join('')+'.'+extension;
  }
  function searchMaster(items, query, limit = 30) {
    const terms = clean(query).toLowerCase().split(/\s+/).filter(Boolean);
    const results = [];
    if (!terms.length || limit < 1) return results;
    for (const item of items) {
      const text = [item.name,item.barcode,item.sku].join(' ').toLowerCase();
      if (terms.every(term => text.includes(term))) results.push(item);
      if (results.length >= limit) break;
    }
    return results;
  }
  function filterSummaryItems(items, query) {
    const keyword = clean(query).toLowerCase();
    if (!keyword) return items;
    const terms = keyword.split(/\s+/);
    return items.filter(item => {
      const text = [item.barcode,item.name].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }
  function guideToVideoRect({videoW,videoH,boxW,boxH,guide,fit = 'cover'}) {
    if (!(videoW > 0 && videoH > 0 && boxW > 0 && boxH > 0)) {
      return {x:0,y:0,width:0,height:0};
    }
    const aspectScale = fit === 'contain' ? Math.min : Math.max;
    const scale = aspectScale(boxW/videoW,boxH/videoH);
    const scaleX = fit === 'fill' ? boxW/videoW : scale;
    const scaleY = fit === 'fill' ? boxH/videoH : scale;
    const clamp = (value,max) => Math.max(0,Math.min(max,value));
    const axis = (start,length,box,source,ratio) => {
      const inset = Math.max(0,(box-source*ratio)/2);
      const left = Math.max(inset,start);
      const right = Math.min(box-inset,start+length);
      const toSource = position => (clamp(position,box)-box/2)/ratio+source/2;
      const first = clamp(Math.floor(toSource(left)),source);
      if (right <= left) return [first,0];
      const end = clamp(Math.ceil(toSource(right)),source);
      return [first,end-first];
    };
    const [x,width] = axis(guide.left,guide.width,boxW,videoW,scaleX);
    const [y,height] = axis(guide.top,guide.height,boxH,videoH,scaleY);
    return {x,y,width,height};
  }
  return {guideToVideoRect,searchMaster,filterSummaryItems,clean,random,taipeiDate,sessionName,sessionCode,barcodeText,masterIndex,findProduct,suffixIndex,findVariants,aliasIndex,parseAliases,resolveScan,dropSTarget,parseMaster,sameScope,
    upsertScan,editLine,deduped,batch,acknowledged,itemStatus,summarize,screenItems,itemRows,exportRows,groupRows,csv,filename};
});
