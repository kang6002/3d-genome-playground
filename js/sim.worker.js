// Web Worker: runs the coupled 1D extrusion + 3D polymer simulation off the main thread.
//
// JS note: a Web Worker is a separate thread with its own memory. It can't touch
// the page (no `document`, no canvas). It talks to the page only through messages:
//    page → worker:  worker.postMessage({type: 'sites', sites: [...]})
//    worker → page:  self.postMessage({type: 'frame', ...})
// Messages are copied, except for "transferable" buffers, which are handed over
// without copying (the sender loses access to them).
//
// Coupling: every extrusion step updates the cohesin springs, then the polymer
// runs `stepsPer1d` Brownian steps. That ratio sets how fast extrusion is relative
// to how fast the polymer relaxes.

import { LoopExtrusion } from './extrusion.js';
import { Polymer } from './polymer.js';
import { makeRng } from './rng.js';
import { ContactAccumulator } from './contactmap.js';

const TICK_MS = 16;      // the worker's own heartbeat (~60 Hz)
const BUDGET_MS = 12;    // max compute per tick, leaving slack so we never fall behind
const MAP_EVERY_MS = 200; // send the contact map 5×/s (it's big; the 3D frame goes every tick)

let cfg = null;          // static settings from 'init'
let exts = [];           // one LoopExtrusion per chain copy
let poly = null;
let running = true;
let speed = 30;          // target extrusion steps per second
let stepsPer1d = 100;    // Brownian steps per extrusion step
let due = 0;             // extrusion steps owed (fractional)
let lastTick = performance.now();
let history = [];        // leg positions after each extrusion step since the last frame (kymograph)
let contacts = null;     // ContactAccumulator
let mapBin = 2;          // monomers per contact-map pixel
let lastMapPost = 0;
let mapDirty = true;     // only resend the map if something changed
let memorySeconds = null; // if set, the 3D-map memory follows the speed: steps = seconds × speed
const perf = { t0: performance.now(), steps1d: 0, busyMs: 0, rate1d: 0, rate3d: 0, load: 0 };

// ------------------------------------------------------------------ messages from the page

self.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init': init(m); break;
    case 'sites': for (const ex of exts) ex.setSites(m.sites); break;
    case 'cohesins': for (const ex of exts) ex.setNumCohesins(m.value); break;
    case 'processivity': for (const ex of exts) ex.setProcessivity(m.value); break;
    case 'capture': for (const ex of exts) ex.setCapture(m.value); break;
    case 'release': for (const ex of exts) ex.release = m.value; break;
    case 'speed': speed = m.value; applyMemory(); break;
    case 'stepsPer1d': stepsPer1d = m.value; break;
    case 'running': running = m.value; break;
    case 'resetCohesins': for (const ex of exts) ex.reset(); break;
    case 'resetPolymer': poly.randomize(); break;
    case 'memory': contacts.setMemory(m.value); break;
    case 'memorySeconds': memorySeconds = m.value; applyMemory(); break;
    case 'resetMap': contacts.reset(); mapDirty = true; break;
    case 'mapBin': mapBin = m.value; mapDirty = true; break;
    default: break;   // messages meant only for the population worker are ignored
  }
};

function applyMemory() {
  if (memorySeconds !== null && contacts) contacts.setMemory(Math.max(10, Math.round(memorySeconds * speed)));
}

function init(m) {
  cfg = m;
  const rng = makeRng(m.seed);
  exts = [];
  for (let c = 0; c < m.nChains; c++) {
    exts.push(new LoopExtrusion({ n: m.n, ...m.extrusion, sites: m.sites, rng }));
  }
  poly = new Polymer({ n: m.n * m.nChains, nChains: m.nChains, params: m.polymer, rng });
  speed = m.speed;
  stepsPer1d = m.stepsPer1d;
  contacts = new ContactAccumulator(m.n, { memory: m.memory, cutoff: m.contactCutoff });
  mapBin = m.mapBin;
  // let the polymer settle a little before the first frame
  poly.step(500);
}

// ------------------------------------------------------------------ simulation loop

/** Cohesin bonds of all chain copies, as one flat Int32Array of bead indices. */
function allBonds() {
  let count = 0;
  for (const ex of exts) for (let k = 0; k < ex.L.length; k++) if (ex.L[k] >= 0) count++;
  const out = new Int32Array(2 * count);
  let b = 0;
  exts.forEach((ex, c) => {
    const offset = c * cfg.n;       // chain c occupies beads c·n … c·n + n − 1
    for (let k = 0; k < ex.L.length; k++) {
      if (ex.L[k] < 0) continue;
      out[b++] = ex.L[k] + offset;
      out[b++] = ex.R[k] + offset;
    }
  });
  return out;
}

function oneStep() {
  for (const ex of exts) ex.step(1);
  poly.setExtraBonds(allBonds());
  poly.step(stepsPer1d);
  contacts.addSample(poly.x, cfg.nChains);   // one contact-map sample per extrusion step
  mapDirty = true;
  const e0 = exts[0];
  if (history.length < 64) {
    history.push({ L: e0.L.slice(), R: e0.R.slice(), Ls: e0.Ls.slice(), Rs: e0.Rs.slice() });
  }
}

function tick() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  if (!poly) return;

  if (running) {
    due += speed * dt;
    const t0 = performance.now();
    while (due >= 1 && performance.now() - t0 < BUDGET_MS) {
      oneStep();
      due -= 1;
      perf.steps1d++;
    }
    // If we couldn't keep up, drop the backlog instead of piling it up forever.
    if (due > 2) due = 2;
    perf.busyMs += performance.now() - t0;
  }

  if (poly.isBroken()) {                // safety net: restart if numbers blew up
    console.warn('polymer blew up, re-randomizing');
    poly.randomize();
  }

  // achieved rates, refreshed once per second
  const span = (now - perf.t0) / 1000;
  if (span >= 1) {
    perf.rate1d = perf.steps1d / span;
    perf.rate3d = perf.rate1d * stepsPer1d;
    perf.load = perf.busyMs / (now - perf.t0);
    perf.t0 = now; perf.steps1d = 0; perf.busyMs = 0;
  }
  postFrame();
  if (mapDirty && now - lastMapPost >= MAP_EVERY_MS) postMap(now);
}

function postMap(now) {
  const map = contacts.binned(mapBin);
  const ps = contacts.scaling();
  self.postMessage({
    type: 'map', bin: mapBin, size: Math.floor(cfg.n / mapBin), map, ps,
    samples: contacts.samples, memory: contacts.memory,
  }, [map.buffer, ps.buffer]);
  lastMapPost = now;
  mapDirty = false;
}

function postFrame() {
  const e0 = exts[0];
  let unloads = 0, extrudedSum = 0;
  for (const ex of exts) { unloads += ex.stats.unloads; extrudedSum += ex.stats.extrudedSum; }
  const positions = poly.x.slice(0, 3 * cfg.n);      // chain 0, for the 3D view
  self.postMessage({
    type: 'frame',
    positions,
    L: e0.L.slice(), R: e0.R.slice(), Ls: e0.Ls.slice(), Rs: e0.Rs.slice(),
    history,
    stats: {
      steps: e0.stats.steps,
      meanExtruded: unloads ? extrudedSum / unloads : NaN,
      processivity: e0.processivity,
      pUnload: e0.pUnload,
      time: poly.time,
    },
    perf: { rate1d: perf.rate1d, rate3d: perf.rate3d, load: perf.load },
  }, [positions.buffer]);           // transfer instead of copy
  history = [];
}

setInterval(tick, TICK_MS);
