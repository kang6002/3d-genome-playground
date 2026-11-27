// Physics-invariant tests, run in the browser by tests.html.
//
// Tiny harness: test(name, fn) registers a test; fn throws on failure.
// All randomness is seeded, so results are reproducible.

import { LoopExtrusion, pUnloadForProcessivity, CAPTURED } from '../js/extrusion.js';
import { makeRng } from '../js/rng.js';
import { Polymer } from '../js/polymer.js';
import { Population, loopDistance, addLoopContacts, scalingOf } from '../js/population.js';
import { PRESETS, PRESET_GROUPS, invert, deleteSites } from '../js/presets.js';
import { upperToFull, binNan, scalingNan, compareMaps, pearson } from '../js/realdata.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const close = (a, b, tol, what) =>
  assert(Math.abs(a - b) <= tol, `${what}: got ${a.toFixed(4)}, expected ${b.toFixed(4)} ± ${tol.toFixed(4)}`);

/** Helper to build a simulation with sensible test defaults. */
function make(o) {
  return new LoopExtrusion({
    n: 200, nCohesins: 1, processivity: 40, capture: 0.5, release: 0.02, sites: [],
    rng: makeRng(o.seed ?? 1), ...o,     // `...o` overrides defaults with whatever o contains
  });
}

const crowdedSites = [
  { pos: 50, orient: '>' }, { pos: 120, orient: '<' }, { pos: 200, orient: '>' }, { pos: 260, orient: '<' },
];

// ------------------------------------------------------------------ crossing / exclusion

test('blocking: legs never cross, never share a site', () => {
  const sim = make({ n: 300, nCohesins: 40, processivity: 80, capture: 0.7, sites: crowdedSites });
  sim.step(200);
  const M = sim.L.length;
  let prevL = Int32Array.from(sim.L), prevR = Int32Array.from(sim.R);
  for (let t = 0; t < 3000; t++) {
    sim.step(1);
    const seen = new Set();
    for (let i = 0; i < M; i++) {
      assert(sim.L[i] < sim.R[i], `own legs out of order at step ${t}`);
      for (const p of [sim.L[i], sim.R[i]]) {
        assert(!seen.has(p), `two legs on site ${p} at step ${t}`);
        seen.add(p);
      }
    }
    // relative order of every pair of non-reloaded legs is unchanged
    const kept = [];
    for (let i = 0; i < M; i++) {
      const dl = sim.L[i] - prevL[i], dr = sim.R[i] - prevR[i];
      if (dl <= 0 && dl >= -1 && dr >= 0 && dr <= 1) kept.push(i);
    }
    const before = [], after = [];
    for (const i of kept) { before.push([prevL[i], i, 'L'], [prevR[i], i, 'R']); after.push([sim.L[i], i, 'L'], [sim.R[i], i, 'R']); }
    const key = (a) => a.sort((x, y) => x[0] - y[0]).map((x) => x[1] + x[2]).join();
    assert(key(before) === key(after), `legs swapped order at step ${t}`);
    prevL = Int32Array.from(sim.L); prevR = Int32Array.from(sim.R);
  }
  const total = sim.occ.reduce((a, b) => a + b, 0);
  assert(total === 2 * M, 'occupancy count is inconsistent');
});

test('legs only step outward, at most one site per step', () => {
  const sim = make({ n: 300, nCohesins: 12, sites: crowdedSites });
  sim.pUnload = 0;                         // no reloading → every change is a real step
  let moved = 0;
  for (let t = 0; t < 400; t++) {
    const L0 = Int32Array.from(sim.L), R0 = Int32Array.from(sim.R);
    sim.step(1);
    for (let i = 0; i < sim.L.length; i++) {
      const dl = sim.L[i] - L0[i], dr = sim.R[i] - R0[i];
      assert(dl === 0 || dl === -1, `left leg moved by ${dl}`);
      assert(dr === 0 || dr === 1, `right leg moved by ${dr}`);
      moved += (dl !== 0) + (dr !== 0);
    }
  }
  assert(moved > 0, 'nothing moved');
});

// ------------------------------------------------------------------ barrier orientation

function single(site, orient, loadLeft, { capture = 1, release = 0, seed = 1, n = 200 } = {}) {
  const sim = make({ n, nCohesins: 1, capture, release, seed, sites: [{ pos: site, orient }] });
  sim.pUnload = 0;
  sim.loadAt(0, loadLeft);
  return sim;
}

test("'>' site stops left-moving legs only", () => {
  let sim = single(100, '>', 150);
  sim.step(300);
  assert(sim.L[0] === 100 && sim.Ls[0] === CAPTURED, `left leg should stop at 100, is at ${sim.L[0]}`);
  assert(sim.R[0] === 199, 'right leg should reach the end');
  sim = single(100, '>', 50);
  sim.step(300);
  assert(sim.R[0] === 199 && sim.L[0] === 0, 'right leg should pass a > site');
});

test("'<' site stops right-moving legs only", () => {
  let sim = single(100, '<', 50);
  sim.step(300);
  assert(sim.R[0] === 100 && sim.Rs[0] === CAPTURED, `right leg should stop at 100, is at ${sim.R[0]}`);
  assert(sim.L[0] === 0, 'left leg should reach the start');
  sim = single(100, '<', 150);
  sim.step(300);
  assert(sim.L[0] === 0 && sim.R[0] === 199, 'left leg should pass a < site');
});

test('capture frequency matches the capture probability', () => {
  const p = 0.3, trials = 3000;
  let stopped = 0;
  for (let k = 0; k < trials; k++) {
    const sim = single(10, '>', 25, { capture: p, seed: k + 1, n: 40 });
    sim.step(30);
    stopped += sim.L[0] === 10;
  }
  close(stopped / trials, p, 4 * Math.sqrt((p * (1 - p)) / trials), 'captured fraction');
});

test('dwell at a site = 1 + 1/release on average', () => {
  const r = 0.1, dwell = [];
  for (let k = 0; k < 800; k++) {
    const sim = single(30, '>', 31, { release: r, seed: k + 1, n: 60 });
    let at = 0;
    for (let t = 0; t < 200; t++) { sim.step(1); at += sim.L[0] === 30; }
    dwell.push(at);
  }
  const mean = dwell.reduce((a, b) => a + b) / dwell.length;
  // 1 frame for the entry step + a geometric number of release attempts (mean 1/r)
  close(mean, 1 + 1 / r, (4 * Math.sqrt(1 - r)) / r / Math.sqrt(dwell.length), 'mean dwell');
});

test('editing sites frees legs held by a removed or flipped site', () => {
  const sim = single(100, '>', 150);
  sim.step(300);
  assert(sim.Ls[0] === CAPTURED, 'setup: leg should be captured');
  sim.setSites([{ pos: 100, orient: '<' }]);       // flip: no longer faces the left leg
  assert(sim.Ls[0] !== CAPTURED, 'flipped site should release the leg');
  sim.step(300);
  assert(sim.L[0] === 0, 'released leg should continue to the end');
});

test('convergent pair anchors a loop, divergent pair (almost) never does', () => {
  const frac = (orients) => {
    const sim = make({
      n: 400, nCohesins: 1, processivity: 300, capture: 0.9, release: 0.003, seed: 3,
      sites: [{ pos: 150, orient: orients[0] }, { pos: 250, orient: orients[1] }],
    });
    sim.step(1000);
    let hit = 0, total = 0;
    for (let t = 0; t < 40000; t++) {
      sim.step(1);
      if (t % 5) continue;
      total++;
      hit += Math.abs(sim.L[0] - 150) <= 3 && Math.abs(sim.R[0] - 250) <= 3;
    }
    return hit / total;
  };
  const conv = frac('><'), div = frac('<>');
  // A divergent pair can't hold a loop, but a loop extruding symmetrically can
  // briefly pass through both sites at once — so compare, don't demand exactly 0.
  assert(conv > 0.02, `convergent anchoring too rare: ${conv}`);
  assert(div < conv / 20, `divergent pair too often looped: ${div} vs convergent ${conv}`);
});

// ------------------------------------------------------------------ processivity

for (const [lam, speed] of [[50, 1], [30, 0.5]]) {
  test(`mean extruded loop = processivity (λ=${lam}, speed=${speed})`, () => {
    // long, sparse lattice without CTCF: collisions and ends are negligible
    const sim = make({ n: 40000, nCohesins: 10, processivity: lam, speed, seed: 7 });
    sim.step(200000);
    const nEv = sim.stats.unloads;
    assert(nEv > 20000, `too few unload events: ${nEv}`);
    close(sim.meanExtruded(), lam, (5 * lam) / Math.sqrt(nEv), 'mean extruded');
  });
}

test('unloading rate matches the lifetime', () => {
  const p = pUnloadForProcessivity(40, 1);
  const sim = make({ n: 40000, nCohesins: 10, processivity: 40, seed: 11 });
  sim.step(100000);
  const expected = 100000 * 10 * p;
  close(sim.stats.unloads, expected, 5 * Math.sqrt(expected), 'unload events');
});

test('changing the number of cohesins keeps the lattice consistent', () => {
  const sim = make({ n: 300, nCohesins: 10, sites: crowdedSites });
  for (const m of [25, 3, 0, 18]) {
    sim.setNumCohesins(m);
    sim.step(100);
    const total = sim.occ.reduce((a, b) => a + b, 0);
    const bound = Array.from(sim.L).filter((l) => l >= 0).length;
    assert(sim.L.length === m, `expected ${m} cohesins`);
    assert(total === 2 * bound, `occupancy ${total} ≠ 2 × ${bound} bound`);
    assert(Math.max(...sim.occ) <= 1, 'two legs on one site');
  }
});

// ------------------------------------------------------------------ 3D polymer

function distance(x, i, j) {
  return Math.hypot(x[3 * j] - x[3 * i], x[3 * j + 1] - x[3 * i + 1], x[3 * j + 2] - x[3 * i + 2]);
}

test('3D: soft repulsion (cell list) matches brute-force O(N²) forces', () => {
  const eps = 3;
  const p = new Polymer({ n: 500, rng: makeRng(1), params: { bondK: 0, smcK: 0, confK: 0, repEps: eps } });
  p.step(200);                       // get a realistic, crowded conformation
  p.computeForces();
  const { x, F, n } = p;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    let fx = 0, fy = 0, fz = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = x[3 * j] - x[3 * i], dy = x[3 * j + 1] - x[3 * i + 1], dz = x[3 * j + 2] - x[3 * i + 2];
      const r = Math.hypot(dx, dy, dz);
      if (r >= 1) continue;
      const f = (-2 * eps * (1 - r)) / r;
      fx += f * dx; fy += f * dy; fz += f * dz;
    }
    maxErr = Math.max(maxErr, Math.abs(fx - F[3 * i]), Math.abs(fy - F[3 * i + 1]), Math.abs(fz - F[3 * i + 2]));
  }
  assert(maxErr < 1e-3, `max force error ${maxErr}`);
});

test('3D: free beads diffuse with MSD = 6·D·t (D = 1)', () => {
  const params = { bondK: 0, smcK: 0, repEps: 0, confK: 0, density: 0.01, dt: 0.01 };
  const p = new Polymer({ n: 3000, nChains: 3000, rng: makeRng(2), params });
  const x0 = p.x.slice();
  const steps = 200;
  p.step(steps);
  let msd = 0;
  for (let k = 0; k < p.x.length; k++) msd += (p.x[k] - x0[k]) ** 2;   // sum over x, y, z
  msd /= p.n;
  close(msd / (6 * steps * params.dt), 1, 0.04, 'MSD / 6Dt');
});

test('3D: bond lengths follow the Boltzmann distribution; no bonds across chain ends', () => {
  const k = 20;
  const params = { bondK: k, repEps: 0, confK: 0, density: 0.001, dt: 0.002 };
  const p = new Polymer({ n: 2000, nChains: 1000, rng: makeRng(3), params });   // 1000 dimers
  p.step(2000);
  let sum = 0, count = 0;
  for (let s = 0; s < 100; s++) {
    p.step(50);
    for (let d = 0; d < 1000; d++) { sum += (distance(p.x, 2 * d, 2 * d + 1) - 1) ** 2; count++; }
  }
  // expected <(r−1)²> for p(r) ∝ r² exp(−k(r−1)²/2), by numerical integration
  let Z = 0, M = 0;
  for (let r = 0.0005; r < 3; r += 0.001) {
    const w = r * r * Math.exp((-k * (r - 1) ** 2) / 2);
    Z += w; M += (r - 1) ** 2 * w;
  }
  close(sum / count / (M / Z), 1, 0.05, '<(r-1)²> / expected');
  let apart = 0;
  for (let d = 0; d < 999; d++) apart += distance(p.x, 2 * d + 1, 2 * d + 2);
  assert(apart / 999 > 5, 'beads of different chains should not be bonded');
});

test('3D: cohesin springs hold their two legs together', () => {
  const p = new Polymer({ n: 200, rng: makeRng(4) });
  p.setExtraBonds([[20, 80], [100, 180]]);
  p.step(3000);
  let d = 0;
  for (let s = 0; s < 50; s++) {
    p.step(20);
    d += (distance(p.x, 20, 80) + distance(p.x, 100, 180)) / 2;
  }
  assert(d / 50 < 1.0, `mean leg distance ${(d / 50).toFixed(2)}σ, expected < 1σ`);
});

test('3D: coupled extrusion run stays finite and inside the confinement', () => {
  const rng = makeRng(5);
  const ext = new LoopExtrusion({ n: 400, nCohesins: 20, processivity: 60, capture: 0.5, release: 0.03, sites: crowdedSites.map((s) => ({ ...s, pos: s.pos % 400 })), rng });
  const p = new Polymer({ n: 400, rng });
  for (let t = 0; t < 300; t++) { ext.step(1); p.setExtraBonds(ext.bonds()); p.step(50); }
  assert(!p.isBroken(), 'coordinates became NaN/Infinity');
  let outside = 0;
  for (let i = 0; i < p.n; i++) outside += Math.hypot(p.x[3 * i], p.x[3 * i + 1], p.x[3 * i + 2]) > p.R + 1;
  assert(outside / p.n < 0.02, `${outside} beads far outside the sphere`);
});

// ------------------------------------------------------------------ population map

function partnerArray(n, loops) {
  const p = new Int32Array(n).fill(-1);
  for (const [l, r] of loops) { p[l] = r; p[r] = l; }
  return p;
}

test('population: loop distance = genomic distance without loops', () => {
  const p = partnerArray(100, []);
  for (const [i, j] of [[0, 99], [10, 11], [40, 70]]) {
    assert(loopDistance(100, p, i, j) === j - i, `d(${i},${j}) should be ${j - i}`);
  }
});

test('population: a loop is a shortcut (single and nested loops)', () => {
  const single = partnerArray(100, [[20, 60]]);
  const cases = [
    [20, 60, 1],    // the two legs are bridged
    [19, 61, 3],    // one step to each leg + the bridge
    [25, 55, 11],   // 5 + 1 + 5 instead of 30
    [35, 45, 10],   // close along the fiber: no shortcut needed
  ];
  for (const [i, j, d] of cases) {
    const got = loopDistance(100, single, i, j);
    assert(got === d, `single loop: d(${i},${j}) = ${got}, expected ${d}`);
  }
  const nested = partnerArray(100, [[20, 60], [30, 50]]);
  for (const [i, j, d] of [[31, 49, 3], [25, 55, 11], [10, 70, 21]]) {
    const got = loopDistance(100, nested, i, j);
    assert(got === d, `nested loops: d(${i},${j}) = ${got}, expected ${d}`);
  }
});

test('population: fast all-pairs search agrees with single-pair search', () => {
  const n = 80, rng = makeRng(9);
  const loops = [[5, 30], [8, 20], [40, 70], [45, 50], [72, 79]];
  const partner = partnerArray(n, loops);
  const pow = new Float64Array(n + 1);
  for (let d = 1; d <= n; d++) pow[d] = d ** -1.5;
  const acc = new Float64Array(n * n);
  addLoopContacts(n, partner, pow, acc, new Int32Array(n), new Int32Array(n));
  for (let k = 0; k < 300; k++) {
    const i = Math.floor(rng() * n), j = Math.floor(rng() * n);
    if (i >= j) continue;
    close(acc[i * n + j], loopDistance(n, partner, i, j) ** -1.5, 1e-12, `P(${i},${j})`);
  }
});

test('population: without cohesins, P(s) = s^-1.5 exactly; map symmetric with unit diagonal', () => {
  const pop = new Population({ n: 60, replicas: 5, extrusion: { nCohesins: 0, processivity: 20, capture: 0.5, release: 0.01 }, sites: [], rng: makeRng(1) });
  const m = pop.contactMap();
  const P = scalingOf(m, 60);
  for (const s of [1, 5, 30, 59]) close(P[s], s ** -1.5, 1e-6, `P(${s})`);
  for (let i = 0; i < 60; i++) {
    assert(m[i * 60 + i] === 1, 'diagonal should be 1');
    for (let j = 0; j < 60; j++) assert(m[i * 60 + j] === m[j * 60 + i], 'map not symmetric');
  }
});

/** Population with strong CTCF; returns the map's value at a site pair relative to its neighbours. */
function dotStrength(orients, n = 200, a = 30, b = 90) {
  const sites = [{ pos: a, orient: orients[0] }, { pos: b, orient: orients[1] }];
  const pop = new Population({ n, replicas: 100, extrusion: { nCohesins: 7, processivity: 40, capture: 0.9, release: 0.005 }, sites, rng: makeRng(2) });
  pop.step(400);
  const m = pop.contactMap();
  return m[a * n + b] / ((m[(a - 5) * n + b + 5] + m[(a + 5) * n + b - 5]) / 2);
}

test('population: convergent CTCF pair makes a dot, divergent does not', () => {
  const conv = dotStrength('><'), div = dotStrength('<>');
  assert(conv > 3, `convergent dot too weak: ${conv.toFixed(2)}`);
  assert(div < 1.5, `divergent pair should not make a dot: ${div.toFixed(2)}`);
});

test('population: deleting a boundary weakens it within 20 extrusion steps', () => {
  const n = 200;
  const full = [{ pos: 30, orient: '>' }, { pos: 90, orient: '<' }, { pos: 100, orient: '>' }, { pos: 170, orient: '<' }];
  const pop = new Population({ n, replicas: 200, extrusion: { nCohesins: 7, processivity: 40, capture: 0.9, release: 0.005 }, sites: full, rng: makeRng(3) });
  // boundary score: mean obs/exp across positions inside the domains / across the boundary (95)
  const score = () => {
    const m = pop.contactMap(), P = scalingOf(m, n);
    const across = (x) => {
      let s = 0, c = 0;
      for (let d = 10; d <= 40; d++) for (let i = x - d + 1; i < x; i++) { s += m[i * n + i + d] / P[d]; c++; }
      return s / c;
    };
    return (across(60) + across(135)) / 2 / across(95);
  };
  pop.step(400);
  const before = score();
  pop.setSites([full[0], full[3]]);
  pop.step(20);
  const after = score();
  assert(before > 1.25, `boundary should be visible before deletion: ${before.toFixed(2)}`);
  assert(after < before - 0.15, `boundary should weaken: ${before.toFixed(2)} → ${after.toFixed(2)}`);
});

// ------------------------------------------------------------------ presets

test('presets: invert() mirrors positions inside the segment and flips CTCF motifs', () => {
  const base = {
    sites: [{ kb: 100, orient: '>' }, { kb: 400, orient: '<' }, { kb: 450, orient: '>' }],
    features: [{ kb: 500, type: 'enhancer', label: 'E' }, { kb: 900, type: 'gene', label: 'G' }],
    readout: [{ a: 500, b: 900, label: 'E-G' }],
    viewpoint: 500,
  };
  const inv = invert(base, 380, 620);
  const sites = inv.sites.map((s) => s.kb + s.orient).join(' ');
  assert(sites === '100> 600> 550<', `sites after inversion: ${sites}`);
  assert(inv.features[0].kb === 500 && inv.features[1].kb === 900, 'midpoint stays put, outside unchanged');
  assert(inv.viewpoint === 500, 'viewpoint mirrored like the features');
  const twice = invert(inv, 380, 620);
  assert(JSON.stringify(twice.sites) === JSON.stringify(base.sites), 'inverting twice restores the original');
});

test('presets: deleteSites() removes exactly the sites inside the segment', () => {
  const p = deleteSites(PRESETS['limb-wt'], 380, 470);
  assert(p.sites.map((s) => s.kb).join() === '100,850', `got ${p.sites.map((s) => s.kb)}`);
});

test('presets: every preset is complete and fits the 1 Mb fiber', () => {
  const ids = new Set();
  for (const g of PRESET_GROUPS) for (const p of g.presets) {
    assert(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
    assert(Array.isArray(p.sites), `${p.id}: sites not resolved`);
    for (const s of p.sites) assert(s.kb >= 0 && s.kb < 1000 && (s.orient === '>' || s.orient === '<'), `${p.id}: bad site`);
    for (const f of p.features) assert(f.kb >= 0 && f.kb < 1000, `${p.id}: feature outside fiber`);
    assert(p.name && p.description && p.params, `${p.id}: missing name/description/params`);
  }
});

test('presets: limb deletion and inversion raise enhancer ↔ Gene A contact (population model)', () => {
  const n = 200, kb = 5, mon = (x) => Math.round(x / kb);
  const contact = (p) => {
    const q = p.params;
    const pop = new Population({
      n, replicas: 200, rng: makeRng(1),
      extrusion: { nCohesins: q.cohesins, processivity: q.processivityKb / kb, capture: q.capture, release: q.release },
      sites: p.sites.map((s) => ({ pos: mon(s.kb), orient: s.orient })),
    });
    pop.step(300);
    const m = pop.contactMap();
    return p.readout.map((r) => m[mon(r.a) * n + mon(r.b)]);
  };
  const [wtA, wtB] = contact(PRESETS['limb-wt']);
  const [delA] = contact(PRESETS['limb-del']);
  const [invA, invB] = contact(PRESETS['limb-inv']);
  assert(delA > 1.2 * wtA, `deletion: E↔A ${(delA / wtA).toFixed(2)}× WT, expected > 1.2×`);
  assert(invA > 1.4 * wtA, `inversion: E↔A ${(invA / wtA).toFixed(2)}× WT, expected > 1.4×`);
  assert(invB < 0.75 * wtB, `inversion: E↔B ${(invB / wtB).toFixed(2)}× WT, expected < 0.75×`);
});

// ------------------------------------------------------------------ real data helpers

test('real data: upper triangle → full symmetric matrix, null → NaN', () => {
  // 3×3: upper = [m00, m01, m02, m11, m12, m22]
  const m = upperToFull([1, 2, null, 4, 5, 6], 3);
  const expected = [1, 2, NaN, 2, 4, 5, NaN, 5, 6];
  expected.forEach((v, k) => assert(Number.isNaN(v) ? Number.isNaN(m[k]) : m[k] === v, `entry ${k}: ${m[k]} ≠ ${v}`));
});

test('real data: NaN-aware binning and P(s) skip masked pixels', () => {
  const m = upperToFull([1, 2, 3, 4, 5, NaN, 7, 8, 9, 10].map((v) => (Number.isNaN(v) ? null : v)), 4);
  const b = binNan(m, 4, 2);
  // upper = m00 m01 m02 m03 | m11 m12 m13 | m22 m23 | m33  →  the NaN is m12
  close(b[1], (3 + 4 + 7) / 3, 1e-6, 'block (rows 0–1 × cols 2–3) = mean of m02, m03, m13 without m12');
  const P = scalingNan(m, 4);
  close(P[1], (2 + 9) / 2, 1e-6, 'P(1) = mean of m01, m23, skipping the NaN m12');
  close(P[2], (3 + 7) / 2, 1e-6, 'P(2) = mean of m02, m13');
});

test('real data: map similarity is 1 for identical patterns and ~0 for unrelated ones', () => {
  const pop = new Population({ n: 100, replicas: 50, extrusion: { nCohesins: 5, processivity: 20, capture: 0.9, release: 0.005 },
    sites: [{ pos: 20, orient: '>' }, { pos: 60, orient: '<' }], rng: makeRng(4) });
  pop.step(300);
  const a = pop.contactMap();
  close(compareMaps(a, a, 100, 2, 50), 1, 1e-6, 'r(self)');
  // same decay but random pattern → near zero correlation
  const rng = makeRng(5), noise = new Float32Array(a.length);
  for (let i = 0; i < 100; i++) for (let j = i; j < 100; j++) noise[i * 100 + j] = noise[j * 100 + i] = (j - i + 1) ** -1.5 * (0.5 + rng());
  const r = compareMaps(a, noise, 100, 2, 50);
  assert(Math.abs(r) < 0.15, `unrelated maps should give r ≈ 0, got ${r.toFixed(3)}`);
  close(pearson([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]), 1, 1e-12, 'pearson of a line');
});

// ------------------------------------------------------------------ runner

export async function runAll(log) {
  let passed = 0;
  for (const { name, fn } of tests) {
    const t0 = performance.now();
    try {
      await fn();
      passed++;
      log(name, true, `${(performance.now() - t0).toFixed(0)} ms`);
    } catch (err) {
      log(name, false, err.message);
    }
    // yield to the browser so results appear one by one instead of all at the end
    await new Promise((r) => setTimeout(r, 0));
  }
  return { passed, total: tests.length };
}
