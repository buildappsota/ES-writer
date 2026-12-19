// Estimates the scene lighting from the camera image so virtual hair is lit like the real face.
// Heuristic (not physically exact): light direction from the left/right and top/bottom brightness
// gradient across the face, ambient level / tint from the whole-frame mean.
// Pure functions work on RGBA pixel arrays so they can be unit-tested without a DOM.

import { clamp } from './geometry.js';

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * @param {Uint8ClampedArray} faceRGBA  crop of the face region (w*h*4)
 * @param {Uint8ClampedArray} frameRGBA small downscale of the whole frame (w2*h2*4)
 * @returns {{dir:number[], keyColor:number[], ambient:number[], contrast:number}}  linear-RGB colours, dir in raw-camera space
 */
export function estimateLight(faceRGBA, fw, fh, frameRGBA, w2, h2) {
  let L = 0, R = 0, T = 0, B = 0, nL = 0, nR = 0, nT = 0, nB = 0;
  for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
    const i = (y * fw + x) * 4;
    const l = luma(lin(faceRGBA[i]), lin(faceRGBA[i + 1]), lin(faceRGBA[i + 2]));
    if (x < fw / 2) { L += l; nL++; } else { R += l; nR++; }
    if (y < fh / 2) { T += l; nT++; } else { B += l; nB++; }
  }
  L /= nL || 1; R /= nR || 1; T /= nT || 1; B /= nB || 1;
  const gx = (R - L) / (R + L + 1e-4), gy = (T - B) / (T + B + 1e-4);
  let r = 0, g = 0, b = 0;
  const n = w2 * h2;
  for (let i = 0; i < n; i++) { r += lin(frameRGBA[i * 4]); g += lin(frameRGBA[i * 4 + 1]); b += lin(frameRGBA[i * 4 + 2]); }
  r /= n; g /= n; b /= n;
  const Y = Math.max(luma(r, g, b), 1e-3);
  const tint = [clamp(r / Y, 0.8, 1.25), clamp(g / Y, 0.8, 1.25), clamp(b / Y, 0.8, 1.25)];
  const gm = 0.5 * (L + R + T + B) / 2; // mean face brightness (linear)
  // key light direction in camera space (+x right, +y up, +z toward the camera)
  const d = [gx * 1.5, gy * 1.2 + 0.35, 0.9];
  const dl = Math.hypot(...d);
  const level = clamp(Math.sqrt(Math.max(Y, gm)), 0.05, 1);
  const contrast = clamp(Math.hypot(gx, gy), 0, 1);
  const key = 0.45 + 0.95 * level + 0.5 * contrast;
  const amb = (0.16 + 0.5 * level) * (1 - 0.35 * contrast);
  return {
    dir: d.map((v) => v / dl),
    keyColor: tint.map((t) => t * key),
    ambient: tint.map((t) => t * amb),
    contrast,
  };
}

/** Browser helper: samples a <video> and returns smoothed light estimates. */
export class LightEstimator {
  constructor() {
    this.faceC = document.createElement('canvas'); this.faceC.width = 16; this.faceC.height = 16;
    this.frameC = document.createElement('canvas'); this.frameC.width = 16; this.frameC.height = 9;
    this.fctx = this.faceC.getContext('2d', { willReadFrequently: true });
    this.xctx = this.frameC.getContext('2d', { willReadFrequently: true });
    this.state = null;
    this.t = 0;
  }

  /** landmarks: normalized; returns the (smoothed) estimate, re-sampling at most every `everyMs`. */
  update(video, landmarks, now, everyMs = 250) {
    if (this.state && now - this.t < everyMs) return this.state;
    this.t = now;
    const W = video.videoWidth, H = video.videoHeight;
    if (!W) return this.state;
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (let i = 0; i < 468; i += 6) {
      const p = landmarks[i];
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    const sx = clamp(x0 * W, 0, W - 2), sy = clamp(y0 * H, 0, H - 2);
    const sw = clamp((x1 - x0) * W, 2, W - sx), sh = clamp((y1 - y0) * H, 2, H - sy);
    try {
      this.fctx.drawImage(video, sx, sy, sw, sh, 0, 0, 16, 16);
      this.xctx.drawImage(video, 0, 0, W, H, 0, 0, 16, 9);
      const f = this.fctx.getImageData(0, 0, 16, 16).data;
      const g = this.xctx.getImageData(0, 0, 16, 9).data;
      const e = estimateLight(f, 16, 16, g, 16, 9);
      if (!this.state) this.state = e;
      else {
        const k = 0.25;
        const mix = (a, b) => a.map((v, i) => v + (b[i] - v) * k);
        this.state = { dir: mix(this.state.dir, e.dir), keyColor: mix(this.state.keyColor, e.keyColor), ambient: mix(this.state.ambient, e.ambient), contrast: this.state.contrast + (e.contrast - this.state.contrast) * k };
      }
    } catch { /* tainted / not ready */ }
    return this.state;
  }
}
