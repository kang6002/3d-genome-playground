// The 1D track: the fiber as a rainbow line, CTCF sites as arrows, cohesins as arcs.
//
// Mouse editing of CTCF sites:
//   click on a site        → flip its orientation
//   drag a site            → move it
//   shift-click empty spot → add a '>' site
//   right-click a site     → delete it
//
// The track doesn't own the site list. It calls `onSitesChange(newSites)` and the
// main app decides what to do (update the simulation, redraw, …).

import { CAPTURED } from './extrusion.js';

export const FWD_COLOR = '#d62728';   // '>' sites
export const REV_COLOR = '#1f77b4';   // '<' sites
const LEG_COLOR = '#2a9d3a';
const CAPTURED_COLOR = '#ff8c00';
export const GENE_COLOR = '#333333';
export const ENHANCER_COLOR = '#e0a800';

/** Rainbow color for monomer i of n — shared with the 3D view so colors match. */
export function rainbow(i, n) {
  return `hsl(${Math.round((i / Math.max(1, n - 1)) * 300)}, 85%, 50%)`;
}

export class TrackView {
  constructor(canvas, { n, kbPerMonomer, onSitesChange }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.kbPerMonomer = kbPerMonomer;
    this.onSitesChange = onSitesChange;
    this.sites = [];
    this.features = [];      // labelled loci from a preset: [{pos, type, label}]
    this.marks = {};         // {inverted: [a, b], deleted: [a, b]} in monomers, from a preset
    this.drag = null;        // {index, moved} while dragging a site
    this.hover = -1;
    this.cursor = null;      // monomer under the pointer (for the position readout)
    this.pad = 24;           // left/right margin in CSS pixels

    // `addEventListener` = connect a callback to a browser event.
    // Arrow functions `(e) => …` keep `this` pointing at the TrackView; a normal
    // `function` would rebind `this` to the canvas — a classic JS gotcha.
    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerup', (e) => this._up(e));
    canvas.addEventListener('contextmenu', (e) => this._rightClick(e));
    canvas.addEventListener('pointerleave', () => { this.cursor = null; });
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  setSites(sites) { this.sites = sites; }
  setFeatures(features, marks = {}) { this.features = features; this.marks = marks; }

  /** Match the canvas's internal pixel size to its on-screen size (sharp on retina). */
  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.w = r.width;
    this.h = r.height;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);   // draw in CSS pixels from now on
  }

  // monomer index ↔ x pixel
  x(i) { return this.pad + (i / (this.n - 1)) * (this.w - 2 * this.pad); }
  monomerAt(px) {
    const i = Math.round(((px - this.pad) / (this.w - 2 * this.pad)) * (this.n - 1));
    return Math.min(this.n - 1, Math.max(0, i));
  }

  draw(sim) {
    const { ctx, w, h } = this;
    const y = h - 34;   // fiber baseline
    ctx.clearRect(0, 0, w, h);

    // cohesin loops as arcs (half-ellipses) above the fiber
    for (let k = 0; k < sim.L.length; k++) {
      const l = sim.L[k];
      if (l < 0) continue;
      const r = sim.R[k];
      const x1 = this.x(l), x2 = this.x(r);
      const rx = (x2 - x1) / 2;
      const ry = Math.min(y - 8, 8 + rx * 0.6);
      ctx.beginPath();
      ctx.ellipse((x1 + x2) / 2, y, Math.max(rx, 0.5), ry, 0, Math.PI, 2 * Math.PI);
      ctx.strokeStyle = 'rgba(80, 80, 80, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      for (const [px, st] of [[x1, sim.Ls[k]], [x2, sim.Rs[k]]]) {
        ctx.beginPath();
        ctx.arc(px, y, 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = st === CAPTURED ? CAPTURED_COLOR : LEG_COLOR;
        ctx.fill();
      }
    }

    // fiber: one short segment per monomer, colored like the 3D chain
    ctx.lineWidth = 4;
    for (let i = 0; i < this.n - 1; i++) {
      ctx.beginPath();
      ctx.moveTo(this.x(i), y);
      ctx.lineTo(this.x(i + 1), y);
      ctx.strokeStyle = rainbow(i, this.n);
      ctx.stroke();
    }

    // CTCF arrows just below the fiber
    this.sites.forEach((s, idx) => {
      const px = this.x(s.pos), dir = s.orient === '>' ? 1 : -1, size = idx === this.hover ? 9 : 7;
      ctx.beginPath();
      ctx.moveTo(px + dir * size, y + 13);
      ctx.lineTo(px - dir * size, y + 13 - size);
      ctx.lineTo(px - dir * size, y + 13 + size);
      ctx.closePath();
      ctx.fillStyle = s.orient === '>' ? FWD_COLOR : REV_COLOR;
      ctx.fill();
    });

    this._drawFeatures(y);
    this._drawCursor(y);

    // kb axis labels
    ctx.fillStyle = '#888';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const totalKb = this.n * this.kbPerMonomer;
    const tick = totalKb > 600 ? 200 : 100;
    for (let kb = 0; kb <= totalKb; kb += tick) {
      ctx.fillText(`${kb} kb`, this.x(kb / this.kbPerMonomer), h - 4);
    }
  }

  /** Thin line + "432 kb · CTCF ▶" at the pointer position. */
  _drawCursor(y) {
    if (this.cursor === null) return;
    const { ctx } = this;
    const px = this.x(this.cursor);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px, 36); ctx.lineTo(px, y + 20); ctx.stroke();
    const near = (pos) => Math.abs(pos - this.cursor) <= 1;
    const site = this.sites.find((s) => near(s.pos));
    const feat = this.features.find((f) => near(f.pos) && f.type !== 'note');
    let text = `${(this.cursor * this.kbPerMonomer).toFixed(0)} kb`;
    if (site) text += ` · CTCF ${site.orient === '>' ? '▶' : '◀'}`;
    if (feat) text += ` · ${feat.label}`;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#555';
    ctx.textAlign = px > this.w - 140 ? 'right' : 'left';
    ctx.fillText(text, px + (ctx.textAlign === 'left' ? 5 : -5), 46);
  }

  /** Genes, enhancers and notes: a marker on the fiber, a label at the top, a dashed
   *  line between them. Inverted/deleted segments get a bracket under the fiber. */
  _drawFeatures(y) {
    const { ctx } = this;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const f of this.features) {
      const px = this.x(f.pos);
      ctx.strokeStyle = '#bbb';
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, 18); ctx.lineTo(px, y - 6); ctx.stroke();
      ctx.setLineDash([]);
      if (f.type === 'gene') {
        ctx.fillStyle = GENE_COLOR;
        ctx.fillRect(px - 5, y - 6, 10, 12);
      } else if (f.type === 'enhancer') {
        ctx.fillStyle = ENHANCER_COLOR;
        ctx.beginPath();
        ctx.moveTo(px, y - 8); ctx.lineTo(px + 7, y); ctx.lineTo(px, y + 8); ctx.lineTo(px - 7, y);
        ctx.fill();
      }
      ctx.fillStyle = f.type === 'note' ? '#999' : f.type === 'enhancer' ? '#a07800' : GENE_COLOR;
      ctx.font = f.type === 'note' ? 'italic 11px system-ui, sans-serif' : 'bold 11px system-ui, sans-serif';
      ctx.fillText(f.label, px, 13);
    }
    for (const [key, color, text] of [['inverted', '124, 63, 191', 'inverted'], ['deleted', '192, 57, 43', 'CTCF sites deleted']]) {
      const seg = this.marks[key];
      if (!seg) continue;
      const x1 = this.x(seg[0]), x2 = this.x(seg[1]);
      ctx.fillStyle = `rgba(${color}, 0.10)`;          // light band behind everything
      ctx.fillRect(x1, 20, x2 - x1, y + 4 - 20);
      ctx.fillStyle = `rgb(${color})`;
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(text, (x1 + x2) / 2, 30);
    }
  }

  // ------------------------------------------------------------------ mouse handling

  _pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return { px: e.clientX - r.left, py: e.clientY - r.top };
  }

  _siteAt(px) {
    let best = -1, bestD = 10;   // within 10 px
    this.sites.forEach((s, i) => {
      const d = Math.abs(this.x(s.pos) - px);
      if (d < bestD) { best = i; bestD = d; }
    });
    return best;
  }

  _down(e) {
    if (e.button !== 0) return;               // left button only
    const { px } = this._pos(e);
    const i = this._siteAt(px);
    if (e.shiftKey && i < 0) {
      const pos = this.monomerAt(px);
      if (!this.sites.some((s) => s.pos === pos)) {
        this.onSitesChange([...this.sites, { pos, orient: '>' }]);   // `...` copies the array
      }
      return;
    }
    if (i >= 0) {
      this.drag = { index: i, moved: false };
      // keep receiving moves even if the pointer leaves the canvas while dragging
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    }
  }

  _move(e) {
    const { px } = this._pos(e);
    this.cursor = this.monomerAt(px);
    if (!this.drag) {
      this.hover = this._siteAt(px);
      this.canvas.style.cursor = this.hover >= 0 ? 'grab' : 'default';
      return;
    }
    const pos = this.monomerAt(px);
    const s = this.sites[this.drag.index];
    if (pos !== s.pos && !this.sites.some((o) => o.pos === pos)) {
      this.drag.moved = true;
      const next = this.sites.map((o, k) => (k === this.drag.index ? { ...o, pos } : o));
      this.onSitesChange(next);
    }
    this.canvas.style.cursor = 'grabbing';
  }

  _up() {
    if (this.drag && !this.drag.moved) {     // a click without movement = flip
      const next = this.sites.map((o, k) =>
        k === this.drag.index ? { ...o, orient: o.orient === '>' ? '<' : '>' } : o);
      this.onSitesChange(next);
    }
    this.drag = null;
  }

  _rightClick(e) {
    e.preventDefault();                       // suppress the browser's context menu
    const i = this._siteAt(this._pos(e).px);
    if (i >= 0) this.onSitesChange(this.sites.filter((_, k) => k !== i));
  }
}

/** Scrolling kymograph: each row is one moment, newest at the top. */
export class Kymograph {
  constructor(canvas, n) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    // internal resolution: one pixel column per monomer, one row per simulation step.
    // CSS then squeezes the 480 rows into the 160-px-high box (≈ 16 s of history at 30 steps/s).
    this.canvas.width = this.n;
    this.canvas.height = 480;
    this.ctx.fillStyle = '#fff';
    this.ctx.fillRect(0, 0, this.n, 480);
  }

  push(sim) {
    const { ctx, n } = this;
    ctx.drawImage(this.canvas, 0, 1);         // scroll everything down by one row
    const row = ctx.createImageData(n, 1);    // RGBA bytes: 4 entries per pixel
    const cover = new Int16Array(n + 1);      // how many loops span each monomer
    for (let k = 0; k < sim.L.length; k++) {
      if (sim.L[k] < 0) continue;
      cover[sim.L[k]]++;
      cover[sim.R[k] + 1]--;
    }
    let c = 0;
    for (let i = 0; i < n; i++) {
      c += cover[i];
      const v = 255 - Math.min(200, c * 45);
      row.data.set([v, v, v, 255], 4 * i);
    }
    for (let k = 0; k < sim.L.length; k++) {
      if (sim.L[k] < 0) continue;
      for (const [p, st] of [[sim.L[k], sim.Ls[k]], [sim.R[k], sim.Rs[k]]]) {
        row.data.set(st === CAPTURED ? [255, 140, 0, 255] : [42, 157, 58, 255], 4 * p);
      }
    }
    ctx.putImageData(row, 0, 0);
  }
}
