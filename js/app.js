(function () {
  const C = window.InvCore, S = window.InvStorage, api = window.InvApi.request;
  const $ = id => document.getElementById(id);
  const chosen = name => document.querySelector('input[name="'+name+'"]:checked').value;
  const stores = ['萬年總店','華山','夢時代','武昌','大江'];
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const device = S.get('device',null) || 'D-'+C.random(12);
  S.set('device',device);
  const config = Object.assign({
    url:'',key:'',deviceName:(ios ? (/iPhone/.test(ua) ? 'iPhone' : 'iPad') : /Android/.test(ua) ? 'Android' : '電腦')+'-'+device.slice(-4),
    dedupe:1500,beep:true,vibrate:true,cameraResolution:'standard'
  },S.get('config',{}));
  if (config.cameraResolution !== 'high') config.cameraResolution = 'standard';
  const defaultUrl = C.clean((window.INVENTORY_DEFAULTS || {}).apiUrl);
  let savedUrl = C.clean(config.url);
  config.url = savedUrl || defaultUrl;
  let recentZones = S.get('zones',[]);
  let custom = S.get('stores',[]), sessions = S.get('sessions',{});
  let masters = new Map(), draftMaster, openPreview = null, lookingUp = false, ending = false, preferredMode = 'none';
  let lastSession = S.get('lastSession',null), syncing;
  const summarySession = () => active || lastSession;
  const sessionName = C.sessionName;
  let active = S.get('active',null), lines = new Map(), lastId, remote, view = 'start';
  let retryAt = 0, delay = 2000, lastSync = '', syncError = '', toastTimer;
  let summaryDue = false, nextSummaryAt = 0;
  let lookupToken = 0, lastMutation = 0;
  const seen = new Map();
  let qtyEdit, unknownScan, zoneOpen = false, lastFeedback = null;
  const interval = Math.max(200,Number(new URLSearchParams(location.search).get('syncInterval')) || 3000);
  let aliasRecord, aliases = C.aliasIndex([]), aliasFetch, aliasUpload, nextAliasAt = 0, aliasRows;
  let aliasCache = loadAliasCache();
  const localReady = Promise.all([S.load(),S.loadMasters(),aliasCache]).then(async ([rows,records]) => {
    masters = records;
    for (const session of Object.values(sessions)) {
      if (session.pendingEnd) {
        const {pendingEnd,...saved} = session;
        rememberSession(saved);
      }
    }
    const legacy = S.get('masters',{});
    for (const {code,store,mode} of Object.values(sessions)) {
      if (mode !== 'master' || masters.has(code) || !Object.prototype.hasOwnProperty.call(legacy,store)) continue;
      const record = {code,store,items:legacy[store],local:true};
      masters.set(code,record);
      try { await S.putMaster(record); }
      catch (error) { toast(error.message); }
    }
    lines = new Map(rows.map(line => [line.id,{...line,zone:line.zone || ''}]));
    for (const line of rows) lastMutation = Math.max(lastMutation,Date.parse(line.updatedAt) || 0);
  });
  const values = () => [...lines.values()];
  const emptyMaster = [];
  const scanIndexes = new WeakMap();
  const itemsFor = code => masters.has(code) ? masters.get(code).items : emptyMaster;
  const clock = value => new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
  const deviceLabel = id => {
    if (id === device) return config.deviceName;
    const position = id.indexOf('｜');
    return position < 0 ? id : id.slice(position+1)+' · '+id.slice(position-4,position);
  };
  function node(tag,text,style) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (style) element.className = style;
    return element;
  }
  function replace(element,...children) {
    element.textContent = '';
    element.append(...children);
  }
  function button(text, action, style) {
    const element = node('button',text,style);
    element.type = 'button';
    element.addEventListener('click',action);
    return element;
  }
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; },3200);
  }
  function save(key,value) {
    if (!S.set(key,value)) toast('無法儲存本機設定');
  }
  function applySetupLink() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (!params.has('key') && !params.has('url')) return;
    history.replaceState(history.state,'',location.pathname+location.search);
    if (params.has('url')) {
      const url = C.clean(params.get('url'));
      if (url) {
        try {
          const endpoint = new URL(url);
          if (!['https:','http:'].includes(endpoint.protocol)) throw new Error();
        } catch (_) {
          toast('請輸入有效的雲端網址');
          return;
        }
      }
      // A link that changes endpoints must supply its own key.
      if ((url || defaultUrl) !== config.url) config.key = '';
      savedUrl = url;
      config.url = savedUrl || defaultUrl;
    }
    if (params.has('key')) config.key = C.clean(params.get('key'));
    if (S.set('config',{...config,url:savedUrl})) {
      toast(params.has('key') ? '已設定 API 金鑰' : '已設定雲端網址');
    } else toast('無法儲存本機設定');
  }
  const uploadable = line => {
    const session = sessions[line.session];
    return !session || (!session.local && !session.pending &&
      (!session.cloud || session.cloud === config.url));
  };
  function showQueue() {
    const dirty = values().filter(line => line.dirty && uploadable(line)).length;
    const rejected = values().filter(line => line.rejected).length;
    const legacyPending = config.url && Object.values(sessions).some(session => session.pending && !session.status);
    $('rejected-backup').hidden = !rejected && !legacyPending;
    if (config.url) $('queue').textContent = '待上傳 '+dirty+' 筆';
    else replace($('queue'),node('span','未設定雲端，','queue-local-prefix'),'僅存本機');
    $('sync-status').textContent = config.url ? [
      !navigator.onLine ? '離線中' : '', lastSync ? '上次同步 '+clock(lastSync) : '',
      [...masters.values()].some(master => master.pending) ? '主檔待上傳' : '',
      rejected ? '場次已結束，'+rejected+' 筆未上傳' : '',
      legacyPending ? '舊版未同步場次可匯出本機備份' : '', syncError
    ].filter(Boolean).join(' · ') : '';
  }
  function rememberSession(session) {
    sessions = {...sessions,[session.code]:session};
    save('sessions',sessions);
  }
  function invalidateCachedSessions(store,cloud,openCode) {
    for (const cached of Object.values(sessions)) {
      if (cached.store === store && cached.status === '進行中' && cached.code !== openCode &&
          !cached.local && (!cached.cloud || cached.cloud === cloud)) {
        rememberSession({...cached,status:'已結束'});
      }
    }
  }
  function own(line) {
    return line.device === device || line.device.startsWith(device+'｜');
  }
  function scope() {
    return {session:active.code,store:active.store,counter:active.counter,device,zone:active.zone || ''};
  }
  function wireDevice(line) {
    return {...line,device:device+'｜'+config.deviceName};
  }
  function syncNow(force = true, code) {
    if (ending && !force) return Promise.resolve();
    if (!syncing) syncing = sync(force,code).finally(() => { syncing = null; });
    return syncing;
  }
  async function sync(force, code) {
    await localReady;
    if (!config.url || !navigator.onLine || (!force && Date.now() < retryAt)) return;
    const connection = {...config};
    const sameConnection = () => connection.url === config.url && connection.key === config.key;
    const inScope = line => (!code || code === line.session) && uploadable(line);
    const pendingMasters = [...masters.values()].filter(master => master.pending && inScope({session:master.code}));
    if (!pendingMasters.length && !C.batch(values().filter(inScope)).length) {
      refreshAfterSync();
      return;
    }
    try {
      let masterError;
      for (const master of pendingMasters) {
        if (masters.get(master.code) !== master) continue;
        try {
          const result = await api(connection,'master',{
            session:master.code,store:master.store,items:master.items,replace:true,ifMissing:!master.overwrite
          },true);
          if (!sameConnection()) return;
          if (masters.get(master.code) === master) {
            await useMaster({...master,pending:false,local:false});
            toast('主檔已上傳到場次（'+result.count+' 筆）');
          }
        } catch (error) {
          if (!sameConnection()) return;
          if (error.message === '場次已結束') await rejectEnded(master.code);
          else if (error.message === '場次已有主檔') {
            if (masters.get(master.code) === master) {
              await fetchMaster(master,true);
              toast('已載入場次主檔');
            }
          } else if (code) masterError = error;
          else throw error;
        }
      }
      const batch = C.batch(values().filter(inScope));
      if (batch.length) {
        const snapshots = new Map(batch.map(line => [line.id,line]));
        await Promise.all(batch.map(line => writes.get(line.id) || (unpersisted.has(line.id) ? S.put(line) : undefined)));
        const result = await api(connection,'upload',{lines:batch.map(wireDevice)},true);
        if (!sameConnection()) return;
        for (const ack of result.acks) {
          const current = lines.get(ack.id);
          if (!C.acknowledged(current,ack,snapshots.get(ack.id))) continue;
          const updated = {...current,dirty:false};
          lines.set(updated.id,updated);
          try { await S.put(updated); }
          catch (error) {
            if (lines.get(updated.id) === updated) lines.set(current.id,current);
            throw error;
          }
        }
        const ended = result.rejected.filter(row => row.error === '場次已結束');
        for (const code of new Set(ended.map(row => snapshots.get(row.id).session))) await rejectEnded(code);
        const otherError = result.rejected.find(row => row.error !== '場次已結束');
        if (otherError || result.acks.length + ended.length < batch.length) {
          throw new Error(otherError ? '明細上傳失敗：'+otherError.error : '部分明細未收到上傳確認');
        }
      }
      if (masterError) throw masterError;
      delay = 2000;
      retryAt = 0;
      lastSync = new Date().toISOString();
      syncError = '';
      if (active && active.mode === 'master') summaryDue = true;
      refreshAfterSync();
    } catch (error) {
      if (sameConnection()) {
        syncError = error.message+'，將自動重試';
        retryAt = Date.now()+delay;
        delay = Math.min(delay*2,60000);
      }
    } finally { showQueue(); }
  }
  function showAliases() {
    $('alias-status').textContent = aliasRecord && aliasRecord.updatedAt ?
      '已上傳 '+aliasRecord.count+' 筆 · 最後更新 '+clock(aliasRecord.updatedAt) : '尚未上傳';
  }
  function useAliases(record) {
    aliasRecord = record;
    aliases = C.aliasIndex(record ? record.rows : []);
    showAliases();
    if (view === 'summary') renderSummary();
  }
  async function loadAliasCache() {
    const url = config.url;
    const record = url && await S.loadAliases(url);
    if (url === config.url) useAliases(record);
  }
  function refreshAliases(force = false) {
    if (!navigator.onLine || !config.url || !config.key || aliasUpload) return;
    const {url,key} = config;
    if (aliasFetch && aliasFetch.url === url && aliasFetch.key === key) return aliasFetch.done;
    if (!force && Date.now() < nextAliasAt) return;
    nextAliasAt = Date.now()+180000;
    const request = {url,key};
    aliasFetch = request;
    request.done = (async () => {
      await aliasCache;
      if (aliasFetch !== request) return;
      const result = await api(request,'aliases',aliasRecord ? {updatedAt:aliasRecord.updatedAt} : {});
      if (aliasFetch !== request || result.unchanged) return;
      const {rows,updatedAt,count} = result;
      const record = {rows,updatedAt,count};
      useAliases(record);
      await S.putAliases(url,record);
    })().catch(() => {}).finally(() => {
      if (aliasFetch === request) aliasFetch = null;
    });
    return request.done;
  }
  function storeOptions(selected) {
    const options = [...stores,...custom];
    if (selected && !options.includes(selected) && selected !== '+') options.push(selected);
    replace($('store'),...options.map(store => new Option(store,store)),new Option('＋自訂門市…','+'));
    $('store').value = selected && selected !== '+' ? selected : options[0];
  }
  function storeChanged() {
    const store = $('store').value;
    $('custom-entry').hidden = store !== '+';
    lookup(store);
  }
  function showMaster() {
    const preview = openPreview && openPreview.session;
    const draft = draftMaster && draftMaster.store === $('store').value ? draftMaster : null;
    for (const radio of document.querySelectorAll('input[name="mode"]')) {
      radio.disabled = lookingUp || !!preview;
      radio.checked = radio.value === (preview ? preview.mode : preferredMode);
    }
    $('master-controls').hidden = lookingUp || $('store').value === '+' || chosen('mode') !== 'master' ||
      !!(preview && openPreview.masterCount);
    const report = draft && draft.items.report;
    const count = draft ? draft.items.length : 0;
    $('master-count').textContent = report && (report.headerRow > 1 || report.skippedTotals || report.locations.length) ?
      '已讀取 '+count+' 筆（表頭第 '+report.headerRow+' 列，略過合計列 '+report.skippedTotals+' 列）' :
      '已載入 '+count+' 筆';
    const notes = [];
    if (report) {
      if (report.locations.length) {
        notes.push(node('div','庫點：'+report.locations.join('、')));
        if (report.locations.some(location => !location.includes(draft.store))) {
          notes.push(node('div','庫點與所選門市「'+draft.store+'」不符','pos-warning'));
        }
      }
      for (const [label,codes] of [['負庫存',report.negativeQty],['重複條碼',report.duplicates]]) {
        const title = label+' '+codes.length+' 筆';
        if (!codes.length) { notes.push(node('div',title)); continue; }
        const details = node('details');
        details.append(node('summary',title),node('div',codes.join('、')));
        notes.push(details);
      }
    }
    replace($('master-report'),...notes);
    $('load-master').disabled = !config.url;
    const activeMaster = active && active.mode === 'master';
    const connected = config.url && activeMaster && !active.local && (!active.cloud || active.cloud === config.url);
    $('session-master-actions').hidden = !activeMaster;
    $('send-master').disabled = !connected || !itemsFor(active.code).length;
    $('reload-master').disabled = !connected;
  }
  async function useMaster(record) {
    await S.putMaster(record);
    masters.set(record.code,record);
    showMaster();
    showQueue();
  }
  async function fetchMaster(session,replacePending = false) {
    const {code,store} = session;
    const previous = masters.get(code);
    const connection = {...config};
    const result = await api(connection,'master',{session:code,store});
    if (connection.url !== config.url || connection.key !== config.key ||
        masters.get(code) !== previous || (previous && previous.pending && !replacePending)) return;
    if (result.source === 'none' && previous && previous.local) return;
    await useMaster({code,store,items:result.items});
    if (active && active.code === code) {
      remote = null;
      nextSummaryAt = 0;
      summaryDue = true;
      if (view === 'scan') renderScan();
      if (view === 'summary') renderSummary();
    }
  }
  function cachedOpen(store) {
    const session = Object.values(sessions).reverse().find(item => item.store === store &&
      (item.status === '進行中' || (!config.url && item.pending && !item.status)) &&
      (config.url ? !item.local && !item.pending && (!item.cloud || item.cloud === config.url) : item.local || !item.cloud));
    return {session:session || null,masterCount:session ? itemsFor(session.code).length : 0};
  }
  async function lookup(store) {
    const token = ++lookupToken;
    const connection = {...config};
    openPreview = null;
    lookingUp = !!connection.url && navigator.onLine && store !== '+';
    showMaster();
    $('session-info').textContent = store === '+' ? '' : '正在查詢場次…';
    if (store === '+') return null;
    let result = cachedOpen(store);
    let message = '', authoritative = false;
    const offline = '需連線才能開始新場次';
    if (connection.url) {
      try {
        if (navigator.onLine) {
          result = await api(connection,'openSession',{store});
          authoritative = true;
        }
        else if (!result.session) message = offline;
      } catch (error) {
        if (!error.unavailable) {
          result = {session:null,masterCount:0};
          message = error.message;
        } else if (!result.session) message = offline;
      }
    }
    if (token !== lookupToken || connection.url !== config.url || connection.key !== config.key) return null;
    lookingUp = false;
    const {session,masterCount} = result;
    if (authoritative) invalidateCachedSessions(store,connection.url,session && session.code);
    if (session) {
      rememberSession({...session,status:'進行中',cloud:connection.url,local:!connection.url,pending:false});
    }
    openPreview = result;
    if (!message) message = session ?
      '將加入進行中場次：'+sessionName(session)+'（開始於 '+clock(session.createdAt)+'，模式 '+
        (session.mode === 'master' ? '有商品主檔' : '無主檔')+'，主檔 '+masterCount+' 筆）' :
      '將建立新場次：'+store+' '+C.taipeiDate(new Date());
    $('session-info').textContent = message;
    showMaster();
    return result;
  }
  function renderRecentZones() {
    replace($('recent-zones'),...recentZones.map(zone => {
      const option = node('option');
      option.value = zone;
      return option;
    }));
  }
  function rememberZone(zone) {
    $('zone').value = zone;
    save('zone',zone);
    if (zone) {
      recentZones = [zone,...recentZones.filter(value => value !== zone)].slice(0,10);
      save('zones',recentZones);
      renderRecentZones();
    }
  }
  function closeZone(zone) {
    if (!zoneOpen) return;
    if (zone !== undefined && active) {
      if (zone !== (active.zone || '')) seen.clear();
      active.zone = zone;
      save('active',active);
      rememberZone(zone);
      identity();
    }
    zoneOpen = false;
    $('zone-overlay').hidden = true;
    refreshPause();
    $('zone-chip').focus({preventScroll:true});
  }
  function identity() {
    $('identity').textContent = active ? [sessionName(active),active.counter].join(' ／ ') : '尚未開始盤點';
    const zoneLabel = '區域：'+(active && active.zone || '未填');
    $('zone-chip').textContent = zoneLabel;
    $('zone-chip').title = zoneLabel;
    $('zone-chip').hidden = !active || view !== 'scan';
    $('switch').hidden = !active;
    $('end-session-panel').hidden = !active;
  }
  let resumeCamera = false, resumeTorch = false, scanScroll = 0;
  function go(next) {
    if ((next === 'scan' && !active) || (next === 'summary' && !summarySession())) { toast('請先開始盤點'); return; }
    if (view === 'scan' && next !== 'scan') {
      closeZone();
      finishQty();
      if (unknownScan) finishUnknown();
      scanScroll = window.scrollY;
      if (next === 'summary') {
        resumeCamera = scanner.isRequested();
        resumeTorch = !$('torch').hidden;
      }
      if (next !== 'settings') scanner.stop();
    }
    if (view === 'settings' && next !== 'scan' && next !== 'settings') {
      if (next === 'summary' && scanner.isRequested()) {
        resumeCamera = true;
        resumeTorch = !$('torch').hidden;
      }
      scanner.stop();
    }
    if (next === 'start') {
      resumeCamera = false;
      scanScroll = 0;
      manualExpanded = false;
    }
    if (next !== 'settings' && !$('end-overlay').hidden) closeEndDialog();
    if (next !== 'settings' && !$('alias-overlay').hidden) closeAliasDialog(false);
    if (next !== 'summary' && !$('export-overlay').hidden) closeExportDialog();
    view = next;
    identity();
    if (next === 'start') storeChanged();
    for (const tab of document.querySelectorAll('[data-view]')) {
      const current = tab.dataset.view === next;
      $(tab.dataset.view).hidden = !current;
      if (current) tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
    refreshPause();
    if (next === 'scan') {
      unlockAudio();
      scanner.relayoutAfterShow();
      if (resumeCamera) {
        resumeCamera = false;
        showCamera(true,resumeTorch,'');
        scanner.start();
      } else showCompact(!$('preview').hidden);
      showManual();
      renderScan();
      if (window.matchMedia('(pointer:fine)').matches) $('barcode').focus({preventScroll:true});
    }
    if (next === 'summary') { showMaster(); renderSummary(); }
    if (next === 'settings') renderSettings();
    if (next !== 'scan') showCompact(false);
    window.scrollTo(0,next === 'scan' ? scanScroll : 0);
  }
  async function begin(event) {
    event.preventDefault();
    await localReady;
    const store = $('store').value, counter = C.clean($('counter').value), mode = preferredMode;
    const zone = C.clean($('zone').value);
    if (!counter || store === '+') { toast('請填寫門市與盤點人'); return; }
    if ($('begin').disabled || ending) return;
    $('begin').disabled = true;
    $('store').disabled = true;
    try {
      const connection = {...config};
      const refreshingAliases = refreshAliases(true);
      await lookup(store);
      if (connection.url !== config.url || connection.key !== config.key) throw new Error('雲端設定已變更，請重新開始盤點');
      let session, joined;
      if (config.url) {
        try {
          if (!navigator.onLine) throw Object.assign(new Error(),{unavailable:true});
          ({session,joined} = await api(connection,'startSession',{store,mode,createdBy:counter},true));
        } catch (error) {
          if (!error.unavailable) throw error;
          session = cachedOpen(store).session;
          if (!session) throw new Error('需連線才能開始新場次');
          joined = true;
        }
      } else {
        session = cachedOpen(store).session;
        joined = !!session;
        if (!session) {
          const date = new Date();
          session = {code:C.sessionCode(store,date)+'-'+C.random(8),name:store+' '+C.taipeiDate(date),
            store,mode,createdBy:counter,createdAt:date.toISOString(),status:'進行中'};
        }
      }
      if (connection.url !== config.url || connection.key !== config.key) throw new Error('雲端設定已變更，請重新開始盤點');
      const {code} = session;
      if (connection.url) invalidateCachedSessions(store,connection.url,code);
      session = {...session,status:'進行中',cloud:connection.url,local:!connection.url,pending:false};
      rememberSession(session);
      if (session.mode === 'master') {
        if (joined && config.url && navigator.onLine) {
          try { await fetchMaster(session); }
          catch (error) { toast(error.message); }
        }
        const draft = draftMaster && draftMaster.store === store ? draftMaster : null;
        if (draft && (!joined || !itemsFor(code).length)) {
          await useMaster({code,store,items:draft.items,local:draft.imported,
            pending:!!config.url && draft.imported});
        }
      }
      await refreshingAliases;
      if (connection.url !== config.url || connection.key !== config.key) throw new Error('雲端設定已變更，請重新開始盤點');
      if (draftMaster && draftMaster.store === store) draftMaster = null;
      active = {...session,counter,zone};
      rememberZone(zone);
      save('counter',counter);
      lastId = remote = null;
      summaryDue = false;
      nextSummaryAt = 0;
      seen.clear();
      save('active',active);
      identity();
      go('scan');
      syncNow(false);
    } catch (error) { toast(error.message); }
    finally { $('begin').disabled = $('store').disabled = false; }
  }
  function closeSession(session) {
    rememberSession(session);
    if (!active || active.code !== session.code) return;
    lastSession = {...session,counter:active.counter};
    save('lastSession',lastSession);
    active = null;
    save('active',null);
    go('start');
  }
  async function rejectEnded(code) {
    if (sessions[code]) closeSession({...sessions[code],status:'已結束'});
    const master = masters.get(code);
    if (master && master.pending) await useMaster({...master,pending:false});
    let count = 0;
    for (const line of values()) {
      if (line.session !== code || !line.dirty) continue;
      const rejected = {...line,dirty:false,rejected:'場次已結束'};
      await (writes.get(line.id) || Promise.resolve());
      await S.put(rejected);
      lines.set(line.id,rejected);
      count++;
    }
    showQueue();
    if (count) toast('場次已結束，'+count+' 筆未上傳');
  }
  const reconnectToEnd = '請恢復連線後再輸入管理密碼，以結束盤點';
  function openEndDialog() {
    if (!active || ending || $('begin').disabled) return;
    if (active.local || !config.url) { toast('此場次僅存於本機，無法連線驗證管理密碼'); return; }
    if (!navigator.onLine) { toast(reconnectToEnd); return; }
    $('end-session-name').textContent = sessionName(active);
    $('admin-password').value = '';
    $('end-overlay').hidden = false;
    $('admin-password').focus();
  }
  function closeEndDialog() {
    $('admin-password').value = '';
    $('end-overlay').hidden = true;
    $('end-session').focus();
  }
  async function endActiveSession(event) {
    event.preventDefault();
    const current = active;
    const password = $('admin-password').value;
    closeEndDialog();
    if (!current || ending || !password) return;
    const connection = {...config};
    const cloud = current.cloud || connection.url;
    ending = true;
    $('end-session').disabled = true;
    try {
      if (current.local || !cloud || cloud !== connection.url) throw new Error('請先恢復此場次的雲端連線設定');
      if (!navigator.onLine) throw new Error(reconnectToEnd);
      const remaining = () => values().filter(line => line.session === current.code && line.dirty).length +
        Number(!!(masters.get(current.code) || {}).pending);
      await syncing;
      let previous;
      do {
        previous = remaining();
        await syncNow(true,current.code);
      } while (remaining() && remaining() < previous);
      if (active !== current) return;
      if (connection.url !== config.url || connection.key !== config.key) throw new Error('雲端設定已變更，請重新輸入管理密碼');
      if (!navigator.onLine) throw new Error(reconnectToEnd);
      if (remaining() && !window.confirm('尚有資料未同步。確定結束盤點？未上傳的明細將保留在本機備份。')) return;
      const result = await api(connection,'endSession',{code:current.code,endedBy:current.counter,password},true);
      closeSession({...result.session,cloud});
      if (remaining()) await rejectEnded(current.code);
      showQueue();
    } catch (error) { toast(error.unavailable ? reconnectToEnd : error.message); }
    finally {
      ending = false;
      $('end-session').disabled = false;
    }
  }
  const tones = [
    {frequency:850,duration:.095,offsets:[0]},
    {frequency:220,duration:.15,offsets:[0,.25]}
  ];
  const recoveryDelay = 3000;
  let audio, stalledSince, lastContextCreated = -Infinity, pendingResume;
  const fallbackTones = tones.map(({frequency,duration,offsets}) => {
    const rate = 8000;
    const samples = Math.round(rate*(offsets[offsets.length-1]+duration));
    const buffer = new ArrayBuffer(44+samples*2);
    const wav = new DataView(buffer);
    for (const [offset,label] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) {
      for (let i=0;i<label.length;i++) wav.setUint8(offset+i,label.charCodeAt(i));
    }
    wav.setUint32(4,buffer.byteLength-8,true);
    wav.setUint32(16,16,true);
    wav.setUint16(20,1,true);
    wav.setUint16(22,1,true);
    wav.setUint32(24,rate,true);
    wav.setUint32(28,rate*2,true);
    wav.setUint16(32,2,true);
    wav.setUint16(34,16,true);
    wav.setUint32(40,samples*2,true);
    for (const offset of offsets) {
      for (let i=0;i<Math.round(duration*rate);i++) {
        const sample = Math.sin(2*Math.PI*frequency*i/rate)*(.12*32767);
        wav.setInt16(44+2*(Math.round(offset*rate)+i),sample,true);
      }
    }
    const player = new Audio();
    player.preload = 'auto';
    player.src = 'data:audio/wav;base64,'+btoa(String.fromCharCode(...new Uint8Array(buffer)));
    return player;
  });
  const unlockedPlayers = new Set();
  function unlockFallback() {
    if (!config.beep) return;
    for (const player of fallbackTones) {
      if (unlockedPlayers.has(player)) continue;
      unlockedPlayers.add(player);
      player.muted = true;
      player.play().then(() => {
        if (player.muted) {
          player.pause();
          player.currentTime = 0;
          player.muted = false;
        }
      },() => {
        if (player.muted) {
          player.muted = false;
          unlockedPlayers.delete(player);
        }
      });
    }
  }
  function trackAudioState() {
    stalledSince = ['interrupted','suspended'].includes(audio.state) ?
      stalledSince ?? Date.now() : undefined;
  }
  async function unlockAudio() {
    if (!config.beep) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    try {
      if (audio) trackAudioState();
      const now = Date.now();
      const stalled = stalledSince !== undefined && now-stalledSince >= recoveryDelay;
      if (!audio || ((audio.state === 'closed' || stalled) && now-lastContextCreated >= recoveryDelay)) {
        const previous = audio;
        audio = new AudioContext();
        lastContextCreated = now;
        stalledSince = undefined;
        audio.addEventListener?.('statechange',trackAudioState);
        trackAudioState();
        if (previous && previous.state !== 'closed') previous.close().catch(() => {});
      }
      const context = audio;
      if (context.state === 'running') return context;
      if (context.state === 'closed') return;
      if (pendingResume?.context !== context) {
        let timer;
        const done = Promise.race([
          context.resume(),
          new Promise(resolve => { timer = setTimeout(resolve,350); })
        ]).catch(() => {}).finally(() => {
          clearTimeout(timer);
          if (pendingResume?.done === done) pendingResume = undefined;
        });
        pendingResume = {context,done};
      }
      await pendingResume.done;
      if (context === audio && context.state === 'running') return context;
    } catch (_) { /* 改用備援音效 */ }
  }
  async function feedback(unknown) {
    if (config.vibrate && navigator.vibrate) navigator.vibrate(unknown ? [200,100,200] : 60);
    const context = await unlockAudio();
    if (!config.beep) return;
    if (context?.state === 'running') {
      const {frequency,duration,offsets} = tones[Number(unknown)];
      try {
        const start = context.currentTime;
        const tone = context.createOscillator(), volume = context.createGain();
        tone.frequency.value = frequency;
        volume.gain.value = 0;
        for (const offset of offsets) {
          volume.gain.setValueAtTime(.12,start+offset);
          volume.gain.setValueAtTime(0,start+offset+duration);
        }
        tone.connect(volume);
        volume.connect(context.destination);
        tone.start(start);
        try { tone.stop(start+offsets[offsets.length-1]+duration); }
        catch (_) { /* 增益已排定歸零 */ }
        return;
      } catch (_) { /* 改用備援音效 */ }
    }
    try {
      const player = fallbackTones[Number(unknown)];
      player.muted = false;
      player.currentTime = 0;
      await player.play();
    } catch (_) { /* 繼續刷讀 */ }
  }
  const writes = new Map(), unpersisted = new Set();
  function mutationTime() {
    lastMutation = Math.max(Date.now(),lastMutation+1);
    return lastMutation;
  }
  function record(line) {
    lines.set(line.id,line);
    showQueue();
    renderScan();
    const write = S.put(line);
    writes.set(line.id,write);
    unpersisted.add(line.id);
    const finished = () => { if (writes.get(line.id) === write) writes.delete(line.id); };
    write.then(() => { if (writes.get(line.id) === write) unpersisted.delete(line.id); finished(); },error => { finished(); toast(error.message); });
    return write.then(() => true,() => false);
  }
  async function handleScan(code,source = 'camera',qty = $('qty').valueAsNumber) {
    if (!active || ending || view !== 'scan' || zoneOpen || unknownScan || (qtyEdit && source === 'camera')) return false;
    const raw = C.clean(code);
    if (!raw || raw.length > 64 || !Number.isInteger(qty) || qty < 1 || qty > 999999) return false;
    let indexes;
    if (active.mode === 'master') {
      const items = itemsFor(active.code);
      if (!scanIndexes.has(items)) {
        scanIndexes.set(items,{master:C.masterIndex(items),suffixes:C.suffixIndex(items)});
      }
      indexes = scanIndexes.get(items);
    }
    const {barcode,product,sku,aliasName,variants = []} = C.resolveScan(raw,aliases,indexes);
    if (C.deduped(seen,barcode,source,config.dedupe)) {
      lastFeedback = 'duplicate';
      $('scan-note').textContent = '重複略過';
      return false;
    }
    if (active.mode === 'master' && !product) {
      const picking = variants.length > 1;
      const dropS = C.dropSTarget(raw,aliases,indexes);
      lastFeedback = picking ? 'chooseVariant' : 'notInMaster';
      unknownScan = {barcode,raw,sku,aliasName,qty,picking,dropS,manualFocused:manualForm.contains(document.activeElement)};
      refreshPause();
      if (!picking) feedback(true);
      $('scan-note').textContent = '';
      $('unknown-scan').textContent = '條碼 '+raw+(sku ? ' ／ 對應貨號 '+sku : '')+(aliasName ? ' ／ 品名 '+aliasName : '')+' ／ 數量 '+qty;
      $('unknown-title').textContent = picking ? '選擇主檔商品' : '主檔查無此商品';
      $('unknown-overlay').hidden = false;
      $('variant-choices').hidden = !picking;
      $('drop-s-unknown').hidden = $('drop-s-variant').hidden = true;
      if (dropS) {
        const dropSButton = $(picking ? 'drop-s-variant' : 'drop-s-unknown');
        dropSButton.textContent = '不加S計入：'+(dropS.name ? dropS.name+' ／ ' : '')+dropS.barcode;
        dropSButton.hidden = false;
      }
      if (picking) {
        $('unknown-choices').hidden = $('unknown-search').hidden = true;
        const options = variants.map(item => {
          const option = button('',() => finishUnknown(true,item),'master-result');
          option.append(node('strong',item.name || item.barcode),node('small',productCode(item)));
          return option;
        });
        replace($('variant-results'),...options);
        options[0].focus();
      } else showMasterSearch(false);
      renderScan();
      return false;
    }
    return countScan(barcode,product,qty,raw,false,aliasName);
  }
  function countScan(barcode,product,qty,raw,confirmed = false,aliasName) {
    const line = C.upsertScan(values(),scope(),barcode,product ? product.name : '',qty,mutationTime(),raw,product ? undefined : aliasName);
    if (line.qty > 999999) { toast('單筆數量最多 999,999 件'); return false; }
    lastId = line.id;
    $('scan-note').textContent = '';
    $('qty').value = 1;
    if (active.mode !== 'master' || product || confirmed) {
      lastFeedback = 'ok';
      feedback(false);
    }
    return record(line);
  }
  function refreshPause() {
    if (view !== 'scan' || qtyEdit || unknownScan || zoneOpen) scanner.pause();
    else scanner.resume();
    $('scan-paused').hidden = !qtyEdit;
    $('camera-preview').hidden = !qtyEdit && $('preview').hidden;
    $('confirm-qty').hidden = !qtyEdit;
    $('last-scan').classList.toggle('editing',!!qtyEdit);
    $('camera-panel').classList.toggle('paused',!!(qtyEdit || unknownScan));
  }
  function finishQty() {
    if (!qtyEdit) return;
    const line = lines.get(qtyEdit);
    const text = $('last-qty').value.trim();
    qtyEdit = null;
    if (line && /^\d+$/.test(text) && Number(text) <= 999999 && Number(text) !== line.qty) {
      update(line,Number(text));
    }
    renderScan();
    refreshPause();
  }
  function showMasterSearch(show) {
    $('unknown-choices').hidden = show;
    $('unknown-search').hidden = !show;
    if (show) {
      $('master-query').value = '';
      renderMasterResults();
    }
    $(show ? 'master-query' : 'search-master').focus();
  }
  function localCount(matches) {
    return values().filter(line => !line.deleted && line.session === active.code && own(line) &&
      matches(line.barcode)).reduce((total,line) => total+line.qty,0);
  }
  const productCode = ({barcode,sku}) => [barcode,sku].filter(Boolean).join(' ／ ');
  function renderMasterResults() {
    const query = $('master-query').value;
    const results = C.searchMaster(itemsFor(active.code),query);
    const master = C.masterIndex(itemsFor(active.code));
    const counts = new Map();
    for (const line of lines.values()) {
      if (line.deleted || line.session !== active.code || !own(line)) continue;
      const product = C.findProduct(master,line.barcode);
      if (product) counts.set(product.barcode,(counts.get(product.barcode) || 0)+line.qty);
    }
    const rows = results.map(product => {
      const result = button('',() => finishUnknown(true,product),'master-result');
      result.append(node('strong',product.name || product.barcode),
        node('small',productCode(product)+' ／ 本機已盤 '+
          (counts.get(product.barcode) || 0)));
      return result;
    });
    if (!rows.length && query.trim()) {
      rows.push(node('p','查無結果'),button('查無結果，返回直接計入',() => finishUnknown(true),'primary'));
    }
    replace($('master-results'),...rows);
  }
  function finishUnknown(count = false,product) {
    if (!unknownScan) return;
    const {barcode,raw,aliasName,qty,picking,manualFocused} = unknownScan;
    unknownScan = null;
    $('unknown-overlay').hidden = true;
    $('qty').value = 1;
    if (count && active && !ending) {
      countScan(product ? product.barcode : barcode,product,qty,raw,picking,aliasName);
    }
    renderScan();
    refreshPause();
    focusScanInput(manualFocused);
  }
  function update(line,qty) {
    const current = lines.get(line.id);
    if (!active || ending || !current || current.session !== active.code || current.deleted || current.rejected) return;
    if (!Number.isInteger(qty) || qty < 0 || qty > 999999) { toast('請輸入 0 到 999,999 的整數'); return; }
    if (qty === 0 && !window.confirm('確定刪除此筆刷讀明細？')) return;
    lastId = line.id;
    record(C.editLine(current,{qty,deleted:qty === 0},mutationTime()));
  }
  function combined() {
    const session = summarySession();
    const merged = new Map();
    for (const line of remote ? [...remote.details,...(remote.tombstones || [])] : []) merged.set(line.id,line);
    for (const line of values()) {
      if (line.session !== session.code || line.rejected) continue;
      const server = merged.get(line.id);
      if (!server || line.updatedAt > server.updatedAt) merged.set(line.id,line);
    }
    const items = remote && session.mode === 'master' && !masters.has(session.code) ?
      remote.items.filter(item => item.bookQty !== '') : itemsFor(session.code);
    const master = C.masterIndex(items);
    return C.summarize(session,[...merged.values()],master,device,aliases);
  }
  function metrics(target,entries) {
    replace(target,...entries.map(([label,value,style]) => {
      const element = node('span',label,style);
      element.append(node('b',value));
      return element;
    }));
  }
  function renderScan() {
    if (!active) return;
    const last = lines.get(lastId);
    $('last-scan').hidden = !unknownScan && (!last || last.deleted);
    $('scan-placeholder').hidden = !$('last-scan').hidden;
    $('last-controls').hidden = !!unknownScan;
    if (unknownScan) {
      $('last-scan').classList.add('last-unknown');
      replace($('last-details'),node('h3',unknownScan.picking ? '選擇主檔商品' : '主檔查無此商品',unknownScan.picking ? '' : 'unknown'),node('p',unknownScan.raw));
      return;
    }
    if (!last || last.deleted) return;
    const master = C.masterIndex(itemsFor(active.code));
    const compare = active.mode === 'master';
    const product = compare && C.findProduct(master,last.barcode);
    $('last-scan').classList.toggle('last-unknown',compare && !product);
    if (!qtyEdit) $('last-qty').value = last.qty;
    const heading = node('h3',product ? product.name || last.barcode : compare ? '主檔查無此商品' : last.barcode,compare && !product ? 'unknown' : '');
    const detail = node('div',null,'metrics');
    const matches = barcode => barcode === last.barcode || (product && C.findProduct(master,barcode) === product);
    const localQty = localCount(matches);
    const counts = [[compare ? '本機已盤' : '累計',localQty]];
    let total = localQty;
    if (remote) {
      total += remote.items.filter(item => matches(item.barcode))
        .reduce((qty,item) => qty+item.countedQty-item.mineQty,0);
    }
    if (remote) counts.push(['全場已盤',total]);
    else if (compare) counts.push(['全場已盤','—','compact-metric']);
    metrics(detail,counts);
    const raw = last.scannedBarcode;
    const code = raw && raw !== last.barcode ? '原始條碼 '+raw+' → '+last.barcode :
      compare && heading.textContent !== last.barcode ? last.barcode : '';
    const barcodeDetails = [code,last.zone].filter(Boolean).join(' ・ ');
    replace($('last-details'),heading,...(barcodeDetails ? [node('p',barcodeDetails)] : []),detail);
  }
  function table(rows, itemTable = false) {
    const container = node('div',null,'table-wrap'), element = node('table');
    const head = node('thead'), body = node('tbody');
    rows.forEach((cells,index) => {
      const row = node('tr');
      cells.forEach((value, column) => {
        const cell = node(index ? 'td' : 'th',value);
        if (itemTable && index && column === 3 && value) {
          replace(cell,node('span',value,'status-pill '+(value === '主檔查無' ? 'unknown' : 'matched')));
        }
        row.append(cell);
      });
      (index ? body : head).append(row);
    });
    element.append(head,body);
    container.append(element);
    return container;
  }
  let summaryItems = [];
  function renderSummaryItems() {
    const filter = $('filter-summary').value;
    const statusItems = filter === 'all' ? summaryItems : summaryItems.filter(item =>
      item.status === filter);
    const items = C.filterSummaryItems(statusItems,$('search-summary').value);
    replace($('item-table'),table([['條碼','品名','實盤','狀態'],...items.map(item =>
      [item.barcode,item.name,item.countedQty,item.status])],true));
  }
  function renderSummary() {
    const session = summarySession();
    if (!session) return;
    $('summary-session').textContent = sessionName(session);
    const summary = combined();
    $('summary-source').textContent = remote ? '已載入全場資料'+(remote.updatedAt ? ' · '+clock(remote.updatedAt) : '') :
      '僅本機資料'+(config.url ? ' · 可重新整理取得全場資料' : '');
    metrics($('summary-totals'),[['筆數',summary.totals.lines],['品項數',summary.totals.items],['總件數',summary.totals.qty]]);
    summaryItems = C.screenItems(summary.items);
    renderSummaryItems();
    const groups = [['依盤點人',summary.byCounter,'counter','盤點人'],
      ['依區域',summary.byZone,'zone','區域'],
      ['依裝置',summary.byDevice.map(row => ({...row,device:deviceLabel(row.device)})),'device','裝置']];
    replace($('summary-groups'),...groups.map(([title,rows,key,label]) => {
      const panel = node('div',null,'panel stack');
      panel.append(node('h3',title),table(C.groupRows(rows,key,label)));
      return panel;
    }));
  }
  function refreshAfterSync() {
    if (summaryDue && active && active.mode === 'master' && Date.now() >= nextSummaryAt) refresh(true);
  }
  let summaryFetch;
  async function refresh(automatic = false, forceAliases = !automatic) {
    const current = summarySession(), url = config.url, key = config.key;
    if (!url || !current || current.local || (current.cloud && current.cloud !== url)) { renderSummary(); return; }
    if (summaryFetch) return;
    summaryDue = false;
    nextSummaryAt = Date.now()+10000;
    $('refresh').disabled = true;
    try {
      summaryFetch = Promise.all([api(config,'summary',{session:current.code,device:wireDevice({}).device}),
        refreshAliases(forceAliases)]);
      const [result] = await summaryFetch;
      if (summarySession() !== current || config.url !== url || config.key !== key) return;
      remote = result;
      if (view === 'scan') renderScan();
      renderSummary();
    } catch (error) {
      if (!automatic) toast(error.message);
    }
    finally {
      summaryFetch = null;
      $('refresh').disabled = false;
    }
  }
  function download(content,type,name) {
    const url = URL.createObjectURL(new Blob([content],{type}));
    const link = node('a');
    Object.assign(link,{href:url,download:name});
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url),10000);
  }
  function summaryXlsx(rows) {
    const book = XLSX.utils.book_new();
    for (const [label,data] of Object.entries(rows)) {
      const sheet = XLSX.utils.aoa_to_sheet(data);
      sheet['!autofilter'] = {ref:sheet['!ref']};
      XLSX.utils.book_append_sheet(book,sheet,label);
    }

    // SheetJS CE writes the autofilters but does not serialize frozen panes.
    const zip = XLSX.CFB.read(new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx'})),{type:'array'});
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    const workbookPath = '/xl/workbook.xml';
    const workbookXml = decoder.decode(XLSX.CFB.find(zip,workbookPath).content);
    XLSX.CFB.utils.cfb_add(zip,workbookPath,encoder.encode(workbookXml.replace(
      '<sheets>','<bookViews><workbookView/></bookViews><sheets>')));

    const frozenView = '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>';
    book.SheetNames.forEach((label,index) => {
      const path = '/xl/worksheets/sheet'+(index+1)+'.xml';
      const xml = decoder.decode(XLSX.CFB.find(zip,path).content);
      XLSX.CFB.utils.cfb_add(zip,path,encoder.encode(xml.replace(/<sheetView\b[^>]*\/>/,frozenView)));
    });
    return new Uint8Array(XLSX.CFB.write(zip,{type:'array',fileType:'zip',compression:true}));
  }
  function exportSummary(extension, csvSheet) {
    const rows = C.exportRows(combined());
    const name = C.filename(sessionName(summarySession()),extension);
    if (extension === 'csv') download(C.csv(rows[csvSheet]),'text/csv;charset=utf-8',name);
    else download(summaryXlsx(rows),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',name);
  }
  const reconnectToExport = '匯出需要連線並輸入管理密碼，請恢復連線後再試';
  let exportRequest;
  function exportConnectionError(session) {
    if (!session || session.local || session.pending || (session.cloud && session.cloud !== config.url)) {
      return '此場次未連上雲端，無法驗證管理密碼';
    }
    if (!navigator.onLine || !config.url || !config.key) return reconnectToExport;
    return '';
  }
  function openExportDialog(extension, trigger) {
    if ($('confirm-export').disabled || exportRequest) return;
    const session = summarySession();
    const error = exportConnectionError(session);
    if (error) { toast(error); return; }
    $('csv-sheet-choice').hidden = extension !== 'csv';
    $('csv-sheet').value = '彙總';
    exportRequest = {extension,trigger,session};
    $('export-password').value = '';
    $('export-overlay').hidden = false;
    $('export-password').focus();
  }
  function closeExportDialog(restoreFocus = true) {
    const trigger = exportRequest && exportRequest.trigger;
    exportRequest = null;
    $('export-password').value = '';
    $('export-overlay').hidden = true;
    if (restoreFocus && trigger) trigger.focus();
  }
  async function submitExport(event) {
    event.preventDefault();
    if (!exportRequest || $('confirm-export').disabled) return;
    const request = exportRequest;
    const {session,extension} = request;
    const csvSheet = $('csv-sheet').value;
    let password = $('export-password').value;
    $('export-password').value = '';
    if (!password) return;
    const error = exportConnectionError(session);
    if (error) { closeExportDialog(); toast(error); return; }
    const {url,key} = config;
    const isCurrent = () => exportRequest === request && summarySession() === session &&
      config.url === url && config.key === key;
    $('confirm-export').disabled = true;
    $('cancel-export').focus();
    try {
      const pending = api({url,key},'verifyAdmin',{code:session.code,password},true);
      password = '';
      if ((await pending).verified !== true) throw new Error('無法驗證管理密碼');
      if (summaryFetch) await summaryFetch.catch(() => {});
      if (!isCurrent()) return;
      await refresh(true,true);
      if (!isCurrent()) return;
      exportSummary(extension,csvSheet);
      closeExportDialog();
    } catch (error) {
      if (isCurrent()) {
        toast(error.unavailable ? reconnectToExport : error.message);
        $('export-password').focus();
      }
    } finally {
      $('confirm-export').disabled = false;
    }
  }
  function renderSettings() {
    $('url').value = savedUrl;
    $('url').placeholder = defaultUrl || 'https://…/exec';
    for (const [id,key] of [['key','key'],['device-name','deviceName'],['dedupe','dedupe'],['camera-resolution','cameraResolution']]) $(id).value = config[key];
    for (const key of ['beep','vibrate']) $(key).checked = config[key];
    replace($('custom-stores'),...(custom.length ? custom.map(store => {
      const row = node('li',store);
      row.append(button('移除',() => {
        custom = custom.filter(item => item !== store);
        save('stores',custom);
        storeOptions($('store').value === store ? '' : $('store').value);
        storeChanged();
        renderSettings();
      },'danger'));
      return row;
    }) : [node('li','尚無自訂門市')]));
  }
  function saveConfig() {
    const resolution = $('camera-resolution').value === 'high' ? 'high' : 'standard';
    if (resolution !== config.cameraResolution) {
      config.cameraResolution = resolution;
      save('config',{...config,url:savedUrl});
      scanner.restart();
    }
    const enteredUrl = C.clean($('url').value), key = C.clean($('key').value);
    if (enteredUrl && (!/^https?:\/\//i.test(enteredUrl) || !$('url').validity.valid)) { $('ping-result').textContent = '請輸入有效的雲端網址'; return false; }
    const url = enteredUrl || defaultUrl;
    const urlChanged = config.url !== url;
    const connectionChanged = urlChanged || config.key !== key;
    if (connectionChanged) {
      lastSync = syncError = '';
      retryAt = 0; delay = 2000;
      remote = null;
      summaryDue = false;
      nextSummaryAt = 0;
    }
    Object.assign(config,{url,key,deviceName:C.clean($('device-name').value) || config.deviceName,
      dedupe:Math.max(0,Math.floor(Number($('dedupe').value) || 0)),beep:$('beep').checked,vibrate:$('vibrate').checked});
    if (connectionChanged) {
      aliasFetch = null;
      nextAliasAt = 0;
      if (urlChanged) {
        useAliases(null);
        aliasCache = loadAliasCache();
      }
      refreshAliases();
    }
    savedUrl = enteredUrl;
    save('config',{...config,url:savedUrl});
    $('missing-api-key').hidden = !config.url || !!config.key;
    showQueue();
    if (view === 'start') storeChanged();
    else showMaster();
    return true;
  }
  const viewport = window.visualViewport;
  function keepQtyVisible() {
    if (!qtyEdit || !document.body.classList.contains('scan-compact')) return;
    const top = viewport ? viewport.offsetTop : 0;
    const bottom = top + (viewport ? viewport.height : window.innerHeight);
    const controls = $('last-controls');
    const box = controls.getBoundingClientRect();
    if (box.top < top || box.bottom > bottom) {
      const target = box.height <= bottom-top ? controls : $('confirm-qty');
      target.scrollIntoView({block:'nearest'});
    }
  }
  let compactWidth, compactHeight, viewportTimer, orientationChanged = false;
  function updateViewport() {
    const body = document.body;
    const height = viewport?.height ?? window.innerHeight;
    body.style.setProperty('--vvh',height+'px');
    body.style.setProperty('--vv-top',(viewport?.offsetTop ?? 0)+'px');
    if (!body.classList.contains('scan-compact')) {
      body.classList.remove('keyboard-open');
      return;
    }

    const width = window.innerWidth;
    const scale = viewport?.scale ?? 1;
    const rotated = orientationChanged || width !== compactWidth;
    const focused = document.activeElement?.matches('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable=true]');
    const wasKeyboard = body.classList.contains('keyboard-open');
    // Keep the preview height locked through keyboard dismissal as the visual viewport settles.
    const keyboard = (focused || wasKeyboard) && scale === 1 &&
      Math.max(compactHeight || 0,window.innerHeight)-height > 120;
    const measure = !keyboard && scale === 1 &&
      (rotated || compactHeight === undefined || Math.abs(compactHeight-height) > 120);
    if (measure) {
      orientationChanged = false;
      compactWidth = width;
      compactHeight = height;
      body.style.setProperty('--camera-height',Math.max(96,Math.round(compactHeight*.38))+'px');
    }
    body.classList.toggle('keyboard-open',keyboard);
    body.style.setProperty('--compact-height',(keyboard ? height : compactHeight ?? height)+'px');
    if (wasKeyboard && !keyboard) document.querySelector('main').scrollTop = 0;
    if (measure || wasKeyboard !== keyboard) scanner.relayout();
    if (keyboard) keepQtyVisible();
  }
  function scheduleViewportUpdate() {
    clearTimeout(viewportTimer);
    viewportTimer = setTimeout(updateViewport,80);
  }
  function showCompact(compact) {
    document.documentElement.classList.toggle('scan-compact',compact);
    document.body.classList.toggle('scan-compact',compact);
    updateViewport();
  }
  function showCamera(running,torch,error) {
    $('camera').textContent = running ? '停止' : '開啟鏡頭';
    $('preview').hidden = !running;
    $('camera-preview').hidden = !running && !qtyEdit;
    $('torch').hidden = !torch;
    $('torch').setAttribute('aria-pressed','false');
    $('camera-note').textContent = error;
    showCompact(running && view === 'scan');
    if (running) scanner.relayoutAfterShow();
  }
  const scanner = window.InvScanner.create($('video'),handleScan,showCamera,{getResolution:() => config.cameraResolution});
  window.addEventListener('resize',scheduleViewportUpdate);
  window.addEventListener('orientationchange',() => {
    orientationChanged = true;
    scheduleViewportUpdate();
  });
  viewport?.addEventListener('resize',scheduleViewportUpdate);
  viewport?.addEventListener('scroll',scheduleViewportUpdate);
  document.addEventListener('focusin',scheduleViewportUpdate);
  document.addEventListener('focusout',scheduleViewportUpdate);
  updateViewport();
  $('setup-settings').onclick = () => go('settings');
  for (const tab of document.querySelectorAll('[data-view]')) tab.onclick = () => go(tab.dataset.view);
  $('end-session').onclick = openEndDialog;
  $('end-form').onsubmit = endActiveSession;
  $('cancel-end').onclick = closeEndDialog;
  $('end-overlay').onkeydown = event => {
    if (event.key === 'Escape') closeEndDialog();
    if (event.key !== 'Tab') return;
    const first = $('admin-password'), last = $('cancel-end');
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  $('switch').onclick = () => go('start');
  $('store').onchange = storeChanged;
  $('add-store').onclick = () => {
    const store = C.clean($('custom-name').value);
    if (!store || store === '+') { toast('請輸入自訂門市名稱'); return; }
    if (!stores.includes(store) && !custom.includes(store)) {
      custom.push(store);
      save('stores',custom);
    }
    storeOptions(store);
    storeChanged();
    $('custom-name').value = '';
  };
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.onchange = () => {
    preferredMode = chosen('mode');
    showMaster();
  };
  $('load-master').onclick = async () => {
    const store = $('store').value;
    if (store === '+') return toast('請先選擇門市');
    try {
      draftMaster = {store,items:(await api(config,'master',{store})).items,imported:false};
      showMaster();
    } catch (error) { toast(error.message); }
  };
  async function readWorkbook(file) {
    const data = await file.arrayBuffer();
    if (!/\.csv$/i.test(file.name)) return XLSX.read(data,{type:'array',raw:true});
    const bytes = new Uint8Array(data);
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    let content;
    try { content = new TextDecoder('utf-8',{fatal:!hasBom}).decode(data); }
    catch (_) { content = new TextDecoder('big5').decode(data); }
    return XLSX.read(content,{type:'string',raw:true});
  }
  const sheetRows = (book,sheet) => XLSX.utils.sheet_to_json(book.Sheets[sheet],{header:1,raw:true,defval:'',range:0});
  function closeAliasDialog(restoreFocus = true) {
    aliasRows = null;
    $('alias-password').value = '';
    $('alias-overlay').hidden = true;
    if (restoreFocus) $('upload-aliases').focus();
  }
  function aliasConnectionError() {
    if (!navigator.onLine) return '離線時無法上傳條碼對照表，請恢復連線後再試';
    if (!config.url || !config.key) return '請先設定雲端網址與 API 金鑰';
    return '';
  }
  $('upload-aliases').onclick = async () => {
    const error = aliasConnectionError();
    if (error) return toast(error);
    const file = $('alias-file').files[0];
    if (!file) return toast('請選擇條碼對照表檔案');
    $('upload-aliases').disabled = true;
    try {
      const book = await readWorkbook(file);
      const rows = C.parseAliases(sheetRows(book,book.SheetNames.includes('Products') ? 'Products' : book.SheetNames[0]));
      if (!rows.length) throw new Error('檔案內沒有可上傳的條碼對照資料');
      if (view !== 'settings') return;
      aliasRows = rows;
      $('alias-error').textContent = '';
      $('alias-overlay').hidden = false;
      $('alias-password').focus();
    } catch (error) { toast(error.message || '無法讀取條碼對照表'); }
    finally { $('upload-aliases').disabled = false; }
  };
  $('alias-form').onsubmit = async event => {
    event.preventDefault();
    if (!aliasRows || aliasUpload) return;
    let password = $('alias-password').value;
    $('alias-password').value = '';
    const error = aliasConnectionError();
    if (error) { $('alias-error').textContent = error; return; }
    const rows = aliasRows, {url,key} = config;
    aliasUpload = true;
    $('confirm-aliases').disabled = $('cancel-aliases').disabled = $('upload-aliases').disabled = true;
    $('alias-error').textContent = '正在上傳…';
    try {
      if (aliasFetch) await aliasFetch.done;
      const pending = api({url,key},'uploadAliases',{password,rows},true);
      password = '';
      const {updatedAt,count} = await pending;
      const record = {rows,updatedAt,count};
      if (config.url === url && config.key === key) useAliases(record);
      nextAliasAt = Date.now()+180000;
      $('alias-file').value = '';
      closeAliasDialog(false);
      await S.putAliases(url,record);
    } catch (error) {
      if ($('alias-overlay').hidden) toast(error.message);
      else {
        $('alias-error').textContent = error.message;
        $('alias-password').focus();
      }
    } finally {
      aliasUpload = false;
      $('confirm-aliases').disabled = $('cancel-aliases').disabled = $('upload-aliases').disabled = false;
      if (view === 'settings' && $('alias-overlay').hidden) $('upload-aliases').focus();
    }
  };
  $('cancel-aliases').onclick = () => closeAliasDialog();
  $('alias-overlay').onkeydown = event => {
    if (event.key === 'Escape' && !aliasUpload) closeAliasDialog();
    if (event.key !== 'Tab') return;
    const first = $('alias-password'), last = aliasUpload ? first : $('cancel-aliases');
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  $('master-file').onchange = async () => {
    const file = $('master-file').files[0], store = $('store').value;
    if (!file) return;
    try {
      if (store === '+') throw new Error('請先選擇門市');
      const book = await readWorkbook(file);
      const sheet = book.SheetNames[0];
      const rows = sheetRows(book,sheet);
      draftMaster = {store,items:C.parseMaster(rows,sheet),imported:true};
      showMaster();
    } catch (error) { toast(error.message || '無法讀取主檔'); }
    finally { $('master-file').value = ''; }
  };
  $('send-master').onclick = async () => {
    const master = active && masters.get(active.code);
    if (!master || ending || !window.confirm('覆蓋場次主檔？')) return;
    try {
      await useMaster({...master,pending:true,overwrite:true});
      syncNow();
    } catch (error) { toast(error.message); }
  };
  $('reload-master').onclick = async () => {
    const current = active;
    try {
      await fetchMaster(current);
      if (active === current) refresh();
    } catch (error) { toast(error.message); }
  };
  $('start-form').onsubmit = begin;
  const manualToggle = $('manual-toggle');
  const manualForm = $('scan-form');
  let manualExpanded = false;
  function showManual() {
    manualToggle.setAttribute('aria-expanded',String(manualExpanded || manualForm.contains(document.activeElement)));
  }
  function focusScanInput(restoreManual = false) {
    const collapsed = manualToggle.getClientRects().length && !manualExpanded;
    (collapsed && !restoreManual ? manualToggle : $('barcode')).focus({preventScroll:true});
  }
  manualToggle.onclick = () => {
    manualExpanded = manualToggle.getAttribute('aria-expanded') === 'false';
    if (!manualExpanded) manualToggle.focus({preventScroll:true});
    showManual();
  };
  manualForm.addEventListener('focusin',showManual);
  $('barcode').addEventListener('input',scanner.activity);
  manualForm.addEventListener('focusout',event => {
    if (!manualForm.contains(event.relatedTarget)) manualToggle.setAttribute('aria-expanded',String(manualExpanded));
  });
  manualForm.onsubmit = async event => {
    event.preventDefault();
    scanner.activity();
    if (unknownScan) return;
    unlockAudio();
    const code = $('barcode').value;
    $('barcode').value = '';
    $('barcode').focus({preventScroll:true});
    await handleScan(code,'manual');
  };
  $('last-qty').onfocus = event => {
    qtyEdit = qtyEdit || lastId;
    refreshPause();
    event.target.select();
    if (document.body.classList.contains('scan-compact')) setTimeout(keepQtyVisible,300);
  };
  $('last-qty').onblur = event => {
    if (event.relatedTarget !== $('confirm-qty')) finishQty();
  };
  $('last-qty').onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finishQty();
      focusScanInput();
    }
  };
  $('confirm-qty').onmousedown = event => event.preventDefault();
  $('confirm-qty').onclick = () => {
    finishQty();
    focusScanInput();
  };
  $('confirm-qty').onblur = event => {
    if (event.relatedTarget !== $('last-qty')) finishQty();
  };
  for (const control of $('last-controls').querySelectorAll('[data-adjust]')) {
    control.onclick = () => {
      if (qtyEdit) {
        finishQty();
        $('last-qty').blur();
      }
      const line = lines.get(lastId);
      if (line) update(line,line.qty+Number(control.dataset.adjust));
    };
  }
  $('zone-chip').onclick = () => {
    if (!active || unknownScan || ending) return;
    finishQty();
    zoneOpen = true;
    refreshPause();
    $('scan-zone').value = active.zone || '';
    $('zone-overlay').hidden = false;
    $('scan-zone').focus();
  };
  $('zone-form').onsubmit = event => {
    event.preventDefault();
    closeZone(C.clean($('scan-zone').value));
  };
  $('clear-zone').onclick = () => closeZone('');
  $('cancel-zone').onclick = () => closeZone();
  $('search-master').onclick = () => showMasterSearch(true);
  $('back-to-choices').onclick = () => showMasterSearch(false);
  $('drop-s-unknown').onclick = $('drop-s-variant').onclick = () => {
    if (unknownScan?.dropS) finishUnknown(true,unknownScan.dropS);
  };
  $('count-variant-raw').onclick = () => finishUnknown(true);
  $('cancel-variant').onclick = () => finishUnknown();
  $('count-unknown').onclick = () => finishUnknown(true);
  $('cancel-unknown').onclick = $('cancel-search').onclick = () => finishUnknown();
  $('master-query').oninput = renderMasterResults;
  document.addEventListener('keydown',event => {
    if (!unknownScan && !zoneOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (zoneOpen) closeZone();
      else finishUnknown();
    }
    if (event.key === 'Tab') {
      const pane = $(zoneOpen ? 'zone-dialog' : unknownScan.picking ? 'variant-choices' :
        $('unknown-search').hidden ? 'unknown-choices' : 'unknown-search');
      const controls = [...pane.querySelectorAll('button,input')];
      const edge = event.shiftKey ? controls[0] : controls[controls.length-1];
      if (document.activeElement === edge || !pane.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? controls[controls.length-1] : controls[0]).focus();
      }
    }
  });
  $('camera').onclick = () => { unlockAudio(); scanner.toggle(); };
  $('flip').onclick = () => { unlockAudio(); scanner.switchCamera(); };
  $('torch').onclick = async () => {
    try { $('torch').setAttribute('aria-pressed',String(await scanner.toggleTorch())); }
    catch (_) { toast('無法切換手電筒'); }
  };
  $('refresh').onclick = () => refresh();
  $('filter-summary').onchange = renderSummaryItems;
  for (const event of ['input','search']) $('search-summary').addEventListener(event,renderSummaryItems);
  for (const extension of ['xlsx','csv']) {
    const trigger = $('export-'+extension);
    trigger.onclick = () => openExportDialog(extension,trigger);
  }
  $('export-form').onsubmit = submitExport;
  $('cancel-export').onclick = () => closeExportDialog();
  $('export-overlay').onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); closeExportDialog(); }
    if (event.key !== 'Tab') return;
    const first = $('csv-sheet-choice').hidden ? $('export-password') : $('csv-sheet'), last = $('cancel-export');
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  for (const id of ['url','key','device-name','dedupe','camera-resolution','beep','vibrate']) $(id).onchange = saveConfig;
  $('ping').onclick = async () => {
    if (!saveConfig()) return;
    $('ping').disabled = true;
    $('ping-result').textContent = '正在測試連線…';
    try { const result = await api(config,'ping'); $('ping-result').textContent = '連線成功 · '+clock(result.time); }
    catch (error) { $('ping-result').textContent = error.message; }
    finally { $('ping').disabled = false; }
  };
  $('rejected-backup').onclick = $('backup').onclick = () => download(JSON.stringify({device,deviceName:config.deviceName,lines:values(),sessions,masters:Object.fromEntries([...masters].map(([code,master]) => [code,master.items]))},null,2),
    'application/json',C.filename(summarySession() ? sessionName(summarySession()) : '本機備份','json'));
  $('clear-lines').onclick = async () => {
    if (!window.confirm('確定清除本機已上傳資料？')) return;
    try {
      for (const line of values()) {
        if (line.dirty || line.rejected || lines.get(line.id) !== line) continue;
        const write = S.remove(line.id);
        await write;
        if (lines.get(line.id) === line) lines.delete(line.id);
      }
      showQueue();
      toast('已清除本機已上傳資料');
    } catch (error) { toast(error.message); }
  };
  // Track single-finger taps while letting pans and form fields keep their native behavior.
  let touchStart, previousTap;
  document.addEventListener('gesturestart',event => event.preventDefault(),{passive:false});
  document.addEventListener('touchstart',event => {
    touchStart = event.touches.length === 1 ? event.touches[0] : null;
    if (!touchStart) previousTap = null;
  },{passive:true});
  document.addEventListener('touchcancel',() => { touchStart = previousTap = null; },{passive:true});
  document.addEventListener('touchend',event => {
    const start = touchStart, previous = previousTap;
    touchStart = previousTap = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || touch.identifier !== start.identifier || event.touches.length ||
        Math.hypot(touch.clientX-start.clientX,touch.clientY-start.clientY) > 10) return;
    const target = event.target;
    if (target.closest('input,textarea,select,label,[contenteditable]')) return;
    previousTap = {time:event.timeStamp,x:touch.clientX,y:touch.clientY};
    if (!event.cancelable || !previous || event.timeStamp-previous.time >= 300 ||
        Math.hypot(touch.clientX-previous.x,touch.clientY-previous.y) > 40) return;
    event.preventDefault();
    // Canceling touchend also suppresses the browser-generated click.
    target.closest('button,a[href]')?.click();
  },{passive:false});
  for (const event of ['pointerdown','touchend','click']) {
    document.addEventListener(event,unlockFallback);
  }
  for (const event of ['pointerdown','pointerup','touchend','click']) {
    document.addEventListener(event,unlockAudio);
  }
  window.addEventListener('pageshow',unlockAudio);
  window.addEventListener('focus',unlockAudio);
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) scanner.stop();
    else {
      unlockAudio();
      syncNow(false);
    }
  });
  window.addEventListener('pagehide',() => {
    closeExportDialog(false);
    $('admin-password').value = '';
    $('end-overlay').hidden = true;
    closeAliasDialog(false);
    scanner.stop();
  });
  window.addEventListener('online',async () => { refreshAliases(true); showQueue(); if (!ending) await syncNow(); if (view === 'start') storeChanged(); });
  window.addEventListener('offline',showQueue);
  window.InventoryApp = {handleScan,syncNow,getState:() => ({
    active:active && {...active},lines:values().map(line => ({...line})),device,view,
    lastFeedback,dialogOpen:!!unknownScan,scannerPaused:!!(qtyEdit || unknownScan || zoneOpen),
    pending:values().filter(line => line.dirty).length
  })};
  applySetupLink();
  $('missing-api-key').hidden = !config.url || !!config.key;
  localReady.then(() => {
    $('ios-note').hidden = !ios && !/Line\//i.test(ua);
    storeOptions(summarySession() && summarySession().store);
    $('counter').value = active ? active.counter : S.get('counter','');
    $('zone').value = S.get('zone',active && active.zone || '');
    renderRecentZones();
    if (active) preferredMode = active.mode;
    const saved = active && sessions[active.code];
    if (saved && (saved.status === '已結束' || (config.url && saved.pending && !saved.status))) {
      closeSession(saved);
    }
    storeChanged();
    identity();
    showQueue();
    if (active) {
      lastId = values().filter(line => !line.deleted && C.sameScope(line,scope()))
        .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      lastId = lastId && lastId.id;
      go('scan');
    }
    setInterval(() => {
      refreshAliases();
      syncNow(false);
    },interval);
    refreshAliases();
    syncNow(false);
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
