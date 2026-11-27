// Drawing the contact map and the P(s) curve on <canvas> elements.
//
// Two display modes for the map:
//   'contacts' — contact probability, log color scale (white → yellow → red → black)
//   'obsexp'   — observed / expected: each diagonal divided by its mean, log2, blue–white–red.
//                Removes the strong distance decay so TADs and dots stand out.

import { FWD_COLOR, REV_COLOR } from './track.js';
import { THEME } from './theme.js';

// ------------------------------------------------------------------ color maps
// A colormap here is a list of [position 0…1, r, g, b] stops; we precompute 256 colors.
function makeLut(stops) {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let k = 0; k < 256; k++) {
    const t = k / 255;
    let s = 0;
    while (s < stops.length - 2 && t > stops[s + 1][0]) s++;
    const [t0, ...c0] = stops[s], [t1, ...c1] = stops[s + 1];   // array destructuring
    const f = (t - t0) / (t1 - t0);
    for (let ch = 0; ch < 3; ch++) lut[3 * k + ch] = c0[ch] + f * (c1[ch] - c0[ch]);
  }
  return lut;
}
// Dark → bright (similar to the "magma" colormap): rare contacts blend into the dark
// background, frequent contacts glow. Perceptually ordered, so brighter always means more.
const MAGMA = makeLut([[0, 11, 15, 23], [0.25, 59, 15, 112], [0.5, 140, 41, 129], [0.7, 222, 73, 104],
  [0.87, 254, 159, 109], [1, 252, 253, 191]]);
// Diverging for obs/exp: blue = fewer contacts than expected, dark = as expected, red/orange = more.
const BWR = makeLut([[0, 79, 163, 255], [0.5, 18, 24, 38], [1, 255, 120, 90]]);

// ------------------------------------------------------------------ contact map

export class ContactMapView {
  constructor(canvas, { n }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.mode = 'contacts';
    this.pairs = [];                          // [{a, b, label}] in monomers: circled on the map
    this.margin = 14;                         // room for CTCF ticks along the top and left
    this.off = document.createElement('canvas');  // offscreen canvas holding 1 pixel per bin
    this.last = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    if (this.last) this.draw(this.last.msg, this.last.sites);
  }

  /** msg = {map, size, bin} from the worker; sites = [{pos, orient}]. */
  draw(msg, sites) {
    this.last = { msg, sites };
    const { size: B, map } = msg;
    const img = new ImageData(B, B);
    const values = this.mode === 'obsexp' ? obsOverExp(map, B) : logContacts(map, B);
    const lut = this.mode === 'obsexp' ? BWR : MAGMA;
    const [lo, hi] = this.mode === 'obsexp' ? [-1.5, 1.5] : robustRange(values, B);
    if (this.mode === 'contacts') for (let a = 0; a < B; a++) values[a * B + a] = hi;  // self-contact
    for (let k = 0; k < B * B; k++) {
      const v = values[k];
      const p = 4 * k;
      if (!Number.isFinite(v)) {               // no data: light grey
        img.data[p] = 40; img.data[p + 1] = 46; img.data[p + 2] = 58; img.data[p + 3] = 255;   // no data: slate
        continue;
      }
      const t = Math.min(255, Math.max(0, Math.round(((v - lo) / (hi - lo)) * 255)));
      img.data[p] = lut[3 * t]; img.data[p + 1] = lut[3 * t + 1]; img.data[p + 2] = lut[3 * t + 2];
      img.data[p + 3] = 255;
    }
    this.off.width = B;
    this.off.height = B;
    this.off.getContext('2d').putImageData(img, 0, 0);

    // draw the small image scaled up, without blurring (crisp pixels)
    const { ctx, margin } = this;
    const side = Math.min(this.w, this.h) - margin;
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.off, margin, margin, side, side);
    this.side = side;

    // CTCF ticks on the top and left edges
    for (const s of sites) {
      const f = (s.pos + 0.5) / this.n;
      ctx.fillStyle = s.orient === '>' ? FWD_COLOR : REV_COLOR;
      ctx.fillRect(margin + f * side - 1, 1, 2, margin - 3);
      ctx.fillRect(1, margin + f * side - 1, margin - 3, 2);
    }

    // circles around the pixels reported in the readout (upper triangle: x = larger position)
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    this.pairs.forEach((p, k) => {
      const lo = Math.min(p.a, p.b), hi = Math.max(p.a, p.b);
      const px = margin + ((hi + 0.5) / this.n) * side, py = margin + ((lo + 0.5) / this.n) * side;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, 7, 0, 2 * Math.PI); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(k + 1), px + 9, py + 4);
    });
  }

  /** Monomer pair {a, b} under client coordinates, or null if outside the map. */
  pairAt(clientX, clientY) {
    if (!this.side) return null;
    const r = this.canvas.getBoundingClientRect();
    const fx = (clientX - r.left - this.margin) / this.side, fy = (clientY - r.top - this.margin) / this.side;
    if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return null;
    return { a: Math.floor(fy * this.n), b: Math.floor(fx * this.n) };
  }

  /** Value at monomer pair (a, b) divided by the mean at that distance (obs/exp), from a map message. */
  static obsExp(msg, a, b) {
    const B = msg.size, bin = msg.bin;
    const i = Math.min(B - 1, Math.floor(a / bin)), j = Math.min(B - 1, Math.floor(b / bin));
    const d = Math.abs(i - j);
    if (d === 0) return NaN;
    let sum = 0;
    for (let k = 0; k + d < B; k++) sum += msg.map[k * B + k + d];
    const expected = sum / (B - d);
    return expected > 0 ? msg.map[i * B + j] / expected : NaN;
  }
}

/** log10 of the contact probability. Pixels with no contacts yet get the lowest value
 *  seen (drawn white); NaN pixels (masked bins in real data) stay NaN (drawn grey). */
function logContacts(map) {
  const out = new Float32Array(map.length);
  let min = 0;
  for (let k = 0; k < map.length; k++) if (map[k] > 0) min = Math.min(min, Math.log10(map[k]));
  for (let k = 0; k < map.length; k++) out[k] = Number.isNaN(map[k]) ? NaN : map[k] > 0 ? Math.log10(map[k]) : min;
  return out;
}

/** Color range from the 2nd to the 99.5th percentile of off-diagonal values. */
function robustRange(values, B) {
  // Skip the first two diagonals: they are always near 100% and would squash the
  // interesting range (squares, dots) into a narrow band of colors.
  const v = [];
  for (let a = 0; a < B; a++) for (let b = a + 2; b < B; b++) {
    const x = values[a * B + b];
    if (Number.isFinite(x)) v.push(x);
  }
  if (v.length < 10) return [-3, 0];
  v.sort((x, y) => x - y);        // JS note: sort() without a function sorts as STRINGS!
  return [v[Math.floor(0.05 * v.length)], v[Math.floor(0.995 * (v.length - 1))]];
}

/** log2(observed / expected), expected = mean of each diagonal. */
function obsOverExp(map, B) {
  const out = new Float32Array(B * B).fill(NaN);
  for (let d = 1; d < B; d++) {
    let sum = 0, cnt = 0;
    for (let a = 0; a + d < B; a++) {
      const v = map[a * B + a + d];
      if (Number.isFinite(v)) { sum += v; cnt++; }
    }
    const mean = sum / cnt;
    if (!(mean > 0)) continue;
    for (let a = 0; a + d < B; a++) {
      const v = map[a * B + a + d];
      const r = v > 0 ? Math.log2(v / mean) : NaN;
      out[a * B + a + d] = r;
      out[(a + d) * B + a] = r;
    }
  }
  return out;
}

// ------------------------------------------------------------------ P(s) plot

export class ScalingPlot {
  constructor(canvas, { n, kbPerMonomer }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.kb = kbPerMonomer;
    this.pinned = null;                      // a saved curve to compare against
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    if (this.ps) this.draw(this.ps);
  }

  pin() { this.pinned = this.ps ? this.ps.slice() : null; }

  draw(ps) {
    this.ps = ps;
    const { ctx, w, h, kb } = this;
    const L = 44, R = 10, T = 10, Bm = 30;               // plot margins
    const sMin = 1, sMax = this.n - 1;
    const pMin = 1e-3, pMax = 1;
    const X = (s) => L + ((Math.log10(s) - Math.log10(sMin)) / (Math.log10(sMax) - Math.log10(sMin))) * (w - L - R);
    const Y = (p) => T + ((Math.log10(pMax) - Math.log10(p)) / (Math.log10(pMax) - Math.log10(pMin))) * (h - T - Bm);

    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.strokeStyle = THEME.grid;
    ctx.fillStyle = THEME.axis;
    ctx.lineWidth = 1;
    // grid + tick labels (genomic distance in kb, probability as powers of ten)
    for (const skb of [2.5, 10, 100, 1000]) {
      const s = skb / kb;
      if (s < sMin || s > sMax) continue;
      ctx.beginPath(); ctx.moveTo(X(s), T); ctx.lineTo(X(s), h - Bm); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(`${skb} kb`, X(s), h - Bm + 12);
    }
    for (let e = -3; e <= 0; e++) {
      ctx.beginPath(); ctx.moveTo(L, Y(10 ** e)); ctx.lineTo(w - R, Y(10 ** e)); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`1e${e}`, L - 4, Y(10 ** e) + 3);
    }
    ctx.textAlign = 'center';
    ctx.fillText('genomic distance s', (L + w - R) / 2, h - 4);

    // reference slopes −1 and −1.5 through P(5 monomers)
    const s0 = 5, p0 = ps[s0] > 0 ? ps[s0] : 0.1;
    for (const [slope, label] of [[-1, 's⁻¹'], [-1.5, 's⁻¹·⁵']]) {
      const s1 = sMax;
      const p1 = p0 * (s1 / s0) ** slope;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.beginPath(); ctx.moveTo(X(s0), Y(p0)); ctx.lineTo(X(s1), Y(Math.max(p1, pMin))); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'left';
      ctx.fillText(label, X(s1) - 30, Y(Math.max(p1, pMin)) - 4);
    }

    const curve = (arr, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      for (let s = 1; s < arr.length; s++) {
        if (!(arr[s] > 0)) continue;
        const px = X(s), py = Y(Math.max(arr[s], pMin));
        if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
      }
      ctx.stroke();
    };
    if (this.pinned) curve(this.pinned, THEME.ref, 2);
    curve(ps, THEME.sim, 2.5);
  }
}

// ------------------------------------------------------------------ virtual 4C
// One row of the contact map: how often the viewpoint (e.g. the enhancers) touches every
// other position. That's what a 4C / Capture-C experiment measures. Drawn on a log
// scale, with a saved reference curve (e.g. wild type) in grey for comparison.

export class Virtual4CPlot {
  constructor(canvas, { n, kbPerMonomer }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.kb = kbPerMonomer;
    this.reference = null;      // {profile, label}
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    if (this.last) this.draw(...this.last);
  }

  /** Contact profile of monomer `vp` from a map message (one value per map pixel). */
  static profile(msg, vp) {
    const B = msg.size, row = Math.min(B - 1, Math.floor(vp / msg.bin));
    return { values: msg.map.slice(row * B, row * B + B), bin: msg.bin };
  }

  draw(profile, vp, features, sites) {
    this.last = [profile, vp, features, sites];
    const { ctx, w, h, n, kb } = this;
    const L = 44, R = 10, T = 30, Bm = 26;
    const yMin = -3.5, yMax = 0;                         // log10 contact probability
    const X = (pos) => L + (pos / (n - 1)) * (w - L - R);
    const Y = (p) => T + ((yMax - Math.log10(Math.max(p, 10 ** yMin))) / (yMax - yMin)) * (h - T - Bm);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px Inter, system-ui, sans-serif';

    // axes and grid
    ctx.strokeStyle = THEME.grid;
    ctx.fillStyle = THEME.axis;
    for (let e = -3; e <= 0; e++) {
      ctx.beginPath(); ctx.moveTo(L, Y(10 ** e)); ctx.lineTo(w - R, Y(10 ** e)); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`1e${e}`, L - 4, Y(10 ** e) + 3);
    }
    ctx.textAlign = 'center';
    for (let x = 0; x <= n * kb; x += 200) ctx.fillText(`${x} kb`, X(x / kb), h - 8);

    // CTCF ticks along the bottom, features as labelled vertical lines
    for (const s of sites) {
      ctx.fillStyle = s.orient === '>' ? FWD_COLOR : REV_COLOR;
      ctx.fillRect(X(s.pos) - 1, h - Bm - 6, 2, 6);
    }
    const shown = features.filter((f) => f.type !== 'note').sort((a, b) => a.pos - b.pos);
    shown.forEach((f, k) => {
      ctx.strokeStyle = f.type === 'gene' ? THEME.gene : THEME.enhancer;
      ctx.setLineDash(f.pos === vp ? [] : [3, 3]);
      ctx.beginPath(); ctx.moveTo(X(f.pos), T); ctx.lineTo(X(f.pos), h - Bm); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = f.type === 'gene' ? THEME.gene : THEME.enhancer;
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      // alternate label rows so neighbouring labels don't overlap
      ctx.fillText(f.pos === vp ? `★ ${f.label}` : f.label, X(f.pos), k % 2 ? T - 2 : T - 12);
      ctx.font = '11px Inter, system-ui, sans-serif';
    });

    const curve = (prof, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      prof.values.forEach((v, k) => {
        const pos = (k + 0.5) * prof.bin;
        if (k === 0) ctx.moveTo(X(pos), Y(v)); else ctx.lineTo(X(pos), Y(v));
      });
      ctx.stroke();
      ctx.lineWidth = 1;
    };
    if (this.reference) curve(this.reference.profile, THEME.ref, 2);
    curve(profile, THEME.sim, 2.5);

    // legend
    ctx.textAlign = 'left';
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.fillStyle = THEME.sim;
    ctx.fillText('— current', L + 6, T + 14);
    if (this.reference) {
      ctx.fillStyle = THEME.ref;
      ctx.fillText(`— ${this.reference.label}`, L + 70, T + 14);
    }
  }
}
