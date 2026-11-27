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
import { THEME, rainbow, rainbowHue } from './theme.js';

// re-exported for the other views
export const FWD_COLOR = THEME.fwd;
export const REV_COLOR = THEME.rev;
export const GENE_COLOR = THEME.gene;
export const ENHANCER_COLOR = THEME.enhancer;
export { rainbow };

const FONT = '11px Inter, system-ui, sans-serif';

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
    this.showHint = true;    // "click an arrow…" until the first edit
    this.pad = 28;           // left/right margin in CSS pixels

    // `addEventListener` = connect a callback to a browser event.
    // Arrow functions `(e) => …` keep `this` pointing at the TrackView; a normal
    // `function` would rebind `this` to the canvas — a classic JS gotcha.
    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerup', (e) => this._up(e));
    canvas.addEventListener('contextmenu', (e) => this._rightClick(e));
    canvas.addEventListener('pointerleave', () => { this.cursor = null; this.hover = -1; });
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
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
    const y = h - 40;   // fiber baseline
    ctx.clearRect(0, 0, w, h);

    this._drawMarks(y);

    // cohesin loops as arcs (half-ellipses) above the fiber
    for (let k = 0; k < sim.L.length; k++) {
      const l = sim.L[k];
      if (l < 0) continue;
      const r = sim.R[k];
      const x1 = this.x(l), x2 = this.x(r);
      const rx = (x2 - x1) / 2;
      const ry = Math.min(y - 50, 8 + rx * 0.6);
      const held = sim.Ls[k] === CAPTURED || sim.Rs[k] === CAPTURED;
      ctx.beginPath();
      ctx.ellipse((x1 + x2) / 2, y, Math.max(rx, 0.5), ry, 0, Math.PI, 2 * Math.PI);
      ctx.strokeStyle = held ? 'rgba(251, 191, 36, 0.55)' : THEME.loop;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      for (const [px, st] of [[x1, sim.Ls[k]], [x2, sim.Rs[k]]]) {
        ctx.beginPath();
        ctx.arc(px, y, 4, 0, 2 * Math.PI);
        ctx.fillStyle = st === CAPTURED ? THEME.captured : THEME.leg;
        ctx.fill();
      }
    }

    // fiber: one thick line with a rainbow gradient (same colors as the 3D chain)
    const grad = ctx.createLinearGradient(this.x(0), 0, this.x(this.n - 1), 0);
    for (let k = 0; k <= 10; k++) grad.addColorStop(k / 10, `hsl(${rainbowHue(k * (this.n - 1) / 10, this.n)}, 90%, 60%)`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(this.x(0), y); ctx.lineTo(this.x(this.n - 1), y); ctx.stroke();

    // CTCF arrows just below the fiber, with a soft glow
    this.sites.forEach((s, idx) => {
      const px = this.x(s.pos), dir = s.orient === '>' ? 1 : -1, size = idx === this.hover ? 11 : 8;
      const color = s.orient === '>' ? THEME.fwd : THEME.rev;
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = idx === this.hover ? 14 : 8;
      ctx.beginPath();
      ctx.moveTo(px + dir * size, y + 16);
      ctx.lineTo(px - dir * size, y + 16 - size);
      ctx.lineTo(px - dir * size, y + 16 + size);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    });

    this._drawFeatures(y);
    this._drawCursor(y);
    if (this.showHint && !this.features.length) this._drawHint();   // labels take that space

    // kb axis labels
    ctx.fillStyle = THEME.axis;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    const totalKb = this.n * this.kbPerMonomer;
    const tick = totalKb > 600 ? 200 : 100;
    for (let kb = 0; kb <= totalKb; kb += tick) {
      ctx.fillText(`${kb} kb`, this.x(Math.min(this.n - 1, kb / this.kbPerMonomer)), h - 4);
    }
  }

  _drawHint() {
    const { ctx } = this;
    ctx.font = '12px Inter, system-ui, sans-serif';
    const long = '👆 Click an arrow to flip it · drag to move · shift-click to add · right-click to delete';
    const text = ctx.measureText(long).width < this.w - 60 ? long : '👆 Click an arrow to flip it · drag to move';
    const tw = ctx.measureText(text).width;
    const x = Math.max(16, this.w - tw - 30), y = 10;
    ctx.fillStyle = 'rgba(167, 139, 250, 0.16)';
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.6)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x - 10, y, tw + 20, 24, 12);   // rounded rectangle (a "pill")
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = THEME.text;
    ctx.textAlign = 'left';
    ctx.fillText(text, x, y + 16);
  }

  /** Thin line + "432 kb · CTCF ▶" at the pointer position. */
  _drawCursor(y) {
    if (this.cursor === null) return;
    const { ctx } = this;
    const px = this.x(this.cursor);
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px, 44); ctx.lineTo(px, y + 24); ctx.stroke();
    const near = (pos) => Math.abs(pos - this.cursor) <= 1;
    const site = this.sites.find((s) => near(s.pos));
    const feat = this.features.find((f) => near(f.pos) && f.type !== 'note');
    let text = `${(this.cursor * this.kbPerMonomer).toFixed(0)} kb`;
    if (site) text += ` · CTCF ${site.orient === '>' ? '▶' : '◀'}`;
    if (feat) text += ` · ${feat.label}`;
    ctx.font = FONT;
    ctx.fillStyle = THEME.muted;
    ctx.textAlign = px > this.w - 160 ? 'right' : 'left';
    ctx.fillText(text, px + (ctx.textAlign === 'left' ? 6 : -6), 54);
  }

  /** Shaded bands for inverted / deleted segments (from presets). */
  _drawMarks(y) {
    const { ctx } = this;
    for (const [key, rgb, text] of [['inverted', '167, 139, 250', '⟲ inverted'], ['deleted', '255, 93, 108', '✕ CTCF sites deleted']]) {
      const seg = this.marks[key];
      if (!seg) continue;
      const x1 = this.x(seg[0]), x2 = this.x(seg[1]);
      ctx.fillStyle = `rgba(${rgb}, 0.12)`;
      ctx.fillRect(x1, 44, x2 - x1, y + 26 - 44);
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(text, (x1 + x2) / 2, 40);
    }
  }

  /** Genes, enhancers and notes: a marker on the fiber, a label at the top, a dashed
   *  line between them. */
  _drawFeatures(y) {
    const { ctx } = this;
    ctx.textAlign = 'center';
    for (const f of this.features) {
      const px = this.x(f.pos);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, 26); ctx.lineTo(px, y - 8); ctx.stroke();
      ctx.setLineDash([]);
      if (f.type === 'gene') {
        ctx.fillStyle = THEME.gene;
        ctx.beginPath(); ctx.roundRect(px - 6, y - 7, 12, 14, 3); ctx.fill();
      } else if (f.type === 'enhancer') {
        ctx.save();
        ctx.shadowColor = THEME.enhancer;
        ctx.shadowBlur = 10;
        ctx.fillStyle = THEME.enhancer;
        ctx.beginPath();
        ctx.moveTo(px, y - 9); ctx.lineTo(px + 8, y); ctx.lineTo(px, y + 9); ctx.lineTo(px - 8, y);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = f.type === 'note' ? THEME.muted : f.type === 'enhancer' ? THEME.enhancer : THEME.gene;
      ctx.font = f.type === 'note' ? 'italic 12px Inter, system-ui, sans-serif' : '600 12px Inter, system-ui, sans-serif';
      ctx.fillText(f.label, px, 20);
    }
  }

  // ------------------------------------------------------------------ mouse handling

  _pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return { px: e.clientX - r.left, py: e.clientY - r.top };
  }

  _siteAt(px) {
    let best = -1, bestD = 12;   // within 12 px
    this.sites.forEach((s, i) => {
      const d = Math.abs(this.x(s.pos) - px);
      if (d < bestD) { best = i; bestD = d; }
    });
    return best;
  }

  _edit(sites) {
    this.showHint = false;
    this.onSitesChange(sites);
  }

  _down(e) {
    if (e.button !== 0) return;               // left button only
    const { px } = this._pos(e);
    const i = this._siteAt(px);
    if (e.shiftKey && i < 0) {
      const pos = this.monomerAt(px);
      if (!this.sites.some((s) => s.pos === pos)) {
        this._edit([...this.sites, { pos, orient: '>' }]);   // `...` copies the array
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
      this.canvas.style.cursor = this.hover >= 0 ? 'grab' : 'crosshair';
      return;
    }
    const pos = this.monomerAt(px);
    const s = this.sites[this.drag.index];
    if (pos !== s.pos && !this.sites.some((o) => o.pos === pos)) {
      this.drag.moved = true;
      const next = this.sites.map((o, k) => (k === this.drag.index ? { ...o, pos } : o));
      this._edit(next);
    }
    this.canvas.style.cursor = 'grabbing';
  }

  _up() {
    if (this.drag && !this.drag.moved) {     // a click without movement = flip
      const next = this.sites.map((o, k) =>
        k === this.drag.index ? { ...o, orient: o.orient === '>' ? '<' : '>' } : o);
      this._edit(next);
    }
    this.drag = null;
  }

  _rightClick(e) {
    e.preventDefault();                       // suppress the browser's context menu
    const i = this._siteAt(this._pos(e).px);
    if (i >= 0) this._edit(this.sites.filter((_, k) => k !== i));
  }
}

/** Scrolling kymograph: each row is one moment, newest at the top. */
export class Kymograph {
  constructor(canvas, n) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    // internal resolution: one pixel column per monomer, one row per simulation step.
    // CSS then squeezes the 480 rows into the box (≈ 16 s of history at 30 steps/s).
    this.canvas.width = n;
    this.canvas.height = 480;
    this.ctx.fillStyle = THEME.bg;
    this.ctx.fillRect(0, 0, n, 480);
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
      const t = Math.min(1, c / 4);           // darker = no loop, lighter = nested loops
      row.data.set([11 + t * 90, 15 + t * 100, 23 + t * 125, 255], 4 * i);
    }
    for (let k = 0; k < sim.L.length; k++) {
      if (sim.L[k] < 0) continue;
      for (const [p, st] of [[sim.L[k], sim.Ls[k]], [sim.R[k], sim.Rs[k]]]) {
        row.data.set(st === CAPTURED ? [251, 191, 36, 255] : [52, 211, 153, 255], 4 * p);
      }
    }
    ctx.putImageData(row, 0, 0);
  }
}
