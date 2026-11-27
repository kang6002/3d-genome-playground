// Welcome tour: a few slides that explain loop extrusion to someone new to 3D genomics.
// Uses the native <dialog> element: dialog.showModal() opens it with a backdrop and
// Escape closes it, all built into the browser.
//
// The tour opens automatically on the first visit. We remember that it was seen in
// localStorage (a small per-website key/value store in the browser). Reading it can
// fail (private windows, blocked storage), hence the try/catch.

const SEEN_KEY = 'loop-playground-tour-seen';

// Small inline SVG drawings, one per slide. (SVG is vector graphics written as markup.)
const ILLUS = {
  fold: `<svg class="illus" viewBox="0 0 500 150">
    <defs><linearGradient id="t1" x1="0" x2="1"><stop offset="0" stop-color="#ff5d6c"/><stop offset=".5" stop-color="#34d399"/><stop offset="1" stop-color="#a78bfa"/></linearGradient></defs>
    <path d="M20 120 H140 C160 120 160 30 210 30 S 260 120 280 120 C 300 120 300 50 340 50 S 380 120 400 120 H480" fill="none" stroke="url(#t1)" stroke-width="7" stroke-linecap="round"/>
    <text x="250" y="145" fill="#94a3b8" font-size="12" text-anchor="middle">DNA folds into loops, so far-apart pieces end up side by side</text></svg>`,
  cohesin: `<svg class="illus" viewBox="0 0 500 150">
    <path d="M40 115 H200 C215 115 215 35 250 35 S 285 115 300 115 H460" fill="none" stroke="#64748b" stroke-width="6" stroke-linecap="round"/>
    <ellipse cx="250" cy="115" rx="34" ry="14" fill="none" stroke="#fbbf24" stroke-width="5"/>
    <path d="M196 100 l-16 0 m6 -6 l-6 6 l6 6" stroke="#34d399" stroke-width="3" fill="none"/>
    <path d="M304 100 l16 0 m-6 -6 l6 6 l-6 6" stroke="#34d399" stroke-width="3" fill="none"/>
    <text x="250" y="145" fill="#94a3b8" font-size="12" text-anchor="middle">cohesin (the ring) reels DNA in from both sides, so the loop grows</text></svg>`,
  ctcf: `<svg class="illus" viewBox="0 0 500 150">
    <path d="M40 100 H460" stroke="#64748b" stroke-width="6" stroke-linecap="round"/>
    <path d="M150 100 C150 30 350 30 350 100" fill="none" stroke="#cbd5e1" stroke-width="2.5" stroke-dasharray="5 5"/>
    <polygon points="160,120 140,110 140,130" fill="#ff5d6c"/><polygon points="340,120 360,110 360,130" fill="#4fa3ff"/>
    <circle cx="150" cy="100" r="7" fill="#fbbf24"/><circle cx="350" cy="100" r="7" fill="#fbbf24"/>
    <text x="150" y="146" fill="#ff5d6c" font-size="12" text-anchor="middle">▶ CTCF</text>
    <text x="350" y="146" fill="#4fa3ff" font-size="12" text-anchor="middle">◀ CTCF</text>
    <text x="250" y="22" fill="#94a3b8" font-size="12" text-anchor="middle">arrows facing each other trap the loop between them</text></svg>`,
  map: `<svg class="illus" viewBox="0 0 500 150">
    <defs><linearGradient id="t2" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#fcfdbf"/><stop offset="1" stop-color="#de4968"/></linearGradient></defs>
    <rect x="150" y="8" width="130" height="130" fill="#0b0f17" stroke="#334155"/>
    <rect x="150" y="8" width="72" height="72" fill="#3b0f70"/>
    <rect x="222" y="80" width="58" height="58" fill="#3b0f70"/>
    <line x1="150" y1="8" x2="280" y2="138" stroke="url(#t2)" stroke-width="5"/>
    <circle cx="222" cy="8" r="6" fill="#fe9f6d"/><circle cx="280" cy="80" r="6" fill="#fe9f6d"/>
    <text x="298" y="44" fill="#cbd5e1" font-size="12">squares = neighbourhoods (TADs)</text>
    <text x="298" y="70" fill="#fe9f6d" font-size="12">bright dots = loops held</text>
    <text x="298" y="86" fill="#fe9f6d" font-size="12">at the square's corner</text>
    <text x="134" y="70" fill="#94a3b8" font-size="12" text-anchor="end">both axes =</text>
    <text x="134" y="86" fill="#94a3b8" font-size="12" text-anchor="end">the same DNA</text></svg>`,
  play: `<svg class="illus" viewBox="0 0 500 150">
    <path d="M40 90 H460" stroke="#64748b" stroke-width="6" stroke-linecap="round"/>
    <polygon points="190,110 170,100 170,120" fill="#ff5d6c"/>
    <text x="180" y="60" fill="#e2e8f0" font-size="26" text-anchor="middle">👆</text>
    <polygon points="320,110 340,100 340,120" fill="#4fa3ff"/>
    <text x="250" y="145" fill="#94a3b8" font-size="12" text-anchor="middle">click to flip · drag to move · shift-click to add · right-click to delete</text></svg>`,
};

const STEPS = [
  {
    kicker: 'Welcome',
    title: 'Your genome is folded, not tangled',
    illus: ILLUS.fold,
    text: 'Each human cell packs about two meters of DNA into a nucleus roughly ten times narrower than a hair. ' +
      'It is folded in an organised way: loops bring distant pieces of DNA together, for example an ' +
      'on-switch (an <b>enhancer</b>) and the <b>gene</b> it controls.',
  },
  {
    kicker: 'The motor',
    title: 'Cohesin pulls out loops',
    illus: ILLUS.cohesin,
    text: 'A ring-shaped protein, <b>cohesin</b>, lands on the DNA and reels it in from both sides, so a ' +
      'loop grows between its two “legs”. After a while it falls off and the loop is released. ' +
      'This is called <b>loop extrusion</b>.',
  },
  {
    kicker: 'The stop signs',
    title: 'CTCF stops cohesin, but only from one side',
    illus: ILLUS.ctcf,
    text: '<b>CTCF</b> sites are drawn as arrows. A cohesin leg stops only when the arrow points at it. ' +
      'So a loop gets stuck between a <span style="color:#ff5d6c">▶</span> and a ' +
      '<span style="color:#4fa3ff">◀</span> that face each other, and the DNA between them becomes a neighbourhood.',
  },
  {
    kicker: 'Reading the map',
    title: 'The contact map shows what touches what',
    illus: ILLUS.map,
    text: 'Scientists measure folding with <b>Hi-C</b>: how often every pair of DNA positions touch, averaged ' +
      'over millions of cells. Here we simulate 100 cells. Bright <b>squares</b> along the diagonal are ' +
      'neighbourhoods (called <b>TADs</b>), and bright <b>dots</b> at their corners are loops held by facing CTCF sites.',
  },
  {
    kicker: 'Your turn',
    title: 'Edit the DNA and watch it refold',
    illus: ILLUS.play,
    text: 'Click a CTCF arrow on the fiber to flip it, drag it somewhere else, or delete it, and the map ' +
      'updates within about a second. Or pick an <b>experiment</b> on the right, starting with ' +
      '“Two TADs”, then try the disease story.',
  },
];

export function setupTour() {
  const dialog = document.getElementById('tour');
  const body = document.getElementById('tour-body');
  const dots = document.getElementById('tour-dots');
  const next = document.getElementById('tour-next');
  let i = 0;

  const render = () => {
    const s = STEPS[i];
    body.innerHTML = `<div class="step-kicker">${s.kicker} · ${i + 1} of ${STEPS.length}</div>
      <h3>${s.title}</h3>${s.illus}<p>${s.text}</p>`;
    dots.innerHTML = STEPS.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('');
    next.textContent = i === STEPS.length - 1 ? 'Start exploring' : 'Next';
  };
  const close = () => {
    dialog.close();
    try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage unavailable: fine */ }
  };
  const open = () => { i = 0; render(); dialog.showModal(); };

  next.addEventListener('click', () => {
    if (i < STEPS.length - 1) { i++; render(); } else close();
  });
  document.getElementById('tour-skip').addEventListener('click', close);
  dialog.addEventListener('cancel', close);           // Escape key
  document.getElementById('tour-btn').addEventListener('click', open);

  let seen = false;
  try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch { /* treat as not seen */ }
  if (!seen) open();
}
