// three.js rendering of generated hair: GPU ribbons with Kajiya-Kay anisotropic shading,
// a scalp "cap", and invisible depth-only occluders (skull / face / neck / shoulders).

import * as THREE from 'three';
import { skullMesh, bodyMesh } from './head.js';
import { CANONICAL_TRIS } from './canonicalFace.js';

const VERT = /* glsl */ `
attribute vec3 aTan;
attribute vec4 aP;               // x: side (-1..1)  y: t along strand (0..1)  z: strand random  w: arclength (cm)
uniform float uWidth;
uniform float uTipThin;
uniform vec3 uLag;               // head-local secondary-motion offset (cm)
uniform vec3 uGravLocal;         // world "down" expressed in head-local space
uniform float uGravAmt;
varying vec3 vT;
varying vec3 vView;
varying vec4 vP;
varying vec3 vWorld;
void main() {
  float s = aP.w;
  vec3 pl = position;
  // secondary motion in head-local space, zero at the root and growing along the strand:
  //  - inertial lag (uLag = displacement in cm at s = 20 cm)
  //  - gravity: when the head tilts, long hair keeps hanging along world "down" (uGravLocal)
  float sf = smoothstep(0.5, 6.0, s);
  vec3 dg = uGravLocal - vec3(0.0, -1.0, 0.0);
  dg *= min(1.0, 0.9 / max(length(dg), 1e-3));
  pl += uLag * (s / 20.0) * (s / 20.0) * sf;
  pl += dg * s * uGravAmt * sf * clamp(s / 14.0, 0.0, 1.0);
  vec4 wp = modelMatrix * vec4(pl, 1.0);
  vec3 T = normalize(mat3(modelMatrix) * aTan);
  vec3 toCam = normalize(cameraPosition - wp.xyz);
  vec3 sd = cross(T, toCam);
  float l = length(sd);
  sd = l > 1e-4 ? sd / l : vec3(1.0, 0.0, 0.0);
  float taper = mix(1.0, 1.0 - uTipThin, smoothstep(0.3, 1.0, aP.y));
  float wd = uWidth * (0.75 + 0.5 * aP.z) * taper;
  wp.xyz += sd * aP.x * wd;
  vT = T; vView = toCam; vP = aP; vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uRoot;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform float uShine;
uniform float uHighlights;
varying vec3 vT;
varying vec3 vView;
varying vec4 vP;
varying vec3 vWorld;
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
  vec3 T = normalize(vT);
  vec3 V = normalize(vView);
  vec3 L = normalize(uLightDir);
  float side = vP.x, t = vP.y, rnd = vP.z;
  vec3 sideDir = normalize(cross(T, V) + 1e-5);
  vec3 nF = normalize(cross(sideDir, T));
  vec3 N = normalize(nF * sqrt(max(0.0, 1.0 - side * side)) + sideDir * side);

  // --- diffuse: Kajiya-Kay (hair is a cylinder) blended with a soft Lambert wrap
  float TL = dot(T, L);
  float kk = sqrt(max(0.0, 1.0 - TL * TL));
  float lam = max(dot(N, L) * 0.6 + 0.4, 0.0);
  float diff = mix(kk, lam, 0.4);

  // --- two shifted specular lobes (primary: white, secondary: tinted + broader)
  vec3 H = normalize(L + V);
  float n1 = (hash(rnd * 91.7) - 0.5) * 0.05;
  float n2 = (hash(rnd * 37.3) - 0.5) * 0.08;
  vec3 T1 = normalize(T + N * (-0.06 + n1));
  vec3 T2 = normalize(T + N * (0.10 + n2));
  float th1 = dot(T1, H), th2 = dot(T2, H);
  float s1 = pow(sqrt(max(0.0, 1.0 - th1 * th1)), 300.0 * uShine);
  float s2 = pow(sqrt(max(0.0, 1.0 - th2 * th2)), 90.0 * uShine);
  // highlights only where the strand faces the light (avoid light leaking from behind the head)
  float facing = smoothstep(-0.1, 0.4, dot(N, L));

  // --- colour: dark roots, per-strand variation, optional lighter streaks
  float streak = step(0.86, hash(floor(rnd * 40.0) + 3.0)) * uHighlights;
  vec3 base = mix(uRoot, uColor, smoothstep(0.0, 0.42, t));
  base *= 0.82 + 0.36 * hash(rnd * 13.0 + 1.0);
  base = mix(base, base * 1.55 + 0.03, streak);
  float ao = mix(0.78, 1.0, smoothstep(0.0, 0.3, t));

  vec3 col = base * (uAmbient * ao + uLightColor * diff * 0.95);
  col += uLightColor * (0.07 * s1 * normalize(base + 0.35) + 0.11 * s2 * normalize(base + 0.15)) * facing * ao;
  // thin-fibre translucency / rim from back light
  col += base * uLightColor * pow(1.0 - abs(dot(N, V)), 3.0) * 0.12;

  float a = 1.0 - smoothstep(0.6, 1.0, abs(side));
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const CAP_VERT = /* glsl */ `
attribute float aCover;
varying float vCover;
varying vec3 vN;
void main() {
  vCover = aCover;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}`;
const CAP_FRAG = /* glsl */ `
uniform vec3 uRoot;
uniform vec3 uAmbient;
uniform vec3 uLightColor;
uniform vec3 uLightDir;
varying float vCover;
varying vec3 vN;
void main() {
  float d = max(dot(normalize(vN), normalize(uLightDir)) * 0.5 + 0.5, 0.0);
  vec3 col = uRoot * 1.25 * (uAmbient + uLightColor * d * 0.6);
  gl_FragColor = vec4(col, vCover);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class HairObject {
  constructor() {
    this.group = new THREE.Group();
    this.uniforms = {
      uColor: { value: new THREE.Color('#3a2316') },
      uRoot: { value: new THREE.Color('#1a100b') },
      uLightDir: { value: new THREE.Vector3(0.3, 0.7, 0.7).normalize() },
      uLightColor: { value: new THREE.Color(1.0, 0.97, 0.92) },
      uAmbient: { value: new THREE.Color(0.38, 0.38, 0.4) },
      uShine: { value: 1 },
      uHighlights: { value: 0.6 },
      uWidth: { value: 0.085 },
      uTipThin: { value: 0.55 },
      uLag: { value: new THREE.Vector3() },
      uGravLocal: { value: new THREE.Vector3(0, -1, 0) },
      uGravAmt: { value: 0.5 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      side: THREE.DoubleSide, alphaToCoverage: true, transparent: false,
    });
    this.capMaterial = new THREE.ShaderMaterial({
      vertexShader: CAP_VERT, fragmentShader: CAP_FRAG,
      uniforms: this.uniforms, side: THREE.DoubleSide, alphaToCoverage: true,
    });
    this.strands = null;
    this.cap = null;
    this.band = null;
  }

  /** Replace geometry with freshly generated hair + cap. */
  setHair(hair, cap) {
    this.dispose(false);
    const { count, segs, pos, tan, arc, rnd } = hair;
    const per = segs + 1;
    const nv = count * per * 2;
    const P = new Float32Array(nv * 3), Tn = new Float32Array(nv * 3), A = new Float32Array(nv * 4);
    for (let s = 0; s < count; s++) {
      const len = hair.slen[s] || 1;
      for (let k = 0; k < per; k++) {
        const src = (s * per + k) * 3;
        const t = arc[s * per + k] / len;
        for (let side = 0; side < 2; side++) {
          const v = (s * per + k) * 2 + side;
          const o = v * 3;
          P[o] = pos[src]; P[o + 1] = pos[src + 1]; P[o + 2] = pos[src + 2];
          Tn[o] = tan[src]; Tn[o + 1] = tan[src + 1]; Tn[o + 2] = tan[src + 2];
          const a = v * 4;
          A[a] = side === 0 ? -1 : 1; A[a + 1] = t; A[a + 2] = rnd[s]; A[a + 3] = arc[s * per + k];
        }
      }
    }
    const idx = new Uint32Array(count * segs * 6);
    let q = 0;
    for (let s = 0; s < count; s++) {
      for (let k = 0; k < segs; k++) {
        const a = (s * per + k) * 2;
        idx[q++] = a; idx[q++] = a + 1; idx[q++] = a + 2;
        idx[q++] = a + 1; idx[q++] = a + 3; idx[q++] = a + 2;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('aTan', new THREE.BufferAttribute(Tn, 3));
    g.setAttribute('aP', new THREE.BufferAttribute(A, 4));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -5), 90);
    this.strands = new THREE.Mesh(g, this.material);
    this.strands.frustumCulled = false;
    this.strands.renderOrder = 3;
    this.group.add(this.strands);

    if (cap) {
      const cg = new THREE.BufferGeometry();
      cg.setAttribute('position', new THREE.BufferAttribute(cap.positions, 3));
      cg.setAttribute('aCover', new THREE.BufferAttribute(cap.coverage, 1));
      cg.setIndex(new THREE.BufferAttribute(cap.indices, 1));
      cg.computeVertexNormals();
      this.cap = new THREE.Mesh(cg, this.capMaterial);
      this.cap.frustumCulled = false;
      this.cap.renderOrder = 2;
      this.group.add(this.cap);
    }
    // hair tie
    if (hair.gather?.tie) {
      const t = hair.gather.tie;
      const tg = new THREE.TorusGeometry(hair.gather.kind === 'bun' ? 1.0 : 1.05, 0.22, 8, 20);
      this.band = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: '#2a2024', roughness: 0.6 }));
      this.band.position.set(t[0], t[1], t[2]);
      const n = hair.gather.kind === 'bun' ? new THREE.Vector3(...hair.gather.bunCenter).sub(this.band.position) : new THREE.Vector3(0, -0.4, -1);
      this.band.lookAt(this.band.position.clone().add(n.normalize()));
      this.band.renderOrder = 4;
      this.group.add(this.band);
    }
  }

  setColor(hex, highlights = 0.6) {
    const c = new THREE.Color(hex);
    this.uniforms.uColor.value.copy(c);
    const hsl = {}; c.getHSL(hsl);
    this.uniforms.uRoot.value.setHSL(hsl.h, Math.min(1, hsl.s * 1.05), hsl.l * 0.66);
    this.uniforms.uHighlights.value = highlights;
  }

  /** dir / color / ambient: arrays [x,y,z] / [r,g,b] (linear). */
  setLight(dir, color, ambient) {
    const d = dir && (dir.isVector3 ? dir : new THREE.Vector3(...dir));
    if (d) this.uniforms.uLightDir.value.copy(d).normalize();
    if (color) this.uniforms.uLightColor.value.set(...(color.isColor ? [color.r, color.g, color.b] : color));
    if (ambient) this.uniforms.uAmbient.value.set(...(ambient.isColor ? [ambient.r, ambient.g, ambient.b] : ambient));
  }

  dispose(all = true) {
    for (const k of ['strands', 'cap', 'band']) {
      const m = this[k];
      if (m) { this.group.remove(m); m.geometry.dispose(); if (k === 'band') m.material.dispose(); this[k] = null; }
    }
    if (all) { this.material.dispose(); this.capMaterial.dispose(); }
  }
}

/** Invisible depth-only occluders so hair behind the head/face/body is hidden. */
export function buildOccluders(head) {
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const mk = (geom, order) => { const m = new THREE.Mesh(geom, mat); m.renderOrder = order; m.frustumCulled = false; group.add(m); return m; };

  const sm = skullMesh(head, 48, 32, -0.2);
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.BufferAttribute(sm.positions, 3));
  sg.setIndex(new THREE.BufferAttribute(sm.indices, 1));
  mk(sg, 0);

  const bm = bodyMesh(head);
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.BufferAttribute(bm.positions, 3));
  bg.setIndex(new THREE.BufferAttribute(bm.indices, 1));
  mk(bg, 0);

  const fg = faceGeometry(head.points);
  mk(fg, 0);
  return group;
}

export function faceGeometry(points) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(points.subarray ? points.subarray(0, 468 * 3) : points.slice(0, 468 * 3)), 3));
  g.setIndex(new THREE.BufferAttribute(Uint16Array.from(CANONICAL_TRIS), 1));
  g.computeVertexNormals();
  return g;
}

/** Skin-coloured mannequin used by the 3D viewer and style thumbnails. */
export function buildMannequin(head, skinHex = '#d9a98a') {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.62, metalness: 0, side: THREE.DoubleSide });
  const addMesh = (data, order = 0) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.renderOrder = order; group.add(m); return m;
  };
  addMesh(skullMesh(head, 48, 32, -0.35));
  addMesh(bodyMesh(head));
  const fg = faceGeometry(head.points);
  const face = new THREE.Mesh(fg, mat);
  group.add(face);
  group.userData.material = mat;
  return group;
}
