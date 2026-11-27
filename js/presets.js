// Presets: ready-made CTCF layouts and parameter sets that recreate known situations.
//
// Everything is in kb (the app converts to monomers), so presets don't depend on N.
//   sites     CTCF sites  [{kb, orient}]
//   params    slider values {cohesins, processivityKb, capture, release}  (missing = keep current)
//   features  labelled loci drawn on the track, map and 3D view  [{kb, type: 'gene'|'enhancer'|'note', label}]
//   readout   pairs whose contact is reported under the map  [{a: kb, b: kb, label}]
//   tagline   one short line shown on the experiment card
//   lookFor   plain-language "what to look for", shown in the banner above the views
//   viewpoint kb position whose contact profile is shown as a "virtual 4C" plot
//   group / reference   presets in the same group are compared to the one marked reference
//
// IMPORTANT: these are schematic. Positions are made up to fit a 1 Mb fiber and are NOT
// real genomic coordinates.

const STRONG = { cohesins: 7, processivityKb: 200, capture: 0.9, release: 0.005 };
// For the limb case: more, longer-lived cohesins and near-permanent CTCF anchors make
// the boundary insulate the enhancers more clearly.
const LIMB_PARAMS = { cohesins: 12, processivityKb: 300, capture: 1.0, release: 0.002 };

// ------------------------------------------------------------------ helpers

/** Invert the segment [a, b] (kb): positions mirror inside it and CTCF motifs flip. */
export function invert(preset, a, b, overrides = {}) {
  const mirror = (kb) => (kb >= a && kb <= b ? a + b - kb : kb);
  const flip = (o) => (o === '>' ? '<' : '>');
  return {
    ...preset,
    sites: preset.sites.map((s) => (s.kb >= a && s.kb <= b ? { kb: mirror(s.kb), orient: flip(s.orient) } : s)),
    features: preset.features.map((f) => ({ ...f, kb: mirror(f.kb) })),
    readout: preset.readout.map((r) => ({ ...r, a: mirror(r.a), b: mirror(r.b) })),
    viewpoint: preset.viewpoint !== undefined ? mirror(preset.viewpoint) : undefined,
    reference: false,
    inverted: [a, b],
    ...overrides,
  };
}

/** Remove the CTCF sites inside [a, b] (a deletion of the boundary). */
export function deleteSites(preset, a, b, overrides = {}) {
  return {
    ...preset,
    sites: preset.sites.filter((s) => s.kb < a || s.kb > b),
    reference: false,
    deleted: [a, b],
    ...overrides,
  };
}

// ------------------------------------------------------------------ limb enhancer case
// Inspired by Lupiáñez et al. 2015, Cell 161:1012 (the EPHA4 locus). There, limb
// enhancers normally act on EPHA4 inside its TAD. Structural variants that remove or
// reposition the TAD boundary let the enhancers contact a gene in the neighbouring TAD
// (PAX3 after a deletion → brachydactyly; WNT6 after an inversion → F-syndrome).
// Here a single "Gene A" stands in for that neighbouring gene.
//
//   100 kb ▶ ······ Gene A ······ ◀ 400  ▶ 450 ···· Enhancers ···· Gene B (EPHA4-like) ···· ◀ 850
//            └───────── TAD 1 ─────────┘ boundary └────────────────── TAD 2 ────────────────────┘

const LIMB_WT = {
  id: 'limb-wt',
  group: 'limb',
  reference: true,
  name: 'Wild type',
  tagline: 'Healthy: the enhancer stays in its own neighbourhood',
  lookFor: 'The gold enhancer touches Gene B (same square on the map) but rarely Gene A, across the boundary. ' +
    'Then click “Boundary deletion”.',
  description:
    'The enhancers (gold) and Gene B (EPHA4-like) share TAD 2. The boundary (◀ 400, ▶ 450 kb) ' +
    'keeps the enhancers away from Gene A in TAD 1.',
  sites: [
    { kb: 100, orient: '>' },
    { kb: 400, orient: '<' },
    { kb: 450, orient: '>' },
    { kb: 850, orient: '<' },
  ],
  params: LIMB_PARAMS,
  features: [
    { kb: 250, type: 'gene', label: 'Gene A' },
    { kb: 550, type: 'enhancer', label: 'Enhancers' },
    { kb: 750, type: 'gene', label: 'Gene B (EPHA4-like)' },
  ],
  readout: [
    { a: 250, b: 550, label: 'Enhancers ↔ Gene A' },
    { a: 550, b: 750, label: 'Enhancers ↔ Gene B' },
  ],
  viewpoint: 550,          // virtual 4C from the enhancers
};

const LIMB_DEL = deleteSites(LIMB_WT, 380, 470, {
  id: 'limb-del',
  name: 'Boundary deletion',
  tagline: 'Remove the wall between two neighbourhoods',
  lookFor: 'The two squares merge and the enhancer starts touching Gene A (see the readout under the map). ' +
    'In patients, a change like this switched on the gene PAX3 in the wrong place.',
  description:
    'The boundary\'s CTCF sites are removed (only the sites, not the DNA). TAD 1 and TAD 2 merge, and ' +
    'the enhancers now reach Gene A. In Lupiáñez et al. a deletion like this made the limb enhancers ' +
    'misexpress PAX3 (brachydactyly).',
});

// Invert 380–620 kb: the boundary flips and moves right, and the enhancers move left of it,
// into Gene A's domain. Gene B stays where it is but loses its enhancers.
const LIMB_INV = invert(LIMB_WT, 380, 620, {
  id: 'limb-inv',
  name: 'Inversion',
  tagline: 'Flip a piece of DNA around',
  lookFor: 'The enhancer now sits on Gene A’s side of the wall: its contact with Gene A goes up and with Gene B goes down.',
  description:
    'The segment 380–620 kb (boundary + enhancers) is inverted. The enhancers now sit on Gene A\'s ' +
    'side of the boundary and switch partners. In Lupiáñez et al. an inversion like this moved the ' +
    'enhancers next to WNT6 (F-syndrome).',
});

// ------------------------------------------------------------------ preset list

export const PRESET_GROUPS = [
  {
    title: 'Start here',
    presets: [
      {
        id: 'two-tads',
        name: 'Two TADs',
        tagline: 'Two loop neighbourhoods (TADs)',
        lookFor: 'Two bright squares on the contact map, each with a bright dot at its outer corner, where a ▶ and a ◀ ' +
          'face each other and hold a loop.',
        description: 'Two convergent CTCF pairs (▶ … ◀) make two domains, each with a corner dot.',
        sites: [
          { kb: 150, orient: '>' }, { kb: 450, orient: '<' },
          { kb: 500, orient: '>' }, { kb: 850, orient: '<' },
        ],
        params: STRONG,
        features: [],
        readout: [],
      },
      {
        id: 'orientation',
        name: 'Orientation rule',
        tagline: 'Which way CTCF points matters',
        lookFor: 'Only the right-hand pair (▶ … ◀, facing each other) makes a dot. Click one of its arrows to flip it ' +
          'and watch the dot fade within a second.',
        description:
          'Three CTCF pairs, each 200 kb apart: tandem (◀ ◀), divergent (◀ ▶) and convergent (▶ ◀). ' +
          'Only the convergent pair makes a strong dot. Click an arrow to flip it and watch the dot appear or vanish.',
        sites: [
          { kb: 50, orient: '<' }, { kb: 250, orient: '<' },     // tandem
          { kb: 350, orient: '<' }, { kb: 550, orient: '>' },    // divergent
          { kb: 650, orient: '>' }, { kb: 850, orient: '<' },    // convergent
        ],
        params: STRONG,
        features: [
          { kb: 150, type: 'note', label: 'tandem' },
          { kb: 450, type: 'note', label: 'divergent' },
          { kb: 750, type: 'note', label: 'convergent' },
        ],
        readout: [
          { a: 50, b: 250, label: 'tandem pair' },
          { a: 350, b: 550, label: 'divergent pair' },
          { a: 650, b: 850, label: 'convergent pair' },
        ],
      },
      {
        id: 'no-ctcf',
        name: 'No CTCF',
        tagline: 'Loops with nothing to stop them',
        lookFor: 'Loops still form, but anywhere, so no squares or dots appear: just a smooth fade away from the diagonal.',
        description:
          'Cohesin still extrudes loops, but nothing positions them: no TADs and no dots, just a ' +
          'shallower P(s) at short range.',
        sites: [],
        params: STRONG,
        features: [],
        readout: [],
      },
    ],
  },
  {
    title: 'What if…? (inspired by real experiments)',
    presets: [
      {
        id: 'cohesin-loss',
        name: 'Cohesin loss',
        tagline: '…cohesin is removed?',
        lookFor: 'Squares and dots disappear. Without the loop-making motors, CTCF has nothing to stop.',
        description:
          'Very few cohesins, as when the cohesin subunit RAD21 is degraded (Rao et al. 2017): loop ' +
          'domains and dots disappear.',
        sites: 'two-tads',
        params: { ...STRONG, cohesins: 1 },
        features: [],
        readout: [],
      },
      {
        id: 'ctcf-loss',
        name: 'CTCF loss',
        tagline: '…CTCF barely works?',
        lookFor: 'Boundaries between squares blur and dots fade: loops are still made, but no longer stop at the same places.',
        description:
          'CTCF rarely captures cohesin, as after CTCF degradation (Nora et al. 2017): boundaries and ' +
          'dots fade, but loops still form.',
        sites: 'two-tads',
        params: { ...STRONG, capture: 0.1 },
        features: [],
        readout: [],
      },
      {
        id: 'wapl-loss',
        name: 'Longer-lived cohesin',
        tagline: '…cohesin stays on longer?',
        lookFor: 'Loops grow bigger, dots get brighter, and a new dot appears between the outermost CTCF sites.',
        description:
          'Cohesin stays on longer and extrudes bigger loops, as after loss of the release factor ' +
          'WAPL (Haarhuis et al. 2017): dots appear between more distant CTCF sites and corners get stronger.',
        sites: 'two-tads',
        params: { ...STRONG, processivityKb: 500 },
        features: [],
        readout: [],
      },
    ],
  },
  {
    title: 'A disease story (schematic, after Lupiáñez et al. 2015)',
    presets: [LIMB_WT, LIMB_DEL, LIMB_INV],
  },
];

/** Flat lookup by id, with `sites: 'other-id'` resolved to that preset's sites. */
export const PRESETS = {};
for (const g of PRESET_GROUPS) for (const p of g.presets) PRESETS[p.id] = p;
for (const p of Object.values(PRESETS)) if (typeof p.sites === 'string') p.sites = PRESETS[p.sites].sites;
