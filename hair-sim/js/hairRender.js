// three.js rendering of generated hair: GPU ribbons with Kajiya-Kay anisotropic shading,
// a scalp "cap", and invisible depth-only occluders (skull / face / neck / shoulders).

import * as THREE from 'three';
import { skullMesh, bodyMesh } from './head.js';
import { CANONICAL_TRIS } from './canonicalFace.js';
import { CARD_ATLAS } from './hairGen.js';

/**
 * Shared hair-card alpha atlas (CC0, see assets/README.md). Loaded once; `atlasReady` resolves to true/false.
 * When it fails to load, hair is drawn from thin strands only.
 */
export const atlasState = { ok: false };
const atlasTex = new THREE.Texture();
atlasTex.flipY = false; // row 0 of the image = root end of the cards
atlasTex.colorSpace = THREE.NoColorSpace; // data, not colour
atlasTex.generateMipmaps = true;
atlasTex.minFilter = THREE.LinearMipmapLinearFilter;
atlasTex.magFilter = THREE.LinearFilter;
atlasTex.anisotropy = 8;
export const atlasReady = typeof Image === 'undefined' ? Promise.resolve(false) : new Promise((resolve) => {
  const img = new Image();
  img.onload = () => { atlasTex.image = img; atlasTex.needsUpdate = true; atlasState.ok = true; resolve(true); };
  img.onerror = () => { console.warn('hair atlas failed to load; falling back to thin strands'); resolve(false); };
  img.src = new URL('../assets/hair_atlas.png', import.meta.url).href;
});

const VERT = /* glsl */ `
attribute vec3 aTan;
attribute vec4 aP;               // x: side (-1..1)  y: t along strand (0..1)  z: strand random  w: arclength (cm)
attribute float aE;              // hairline fade factor of the strand's root (0 = invisible root, 1 = full)
#ifdef CARD
attribute vec4 aC;               // x: half-width (cm)  y: atlas column  z: atlas row  w: mirrored (0/1)
varying vec4 vC;
#endif
uniform float uWidth;
uniform float uTipThin;
uniform vec3 uLag;               // head-local secondary-motion offset (cm)
uniform vec3 uGravLocal;         // world "down" expressed in head-local space
uniform float uGravAmt;
varying vec3 vT;
varying vec3 vView;
varying vec4 vP;
varying vec3 vWorld;
varying float vE;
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
#ifdef CARD
  // a card grows out of its root as a narrow lock and widens along the strand; the alpha texture already tapers the tip
  float wd = aC.x * mix(0.88, 1.08, aP.y) * mix(0.3, 1.0, smoothstep(0.0, 7.0, aP.w));
  vC = aC;
#else
  float taper = mix(1.0, 1.0 - uTipThin, smoothstep(0.3, 1.0, aP.y));
  float wd = uWidth * (0.75 + 0.5 * aP.z) * taper;
#endif
  wp.xyz += sd * aP.x * wd;
  vT = T; vView = toCam; vP = aP; vWorld = wp.xyz; vE = aE;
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
#ifdef CARD
uniform sampler2D uAtlas;
uniform float uCardGain;
varying vec4 vC;
#endif
varying vec3 vT;
varying vec3 vView;
varying vec4 vP;
varying vec3 vWorld;
varying float vE;
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
  vec3 T = normalize(vT);
  vec3 V = normalize(vView);
  vec3 L = normalize(uLightDir);
  float side = vP.x, t = vP.y, rnd = vP.z;
  vec3 sideDir = normalize(cross(T, V) + 1e-5);
  vec3 nF = normalize(cross(sideDir, T));
#ifdef CARD
  float bend = 0.55;   // a card is a flat band: shade it like a shallow cylinder, not a thin strand
#else
  float bend = 1.0;
#endif
  vec3 N = normalize(nF * sqrt(max(0.0, 1.0 - bend * bend * side * side)) + sideDir * bend * side);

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
#ifdef CARD
  // one card = hundreds of fibres: per-card brightness jumps / light streaks read as square patches, so keep them subtle
  base *= mix(1.0, 0.82 + 0.36 * hash(rnd * 13.0 + 1.0), 0.3);
  base = mix(base, base * 1.55 + 0.03, streak * 0.25);
#else
  base *= 0.82 + 0.36 * hash(rnd * 13.0 + 1.0);
  base = mix(base, base * 1.55 + 0.03, streak);
#endif
  float ao = mix(0.78, 1.0, smoothstep(0.0, 0.3, t));

  vec3 col = base * (uAmbient * ao + uLightColor * diff * 0.95);
  col += uLightColor * (0.07 * s1 * normalize(base + 0.35) + 0.11 * s2 * normalize(base + 0.15)) * facing * ao;
  // thin-fibre translucency / rim from back light
  col += base * uLightColor * pow(1.0 - abs(dot(N, V)), 3.0) * 0.12;

#ifdef CARD
  float s01 = 0.5 + 0.5 * side;
  if (vC.w > 0.5) s01 = 1.0 - s01;
  vec2 cuv = vec2((vC.y + ATLAS_PU + (1.0 - 2.0 * ATLAS_PU) * s01) / ATLAS_COLS,
                  (vC.z + ATLAS_PV + (1.0 - 2.0 * ATLAS_PV) * t) / ATLAS_ROWS);
  float tx = texture2D(uAtlas, cuv).r;
  col *= 0.8 + 0.3 * tx;                       // slightly darker gaps between the strands of a card
  float a = clamp(tx * uCardGain, 0.0, 1.0) * (1.0 - smoothstep(0.78, 1.0, abs(side))) * smoothstep(0.8, 3.5, vP.w);
#else
  float a = 1.0 - smoothstep(0.6, 1.0, abs(side));
#endif
  a *= mix(vE, 1.0, smoothstep(0.0, 1.4, vP.w)); // soft hairline: roots near the forehead fade in over ~1 cm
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
uniform vec3 uSkin;
uniform vec3 uAmbient;
uniform vec3 uLightColor;
uniform vec3 uLightDir;
varying float vCover;
varying vec3 vN;
void main() {
  float d = max(dot(normalize(vN), normalize(uLightDir)) * 0.5 + 0.5, 0.0);
  // opacity: solid wherever there is hair (alpha-to-coverage stipples fractional alpha, which looked like dotted stubble);
  // darkness: coverage decides how far the colour goes from skin (shaved / stubble) to the root colour
  float alpha = smoothstep(0.03, 0.22, vCover);
  vec3 tone = mix(uSkin * 0.7, uRoot * 1.25, smoothstep(0.05, 0.55, vCover)); // buzzed areas read as dark stubble shadow
  vec3 col = tone * (uAmbient + uLightColor * d * 0.6);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class HairObject {
  constructor() {
    this.group = new THREE.Group();
    this.uniforms = {
      uColor: { value: new THREE.Color('#3a2316') },
      uRoot: { value: new THREE.Color('#1a100b') },
      uSkin: { value: new THREE.Color('#d9a98a') },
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
      uAtlas: { value: atlasTex },
      uCardGain: { value: 1.0 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      side: THREE.DoubleSide, alphaToCoverage: true, transparent: false,
    });
    const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
    this.cardMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      defines: { CARD: '', ATLAS_PU: f(CARD_ATLAS.padU), ATLAS_PV: f(CARD_ATLAS.padV), ATLAS_COLS: f(CARD_ATLAS.cols), ATLAS_ROWS: f(CARD_ATLAS.rows) },
      side: THREE.DoubleSide, alphaToCoverage: true, transparent: false,
    });
    this.capMaterial = new THREE.ShaderMaterial({
      vertexShader: CAP_VERT, fragmentShader: CAP_FRAG,
      uniforms: this.uniforms, side: THREE.DoubleSide, alphaToCoverage: true,
    });
    this.strands = null;
    this.cards = null;
    this.cap = null;
    this.band = null;
  }

  /**
   * Ribbon geometry for the strands listed in `ids` (null = all of them). With `card` = per-strand card data the
   * ribbons become textured hair cards of that half-width instead of thin strands.
   */
  _ribbons(hair, ids, card) {
    const { segs, pos, tan, arc, rnd } = hair;
    const count = ids ? ids.length : hair.count;
    const per = segs + 1;
    const nv = count * per * 2;
    const P = new Float32Array(nv * 3), Tn = new Float32Array(nv * 3), A = new Float32Array(nv * 4);
    const E = new Float32Array(nv);
    const C = card ? new Float32Array(nv * 4) : null;
    for (let i = 0; i < count; i++) {
      const s = ids ? ids[i] : i;
      const len = hair.slen[s] || 1;
      for (let k = 0; k < per; k++) {
        const src = (s * per + k) * 3;
        const t = arc[s * per + k] / len;
        for (let side = 0; side < 2; side++) {
          const v = (i * per + k) * 2 + side;
          const o = v * 3;
          P[o] = pos[src]; P[o + 1] = pos[src + 1]; P[o + 2] = pos[src + 2];
          Tn[o] = tan[src]; Tn[o + 1] = tan[src + 1]; Tn[o + 2] = tan[src + 2];
          const a = v * 4;
          A[a] = side === 0 ? -1 : 1; A[a + 1] = t; A[a + 2] = rnd[s]; A[a + 3] = arc[s * per + k];
          E[v] = hair.edge ? hair.edge[s] : 1;
          if (C) {
            const cell = card.cell[i];
            C[a] = card.halfWidth[i]; C[a + 1] = cell % CARD_ATLAS.cols; C[a + 2] = Math.floor(cell / CARD_ATLAS.cols); C[a + 3] = card.flip[i];
          }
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
    g.setAttribute('aE', new THREE.BufferAttribute(E, 1));
    if (C) g.setAttribute('aC', new THREE.BufferAttribute(C, 4));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -5), 90);
    const m = new THREE.Mesh(g, card ? this.cardMaterial : this.material);
    m.frustumCulled = false;
    m.renderOrder = 3;
    this.group.add(m);
    return m;
  }

  /** Replace geometry with freshly generated hair + cap. */
  setHair(hair, cap) {
    this.dispose(false);
    const withCards = atlasState.ok && hair.cards && hair.cards.count > 0;
    this.strands = this._ribbons(hair, withCards ? hair.thinIdx : null, null);
    if (withCards) this.cards = this._ribbons(hair, hair.cards.idx, hair.cards);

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
    for (const k of ['strands', 'cards', 'cap', 'band']) {
      const m = this[k];
      if (m) { this.group.remove(m); m.geometry.dispose(); if (k === 'band') m.material.dispose(); this[k] = null; }
    }
    if (all) { this.material.dispose(); this.cardMaterial.dispose(); this.capMaterial.dispose(); }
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

/**
 * Skin-coloured mannequin used by the 3D viewer and style thumbnails.
 * faceTex = { canvas, uv } (best frontal frame of the scan + the 468 landmarks' normalised image positions):
 * the photo is projected onto the scanned face mesh, fading to plain skin colour toward the silhouette where a
 * single frontal photo would be stretched.
 */
export function buildMannequin(head, skinHex = '#d9a98a', faceTex = null) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.62, metalness: 0, side: THREE.DoubleSide });
  const addMesh = (data, order = 0) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.renderOrder = order; group.add(m); return m;
  };
  addMesh(skullMesh(head, 48, 32, -0.35, { cutFace: true }));
  addMesh(bodyMesh(head));
  const fg = faceGeometry(head.points);
  let faceMat = mat;
  if (faceTex && faceTex.canvas && faceTex.uv) {
    fg.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(faceTex.uv), 2));
    const nrm = fg.getAttribute('normal');
    const w = new Float32Array(468);
    const ring = meshBorderRings();
    for (let i = 0; i < 468; i++) {
      const u = faceTex.uv[i * 2], v = faceTex.uv[i * 2 + 1];
      const inside = Math.min(smooth(0.01, 0.04, u), smooth(0.01, 0.04, 1 - u), smooth(0.01, 0.04, v), smooth(0.01, 0.04, 1 - v));
      // only where the face looks toward the (frontal) camera, and fading to plain skin over the last few mesh rings
      // at the border (forehead / jaw / ears), which hides the mask edge and the user's own hair baked into the photo
      w[i] = smooth(0.25, 0.78, nrm.getZ(i)) * inside * smooth(0.5, 4.5, ring[i]);
    }
    fg.setAttribute('aW', new THREE.BufferAttribute(w, 1));
    const tex = new THREE.CanvasTexture(faceTex.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    faceMat = mat.clone();
    faceMat.map = tex;
    faceMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aW;\nvarying float vW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = aW;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vW;')
        .replace('#include <map_fragment>', '#ifdef USE_MAP\n vec4 faceTexel = texture2D( map, vMapUv );\n diffuseColor.rgb = mix( diffuseColor.rgb, faceTexel.rgb, vW );\n#endif');
    };
    group.userData.faceTexture = tex;
  }
  const face = new THREE.Mesh(fg, faceMat);
  group.add(face);
  group.userData.material = mat;
  group.userData.faceMaterial = faceMat;
  return group;
}

let _rings = null;
/** Number of triangle edges from each face-mesh vertex to the mesh border (0 = on the border). */
function meshBorderRings() {
  if (_rings) return _rings;
  const cnt = new Map(), nb = Array.from({ length: 468 }, () => new Set());
  const T = CANONICAL_TRIS;
  for (let i = 0; i < T.length; i += 3) {
    for (const [a, b] of [[T[i], T[i + 1]], [T[i + 1], T[i + 2]], [T[i + 2], T[i]]]) {
      const k = a < b ? a * 1000 + b : b * 1000 + a;
      cnt.set(k, (cnt.get(k) || 0) + 1);
      nb[a].add(b); nb[b].add(a);
    }
  }
  const ring = new Int16Array(468).fill(99);
  let q = [];
  for (const [k, c] of cnt) if (c === 1) {
    for (const v of [Math.floor(k / 1000), k % 1000]) if (ring[v] !== 0) { ring[v] = 0; q.push(v); }
  }
  while (q.length) {
    const nx = [];
    for (const v of q) for (const u of nb[v]) if (ring[u] > ring[v] + 1) { ring[u] = ring[v] + 1; nx.push(u); }
    q = nx;
  }
  return (_rings = ring);
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
