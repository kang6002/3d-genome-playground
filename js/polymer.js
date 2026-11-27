// 3D bead-spring polymer with Brownian dynamics, in plain JS on Float32Arrays.
//
// Units: bead diameter σ = 1, thermal energy kT = 1, friction γ = 1. Time is then in
// units of τ0 = γσ²/kT (roughly the time a bead takes to diffuse its own size).
//
// Forces (energies U, force = −dU/dr):
//   chain bonds      U = (k/2)(r − r0)²       between neighbours i, i+1 (not across chain ends)
//   cohesin bonds    U = (k_smc/2)(r − r0_smc)² between the two legs of each cohesin
//   soft repulsion   U = ε(1 − r/rc)²  if r < rc  — finite at r = 0, so strands can
//                    occasionally pass through each other (like topoisomerase II does)
//   confinement      U = (k_c/2)(|x| − R)² outside a sphere of radius R (sets the density)
//
// Overdamped Brownian dynamics (no inertia), one Euler step:
//     x ← x + F·dt + noise,   noise variance 2·dt per coordinate
// We draw uniform noise in [−a, a] with a = √(6·dt), which has that variance. Over many
// steps it acts like Gaussian noise but is much cheaper to generate.
//
// Several independent chains can share one confinement (`nChains`). Each chain is then
// surrounded by other chromatin rather than only by the wall, and each one adds samples
// to the contact map.

export const DEFAULT_POLYMER = {
  bondK: 20,      // chain bond stiffness [kT/σ²]; rms bond stretch ≈ 1/√k ≈ 0.22σ
  bondR0: 1,      // chain bond rest length [σ]
  smcK: 20,       // cohesin bond stiffness
  smcR0: 0.5,     // cohesin bond rest length [σ]
  repEps: 3,      // repulsion barrier at full overlap [kT]
  repRc: 1,       // repulsion range = bead diameter
  density: 0.2,   // beads per σ³ inside the sphere
  confK: 5,       // wall stiffness
  dt: 0.01,       // time step [τ0]; bondK·dt = 0.2 keeps the Euler step stable
};

// The 13 "forward" neighbour cells. Each bead checks its own cell plus these, so every
// pair of nearby beads is visited exactly once (the half-shell trick).
// Stored flat (dx0, dy0, dz0, dx1, …) in a typed array: faster in the hot loop.
const HALF_SHELL = new Int32Array(39);
{
  let k = 0;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = -1; dz <= 1; dz++)
        if (dx > 0 || (dx === 0 && (dy > 0 || (dy === 0 && dz > 0)))) {
          HALF_SHELL[k++] = dx; HALF_SHELL[k++] = dy; HALF_SHELL[k++] = dz;
        }
}

/** Radius of the sphere that holds nTotal beads at the given density. */
export function confinementRadius(nTotal, density = DEFAULT_POLYMER.density) {
  return Math.cbrt((3 * nTotal) / (4 * Math.PI * density));
}

export class Polymer {
  /**
   * @param {object} o
   * @param {number} o.n          total number of beads (all chains together)
   * @param {number} [o.nChains]  number of equal-length chains
   * @param {object} [o.params]   overrides for DEFAULT_POLYMER
   * @param {function} o.rng      random function returning [0, 1)
   */
  constructor({ n, nChains = 1, params = {}, rng }) {
    if (n % nChains) throw new Error('n must be divisible by nChains');
    this.n = n;
    this.nChains = nChains;
    this.chainLength = n / nChains;
    this.p = { ...DEFAULT_POLYMER, ...params };
    this.rng = rng;
    this.R = confinementRadius(n, this.p.density);

    // brk[i] = 1 means there is no bond between bead i and i+1 (a chain end)
    this.brk = new Uint8Array(n);
    for (let c = 1; c <= nChains; c++) this.brk[c * this.chainLength - 1] = 1;

    // Positions as one flat array: x[3i], x[3i+1], x[3i+2] = x, y, z of bead i.
    // (Flat typed arrays are much faster in JS than arrays of [x, y, z] arrays.)
    this.x = new Float32Array(3 * n);
    this.F = new Float32Array(3 * n);
    this.extra = new Int32Array(0);   // cohesin bonds, flat: [i0, j0, i1, j1, …]

    // cell list: a 3D grid of boxes, each 1σ wide, covering the sphere plus a margin
    const margin = 3;
    this.origin = -(this.R + margin);
    this.ncell = Math.ceil((2 * (this.R + margin)) / this.p.repRc);
    this.head = new Int32Array(this.ncell ** 3);   // first bead in each cell (−1 = empty)
    this.next = new Int32Array(n);                 // next bead in the same cell
    this.cell = new Int32Array(3 * n);             // cell coordinates of each bead

    this.time = 0;
    this.randomize();
  }

  /** New random conformation: a unit-step random walk per chain, kept inside the sphere. */
  randomize() {
    const { x, rng, chainLength, R } = this;
    for (let c = 0; c < this.nChains; c++) {
      const s = c * chainLength;
      x[3 * s] = x[3 * s + 1] = x[3 * s + 2] = 0;
      for (let i = s + 1; i < s + chainLength; i++) {
        for (let tries = 0; tries < 100; tries++) {
          const [dx, dy, dz] = randomUnitVector(rng);
          const px = x[3 * i - 3] + dx, py = x[3 * i - 2] + dy, pz = x[3 * i - 1] + dz;
          x[3 * i] = px; x[3 * i + 1] = py; x[3 * i + 2] = pz;
          if (px * px + py * py + pz * pz < R * R) break;
        }
      }
    }
    this.time = 0;
  }

  /** Cohesin bonds: an array of [i, j] pairs, or a flat Int32Array [i0, j0, i1, j1, …]. */
  setExtraBonds(pairs) {
    this.extra = pairs instanceof Int32Array ? pairs : Int32Array.from(pairs.flat());
  }

  /** Advance the dynamics by nSteps Brownian steps. */
  step(nSteps = 1) {
    const { x, F, rng } = this;
    const dt = this.p.dt;
    const a = Math.sqrt(6 * dt);
    const len = x.length;
    for (let s = 0; s < nSteps; s++) {
      this.computeForces();
      for (let k = 0; k < len; k++) x[k] += F[k] * dt + a * (2 * rng() - 1);
    }
    this.time += nSteps * dt;
  }

  /** True if any coordinate became NaN or infinite (the simulation blew up). */
  isBroken() {
    for (let k = 0; k < this.x.length; k++) if (!Number.isFinite(this.x[k])) return true;
    return false;
  }

  computeForces() {
    const { x, F, n, brk, extra } = this;
    const { bondK, bondR0, smcK, smcR0, repEps } = this.p;
    F.fill(0);

    // --- chain bonds
    for (let i = 0; i < n - 1; i++) {
      if (brk[i]) continue;
      springForce(x, F, i, i + 1, bondK, bondR0);
    }
    // --- cohesin bonds
    for (let b = 0; b < extra.length; b += 2) springForce(x, F, extra[b], extra[b + 1], smcK, smcR0);

    if (repEps > 0) this._repulsion();
    this._confinement();
  }

  /** Soft repulsion between all pairs closer than repRc, via a cell list. */
  _repulsion() {
    const { x, F, n, head, next, cell, origin, ncell } = this;
    const { repEps, repRc } = this.p;

    // --- build the cell list (linked list per cell)
    head.fill(-1);
    const clamp = (v) => (v < 0 ? 0 : v >= ncell ? ncell - 1 : v);
    for (let i = 0; i < n; i++) {
      const cx = clamp(Math.floor((x[3 * i] - origin) / repRc));
      const cy = clamp(Math.floor((x[3 * i + 1] - origin) / repRc));
      const cz = clamp(Math.floor((x[3 * i + 2] - origin) / repRc));
      cell[3 * i] = cx; cell[3 * i + 1] = cy; cell[3 * i + 2] = cz;
      const c = (cx * ncell + cy) * ncell + cz;
      next[i] = head[c];
      head[c] = i;
    }

    // --- soft repulsion over the half-shell
    const rc2 = repRc * repRc;
    const twoEpsRc = (2 * repEps) / repRc;
    for (let i = 0; i < n; i++) {
      const cx = cell[3 * i], cy = cell[3 * i + 1], cz = cell[3 * i + 2];
      const xi = x[3 * i], yi = x[3 * i + 1], zi = x[3 * i + 2];
      let fx = 0, fy = 0, fz = 0;
      for (let k = -3; k < 39; k += 3) {
        let j;
        if (k < 0) {
          j = next[i];                          // beads after i in its own cell
        } else {
          const ax = cx + HALF_SHELL[k], ay = cy + HALF_SHELL[k + 1], az = cz + HALF_SHELL[k + 2];
          if (ax < 0 || ay < 0 || az < 0 || ax >= ncell || ay >= ncell || az >= ncell) continue;
          j = head[(ax * ncell + ay) * ncell + az];
        }
        while (j >= 0) {
          const dx = x[3 * j] - xi, dy = x[3 * j + 1] - yi, dz = x[3 * j + 2] - zi;
          const r2 = dx * dx + dy * dy + dz * dz;
          if (r2 < rc2) {
            const r = Math.sqrt(r2) + 1e-9;
            const f = (-twoEpsRc * (1 - r / repRc)) / r;   // negative: pushes i and j apart
            fx += f * dx; fy += f * dy; fz += f * dz;
            F[3 * j] -= f * dx; F[3 * j + 1] -= f * dy; F[3 * j + 2] -= f * dz;
          }
          j = next[j];
        }
      }
      F[3 * i] += fx; F[3 * i + 1] += fy; F[3 * i + 2] += fz;
    }

  }

  /** Harmonic wall outside the sphere of radius R. */
  _confinement() {
    const { x, F, n, R } = this;
    const { confK } = this.p;
    for (let i = 0; i < n; i++) {
      const px = x[3 * i], py = x[3 * i + 1], pz = x[3 * i + 2];
      const r = Math.sqrt(px * px + py * py + pz * pz);
      if (r > R) {
        const f = (-confK * (r - R)) / r;
        F[3 * i] += f * px; F[3 * i + 1] += f * py; F[3 * i + 2] += f * pz;
      }
    }
  }
}

/** Harmonic spring between beads i and j, added into F. */
function springForce(x, F, i, j, k, r0) {
  const dx = x[3 * j] - x[3 * i], dy = x[3 * j + 1] - x[3 * i + 1], dz = x[3 * j + 2] - x[3 * i + 2];
  const r = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
  const f = (k * (r - r0)) / r;      // positive when stretched: pulls i toward j
  F[3 * i] += f * dx; F[3 * i + 1] += f * dy; F[3 * i + 2] += f * dz;
  F[3 * j] -= f * dx; F[3 * j + 1] -= f * dy; F[3 * j + 2] -= f * dz;
}

function randomUnitVector(rng) {
  // uniform direction on the sphere: z uniform in [−1, 1], angle uniform in [0, 2π)
  const z = 2 * rng() - 1, phi = 2 * Math.PI * rng(), s = Math.sqrt(1 - z * z);
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}
