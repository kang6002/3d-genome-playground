// Real Micro-C / Hi-C regions exported by tools/export_region.py, and how we compare them
// with the simulation.
//
// The exported JSON stores the upper triangle of a balanced contact matrix (null = masked
// bin) plus the CTCF motifs in the region. Masked pixels become NaN here, and every
// function below ignores NaNs.

/** List of exported regions [{file, label}] from data/index.json ([] if none exported). */
export async function loadManifest(url = 'data/index.json') {
  try {
    const r = await fetch(url);          // fetch() = download a file; `await` waits for it
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

/** Load one region → {label, n, binsize, region, map (n×n Float32Array), ctcf, source}. */
export async function loadRegion(file) {
  const r = await fetch(file);
  if (!r.ok) throw new Error(`could not load ${file} (${r.status})`);
  const d = await r.json();
  return { ...d, map: upperToFull(d.upper, d.n) };
}

/** Rebuild a full symmetric matrix from its row-major upper triangle (i ≤ j). */
export function upperToFull(upper, n) {
  const m = new Float32Array(n * n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const v = upper[k++];
      m[i * n + j] = m[j * n + i] = v === null ? NaN : v;
    }
  }
  return m;
}

/** Block-mean a full n×n map into bins of `bin` (NaN-aware). */
export function binNan(map, n, bin) {
  if (bin === 1) return map;
  const B = Math.floor(n / bin);
  const out = new Float32Array(B * B);
  for (let a = 0; a < B; a++) for (let b = 0; b < B; b++) {
    let s = 0, c = 0;
    for (let i = a * bin; i < (a + 1) * bin; i++) for (let j = b * bin; j < (b + 1) * bin; j++) {
      const v = map[i * n + j];
      if (Number.isFinite(v)) { s += v; c++; }
    }
    out[a * B + b] = c ? s / c : NaN;
  }
  return out;
}

/** P(s) of a full map, ignoring NaNs: index = distance in bins. */
export function scalingNan(map, n) {
  const P = new Float32Array(n);
  for (let d = 1; d < n; d++) {
    let s = 0, c = 0;
    for (let i = 0; i + d < n; i++) {
      const v = map[i * n + i + d];
      if (Number.isFinite(v)) { s += v; c++; }
    }
    P[d] = c ? s / c : NaN;
  }
  return P;
}

/**
 * Similarity of two maps of the same size B: Pearson correlation of log2(observed /
 * expected) over pairs at distances dMin…dMax bins. Dividing by the expected value
 * removes the distance decay, which every map shares, so the score reflects TADs, dots
 * and stripes. Returns NaN if there are too few valid pixels.
 */
export function compareMaps(a, b, B, dMin, dMax) {
  const Pa = scalingNan(a, B), Pb = scalingNan(b, B);
  const xs = [], ys = [];
  for (let d = dMin; d <= Math.min(dMax, B - 1); d++) {
    for (let i = 0; i + d < B; i++) {
      const va = a[i * B + i + d] / Pa[d], vb = b[i * B + i + d] / Pb[d];
      if (va > 0 && vb > 0 && Number.isFinite(va) && Number.isFinite(vb)) {
        xs.push(Math.log2(va));
        ys.push(Math.log2(vb));
      }
    }
  }
  return pearson(xs, ys);
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 10) return NaN;
  let mx = 0, my = 0;
  for (let k = 0; k < n; k++) { mx += xs[k]; my += ys[k]; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < n; k++) {
    const dx = xs[k] - mx, dy = ys[k] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  return sxy / Math.sqrt(sxx * syy);
}
