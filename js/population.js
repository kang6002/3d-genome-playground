// Population contact map from many independent 1D extrusion replicas ("cells").
//
// Idea: treat the fiber as an ideal (Gaussian) chain. For an ideal chain, the contact
// probability of two monomers a genomic distance s apart falls as P ∝ s^(−3/2).
// A cohesin bridges its two legs, so it acts like a shortcut: the effective distance
// s_eff(i, j) is the length of the shortest path between i and j when you may walk
// along the fiber (1 per monomer) or jump across a cohesin from one leg to the other
// (also 1). Then
//
//     P_cell(i, j) = s_eff(i, j)^(−1.5)
//
// and the population map is the average over all replicas. This gives TADs (loops
// stay inside CTCF-bounded domains, so s_eff is short inside, long across) and dots
// (a loop held at a convergent pair makes s_eff = 1 between the two sites).
//
// It is an approximation. A true Gaussian chain with loops follows "effective
// resistance" rather than shortest path, and real chromatin isn't ideal. But it is
// fast and noise-free enough to respond within a second.

import { LoopExtrusion } from './extrusion.js';

export const CONTACT_EXPONENT = 1.5;

/**
 * Shortest-path distances from every monomer to every other, for one loop configuration.
 * Adds P = s_eff^(−α) for all pairs i < j into `acc` (an n×n Float64Array, upper triangle).
 *
 * @param {Int32Array} partner  partner[k] = monomer bridged to k by a cohesin, or −1
 * @param {Float64Array} pow    lookup table pow[d] = d^(−α)
 * @param {Int32Array} dist, queue   scratch arrays of length n
 */
export function addLoopContacts(n, partner, pow, acc, dist, queue) {
  for (let s = 0; s < n - 1; s++) {
    // Breadth-first search (BFS) from s. Every edge has length 1, so BFS visits monomers
    // in order of increasing distance. Each monomer has at most 3 neighbours: left,
    // right, and its cohesin partner.
    dist.fill(-1);
    dist[s] = 0;
    let head = 0, tail = 0;
    queue[tail++] = s;
    while (head < tail) {
      const k = queue[head++];
      const d = dist[k] + 1;
      const p = partner[k];
      if (k > 0 && dist[k - 1] < 0) { dist[k - 1] = d; queue[tail++] = k - 1; }
      if (k < n - 1 && dist[k + 1] < 0) { dist[k + 1] = d; queue[tail++] = k + 1; }
      if (p >= 0 && dist[p] < 0) { dist[p] = d; queue[tail++] = p; }
    }
    const row = s * n;
    for (let t = s + 1; t < n; t++) acc[row + t] += pow[dist[t]];
  }
}

/** Shortest-path distance between i and j (for tests and explanations). */
export function loopDistance(n, partner, i, j) {
  const dist = new Int32Array(n).fill(-1), queue = new Int32Array(n);
  dist[i] = 0;
  let head = 0, tail = 0;
  queue[tail++] = i;
  while (head < tail) {
    const k = queue[head++];
    for (const nb of [k - 1, k + 1, partner[k]]) {
      if (nb >= 0 && nb < n && dist[nb] < 0) { dist[nb] = dist[k] + 1; queue[tail++] = nb; }
    }
  }
  return dist[j];
}

export class Population {
  /**
   * @param {object} o
   * @param {number} o.n          monomers per replica
   * @param {number} o.replicas   number of independent cells
   * @param {object} o.extrusion  {nCohesins, processivity, capture, release}
   * @param {Array}  o.sites      CTCF sites
   * @param {function} o.rng
   */
  constructor({ n, replicas, extrusion, sites, rng }) {
    this.n = n;
    this.rng = rng;
    this.params = { ...extrusion };
    this.sites = sites;
    this.cells = [];
    this.setReplicas(replicas);
    // lookup table: pow[d] = d^(−1.5) for d ≥ 1; pow[0] unused (i ≠ j always)
    this.pow = new Float64Array(n + 1);
    for (let d = 1; d <= n; d++) this.pow[d] = d ** -CONTACT_EXPONENT;
    this.partner = new Int32Array(n);
    this.dist = new Int32Array(n);
    this.queue = new Int32Array(n);
    this.acc = new Float64Array(n * n);
  }

  setReplicas(m) {
    while (this.cells.length < m) {
      const cell = new LoopExtrusion({ n: this.n, ...this.params, sites: this.sites, rng: this.rng });
      cell.step(200);                       // start new cells near steady state
      this.cells.push(cell);
    }
    this.cells.length = m;                  // JS: shrinking .length drops the extra items
  }

  // parameter setters apply to every cell
  setSites(sites) { this.sites = sites; for (const c of this.cells) c.setSites(sites); }
  setNumCohesins(v) { this.params.nCohesins = v; for (const c of this.cells) c.setNumCohesins(v); }
  setProcessivity(v) { this.params.processivity = v; for (const c of this.cells) c.setProcessivity(v); }
  setCapture(v) { this.params.capture = v; for (const c of this.cells) c.setCapture(v); }
  setRelease(v) { this.params.release = v; for (const c of this.cells) c.release = v; }
  reset() { for (const c of this.cells) c.reset(); }

  step(k = 1) { for (const c of this.cells) c.step(k); }

  /**
   * Population-average contact probability right now, as a full symmetric n×n
   * Float32Array with 1 on the diagonal.
   */
  contactMap() {
    const { n, acc, partner, pow, dist, queue } = this;
    acc.fill(0);
    for (const cell of this.cells) {
      partner.fill(-1);
      for (let k = 0; k < cell.L.length; k++) {
        if (cell.L[k] < 0) continue;
        partner[cell.L[k]] = cell.R[k];
        partner[cell.R[k]] = cell.L[k];
      }
      addLoopContacts(n, partner, pow, acc, dist, queue);
    }
    const out = new Float32Array(n * n);
    const inv = 1 / Math.max(1, this.cells.length);
    for (let i = 0; i < n; i++) {
      out[i * n + i] = 1;
      for (let j = i + 1; j < n; j++) {
        const v = acc[i * n + j] * inv;
        out[i * n + j] = v;
        out[j * n + i] = v;
      }
    }
    return out;
  }
}

/** Sum-pool a full symmetric n×n map into B×B blocks of `bin` monomers (block mean). */
export function binMap(full, n, bin) {
  if (bin === 1) return full;
  const B = Math.floor(n / bin);
  const out = new Float32Array(B * B);
  for (let a = 0; a < B; a++) {
    for (let b = 0; b < B; b++) {
      let sum = 0;
      for (let i = a * bin; i < (a + 1) * bin; i++)
        for (let j = b * bin; j < (b + 1) * bin; j++) sum += full[i * n + j];
      out[a * B + b] = sum / (bin * bin);
    }
  }
  return out;
}

/** P(s) of a full symmetric map: mean of each diagonal, index = s. */
export function scalingOf(full, n) {
  const P = new Float32Array(n);
  for (let d = 1; d < n; d++) {
    let sum = 0;
    for (let i = 0; i + d < n; i++) sum += full[i * n + i + d];
    P[d] = sum / (n - d);
  }
  return P;
}
