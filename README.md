# Loop extrusion playground

An interactive, in-browser simulation of cohesin loop extrusion with CTCF barriers.
Edit CTCF sites and watch loops, a 3D chain and the contact map respond live.
It is plain HTML, CSS and JavaScript, with no build step.

## Using it

New here? Click **✨ Take the tour** (top right). It opens automatically on your first
visit and explains cohesin, CTCF and contact maps in five short slides. The banner
above the views always says which experiment is loaded and **what to look for**. Every
panel and slider has a **?** tip in plain language.

- **CTCF sites** on the track: *click* to flip, *drag* to move, *shift-click* to add,
  *right-click* to delete. Hovering shows the position, and the site or gene under the
  pointer.
- **Presets** (top right) load a layout plus matching parameters. Sliders are grouped
  into *Extrusion* (shared by all cells), *Contact map* and *3D cell*, which is
  collapsed by default.
- **Map**: hover to read a pixel's positions, contact probability and obs/exp value.
  Switch between contacts and obs/exp, and between the population map and the
  3D-cell map.
- **Space** pauses and resumes. The simulations also pause automatically while the tab
  is hidden.
- **"What am I looking at?"** under the title explains each panel.
- If three.js can't be loaded (no internet), the 3D panel shows a message and
  everything else keeps working.

## Run it

ES modules and Web Workers don't load from `file://`, so you need a local web server:

1. Open this folder in VS Code.
2. Right-click `index.html` and choose **Open with Live Server**.
3. To run the tests, open `tests.html` the same way. All tests should show ✅.

Any static server works too, for example `python3 -m http.server` in this folder, then
open http://localhost:8000.

## Compare with real Micro-C (optional Python helper)

The bottom of the page shows the simulated map **side by side with a real Micro-C
region**, together with:

- a similarity score: the Pearson correlation of log obs/exp over 10–500 kb, where
  1 means identical patterns and 0 means unrelated;
- both P(s) curves;
- a button that loads the region's **real CTCF motifs** (with their orientation) into
  the simulation. A slider sets the minimum motif score.

Two regions are already exported in `data/`:

| file | region | real CTCF motifs used (score ≥ 8) | similarity with real sites |
|---|---|---|---|
| `HFF_MicroC_chr2_19.2-20.2Mb.json` | chr2:19.2–20.2 Mb, one large domain with clear dots | 14 | r ≈ 0.27 |
| `HFF_MicroC_chr17_41.4-42.4Mb.json` | chr17:41.4–42.4 Mb, nested domains | 25 | r ≈ 0.43 |

With the "Two TADs" preset instead of the real sites, the chr2 similarity is about
−0.1, so the real CTCF positions are what produce the match.

To export another region, set up the helper once and then run it:

```bash
python3 -m venv tools/.venv
tools/.venv/bin/pip install -r tools/requirements.txt
tools/.venv/bin/python -I tools/export_region.py --region chr17:10,200,000-11,200,000
```

It downloads the cooltools example data the first time (about 150 MB, cached in
`tools/data/`, which git ignores). It then writes `data/HFF_MicroC_<region>.json` and
adds the file to `data/index.json`, which the page reads at start-up.

- **Data:** HFF Micro-C (Krietenstein et al. 2020, hg38, chr2 and chr17 only). CTCF
  motifs come from ENCODE CTCF ChIP-seq peaks (ENCSR000DWQ), scanned with JASPAR
  MA0139, which gives each site's orientation.
- **Resolution:** the example file has no 5 kb resolution, so the 5 kb map is the mean
  of 5×5 blocks of the balanced 1 kb map. This is close to balancing at 5 kb, but not
  identical.
- **Region size:** regions must be 1 Mb (200 bins of 5 kb) to match the playground.

## The model

The fiber is a row of N = 400 monomers, at 2.5 kb each, so 1 Mb in total. Each
simulation step, every cohesin, in random order:

1. **Unloads** with probability `p` and immediately reloads at a random free pair of
   neighbouring sites.
2. Otherwise, each **leg steps outward** (left ←, right →) unless the next site is
   off the fiber or holds another leg. Legs can't pass each other.
3. A leg entering a **CTCF site whose motif faces it** is captured with the capture
   probability. A captured leg is released with the release probability per step.
   This is the *convergent rule*: a `▶` site stops left-moving legs and a `◀` site
   stops right-moving legs, so loops become anchored between `▶ … ◀`.

**Processivity λ** is the mean loop size an unobstructed cohesin extrudes before it
falls off. Since `E[extruded] = 2v(1−p)/p`, we set `p = 2v/(λ+2v)`. In practice,
collisions and CTCF make the loops actually extruded shorter than λ. The stats panel
shows both numbers.

**Population contact map** (`js/population.js`, in its own worker). One cell is far too
noisy to give a contact map quickly, so the map comes from **100 independent cells**
that run only the fast 1D extrusion model, at 100 steps/s. Each cell's contacts come
from a *Gaussian chain with loops* approximation:

- Walking along the fiber costs 1 per monomer, and jumping across a cohesin (from one
  leg to the other) also costs 1. The effective distance `s_eff(i, j)` is the shortest
  such path, found by breadth-first search.
- The contact probability is `P = s_eff^-1.5`, which is the ideal-chain result for
  contact probability vs distance.
- The map is the average over all cells, smoothed over about 0.5 s.

After a CTCF edit the map visibly changes within about 0.25 s and settles within about
1 s. TADs appear because loops stay inside CTCF-bounded domains. Dots appear because a
loop held at a convergent pair makes `s_eff = 1` between the two sites. The map ignores
excluded volume and the real 3D shape of the chain. A Gaussian chain with loops
strictly follows "effective resistance" (parallel paths combine) rather than the
shortest path, but the shortest path is much faster to compute and captures the same
features.

The **3D-cell map** is still available with the "Show 3D-cell map" button. It counts
contacts (beads closer than 2σ) of the single 3D chain over time. It is real 3D
physics, but one cell needs minutes to sample its shapes, so it is slow and noisy.

**3D chain (one cell).** Each monomer is a bead with diameter σ = 1, joined to its
neighbours by springs. The model uses Brownian dynamics, meaning random thermal kicks plus forces,
with no inertia. The forces are:

- **springs** along the chain;
- **cohesin springs** between the two legs of each cohesin, with rest length 0.5σ;
- a **soft repulsion** (3 kT barrier), so beads don't overlap but strands can
  occasionally pass through each other;
- a **spherical wall** that keeps the density at 0.2 beads/σ³.

After every extrusion step, the polymer takes `3D steps per extrusion step`
Brownian steps (default 100, which is 1 τ). That ratio sets how fast extrusion is
compared with how fast the chain relaxes.

Both simulations run in **Web Workers**, background threads, so the page stays at
60 fps. The fiber is N = 200 beads × 5 kb = 1 Mb. One Brownian step takes about 27 µs,
so the 3D cell uses about 10% of a core at the default speed. The population map
costs about 16 ms per update for 100 cells, at about 15 updates/s.

Based on Fudenberg et al. 2016 (*Cell Reports*) and Sanborn et al. 2015 (*PNAS*).

## Presets

| group | preset | what it shows |
|---|---|---|
| Basics | Two TADs | two convergent CTCF pairs make two domains with corner dots |
| | Orientation rule | tandem, divergent and convergent pairs side by side; only the convergent pair makes a dot |
| | No CTCF | loops without positioning: no TADs and no dots |
| Perturbations | Cohesin loss | very few cohesins: domains vanish (cf. Rao et al. 2017) |
| | CTCF loss | low capture: boundaries fade (cf. Nora et al. 2017) |
| | Longer-lived cohesin | processivity 500 kb, larger loops (cf. WAPL loss, Haarhuis et al. 2017) |
| Limb enhancer | Wild type / Boundary deletion / Inversion | schematic case inspired by Lupiáñez et al. 2015 (Cell) |

The **limb-enhancer presets are schematic**. The positions are made up to fit 1 Mb and are
not real genomic coordinates. In the wild type, the enhancers share a TAD with Gene B
(EPHA4-like), and a CTCF boundary separates them from Gene A, which stands in for
PAX3/WNT6. The *deletion* removes the boundary's CTCF sites (the sites only, not the
DNA). The *inversion* flips the segment holding the boundary and the enhancers, so the
enhancers end up on Gene A's side. The inversion is derived from the wild type by
`invert()` in `js/presets.js`.

For these presets:

- The readout under the map gives the enhancer–gene contact probability and its
  change relative to the wild type.
- The bottom-right panel switches to a **virtual 4C** plot: the enhancers' contact
  profile, with the wild type in grey.

In this model, the deletion raises enhancer ↔ Gene A contact by about 1.3–1.5×, and
the inversion raises it by about 1.8–2× while halving enhancer ↔ Gene B contact.

## Files

| file | what it does |
|---|---|
| `index.html`, `style.css` | page layout |
| `js/main.js` | starts the worker, creates the views, wires the controls, draws frames |
| `js/sim.worker.js` | background thread: one cell (extrusion + polymer), sends 3D frames |
| `js/population.js` | many 1D cells → population contact map (Gaussian chain with loops) |
| `js/population.worker.js` | background thread running the population, sends maps |
| `js/contactmap.js` | time-averaged 3D contact map of the single cell |
| `js/mapview.js` | draws the contact map (contacts or obs/exp), P(s) and the virtual 4C plot |
| `js/presets.js` | preset layouts and parameters; `invert()` / `deleteSites()` helpers |
| `js/readout.js` | enhancer–gene contact readout under the map |
| `js/realdata.js` | loads exported real regions; NaN-aware binning, P(s) and map similarity |
| `js/compare.js` | the "Compare with real Micro-C" panel |
| `tools/export_region.py` | Python helper: real Micro-C region + CTCF motifs → `data/*.json` |
| `data/` | exported real regions and `index.json` (the list the page reads) |
| `js/extrusion.js` | the 1D simulation (no drawing, so it can be tested on its own) |
| `js/polymer.js` | the 3D Brownian-dynamics engine (Float32Array, cell list) |
| `js/view3d.js` | three.js scene: rainbow beads, CTCF markers, cohesin rings |
| `js/track.js` | track drawing, CTCF mouse editing, and the kymograph |
| `js/ui.js` | builds sliders and buttons from a list |
| `js/rng.js` | seedable random numbers, for reproducible tests |
| `js/theme.js` | the colors used by all canvases and the 3D view (the page colors are in `style.css`) |
| `js/tour.js` | the welcome tour (a native `<dialog>` with five slides) |
| `tests.html`, `tests/tests.js` | physics-invariant tests that run in the browser |

## JavaScript notes for Python people

- **Modules**: `import { X } from './file.js'` works like Python's `from file import X`,
  but only names marked `export` can be imported, and the `.js` extension is required.
- **`const` / `let`**: these declare variables that are local to the `{ }` block they're
  in. `const` can't be reassigned (although an object or array it holds can still
  change). Avoid `var`.
- **Typed arrays** (`Int32Array`, `Float32Array`): fixed-size numeric arrays, like
  numpy arrays without the vector maths. They are much faster than plain `[]` arrays
  for numbers.
- **`this` and arrow functions**: inside a class, use `(e) => this.foo(e)` for
  callbacks. A plain `function` would lose `this`.
- **The animation loop**: there is no `while True` in the browser. The page asks the
  browser to call `loop()` before each screen refresh with `requestAnimationFrame`,
  and `loop()` asks again at its end.
- **Web Workers** run code on a separate thread and share nothing with the page.
  They communicate with `postMessage(data)` and an `onmessage` handler; data is
  copied, except for buffers that are explicitly *transferred*.
- **Import map** (in `index.html`): it maps the name `'three'` to a pinned CDN URL, so
  `import * as THREE from 'three'` works without npm.
- **Debugging**: open DevTools (⌥⌘I on a Mac) and type `playground` in the console to
  inspect the views, or `playground.worker.postMessage({type: 'speed', value: 100})`
  to send the simulation a command directly.
- **Errors in the worker** show up in the DevTools console just like page errors.

## Known limitations

- Each lattice step is the unit of time. Converting it to seconds would require
  choosing an extrusion speed.
- CTCF sites are always present. Their binding is modelled only through the capture
  and release probabilities.
- The ends of the fiber act as walls.
- The 3D view smooths positions over a few frames to make it easier to watch. The
  "3D display smoothing" slider turns this off.
- The chain is confined in a sphere, which limits how far apart distant parts of the
  fiber can get.
- The population map is a 1D-model approximation (see above). Its P(s) is exactly
  s^-1.5 where there are no loops, whereas real Hi-C is closer to s^-1 at these
  distances. The *differences* (TADs, dots, stripes) are the meaningful part.
- The population runs at a fixed 100 steps/s, independent of the 3D cell's speed
  slider. It represents the steady state of many cells, not the same cell.
