// Seedable random number generator.
//
// JS note: the built-in Math.random() cannot be seeded, so runs are never
// reproducible. For the simulation that's fine, but tests need determinism,
// so everything takes an `rng` function that we create here.
//
// mulberry32 is a tiny, fast 32-bit generator — plenty for a simulation toy.

export function makeRng(seed = 1) {
  // `>>> 0` forces a value to an unsigned 32-bit integer. JS numbers are 64-bit
  // floats, but bitwise operators work on 32-bit ints, which this algorithm needs.
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);          // Math.imul = 32-bit integer multiply
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;    // → float in [0, 1)
  };
}
