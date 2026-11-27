// 3D view of the chain with three.js.
//
// - beads: one InstancedMesh of spheres, rainbow-colored by genomic position
//   (an InstancedMesh draws many copies of one shape in a single GPU call, so it's fast)
// - backbone: a thin line through all beads
// - CTCF sites: larger red (▶) / blue (◀) spheres
// - cohesins: a ring (torus) around the two leg beads, green (moving) or orange (held by CTCF).
//   The legs are bonded ~0.6σ apart, so the ring sits on the base of the loop.
// - a faint wireframe sphere shows the confinement
//
// The simulation jiggles beads a lot between frames (that's Brownian motion). For a
// calmer picture we blend the displayed positions toward the true ones each frame.
// This is purely visual; the physics is unaffected.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FWD_COLOR, REV_COLOR, GENE_COLOR, ENHANCER_COLOR } from './track.js';
import { THEME, rainbowHue } from './theme.js';

const MAX_COHESINS = 64;
const MAX_SITES = 64;
const GREEN = new THREE.Color(THEME.leg);
const ORANGE = new THREE.Color(THEME.captured);

export class ChainView {
  constructor(container, { n, confinementRadius }) {
    this.n = n;
    this.container = container;
    this.smoothing = 0.35;            // 1 = no smoothing, smaller = calmer
    this.display = null;              // smoothed positions (Float32Array)

    // --- renderer, scene, camera
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(THEME.bg);
    this.scene.fog = new THREE.Fog(THEME.bg, confinementRadius * 3, confinementRadius * 6);   // depth cue
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
    this.camera.position.set(0, 0, confinementRadius * 3.6);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;   // smooth, slightly springy rotation

    this.scene.add(new THREE.HemisphereLight(0xc7d2fe, 0x1e1b4b, 1.4));   // cool sky, violet ground
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(10, 20, 15);
    this.scene.add(sun);

    // --- confinement sphere
    const cage = new THREE.Mesh(
      new THREE.SphereGeometry(confinementRadius, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0x8b9cc7, wireframe: true, transparent: true, opacity: 0.07 }));
    this.scene.add(cage);

    // --- beads
    this.beads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.5, 16, 12), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1 }), n);
    const color = new THREE.Color();
    for (let i = 0; i < n; i++) {
      // same hue mapping as the 1D track: 0° (red) → 300° (magenta)
      color.setHSL(rainbowHue(i, n) / 360, 0.85, 0.55);
      this.beads.setColorAt(i, color);
    }
    this.scene.add(this.beads);

    // --- backbone line
    this.lineGeom = new THREE.BufferGeometry();
    this.lineGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    this.scene.add(new THREE.Line(this.lineGeom, new THREE.LineBasicMaterial({ color: 0x475569 })));

    // --- CTCF markers
    this.sites = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.85, 16, 12),
      new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.85 }), MAX_SITES);
    this.sites.count = 0;
    this.scene.add(this.sites);

    // --- genes (dark) and enhancers (gold) from presets
    this.features = [];
    this.featureMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1.0, 16, 12), new THREE.MeshStandardMaterial({ roughness: 0.4 }), MAX_SITES);
    this.featureMesh.count = 0;
    this.scene.add(this.featureMesh);

    // --- cohesin rings. TorusGeometry lies in the xy plane (axis = z); we rotate each
    //     ring so its axis points from one leg to the other, so it encircles the loop base.
    this.rods = new THREE.InstancedMesh(
      new THREE.TorusGeometry(0.95, 0.2, 8, 24), new THREE.MeshStandardMaterial(), MAX_COHESINS);
    this.rods.count = 0;
    this.scene.add(this.rods);

    // scratch objects, reused every frame to avoid creating garbage
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._a = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 0, 1);   // torus axis

    // keep the canvas sized to its container
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Update geometry from a worker frame. `sites` = [{pos, orient}]. */
  update(frame, sites) {
    const target = frame.positions;
    if (!this.display) this.display = target.slice();
    const d = this.display, s = this.smoothing;
    for (let k = 0; k < d.length; k++) d[k] += s * (target[k] - d[k]);

    const m = this._m, v = this._v;
    for (let i = 0; i < this.n; i++) {
      m.makeTranslation(d[3 * i], d[3 * i + 1], d[3 * i + 2]);
      this.beads.setMatrixAt(i, m);
    }
    this.beads.instanceMatrix.needsUpdate = true;   // tell three.js to re-upload to the GPU

    this.lineGeom.attributes.position.array.set(d);
    this.lineGeom.attributes.position.needsUpdate = true;
    this.lineGeom.computeBoundingSphere();

    // CTCF sites
    const color = new THREE.Color();
    const ns = Math.min(sites.length, MAX_SITES);
    for (let k = 0; k < ns; k++) {
      const p = sites[k].pos;
      m.makeTranslation(d[3 * p], d[3 * p + 1], d[3 * p + 2]);
      this.sites.setMatrixAt(k, m);
      this.sites.setColorAt(k, color.set(sites[k].orient === '>' ? FWD_COLOR : REV_COLOR));
    }
    this.sites.count = ns;
    this.sites.instanceMatrix.needsUpdate = true;
    if (this.sites.instanceColor) this.sites.instanceColor.needsUpdate = true;

    // genes and enhancers
    const shown = this.features.filter((f) => f.type !== 'note').slice(0, MAX_SITES);
    shown.forEach((f, k) => {
      m.makeTranslation(d[3 * f.pos], d[3 * f.pos + 1], d[3 * f.pos + 2]);
      this.featureMesh.setMatrixAt(k, m);
      this.featureMesh.setColorAt(k, color.set(f.type === 'gene' ? GENE_COLOR : ENHANCER_COLOR));
    });
    this.featureMesh.count = shown.length;
    this.featureMesh.instanceMatrix.needsUpdate = true;
    if (this.featureMesh.instanceColor) this.featureMesh.instanceColor.needsUpdate = true;

    // cohesin rings at the midpoint of legs L and R
    let nr = 0;
    for (let k = 0; k < frame.L.length && nr < MAX_COHESINS; k++) {
      const l = frame.L[k], r = frame.R[k];
      if (l < 0) continue;
      this._a.set(d[3 * l], d[3 * l + 1], d[3 * l + 2]);
      this._b.set(d[3 * r], d[3 * r + 1], d[3 * r + 2]);
      v.subVectors(this._b, this._a);
      const len = v.length();
      this._q.setFromUnitVectors(this._up, v.divideScalar(len || 1));
      this._s.set(1, 1, 1);
      m.compose(this._a.add(this._b).multiplyScalar(0.5), this._q, this._s);
      this.rods.setMatrixAt(nr, m);
      this.rods.setColorAt(nr, frame.Ls[k] || frame.Rs[k] ? ORANGE : GREEN);
      nr++;
    }
    this.rods.count = nr;
    this.rods.instanceMatrix.needsUpdate = true;
    if (this.rods.instanceColor) this.rods.instanceColor.needsUpdate = true;
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
