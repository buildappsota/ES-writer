// Speed-adaptive smoothing of the head pose (rotation via quaternion slerp, translation via EMA).
// Slow motion -> strong smoothing (kills landmark jitter); fast motion -> follows almost immediately
// (no visible lag).  Pure maths, unit-tested.

import { clamp, lerp, smoothstep, DEG } from './geometry.js';

function quatFromR(R) {
  const m00 = R[0], m01 = R[1], m02 = R[2], m10 = R[3], m11 = R[4], m12 = R[5], m20 = R[6], m21 = R[7], m22 = R[8];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const l = Math.hypot(w, x, y, z) || 1;
  return [w / l, x / l, y / l, z / l];
}

function rFromQuat([w, x, y, z]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (d < 0) { d = -d; bb = [-b[0], -b[1], -b[2], -b[3]]; }
  if (d > 0.9995) {
    const q = a.map((v, i) => v + (bb[i] - v) * t);
    const l = Math.hypot(...q);
    return q.map((v) => v / l);
  }
  const th = Math.acos(clamp(d, -1, 1));
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((v, i) => v * wa + bb[i] * wb);
}

export class PoseFilter {
  constructor({ rotMin = 0.28, rotMax = 0.95, rotFast = 7, posMin = 0.35, posMax = 0.95, posFast = 3 } = {}) {
    Object.assign(this, { rotMin, rotMax, rotFast, posMin, posMax, posFast });
    this.reset();
  }

  reset() { this.q = null; this.t = null; }

  /** pose: {R:[9], t:[3]} -> smoothed pose of the same form. */
  update(pose) {
    const q = quatFromR(pose.R);
    if (!this.q) {
      this.q = q; this.t = pose.t.slice();
      return { R: pose.R.slice(), t: pose.t.slice() };
    }
    const dot = Math.abs(this.q[0] * q[0] + this.q[1] * q[1] + this.q[2] * q[2] + this.q[3] * q[3]);
    const angDeg = (2 * Math.acos(clamp(dot, -1, 1))) / DEG;
    const aR = lerp(this.rotMin, this.rotMax, smoothstep(0.4, this.rotFast, angDeg));
    this.q = slerp(this.q, q, aR);
    const dist = Math.hypot(pose.t[0] - this.t[0], pose.t[1] - this.t[1], pose.t[2] - this.t[2]);
    const aT = lerp(this.posMin, this.posMax, smoothstep(0.15, this.posFast, dist));
    this.t = this.t.map((v, i) => v + (pose.t[i] - v) * aT);
    return { R: rFromQuat(this.q), t: this.t.slice() };
  }
}
