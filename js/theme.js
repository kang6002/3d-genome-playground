// One place for every color the canvases and the 3D view use, so the whole app looks
// consistent. (Colors for normal HTML elements live in style.css as CSS variables.)

export const THEME = {
  bg: '#0b0f17',          // page / 3D background
  surface: '#121826',     // cards
  grid: 'rgba(148, 163, 184, 0.14)',
  axis: '#64748b',
  text: '#e2e8f0',
  muted: '#94a3b8',

  fwd: '#ff5d6c',         // CTCF ▶ forward
  rev: '#4fa3ff',         // CTCF ◀ reverse
  leg: '#34d399',         // moving cohesin leg
  captured: '#fbbf24',    // leg held by CTCF
  loop: 'rgba(203, 213, 225, 0.45)',   // loop arcs on the track
  gene: '#f8fafc',
  enhancer: '#facc15',
  accent: '#a78bfa',
  sim: '#fb7185',         // simulation curves
  ref: '#94a3b8',         // reference / real-data curves
};

/** Rainbow color for monomer i of n (red → magenta), shared by track, kymograph and 3D view. */
export function rainbowHue(i, n) {
  return (i / Math.max(1, n - 1)) * 300;
}
export function rainbow(i, n) {
  return `hsl(${Math.round(rainbowHue(i, n))}, 90%, 60%)`;
}
