// 1D loop extrusion on a lattice (Fudenberg et al. 2016, Cell Reports, style).
//
// The fiber is a row of N monomers (sites 0 … N-1). Each cohesin has a left and
// a right leg sitting on sites. Every simulation step, for each cohesin in random order:
//
//   1. With probability pUnload it falls off and immediately reloads at a random
//      free pair of neighbouring sites (i, i+1). So the number of cohesins is constant.
//   2. Otherwise each leg:
//      - if captured by CTCF: is released with probability `release` (this uses up its step)
//      - else steps outward (left leg ←, right leg →) with probability `speed`, unless the
//        target site is off the fiber or already holds any other leg (legs can't pass).
//      - when a leg ENTERS a CTCF site whose motif faces it, it is captured with
//        probability `capture`. Facing = convergent rule:
//            '>' (forward)  stops LEFT-moving legs     >  ……  <   ← a loop anchored here
//            '<' (reverse)  stops RIGHT-moving legs
//        The roll happens once per entry, so a released leg moves on.
//
// Processivity λ = mean loop size an unobstructed cohesin extrudes before unloading.
// The unload test happens before moving, so the number of moving steps K is geometric
// with mean (1-p)/p, and each leg advances with probability v per step:
//      E[extruded] = 2 v (1-p) / p   ⇒   p = 2v / (λ + 2v)

export const FREE = 0;
export const CAPTURED = 1;

export function pUnloadForProcessivity(lambda, speed = 1) {
  return (2 * speed) / (lambda + 2 * speed);
}

export class LoopExtrusion {
  /**
   * @param {object} o
   * @param {number} o.n            number of monomers
   * @param {number} o.nCohesins    number of cohesins
   * @param {number} o.processivity λ in monomers
   * @param {number} [o.speed=1]    per-leg step probability per step
   * @param {number} o.capture      CTCF capture probability
   * @param {number} o.release      CTCF release probability per step
   * @param {Array}  [o.sites=[]]   [{pos, orient: '>' | '<'}]
   * @param {function} o.rng        random function returning [0, 1)
   */
  constructor({ n, nCohesins, processivity, speed = 1, capture, release, sites = [], rng }) {
    this.n = n;
    this.rng = rng;
    this.speed = speed;
    this.capture = capture;
    this.release = release;
    this.setProcessivity(processivity);

    // Typed arrays: fixed-size, fixed-type arrays (like numpy arrays). Much faster
    // than normal JS arrays for numbers, and they start filled with zeros.
    this.occ = new Int16Array(n);          // number of legs on each site
    this.capLeft = new Float32Array(n);    // capture prob. for a left-moving leg entering site
    this.capRight = new Float32Array(n);   // … for a right-moving leg

    this.L = new Int32Array(0);            // left leg position per cohesin (-1 = unbound)
    this.R = new Int32Array(0);
    this.Ls = new Uint8Array(0);           // left leg state (FREE / CAPTURED)
    this.Rs = new Uint8Array(0);
    this.order = new Int32Array(0);        // scratch array for the random processing order

    this.stats = { unloads: 0, extrudedSum: 0, captures: 0, steps: 0 };
    this.setSites(sites);
    this.setNumCohesins(nCohesins);
  }

  // ------------------------------------------------------------------ parameters

  setProcessivity(lambda) {
    this.processivity = lambda;
    this.pUnload = pUnloadForProcessivity(lambda, this.speed);
  }

  /** Replace all CTCF sites. Legs held by a site that no longer faces them are freed. */
  setSites(sites) {
    this.sites = sites.map((s) => ({ ...s }));   // copy, so outside edits don't leak in
    this.capLeft.fill(0);
    this.capRight.fill(0);
    for (const s of this.sites) {
      const c = s.capture ?? this.capture;       // `??` = "use right side if left is null/undefined"
      if (s.orient === '>') this.capLeft[s.pos] = c;
      else this.capRight[s.pos] = c;
    }
    for (let i = 0; i < this.L.length; i++) {
      if (this.Ls[i] === CAPTURED && this.capLeft[this.L[i]] === 0) this.Ls[i] = FREE;
      if (this.Rs[i] === CAPTURED && this.capRight[this.R[i]] === 0) this.Rs[i] = FREE;
    }
  }

  setCapture(p) {
    this.capture = p;
    this.setSites(this.sites);
  }

  /** Grow or shrink the number of cohesins, keeping the existing ones in place. */
  setNumCohesins(m) {
    const old = this.L.length;
    for (let i = m; i < old; i++) this._unbind(i);   // drop extra cohesins
    const grow = (Arr, src, fill) => {
      const a = new Arr(m).fill(fill);
      a.set(src.subarray(0, Math.min(m, old)));
      return a;
    };
    this.L = grow(Int32Array, this.L, -1);
    this.R = grow(Int32Array, this.R, -1);
    this.Ls = grow(Uint8Array, this.Ls, FREE);
    this.Rs = grow(Uint8Array, this.Rs, FREE);
    this.order = Int32Array.from({ length: m }, (_, i) => i);
    for (let i = old; i < m; i++) this._place(i);
  }

  /** Unload everything and reload at random positions. */
  reset() {
    for (let i = 0; i < this.L.length; i++) {
      this._unbind(i);
      this._place(i);
    }
    this.stats = { unloads: 0, extrudedSum: 0, captures: 0, steps: 0 };
  }

  /** Put cohesin i at (left, left+1). Used by tests. */
  loadAt(i, left) {
    this._unbind(i);
    if (this.occ[left] || this.occ[left + 1]) throw new Error('sites occupied');
    this._bind(i, left);
  }

  // ------------------------------------------------------------------ dynamics

  step(nSteps = 1) {
    const { L, R, Ls, Rs, occ, capLeft, capRight, order, rng, n } = this;
    const m = L.length;
    for (let t = 0; t < nSteps; t++) {
      // Fisher–Yates shuffle so no cohesin always gets to move first
      for (let k = m - 1; k > 0; k--) {
        const j = Math.floor(rng() * (k + 1));
        const tmp = order[k]; order[k] = order[j]; order[j] = tmp;
      }
      for (let k = 0; k < m; k++) {
        const i = order[k];
        if (L[i] < 0) { this._place(i); continue; }           // waiting for a free spot
        if (rng() < this.pUnload) {
          this.stats.unloads++;
          this.stats.extrudedSum += R[i] - L[i] - 1;
          this._unbind(i);
          this._place(i);
          continue;
        }
        // ---- left leg
        if (Ls[i] === CAPTURED) {
          if (rng() < this.release) Ls[i] = FREE;
        } else if (rng() < this.speed) {
          const nl = L[i] - 1;
          if (nl >= 0 && occ[nl] === 0) {
            occ[L[i]]--; L[i] = nl; occ[nl]++;
            if (capLeft[nl] > 0 && rng() < capLeft[nl]) { Ls[i] = CAPTURED; this.stats.captures++; }
          }
        }
        // ---- right leg
        if (Rs[i] === CAPTURED) {
          if (rng() < this.release) Rs[i] = FREE;
        } else if (rng() < this.speed) {
          const nr = R[i] + 1;
          if (nr < n && occ[nr] === 0) {
            occ[R[i]]--; R[i] = nr; occ[nr]++;
            if (capRight[nr] > 0 && rng() < capRight[nr]) { Rs[i] = CAPTURED; this.stats.captures++; }
          }
        }
      }
      this.stats.steps++;
    }
  }

  // ------------------------------------------------------------------ readouts

  /** Mean loop size extruded at unloading (≈ processivity when unobstructed). */
  meanExtruded() {
    return this.stats.unloads ? this.stats.extrudedSum / this.stats.unloads : NaN;
  }

  /** [[left, right], …] for bound cohesins — these become springs in 3D. */
  bonds() {
    const out = [];
    for (let i = 0; i < this.L.length; i++) if (this.L[i] >= 0) out.push([this.L[i], this.R[i]]);
    return out;
  }

  // ------------------------------------------------------------------ internals
  // (a leading underscore is only a naming convention for "private" in JS)

  _bind(i, left) {
    this.L[i] = left; this.R[i] = left + 1;
    this.Ls[i] = FREE; this.Rs[i] = FREE;
    this.occ[left]++; this.occ[left + 1]++;
  }

  _unbind(i) {
    if (this.L[i] >= 0) { this.occ[this.L[i]]--; this.occ[this.R[i]]--; }
    this.L[i] = -1; this.R[i] = -1;
  }

  /** Load at a random free pair. If none found quickly, stay unbound and retry next step. */
  _place(i) {
    for (let tries = 0; tries < 50; tries++) {
      const s = Math.floor(this.rng() * (this.n - 1));
      if (this.occ[s] === 0 && this.occ[s + 1] === 0) { this._bind(i, s); return true; }
    }
    return false;
  }
}
