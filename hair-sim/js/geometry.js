// Pure geometry helpers shared by the scanner, the head model and the renderer.
// No DOM / three.js dependency, so everything here is unit-testable in Node.
//
// Coordinate conventions (all verified empirically against MediaPipe FaceLandmarker 1.5.0,
// see README "校正" section):
//  * "local" = MediaPipe canonical head space, centimetres, +x = image right (subject's left),
//    +y = up, +z = out of the face (nose tip is at z = +7.5).
//  * "camera" = right-handed, +x right, +y up, camera looks down -z (OpenGL style).
//  * facialTransformationMatrixes[0].data is COLUMN-major and is a rigid transform
//    (rotation column norms are exactly 1.0) mapping local -> camera.
//  * The pipeline's pinhole model has a vertical FOV of ~63 deg (reprojection error of the canonical
//    mesh is minimal at 63.8 deg in our measurement; 60 deg gives 2x larger error).
//  * Landmark z is relative depth in units of image width, 0 = depth of the canonical-mesh centroid.

import { CANONICAL_XYZ } from './canonicalFace.js';

export const FOV_V_DEG = 63;
export const DEG = Math.PI / 180;
export const N_LANDMARKS = 468;

export const focalPx = (heightPx) => heightPx / 2 / Math.tan((FOV_V_DEG * DEG) / 2);

// Centroid of the canonical mesh: the depth reference of the landmark z channel.
export const CANON_CENTROID = (() => {
  const c = [0, 0, 0];
  for (let i = 0; i < N_LANDMARKS; i++) for (let k = 0; k < 3; k++) c[k] += CANONICAL_XYZ[i * 3 + k] / N_LANDMARKS;
  return c;
})();

/** pose = { R: [9 numbers, row-major], t: [3] } built from MediaPipe's column-major 4x4 data. */
export function poseFromMatrix(d) {
  return {
    R: [d[0], d[4], d[8], d[1], d[5], d[9], d[2], d[6], d[10]],
    t: [d[12], d[13], d[14]],
  };
}

/** Column-major 16-array (what three.js Matrix4.fromArray expects). */
export function poseToArray(p) {
  const R = p.R;
  return [R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, p.t[0], p.t[1], p.t[2], 1];
}

export function applyPose(p, v, out = [0, 0, 0]) {
  const R = p.R;
  const x = v[0], y = v[1], z = v[2];
  out[0] = R[0] * x + R[1] * y + R[2] * z + p.t[0];
  out[1] = R[3] * x + R[4] * y + R[5] * z + p.t[1];
  out[2] = R[6] * x + R[7] * y + R[8] * z + p.t[2];
  return out;
}

/** R^T (v - t): camera -> local. */
export function invApplyPose(p, v, out = [0, 0, 0]) {
  const R = p.R;
  const x = v[0] - p.t[0], y = v[1] - p.t[1], z = v[2] - p.t[2];
  out[0] = R[0] * x + R[3] * y + R[6] * z;
  out[1] = R[1] * x + R[4] * y + R[7] * z;
  out[2] = R[2] * x + R[5] * y + R[8] * z;
  return out;
}

/** Rotate only (camera direction -> local direction). */
export function invRotate(p, v, out = [0, 0, 0]) {
  const R = p.R;
  out[0] = R[0] * v[0] + R[3] * v[1] + R[6] * v[2];
  out[1] = R[1] * v[0] + R[4] * v[1] + R[7] * v[2];
  out[2] = R[2] * v[0] + R[5] * v[1] + R[8] * v[2];
  return out;
}

/**
 * Head angles in degrees.
 *  yaw   > 0 : face turned toward image-right of the RAW (un-mirrored) frame = the subject's LEFT.
 *  pitch > 0 : chin up.
 *  roll  > 0 : head tilted so its +x axis points up in the image.
 */
export function poseAngles(p) {
  const R = p.R;
  const fx = R[2], fy = R[5], fz = R[8]; // local +z (face normal) in camera space
  const yaw = Math.atan2(fx, fz) / DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, fy))) / DEG;
  const roll = Math.atan2(R[3], R[0]) / DEG; // local +x axis in camera: (R[0], R[3])
  return { yaw, pitch, roll };
}

/** Angle in degrees between two poses' orientations. */
export function poseDelta(a, b) {
  // trace(Ra^T Rb)
  let tr = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tr += a.R[i * 3 + j] * b.R[i * 3 + j];
  const c = Math.max(-1, Math.min(1, (tr - 1) / 2));
  return Math.acos(c) / DEG;
}

/**
 * Landmarks (normalized image coords + relative z) -> head-local cm, plus the unit viewing ray of each
 * landmark expressed in head-local coordinates (needed to know in which direction depth is uncertain).
 * @param {{x:number,y:number,z:number}[]} lm
 */
export function unprojectLandmarks(lm, pose, W, H, n = N_LANDMARKS) {
  const f = focalPx(H), cx = W / 2, cy = H / 2;
  const ref = applyPose(pose, CANON_CENTROID);
  const dRef = -ref[2];
  const local = new Float64Array(n * 3);
  const ray = new Float64Array(n * 3);
  const tmp = [0, 0, 0], cam = [0, 0, 0], dir = [0, 0, 0], loc = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const p = lm[i];
    const depth = dRef + p.z * W * (dRef / f); // distance along -z
    cam[0] = ((p.x * W - cx) / f) * depth;
    cam[1] = (-(p.y * H - cy) / f) * depth;
    cam[2] = -depth;
    invApplyPose(pose, cam, loc);
    local[i * 3] = loc[0]; local[i * 3 + 1] = loc[1]; local[i * 3 + 2] = loc[2];
    const len = Math.hypot(cam[0], cam[1], cam[2]);
    tmp[0] = cam[0] / len; tmp[1] = cam[1] / len; tmp[2] = cam[2] / len;
    invRotate(pose, tmp, dir);
    ray[i * 3] = dir[0]; ray[i * 3 + 1] = dir[1]; ray[i * 3 + 2] = dir[2];
  }
  return { local, ray };
}

/** Inverse of unprojectLandmarks for one point; used to synthesise test data. */
export function projectLocal(pose, X, W, H) {
  const f = focalPx(H);
  const ref = applyPose(pose, CANON_CENTROID);
  const dRef = -ref[2];
  const c = applyPose(pose, X);
  const depth = -c[2];
  return {
    x: (W / 2 + (f * c[0]) / depth) / W,
    y: (H / 2 - (f * c[1]) / depth) / H,
    z: ((depth / dRef - 1) * f) / W,
  };
}

// ---- tiny vector helpers (arrays, allocation-light) ----
export const v3 = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const lerp = (a, b, t) => a + (b - a) * t;

/** Deterministic PRNG (mulberry32) so hair is identical between runs / thumbnails. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Solve a 3x3 symmetric positive-definite system A x = b (A as 9-array row-major). */
export function solve3(A, b, out = [0, 0, 0]) {
  const [a, bb, c, d, e, f, g, h, i] = A;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) { out[0] = out[1] = out[2] = 0; return out; }
  const id = 1 / det;
  out[0] = ((e * i - f * h) * b[0] + (c * h - bb * i) * b[1] + (bb * f - c * e) * b[2]) * id;
  out[1] = ((f * g - d * i) * b[0] + (a * i - c * g) * b[1] + (c * d - a * f) * b[2]) * id;
  out[2] = ((d * h - e * g) * b[0] + (bb * g - a * h) * b[1] + (a * e - bb * d) * b[2]) * id;
  return out;
}
