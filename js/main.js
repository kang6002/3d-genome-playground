// Entry point: starts the two simulation workers, creates the views, wires up controls,
// and draws whatever the workers send.
//
//   sim.worker.js        one cell: 1D extrusion + 3D polymer (3D view, track, kymograph)
//   population.worker.js many cells: 1D extrusion only → population-average contact map
//
// JS note: this file is loaded with <script type="module">, so it can `import` other
// files. Modules and workers only load over http(s), which is why you need Live Server.

import { pUnloadForProcessivity } from './extrusion.js';
import { confinementRadius } from './polymer.js';
import { TrackView, Kymograph } from './track.js';
import { ContactMapView, ScalingPlot, Virtual4CPlot } from './mapview.js';
import { buildSliders, button, section } from './ui.js';
import { PRESET_GROUPS, PRESETS } from './presets.js';
import { readoutHtml, contactAt } from './readout.js';
import { ComparePanel } from './compare.js';

// ------------------------------------------------------------------ settings
// 200 beads × 5 kb = 1 Mb. Fewer, larger beads keep the 3D simulation fast.
const N = 200;                 // monomers
const KB = 5;                  // kb per monomer
const kb2mon = (kb) => kb / KB;
const toMon = (kb) => Math.min(N - 1, Math.max(0, Math.round(kb2mon(kb))));

// Starting values; the "Two TADs" preset is applied right after start-up.
const EXTRUSION = { nCohesins: 7, processivity: kb2mon(200), capture: 0.9, release: 0.005 };

let compare = null;                        // the real-data comparison panel (created further down)

const state = {
  running: true,
  sites: [],
  frame: null,                             // latest 3D frame
  maps: { population: null, '3d': null },  // latest map from each source
  mapSource: 'population',                 // which map is shown
  preset: null,                            // the active preset
  reference: {},                           // group → {label → contact} from the group's reference preset
  plot: 'ps',                              // bottom-right panel: 'ps' or '4c'
};

// ------------------------------------------------------------------ workers
// `new URL('./x.js', import.meta.url)` resolves the path relative to THIS file,
// and {type: 'module'} lets the worker use `import` too.
const simWorker = new Worker(new URL('./sim.worker.js', import.meta.url), { type: 'module' });
const popWorker = new Worker(new URL('./population.worker.js', import.meta.url), { type: 'module' });
const workers = [simWorker, popWorker];

/** Send a message to both workers; each ignores the types it doesn't use. */
const send = (type, value) => { for (const w of workers) w.postMessage({ type, value }); };

simWorker.postMessage({
  type: 'init',
  n: N,
  nChains: 1,                  // a single cell
  seed: Date.now() % 2 ** 31,
  sites: [],
  extrusion: EXTRUSION,
  polymer: {},                 // use DEFAULT_POLYMER from polymer.js
  speed: 30,
  stepsPer1d: 100,
  memory: 600,                 // 3D-map memory in extrusion steps (20 s at 30 steps/s)
  contactCutoff: 2,            // 3D contact if beads closer than 2 bead diameters
  mapBin: 1,
});
popWorker.postMessage({
  type: 'init',
  n: N,
  replicas: 100,
  seed: (Date.now() + 1) % 2 ** 31,
  sites: [],
  extrusion: EXTRUSION,
  memorySeconds: 0.5,
  mapBin: 1,
});

simWorker.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'frame') {
    state.frame = msg;
    for (const h of msg.history) kymo.push(h);
  } else if (msg.type === 'map') {
    onMap({ ...msg, source: '3d' });
  }
};
popWorker.onmessage = (e) => onMap(e.data);
for (const w of workers) w.onerror = (e) => console.error('worker error:', e.message);

// ------------------------------------------------------------------ views
const track = new TrackView(document.getElementById('track'), { n: N, kbPerMonomer: KB, onSitesChange: setSites });
const kymo = new Kymograph(document.getElementById('kymo'), N);
const mapView = new ContactMapView(document.getElementById('map'), { n: N });
const psPlot = new ScalingPlot(document.getElementById('ps'), { n: N, kbPerMonomer: KB });
const v4c = new Virtual4CPlot(document.getElementById('v4c'), { n: N, kbPerMonomer: KB });

// The 3D view needs three.js from the internet. Load it with a dynamic import() so that,
// if the CDN is unreachable, everything else still works and we show a message instead.
let view3d = null;
try {
  const { ChainView } = await import('./view3d.js');   // top-level await is allowed in modules
  view3d = new ChainView(document.getElementById('view3d'), { n: N, confinementRadius: confinementRadius(N) });
} catch (err) {
  console.error(err);
  document.getElementById('view3d').innerHTML =
    '<p class="fallback">The 3D view could not load three.js (are you offline?). ' +
    'Everything else still works.</p>';
}

function setSites(sites) {
  state.sites = sites;
  track.setSites(sites);
  for (const w of workers) w.postMessage({ type: 'sites', sites });
  const m = state.maps[state.mapSource];
  if (m) mapView.draw(m, sites);       // move the CTCF ticks right away
}

function onMap(msg) {
  state.maps[msg.source] = msg;
  if (msg.source === state.mapSource) {
    mapView.draw(msg, state.sites);
    psPlot.draw(msg.ps);
    drawV4C(msg);
  }
  if (msg.source === 'population') compare?.onSimMap(msg, mapView.mode, state.sites);
  if (msg.source === 'population' && state.preset) {
    const p = state.preset;
    const ref = p.group ? (state.reference[p.group] ??= {}) : null;   // ??= : assign if missing
    readoutBox.innerHTML = readoutHtml(msg, p, mapView.pairs, ref);
  }
}

/** Virtual 4C from the preset's viewpoint; the group's reference preset saves its curve. */
function drawV4C(msg) {
  const p = state.preset;
  if (state.plot !== '4c' || !p || p.viewpoint === undefined) return;
  const vp = toMon(p.viewpoint);
  const prof = Virtual4CPlot.profile(msg, vp);
  if (p.reference && msg.source === 'population') v4c.reference = { profile: prof, label: p.name.toLowerCase() };
  v4c.draw(prof, vp, track.features, state.sites);
}

// ------------------------------------------------------------------ map + plot buttons
const mapLabel = document.getElementById('map-label');
const MAP_LABELS = {
  population: '<b>Population average</b> of simulated cells (1D extrusion; contacts from a ' +
    'Gaussian chain with loops, P ∝ s<sub>eff</sub><sup>−1.5</sup>). Updates within ~1 s of an edit.',
  '3d': '<b>Single 3D cell</b>: contacts of the chain on the left, averaged over time. ' +
    'Slow and noisy, because one cell needs minutes to sample its shapes.',
};
mapLabel.innerHTML = MAP_LABELS.population;
const mapButtons = document.getElementById('map-buttons');
const sourceBtn = button(mapButtons, 'Show 3D-cell map', () => {
  state.mapSource = state.mapSource === 'population' ? '3d' : 'population';
  sourceBtn.textContent = state.mapSource === 'population' ? 'Show 3D-cell map' : 'Show population map';
  mapLabel.innerHTML = MAP_LABELS[state.mapSource];
  const m = state.maps[state.mapSource];
  if (m) onMap(m);
});
const modeBtn = button(mapButtons, 'Show obs/exp', () => {
  mapView.mode = mapView.mode === 'contacts' ? 'obsexp' : 'contacts';
  modeBtn.textContent = mapView.mode === 'contacts' ? 'Show obs/exp' : 'Show contacts';
  const m = state.maps[state.mapSource];
  if (m) mapView.draw(m, state.sites);
});
button(mapButtons, 'Reset map', () => send('resetMap'));

// hover readout under the map: position pair, contact probability, obs/exp
const mapHover = document.getElementById('map-hover');
mapView.canvas.addEventListener('pointermove', (e) => {
  const pair = mapView.pairAt(e.clientX, e.clientY);
  const m = state.maps[state.mapSource];
  if (!pair || !m) { mapHover.textContent = ''; return; }
  const v = contactAt(m, pair.a, pair.b), oe = ContactMapView.obsExp(m, pair.a, pair.b);
  mapHover.textContent = `${pair.a * KB}–${pair.b * KB} kb · P = ${(100 * v).toFixed(2)}%` +
    (Number.isFinite(oe) ? ` · ${oe.toFixed(2)}× expected` : '');
});
mapView.canvas.addEventListener('pointerleave', () => { mapHover.textContent = ''; });

const plotLabel = document.getElementById('plot-label');
const PLOT_LABELS = {
  ps: '<b>P(s)</b>: contact probability vs genomic distance (log–log). Dashed lines show slopes −1 and −1.5; grey is the pinned curve.',
  '4c': '<b>Virtual 4C</b>: how often the viewpoint (★) contacts each position, i.e. one row of the map, ' +
    'log scale. Grey is the wild type, red is the current state.',
};
const plotButtons = document.getElementById('plot-buttons');
const plotBtn = button(plotButtons, 'Show virtual 4C', () => {
  if (state.plot === 'ps' && state.preset?.viewpoint === undefined) {   // ?. = undefined if preset is null
    plotLabel.innerHTML = 'Virtual 4C needs a viewpoint: load one of the limb-enhancer presets.';
    return;
  }
  setPlot(state.plot === 'ps' ? '4c' : 'ps');
});
const pinBtn = button(plotButtons, 'Pin P(s)', () => psPlot.pin());

function setPlot(kind) {
  state.plot = kind;
  document.getElementById('ps').hidden = kind !== 'ps';
  document.getElementById('v4c').hidden = kind !== '4c';
  pinBtn.hidden = kind !== 'ps';
  plotLabel.innerHTML = PLOT_LABELS[kind];
  plotBtn.textContent = kind === 'ps' ? 'Show virtual 4C' : 'Show P(s)';
  const m = state.maps[state.mapSource];
  if (m) onMap(m);
}
plotLabel.innerHTML = PLOT_LABELS.ps;

// ------------------------------------------------------------------ control panel
const panel = document.getElementById('controls');
const runButtons = document.getElementById('buttons');

function setRunning(on) {
  state.running = on;
  playBtn.textContent = on ? 'Pause' : 'Play';
  send('running', on);
}
const playBtn = button(runButtons, 'Pause', () => setRunning(!state.running));
button(runButtons, 'Reset cohesins', () => send('resetCohesins'));
button(runButtons, 'Reset polymer', () => send('resetPolymer'));
button(runButtons, 'Remove all CTCF', () => setSites([]));

const controls = {
  ...buildSliders(section(panel, 'Extrusion (all cells)'), [
    {
      id: 'cohesins', label: 'Cohesins per cell', min: 0, max: 40, step: 1, value: EXTRUSION.nCohesins,
      format: (v) => `${v}  (1 per ${v ? Math.round((N * KB) / v) : '∞'} kb)`,
      onInput: (v) => send('cohesins', v),
    },
    {
      id: 'processivity', label: 'Processivity', min: 25, max: 500, step: 5, value: EXTRUSION.processivity * KB,
      format: (v) => `${v} kb  (lifetime ${Math.round(1 / pUnloadForProcessivity(kb2mon(v)))} steps)`,
      onInput: (v) => send('processivity', kb2mon(v)),
    },
    {
      id: 'capture', label: 'CTCF capture', min: 0, max: 1, step: 0.05, value: EXTRUSION.capture,
      format: (v) => `${v.toFixed(2)}  (chance a leg is stopped at a facing site)`,
      onInput: (v) => send('capture', v),
    },
    {
      // log scale: the slider moves the exponent, so small rates are easy to pick
      id: 'release', label: 'CTCF release', min: -3, max: -0.5, step: 0.05, value: Math.log10(EXTRUSION.release),
      format: (v) => `${(10 ** v).toFixed(3)}/step  (holds ~${Math.round(10 ** -v)} steps)`,
      onInput: (v) => send('release', 10 ** v),
    },
  ]),
  ...buildSliders(section(panel, 'Contact map'), [
    {
      id: 'replicas', label: 'Cells in the population', min: 10, max: 300, step: 10, value: 100,
      format: (v) => `${v}  (fewer = noisier map)`,
      onInput: (v) => popWorker.postMessage({ type: 'replicas', value: v }),
    },
    {
      // log scale: 10^-1.3 ≈ 0.05 s … 10^0.7 ≈ 5 s
      id: 'popMemory', label: 'Population map memory', min: -1.3, max: 0.7, step: 0.05, value: Math.log10(0.5),
      format: (v) => `${(10 ** v).toFixed(2)} s  (longer = smoother but slower to react)`,
      onInput: (v) => popWorker.postMessage({ type: 'memorySeconds', value: 10 ** v }),
    },
    {
      id: 'mapBin', label: 'Map resolution', min: 0, max: 2, step: 1, value: 0,
      format: (v) => `${2 ** v * KB} kb per pixel`,
      onInput: (v) => send('mapBin', 2 ** v),
    },
  ]),
  ...buildSliders(section(panel, '3D cell', false), [
    {
      id: 'speed', label: 'Speed', min: 1, max: 100, step: 1, value: 30,
      format: (v) => `${v} extrusion steps/s  (the population always runs at 100/s)`,
      onInput: (v) => simWorker.postMessage({ type: 'speed', value: v }),
    },
    {
      id: 'stepsPer1d', label: 'Polymer steps per extrusion step', min: 10, max: 400, step: 10, value: 100,
      format: (v) => `${v}  (lower = extrusion fast vs. polymer relaxation)`,
      onInput: (v) => simWorker.postMessage({ type: 'stepsPer1d', value: v }),
    },
    {
      id: 'smoothing', label: 'Display smoothing', min: 0, max: 0.9, step: 0.05, value: 0.65,
      format: (v) => (v === 0 ? 'off (raw positions)' : v.toFixed(2)),
      onInput: (v) => { if (view3d) view3d.smoothing = 1 - v; },
    },
    {
      // 10^0.5 ≈ 3 s … 10^2.3 ≈ 200 s
      id: 'memory3d', label: '3D-cell map memory', min: 0.5, max: 2.3, step: 0.05, value: Math.log10(20),
      format: (v) => `${(10 ** v).toFixed(0)} s`,
      onInput: (v) => simWorker.postMessage({ type: 'memorySeconds', value: 10 ** v }),
    },
  ]),
};

// ------------------------------------------------------------------ presets
const presetBox = document.getElementById('presets');
const presetDesc = document.getElementById('preset-desc');
const readoutBox = document.getElementById('readout');
const presetButtons = {};
for (const group of PRESET_GROUPS) {
  const h = document.createElement('div');
  h.className = 'preset-group';
  h.textContent = group.title;
  presetBox.appendChild(h);
  const row = document.createElement('div');
  row.className = 'buttons';
  presetBox.appendChild(row);
  for (const p of group.presets) presetButtons[p.id] = button(row, p.name, () => applyPreset(p));
}

function applyPreset(p) {
  state.preset = p;
  for (const [id, b] of Object.entries(presetButtons)) b.classList.toggle('active', id === p.id);

  // sliders: .set() moves the slider and sends the value to the workers
  const q = p.params;
  if (q.cohesins !== undefined) controls.cohesins.set(q.cohesins);
  if (q.processivityKb !== undefined) controls.processivity.set(q.processivityKb);
  if (q.capture !== undefined) controls.capture.set(q.capture);
  if (q.release !== undefined) controls.release.set(Math.log10(q.release));

  // CTCF sites (dropping duplicates that land on the same monomer)
  const seen = new Set();
  const sites = [];
  for (const s of p.sites) {
    const pos = toMon(s.kb);
    if (!seen.has(pos)) { seen.add(pos); sites.push({ pos, orient: s.orient }); }
  }
  setSites(sites);

  // genes / enhancers / notes and the readout pairs
  const features = p.features.map((f) => ({ ...f, pos: toMon(f.kb) }));
  const marks = {};
  if (p.inverted) marks.inverted = p.inverted.map(toMon);
  if (p.deleted) marks.deleted = p.deleted.map(toMon);
  track.setFeatures(features, marks);
  if (view3d) view3d.features = features;
  mapView.pairs = p.readout.map((r) => ({ ...r, a: toMon(r.a), b: toMon(r.b) }));

  if (p.viewpoint !== undefined) setPlot('4c');
  else if (state.plot === '4c') setPlot('ps');
  presetDesc.innerHTML = `<b>${p.name}.</b> ${p.description}` +
    (p.group ? ' <span class="muted">Schematic, not real genomic coordinates.</span>' : '');
  send('resetMap');
  readoutBox.innerHTML = '';
}

// ------------------------------------------------------------------ stats
const stats = document.getElementById('stats');
function updateStats(f) {
  let loops = 0, loopSum = 0, legs = 0, captured = 0;
  for (let k = 0; k < f.L.length; k++) {
    if (f.L[k] < 0) continue;
    loops++;
    loopSum += f.R[k] - f.L[k];
    legs += 2;
    captured += f.Ls[k] + f.Rs[k];
  }
  const s = f.stats, p = f.perf, ext = s.meanExtruded;
  stats.innerHTML = `
    <b>3D cell</b>: extrusion step ${s.steps}, polymer time ${s.time.toFixed(0)} τ<br>
    mean loop now ${loops ? ((loopSum / loops) * KB).toFixed(0) : '–'} kb ·
    extruded at unload ${Number.isFinite(ext) ? (ext * KB).toFixed(0) : '–'} kb
      <span class="muted">(λ = ${(s.processivity * KB).toFixed(0)} kb if unobstructed)</span><br>
    legs held by CTCF: ${legs ? ((100 * captured) / legs).toFixed(0) : 0}%<br>
    <span class="muted">${p.rate1d.toFixed(0)} extrusion steps/s · ${(p.rate3d / 1000).toFixed(1)}k 3D steps/s ·
      3D worker ${(100 * p.load).toFixed(0)}% busy · ${fps.toFixed(0)} fps</span>`;
}

// ------------------------------------------------------------------ niceties
// Space bar = play/pause (unless you're typing in or dragging a control).
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !['INPUT', 'BUTTON', 'SUMMARY'].includes(e.target.tagName)) {
    e.preventDefault();               // don't scroll the page
    setRunning(!state.running);
  }
});
// Pause the simulations while the tab is hidden, to save battery; resume when back.
document.addEventListener('visibilitychange', () => {
  if (state.running) send('running', !document.hidden);
});

applyPreset(PRESETS['two-tads']);

// Real-data comparison (only shows anything after tools/export_region.py has been run).
compare = new ComparePanel({ n: N, kbPerMonomer: KB, onUseSites: (p) => applyPreset(p) });
compare.init();

// Debug handle: type `playground` in the browser's DevTools console (⌥⌘I) to inspect.
window.playground = { state, simWorker, popWorker, send, track, view3d, mapView, psPlot, v4c, applyPreset, PRESETS, compare };

// ------------------------------------------------------------------ animation loop
// requestAnimationFrame(fn) asks the browser to call fn before the next repaint
// (~60×/s). The simulations run in the workers; here we only draw.
let frameCount = 0, fps = 0, fpsT0 = performance.now(), lastDrawn = null;

function loop(now) {
  const f = state.frame;
  if (f && f !== lastDrawn) {          // only redraw geometry when a new frame arrived
    track.draw(f);
    view3d?.update(f, state.sites);
    lastDrawn = f;
  }
  view3d?.render();                    // always render, so orbiting stays smooth
  frameCount++;
  if (now - fpsT0 > 500) {
    fps = (1000 * frameCount) / (now - fpsT0);
    frameCount = 0;
    fpsT0 = now;
    if (f) updateStats(f);
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
