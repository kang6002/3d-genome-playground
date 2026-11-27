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
import { setupTour } from './tour.js';

// ------------------------------------------------------------------ settings
// 200 beads × 5 kb = 1 Mb. Fewer, larger beads keep the 3D simulation fast.
const N = 200;                 // monomers
const KB = 5;                  // kb per monomer
const kb2mon = (kb) => kb / KB;
const toMon = (kb) => Math.min(N - 1, Math.max(0, Math.round(kb2mon(kb))));

// Starting values; the "Two TADs" experiment is applied right after start-up.
const EXTRUSION = { nCohesins: 7, processivity: kb2mon(200), capture: 0.9, release: 0.005 };

let compare = null;                        // the real-data comparison panel (created further down)

const state = {
  running: true,
  sites: [],
  frame: null,                             // latest 3D frame
  maps: { population: null, '3d': null },  // latest map from each source
  mapSource: 'population',                 // which map is shown
  preset: null,                            // the active experiment
  reference: {},                           // group → {label → contact} from the group's reference experiment
  plot: 'ps',                              // panel 5: 'ps' or '4c'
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
const readoutBox = document.getElementById('readout');

// The 3D view needs three.js from the internet. Load it with a dynamic import() so that,
// if the CDN is unreachable, everything else still works and we show a message instead.
let view3d = null;
try {
  const { ChainView } = await import('./view3d.js');   // top-level await is allowed in modules
  view3d = new ChainView(document.getElementById('view3d'), { n: N, confinementRadius: confinementRadius(N) });
} catch (err) {
  console.error(err);
  document.getElementById('view3d').innerHTML =
    '<p class="fallback">The 3D view could not load three.js (are you offline?). Everything else still works.</p>';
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

/** Virtual 4C from the experiment's viewpoint; the group's reference experiment saves its curve. */
function drawV4C(msg) {
  const p = state.preset;
  if (state.plot !== '4c' || !p || p.viewpoint === undefined) return;
  const vp = toMon(p.viewpoint);
  const prof = Virtual4CPlot.profile(msg, vp);
  if (p.reference && msg.source === 'population') v4c.reference = { profile: prof, label: 'healthy (wild type)' };
  v4c.draw(prof, vp, track.features, state.sites);
}

/** A row of chip buttons where exactly one is "on" (like radio buttons). */
function toggleGroup(container, options, initial, onChange) {
  const btns = options.map(([value, label]) => {
    const b = button(container, label, () => {
      for (const o of btns) o.classList.toggle('on', o === b);
      onChange(value);
    });
    b.classList.toggle('on', value === initial);
    return b;
  });
  return btns;
}

// ------------------------------------------------------------------ contact map controls
const mapButtons = document.getElementById('map-buttons');
const mapSub = document.getElementById('map-sub');
toggleGroup(mapButtons, [['population', '100 cells (live)'], ['3d', 'Only the 3D cell']], 'population', (src) => {
  state.mapSource = src;
  mapSub.textContent = src === 'population'
    ? '100 cells averaged'
    : 'the single 3D cell, averaged over time (slow and noisy)';
  const m = state.maps[src];
  if (m) onMap(m);
});
mapButtons.appendChild(document.createTextNode(' '));
toggleGroup(mapButtons, [['contacts', 'Contacts'], ['obsexp', 'Highlight patterns']], 'contacts', (mode) => {
  mapView.mode = mode;
  updateColorbar();
  const m = state.maps[state.mapSource];
  if (m) mapView.draw(m, state.sites);
});
button(mapButtons, '↺ Reset', () => send('resetMap'));

// the color bar under the map matches the color scale in mapview.js
function updateColorbar() {
  const grad = document.getElementById('cb-grad');
  if (mapView.mode === 'contacts') {
    grad.style.background = 'linear-gradient(90deg, #0b0f17, #3b0f70, #8c2981, #de4968, #fe9f6d, #fcfdbf)';
    document.getElementById('cb-lo').textContent = 'rare contact';
    document.getElementById('cb-hi').textContent = 'frequent';
  } else {
    grad.style.background = 'linear-gradient(90deg, #4fa3ff, #121826, #ff785a)';
    document.getElementById('cb-lo').textContent = 'less than usual';
    document.getElementById('cb-hi').textContent = 'more than usual for that distance';
  }
}
updateColorbar();

// hover readout under the map: position pair, contact probability, obs/exp
const mapHover = document.getElementById('map-hover');
mapView.canvas.addEventListener('pointermove', (e) => {
  const pair = mapView.pairAt(e.clientX, e.clientY);
  const m = state.maps[state.mapSource];
  if (!pair || !m) { mapHover.textContent = 'Hover over the map to read a pixel'; return; }
  const v = contactAt(m, pair.a, pair.b), oe = ContactMapView.obsExp(m, pair.a, pair.b);
  mapHover.textContent = `${pair.a * KB} kb ↔ ${pair.b * KB} kb · in contact ${(100 * v).toFixed(2)}%` +
    (Number.isFinite(oe) ? ` · ${oe.toFixed(2)}× the usual for that distance` : '');
});
mapView.canvas.addEventListener('pointerleave', () => { mapHover.textContent = 'Hover over the map to read a pixel'; });
mapHover.textContent = 'Hover over the map to read a pixel';

// ------------------------------------------------------------------ panel 5: P(s) or virtual 4C
const PLOTS = {
  ps: {
    title: 'Contact vs distance',
    tip: 'How quickly contacts fade with distance along the fiber (log–log scale). Loops make nearby contacts ' +
      'more common, which flattens the curve. Dashed lines are reference slopes; “Pin” keeps a copy for comparison.',
    caption: 'Contact probability P(s) vs distance s. Dashed: slopes −1 and −1.5. Grey: pinned curve.',
  },
  '4c': {
    title: 'The enhancer’s view',
    tip: 'How often the enhancer (★) touches every other position: one row of the contact map, like a “4C” ' +
      'experiment. Grey is the healthy (wild type) profile, pink is the current one.',
    caption: 'Virtual 4C from the enhancer (★), log scale. Grey: healthy. Pink: now.',
  },
};
const plotButtons = document.getElementById('plot-buttons');
const plotToggles = toggleGroup(plotButtons, [['ps', 'Contact vs distance'], ['4c', 'Enhancer’s view']], 'ps', (k) => setPlot(k));
const pinBtn = button(plotButtons, '📌 Pin curve', () => psPlot.pin());

function setPlot(kind) {
  if (kind === '4c' && state.preset?.viewpoint === undefined) kind = 'ps';   // ?. = undefined if no preset
  state.plot = kind;
  document.getElementById('ps').hidden = kind !== 'ps';
  document.getElementById('v4c').hidden = kind !== '4c';
  pinBtn.hidden = kind !== 'ps';
  plotToggles.forEach((b, k) => b.classList.toggle('on', ['ps', '4c'][k] === kind));
  plotToggles[1].hidden = state.preset?.viewpoint === undefined;   // only for experiments with an enhancer
  document.getElementById('plot-title').textContent = PLOTS[kind].title;
  document.getElementById('plot-tip').dataset.tip = PLOTS[kind].tip;   // dataset.tip ↔ data-tip attribute
  document.getElementById('plot-label').textContent = PLOTS[kind].caption;
  const m = state.maps[state.mapSource];
  if (m) onMap(m);
}

// ------------------------------------------------------------------ controls
const playBtn = document.getElementById('play');
function setRunning(on) {
  state.running = on;
  playBtn.textContent = on ? '❚❚ Pause' : '▶ Play';
  send('running', on);
}
playBtn.addEventListener('click', () => setRunning(!state.running));

const runButtons = document.getElementById('buttons');
button(runButtons, '🎲 Shuffle cohesins', () => send('resetCohesins'));
button(runButtons, '🧶 New 3D shape', () => send('resetPolymer'));
button(runButtons, '✕ Clear all CTCF', () => setSites([]));

const panel = document.getElementById('controls');
const controls = {
  ...buildSliders(panel, [
    {
      id: 'cohesins', label: 'Loop motors', sci: 'cohesins per cell', min: 0, max: 40, step: 1, value: EXTRUSION.nCohesins,
      tip: 'How many cohesin rings are on the 1 Mb fiber at once. More rings = more loops, until they start bumping into each other.',
      format: (v) => `${v}  (about one every ${v ? Math.round((N * KB) / v) : '∞'} kb)`,
      onInput: (v) => send('cohesins', v),
    },
    {
      id: 'processivity', label: 'Loop size', sci: 'processivity', min: 25, max: 500, step: 5, value: EXTRUSION.processivity * KB,
      tip: 'How much DNA a cohesin ring reels in, on average, before it falls off (if nothing stops it). Bigger = larger loops.',
      format: (v) => `${v} kb on average`,
      onInput: (v) => send('processivity', kb2mon(v)),
    },
    {
      id: 'capture', label: 'Stop-sign strength', sci: 'CTCF capture', min: 0, max: 1, step: 0.05, value: EXTRUSION.capture,
      tip: 'The chance that a cohesin leg arriving at a CTCF arrow that points at it gets stopped there. 0 = CTCF does nothing, 1 = always stops.',
      format: (v) => `${Math.round(v * 100)}% of arriving legs are stopped`,
      onInput: (v) => send('capture', v),
    },
    {
      // log scale: the slider moves the exponent, so small rates are easy to pick
      id: 'release', label: 'How long a stop lasts', sci: 'CTCF release', min: -3, max: -0.5, step: 0.05, value: Math.log10(EXTRUSION.release),
      tip: 'How quickly CTCF lets go of a stopped leg. Slider to the left = CTCF holds on longer = sharper boundaries and brighter dots.',
      format: (v) => `held for ~${Math.round(10 ** -v)} steps on average (release ${(10 ** v).toFixed(3)}/step)`,
      onInput: (v) => send('release', 10 ** v),
    },
  ]),
  ...buildSliders(section(panel, 'Contact map settings', false), [
    {
      id: 'replicas', label: 'Cells averaged', min: 10, max: 300, step: 10, value: 100,
      tip: 'The map averages this many independent simulated cells. Fewer = noisier map, more = smoother but more work for your computer.',
      format: (v) => `${v} cells`,
      onInput: (v) => popWorker.postMessage({ type: 'replicas', value: v }),
    },
    {
      // log scale: 10^-1.3 ≈ 0.05 s … 10^0.7 ≈ 5 s
      id: 'popMemory', label: 'Map memory', min: -1.3, max: 0.7, step: 0.05, value: Math.log10(0.5),
      tip: 'The map also averages over the last moments. Longer memory = smoother, but it reacts more slowly to your edits.',
      format: (v) => `${(10 ** v).toFixed(2)} s`,
      onInput: (v) => popWorker.postMessage({ type: 'memorySeconds', value: 10 ** v }),
    },
    {
      id: 'mapBin', label: 'Pixel size', min: 0, max: 2, step: 1, value: 0,
      format: (v) => `${2 ** v * KB} kb per pixel`,
      onInput: (v) => send('mapBin', 2 ** v),
    },
  ]),
  ...buildSliders(section(panel, '3D cell settings', false), [
    {
      id: 'speed', label: 'Speed', min: 1, max: 100, step: 1, value: 30,
      format: (v) => `${v} steps/s  (the 100-cell map always runs at 100/s)`,
      onInput: (v) => simWorker.postMessage({ type: 'speed', value: v }),
    },
    {
      id: 'stepsPer1d', label: 'Wiggle time per step', sci: '3D steps per extrusion step', min: 10, max: 400, step: 10, value: 100,
      tip: 'How long the 3D chain jiggles between two cohesin steps. Low = cohesin outruns the chain and loops look stretched.',
      format: (v) => `${v}`,
      onInput: (v) => simWorker.postMessage({ type: 'stepsPer1d', value: v }),
    },
    {
      id: 'smoothing', label: 'Calm motion', min: 0, max: 0.9, step: 0.05, value: 0.65,
      tip: 'Visual only: averages positions over a few frames so the jiggling is easier to watch. Off = raw Brownian motion.',
      format: (v) => (v === 0 ? 'off (raw motion)' : v.toFixed(2)),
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

// ------------------------------------------------------------------ experiments (presets)
const presetBox = document.getElementById('presets');
const presetButtons = {};
for (const group of PRESET_GROUPS) {
  const h = document.createElement('div');
  h.className = 'preset-group';
  h.textContent = group.title;
  presetBox.appendChild(h);
  const grid = document.createElement('div');
  grid.className = 'preset-cards';
  presetBox.appendChild(grid);
  for (const p of group.presets) {
    const b = button(grid, '', () => applyPreset(p), 'preset-card');
    b.innerHTML = `<b>${p.name}</b><span>${p.tagline}</span>`;
    presetButtons[p.id] = b;
  }
}
const groupOf = (p) => PRESET_GROUPS.find((g) => g.presets.includes(p));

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

  setPlot(p.viewpoint !== undefined ? '4c' : 'ps');
  updateBanner(p);
  send('resetMap');
  readoutBox.innerHTML = '';
}

/** The banner above the views: which experiment, what to look for, and a "next step" button. */
function updateBanner(p) {
  const g = groupOf(p);
  document.getElementById('banner-kicker').textContent = g ? g.title : 'Your own experiment';
  document.getElementById('banner-title').innerHTML =
    `${p.name}${p.tagline ? ` <span class="banner-sub">${p.tagline}</span>` : ''}`;
  document.getElementById('banner-look').innerHTML = p.lookFor ?? p.description;
  const actions = document.getElementById('banner-actions');
  actions.innerHTML = '';
  if (g?.title.startsWith('A disease story')) {
    const i = g.presets.indexOf(p);
    const next = g.presets[i + 1];
    if (next) button(actions, `Next: ${next.name} →`, () => applyPreset(next), 'primary');
    else button(actions, '↺ Back to healthy', () => applyPreset(g.presets[0]));
  }
}

// ------------------------------------------------------------------ live numbers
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
    <b>3D cell</b>: step ${s.steps}, polymer time ${s.time.toFixed(0)} τ<br>
    loops right now: ${loops}, mean ${loops ? ((loopSum / loops) * KB).toFixed(0) : '–'} kb<br>
    loop size when cohesin falls off: ${Number.isFinite(ext) ? (ext * KB).toFixed(0) : '–'} kb
      (would be ${(s.processivity * KB).toFixed(0)} kb with nothing in the way)<br>
    legs held by CTCF: ${legs ? ((100 * captured) / legs).toFixed(0) : 0}%<br>
    ${p.rate1d.toFixed(0)} steps/s · ${(p.rate3d / 1000).toFixed(1)}k 3D steps/s ·
    worker ${(100 * p.load).toFixed(0)}% busy · ${fps.toFixed(0)} fps`;
}

// ------------------------------------------------------------------ niceties
// Space bar = play/pause (unless you're using a control).
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !['INPUT', 'BUTTON', 'SUMMARY', 'SELECT'].includes(e.target.tagName)) {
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

setupTour();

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
