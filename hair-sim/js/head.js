// Parametric head model in MediaPipe canonical head space (cm), built from the (fused) face landmarks.
//
// The face mesh only covers the front of the head, so the cranium, neck and shoulders are *proxies*:
//  - cranium : egg-shaped ellipsoid (taller above the widest plane than below) fitted so that it passes
//              just behind the forehead landmark, with width from the cheek/ear landmarks and depth/height
//              from adult head-proportion priors (approximate - could not be verified against ANSUR II
//              tables in this session, so they are exposed as tunables in `PRIORS`).
//  - neck / shoulders : cylinder + ellipsoid placed relative to chin / face length.
//  - face : a height-map z(x,y) rasterised from the scanned triangle mesh so hair can rest on the forehead.
// These proxies are used (1) as collision geometry when growing hair and (2) as invisible depth-only
// occluders when rendering, so hair that passes behind the head is hidden by the head.

import { CANONICAL_XYZ, CANONICAL_TRIS } from './canonicalFace.js';
import { LM } from './faceAnalysis.js';
import { clamp, smoothstep, lerp, DEG } from './geometry.js';

/** Approximate adult head-proportion priors, relative to the measured face. Tunable. */
export const PRIORS = {
  rxOverCheekW: 0.485,     // cranium half-width / zygomatic width
  equatorAboveEar: 0.15,   // (widest plane - ear level) / face length
  vertexAboveBrowTop: 0.305, // (vertex - forehead-top landmark) / face length
  lowerRadius: 8.5,        // cm below the equator plane
  headLength: 18.9,        // glabella -> back of head (cm, canonical units)
  neckRadiusOverCheekW: 0.36,
};

const T = 1e9;

export function buildHead(points = CANONICAL_XYZ) {
  const g = (i, k) => points[i * 3 + k];
  const cheekW = Math.abs(g(LM.cheekR, 0) - g(LM.cheekL, 0));
  const yTop = g(LM.foreheadTop, 1), zTop = g(LM.foreheadTop, 2);
  const yChin = g(LM.chin, 1);
  const yEar = (g(LM.earR, 1) + g(LM.earL, 1)) / 2;
  const zNasion = g(LM.nasion, 2);
  const faceL = yTop - yChin;
  const s = cheekW / 15.49; // size relative to the canonical face

  // ---- cranium ----
  const rx = PRIORS.rxOverCheekW * cheekW;
  const ye = yEar + PRIORS.equatorAboveEar * faceL;
  const vertexY = yTop + PRIORS.vertexAboveBrowTop * faceL;
  const ryUp = vertexY - ye;
  const ryDn = PRIORS.lowerRadius * s;
  const zFront = zTop - 0.25 * s;
  const zBack = zNasion + 0.5 - PRIORS.headLength * (0.5 + 0.5 * s);
  const q = Math.sqrt(1 - ((yTop - ye) / ryUp) ** 2);
  const rz = (zFront - zBack) / (1 + q);
  const cz = zBack + rz;
  const skull = { cx: 0, cy: ye, cz, rx, ryUp, ryDn, rz };

  // ---- neck & shoulders ----
  const neck = { x: 0, z: cz + 1.9 * s, r: PRIORS.neckRadiusOverCheekW * cheekW, yTop: yEar - 1.2 * s };
  const neckBaseY = yChin - 0.55 * faceL;
  const shoulders = { cx: 0, cy: neckBaseY - 0.8 * faceL, cz: neck.z - 1.5 * s, rx: 1.55 * cheekW, ry: 0.8 * faceL, rz: 0.6 * faceL };

  // ---- reference levels (y, cm) hairstyles are cut at ----
  const yBrow = (g(LM.browR, 1) + g(LM.browL, 1)) / 2;
  const levels = {
    top: vertexY,
    hairline: yTop + 0.1 * faceL,
    brow: yBrow,
    eye: (g(LM.eyeOutR, 1) + g(LM.eyeOutL, 1)) / 2,
    nose: g(LM.noseTip, 1),
    lip: g(LM.upperLip, 1),
    jaw: (g(LM.jawR, 1) + g(LM.jawL, 1)) / 2,
    chin: yChin,
    neck: yChin - 0.22 * faceL,
    shoulder: neckBaseY + 0.02 * faceL,
    collarbone: neckBaseY - 0.22 * faceL,
    bust: neckBaseY - 0.55 * faceL,
    midback: neckBaseY - 1.05 * faceL,
  };

  // ---- front hairline polyline (|x| -> y) ----
  const yTri = levels.hairline;
  const hl = [
    [0, yTri], [3.2 * s, yTri - 0.3], [5.0 * s, yTri - 1.7 * s], [6.2 * s, yTri - 4.0 * s], [7.0 * s, yEar + 1.4 * s],
  ];

  // ---- face height-map ----
  const face = buildFaceMap(points);

  const head = { skull, neck, shoulders, levels, face, cheekW, faceL, s, yEar, hairlineTable: hl, points };

  // ---------- methods ----------
  head.hairlineY = (ax) => {
    ax = Math.abs(ax);
    if (ax >= hl[hl.length - 1][0]) return hl[hl.length - 1][1];
    for (let i = 0; i < hl.length - 1; i++) {
      if (ax <= hl[i + 1][0]) {
        const t = (ax - hl[i][0]) / (hl[i + 1][0] - hl[i][0]);
        return lerp(hl[i][1], hl[i + 1][1], smoothstep(0, 1, t));
      }
    }
    return hl[0][1];
  };

  head.azimuth = (p) => Math.atan2(p[0], p[2] - skull.cz) / DEG;

  /** Is a scalp point inside the area where hair grows (above hairline, nape, sideburns)? */
  head.inHairRegion = (p) => {
    if (p[2] > skull.cz + 0.5) return p[1] >= head.hairlineY(p[0]);
    const a = Math.abs(head.azimuth(p));
    const yN = lerp(yEar - 1.8 * s, yEar - 6.0 * s, smoothstep(90, 150, a));
    return p[1] >= yN;
  };

  head.inEarZone = (p) =>
    Math.abs(p[0]) > 5.5 * s && p[1] > yEar - 2.2 * s && p[1] < yEar + 4.2 * s && p[2] > skull.cz - 4.4 * s && p[2] < skull.cz + 1.9 * s;

  /** Point on the cranium surface; a = azimuth (rad, 0 = front, +pi/2 = +x), e = elevation (rad). */
  head.surfacePoint = (a, e, offset = 0, out = [0, 0, 0]) => {
    const ce = Math.cos(e), se = Math.sin(e);
    const ry = se >= 0 ? skull.ryUp : skull.ryDn;
    out[0] = skull.cx + (skull.rx + offset) * ce * Math.sin(a);
    out[1] = skull.cy + (ry + offset) * se;
    out[2] = skull.cz + (skull.rz + offset) * ce * Math.cos(a);
    return out;
  };

  /** Outward unit normal of the (offset) cranium at a surface point. */
  head.skullNormal = (p, out = [0, 0, 0]) => {
    const dx = p[0] - skull.cx, dy = p[1] - skull.cy, dz = p[2] - skull.cz;
    const ry = dy >= 0 ? skull.ryUp : skull.ryDn;
    let nx = dx / (skull.rx * skull.rx), ny = dy / (ry * ry), nz = dz / (skull.rz * skull.rz);
    const l = Math.hypot(nx, ny, nz) || 1;
    out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
    return out;
  };

  /** Push p out of the cranium inflated by margin m (cm). Mutates p. Returns true if moved. */
  head.collideSkull = (p, m) => {
    const dx = p[0] - skull.cx, dy = p[1] - skull.cy, dz = p[2] - skull.cz;
    const ry = (dy >= 0 ? skull.ryUp : skull.ryDn) + m;
    const f = (dx / (skull.rx + m)) ** 2 + (dy / ry) ** 2 + (dz / (skull.rz + m)) ** 2;
    if (f >= 1) return false;
    const k = 1 / Math.sqrt(Math.max(f, 1e-8));
    p[0] = skull.cx + dx * k; p[1] = skull.cy + dy * k; p[2] = skull.cz + dz * k;
    return true;
  };

  head.collideNeck = (p, m) => {
    if (p[1] > neck.yTop) return false;
    const dx = p[0] - neck.x, dz = p[2] - neck.z;
    const d = Math.hypot(dx, dz), r = neck.r + m;
    if (d >= r) return false;
    const k = r / Math.max(d, 1e-6);
    p[0] = neck.x + dx * k; p[2] = neck.z + dz * k;
    return true;
  };

  head.collideShoulders = (p, m) => {
    const S = shoulders;
    const dx = p[0] - S.cx, dy = p[1] - S.cy, dz = p[2] - S.cz;
    const f = (dx / (S.rx + m)) ** 2 + (dy / (S.ry + m)) ** 2 + (dz / (S.rz + m)) ** 2;
    if (f >= 1 || dy < 0) return false; // only the top half acts as a shoulder surface
    const k = 1 / Math.sqrt(Math.max(f, 1e-8));
    p[0] = S.cx + dx * k; p[1] = S.cy + dy * k; p[2] = S.cz + dz * k;
    return true;
  };

  head.collideFace = (p, m) => {
    const zf = face.z(p[0], p[1]);
    if (zf < -T) return false;
    if (p[2] > zf - 1.6 && p[2] < zf + m) { p[2] = zf + m; return true; }
    return false;
  };

  /** All colliders. Returns true if p moved. */
  head.collide = (p, m, { body = true } = {}) => {
    let moved = head.collideSkull(p, m);
    if (body) {
      moved = head.collideNeck(p, m) || moved;
      moved = head.collideShoulders(p, m) || moved;
    }
    moved = head.collideFace(p, m) || moved;
    return moved;
  };

  return head;
}

/** Rasterise the front-facing face mesh into a z(x,y) height-map. */
function buildFaceMap(points) {
  const X0 = -10, X1 = 10, Y0 = -12, Y1 = 11, step = 0.2;
  const nx = Math.round((X1 - X0) / step) + 1, ny = Math.round((Y1 - Y0) / step) + 1;
  const zmap = new Float32Array(nx * ny).fill(-T * 2);
  for (let t = 0; t < CANONICAL_TRIS.length; t += 3) {
    const a = CANONICAL_TRIS[t] * 3, b = CANONICAL_TRIS[t + 1] * 3, c = CANONICAL_TRIS[t + 2] * 3;
    const ax = points[a], ay = points[a + 1], az = points[a + 2];
    const bx = points[b], by = points[b + 1], bz = points[b + 2];
    const cx = points[c], cy = points[c + 1], cz = points[c + 2];
    const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx), miny = Math.min(ay, by, cy), maxy = Math.max(ay, by, cy);
    const i0 = Math.max(0, Math.floor((minx - X0) / step)), i1 = Math.min(nx - 1, Math.ceil((maxx - X0) / step));
    const j0 = Math.max(0, Math.floor((miny - Y0) / step)), j1 = Math.min(ny - 1, Math.ceil((maxy - Y0) / step));
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-9) continue;
    for (let j = j0; j <= j1; j++) {
      const y = Y0 + j * step;
      for (let i = i0; i <= i1; i++) {
        const x = X0 + i * step;
        const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den;
        const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
        const z = l1 * az + l2 * bz + l3 * cz;
        const k = j * nx + i;
        if (z > zmap[k]) zmap[k] = z;
      }
    }
  }
  const sample = (x, y) => {
    const fx = (x - X0) / step, fy = (y - Y0) / step;
    const i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i >= nx - 1 || j >= ny - 1) return -T * 2;
    const tx = fx - i, ty = fy - j;
    const z00 = zmap[j * nx + i], z10 = zmap[j * nx + i + 1], z01 = zmap[(j + 1) * nx + i], z11 = zmap[(j + 1) * nx + i + 1];
    if (z00 < -T || z10 < -T || z01 < -T || z11 < -T) return Math.max(z00, z10, z01, z11);
    return lerp(lerp(z00, z10, tx), lerp(z01, z11, tx), ty);
  };
  return { z: sample, nx, ny, step, X0, Y0, zmap };
}

/** Indexed triangle mesh of the cranium (for occluder + mannequin). */
export function skullMesh(head, nA = 48, nE = 32, offset = 0, { cutFace = false } = {}) {
  const pos = [], idx = [];
  const p = [0, 0, 0];
  for (let j = 0; j <= nE; j++) {
    const e = -Math.PI * 0.5 * 0.92 + (j / nE) * (Math.PI * 0.5 + Math.PI * 0.5 * 0.92);
    for (let i = 0; i <= nA; i++) {
      const a = (i / nA) * Math.PI * 2;
      head.surfacePoint(a, e, offset, p);
      pos.push(p[0], p[1], p[2]);
    }
  }
  // cutFace: the cranium proxy bulges in front of the recessed eye region of the face mesh and hid the eyes.
  // Drop skull triangles lying entirely inside the face mesh's footprint (the face mesh itself covers that area).
  const inFace = (v) => head.face.z(pos[v * 3], pos[v * 3 + 1]) >= -T && pos[v * 3 + 2] > head.skull.cz;
  for (let j = 0; j < nE; j++) {
    for (let i = 0; i < nA; i++) {
      const a = j * (nA + 1) + i, b = a + 1, c = a + nA + 1, d = c + 1;
      if (cutFace) {
        if (inFace(a) && inFace(c) && inFace(b)) { /* drop */ } else idx.push(a, c, b);
        if (inFace(b) && inFace(c) && inFace(d)) { /* drop */ } else idx.push(b, c, d);
      } else idx.push(a, c, b, b, c, d);
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

/** Neck cylinder + shoulder ellipsoid (top half) for the occluder / mannequin. */
export function bodyMesh(head, nA = 40) {
  const pos = [], idx = [];
  const { neck, shoulders: S, levels } = head;
  const yBot = levels.shoulder - 2;
  // neck cylinder
  for (let j = 0; j <= 1; j++) {
    const y = j === 0 ? neck.yTop : yBot;
    for (let i = 0; i <= nA; i++) {
      const a = (i / nA) * Math.PI * 2;
      pos.push(neck.x + neck.r * Math.sin(a), y, neck.z + neck.r * Math.cos(a));
    }
  }
  for (let i = 0; i < nA; i++) { const a = i, b = i + 1, c = i + nA + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const base = pos.length / 3;
  // shoulder ellipsoid, upper half
  const nE = 14;
  for (let j = 0; j <= nE; j++) {
    const e = (j / nE) * Math.PI * 0.5;
    for (let i = 0; i <= nA; i++) {
      const a = (i / nA) * Math.PI * 2;
      pos.push(S.cx + S.rx * Math.cos(e) * Math.sin(a), S.cy + S.ry * Math.sin(e), S.cz + S.rz * Math.cos(e) * Math.cos(a));
    }
  }
  for (let j = 0; j < nE; j++) for (let i = 0; i < nA; i++) {
    const a = base + j * (nA + 1) + i, b = a + 1, c = a + nA + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
