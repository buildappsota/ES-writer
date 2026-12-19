// Face measurements, a rule-based face-shape guess and styling suggestions.
//
// HONESTY NOTES (also shown in the UI):
//  * A monocular camera cannot recover absolute size, so only dimensionless ratios are reported.
//  * Ratios are compared with MediaPipe's canonical average face (not with a population norm).
//  * Face-shape categories are a beauty-industry convention. Studies find low agreement between raters
//    (e.g. Perception 2014, doi:10.1068/p7676), and the thresholds below are heuristics chosen by the
//    author of this app, NOT validated against labelled data. Treat the result as a rough guide.
//  * Style suggestions are general styling conventions, not evidence-based outcomes.

import { CANONICAL_XYZ } from './canonicalFace.js';
import { clamp } from './geometry.js';

// MediaPipe face-mesh landmark indices used for measurements.
export const LM = {
  foreheadTop: 10, chin: 152, nasion: 168, noseTip: 1, upperLip: 0,
  cheekR: 127, cheekL: 356,        // widest point of the face (zygomatic level), x = -/+7.7 on the canonical face
  jawR: 58, jawL: 288,             // jaw angle (gonion)
  foreR: 54, foreL: 284,           // forehead / temple corners
  earR: 234, earL: 454,
  eyeOutR: 33, eyeOutL: 263,
  browR: 105, browL: 334,
  chinSideR: 149, chinSideL: 378,
};

const P = (pts, i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const widthX = (pts, a, b) => Math.abs(pts[a * 3] - pts[b * 3]);

/** Raw measurements in canonical-model centimetres (relative sizes only; see honesty notes). */
export function measureFace(pts) {
  const cheekW = widthX(pts, LM.cheekR, LM.cheekL);
  const jawW = widthX(pts, LM.jawR, LM.jawL);
  const foreW = widthX(pts, LM.foreR, LM.foreL);
  const faceL = Math.abs(pts[LM.foreheadTop * 3 + 1] - pts[LM.chin * 3 + 1]);
  // chin angle: angle at the chin between the two jaw-angle points, seen from the front (xy plane)
  const c = P(pts, LM.chin), r = P(pts, LM.jawR), l = P(pts, LM.jawL);
  const v1 = [r[0] - c[0], r[1] - c[1]], v2 = [l[0] - c[0], l[1] - c[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
  const chinAngle = (Math.acos(clamp(cos, -1, 1)) * 180) / Math.PI;
  // thirds of the face (relative): brow-to-nose-base-ish, to chin
  const yBrow = (pts[LM.browR * 3 + 1] + pts[LM.browL * 3 + 1]) / 2;
  const yNose = pts[LM.noseTip * 3 + 1];
  const yTop = pts[LM.foreheadTop * 3 + 1];
  const yChin = pts[LM.chin * 3 + 1];
  const upper = yTop - yBrow, middle = yBrow - yNose, lower = yNose - yChin;
  return {
    cheekW, jawW, foreW, faceL, chinAngle,
    ratios: { lw: faceL / cheekW, jc: jawW / cheekW, fc: foreW / cheekW, fj: foreW / jawW },
    thirds: { upper: upper / faceL, middle: middle / faceL, lower: lower / faceL },
    depth: dist(P(pts, LM.noseTip), [0, pts[LM.noseTip * 3 + 1], (pts[LM.earR * 3 + 2] + pts[LM.earL * 3 + 2]) / 2]) / cheekW,
  };
}

export const REFERENCE = measureFace(CANONICAL_XYZ);

const sig = (x, a, b) => clamp((x - a) / (b - a), 0, 1);

export const SHAPES = {
  oval: { ja: '卵型', en: 'Oval' },
  round: { ja: '丸型', en: 'Round' },
  square: { ja: 'ベース型(四角)', en: 'Square' },
  oblong: { ja: '面長', en: 'Oblong' },
  heart: { ja: '逆三角形(ハート)', en: 'Heart' },
  diamond: { ja: 'ひし形', en: 'Diamond' },
};

/** Deviation of each ratio from the canonical average, as fractions (+0.05 = 5 % larger). */
export function deviations(m) {
  const r = REFERENCE.ratios;
  return {
    lw: m.ratios.lw / r.lw - 1,
    jc: m.ratios.jc / r.jc - 1,
    fc: m.ratios.fc / r.fc - 1,
    fj: m.ratios.fj / r.fj - 1,
    chin: m.chinAngle - REFERENCE.chinAngle,
  };
}

export function classifyFace(m) {
  const d = deviations(m);
  const raw = {
    oblong: sig(d.lw, 0.05, 0.14),
    round: (0.6 * sig(-d.lw, -0.02, 0.06) + 0.4 * sig(d.chin, 2, 10)) * (1 - 0.6 * sig(d.jc, 0.05, 0.12)),
    square: (0.6 * sig(d.jc, 0.02, 0.09) + 0.4 * sig(d.chin, 0, 8)) * (1 - sig(d.lw, 0.06, 0.14)),
    heart: 0.6 * sig(d.fj, 0.06, 0.16) + 0.4 * sig(-d.chin, 0, 8),
    diamond: 0.5 * sig(-d.fc, 0, 0.06) + 0.5 * sig(-d.jc, 0, 0.06),
  };
  const best = Math.max(...Object.values(raw));
  const scores = { ...raw, oval: clamp(0.62 - best * 0.75, 0, 1) };
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, ...SHAPES[k], score: v }));
  return { ranked, primary: ranked[0], secondary: ranked[1], deviations: d };
}

/** Plain-language description of each ratio vs. the average face. */
export function describeRatios(m) {
  const d = deviations(m);
  const word = (x, lo, hi, a, b, c) => (x < lo ? a : x > hi ? c : b);
  return [
    { key: 'lw', label: '縦横比(顔の長さ ÷ 頬骨幅)', value: m.ratios.lw, dev: d.lw,
      text: word(d.lw, -0.04, 0.04, '横幅が目立つ(丸み)', '標準的', '縦長の印象') },
    { key: 'fc', label: '額幅 ÷ 頬骨幅', value: m.ratios.fc, dev: d.fc,
      text: word(d.fc, -0.04, 0.04, '額は狭め', '標準的', '額は広め') },
    { key: 'jc', label: 'エラ幅 ÷ 頬骨幅', value: m.ratios.jc, dev: d.jc,
      text: word(d.jc, -0.04, 0.04, 'フェイスラインはシャープ', '標準的', 'エラが張りやすい') },
    { key: 'chin', label: 'あごの角度', value: m.chinAngle, dev: d.chin / 100, unit: '°',
      text: word(d.chin, -4, 4, 'あごは尖り気味', '標準的', 'あごは丸い/平ら') },
  ];
}

// ---- styling suggestions (general conventions, see honesty notes) ----
export const RECOMMEND = {
  oval: {
    ids: ['mediumLayers', 'longStraight', 'bobSide', 'longWaves', 'ponytail', 'shortBob'],
    why: 'バランスが良いため、ほとんどのスタイルが似合いやすいとされています。好みで選んで大丈夫です。',
  },
  round: {
    ids: ['longStraight', 'mediumLayers', 'quiffShort', 'longWaves', 'ponytail'],
    why: '縦のラインを作り、トップにボリュームを出すと丸みが和らぐとされています。あご下までの重たいボブは横幅が強調されやすい傾向です。',
  },
  square: {
    ids: ['longWaves', 'mediumLayers', 'bobSide', 'longCurls', 'shortBob'],
    why: 'ゆるいウェーブや、あごのラインを隠す動きのあるレイヤーが輪郭をやわらげるとされています。',
  },
  oblong: {
    ids: ['bobSide', 'curtainMedium', 'shortBob', 'longWaves', 'mushroom'],
    why: '前髪を作り、あごまわりやサイドにボリュームを出すと縦の長さが目立ちにくいとされています。',
  },
  heart: {
    ids: ['mediumLayers', 'longWaves', 'bobSide', 'curtainMedium', 'shortBob'],
    why: 'あごまわりに重さ・ボリュームがあるスタイルや、サイド流しの前髪が額の広さを和らげるとされています。',
  },
  diamond: {
    ids: ['curtainMedium', 'bobSide', 'mushroom', 'mediumLayers', 'longWaves'],
    why: '額とあごにボリュームを足すスタイル(前髪あり・あご付近を膨らませる)が頬骨の張りとバランスするとされています。',
  },
};

export function recommend(classification) {
  const p = classification.primary.key;
  const s = classification.secondary.key;
  const first = RECOMMEND[p];
  const ids = [...first.ids];
  // fold in one suggestion from the runner-up when it is close
  if (classification.secondary.score > 0.7 * classification.primary.score) {
    for (const id of RECOMMEND[s].ids) if (!ids.includes(id)) { ids.push(id); break; }
  }
  return { ids, why: first.why };
}
