import test from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_XYZ, CANONICAL_TRIS } from '../js/canonicalFace.js';
import {
  DEG, N_LANDMARKS, focalPx, poseFromMatrix, poseToArray, poseAngles, projectLocal, unprojectLandmarks,
  applyPose, invApplyPose, rng, solve3, CANON_CENTROID,
} from '../js/geometry.js';
import { ScanAccumulator, isNeutral } from '../js/scan.js';

const W = 1280, H = 720;

function rotMat(yaw, pitch, roll = 0) {
  const y = yaw * DEG, p = -pitch * DEG, r = roll * DEG;
  const Ry = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)];
  const Rx = [1, 0, 0, 0, Math.cos(p), -Math.sin(p), 0, Math.sin(p), Math.cos(p)];
  const Rz = [Math.cos(r), -Math.sin(r), 0, Math.sin(r), Math.cos(r), 0, 0, 0, 1];
  const mul = (a, b) => {
    const o = new Array(9).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    return o;
  };
  return mul(Ry, mul(Rx, Rz));
}
const mkPose = (yaw, pitch, t, roll = 0) => ({ R: rotMat(yaw, pitch, roll), t });
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

/** A synthetic person: canonical face with global proportion changes + per-landmark bumps. */
function makePerson() {
  const r = rng(7);
  const X = new Float64Array(N_LANDMARKS * 3);
  for (let i = 0; i < N_LANDMARKS; i++) {
    X[i * 3] = CANONICAL_XYZ[i * 3] * 1.07 + gauss(r) * 0.12;
    X[i * 3 + 1] = CANONICAL_XYZ[i * 3 + 1] * 1.05 + gauss(r) * 0.12;
    X[i * 3 + 2] = (CANONICAL_XYZ[i * 3 + 2] - CANON_CENTROID[2]) * 1.1 + CANON_CENTROID[2] + gauss(r) * 0.12;
  }
  return X;
}

function observe(person, pose, rnd, { pxNoise = 0.7, zNoiseCm = 0.7, rotNoiseDeg = 1.2, tNoiseCm = 0.3 } = {}) {
  const lm = [];
  const dRef = -applyPose(pose, CANON_CENTROID)[2];
  const f = focalPx(H);
  for (let i = 0; i < N_LANDMARKS; i++) {
    const p = projectLocal(pose, [person[i * 3], person[i * 3 + 1], person[i * 3 + 2]], W, H);
    lm.push({
      x: p.x + (gauss(rnd) * pxNoise) / W,
      y: p.y + (gauss(rnd) * pxNoise) / H,
      z: p.z + (gauss(rnd) * zNoiseCm * f) / (dRef * W),
    });
  }
  // the matrix the tracker would report = true pose + small error
  const noisy = mkPose(
    pose === null ? 0 : poseAngles(pose).yaw + gauss(rnd) * rotNoiseDeg,
    poseAngles(pose).pitch + gauss(rnd) * rotNoiseDeg,
    pose.t.map((v) => v + gauss(rnd) * tNoiseCm),
    poseAngles(pose).roll + gauss(rnd) * rotNoiseDeg,
  );
  return { landmarks: lm, matrix: poseToArray(noisy) };
}

const rms = (est, truth) => {
  let s = 0;
  for (let i = 0; i < truth.length; i++) s += (est[i] - truth[i]) ** 2;
  return Math.sqrt(s / (truth.length / 3));
};

test('canonical mesh has the expected topology', () => {
  assert.equal(CANONICAL_XYZ.length, 468 * 3);
  assert.equal(CANONICAL_TRIS.length, 898 * 3);
  assert.ok(Math.max(...CANONICAL_TRIS) === 467);
  // nose tip (1) is the most forward point, chin (152) the lowest
  assert.ok(Math.abs(CANONICAL_XYZ[1 * 3 + 2] - 7.476) < 0.01);
  assert.ok(Math.abs(CANONICAL_XYZ[152 * 3 + 1] + 9.403) < 0.01);
});

test('pose matrix: column-major in, rigid, angles sign convention', () => {
  const p = mkPose(30, 10, [0, 0, -48]);
  const q = poseFromMatrix(poseToArray(p));
  assert.deepEqual(q.R.map((x) => +x.toFixed(9)), p.R.map((x) => +x.toFixed(9)));
  const a = poseAngles(p);
  assert.ok(Math.abs(a.yaw - 30) < 1e-6 && Math.abs(a.pitch - 10) < 1e-6);
  // face turned toward image-right (+x) must give yaw > 0
  const fwd = applyPose({ R: p.R, t: [0, 0, 0] }, [0, 0, 1]);
  assert.ok(fwd[0] > 0.4);
});

test('project -> unproject round trip is exact without noise', () => {
  const person = makePerson();
  const pose = mkPose(-25, 8, [3, 1, -50], 5);
  const lm = [];
  for (let i = 0; i < N_LANDMARKS; i++) lm.push(projectLocal(pose, [person[i * 3], person[i * 3 + 1], person[i * 3 + 2]], W, H));
  const { local } = unprojectLandmarks(lm, pose, W, H);
  assert.ok(rms(local, person) < 1e-9, 'rms ' + rms(local, person));
});

test('solve3 solves a known system', () => {
  const x = solve3([4, 1, 0, 1, 3, 1, 0, 1, 2], [6, 10, 7]);
  const chk = [4 * x[0] + x[1], x[0] + 3 * x[1] + x[2], x[1] + 2 * x[2]];
  assert.ok(Math.abs(chk[0] - 6) + Math.abs(chk[1] - 10) + Math.abs(chk[2] - 7) < 1e-9);
});

test('multi-view fusion beats a single frame and recovers the person', () => {
  const person = makePerson();
  const rnd = rng(123);
  const frames = [];
  // sweep yaw -48..48 at three pitches, with a few repeats (what a user does while turning their head)
  for (const pitch of [-14, 0, 14]) {
    for (let yaw = -48; yaw <= 48; yaw += 6) {
      const pose = mkPose(yaw, pitch, [rnd() * 6 - 3, rnd() * 4 - 2, -46 - rnd() * 6]);
      frames.push(observe(person, pose, rnd));
    }
  }
  // (a) single near-frontal frame
  const single = new ScanAccumulator();
  const fr0 = observe(person, mkPose(0, 0, [0, 0, -48]), rng(5));
  single.add({ ...fr0, width: W, height: H });
  const e1 = rms(single.finalize().points, person);
  // (b) all frames, fed in order with the accumulator's own gating off (large steps -> motion gate must not trip)
  const multi = new ScanAccumulator();
  let acc = 0;
  for (const f of frames) {
    multi.lastPose = null; // frames here are 6 deg apart; emulate "user paused" so the motion gate is not the subject
    if (multi.add({ ...f, width: W, height: H }).accepted) acc++;
  }
  const e2 = rms(multi.finalize().points, person);
  // (c) the canonical average face itself (what you'd get with no scan at all)
  const eCanon = rms(CANONICAL_XYZ, person);
  console.log(`      accepted ${acc}/${frames.length} frames | rms error cm: canonical-prior ${eCanon.toFixed(3)}, single-frame ${e1.toFixed(3)}, multi-view ${e2.toFixed(3)}`);
  assert.ok(acc >= 20);
  assert.ok(e2 < e1 * 0.9, `multi ${e2} should beat single ${e1}`);
  assert.ok(e2 < eCanon * 0.6, `multi ${e2} should beat canonical prior ${eCanon}`);
});

test('coverage logic: needs front + both sides', () => {
  const person = makePerson();
  const rnd = rng(9);
  const acc = new ScanAccumulator();
  const feed = (yaw, n) => {
    for (let k = 0; k < n; k++) {
      acc.lastPose = null;
      acc.add({ ...observe(person, mkPose(yaw + k * 0.3, 0, [0, 0, -48]), rnd), width: W, height: H });
    }
  };
  assert.equal(acc.coverage().ready, false);
  feed(0, 5);
  let c = acc.coverage();
  assert.equal(c.ready, false);
  assert.match(c.hint, /左/);
  feed(24, 4);
  c = acc.coverage();
  assert.match(c.hint, /右/);
  feed(-24, 4);
  c = acc.coverage();
  assert.equal(c.ready, true, JSON.stringify(c));
  assert.ok(c.progress >= 0.99);
});

test('rejects wide-open mouth, extreme yaw and fast motion', () => {
  const person = makePerson();
  const rnd = rng(11);
  const acc = new ScanAccumulator();
  const base = { width: W, height: H };
  const open = acc.add({ ...observe(person, mkPose(0, 0, [0, 0, -48]), rnd), ...base, blendshapes: [{ categoryName: 'jawOpen', score: 0.6 }] });
  assert.equal(open.reason, 'neutral');
  acc.lastPose = null;
  const far = acc.add({ ...observe(person, mkPose(70, 0, [0, 0, -48]), rnd), ...base });
  assert.equal(far.reason, 'range');
  acc.lastPose = null;
  assert.ok(acc.add({ ...observe(person, mkPose(0, 0, [0, 0, -48]), rnd), ...base }).accepted);
  const fast = acc.add({ ...observe(person, mkPose(20, 0, [0, 0, -48]), rnd), ...base });
  assert.equal(fast.reason, 'motion');
  assert.equal(isNeutral([{ categoryName: 'jawOpen', score: 0.05 }]), true);
});
