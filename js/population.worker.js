// Web Worker for the population contact map: many 1D replicas + Gaussian-chain contacts.
//
// Runs independently of the 3D worker, at its own (faster) pace, so the map reacts
// to edits within a fraction of a second. It receives the same parameter messages
// as the 3D worker, and sends {type: 'map', source: 'population', …} to the page.

import { Population, binMap, scalingOf } from './population.js';
import { makeRng } from './rng.js';

const TICK_MS = 16;
const STEPS_PER_SECOND = 100;   // extrusion steps per second for every replica
const MAP_EVERY_MS = 66;        // recompute + send the map ~15×/s

let pop = null;
let n = 0;
let running = true;
let mapBin = 1;
let memorySeconds = 0.5;        // time constant of the smoothing between map updates
let smooth = null;              // smoothed full map (EMA over updates)
let due = 0;
let lastTick = performance.now();
let lastMap = 0;

self.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      n = m.n;
      mapBin = m.mapBin;
      memorySeconds = m.memorySeconds;
      pop = new Population({ n, replicas: m.replicas, extrusion: m.extrusion, sites: m.sites, rng: makeRng(m.seed) });
      break;
    case 'sites': pop.setSites(m.sites); break;
    case 'cohesins': pop.setNumCohesins(m.value); break;
    case 'processivity': pop.setProcessivity(m.value); break;
    case 'capture': pop.setCapture(m.value); break;
    case 'release': pop.setRelease(m.value); break;
    case 'replicas': pop.setReplicas(m.value); break;
    case 'running': running = m.value; break;
    case 'resetCohesins': pop.reset(); break;
    case 'resetMap': smooth = null; break;
    case 'memorySeconds': memorySeconds = m.value; break;
    case 'mapBin': mapBin = m.value; postMap(); break;
    default: break;          // messages meant only for the 3D worker (speed, …) are ignored
  }
};

function tick() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  if (!pop || !running) return;

  due += STEPS_PER_SECOND * dt;
  const k = Math.floor(due);
  if (k > 0) { pop.step(k); due -= k; }

  if (now - lastMap >= MAP_EVERY_MS) {
    const fresh = pop.contactMap();
    // Exponential smoothing over map updates: weight w per update, so that the
    // memory is about `memorySeconds`. A memory of 0 shows the raw snapshot.
    const w = memorySeconds > 0 ? Math.min(1, (now - lastMap) / 1000 / memorySeconds) : 1;
    if (!smooth) smooth = fresh;
    else for (let i = 0; i < smooth.length; i++) smooth[i] += w * (fresh[i] - smooth[i]);
    lastMap = now;
    postMap();
  }
}

function postMap() {
  if (!smooth) return;
  const map = binMap(smooth, n, mapBin);
  self.postMessage({
    type: 'map', source: 'population', bin: mapBin, size: Math.floor(n / mapBin),
    map: map === smooth ? map.slice() : map,     // never transfer our working copy
    ps: scalingOf(smooth, n),
    replicas: pop.cells.length,
  });
}

setInterval(tick, TICK_MS);
