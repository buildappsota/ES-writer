import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHead } from '../js/head.js';
import { generateHair, scalpCap, CARD_ATLAS } from '../js/hairGen.js';
import { STYLES, resolveStyle } from '../js/hairStyles.js';

const head = buildHead();
const skullF = (p, m = 0) => {
  const S = head.skull, dx = p[0] - S.cx, dy = p[1] - S.cy, dz = p[2] - S.cz;
  return (dx / (S.rx + m)) ** 2 + (dy / ((dy >= 0 ? S.ryUp : S.ryDn) + m)) ** 2 + (dz / (S.rz + m)) ** 2;
};

for (const st of STYLES) {
  test(`style ${st.id}: finite, collision-free, within cut line, fast`, () => {
    const t0 = performance.now();
    const h = generateHair(st.id, head, { quality: 1, seed: 3 });
    const ms = performance.now() - t0;
    assert.ok(h.count > 500, 'strand count ' + h.count);
    let bad = 0, inside = 0, minY = Infinity, maxY = -Infinity, maxLen = 0;
    const per = h.segs + 1;
    for (let s = 0; s < h.count; s++) {
      maxLen = Math.max(maxLen, h.slen[s]);
      for (let k = 0; k < per; k++) {
        const o = (s * per + k) * 3;
        const p = [h.pos[o], h.pos[o + 1], h.pos[o + 2]];
        if (!p.every(Number.isFinite)) { bad++; continue; }
        if (k > 0 && skullF(p, -0.4) < 1) inside++; // >0.4 cm inside the skull
        minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
      }
    }
    console.log(`      ${st.id.padEnd(14)} strands ${String(h.count).padStart(5)}  guides ${h.guides}  y[${minY.toFixed(1)}, ${maxY.toFixed(1)}]  maxLen ${maxLen.toFixed(1)}cm  ${ms.toFixed(0)}ms  deep-inside pts ${inside}`);
    assert.equal(bad, 0);
    assert.ok(inside / (h.count * per) < 0.01, 'too many points inside skull: ' + inside);
    assert.ok(ms < 2500, 'slow: ' + ms);
    assert.ok(maxY < head.levels.top + 6 + (resolveStyle(st.id).volume + 1.5) * 3, 'hair too high ' + maxY);
    // nothing far below the lowest cut line of the style (+ margin for layers / curl)
    const lowest = Math.min(...['top', 'front', 'side', 'back'].map((r) => { const R = resolveStyle(st.id)[r]; return R?.end ? head.levels[R.end] + (R.off ?? 0) : Infinity; }));
    if (Number.isFinite(lowest) && !st.gather) assert.ok(minY > lowest - 4.5, `hair reaches ${minY} below cut ${lowest}`);
  });
}

test('scalp cap has coverage only where hair grows', () => {
  const c = scalpCap('longStraight', head);
  assert.equal(c.positions.length / 3, c.coverage.length);
  const mx = Math.max(...c.coverage), mn = Math.min(...c.coverage);
  assert.ok(mx > 0.99 && mn === 0);
  const pix = scalpCap('pixie', head);
  // ears-out styles must leave the ear zone bare
  let earCover = 0;
  for (let i = 0; i < pix.coverage.length; i++) {
    const p = [pix.positions[i * 3], pix.positions[i * 3 + 1], pix.positions[i * 3 + 2]];
    if (head.inEarZone(p)) earCover = Math.max(earCover, pix.coverage[i]);
  }
  assert.equal(earCover, 0);
});

test('generation is deterministic for a seed', () => {
  const a = generateHair('bobSide', head, { quality: 0.4, seed: 5 });
  const b = generateHair('bobSide', head, { quality: 0.4, seed: 5 });
  assert.deepEqual(Array.from(a.pos.slice(0, 300)), Array.from(b.pos.slice(0, 300)));
});

test('hair cards: valid output, independent of the thin strands, can be switched off', () => {
  const on = generateHair('longStraight', head, { quality: 0.5, seed: 4 });
  const off = generateHair('longStraight', head, { quality: 0.5, seed: 4, cards: false });
  const c = on.cards;
  assert.ok(c.count > 20 && c.count < on.count / 2, 'card count ' + c.count);
  assert.equal(off.cards.count, 0);
  // switching cards on/off must not move any strand (separate random stream)
  assert.deepEqual(Array.from(on.pos.slice(0, 600)), Array.from(off.pos.slice(0, 600)));
  const cells = CARD_ATLAS.cols * CARD_ATLAS.rows;
  const seen = new Set();
  for (let i = 0; i < c.count; i++) {
    assert.ok(c.idx[i] < on.count && !seen.has(c.idx[i]), 'bad / duplicate card strand index');
    seen.add(c.idx[i]);
    assert.ok(c.cell[i] < cells, 'atlas cell ' + c.cell[i]);
    assert.ok(Number.isFinite(c.halfWidth[i]) && c.halfWidth[i] > 0.05 && c.halfWidth[i] < 2.5, 'half-width ' + c.halfWidth[i]);
    assert.ok(c.halfWidth[i] <= 0.22 * on.slen[c.idx[i]] + 1e-6, 'card wider than 22% of its length');
  }
  // card strands are not also drawn as thin strands; all other strands are drawn when thin = 1
  for (const s of on.thinIdx) assert.ok(!seen.has(s));
  const full = generateHair('longStraight', head, { quality: 0.5, seed: 4, cards: { thin: 1 } });
  assert.equal(full.thinIdx.length + full.cards.count, full.count);
  assert.equal(off.thinIdx.length, off.count);
  // styles with cards: null (short cuts) produce none
  assert.equal(generateHair('pixie', head, { quality: 0.4, seed: 1 }).cards.count, 0);
});
