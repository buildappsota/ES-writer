// Multi-view face scan: fuses many per-frame 3D landmark estimates (taken while the user turns their head)
// into one person-specific 468-point face in head-local space.
//
// Why this is better than one frame:
//   MediaPipe's per-landmark depth (z) is a *regressed* value and noisy, whereas image x/y are accurate.
//   For each frame we therefore know a landmark very precisely across its viewing ray and only coarsely
//   along it. Frames taken at different head yaw/pitch have different viewing rays in head-local space, so
//   combining them with anisotropic weights (a 3-D line-of-sight triangulation) pins down the depth that
//   no single frame can.  We solve, per landmark i,
//        argmin_X  sum_k (X - p_ik)^T S_ik^-1 (X - p_ik)  +  lambda |X - c_i|^2
//   with S_ik^-1 = (1/sl^2)(I - v v^T) + (1/sd^2) v v^T      (v = unit viewing ray in head-local space)
//   a 3x3 normal-equation solve, accumulated incrementally so memory stays constant.

import { CANONICAL_XYZ } from './canonicalFace.js';
import {
  N_LANDMARKS, poseFromMatrix, poseAngles, poseDelta, unprojectLandmarks, solve3,
} from './geometry.js';

export const SIGMA_LATERAL = 0.25; // cm  : error across the viewing ray (landmark pixel noise + pose noise)
export const SIGMA_DEPTH = 0.7;    // cm  : error along the viewing ray (regressed z)
export const SIGMA_PRIOR = 1.5;    // cm  : how far a person's landmark may sit from the canonical average

// Yaw bins, subject's right (-) -> subject's left (+); pitch bins chin-down -> chin-up.
export const YAW_EDGES = [-60, -34, -12, 12, 34, 60];
export const PITCH_EDGES = [-35, -9, 9, 35];
export const CELL_CAP = 6;
export const YAW_LABELS = ['右を向く(大)', '右を向く', '正面', '左を向く', '左を向く(大)'];

const binOf = (edges, v) => {
  for (let i = 0; i < edges.length - 1; i++) if (v >= edges[i] && v < edges[i + 1]) return i;
  return -1;
};

/** Is the expression neutral enough for measuring face proportions? */
export function isNeutral(blend) {
  if (!blend) return true;
  const s = {};
  for (const c of blend) s[c.categoryName] = c.score;
  const g = (k) => s[k] ?? 0;
  if (g('jawOpen') > 0.18) return false;
  if ((g('mouthSmileLeft') + g('mouthSmileRight')) / 2 > 0.45) return false;
  if (g('mouthPucker') > 0.35 || g('mouthFunnel') > 0.35 || g('cheekPuff') > 0.25) return false;
  if ((g('browDownLeft') + g('browDownRight')) / 2 > 0.6) return false;
  return true;
}

export class ScanAccumulator {
  constructor() {
    this.reset();
  }

  reset() {
    const n = N_LANDMARKS;
    this.A = new Float64Array(n * 6); // symmetric 3x3 per landmark: xx xy xz yy yz zz
    this.b = new Float64Array(n * 3);
    this.cells = new Int16Array((YAW_EDGES.length - 1) * (PITCH_EDGES.length - 1));
    this.frames = 0;
    this.rejected = { neutral: 0, range: 0, motion: 0, full: 0 };
    this.lastPose = null;
    this.skin = { r: 0, g: 0, b: 0, n: 0 };
  }

  /**
   * @returns {{accepted:boolean, reason?:string, yaw:number, pitch:number, roll:number}}
   */
  add({ landmarks, matrix, width, height, blendshapes = null }) {
    const pose = poseFromMatrix(matrix);
    const ang = poseAngles(pose);
    const out = { accepted: false, ...ang };
    const prev = this.lastPose;
    this.lastPose = pose;

    const yb = binOf(YAW_EDGES, ang.yaw), pb = binOf(PITCH_EDGES, ang.pitch);
    if (yb < 0 || pb < 0 || Math.abs(ang.roll) > 35) { this.rejected.range++; out.reason = 'range'; return out; }
    if (!isNeutral(blendshapes)) { this.rejected.neutral++; out.reason = 'neutral'; return out; }
    // Reject frames where the head is moving fast (motion blur + landmark lag).
    if (prev && poseDelta(prev, pose) > 4.5) { this.rejected.motion++; out.reason = 'motion'; return out; }
    const ci = pb * (YAW_EDGES.length - 1) + yb;
    if (this.cells[ci] >= CELL_CAP) { this.rejected.full++; out.reason = 'full'; return out; }
    this.cells[ci]++;

    const { local, ray } = unprojectLandmarks(landmarks, pose, width, height);
    const il = 1 / (SIGMA_LATERAL * SIGMA_LATERAL);
    const id = 1 / (SIGMA_DEPTH * SIGMA_DEPTH);
    const dd = id - il;
    for (let i = 0; i < N_LANDMARKS; i++) {
      const vx = ray[i * 3], vy = ray[i * 3 + 1], vz = ray[i * 3 + 2];
      const a = this.A, o = i * 6;
      const xx = il + dd * vx * vx, xy = dd * vx * vy, xz = dd * vx * vz;
      const yy = il + dd * vy * vy, yz = dd * vy * vz, zz = il + dd * vz * vz;
      a[o] += xx; a[o + 1] += xy; a[o + 2] += xz; a[o + 3] += yy; a[o + 4] += yz; a[o + 5] += zz;
      const px = local[i * 3], py = local[i * 3 + 1], pz = local[i * 3 + 2];
      this.b[i * 3] += xx * px + xy * py + xz * pz;
      this.b[i * 3 + 1] += xy * px + yy * py + yz * pz;
      this.b[i * 3 + 2] += xz * px + yz * py + zz * pz;
    }
    this.frames++;
    out.accepted = true;
    out.cell = ci;
    return out;
  }

  /** Fused, person-specific face. Works from 1 frame upward (prior fills in what the data lacks). */
  finalize() {
    const n = N_LANDMARKS;
    const lam = 1 / (SIGMA_PRIOR * SIGMA_PRIOR);
    const pts = new Float32Array(n * 3);
    const A9 = new Array(9), rhs = [0, 0, 0], x = [0, 0, 0];
    let dev = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 6, a = this.A;
      A9[0] = a[o] + lam; A9[1] = a[o + 1]; A9[2] = a[o + 2];
      A9[3] = a[o + 1]; A9[4] = a[o + 3] + lam; A9[5] = a[o + 4];
      A9[6] = a[o + 2]; A9[7] = a[o + 4]; A9[8] = a[o + 5] + lam;
      for (let k = 0; k < 3; k++) rhs[k] = this.b[i * 3 + k] + lam * CANONICAL_XYZ[i * 3 + k];
      solve3(A9, rhs, x);
      for (let k = 0; k < 3; k++) {
        pts[i * 3 + k] = x[k];
        dev += (x[k] - CANONICAL_XYZ[i * 3 + k]) ** 2;
      }
    }
    return { points: pts, frames: this.frames, rmsFromCanonical: Math.sqrt(dev / (n * 3)) };
  }

  /** Progress info for the UI. */
  coverage() {
    const ny = YAW_EDGES.length - 1, np = PITCH_EDGES.length - 1;
    const yaw = new Array(ny).fill(0), pitch = new Array(np).fill(0);
    for (let p = 0; p < np; p++) for (let y = 0; y < ny; y++) {
      const c = this.cells[p * ny + y];
      yaw[y] += c; pitch[p] += c;
    }
    const need = { centre: 4, side: 3 };
    const centre = yaw[2];
    const subjectRight = yaw[0] + yaw[1];
    const subjectLeft = yaw[3] + yaw[4];
    const pitchSpread = (pitch[0] > 0 ? 1 : 0) + (pitch[2] > 0 ? 1 : 0);
    const prog = (Math.min(centre, need.centre) / need.centre
      + Math.min(subjectRight, need.side) / need.side
      + Math.min(subjectLeft, need.side) / need.side) / 3;
    const ready = centre >= need.centre && subjectRight >= need.side && subjectLeft >= need.side;
    let hint = '完了です。「スキャン完了」を押してください';
    if (!ready) {
      if (centre < need.centre) hint = 'カメラに正面を向いて、そのまま静止してください';
      else if (subjectLeft < need.side) hint = 'ゆっくり顔を「左」へ向けてください(ご自身の左)';
      else hint = 'ゆっくり顔を「右」へ向けてください(ご自身の右)';
    } else if (pitchSpread < 2 && this.frames < 40) {
      hint = '精度向上: あごを少し上げ下げすると、額と顎の推定が良くなります(任意)';
    }
    return { yaw, pitch, frames: this.frames, centre, subjectLeft, subjectRight, ready, progress: prog, hint };
  }
}
