/* Leaf Check UI. All model settings come from model/config.json (written by export_model.sh). */
(function () {
  'use strict';

  // onnxruntime-web version the real app pins (named in the model details).
  const ORT_VERSION = '1.20.1';

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  // Portfolio preview: Run B's settings, with a simulated engine in place of the ONNX model (see sim-engine.js).
  const MODEL_DIR = 'model/';
  const now = () => performance.now();

  let cfg = null;
  let engine = null;      // { run(msg, transfer) }
  let modelInfo = null;
  let busy = false;
  let last = null;        // { bitmap, crop, res, sample }
  let lastInput = null;   // { source, sample } for re-running when an option changes

  // ---------- small helpers ----------
  const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}<small>s</small>` : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)}<small>ms</small>`);
  const fmtMB = (bytes) => `${(bytes / 1e6).toFixed(1)}<small>MB</small>`;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function showError(msg) { $('err').textContent = msg; console.error(msg); }

  async function loadModel() {
    const t0 = now();
    cfg = await (await fetch(MODEL_DIR + 'config.json', { cache: 'no-cache' })).json();
    $('modelName').textContent = cfg.model_name || 'Segmentation model';
    applyConfigToUi();

    const bytes = cfg.model_bytes;
    $('modelBar').style.width = '100%';
    $('mSize').innerHTML = fmtMB(bytes);
    $('modelState').textContent = 'starting';
    const t1 = now();
    engine = { kind: 'simulated', init: (m) => window.SimEngine.init(m), run: (m) => window.SimEngine.run(m) };
    const info = await engine.init({ config: cfg });
    const tInit = now() - t1;
    modelInfo = { bytes, file: cfg.model_file, precision: cfg.precision, downloadMs: 0, initMs: tInit, createMs: info.createMs, warmupMs: 0,
      backend: info.backend, threads: 1, engine: engine.kind, outputs: info.outputs, inputName: info.inputName, note: 'simulated' };
    $('mLoad').innerHTML = fmtMs(tInit);
    $('mBackend').innerHTML = 'Preview<small> sim</small>';
    $('modelState').textContent = 'ready';
    $('modelState').classList.add('ready');
    $('modelProgress').classList.add('done');
    $('modelDetail').textContent =
      'The real app downloads this ' + (bytes / 1e6).toFixed(1) + ' MB FP16 ONNX model and runs it with onnxruntime-web ' + ORT_VERSION +
      ' (measured start-up about 1.1 s, 4 threads, on a laptop). Here, colour rules stand in for the model: on the 6 test leaves it reproduces ' +
      'the real model\'s recorded spot counts, classes and timings, with approximate outlines and confidences; on your own photos everything is approximate.';
    setEnabled(true);
    return modelInfo;
  }

  function applyConfigToUi() {
    const pp = cfg.phone_photo || {};
    $('optMatch').checked = params.has('match') ? params.get('match') !== '0' : pp.match_training_resolution !== false;
    $('optCrop').checked = params.has('crop') ? params.get('crop') !== '0' : pp.center_crop_square !== false;
    const px = pp.train_image_px;
    $('optMatchHint').textContent = px
      ? `The model learned from ${px}×${px} px close-ups. On: the photo is first shrunk to ${px} px, so spots appear at the size the model knows. Off: the photo goes in at ${cfg.imgsz} px.`
      : 'No training image size in the model config, so this has no effect.';
    const parts = [];
    if (cfg.model_name) parts.push(cfg.model_name);
    if (cfg.training_run) parts.push(cfg.training_run);
    parts.push(`input ${cfg.imgsz}×${cfg.imgsz}`);
    parts.push(`confidence ≥ ${cfg.conf}`);
    parts.push(`NMS IoU ${cfg.iou}`);
    parts.push(`${String(cfg.precision || '').toUpperCase()} ONNX`);
    if (cfg.params) parts.push(`${(cfg.params / 1e6).toFixed(2)} M parameters`);
    if (cfg.export_date) parts.push(`exported ${cfg.export_date.slice(0, 10)}` + (cfg.ultralytics_version ? ` with Ultralytics ${cfg.ultralytics_version}` : ''));
    $('about').textContent = 'Model: ' + parts.join(' · ') + '. Classes: ' + cfg.classes.map((c) => c.label).join(', ') + '.';
  }

  function setEnabled(on) {
    $('camBtn').classList.toggle('disabled', !on);
    $('fileBtn').classList.toggle('disabled', !on);
    $('camBtn2').classList.toggle('disabled', !on);
    document.querySelectorAll('.sample').forEach((b) => { b.disabled = !on; });
  }

  // ---------- image handling ----------
  async function decodeImage(source) {
    let blob = source;
    if (typeof source === 'string') blob = await (await fetch(source)).blob();
    try {
      // Applies the EXIF rotation that phone cameras store instead of rotating the pixels.
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch (e) {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        await img.decode();
        return img; // <img> also honours EXIF orientation in current browsers
      } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    }
  }
  const dims = (im) => ({ w: im.naturalWidth || im.width, h: im.naturalHeight || im.height });

  function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // Crop (optional), then shrink to the working size. Shrinks in halving steps so big photos are
  // averaged rather than aliased. Never enlarges: the engine's letterbox does the upscaling.
  function makeSource(bitmap, opts) {
    const d = dims(bitmap);
    let cx = 0, cy = 0, cw = d.w, ch = d.h;
    if (opts.crop && cw !== ch) {
      const s = Math.min(cw, ch);
      cx = Math.floor((cw - s) / 2); cy = Math.floor((ch - s) / 2); cw = ch = s;
    }
    const pp = cfg.phone_photo || {};
    const longTarget = opts.match && pp.train_image_px ? pp.train_image_px : cfg.imgsz;
    const scale = Math.min(1, longTarget / Math.max(cw, ch));
    const tw = Math.max(1, Math.round(cw * scale)), th = Math.max(1, Math.round(ch * scale));

    let cur = bitmap, sx = cx, sy = cy, sw = cw, sh = ch;
    while (sw / 2 >= tw * 1.0001 && sh / 2 >= th * 1.0001) {
      const nw = Math.max(tw, Math.ceil(sw / 2)), nh = Math.max(th, Math.ceil(sh / 2));
      const c = canvasOf(nw, nh);
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(cur, sx, sy, sw, sh, 0, 0, nw, nh);
      cur = c; sx = 0; sy = 0; sw = nw; sh = nh;
    }
    const c = canvasOf(tw, th);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingEnabled = !(sw === tw && sh === th);
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, sx, sy, sw, sh, 0, 0, tw, th);
    const data = x.getImageData(0, 0, tw, th).data;
    return { rgba: data, sw: tw, sh: th, crop: { x: cx, y: cy, w: cw, h: ch }, scale };
  }

  // ---------- run ----------
  async function analyze(source, sample, overrides) {
    if (!engine || busy) return null;
    busy = true;
    lastInput = { source, sample };
    const opts = Object.assign({ match: $('optMatch').checked, crop: $('optCrop').checked }, overrides || {});
    $('result').hidden = false;
    $('busy').hidden = false;
    setVerdict('pending', '…', 'Analysing', '');
    try {
      const t0 = now();
      const bitmap = await decodeImage(source);
      const src = makeSource(bitmap, opts);
      const tMain = now() - t0;
      const res = await engine.run({ rgba: src.rgba.buffer, sw: src.sw, sh: src.sh, conf: opts.conf, iou: opts.iou, file: sample && sample.file }, [src.rgba.buffer]);
      res.timing.preMs = tMain + res.timing.tensorMs;
      last = { bitmap, crop: src.crop, res, sample, opts, original: dims(bitmap) };
      const td = now();
      draw();
      res.timing.drawMs = now() - td;
      res.timing.totalMs = now() - t0;
      report();
      return res;
    } catch (err) {
      setVerdict('failed', '!', 'Could not analyse this image', String(err.message || err));
      showError(String(err.message || err));
      return null;
    } finally {
      busy = false;
      $('busy').hidden = true;
    }
  }

  function setVerdict(kind, icon, title, sub) {
    $('verdict').className = 'verdict ' + kind;
    $('verdict').innerHTML = `<span class="icon" aria-hidden="true">${esc(icon)}</span><span><b>${esc(title)}</b><small>${esc(sub)}</small></span>`;
  }

  function report() {
    const { res, sample, opts, original, crop } = last;
    const n = res.dets.length;
    const counts = cfg.classes.map(() => 0);
    res.dets.forEach((d) => { counts[d.cls]++; });
    let truth = '';
    if (sample && sample.true_spots != null) truth = sample.true_spots === 0 ? 'Test image labelled healthy (no spots).' : `Test image with ${sample.true_spots} labelled spots.`;
    if (n === 0) {
      setVerdict('healthy', '✓', 'Healthy, no disease spots found', truth || `Nothing above ${Math.round(cfg.conf * 100)}% confidence.`);
    } else {
      const kinds = cfg.classes.filter((c, i) => counts[i]).map((c) => c.label).join(', ');
      setVerdict('found', n > 99 ? '99+' : String(n), `${n} disease spot${n === 1 ? '' : 's'} found: ${kinds}`, truth);
    }
    $('counts').innerHTML = cfg.classes.map((c, i) => (counts[i]
      ? `<span class="chip"><i class="swatch" style="background:${esc(c.color)}"></i>${esc(c.label)} × ${counts[i]}</span>` : '')).join('');

    const t = res.timing;
    $('tPre').innerHTML = fmtMs(t.preMs);
    $('tInf').innerHTML = fmtMs(t.inferMs);
    $('tPost').innerHTML = fmtMs(t.postMs);
    $('tTotal').innerHTML = fmtMs(t.totalMs);
    const cropped = crop.w !== original.w || crop.h !== original.h;
    $('runDetail').textContent =
      `Photo ${original.w}×${original.h} px` + (cropped ? `, centre-cropped to ${crop.w}×${crop.h}` : '') +
      (res.sw !== crop.w ? `, shrunk to ${res.sw}×${res.sh}` : '') +
      `, letterboxed to ${cfg.imgsz}×${cfg.imgsz}. Total includes decoding and drawing (${Math.round(t.drawMs)} ms).` +
      (res.recorded ? ' Simulated: spot count, classes and inference time are the real model\'s recorded results for this leaf; outlines and confidences are approximate.'
        : ' Simulated: colour rules stand in for the model on this photo, so results are approximate.');

    $('detBox').hidden = n === 0;
    $('detSummary').textContent = `Spots found (${n})`;
    $('detList').innerHTML = res.dets.map((d) => {
      const c = cfg.classes[d.cls];
      const pct = Math.round(d.score * 100);
      return `<li><i class="swatch" style="background:${esc(c.color)}"></i>` +
        `<span>${esc(c.label)} <small>· ${Math.max(1, Math.round(Math.sqrt(d.areaPx)))} px across</small><div class="bar"><i style="width:${pct}%"></i></div></span>` +
        `<span class="pct">${pct}%</span></li>`;
    }).join('');
  }

  // ---------- drawing ----------
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    const v = m ? parseInt(m[1], 16) : 0xffffff;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function draw() {
    if (!last) return;
    const { bitmap, crop, res } = last;
    const canvas = $('view');
    const long = Math.max(crop.w, crop.h);
    const k0 = Math.min(1600, Math.max(960, long)) / long;
    const cw = Math.round(crop.w * k0), chh = Math.round(crop.h * k0);
    canvas.width = cw; canvas.height = chh;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, crop.x, crop.y, crop.w, crop.h, 0, 0, cw, chh);
    if (!$('showMasks').checked) return;

    // model-input pixel -> canvas pixel
    const k = cw / (res.lb.r * res.sw);
    const X = (x) => (x - res.lb.left) * k;
    const Y = (y) => (y - res.lb.top) * k;
    const lineW = Math.max(2, cw / 260);

    for (const d of res.dets) {
      const m = d.mask;
      if (!m.w || !m.h) continue;
      const [r, g, b] = hexToRgb(cfg.classes[d.cls].color);
      const patch = canvasOf(m.w, m.h);
      const pctx = patch.getContext('2d');
      const img = pctx.createImageData(m.w, m.h);
      const path = new Path2D();
      for (let y = 0; y < m.h; y++) {
        for (let x = 0; x < m.w; x++) {
          const i = y * m.w + x;
          if (!m.data[i]) continue;
          const o = i * 4;
          img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 105;
          // Outline: one segment for each pixel side that borders a non-mask pixel.
          const x0 = X(m.x + x), x1 = X(m.x + x + 1), y0 = Y(m.y + y), y1 = Y(m.y + y + 1);
          if (y === 0 || !m.data[i - m.w]) { path.moveTo(x0, y0); path.lineTo(x1, y0); }
          if (y === m.h - 1 || !m.data[i + m.w]) { path.moveTo(x0, y1); path.lineTo(x1, y1); }
          if (x === 0 || !m.data[i - 1]) { path.moveTo(x0, y0); path.lineTo(x0, y1); }
          if (x === m.w - 1 || !m.data[i + 1]) { path.moveTo(x1, y0); path.lineTo(x1, y1); }
        }
      }
      pctx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(patch, X(m.x), Y(m.y), m.w * k, m.h * k);
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = lineW + 2;
      ctx.stroke(path);
      ctx.strokeStyle = `rgb(${r},${g},${b})`;
      ctx.lineWidth = lineW;
      ctx.stroke(path);
    }
  }

  // ---------- samples ----------
  async function loadSamples() {
    let list = [];
    try { list = await (await fetch('samples/samples.json', { cache: 'no-cache' })).json(); } catch (e) { /* none bundled */ }
    const box = $('samples');
    if (!list.length) { box.closest('section').hidden = true; return list; }
    const pick = async (s, scroll) => {
      document.querySelectorAll('.sample').forEach((x) => x.classList.toggle('active', x.dataset.file === s.file));
      if (scroll) scrollToResult();
      await analyze('samples/' + encodeURIComponent(s.file), s);
    };
    list.forEach((s) => {
      // Once in the main grid, once as a small thumbnail under the result (no scrolling needed between leaves).
      [[box, true], [$('quick'), false]].forEach(([parent, scroll]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sample';
        b.dataset.file = s.file;
        b.disabled = !engine;
        b.setAttribute('aria-label', 'Test leaf: ' + s.label);
        b.innerHTML = `<img src="samples/${encodeURIComponent(s.file)}" alt="" loading="lazy"><span>${esc(s.label)}</span>`;
        b.addEventListener('click', () => pick(s, scroll));
        parent.appendChild(b);
      });
    });
    return list;
  }

  function scrollToResult() {
    $('result').hidden = false;
    requestAnimationFrame(() => $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function onFile(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    document.querySelectorAll('.sample').forEach((x) => x.classList.remove('active'));
    scrollToResult();
    analyze(f, null);
  }

  // ---------- start ----------
  $('camInput').addEventListener('change', onFile);
  $('fileInput').addEventListener('change', onFile);
  $('showMasks').addEventListener('change', draw);
  const rerun = () => { if (lastInput) analyze(lastInput.source, lastInput.sample); };
  $('optMatch').addEventListener('change', rerun);
  $('optCrop').addEventListener('change', rerun);
  setEnabled(false);

  const samplesReady = loadSamples();
  const ready = loadModel().catch((err) => {
    $('modelState').textContent = 'failed';
    $('modelState').classList.add('error');
    showError('Model failed to load: ' + String(err.message || err));
    throw err;
  });

  // Small API for automated checks (parity_check.py drives the page through this).
  function b64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  window.leafApp = {
    ready,
    samplesReady,
    info: () => modelInfo,
    config: () => cfg,
    async analyzeUrl(url, overrides) {
      const res = await analyze(url, null, overrides);
      if (!res) return null;
      return {
        sw: res.sw, sh: res.sh, lb: res.lb, timing: res.timing, candidates: res.candidates,
        dets: res.dets.map((d) => ({
          cls: d.cls, name: cfg.classes[d.cls].name, score: d.score, box: d.box, boxInput: d.boxInput, areaPx: d.areaPx,
          mask: { x: d.mask.x, y: d.mask.y, w: d.mask.w, h: d.mask.h, b64: b64(d.mask.data) },
        })),
      };
    },
  };
})();
