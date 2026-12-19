// A render stage = renderer + scene + camera + head group + hair. Used in two modes:
//   'ar'     : transparent canvas over the camera video; camera matches MediaPipe's pinhole model
//   'viewer' : orbitable 3D view of the scanned head wearing the hair, on a mannequin
// The same class also renders the style thumbnails.

import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/OrbitControls.js';
import { HairObject, buildOccluders, buildMannequin } from './hairRender.js';
import { generateHair, scalpCap } from './hairGen.js';
import { resolveStyle } from './hairStyles.js';
import { poseToArray, FOV_V_DEG } from './geometry.js';

export class HairStage {
  constructor({ canvas, mode = 'viewer', width = 640, height = 480, transparent = false, pixelRatio }) {
    this.mode = mode;
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: mode === 'ar' || transparent, preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, mode === 'ar' || transparent ? 0 : 1);
    this.scene = new THREE.Scene();
    this.head = null;
    this.hair = new HairObject();
    this.headGroup = new THREE.Group();
    this.headGroup.matrixAutoUpdate = false;
    this.scene.add(this.headGroup);
    this.headGroup.add(this.hair.group);
    this.occluders = null;
    this.mannequin = null;
    this.hairData = null;
    this.motion = { lag: new THREE.Vector3(), vel: new THREE.Vector3(), prevPt: null, prevR: null };
    this.lastStyle = null;

    if (mode === 'ar') {
      this.camera = new THREE.PerspectiveCamera(FOV_V_DEG, width / height, 1, 600);
    } else {
      this.camera = new THREE.PerspectiveCamera(28, width / height, 5, 800);
      this.camera.position.set(34, 12, 78);
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.target.set(0, 0, -2);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.minDistance = 35;
      this.controls.maxDistance = 160;
      this.controls.update();
      this.scene.background = new THREE.Color(0x232830);
      this.scene.add(new THREE.HemisphereLight(0xffffff, 0x55606b, 1.15));
      const key = new THREE.DirectionalLight(0xffffff, 2.0);
      key.position.set(0.5, 0.8, 0.9).multiplyScalar(60);
      this.scene.add(key);
      this.hair.setLight(new THREE.Vector3(0.5, 0.8, 0.9), new THREE.Color(1.0, 0.97, 0.92), new THREE.Color(0.42, 0.43, 0.46));
    }
    this.resize(width, height);
  }

  resize(w, h) {
    this.width = w; this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** (Re)build occluders / mannequin for a (new) head model. */
  setHeadModel(head, skinHex, faceTex = null) {
    this.head = head;
    this.hair.uniforms.uSkin.value.set(skinHex || '#d9a98a');
    if (this.occluders) { this.headGroup.remove(this.occluders); disposeTree(this.occluders); this.occluders = null; }
    if (this.mannequin) {
      this.headGroup.remove(this.mannequin);
      this.mannequin.userData.faceTexture?.dispose();
      disposeTree(this.mannequin); this.mannequin = null;
    }
    if (this.mode === 'ar') {
      this.occluders = buildOccluders(head);
      this.headGroup.add(this.occluders);
    } else {
      this.mannequin = buildMannequin(head, skinHex, faceTex);
      this.headGroup.add(this.mannequin);
    }
    if (this.lastStyle) this.setStyle(this.lastStyle.id, this.lastStyle.opts);
  }

  setSkin(hex) {
    this.hair.uniforms.uSkin.value.set(hex);
    if (this.mannequin) {
      this.mannequin.userData.material.color.set(hex);
      this.mannequin.userData.faceMaterial?.color.set(hex);
    }
  }

  /** Generate hair for this stage's head. Returns a bundle that can be applied to several stages. */
  makeBundle(id, opts = {}) {
    const style = resolveStyle(id);
    const t0 = performance.now();
    const hair = generateHair(style, this.head, opts);
    const cap = scalpCap(style, this.head, opts);
    return { id, opts, style, hair, cap, genMs: performance.now() - t0 };
  }

  applyBundle(b) {
    this.lastStyle = b ? { id: b.id, opts: b.opts } : null;
    if (!b) { this.hair.dispose(false); this.hairData = null; return; }
    const { hair, cap, style, opts } = b;
    this.hair.setHair(hair, cap);
    this.hairData = hair;
    // short hair is stiff: only long hair re-hangs when the head tilts
    const maxLen = hair.slen.reduce((m, v) => Math.max(m, v), 0);
    this.hair.uniforms.uGravAmt.value = Math.min(0.9, Math.max(0.02, (maxLen - 7) / 26));
    this.hair.uniforms.uShine.value = style.shine * (opts.shine ?? 1);
    this.hair.uniforms.uWidth.value = 0.085 * style.thick;
    this.hair.uniforms.uTipThin.value = style.tipThin;
    this.lastGenMs = b.genMs;
  }

  setStyle(id, opts = {}) {
    if (!this.head) return;
    if (!id || id === 'none') { this.applyBundle(null); return; }
    this.applyBundle(this.makeBundle(id, opts));
  }

  setColor(hex, highlights) { this.hair.setColor(hex, highlights); }

  setPose(pose) {
    this.headGroup.matrix.fromArray(poseToArray(pose));
    this.headGroup.matrixWorldNeedsUpdate = true;
  }

  /** Advance the hair's secondary motion from the head pose (AR mode). dt in seconds. */
  stepMotion(pose, dt) {
    const m = this.motion;
    const u = this.hair.uniforms;
    // gravity direction in head-local space: R^T (0,-1,0)
    const R = pose.R;
    u.uGravLocal.value.set(-R[3], -R[4], -R[5]);
    // velocity of a point inside the hair mass, from successive poses
    const pt = [0, 3, -9];
    const cam = [
      R[0] * pt[0] + R[1] * pt[1] + R[2] * pt[2] + pose.t[0],
      R[3] * pt[0] + R[4] * pt[1] + R[5] * pt[2] + pose.t[1],
      R[6] * pt[0] + R[7] * pt[1] + R[8] * pt[2] + pose.t[2],
    ];
    if (m.prevPt && dt > 1e-4 && dt < 0.3) {
      const v = [(cam[0] - m.prevPt[0]) / dt, (cam[1] - m.prevPt[1]) / dt, (cam[2] - m.prevPt[2]) / dt];
      // to head-local
      const vl = new THREE.Vector3(
        R[0] * v[0] + R[3] * v[1] + R[6] * v[2],
        R[1] * v[0] + R[4] * v[1] + R[7] * v[2],
        R[2] * v[0] + R[5] * v[1] + R[8] * v[2],
      );
      const target = vl.multiplyScalar(-0.14);
      if (target.length() > 9) target.setLength(9);
      // critically-damped-ish spring toward the target
      const w0 = 11, zeta = 0.55;
      const sub = Math.max(1, Math.ceil(dt / 0.008));
      const h = dt / sub;
      for (let i = 0; i < sub; i++) {
        const acc = target.clone().sub(m.lag).multiplyScalar(w0 * w0).addScaledVector(m.vel, -2 * zeta * w0);
        m.vel.addScaledVector(acc, h);
        m.lag.addScaledVector(m.vel, h);
      }
      u.uLag.value.copy(m.lag);
    }
    m.prevPt = cam;
  }

  setViewMode(preset) {
    if (this.mode !== 'viewer') return;
    const d = 80;
    const T = this.controls.target;
    const presets = { front: [0, 6, d], left: [d, 6, -2], right: [-d, 6, -2], back: [0, 8, -d], threeQuarter: [d * 0.55, 14, d * 0.85] };
    const v = presets[preset] || presets.front;
    this.camera.position.set(v[0] + T.x, v[1] + T.y, v[2] + T.z);
    this.controls.update();
  }

  render() {
    if (this.controls) this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  toDataURL(type = 'image/png') { this.render(); return this.renderer.domElement.toDataURL(type); }

  dispose() {
    this.hair.dispose();
    if (this.occluders) disposeTree(this.occluders);
    if (this.mannequin) disposeTree(this.mannequin);
    this.renderer.dispose();
  }
}

function disposeTree(o) {
  o.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
    if (c.material && !Array.isArray(c.material)) c.material.dispose?.();
  });
}
