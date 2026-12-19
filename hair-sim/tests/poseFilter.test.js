import test from 'node:test';
import assert from 'node:assert/strict';
import { PoseFilter } from '../js/poseFilter.js';
import { estimateLight } from '../js/lighting.js';
import { DEG, poseAngles, rng } from '../js/geometry.js';

const rotY = (deg) => { const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

test('pose filter reduces jitter on a still head', () => {
  const f = new PoseFilter(); const r = rng(3);
  let rawVar = 0, outVar = 0; const N = 300;
  for (let i = 0; i < N; i++) {
    const noisy = { R: rotY(20 + gauss(r) * 0.8), t: [gauss(r) * 0.2, gauss(r) * 0.2, -48 + gauss(r) * 0.3] };
    const o = f.update(noisy);
    if (i > 30) { rawVar += (poseAngles(noisy).yaw - 20) ** 2; outVar += (poseAngles(o).yaw - 20) ** 2; }
  }
  console.log(`      yaw jitter rms: raw ${Math.sqrt(rawVar / (N - 31)).toFixed(3)} deg -> filtered ${Math.sqrt(outVar / (N - 31)).toFixed(3)} deg`);
  assert.ok(outVar < rawVar * 0.5);
});

test('pose filter follows fast motion without lag', () => {
  const f = new PoseFilter();
  f.update({ R: rotY(0), t: [0, 0, -48] });
  const o = f.update({ R: rotY(25), t: [6, 0, -48] }); // a sudden 25 deg / 6 cm move
  assert.ok(poseAngles(o).yaw > 22, 'yaw ' + poseAngles(o).yaw);
  assert.ok(o.t[0] > 5.4, 't ' + o.t[0]);
});

test('light estimate: brighter right half -> light from +x; brighter top -> +y', () => {
  const mk = (fn) => { const a = new Uint8ClampedArray(16 * 16 * 4); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const v = fn(x, y); const i = (y * 16 + x) * 4; a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; } return a; };
  const frame = mk(() => 128);
  const right = estimateLight(mk((x) => (x < 8 ? 70 : 190)), 16, 16, frame, 16, 16);
  const top = estimateLight(mk((x, y) => (y < 8 ? 190 : 70)), 16, 16, frame, 16, 16);
  const flat = estimateLight(mk(() => 130), 16, 16, frame, 16, 16);
  assert.ok(right.dir[0] > 0.3, JSON.stringify(right.dir));
  assert.ok(top.dir[1] > flat.dir[1] + 0.2);
  assert.ok(Math.abs(flat.dir[0]) < 0.05);
  assert.ok(right.contrast > flat.contrast);
  // dark room -> dimmer than bright room
  const dark = estimateLight(mk(() => 30), 16, 16, mk(() => 30), 16, 16);
  const bright = estimateLight(mk(() => 200), 16, 16, mk(() => 200), 16, 16);
  assert.ok(dark.ambient[0] < bright.ambient[0] && dark.keyColor[0] < bright.keyColor[0]);
});
