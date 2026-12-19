// Procedural strand-hair generator (pure JS, no three.js).
//
// Pipeline
//   1. sample roots on the scalp (inside the hairline, outside the exposed ear zone)
//   2. per root: initial direction from the style's flow field (part / sweep / fringe / crown), then
//      integrate a *guide* strand: it bends toward gravity (stiffness = style.droop), is pushed out of the
//      skull / face / neck / shoulders (collision), and stops at the style's cut line or maximum length
//   3. optionally curl the guide (helix / wave), or route it to a tie point (ponytail / bun)
//   4. grow `children` around every guide with clumping and frizz -> thousands of individual strands
// Output is flat typed arrays ready to become GPU ribbons.

import { clamp, smoothstep, lerp, rng, DEG, v3 } from './geometry.js';
import { resolveStyle } from './hairStyles.js';

const SEG_STEP = 0.7; // cm, guide integration step

/**
 * Hair-card atlas layout (assets/hair_atlas.png, built by tools/make_hair_atlas.py): COLS x ROWS cells, each an alpha
 * mask with the root at the top and the tip at the bottom. Cell index = row * COLS + col.
 *   0 straight sheet  1 clumped sheet  2 fuzzy sheet  3 wavy sheet  4 straight lock  5 curved lock  6 wavy lock  7 curly lock
 */
export const CARD_ATLAS = { cols: 4, rows: 2, padU: 8 / 320, padV: 6 / 640 };
const CARD_WIDTH_K = [1.0, 1.0, 0.9, 1.0, 1.15, 1.15, 1.2, 1.2]; // cell -> half-width factor (locks cover more width than they look)

function cardKinds(style, short) {
  if (short) return [2, 1, 0];
  if (style.curl?.kind === 'curl') return [7, 6, 3, 7];
  if (style.curl?.kind === 'wave') return [3, 6, 4, 0, 5];
  return [0, 1, 4, 5, 0, 1];
}

/**
 * Every region becomes a (len, end) pair so they can be blended smoothly:
 *  - { end }  : cut line known; length cap is an estimate of the path needed to drop from the root to it
 *  - { len }  : length cap known; the equivalent cut line is where a strand of that length hangs (~0.75 len)
 */
function resolveRegion(r, head, rootY) {
  if (!r) return { len: 60, end: rootY - 45 };
  if (r.end) {
    const end = head.levels[r.end] + (r.off ?? 0);
    return { len: r.len ?? clamp(2.0 * (rootY - end) + 8, 3, 80), end };
  }
  return { len: r.len, end: rootY - 0.75 * r.len };
}

/** Smooth partition of the scalp into top / front / side / back weights. */
export function regionWeights(eDeg, aDeg) {
  const top = smoothstep(30, 64, eDeg);
  const rest = 1 - top;
  const aa = Math.abs(aDeg);
  const wBackR = smoothstep(86, 135, aa);
  const wFrontR = 1 - smoothstep(30, 78, aa);
  let f = wFrontR * (1 - wBackR), b = wBackR, s = clamp(1 - f - b, 0, 1);
  const sum = f + s + b || 1;
  return { top, front: (rest * f) / sum, side: (rest * s) / sum, back: (rest * b) / sum };
}

/** Maximum length and cut line for the hair growing at scalp point p. */
export function regionLimits(style, head, p, eDeg, aDeg, opts = {}, jitter = 0) {
  const w = regionWeights(eDeg, aDeg);
  const R = {
    top: resolveRegion(style.top, head, p[1]), front: resolveRegion(style.front, head, p[1]),
    side: resolveRegion(style.side, head, p[1]), back: resolveRegion(style.back, head, p[1]),
  };
  let len = 0, endY = 0;
  for (const k of ['top', 'front', 'side', 'back']) { len += w[k] * R[k].len; endY += w[k] * R[k].end; }
  const lo = opts.lengthOffset ?? 0;
  endY -= lo;
  endY += jitter * style.layers;
  endY += style.layerLift * smoothstep(20, 75, eDeg);
  len = Math.max(0.3, len + (len < 50 ? lo : 0));
  if (style.fade) len = lerp(style.fade.len, len, smoothstep(style.fade.lo, style.fade.hi, eDeg));
  if (style.ears === 'out' && head.inEarZone(p)) len = Math.min(len, 0.45);
  return { len, endY, w };
}

function fringeWeight(style, head, p) {
  const f = style.fringe;
  if (!f) return 0;
  const hw = f.halfW * head.s;
  const lat = 1 - smoothstep(hw * 0.8, hw * 1.15, Math.abs(p[0]));
  const front = smoothstep(head.skull.cz + 0.32 * head.skull.rz, head.skull.cz + 0.6 * head.skull.rz, p[2]);
  return lat * front;
}

function rootDirection(style, head, p, n, eDeg, opts) {
  const sk = head.skull;
  const flip = opts.flip ? -1 : 1;
  const xPart = style.partX * (head.cheekW / 2) * flip;
  const frontness = smoothstep(sk.cz - 2, sk.cz + 0.55 * sk.rz, p[2]);
  const wTop0 = smoothstep(30, 64, eDeg);
  // parted hair: even the front-hairline roots must follow the part (fall to the sides of the face)
  const wTop = style.flow === 'part' ? Math.max(wTop0, 0.85 * frontness) : wTop0;
  const sgn = (v) => (v >= 0 ? 1 : -1);
  let flowTop, sideBias;
  switch (style.flow) {
    case 'back': {
      const k = 1 - smoothstep(70, 120, Math.abs(head.azimuth(p)));
      flowTop = [p[0] * 0.05, 0.28, -1]; sideBias = [0, -1 + 0.28 * k, -0.7 * k]; break;
    }
    case 'forward': {
      const sx = style.sweep * 0.55 * sgn(p[0] - xPart);
      flowTop = [sx + p[0] * 0.04, -0.22, 1]; sideBias = [0, -1, 0.12]; break;
    }
    case 'up': flowTop = [0, 1, 0.15]; sideBias = [0, -1, 0]; break;
    case 'part': {
      const fwd = lerp(-0.4, 0.5, frontness);
      flowTop = [sgn(p[0] - xPart) * (0.55 + 0.9 * style.sweep), -0.1, fwd]; sideBias = [0, -1, 0]; break;
    }
    default: { // natural: radiate away from a crown whorl
      const dx = p[0], dz = p[2] - (sk.cz - 3);
      const l = Math.hypot(dx, dz) || 1;
      flowTop = [dx / l, -0.1, dz / l * 0.8]; sideBias = [0, -1, 0];
    }
  }
  let target = v3.norm(v3.add(v3.scale(sideBias, 1 - wTop), v3.scale(v3.norm(flowTop), wTop)));
  const fw = fringeWeight(style, head, p);
  if (fw > 0) {
    const f = style.fringe;
    let fd;
    if (f.kind === 'up') fd = [0, 1, 0.55];
    else {
      const sw = (f.sweep ?? 0) * flip;
      const side = f.kind === 'curtain'
        ? (p[0] >= 0 ? 1 : -1) * 0.95 * smoothstep(0.0, 0.45, Math.abs(p[0])) * (f.sweep === 0 ? 0 : 1)
        : sw * 0.9;
      fd = f.kind === 'curtain' ? [side * 1.9, -0.35, 0.45] : [side, -0.55, 1];
    }
    target = v3.norm(v3.add(v3.scale(target, 1 - fw), v3.scale(v3.norm(fd), fw)));
  }
  const tn = v3.dot(target, n);
  let t = v3.norm(v3.sub(target, v3.scale(n, tn)));
  const lift = clamp(style.lift * (opts.volumeScale ?? 1), 0, 1.6);
  return v3.norm(v3.add(t, v3.scale(n, lift)));
}

/** Integrate one guide strand. Returns flat [x,y,z,...]. */
function growStrand(head, root, dir0, maxLen, endY, prm) {
  const pts = [root[0], root[1], root[2]];
  const p = root.slice();
  let v = dir0.slice();
  let s = 0;
  const g = [0, -1, 0];
  const steps = Math.ceil(maxLen / SEG_STEP) + 1;
  for (let i = 0; i < steps && s < maxLen; i++) {
    const ds = Math.min(SEG_STEP, maxLen - s);
    const ramp = smoothstep(0.3, 2.2, s);
    const gp = v3.sub(g, v3.scale(v, v3.dot(g, v)));
    v = v3.norm(v3.add(v, v3.scale(gp, prm.droop * ds * ramp)));
    if (prm.hug > 0) {
      // hair lies down on the scalp: damp the velocity component pointing away from the skull while close to it
      const S = head.skull, dx = p[0] - S.cx, dy = p[1] - S.cy, dz = p[2] - S.cz;
      const ry = dy >= 0 ? S.ryUp : S.ryDn;
      const f = Math.sqrt((dx / S.rx) ** 2 + (dy / ry) ** 2 + (dz / S.rz) ** 2);
      const dist = (f - 1) * 8.5;
      if (dist < 4.5) {
        const nn = head.skullNormal(p);
        const vn = v3.dot(v, nn);
        if (vn > 0) v = v3.norm(v3.sub(v, v3.scale(nn, vn * Math.min(1, prm.hug * ds * ramp * (1 - Math.max(dist, 0) / 4.5)))));
      }
    }
    const prev = p.slice();
    p[0] += v[0] * ds; p[1] += v[1] * ds; p[2] += v[2] * ds;
    const margin = prm.m0 + prm.volume * smoothstep(0, 6, s);
    if (head.collide(p, margin)) {
      const d = v3.sub(p, prev), l = v3.len(d);
      if (l > 1e-6) v = v3.scale(d, 1 / l);
    }
    s += ds;
    if (endY != null && s > 1.5 && p[1] <= endY) {
      // clip exactly at the cut line
      const y0 = pts[pts.length - 2];
      if (prev[1] !== p[1]) {
        const t = clamp((prev[1] - endY) / (prev[1] - p[1]), 0, 1);
        pts.push(lerp(prev[0], p[0], t), endY, lerp(prev[2], p[2], t));
      } else pts.push(p[0], p[1], p[2]);
      return pts;
    }
    pts.push(p[0], p[1], p[2]);
  }
  return pts;
}

/** Polyline (flat) -> uniform arclength resample with n+1 points. */
function resample(flat, n) {
  const m = flat.length / 3;
  const cum = new Float64Array(m);
  for (let i = 1; i < m; i++) {
    cum[i] = cum[i - 1] + Math.hypot(flat[i * 3] - flat[i * 3 - 3], flat[i * 3 + 1] - flat[i * 3 - 2], flat[i * 3 + 2] - flat[i * 3 - 1]);
  }
  const total = cum[m - 1];
  const out = new Float64Array((n + 1) * 3);
  if (total < 1e-5) {
    for (let k = 0; k <= n; k++) { out[k * 3] = flat[0]; out[k * 3 + 1] = flat[1]; out[k * 3 + 2] = flat[2]; }
    return { pts: out, total: 0 };
  }
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const target = (k / n) * total;
    while (j < m - 2 && cum[j + 1] < target) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const t = clamp((target - cum[j]) / seg, 0, 1);
    for (let c = 0; c < 3; c++) out[k * 3 + c] = lerp(flat[j * 3 + c], flat[(j + 1) * 3 + c], t);
  }
  return { pts: out, total };
}

function tangentAt(pts, k, n) {
  const a = Math.max(0, k - 1), b = Math.min(n, k + 1);
  const t = [pts[b * 3] - pts[a * 3], pts[b * 3 + 1] - pts[a * 3 + 1], pts[b * 3 + 2] - pts[a * 3 + 2]];
  return v3.norm(t);
}

/** Parallel-transport frames along a polyline: returns {T[], B1[], B2[]} each (n+1)*3 Float64Array. */
function frames(pts, n, n0) {
  const T = new Float64Array((n + 1) * 3), B1 = new Float64Array((n + 1) * 3), B2 = new Float64Array((n + 1) * 3);
  let t = tangentAt(pts, 0, n);
  let b1 = v3.cross(t, n0);
  if (v3.len(b1) < 1e-3) b1 = v3.cross(t, [0, 0, 1]);
  b1 = v3.norm(b1);
  for (let k = 0; k <= n; k++) {
    t = tangentAt(pts, k, n);
    b1 = v3.norm(v3.sub(b1, v3.scale(t, v3.dot(b1, t))));
    const b2 = v3.cross(t, b1);
    for (let c = 0; c < 3; c++) { T[k * 3 + c] = t[c]; B1[k * 3 + c] = b1[c]; B2[k * 3 + c] = b2[c]; }
  }
  return { T, B1, B2 };
}

function applyCurl(pts, n, total, curl, n0, phase, head) {
  const fr = frames(pts, n, n0);
  const q = [0, 0, 0];
  const start = curl.from * total;
  for (let k = 0; k <= n; k++) {
    const sk = (k / n) * total;
    const ramp = smoothstep(start, start + 3.2, sk);
    if (ramp <= 0) continue;
    const ph = (2 * Math.PI * sk) / curl.wavelength + phase;
    const c1 = curl.kind === 'curl' ? Math.cos(ph) : Math.sin(ph);
    const c2 = curl.kind === 'curl' ? Math.sin(ph) : 0.55 * Math.cos(ph * 0.7 + 1.1);
    for (let c = 0; c < 3; c++) {
      pts[k * 3 + c] += curl.amp * ramp * (c1 * fr.B1[k * 3 + c] + c2 * fr.B2[k * 3 + c]);
    }
    q[0] = pts[k * 3]; q[1] = pts[k * 3 + 1]; q[2] = pts[k * 3 + 2];
    if (head.collideSkull(q, 0.25)) { pts[k * 3] = q[0]; pts[k * 3 + 1] = q[1]; pts[k * 3 + 2] = q[2]; }
  }
}

/** Low-discrepancy (R2) sequence for evenly spread roots. */
const R2 = (i) => [(0.5 + 0.7548776662466927 * (i + 1)) % 1, (0.5 + 0.5698402909980532 * (i + 1)) % 1];

/**
 * @param {object} styleOrId  style id or resolved style
 * @param {object} head       from buildHead()
 * @param {{quality?:number, seed?:number, lengthOffset?:number, volumeScale?:number, flip?:boolean}} opts
 */
export function generateHair(styleOrId, head, opts = {}) {
  const style = typeof styleOrId === 'string' ? resolveStyle(styleOrId) : styleOrId;
  const quality = opts.quality ?? 1;
  const rand = rng((opts.seed ?? 1) * 7919 + 13);
  const S = style.segments;
  const nGuides = Math.max(60, Math.round(700 * quality * style.density));
  const nChild = Math.max(2, Math.round(9 * Math.sqrt(quality)));
  const sk = head.skull;
  const volume = style.volume * (opts.volumeScale ?? 1) * head.s;
  const prm = { droop: style.droop, m0: 0.3 * head.s, volume, hug: style.hug };

  // ---------- gather (ponytail / bun) set-up ----------
  let tie = null, tail = null, bunCenter = null, bunR = 0, tieNormal = null;
  if (style.gather) {
    const gth = style.gather;
    tie = head.surfacePoint(gth.a * DEG, gth.e * DEG, 1.0 * head.s);
    tieNormal = head.skullNormal(tie);
    if (gth.kind === 'ponytail') {
      const d0 = v3.norm([0, 0.6, -0.55]);
      const flat = growStrand(head, tie, d0, gth.tailLen * head.s, null, { droop: 0.34, m0: 0.55 * head.s, volume: 0 });
      const rs = resample(flat, 24);
      tail = { pts: rs.pts, total: rs.total, fr: frames(rs.pts, 24, tieNormal) };
    } else {
      bunR = gth.bun * head.s;
      bunCenter = v3.add(tie, v3.scale(v3.norm(v3.add(tieNormal, [0, 0.35, 0])), bunR * 0.85));
    }
  }

  // ---------- 1+2: guides ----------
  const guides = [];
  let tries = 0;
  const p = [0, 0, 0], n = [0, 0, 0];
  while (guides.length < nGuides && tries < nGuides * 12) {
    const [u, w] = R2(tries++);
    const a = (u * 2 - 1) * Math.PI;
    const sinE = lerp(-0.86, 1, w);
    const e = Math.asin(sinE);
    head.surfacePoint(a, e, 0.12 * head.s, p);
    if (!head.inHairRegion(p)) continue;
    const eDeg = e / DEG, aDeg = a / DEG;
    const lim = regionLimits(style, head, p, eDeg, aDeg, opts, rand() * 2 - 1);
    const fw = fringeWeight(style, head, p);
    let len = lim.len, endY = lim.endY;
    if (fw > 0.5 && style.fringe) {
      const f = style.fringe;
      if (f.len != null) len = f.len; else len = 40;
      endY = f.end ? head.levels[f.end] + (f.off ?? 0) : null;
      endY = endY != null ? endY + (rand() * 2 - 1) * 0.35 : null;
    }
    head.skullNormal(p, n);
    const dir0 = rootDirection(style, head, p, n, eDeg, opts);
    let flat;
    const root = p.slice();
    if (style.gather && fw < 0.5) {
      // route to the tie point along the scalp (quadratic bezier kept above the skull)
      const mid = v3.lerp(root, tie, 0.5);
      const mn = head.skullNormal(mid);
      const ctrl = v3.add(mid, v3.scale(mn, (1.3 + volume) * head.s));
      const A = [];
      const K = 10;
      for (let k = 0; k <= K; k++) {
        const t = k / K, o = 1 - t;
        const q = [o * o * root[0] + 2 * o * t * ctrl[0] + t * t * tie[0], o * o * root[1] + 2 * o * t * ctrl[1] + t * t * tie[1], o * o * root[2] + 2 * o * t * ctrl[2] + t * t * tie[2]];
        head.collideSkull(q, 0.35 * head.s + volume * 0.3);
        A.push(q[0], q[1], q[2]);
      }
      if (style.gather.kind === 'ponytail') {
        const ang = rand() * Math.PI * 2, rr = Math.sqrt(rand());
        for (let k = 1; k <= 24; k++) {
          const R = (0.75 + 0.95 * smoothstep(0, 0.7, k / 24)) * head.s * rr;
          const ox = Math.cos(ang) * R, oy = Math.sin(ang) * R;
          for (let c = 0; c < 3; c++) A.push(tail.pts[k * 3 + c] + ox * tail.fr.B1[k * 3 + c] + oy * tail.fr.B2[k * 3 + c]);
        }
      } else {
        const U = v3.norm(v3.sub(tie, bunCenter));
        let W = v3.cross(U, [0, 1, 0]);
        if (v3.len(W) < 0.2) W = v3.cross(U, [1, 0, 0]);
        W = v3.norm(W);
        const W2 = v3.cross(U, W);
        const psi = rand() * Math.PI * 2;
        const V = v3.add(v3.scale(W, Math.cos(psi)), v3.scale(W2, Math.sin(psi)));
        const turns = 1.05 + rand() * 0.9, rb = bunR * (0.9 + 0.1 * rand());
        for (let k = 1; k <= 22; k++) {
          const u2 = k / 22, th = u2 * turns * Math.PI * 2;
          const rr = rb * (0.94 + 0.12 * u2);
          const dirv = v3.add(v3.scale(U, Math.cos(th)), v3.scale(V, Math.sin(th)));
          A.push(bunCenter[0] + dirv[0] * rr, bunCenter[1] + dirv[1] * rr, bunCenter[2] + dirv[2] * rr);
        }
      }
      flat = A;
    } else {
      const gprm = fw > 0.5 && style.fringe?.kind === 'up' ? { ...prm, hug: 0 } : prm;
      flat = growStrand(head, root, dir0, len * head.s ** 0.5, endY, gprm);
    }
    const nSeg = style.gather ? Math.max(S, 30) : S;
    const rs = resample(flat, nSeg);
    if (style.curl && !style.gather) {
      // phase varies smoothly over the scalp so neighbouring locks wave together (random phases look like a woven mesh)
      const phase = root[0] * 0.28 + root[2] * 0.21 + root[1] * 0.12 + (rand() - 0.5) * 0.9;
      applyCurl(rs.pts, nSeg, rs.total, style.curl, n, phase, head);
    }
    // strands that start close to the front hairline fade in over their first centimetre (soft, natural hairline)
    const edge = p[2] > sk.cz + 0.5 ? smoothstep(0.0, 1.1 * head.s, p[1] - head.hairlineY(p[0])) : 1;
    guides.push({ pts: rs.pts, total: rs.total, n: n.slice(), segs: nSeg, root, region: lim.w, short: len < 1.2, edge });
  }

  // ---------- 3: children ----------
  const segs = style.gather ? Math.max(S, 30) : S;
  const N = guides.length * nChild;
  const pos = new Float32Array(N * (segs + 1) * 3);
  const tan = new Float32Array(N * (segs + 1) * 3);
  const arc = new Float32Array(N * (segs + 1));
  const rnd = new Float32Array(N);
  const slen = new Float32Array(N);
  const edgeArr = new Float32Array(N);
  const rho0 = 0.4 * Math.sqrt(700 / nGuides) * head.s;
  const q = [0, 0, 0];
  // hair cards: an independent random stream, so switching cards on/off never moves a single thin strand
  // opts.cards: false = off, or an object overriding the style's card settings (dev tool / tuning)
  const cardCfg = opts.cards === false || !style.cards ? null : { ...style.cards, ...(typeof opts.cards === 'object' ? opts.cards : {}) };
  const crand = rng((opts.seed ?? 1) * 104729 + 29);
  const cardIdx = [], cardCell = [], cardHW = [], cardFlip = [], thinIdx = [];
  let si = 0;
  for (const gd of guides) {
    const c0 = crand(), c1 = crand(), c2 = crand(), c3 = crand(), c4 = crand();
    const hasCard = !!cardCfg && !gd.short && c0 < cardCfg.frac;
    const fr = frames(gd.pts, segs, gd.n);
    // Short guides: wide spread + almost no clumping, so neighbouring tufts overlap. (Quasi-regular roots plus
    // strong clumping gave a visible lattice of isolated tufts on buzzed / faded areas.)
    const fine = gd.short ? 1.5 : 1;
    const clumpK = gd.short ? Math.min(style.clump, 0.12) : style.clump;
    for (let c = 0; c < nChild; c++, si++) {
      const ang0 = rand() * Math.PI * 2, r0 = Math.sqrt(rand()) * rho0 * fine;
      const ox0 = Math.cos(ang0) * r0, oy0 = Math.sin(ang0) * r0;
      const ang1 = rand() * Math.PI * 2, r1 = rand() * (style.frizz + style.flare * 0.5) * head.s;
      const fx = Math.cos(ang1) * r1, fy = Math.sin(ang1) * r1;
      const kappa = 1 - 0.14 * (rand() ** 2) * Math.min(1, 0.25 + style.layers * 0.35 + (style.fade || gd.short ? 0.3 : 0));
      let acc = 0;
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k <= segs; k++) {
        const tk = (k / segs) * kappa;
        const fk = tk * segs;
        const k0 = Math.min(segs - 1, Math.floor(fk)), ft = fk - k0;
        const t01 = k / segs;
        const cl = 1 - clumpK * smoothstep(0, 0.45, t01);
        const fz = t01 ** 1.6;
        for (let cc = 0; cc < 3; cc++) {
          const base = lerp(gd.pts[k0 * 3 + cc], gd.pts[(k0 + 1) * 3 + cc], ft);
          const b1 = lerp(fr.B1[k0 * 3 + cc], fr.B1[(k0 + 1) * 3 + cc], ft);
          const b2 = lerp(fr.B2[k0 * 3 + cc], fr.B2[(k0 + 1) * 3 + cc], ft);
          q[cc] = base + b1 * (ox0 * cl + fx * fz) + b2 * (oy0 * cl + fy * fz);
        }
        if (k > 0) head.collideSkull(q, 0.18 * head.s);
        const o = (si * (segs + 1) + k) * 3;
        pos[o] = q[0]; pos[o + 1] = q[1]; pos[o + 2] = q[2];
        if (k > 0) acc += Math.hypot(q[0] - px, q[1] - py, q[2] - pz);
        arc[si * (segs + 1) + k] = acc;
        px = q[0]; py = q[1]; pz = q[2];
      }
      slen[si] = acc;
      edgeArr[si] = gd.edge;
      rnd[si] = rand();
      if (hasCard && c === 0) {
        const kinds = cardKinds(style, acc < 12);
        const cell = kinds[Math.min(kinds.length - 1, Math.floor(c1 * kinds.length))];
        // half-width in cm: narrower for short strands and near the hairline (where the root fade would otherwise show a plank)
        const hw = 0.95 * head.s * cardCfg.width * CARD_WIDTH_K[cell] * (0.8 + 0.4 * c2) * (0.55 + 0.45 * gd.edge);
        cardIdx.push(si); cardCell.push(cell); cardHW.push(Math.min(hw, 0.22 * acc)); cardFlip.push(c3 < 0.5 ? 0 : 1);
      } else if (!cardCfg || !hasCard || cardCfg.thin >= 1 || (c4 * 7919 + c * 0.6180339887) % 1 < cardCfg.thin) thinIdx.push(si);
      for (let k = 0; k <= segs; k++) {
        const a = Math.max(0, k - 1), b = Math.min(segs, k + 1);
        const oa = (si * (segs + 1) + a) * 3, ob = (si * (segs + 1) + b) * 3, o = (si * (segs + 1) + k) * 3;
        let tx = pos[ob] - pos[oa], ty = pos[ob + 1] - pos[oa + 1], tz = pos[ob + 2] - pos[oa + 2];
        const l = Math.hypot(tx, ty, tz) || 1;
        tan[o] = tx / l; tan[o + 1] = ty / l; tan[o + 2] = tz / l;
      }
    }
  }
  return {
    count: N, segs, pos, tan, arc, rnd, slen, edge: edgeArr, guides: guides.length,
    cards: {
      count: cardIdx.length, idx: Uint32Array.from(cardIdx), cell: Uint8Array.from(cardCell),
      halfWidth: Float32Array.from(cardHW), flip: Uint8Array.from(cardFlip),
    },
    thinIdx: Uint32Array.from(thinIdx), // strands drawn as thin ribbons (all of them when there are no cards)
    gather: style.gather ? { kind: style.gather.kind, tie, bunCenter, bunR } : null,
    style,
  };
}

/**
 * Scalp "cap": a skin-deep layer under the strands so no background shows between them.
 * Returns an indexed grid with a per-vertex coverage in [0,1] (0 = bare skin).
 */
export function scalpCap(styleOrId, head, opts = {}) {
  const style = typeof styleOrId === 'string' ? resolveStyle(styleOrId) : styleOrId;
  const nA = 96, nE = 44;
  const pos = [], cover = [], idx = [];
  const p = [0, 0, 0];
  for (let j = 0; j <= nE; j++) {
    const e = lerp(-62, 89, j / nE) * DEG;
    for (let i = 0; i <= nA; i++) {
      const a = lerp(-180, 180, i / nA) * DEG;
      head.surfacePoint(a, e, 0.1 * head.s, p);
      pos.push(p[0], p[1], p[2]);
      let c;
      if (p[2] > head.skull.cz + 0.5) c = smoothstep(0, 0.5, p[1] - head.hairlineY(p[0]));
      else {
        const yE = head.yEar;
        const yN = lerp(yE - 1.8 * head.s, yE - 6.0 * head.s, smoothstep(90, 150, Math.abs(a / DEG)));
        c = smoothstep(0, 0.8, p[1] - yN);
      }
      if (c > 0) {
        const lim = regionLimits(style, head, p, e / DEG, a / DEG, opts, 0);
        let len = lim.len;
        const fw = fringeWeight(style, head, p);
        if (fw > 0.5 && style.fringe?.len != null) len = style.fringe.len;
        c *= style.ears === 'out' && head.inEarZone(p) ? 0 : lerp(0.55, 1, smoothstep(0.5, 2.6, len));
      }
      cover.push(c);
    }
  }
  for (let j = 0; j < nE; j++) for (let i = 0; i < nA; i++) {
    const a = j * (nA + 1) + i, b = a + 1, c = a + nA + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return { positions: new Float32Array(pos), coverage: new Float32Array(cover), indices: new Uint32Array(idx) };
}
