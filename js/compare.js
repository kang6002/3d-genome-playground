// "Compare with real Micro-C" panel: the simulated population map next to a real region
// exported by tools/export_region.py, with a similarity score, P(s) of both, and a
// button to load the region's real CTCF motifs into the simulation.

import { ContactMapView, ScalingPlot } from './mapview.js';
import { loadManifest, loadRegion, binNan, scalingNan, compareMaps } from './realdata.js';
import { buildSliders, button } from './ui.js';

const SCORE_EVERY_MS = 500;   // similarity score refresh (it's cheap, but the number shouldn't flicker)

export class ComparePanel {
  /**
   * @param {object} o
   * @param {number} o.n, o.kbPerMonomer
   * @param {function} o.onUseSites  called with a preset-like object to load real CTCF sites
   */
  constructor({ n, kbPerMonomer, onUseSites }) {
    this.n = n;
    this.kb = kbPerMonomer;
    this.onUseSites = onUseSites;
    this.real = null;            // loaded region
    this.lastScore = 0;
    this.minScore = 8;           // only CTCF motifs at least this strong are shown/used

    this.section = document.getElementById('compare');
    this.simView = new ContactMapView(document.getElementById('cmp-sim'), { n });
    this.realView = new ContactMapView(document.getElementById('cmp-real'), { n });
    this.psPlot = new ScalingPlot(document.getElementById('cmp-ps'), { n, kbPerMonomer });
    this.select = document.getElementById('real-select');
    this.scoreBox = document.getElementById('cmp-score');
    this.info = document.getElementById('real-info');

    this.select.addEventListener('change', () => this.load(this.select.value));
    const controls = document.getElementById('cmp-controls');
    button(controls, '🧬 Use the real CTCF sites in the simulation', () => this.useSites(), 'primary');
    this.controls = buildSliders(controls, [{
      id: 'minScore', label: 'Only confident CTCF sites', sci: 'motif score ≥', min: 0, max: 14, step: 1, value: this.minScore,
      tip: 'Each real CTCF site has a motif score: how well its DNA letters match the CTCF pattern. Weak matches have an unreliable arrow direction, so we skip them by default.',
      format: (v) => `score ≥ ${v}: ${this.real ? this.sites().length : '–'} sites`,
      onInput: (v) => { this.minScore = v; this.drawReal(); },
    }]);
  }

  /** Read data/index.json; show the panel only if at least one region was exported. */
  async init() {
    const regions = await loadManifest();
    if (!regions.length) {
      this.section.hidden = false;
      this.section.querySelector('.cmp-body').hidden = true;
      this.info.innerHTML = 'No real regions exported yet. Run the Python helper ' +
        '(<code>tools/export_region.py</code>, see README) and reload.';
      return;
    }
    this.select.innerHTML = regions.map((r) => `<option value="${r.file}">${r.label}</option>`).join('');
    this.section.hidden = false;
    await this.load(regions[0].file);
  }

  async load(file) {
    try {
      this.real = await loadRegion(file);
    } catch (err) {
      this.info.textContent = String(err);
      return;
    }
    const r = this.real;
    if (r.n !== this.n) {
      this.info.textContent = `This export has ${r.n} bins but the playground uses ${this.n}; re-export with 5 kb bins and 1 Mb.`;
      this.real = null;
      return;
    }
    this.realP = scalingNan(r.map, r.n);
    this.controls.minScore.set(this.minScore);   // refresh "(N motifs)" in the slider label
    this.info.innerHTML = `Human chromosome ${r.region.chrom.replace('chr', '')}, ` +
      `${(r.region.start / 1e6).toFixed(1)}–${(r.region.end / 1e6).toFixed(1)} Mb (${r.region.assembly}); ` +
      `position 0 on the playground fiber = ${(r.region.start / 1e6).toFixed(1)} Mb.<br>` +
      `<span style="color:var(--faint)">${r.source.contacts}. CTCF: ${r.source.ctcf}.</span>`;
    this.drawReal();
  }

  /** Real CTCF motifs above the score threshold, as playground sites. */
  sites() {
    return this.real ? this.real.ctcf.filter((s) => s.score >= this.minScore) : [];
  }

  drawReal(mode = this.realView.mode) {
    if (!this.real) return;
    this.realView.mode = mode;
    const bin = this.lastSim?.bin ?? 1;   // ?. and ?? : use 1 if there's no simulated map yet
    const map = binNan(this.real.map, this.n, bin);
    this.realView.draw({ map, size: Math.floor(this.n / bin), bin }, this.sites());
  }

  /** Called by main.js for every new population map. */
  onSimMap(msg, mode, sites) {
    this.lastSim = msg;
    if (this.section.hidden || !this.real) return;
    this.simView.mode = mode;
    this.simView.draw(msg, sites);
    if (this.realView.mode !== mode || this.realBin !== msg.bin) {
      this.realBin = msg.bin;
      this.drawReal(mode);
    }

    // P(s): simulation in red, real data in grey, scaled to match the simulation at 10 kb
    const s0 = Math.max(1, Math.round(10 / this.kb));
    const scale = msg.ps[s0] / this.realP[s0];
    this.psPlot.pinned = this.realP.map((v) => v * scale);
    this.psPlot.draw(msg.ps);

    const now = performance.now();
    if (now - this.lastScore > SCORE_EVERY_MS) {
      this.lastScore = now;
      const B = msg.size;
      const real = binNan(this.real.map, this.n, msg.bin);
      // distances 10–500 kb (in map pixels)
      const dMin = Math.max(1, Math.round(10 / (this.kb * msg.bin)));
      const dMax = Math.round(500 / (this.kb * msg.bin));
      const r = compareMaps(msg.map, real, B, dMin, dMax);
      this.scoreBox.innerHTML = `How similar are the patterns? <b>${Number.isFinite(r) ? r.toFixed(2) : '–'}</b><br>` +
        '<span class="muted">1 = identical squares and dots, 0 = unrelated (Pearson correlation of observed/expected, 10–500 kb). ' +
        'Load the real CTCF sites and watch it rise.</span>';
    }
  }

  useSites() {
    if (!this.real) return;
    const r = this.real;
    this.onUseSites({
      id: 'real',
      name: 'Real CTCF sites',
      description: `CTCF motifs (score ≥ ${this.minScore}) from HFF ChIP-seq peaks in ` +
        `${r.region.chrom}:${(r.region.start / 1e6).toFixed(1)}–${(r.region.end / 1e6).toFixed(1)} Mb, ` +
        'placed on the simulated fiber. Compare the simulated map with the real one in the panel below.',
      sites: this.sites().map((s) => ({ kb: s.pos * this.kb, orient: s.orient })),
      params: {},
      features: [],
      readout: [],
    });
  }
}
