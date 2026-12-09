/* Simulated engine for the portfolio preview.
 *
 * The real app runs a YOLO11n-seg ONNX model with onnxruntime-web (engine.js). The model
 * file is not published, so this preview stands in for it: it finds discoloured spots on
 * the leaf with simple colour rules and returns them in exactly the format engine.js
 * returns (classes, scores, boxes, masks in model-input pixels), so the rest of the app
 * draws and reports them unchanged.
 *
 * For the 6 bundled test leaves it reproduces the real model's recorded output from
 * parity/parity_results.json: the same number of spots, the same disease class, and the
 * per-stage timings the real app measured in Chrome. Spot shapes and confidences are
 * approximated. For your own photos everything is approximated.
 */
(function (g) {
  'use strict';

  let cfg = null;
  let recorded = {};
  const now = () => performance.now();

  function pyRound(v) {
    const f = Math.floor(v), d = v - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }

  async function init(msg) {
    const t0 = now();
    cfg = msg.config;
    try { recorded = await (await fetch('sim/recorded.json', { cache: 'no-cache' })).json(); } catch (e) { recorded = {}; }
    return {
      backend: 'simulated', threads: 1, note: null, createMs: now() - t0, warmupMs: 0,
      inputName: cfg.input && cfg.input.name, outputs: cfg.outputs || [],
      numClasses: cfg.classes.length, numMaskCoeffs: 32,
    };
  }

  // ---------- colour analysis on the working image ----------
  function analysePixels(rgba, w, h) {
    const n = w * h;
    const leaf = new Uint8Array(n);
    const green = new Float32Array(n);   // how "healthy green" a pixel is
    const val = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = rgba[p], gg = rgba[p + 1], b = rgba[p + 2];
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      const sat = mx ? (mx - mn) / mx : 0;
      val[i] = mx / 255;
      green[i] = gg - (r + b) / 2;
      // Leaf tissue is green-dominant; grey or lavender backgrounds and shadows are not.
      // Brown or orange lesion tissue counts too (backgrounds lean blue, shadows are neutral).
      leaf[i] = (green[i] > 6 && gg >= b && sat > 0.12 && mx > 30) || (r > b + 25 && sat > 0.2 && mx > 40) ? 1 : 0;
    }
    const leafM = keepLargest(leaf, w, h);
    return { leaf: leafM, green, val, local: localMean(green, leafM, w, h, Math.max(4, Math.round(Math.min(w, h) / 10))) };
  }

  // Mean greenness of the leaf around each pixel (box filter over leaf pixels only), so a spot
  // is judged against its neighbourhood rather than the whole leaf (light and shaded halves differ).
  function localMean(v, m, w, h, rad) {
    const W = w + 1, S = new Float64Array(W * (h + 1)), C = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let rs = 0, rc = 0;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (m[i]) { rs += v[i]; rc++; }
        S[(y + 1) * W + x + 1] = S[y * W + x + 1] + rs;
        C[(y + 1) * W + x + 1] = C[y * W + x + 1] + rc;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(h, y + rad + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(w, x + rad + 1);
        const s = S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
        const c = C[y1 * W + x1] - C[y0 * W + x1] - C[y1 * W + x0] + C[y0 * W + x0];
        out[y * w + x] = c ? s / c : 0;
      }
    }
    return out;
  }

  // Keep the largest connected region (the leaf) and fill its holes, so spots inside count as leaf.
  function keepLargest(mask, w, h) {
    const lab = new Int32Array(w * h).fill(-1);
    const stack = new Int32Array(w * h);
    let best = -1, bestN = 0, id = 0;
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || lab[s] >= 0) continue;
      let sp = 0, cnt = 0;
      stack[sp++] = s; lab[s] = id;
      while (sp) {
        const i = stack[--sp]; cnt++;
        const x = i % w, y = (i / w) | 0;
        if (x > 0 && mask[i - 1] && lab[i - 1] < 0) { lab[i - 1] = id; stack[sp++] = i - 1; }
        if (x < w - 1 && mask[i + 1] && lab[i + 1] < 0) { lab[i + 1] = id; stack[sp++] = i + 1; }
        if (y > 0 && mask[i - w] && lab[i - w] < 0) { lab[i - w] = id; stack[sp++] = i - w; }
        if (y < h - 1 && mask[i + w] && lab[i + w] < 0) { lab[i + w] = id; stack[sp++] = i + w; }
      }
      if (cnt > bestN) { bestN = cnt; best = id; }
      id++;
    }
    const out = new Uint8Array(w * h);
    if (best < 0 || bestN < w * h * 0.03) return out.fill(1);
    // Fill holes: flood the background from the border; everything not reached is leaf.
    const outside = new Uint8Array(w * h);
    let sp = 0;
    const push = (i) => { if (!outside[i] && lab[i] !== best) { outside[i] = 1; stack[sp++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i / w) | 0;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (y > 0) push(i - w);
      if (y < h - 1) push(i + w);
    }
    for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
    // Close small notches (spots on the leaf edge), then shrink so the edge itself is never a spot.
    let closed = out;
    const k = Math.max(2, Math.round(Math.min(w, h) / 80));
    for (let it = 0; it < k; it++) closed = dilate(closed, w, h);
    closed = erode(closed, w, h, k);
    return erode(closed, w, h, Math.max(2, Math.round(Math.min(w, h) / 64)));
  }

  function erode(m, w, h, k) {
    let cur = m;
    for (let it = 0; it < k; it++) {
      const nx = new Uint8Array(w * h);
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        nx[i] = cur[i] && cur[i - 1] && cur[i + 1] && cur[i - w] && cur[i + w] ? 1 : 0;
      }
      cur = nx;
    }
    return cur;
  }
  function dilate(m, w, h) {
    const nx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      nx[i] = m[i] || (x > 0 && m[i - 1]) || (x < w - 1 && m[i + 1]) || (y > 0 && m[i - w]) || (y < h - 1 && m[i + w]) ? 1 : 0;
    }
    return nx;
  }

  // Spots = leaf pixels that are clearly less green than the leaf around them (by at least drop).
  function findSpots(rgba, w, h, px, drop) {
    const n = w * h;
    let raw = new Uint8Array(n);
    for (let i = 0; i < n; i++) raw[i] = px.leaf[i] && px.local[i] - px.green[i] > drop && px.green[i] < 25 ? 1 : 0;
    raw = dilate(erode(raw, w, h, 1), w, h); // drop single-pixel noise
    const lab = new Int32Array(n).fill(-1);
    const stack = new Int32Array(n);
    const comps = [];
    const minArea = Math.max(4, Math.round(n / 9000));
    for (let s = 0; s < n; s++) {
      if (!raw[s] || lab[s] >= 0) continue;
      const id = comps.length;
      let sp = 0, area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, gs = 0, r = 0, gg = 0, b = 0, v = 0;
      stack[sp++] = s; lab[s] = id;
      while (sp) {
        const i = stack[--sp];
        const x = i % w, y = (i / w) | 0;
        area++; gs += px.green[i]; v += px.val[i];
        r += rgba[i * 4]; gg += rgba[i * 4 + 1]; b += rgba[i * 4 + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && raw[i - 1] && lab[i - 1] < 0) { lab[i - 1] = id; stack[sp++] = i - 1; }
        if (x < w - 1 && raw[i + 1] && lab[i + 1] < 0) { lab[i + 1] = id; stack[sp++] = i + 1; }
        if (y > 0 && raw[i - w] && lab[i - w] < 0) { lab[i - w] = id; stack[sp++] = i - w; }
        if (y < h - 1 && raw[i + w] && lab[i + w] < 0) { lab[i + w] = id; stack[sp++] = i + w; }
      }
      comps.push({ id, area, x0, y0, x1, y1, green: gs / area, val: v / area, r: r / area, g: gg / area, b: b / area });
    }
    const kept = comps.filter((c) => c.area >= minArea && c.area < n * 0.25);
    kept.forEach((c) => { c.strength = Math.min(1.5, Math.max(0.2, (25 - c.green) / 30)) * Math.sqrt(c.area); });
    kept.sort((a, b) => b.strength - a.strength);
    return { lab, comps: kept };
  }

  function guessClass(c) {
    if (c.r > c.g * 1.12 && c.r > 120 && c.r > c.b * 1.5) return 2; // orange / yellow: cedar apple rust
    if (c.val < 0.42 || c.area > 400) return 1;                     // dark or large: black rot
    return 0;                                                         // olive-brown: apple scab
  }

  async function run(msg) {
    const rgba = new Uint8ClampedArray(msg.rgba);
    const sw = msg.sw, sh = msg.sh;
    const S = cfg.imgsz;
    const t0 = now();
    const r = Math.min(S / sh, S / sw);
    const nw = pyRound(sw * r), nh = pyRound(sh * r);
    const left = pyRound((S - nw) / 2 - 0.1), top = pyRound((S - nh) / 2 - 0.1);
    const lb = { r, left, top, nw, nh, S };
    const px = analysePixels(rgba, sw, sh);
    const t1 = now();

    const rec = msg.file ? recorded[msg.file] : null;
    let found;
    if (rec) {
      // Loosen the colour rule until there are at least as many candidates as the real model found.
      for (const drop of [34, 30, 26, 22, 18, 15, 12, 9, 6]) {
        found = findSpots(rgba, sw, sh, px, drop);
        if (found.comps.length >= rec.count) break;
      }
      found.comps = found.comps.slice(0, rec.count);
    } else {
      found = findSpots(rgba, sw, sh, px, 22);
      found.comps = found.comps.slice(0, 60);
    }

    const top1 = found.comps.length ? found.comps[0].strength : 1;
    const dets = [];
    const transfer = [];
    found.comps.forEach((c, k) => {
      const cls = rec && rec.classes.length ? rec.classes[k % rec.classes.length] : guessClass(c);
      const score = Math.min(0.96, 0.4 + 0.55 * Math.sqrt(c.strength / top1));
      const bx0 = left + c.x0 * r, by0 = top + c.y0 * r, bx1 = left + (c.x1 + 1) * r, by1 = top + (c.y1 + 1) * r;
      const X0 = Math.max(0, Math.floor(bx0)), Y0 = Math.max(0, Math.floor(by0));
      const X1 = Math.min(S - 1, Math.ceil(bx1) - 1), Y1 = Math.min(S - 1, Math.ceil(by1) - 1);
      const mw = X1 - X0 + 1, mh = Y1 - Y0 + 1;
      const data = new Uint8Array(mw * mh);
      let area = 0;
      for (let y = 0; y < mh; y++) {
        const sy = Math.min(sh - 1, Math.max(0, Math.floor((Y0 + y + 0.5 - top) / r)));
        for (let x = 0; x < mw; x++) {
          const sx = Math.min(sw - 1, Math.max(0, Math.floor((X0 + x + 0.5 - left) / r)));
          if (found.lab[sy * sw + sx] === c.id) { data[y * mw + x] = 1; area++; }
        }
      }
      dets.push({
        cls, score,
        box: [c.x0, c.y0, c.x1 + 1, c.y1 + 1],
        boxInput: [bx0, by0, bx1, by1],
        mask: { x: X0, y: Y0, w: mw, h: mh, data },
        areaPx: area / (r * r),
      });
      transfer.push(data.buffer);
    });
    dets.sort((a, b) => b.score - a.score);
    const t2 = now();

    // Bundled leaves: report the stage timings the real model measured for this image in Chrome.
    const timing = rec && rec.timing
      ? { tensorMs: rec.timing.tensorMs, inferMs: rec.timing.inferMs, postMs: rec.timing.postMs }
      : { tensorMs: t1 - t0, inferMs: t2 - t1, postMs: 0 };
    return { dets, candidates: dets.length, lb, sw, sh, timing, transfer, simulated: true, recorded: !!rec };
  }

  g.SimEngine = { init, run };
})(typeof self !== 'undefined' ? self : this);
