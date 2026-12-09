(function () {
  const formats = ['ean_13','ean_8','upc_a','upc_e','code_128','code_39'];
  const DECODE_INTERVALS = Object.freeze({barcodeDetector:120,zxing:190});
  const SCAN_TIMINGS = Object.freeze({enhanceAfter:1800,enhanceFor:9000,throttleAfter:25000});

  function scanState(state,now,event,timings = SCAN_TIMINGS) {
    if (event === 'reset' || event === 'read') {
      return {mode:'powerSave',modeSince:now,lastActivityAt:now,throttled:false};
    }
    const lastActivityAt = event === 'activity' ? now : state.lastActivityAt;
    const enhanced = state.mode === 'enhanced';
    const changeMode = event === 'tick' && now-state.modeSince >= (enhanced ? timings.enhanceFor : timings.enhanceAfter);
    return {
      mode:changeMode ? (enhanced ? 'powerSave' : 'enhanced') : state.mode,
      modeSince:changeMode ? now : state.modeSince,
      lastActivityAt,
      throttled:now-lastActivityAt >= timings.throttleAfter
    };
  }

  function cropDrawSize(width,height) {
    const scale = Math.min(1,720/Math.max(width,height));
    return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
  }

  function detailBandRect({x,y,width,height}) {
    return {x,y:y+height/4,width,height:height/2};
  }

  function detailBandDrawSize(width,height) {
    return {width:1920,height:Math.max(1,Math.round(height*1920/width))};
  }

  function previewMismatch(video,preview) {
    if (!(video.srcObject || video.currentSrc) || video.parentElement !== preview) return false;
    const box = preview.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const frame = video.getBoundingClientRect();
    return ['left','top','width','height'].some(key => Math.abs(frame[key]-box[key]) > 3);
  }

  function fitPreview(video) {
    video.removeAttribute('width');
    video.removeAttribute('height');
    Object.assign(video.style,{
      position:'absolute',inset:'0',width:'100%',height:'100%',
      minWidth:'100%',minHeight:'100%',maxWidth:'none',maxHeight:'none',
      objectFit:'cover',objectPosition:'center'
    });
  }

  function stripeBounds(pixels,width,firstRow,rowCount,stride) {
    const votes = new Uint16Array(width);
    const step = Math.max(1,Math.round(width/720));
    for (let y = firstRow; y < firstRow+rowCount; y++) {
      const row = y*width*stride;
      for (let x = step; x < width; x++) {
        const i = row+x*stride;
        // Canvas frames use the green channel as a luminance proxy.
        if (Math.abs(pixels[i]-pixels[i-step*stride]) >= 92) votes[x-Math.floor(step/2)]++;
      }
    }
    const edges = [];
    const minVotes = rowCount <= 5 ? rowCount : Math.ceil(rowCount*.65);
    for (let x = 1; x < width; x++) {
      if (votes[x] < minVotes) continue;
      const first = x;
      // An upscaled edge can span several adjacent columns.
      if (step > 1) {
        while (x+1 < width && votes[x+1] >= minVotes) x++;
      }
      edges.push(Math.floor((first+x)/2));
    }
    const windowWidth = Math.max(24,Math.round(width*24/720));
    let left = -1, right = -1, first = 0;
    for (let last = 0; last < edges.length; last++) {
      while (edges[last]-edges[first] >= windowWidth) first++;
      if (last-first < 4) continue;
      if (left < 0) left = edges[first];
      right = edges[last];
    }
    return left >= 0 && right-left >= windowWidth ? {left,right} : null;
  }

  function repairQuietZone(pixels,width,height,stride = 1) {
    const rows = Math.max(1,Math.round(height*.4));
    const bounds = stripeBounds(pixels,width,Math.floor((height-rows)/2),rows,stride);
    if (!bounds) return false;
    const {left,right} = bounds;
    for (let y = 0; y < height; y++) {
      const row = y*width*stride;
      pixels.fill(255,row,row+Math.max(0,left-1)*stride);
      pixels.fill(255,row+Math.min(width,right+1)*stride,row+width*stride);
    }
    return true;
  }

  function percentile(histogram,count,fraction) {
    const target = count*fraction;
    let cumulative = 0;
    for (let i = 0; i < histogram.length; i++) {
      cumulative += histogram[i];
      if (cumulative >= target) return i;
    }
    return 255;
  }

  function faintBounds(pixels,width,firstRow,rows,stride,gate = false) {
    const channel = stride === 4 ? 1 : 0;
    const gradients = new Uint32Array(256);
    for (let y = firstRow; y < firstRow+rows; y += 2) {
      const row = y*width*stride+channel;
      for (let x = 1; x < width; x++) {
        const i = row+x*stride;
        gradients[Math.abs(pixels[i]-pixels[i-stride])]++;
      }
    }
    const p97 = percentile(gradients,Math.ceil(rows/2)*(width-1),.97);
    const threshold = Math.max(16,Math.min(92,Math.round(p97*.3)));
    const votes = new Uint32Array(width), negative = new Uint32Array(width);
    for (let y = firstRow; y < firstRow+rows; y++) {
      const row = y*width*stride+channel;
      for (let x = 1; x < width; x++) {
        const i = row+x*stride;
        const gradient = pixels[i]-pixels[i-stride];
        if (Math.abs(gradient) < threshold) continue;
        votes[x]++;
        if (gradient < 0) negative[x]++;
      }
    }
    const edges = [], signs = [];
    const minVotes = gate ? rows : Math.ceil(rows*.35);
    for (let x = 1; x < width; x++) {
      if (votes[x] < minVotes) continue;
      edges.push(x);
      signs.push(negative[x]*2 > votes[x] ? -1 : 1);
    }
    const windowWidth = 24;
    let first = 0, leftIndex = -1, rightIndex = -1;
    for (let last = 0; last < edges.length; last++) {
      while (edges[last]-edges[first] >= windowWidth) first++;
      if (last-first < 4) continue;
      if (leftIndex < 0) leftIndex = first;
      rightIndex = last;
    }
    if (leftIndex < 0) return null;
    // Strip dark-surround label edges. The first bar falls and the last bar rises.
    while (leftIndex < rightIndex && signs[leftIndex] > 0) leftIndex++;
    while (rightIndex > leftIndex && signs[rightIndex] < 0) rightIndex--;
    const left = edges[leftIndex], right = edges[rightIndex];
    return right-left >= windowWidth ? {left,right} : null;
  }

  function enhanceFaint(pixels,width,height,stride = 1) {
    const rows = Math.max(1,Math.round(height*.4));
    const firstRow = Math.floor((height-rows)/2);
    const bounds = faintBounds(pixels,width,firstRow,rows,stride);
    if (!bounds) return false;
    const {left,right} = bounds;
    const channel = stride === 4 ? 1 : 0;
    const histogram = new Uint32Array(256);
    for (let y = firstRow; y < firstRow+rows; y++) {
      for (let x = left; x <= right; x++) histogram[pixels[(y*width+x)*stride+channel]]++;
    }
    const count = rows*(right-left+1);
    const low = percentile(histogram,count,.03), high = percentile(histogram,count,.97);
    const scale = high-low >= 24 ? 255/(high-low) : 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y*width+x)*stride;
        const outside = x < left-1 || x > right+1;
        if (!outside && !scale) continue;
        const value = outside ? 255 : (pixels[i+channel]-low)*scale;
        pixels.fill(value,i,i+(stride === 4 ? 3 : 1));
      }
    }
    return true;
  }

  function decoder(onFailure) {
    const z = window.ZXing;
    const reader = new z.MultiFormatReader();
    const hints = new Map([[z.DecodeHintType.POSSIBLE_FORMATS,formats.map(format => z.BarcodeFormat[format.toUpperCase()])],
      [z.DecodeHintType.TRY_HARDER,true]]);
    reader.setHints(hints);
    return (canvas,global = false) => {
      try {
        const source = new z.HTMLCanvasElementLuminanceSource(canvas);
        const bitmap = new z.BinaryBitmap(global ? new z.GlobalHistogramBinarizer(source) : new z.HybridBinarizer(source));
        return [reader.decodeWithState(bitmap).getText()];
      } catch (error) {
        onFailure?.(error instanceof z.NotFoundException ? 'NotFound' : error.constructor.name);
        if (!(error instanceof z.NotFoundException || error instanceof z.ChecksumException || error instanceof z.FormatException)) throw error;
        return [];
      }
    };
  }
  function create(video, onScan, onState, {getResolution = () => 'standard'} = {}) {
    const preview = video.parentElement;
    let previewRetry, nextPreviewFit = 0;
    let previewTimer;
    function relayout() {
      if (previewRetry != null || !previewMismatch(video,preview)) return;
      const wait = nextPreviewFit-performance.now();
      if (wait > 0) {
        // Hysteresis: never repair twice within the cool-down, but do re-check afterwards.
        if (previewTimer == null) previewTimer = setTimeout(() => { previewTimer = null; relayout(); },wait+20);
        return;
      }
      previewRetry = requestAnimationFrame(() => {
        previewRetry = null;
        if (!previewMismatch(video,preview)) return;
        fitPreview(video);
        nextPreviewFit = performance.now()+1500;
      });
    }
    for (const event of ['loadedmetadata','loadeddata','resize']) {
      video.addEventListener(event,relayout);
    }
    for (const event of ['resize','orientationchange','pageshow']) {
      window.addEventListener(event,relayoutAfterShow);
    }
    window.visualViewport?.addEventListener('resize',relayoutAfterShow);
    document.addEventListener('visibilitychange',() => {
      if (!document.hidden) relayoutAfterShow();
    });
    if (window.ResizeObserver) new ResizeObserver(relayout).observe(preview);
    const guide = preview.querySelector('.guide');
    // Both engines decode the same offscreen canvases. Resizing them cannot shift the DOM.
    const surfaces = Array.from({length:2},() => {
      const canvas = document.createElement('canvas');
      return {canvas,context:canvas.getContext('2d',{willReadFrequently:true})};
    });
    const idleOverlay = preview.querySelector('#scan-idle');
    const params = new URLSearchParams(location.search);
    const faintRetry = params.get('faintRetry') !== '0';
    const quietRepair = params.get('quietRepair') !== '0';
    const debug = params.get('debug') === '1' ? {} : null;
    let nextTickRelayout = 0;
    if (debug) {
      const overlay = document.createElement('div');
      overlay.id = 'camera-debug';
      Object.assign(overlay.style,{
        left:'0',top:'0',zIndex:'10000',
        background:'#000b',color:'#fff',font:'11px monospace',whiteSpace:'pre',overflow:'hidden',
        padding:'4px',width:'min(100vw, 56ch)',height:'calc(10 * 1.2em + 8px)',lineHeight:'1.2'
      });
      document.body.append(overlay);
      const formatRect = rect => [rect.x,rect.y,rect.width,rect.height].map(Math.round).join(', ');
      const update = () => {
        if (!decodeFrame) {
          overlay.style.left = overlay.style.top = '0';
          overlay.textContent = 'off';
          return;
        }
        const previewBox = preview.getBoundingClientRect();
        overlay.style.left = Math.max(0,previewBox.left)+'px';
        overlay.style.top = Math.max(0,previewBox.top)+'px';
        const mode = idle ? 'idle 暫停' : state.throttled ? '降頻' : state.mode === 'enhanced' ? '加強' : '省電';
        overlay.textContent = [
          debug.engine+' · '+mode+' · '+resolution+' · '+video.videoWidth+'×'+video.videoHeight,
          ...debug.constraints,
          'video '+formatRect(video.getBoundingClientRect())+' · preview '+formatRect(previewBox),
          'object-fit '+getComputedStyle(video).objectFit,
          'crop '+(debug.crop ? formatRect(debug.crop) : '–')+' · canvas '+(debug.draw || '–'),
          '解碼 '+debug.decodes+' · 靜區修復 '+debug.repairs+' 次 / '+debug.successes+' 成功',
          'gate '+debug.gates+' · enhance '+debug.enhances+' / '+debug.enhancedSuccesses+' 成功',
          'Global '+debug.globalSuccesses+' · BarcodeDetector '+debug.nativeSuccesses+' 成功',
          '原始結果 '+(debug.raw || '–')+' · NotFound '+debug.notFound
        ].join('\n');
      };
      overlay.textContent = 'off';
      setInterval(update,500);
    }
    function timing(name,fallback,min = 1) {
      const value = params.get(name)?.trim();
      return value && Number.isFinite(Number(value)) ? Math.max(min,Number(value)) : fallback;
    }
    const idleDelay = timing('idlePause',60000,500);
    const timings = Object.fromEntries(Object.entries(SCAN_TIMINGS)
      .map(([name,fallback]) => [name,timing(name,fallback)]));
    let resolution, requested = false, startQueue = Promise.resolve();
    let stream, track, facing = 'environment', generation = 0, torch = false;
    let paused = false, pauseVersion = 0, idle = false, busy = false;
    let decodeTimer, idleTimer, decodeFrame, interval;
    let state, pausedAt, pausedTime, useDetail, attempts;

    function activeNow() {
      return (pausedAt ?? performance.now())-pausedTime;
    }

    function resetScanState() {
      const now = performance.now();
      pausedAt = paused ? now : null;
      pausedTime = 0;
      state = scanState(null,now,'reset',timings);
      useDetail = true;
    }

    if (params.get('cameraStats') === '1') {
      Object.defineProperty(window,'cameraStats',{get:() => ({
        mode:state?.mode,throttled:state?.throttled ?? false,paused,idle,
        running:!!decodeFrame,interval:state?.throttled ? 400 : interval,
        attempts:{...attempts}
      })});
    }

    function relayoutAfterShow() {
      const token = generation;
      const refresh = () => {
        if (token === generation) relayout();
      };
      requestAnimationFrame(() => requestAnimationFrame(refresh));
      setTimeout(refresh,75);
    }

    function clearDecodeTimer() {
      clearTimeout(decodeTimer);
      decodeTimer = null;
    }
    function resetIdleTimer() {
      clearTimeout(idleTimer);
      if (!decodeFrame || paused || idle) return;
      idleTimer = setTimeout(() => {
        idle = true;
        pauseVersion++;
        clearDecodeTimer();
        idleOverlay.hidden = false;
      },idleDelay);
    }
    function scheduleDecode() {
      if (decodeFrame && !paused && !idle && !busy && decodeTimer == null) {
        decodeTimer = setTimeout(tick,state.throttled ? 400 : interval);
      }
    }
    async function tick() {
      decodeTimer = null;
      if (!decodeFrame || paused || idle || busy) return;
      if (video.readyState < 2) {
        scheduleDecode();
        return;
      }
      const token = generation;
      const version = pauseVersion;
      busy = true;
      try {
        const next = scanState(state,activeNow(),'tick',timings);
        if (next.mode !== state.mode) useDetail = true;
        state = next;
        const codes = await decodeFrame(state.mode === 'enhanced' && useDetail);
        for (const code of codes) {
          if (token !== generation || version !== pauseVersion) break;
          if (!code) continue;
          state = scanState(state,activeNow(),'read',timings);
          useDetail = true;
          resetIdleTimer();
          onScan(code,'camera');
        }
      } catch (error) {
        if (token === generation) {
          if (debug) debug.raw = error.name;
          stop();
          onState(false,false,'無法辨識鏡頭畫面，請重新開啟鏡頭');
        }
      } finally {
        busy = false;
        scheduleDecode();
      }
    }
    function activity() {
      if (!decodeFrame || idle) return;
      const wasThrottled = state.throttled;
      // Interactions restore cadence without advancing the enhancement cycle.
      state = scanState(state,activeNow(),'activity',timings);
      if (wasThrottled) {
        clearDecodeTimer();
        scheduleDecode();
      }
    }
    for (const event of ['pointerdown','touchstart','click']) {
      document.addEventListener(event,activity,{passive:true});
    }
    preview.addEventListener('click',() => {
      if (!idle || paused) return;
      relayout();
      idle = false;
      resetScanState();
      idleOverlay.hidden = true;
      resetIdleTimer();
      scheduleDecode();
    });
    function stop(keepPreview = false) {
      generation++;
      requested = false;
      nextTickRelayout = 0;
      cancelAnimationFrame(previewRetry);
      previewRetry = null;
      decodeFrame = null;
      clearDecodeTimer();
      clearTimeout(idleTimer);
      idle = false;
      idleOverlay.hidden = true;
      if (stream) stream.getTracks().forEach(item => item.stop());
      stream = track = null;
      if (video.srcObject) video.srcObject = null;
      torch = false;
      if (!keepPreview) onState(false,false,'');
    }
    function start() {
      stop(true);
      requested = true;
      const token = generation;
      // Track.stop releases our tracks synchronously. Serialize pending camera requests
      // so a stale stream is also stopped before the newest request opens a camera.
      startQueue = startQueue.then(() => {
        if (token === generation && !document.hidden) return openCamera(token);
      });
      return startQueue;
    }
    async function openCamera(token) {
      try {
        if (!window.isSecureContext) throw new Error('需 HTTPS 才能開鏡頭');
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('此瀏覽器無法使用相機');
        const facingMode = {ideal:facing};
        resolution = getResolution() === 'high' ? 'high' : 'standard';
        const high = resolution === 'high';
        timings.enhanceAfter = timing('enhanceAfter',high ? 600 : SCAN_TIMINGS.enhanceAfter);
        const videoConstraints = {facingMode,width:{ideal:high ? 1920 : 1280,max:1920},
          height:{ideal:high ? 1080 : 720,max:1920},aspectRatio:{ideal:16/9}};
        if (debug) debug.constraints = [
          'constraints '+facing+' · aspectRatio ideal 16/9',
          'width '+videoConstraints.width.ideal+'/1920 · height '+videoConstraints.height.ideal+'/1920 (ideal/max)'
        ];
        let media;
        try {
          media = await navigator.mediaDevices.getUserMedia({video:videoConstraints,audio:false});
        } catch (error) {
          if (error.name !== 'OverconstrainedError' || token !== generation) throw error;
          if (debug) debug.constraints[0] = 'fallback '+facing+' only · requested ideal/max below';
          media = await navigator.mediaDevices.getUserMedia({video:{facingMode}});
        }
        if (token !== generation) { media.getTracks().forEach(item => item.stop()); return; }
        stream = media;
        track = stream.getVideoTracks()[0];
        track.addEventListener('ended',() => {
          if (token === generation) { stop(); onState(false,false,'鏡頭已停止'); }
        });
        const capabilities = track.getCapabilities ? track.getCapabilities() : {};
        if (capabilities.focusMode?.includes('continuous')) {
          try { await track.applyConstraints({advanced:[{focusMode:'continuous'}]}); }
          catch (_) { /* 使用鏡頭預設對焦 */ }
          if (token !== generation) return;
        }
        onState(true,!!capabilities.torch,'');
        video.srcObject = stream;
        if (video.getClientRects().length) await video.play();
        if (token !== generation) return;
        relayout();
        relayoutAfterShow();
        let decode, native = false;
        // Android Chrome uses BarcodeDetector when all formats are supported, otherwise
        // ZXing. Both use the 720 guide crop and 1920 central band with the shared retry.
        let repairing = false;
        const recordFailure = debug ? name => {
          if (repairing || token !== generation) return;
          debug.raw = name;
          if (name === 'NotFound') debug.notFound++;
        } : null;
        if ('BarcodeDetector' in window && params.get('engine') !== 'zxing') {
          try {
            const supported = await window.BarcodeDetector.getSupportedFormats();
            if (formats.every(format => supported.includes(format))) {
              const detector = new window.BarcodeDetector({formats});
              native = true;
              decode = async crop => {
                try { return (await detector.detect(crop)).map(result => result.rawValue); }
                catch (error) {
                  recordFailure?.(error.name);
                  native = false;
                  decode = decoder(recordFailure);
                  if (token === generation) {
                    interval = DECODE_INTERVALS.zxing;
                    if (debug) debug.engine = 'ZXing';
                  }
                  return [];
                }
              };
            }
          } catch (_) { /* 改用 ZXing */ }
        }
        if (token !== generation) return;
        interval = decode ? DECODE_INTERVALS.barcodeDetector : DECODE_INTERVALS.zxing;
        if (debug) Object.assign(debug,{
          engine:decode ? 'BarcodeDetector' : 'ZXing',decodes:0,repairs:0,successes:0,
          gates:0,enhances:0,enhancedSuccesses:0,globalSuccesses:0,nativeSuccesses:0,
          raw:null,notFound:0,crop:null,draw:null
        });
        decode = decode || decoder(recordFailure);
        resetScanState();
        attempts = {powerSave:0,enhanced:0,throttled:0,full:0,detail:0};
        decodeFrame = async function decodeGuide(detail) {
          const version = pauseVersion;
          const previewBox = preview.getBoundingClientRect();
          if (performance.now() >= nextTickRelayout) {
            nextTickRelayout = performance.now()+500;
            relayout();
          }
          const box = video.getBoundingClientRect();
          const frame = guide.getBoundingClientRect();
          if (!box.width || !box.height || !video.videoWidth || !video.videoHeight) return [];
          // Include 5% of the guide size on each side for barcodes near the edge.
          const crop = window.InvCore.guideToVideoRect({
            videoW:video.videoWidth,videoH:video.videoHeight,boxW:box.width,boxH:box.height,
            fit:getComputedStyle(video).objectFit,
            guide:{left:frame.left-box.left-frame.width*.05,top:frame.top-box.top-frame.height*.05,
              width:frame.width*1.1,height:frame.height*1.1}
          });
          if (!crop.width || !crop.height) return [];
          const {x,y,width,height} = detail ? detailBandRect(crop) : crop;
          const draw = detail ? detailBandDrawSize(width,height) : cropDrawSize(width,height);
          if (state.mode === 'enhanced') useDetail = !useDetail;
          const {canvas,context} = surfaces[Number(detail)];
          if (canvas.width !== draw.width) canvas.width = draw.width;
          if (canvas.height !== draw.height) canvas.height = draw.height;
          context.drawImage(video,x,y,width,height,0,0,draw.width,draw.height);
          attempts[state.mode]++;
          if (state.throttled) attempts.throttled++;
          attempts[detail ? 'detail' : 'full']++;
          if (debug) {
            debug.crop = {x,y,width,height};
            debug.draw = draw.width+'×'+draw.height;
            debug.decodes++;
            debug.raw = null;
          }
          const codes = await decode(canvas);
          if (token !== generation || version !== pauseVersion) return [];
          if (debug) debug.raw = codes[0] || debug.raw || 'NotFound';
          if (codes.length || !quietRepair) return codes;
          const rows = Math.min(5,draw.height);
          const sample = context.getImageData(0,Math.floor((draw.height-rows)/2),draw.width,rows);
          const striped = faintRetry ? faintBounds(sample.data,draw.width,0,rows,4,true) :
            stripeBounds(sample.data,draw.width,0,rows,4);
          if (!striped) return codes;
          if (debug) debug.gates++;
          const image = context.getImageData(0,0,draw.width,draw.height);
          const enhance = faintRetry ? enhanceFaint : repairQuietZone;
          if (!enhance(image.data,draw.width,draw.height,4)) return codes;
          context.putImageData(image,0,0);
          if (debug) {
            debug.repairs++;
            if (faintRetry) debug.enhances++;
            debug.decodes++;
          }
          repairing = true;
          const usedNative = native;
          let repaired = await decode(canvas);
          let globalSuccess = false;
          if (token !== generation || version !== pauseVersion) {
            repairing = false;
            return [];
          }
          if (!repaired.length && faintRetry && !usedNative) {
            if (debug) debug.decodes++;
            repaired = decode(canvas,true);
            globalSuccess = !!repaired.length;
          }
          repairing = false;
          if (debug && repaired.length) {
            debug.successes++;
            if (faintRetry) debug.enhancedSuccesses++;
            if (usedNative) debug.nativeSuccesses++;
            if (globalSuccess) debug.globalSuccesses++;
          }
          return repaired;
        };
        resetIdleTimer();
        scheduleDecode();
      } catch (error) {
        if (token !== generation) return;
        stop();
        const message = error.name === 'NotAllowedError' ? '請在瀏覽器設定允許相機' :
          error.name === 'NotFoundError' ? '找不到相機' :
          ['需 HTTPS 才能開鏡頭','此瀏覽器無法使用相機'].includes(error.message) ? error.message : '無法開啟相機，請確認相機未被占用';
        onState(false,false,message);
      }
    }
    return {start,stop,isRequested:() => requested,restart:() => requested && start(),activity,relayout,relayoutAfterShow,pause:() => {
      if (paused) return;
      paused = true;
      pausedAt = performance.now();
      pauseVersion++;
      clearDecodeTimer();
      resetIdleTimer();
      idleOverlay.hidden = true;
    },resume:() => {
      if (!paused) return;
      paused = false;
      if (stream && video.paused) {
        const token = generation;
        video.play().catch(() => {
          if (token === generation) {
            stop();
            onState(false,false,'無法開啟相機，請確認相機未被占用');
          }
        });
      }
      pausedTime += performance.now()-pausedAt;
      pausedAt = null;
      idleOverlay.hidden = !idle;
      resetIdleTimer();
      scheduleDecode();
    },toggle:() => requested ? stop() : start(),switchCamera:() => {
      facing = facing === 'environment' ? 'user' : 'environment';
      return start();
    },toggleTorch:async () => {
      if (!track) return false;
      await track.applyConstraints({advanced:[{torch:!torch}]});
      torch = !torch;
      return torch;
    }};
  }
  const scanner = {create,DECODE_INTERVALS,SCAN_TIMINGS,scanState,cropDrawSize,detailBandRect,detailBandDrawSize,repairQuietZone,enhanceFaint};
  if (typeof module === 'object' && module.exports) module.exports = scanner;
  else window.InvScanner = scanner;
})();
