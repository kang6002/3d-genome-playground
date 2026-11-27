// Time-decaying contact map (runs inside the worker).
//
// Each sample, every pair of beads closer than `cutoff` counts as a contact. We keep an
// exponential moving average (EMA) of contacts, so old history fades and the map
// follows your edits:
//
//     E ← (1 − w)·E + w·C          w = 1 / memory    (C = 1 for a contact, else 0)
//
// After k samples, a contact from k samples ago has weight (1 − w)^k ≈ e^(−k/memory).
//
// Trick to make this cheap: decaying all N² entries every sample would be slow. Instead
// we store S and a global scale s with E = s·S. Decay is just s ← s(1 − w), and a
// contact adds w/s to S. Only the contacting pairs are touched. When s gets tiny we fold
// it back into S (renormalize) to stay within floating-point range.
//
// Early on, E is biased low (few samples yet), so we also track W, the EMA of the
// constant 1, and report E / W = the weighted mean contact probability.

export class ContactAccumulator {
  constructor(n, { memory = 400, cutoff = 2 } = {}) {
    this.n = n;
    this.cutoff = cutoff;
    this.S = new Float64Array(n * n);   // only the upper triangle (i < j) is used
    this.setMemory(memory);
    this.reset();
  }

  setMemory(samples) {
    this.memory = samples;
    this.w = 1 / samples;
  }

  reset() {
    this.S.fill(0);
    this.s = 1;
    this.W = 0;          // EMA of 1 (bias correction)
    this.samples = 0;
  }

  /**
   * Add one sample from all chains. `x` holds nChains·n beads (flat xyz).
   * Each chain is one conformation; together they count as one time step.
   */
  addSample(x, nChains) {
    const { n, S } = this;
    const decay = 1 - this.w;
    this.s *= decay;
    this.W = this.W * decay + this.w;
    const inc = this.w / this.s / nChains;
    const cut2 = this.cutoff * this.cutoff;

    for (let c = 0; c < nChains; c++) {
      const o = 3 * c * n;     // offset of chain c in x
      for (let i = 0; i < n; i++) {
        const xi = x[o + 3 * i], yi = x[o + 3 * i + 1], zi = x[o + 3 * i + 2];
        const row = i * n;
        for (let j = i + 1; j < n; j++) {
          const dx = x[o + 3 * j] - xi, dy = x[o + 3 * j + 1] - yi, dz = x[o + 3 * j + 2] - zi;
          if (dx * dx + dy * dy + dz * dz < cut2) S[row + j] += inc;
        }
      }
    }
    this.samples++;
    if (this.s < 1e-6) this._renormalize();
  }

  _renormalize() {
    const { S, s } = this;
    for (let k = 0; k < S.length; k++) S[k] *= s;
    this.s = 1;
  }

  /** Contact probability of beads i < j. */
  prob(i, j) {
    return this.W > 0 ? (this.s * this.S[i * this.n + j]) / this.W : 0;
  }

  /**
   * Map binned to `bin` monomers per pixel: a B×B Float32Array (B = floor(n/bin)) with the
   * mean contact probability per block, symmetric. The diagonal blocks only use i < j.
   */
  binned(bin) {
    const { n, S } = this;
    const B = Math.floor(n / bin);
    const out = new Float32Array(B * B);
    const norm = this.W > 0 ? this.s / this.W : 0;
    for (let a = 0; a < B; a++) {
      for (let b = a; b < B; b++) {
        let sum = 0, cnt = 0;
        for (let i = a * bin; i < (a + 1) * bin; i++) {
          for (let j = Math.max(b * bin, i + 1); j < (b + 1) * bin; j++) {
            sum += S[i * n + j];
            cnt++;
          }
        }
        const v = cnt ? (sum / cnt) * norm : 0;
        out[a * B + b] = v;
        out[b * B + a] = v;
      }
    }
    return out;
  }

  /** P(s): mean contact probability at genomic separation s = 1 … n−1 (index s). */
  scaling() {
    const { n, S } = this;
    const P = new Float32Array(n);
    const norm = this.W > 0 ? this.s / this.W : 0;
    for (let d = 1; d < n; d++) {
      let sum = 0;
      for (let i = 0; i + d < n; i++) sum += S[i * n + i + d];
      P[d] = (sum / (n - d)) * norm;
    }
    return P;
  }
}
