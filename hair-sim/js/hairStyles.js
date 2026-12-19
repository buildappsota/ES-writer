// Hairstyle definitions (pure data). Lengths are given either as
//   { len: cm }                 maximum strand length measured along the strand, or
//   { end: 'chin', off: -1 }    cut line at a facial/body reference level (+off = higher), so the style
//                               follows the scanned face (a "chin-length bob" really ends at the chin).
// Reference levels: top hairline brow eye nose lip jaw chin neck shoulder collarbone bust midback.
//
// Regions blend smoothly: top (crown), front (hair framing the face, in front of the ear), side (ear level),
// back (nape).  See hairGen.js for how the parameters drive the strand growth simulation.

export const STYLE_DEFAULTS = {
  segments: 20,
  top: { len: 8 }, front: null, side: { len: 8 }, back: { len: 8 }, // front falls back to side
  flow: 'natural',     // top-hair direction: natural | back | forward | part | up
  partX: 0,            // x of the parting line in units of cheek half-width (+ = image right / subject's left)
  sweep: 0.8,          // how strongly the top hair is combed away from the part
  fringe: null,        // { kind: 'straight'|'sweep'|'curtain'|'up', halfW: cm, end?: level, off?: cm, len?: cm, sweep: -1..1 }
  lift: 0.2,           // initial lift off the scalp (0..1)
  hug: 0.3,            // how strongly hair lies down on the scalp (0 = stands off)
  droop: 0.12,         // gravity curvature (1/cm). Small = stiff/short hair, large = limp long hair
  volume: 0.0,         // extra distance (cm) the hair stands off the scalp
  curl: null,          // { kind: 'wave'|'curl', amp: cm, wavelength: cm, from: 0..1 }
  fade: null,          // { len: cm, lo: deg, hi: deg }  tapered/undercut sides: short below `lo` elevation
  ears: 'covered',     // 'covered' | 'out'
  layers: 0.0,         // random cut-line variation (cm)
  layerLift: 0.0,      // top hair shorter than lower hair by this many cm (layering)
  clump: 0.6, frizz: 0.12, flare: 0.3, tipThin: 0.55,
  gather: null,        // { kind: 'ponytail'|'bun', e: deg elevation of tie, a: deg azimuth (180 = back), tailLen, bun: radius }
  thick: 1.0, density: 1.0,
  shine: 1.0,
  // Textured hair cards (alpha atlas, see assets/README.md) laid over the thin strands.
  //   frac:  share of guides that carry one card   width: card half-width scale (1 = ~1 cm)
  //   thin:  share of the other strands kept under a card   null = no cards at all
  cards: { frac: 0.5, width: 1.0, thin: 0.6 },
};

export const STYLES = [
  {
    id: 'longStraight', name: 'ロングストレート', group: 'ロング',
    desc: 'センターパートの真っ直ぐな長い髪。縦のラインが強調されます。',
    top: { len: 14 }, side: { end: 'bust', off: 1 }, back: { end: 'bust', off: -1 }, front: { end: 'collarbone', off: -1 },
    flow: 'part', partX: 0.0, sweep: 1.0, lift: 0.1, droop: 0.2, layers: 0.8, segments: 24, clump: 0.5,
  },
  {
    id: 'longWaves', name: 'ロングウェーブ', group: 'ロング',
    desc: 'サイドパートのゆるやかなウェーブ。ふんわり華やかな印象。',
    top: { len: 14 }, side: { end: 'collarbone', off: -1 }, back: { end: 'bust', off: 3 }, front: { end: 'collarbone', off: 1 },
    flow: 'part', partX: 0.32, sweep: 0.9, lift: 0.28, droop: 0.15, volume: 0.5, layers: 1.2, segments: 28,
    curl: { kind: 'wave', amp: 0.6, wavelength: 10, from: 0.1 }, clump: 0.55,
    cards: { width: 0.75 },
  },
  {
    id: 'longCurls', name: 'ロングカール', group: 'ロング',
    desc: '毛先までしっかり巻いたボリュームのあるカール。',
    top: { len: 13 }, side: { end: 'shoulder', off: -1 }, back: { end: 'collarbone', off: 3 }, front: { end: 'shoulder', off: -2 },
    flow: 'part', partX: 0.25, sweep: 0.7, lift: 0.4, droop: 0.12, volume: 1.1, layers: 1.5, segments: 30,
    curl: { kind: 'curl', amp: 1.15, wavelength: 5.2, from: 0.12 }, clump: 0.7, frizz: 0.2,
    cards: { width: 0.5 },
  },
  {
    id: 'mediumLayers', name: 'ミディアムレイヤー', group: 'ミディアム',
    desc: '鎖骨あたりの長さに動きの出るレイヤーを入れたスタイル。',
    top: { len: 11 }, side: { end: 'neck', off: -1.5 }, back: { end: 'shoulder', off: 1 }, front: { end: 'chin', off: -3 },
    flow: 'part', partX: 0.3, sweep: 0.85, lift: 0.3, droop: 0.15, volume: 0.35, layers: 1.8, layerLift: 4, segments: 22,
    curl: { kind: 'wave', amp: 0.35, wavelength: 7, from: 0.25 },
    cards: { width: 0.85 },
  },
  {
    id: 'curtainMedium', name: 'カーテンバング ミディアム', group: 'ミディアム',
    desc: 'センターで分けた前髪を左右に流す、くびれたミディアム。',
    top: { len: 12 }, side: { end: 'shoulder', off: 2 }, back: { end: 'shoulder', off: 1 }, front: { end: 'neck', off: 0 },
    flow: 'part', partX: 0.0, sweep: 1.0, lift: 0.25, droop: 0.16, volume: 0.3, layers: 1.2, segments: 22,
    fringe: { kind: 'curtain', halfW: 5.2, end: 'nose', off: 0.8, sweep: 1 },
    curl: { kind: 'wave', amp: 0.3, wavelength: 8, from: 0.4 },
    cards: { width: 0.85 },
  },
  {
    id: 'bobSide', name: 'ボブ(サイドパート)', group: 'ボブ',
    desc: 'あごラインのボブ。サイドで分けて前下がりに。',
    top: { len: 11 }, side: { end: 'jaw', off: -0.5 }, back: { end: 'neck', off: 1.2 }, front: { end: 'chin', off: -1.2 },
    flow: 'part', partX: 0.38, sweep: 1.0, lift: 0.22, droop: 0.2, volume: 0.25, layers: 0.3, segments: 18, clump: 0.5,
  },
  {
    id: 'shortBob', name: 'ショートボブ(前髪あり)', group: 'ボブ',
    desc: '眉上の前髪に、あご上のボブ。軽やかで知的な印象。',
    top: { len: 9 }, side: { end: 'jaw', off: 1.8 }, back: { end: 'neck', off: 3.2 }, front: { end: 'jaw', off: 0.6 },
    flow: 'forward', sweep: 0.6, lift: 0.2, droop: 0.2, volume: 0.35, layers: 0.2, segments: 16,
    fringe: { kind: 'straight', halfW: 5.4, end: 'brow', off: 0.2, sweep: 0 }, clump: 0.5,
  },
  {
    id: 'ponytail', name: 'ポニーテール', group: 'アレンジ',
    desc: '高めの位置でひとつに結んだポニーテール。サイドに流した前髪付き。',
    top: { len: 14 }, side: { len: 16 }, back: { len: 16 }, front: { len: 16 },
    flow: 'part', partX: 0.35, sweep: 0.9, lift: 0.3, droop: 0.2, volume: 0.15, segments: 32,
    fringe: { kind: 'sweep', halfW: 4.6, end: 'eye', off: 1.8, sweep: 0.9 },
    gather: { kind: 'ponytail', e: 42, a: 180, tailLen: 26 }, clump: 0.55,
  },
  {
    id: 'bun', name: 'お団子(トップノット)', group: 'アレンジ',
    desc: '頭の高い位置でまとめた丸いお団子。',
    top: { len: 14 }, side: { len: 16 }, back: { len: 16 }, front: { len: 16 },
    flow: 'back', lift: 0.25, droop: 0.15, volume: 0.1, segments: 30,
    gather: { kind: 'bun', e: 64, a: 180, bun: 4.6 }, clump: 0.5,
  },
  {
    id: 'pixie', name: 'ベリーショート(ピクシー)', group: 'ショート',
    desc: '耳を出した短いカット。トップに動きを出した軽いスタイル。',
    top: { len: 5.6 }, side: { len: 2.2 }, back: { len: 1.6 }, front: { len: 3.2 },
    flow: 'forward', sweep: 0.55, partX: 0.4, lift: 0.5, droop: 0.07, hug: 0.4, volume: 0.1, ears: 'out', segments: 10,
    fade: { len: 1.0, lo: 14, hi: 50 }, fringe: { kind: 'sweep', halfW: 4.3, end: 'brow', off: 1.4, sweep: 0.8 },
    density: 1.6, clump: 0.7, frizz: 0.1, flare: 0.5,
    cards: null,
  },
  {
    id: 'mushroom', name: 'マッシュ', group: 'ショート',
    desc: 'ふんわり丸いシルエットで、前髪は眉あたり。',
    top: { len: 8.5 }, side: { end: 'lip', off: 0.4 }, back: { end: 'neck', off: 2.5 }, front: { end: 'lip', off: 1.2 },
    flow: 'forward', sweep: 0.5, lift: 0.3, droop: 0.2, volume: 0.9, segments: 16,
    fringe: { kind: 'straight', halfW: 6.2, end: 'brow', off: 0.4, sweep: 0 }, clump: 0.5,
  },
  {
    id: 'quiffShort', name: 'ショート(トップ高め)', group: 'ショート',
    desc: '前髪を立ち上げてトップに高さを出し、サイドはすっきり。',
    top: { len: 8.5 }, side: { len: 3.0 }, back: { len: 2.4 }, front: { len: 3.6 },
    flow: 'back', sweep: 0.2, lift: 0.95, droop: 0.05, hug: 0.08, volume: 0.9, ears: 'out', segments: 12,
    fade: { len: 0.9, lo: 16, hi: 52 }, fringe: { kind: 'up', halfW: 5.0, len: 8.5, sweep: 0 },
    density: 1.6, clump: 0.7, frizz: 0.12,
    cards: null,
  },
  {
    id: 'undercut', name: 'ツーブロック', group: 'ショート',
    desc: 'サイドとバックを短く刈り上げ、トップは長めに残します。',
    top: { len: 7.5 }, side: { len: 2.6 }, back: { len: 2.2 }, front: { len: 3.4 },
    flow: 'part', partX: 0.45, sweep: 0.55, lift: 0.45, droop: 0.1, hug: 0.55, volume: 0.35, ears: 'out', segments: 12,
    fade: { len: 0.5, lo: 22, hi: 48 }, fringe: { kind: 'sweep', halfW: 5.4, end: 'brow', off: 2.2, sweep: 0.9 },
    density: 1.6, clump: 0.65,
    cards: null,
  },
  {
    id: 'slickBack', name: 'ミディアム オールバック', group: 'ミディアム',
    desc: '前髪を後ろへ流した、顔まわりのすっきりしたスタイル。',
    top: { len: 11 }, side: { len: 8 }, back: { end: 'neck', off: 0.5 }, front: { len: 8 },
    flow: 'back', sweep: 0.1, lift: 0.3, droop: 0.16, hug: 0.6, volume: 0.2, ears: 'covered', segments: 20, layers: 0.5,
    clump: 0.7, shine: 1.25,
  },
];

export const STYLE_BY_ID = Object.fromEntries(STYLES.map((s) => [s.id, s]));

export const HAIR_COLORS = [
  { id: 'black', name: '黒', hex: '#14100e' },
  { id: 'darkBrown', name: 'ダークブラウン', hex: '#3a2316' },
  { id: 'brown', name: 'ブラウン', hex: '#5c3a21' },
  { id: 'chestnut', name: 'チェスナット', hex: '#7a4a2a' },
  { id: 'ash', name: 'アッシュ', hex: '#7d7266' },
  { id: 'honey', name: 'ハニーブロンド', hex: '#b88a4f' },
  { id: 'blonde', name: 'ブロンド', hex: '#d9bd7e' },
  { id: 'copper', name: 'カッパー', hex: '#a44a24' },
  { id: 'burgundy', name: 'バーガンディ', hex: '#5a1a2b' },
  { id: 'silver', name: 'シルバー', hex: '#b9bcc0' },
];

export function resolveStyle(id) {
  const s = STYLE_BY_ID[id];
  if (!s) throw new Error('unknown style ' + id);
  const r = { ...STYLE_DEFAULTS, ...s };
  r.front = s.front ?? s.side ?? STYLE_DEFAULTS.side;
  r.cards = s.cards === null ? null : { ...STYLE_DEFAULTS.cards, ...(s.cards || {}) };
  return r;
}
