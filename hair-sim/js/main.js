// App glue: camera -> face tracking -> multi-view scan -> head model -> hair on two stages (AR + 3D viewer).

import { HairStage } from './stage.js';
import { buildHead } from './head.js';
import { STYLES, HAIR_COLORS } from './hairStyles.js';
import { atlasReady } from './hairRender.js';
import { createTracker, startCamera, stopCamera } from './faceTracker.js';
import { ScanAccumulator, YAW_EDGES } from './scan.js';
import { poseFromMatrix, poseAngles } from './geometry.js';
import { PoseFilter } from './poseFilter.js';
import { LightEstimator } from './lighting.js';
import { measureFace, classifyFace, describeRatios, recommend } from './faceAnalysis.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const S = {
  tab: 'ar',
  styleId: 'mediumLayers',
  color: '#3a2316',
  highlights: true,
  len: 0, vol: 1, flip: false,
  quality: matchMedia('(pointer:coarse)').matches ? 0.4 : 0.7, // touch devices (phones/tablets) start light
  head: buildHead(),
  skin: '#d9a98a',
  analysis: null,
  faceCap: null,   // best frontal frame of the current scan: { score, canvas, uv }
  faceTex: null,   // texture for the 3D viewer's face, set when the scan is finished
  recoIds: [],
  scanning: false,
  scan: new ScanAccumulator(),
  viewStage: null, arStage: null, thumbStage: null,
  tracker: null, camOn: false,
  stats: { frames: 0, detected: 0, lost: 0 },
};
window.__hairsim = S;

// ------------------------------------------------------------------ helpers
let toastTimer = 0;
function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, ms);
}
const hasWebGL = () => {
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
};
const debounce = (fn, ms) => { let t = 0; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const hex2 = (v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');

function setAspect(w, h) {
  document.documentElement.style.setProperty('--ar', String(w / h));
}

// ------------------------------------------------------------------ hair generation (shared by both stages)
let genToken = 0;
function regenerate() {
  const vs = S.viewStage;
  if (!vs) return;
  const opts = { quality: S.quality, seed: 1, lengthOffset: S.len, volumeScale: S.vol, flip: S.flip };
  const token = ++genToken;
  let bundle;
  try { bundle = vs.makeBundle(S.styleId, opts); } catch (e) { console.error(e); toast('髪の生成に失敗しました'); return; }
  if (token !== genToken) return;
  vs.applyBundle(bundle);
  if (S.arStage) S.arStage.applyBundle(bundle);
  $('genInfo').textContent = `毛 ${bundle.hair.count.toLocaleString()} 本 / 生成 ${Math.round(bundle.genMs)} ms`;
}
const regenerateSoon = debounce(regenerate, 120);

function applyColor() {
  const hi = S.highlights ? 0.6 : 0.1;
  for (const st of [S.viewStage, S.arStage]) if (st) st.setColor(S.color, hi);
}

// ------------------------------------------------------------------ UI: styles / colours / sliders
const thumbs = new Map(); // id -> <img|div>
function buildStyleGrid() {
  const grid = $('styleGrid');
  grid.innerHTML = '';
  const order = ['ロング', 'ミディアム', 'ボブ', 'アレンジ', 'ショート'];
  const sorted = [...STYLES].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  let group = null;
  for (const s of sorted) {
    if (s.group !== group) {
      group = s.group;
      const h = document.createElement('h4');
      h.textContent = group;
      grid.appendChild(h);
    }
    const b = document.createElement('button');
    b.className = 'style';
    b.dataset.id = s.id;
    b.title = s.desc || s.name;
    b.setAttribute('aria-label', s.name);
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.textContent = '…';
    const label = document.createElement('span');
    label.textContent = s.name;
    b.append(ph, label);
    b.addEventListener('click', () => selectStyle(s.id));
    grid.appendChild(b);
    thumbs.set(s.id, ph);
  }
  markActiveStyle();
}

function markActiveStyle() {
  for (const el of $('styleGrid').querySelectorAll('.style')) {
    el.classList.toggle('active', el.dataset.id === S.styleId);
    el.classList.toggle('reco', S.recoIds.includes(el.dataset.id));
  }
}

function selectStyle(id) {
  S.styleId = id;
  markActiveStyle();
  regenerate();
  const st = STYLES.find((s) => s.id === id);
  if (st) toast(st.desc || st.name, 3200);
}

function buildSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  for (const c of HAIR_COLORS) {
    const b = document.createElement('button');
    b.className = 'sw';
    b.style.background = c.hex;
    b.title = c.name;
    b.setAttribute('aria-label', c.name);
    b.dataset.hex = c.hex;
    b.addEventListener('click', () => setColor(c.hex));
    box.appendChild(b);
  }
}
function setColor(hex) {
  S.color = hex;
  $('colorPick').value = hex;
  for (const el of $('swatches').children) el.classList.toggle('active', el.dataset.hex.toLowerCase() === hex.toLowerCase());
  applyColor();
  refreshThumbsSoon();
}

// Style thumbnails: rendered off-screen with the same renderer code, a few at a time so the page stays responsive.
let thumbToken = 0;
function refreshThumbs() {
  if (!hasWebGL()) return;
  const token = ++thumbToken;
  if (!S.thumbStage) {
    const c = document.createElement('canvas');
    S.thumbStage = new HairStage({ canvas: c, mode: 'viewer', width: 200, height: 240, pixelRatio: 1 });
  }
  const ts = S.thumbStage;
  ts.setHeadModel(S.head, S.skin, S.faceTex);
  ts.setColor(S.color, 0.6);
  const ids = STYLES.map((s) => s.id);
  let i = 0;
  const step = () => {
    if (token !== thumbToken) return;
    if (i >= ids.length) return;
    const id = ids[i++];
    try {
      ts.setStyle(id, { quality: 0.45, seed: 1 });
      ts.setViewMode('threeQuarter');
      ts.render();
      const url = ts.renderer.domElement.toDataURL('image/jpeg', 0.86);
      const old = thumbs.get(id);
      const img = new Image();
      img.alt = '';
      img.src = url;
      if (old && old.parentNode) { old.replaceWith(img); thumbs.set(id, img); }
    } catch (e) { console.warn('thumb failed', id, e); }
    setTimeout(step, 16);
  };
  setTimeout(step, 30);
}
const refreshThumbsSoon = debounce(refreshThumbs, 500);

function bindControls() {
  $('colorPick').addEventListener('input', (e) => setColor(e.target.value));
  $('lenSlider').addEventListener('input', (e) => {
    S.len = +e.target.value;
    $('lenOut').textContent = (S.len > 0 ? '+' : S.len < 0 ? '−' : '±') + Math.abs(S.len) + ' cm';
    regenerateSoon();
  });
  $('volSlider').addEventListener('input', (e) => {
    S.vol = +e.target.value;
    $('volOut').textContent = Math.round(S.vol * 100) + '%';
    regenerateSoon();
  });
  $('flipPart').addEventListener('change', (e) => { S.flip = e.target.checked; regenerate(); });
  $('hiCheck').addEventListener('change', (e) => { S.highlights = e.target.checked; applyColor(); });
  const q = $('qualitySel');
  q.value = String(S.quality);
  if (q.value !== String(S.quality)) q.value = '0.7';
  q.addEventListener('change', () => { S.quality = +q.value; regenerate(); });

  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showTab(t.dataset.tab));
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => S.viewStage?.setViewMode(b.dataset.view));

  $('btnCamera').addEventListener('click', startAr);
  $('linkNoCam').addEventListener('click', () => showTab('viewer'));
  $('btnScan').addEventListener('click', beginScan);
  $('btnFinish').addEventListener('click', finishScan);
  $('btnReset').addEventListener('click', resetScan);
  $('btnSnap').addEventListener('click', snapshot);
}

function showTab(tab) {
  S.tab = tab;
  const ar = tab === 'ar';
  $('arWrap').hidden = !ar;
  $('viewerWrap').hidden = ar;
  $('tabAr').classList.toggle('active', ar);
  $('tabView').classList.toggle('active', !ar);
  $('tabAr').setAttribute('aria-selected', String(ar));
  $('tabView').setAttribute('aria-selected', String(!ar));
  if (!ar) { sizeViewer(); }
  else if (S.arStage) { lastVT = -1; }
}

function sizeViewer() {
  const w = $('viewerWrap');
  const W = Math.max(200, w.clientWidth), H = Math.max(150, w.clientHeight);
  if (S.viewStage && (S.viewStage.width !== W || S.viewStage.height !== H)) S.viewStage.resize(W, H);
}

// ------------------------------------------------------------------ AR camera
const video = $('video');
const poseFilter = new PoseFilter();
const light = new LightEstimator();
let lastVT = -1, lastTs = 0, lostFrames = 0, lastNow = 0, rafId = 0;
const skinCanvas = document.createElement('canvas');
skinCanvas.width = skinCanvas.height = 8;
const skinCtx = skinCanvas.getContext('2d', { willReadFrequently: true });
const skinAcc = { r: 0, g: 0, b: 0, n: 0 };
S.skinAcc = skinAcc; // exposed for debugging

function showLoading(text) {
  $('loadingText').textContent = text;
  $('loading').hidden = !text;
}

async function startAr() {
  const err = $('camError');
  err.hidden = true;
  if (!window.isSecureContext) {
    err.textContent = 'カメラは https:// か http://localhost のページでのみ使えます。README の手順どおりに起動してください。';
    err.hidden = false;
    return;
  }
  if (!hasWebGL()) {
    err.textContent = 'このブラウザでは WebGL2 が使えません。最新の Chrome / Safari / Edge / Firefox でお試しください。';
    err.hidden = false;
    return;
  }
  $('btnCamera').disabled = true;
  try {
    showLoading('カメラを起動中…(ブラウザの許可ダイアログで「許可」を選んでください)');
    await startCamera(video, 'user');
    S.camOn = true;
    const vw = video.videoWidth, vh = video.videoHeight;
    setAspect(vw, vh);
    showLoading('顔認識モデルを読み込み中…');
    S.tracker = await createTracker({ delegate: params.get('delegate') || 'auto', onStatus: showLoading });
    const rw = Math.min(vw, 960), rh = Math.round(rw * vh / vw);
    S.arStage = new HairStage({ canvas: $('arCanvas'), mode: 'ar', width: rw, height: rh, pixelRatio: 1 });
    S.arStage.lastStyle = null;
    S.arStage.setHeadModel(S.head, S.skin);
    applyColor();
    regenerate();
    $('startOverlay').hidden = true;
    $('hud').hidden = false;
    $('btnScan').disabled = false;
    $('hudStatus').textContent = `顔認識: ${S.tracker.delegate}`;
    $('scanHint').textContent = '「スキャン開始」を押して、顔をゆっくり左右に振ってください。スキャンしなくても髪型は試せます。';
    $('hudHint').textContent = '顔をカメラに向けてください';
    showLoading('');
  } catch (e) {
    console.error(e);
    showLoading('');
    $('btnCamera').disabled = false;
    stopCamera(video);
    S.camOn = false;
    let m = e && e.message ? e.message : String(e);
    if (e && e.name === 'NotAllowedError') m = 'カメラの使用が許可されていません。ブラウザのアドレスバー付近のカメラ設定で許可してから、もう一度お試しください。';
    else if (e && e.name === 'NotFoundError') m = 'カメラが見つかりません。接続を確認してください。';
    else if (e && e.name === 'NotReadableError') m = 'カメラを他のアプリが使用中の可能性があります。';
    err.textContent = m;
    err.hidden = false;
  }
}

S.sampleSkin = (lm) => sampleSkin(lm);
// Keep the most frontal accepted frame (and where each landmark sits in it) as the 3D viewer's face texture.
function captureFace(lm, r) {
  if (Math.abs(r.yaw) > 10 || Math.abs(r.pitch) > 10) return;
  const score = Math.abs(r.yaw) + 1.2 * Math.abs(r.pitch);
  if (S.faceCap && S.faceCap.score <= score) return;
  const W = video.videoWidth, H = video.videoHeight;
  const c = S.faceCap ? S.faceCap.canvas : document.createElement('canvas');
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  c.getContext('2d').drawImage(video, 0, 0, W, H);
  const uv = S.faceCap ? S.faceCap.uv : new Float32Array(468 * 2);
  for (let i = 0; i < 468; i++) { uv[i * 2] = lm[i].x; uv[i * 2 + 1] = 1 - lm[i].y; }
  S.faceCap = { score, canvas: c, uv };
}
S.captureFace = captureFace;

function sampleSkin(lm) {
  const W = video.videoWidth, H = video.videoHeight;
  for (const i of [205, 425, 50, 280]) {
    const p = lm[i];
    const x = Math.round(p.x * W) - 4, y = Math.round(p.y * H) - 4;
    if (x < 0 || y < 0 || x + 8 > W || y + 8 > H) continue;
    try {
      skinCtx.drawImage(video, x, y, 8, 8, 0, 0, 8, 8);
      const d = skinCtx.getImageData(0, 0, 8, 8).data;
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < 64; k++) { r += d[k * 4]; g += d[k * 4 + 1]; b += d[k * 4 + 2]; }
      skinAcc.r += r / 64; skinAcc.g += g / 64; skinAcc.b += b / 64; skinAcc.n++;
    } catch { /* ignore */ }
  }
}

let lastReason = { r: '', t: 0 };
const REASON_TEXT = {
  neutral: '表情を真顔に戻してください(口を閉じる)',
  motion: '少しゆっくり動かしてください',
  range: 'カメラのほうへ顔を向けてください',
};

function arFrame(now) {
  const st = S.arStage;
  if (!st || !S.tracker || video.readyState < 2) return;
  if (video.currentTime === lastVT) return;
  lastVT = video.currentTime;
  lastTs = Math.max(lastTs + 1, performance.now());
  let res;
  try { res = S.tracker.detect(video, lastTs); } catch (e) { console.warn(e); return; }
  S.stats.frames++;
  const lm = res.faceLandmarks && res.faceLandmarks[0];
  const mat = res.facialTransformationMatrixes && res.facialTransformationMatrixes[0];
  const dt = lastNow ? Math.min(0.2, (now - lastNow) / 1000) : 1 / 30;
  lastNow = now;

  if (lm && mat) {
    S.stats.detected++;
    if (lostFrames > 10) { poseFilter.reset(); st.motion.prevPt = null; }
    lostFrames = 0;
    const raw = poseFromMatrix(mat.data);
    const pose = poseFilter.update(raw);
    st.setPose(pose);
    st.hair.group.visible = true;
    st.stepMotion(pose, dt);
    S.lastPose = raw;
    S.last = { id: S.stats.frames, lm, mat }; // kept for debugging / end-to-end tests
    const lt = light.update(video, lm, now);
    if (lt) st.hair.setLight(lt.dir, lt.keyColor, lt.ambient);

    if (S.scanning) {
      const bs = res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories;
      const r = S.scan.add({ landmarks: lm, matrix: mat.data, width: video.videoWidth, height: video.videoHeight, blendshapes: bs });
      if (r.accepted && Math.abs(r.yaw) < 18) sampleSkin(lm);
      if (r.accepted) captureFace(lm, r);
      if (!r.accepted && REASON_TEXT[r.reason]) lastReason = { r: r.reason, t: now };
      updateScanUI(r, now);
    } else {
      const a = poseAngles(raw);
      $('hudHint').textContent = S.analysis ? 'スキャン済みの顔形状で表示中' : (Math.abs(a.yaw) > 50 ? '顔を少し正面に戻してください' : '');
    }
  } else {
    S.stats.lost++;
    if (++lostFrames > 10) {
      st.hair.group.visible = false;
      $('hudHint').textContent = '顔が見つかりません。明るい場所で、カメラに顔を向けてください';
    }
  }
  st.render();
}

// ------------------------------------------------------------------ scan UI
function updateGauge(cur) {
  const g = $('gauge');
  const cov = S.scan.coverage();
  if (!g.children.length) {
    for (let k = 0; k < YAW_EDGES.length - 1; k++) g.appendChild(document.createElement('i'));
  }
  // Display is mirrored: the subject's left (highest yaw bin) is drawn on the screen's left.
  const order = [4, 3, 2, 1, 0];
  order.forEach((bin, k) => {
    const el = g.children[k];
    el.classList.toggle('on', cov.yaw[bin] > 0);
    el.classList.toggle('cur', bin === cur);
  });
  return cov;
}

function binOfYaw(y) {
  for (let i = 0; i < YAW_EDGES.length - 1; i++) if (y >= YAW_EDGES[i] && y < YAW_EDGES[i + 1]) return i;
  return -1;
}

function updateScanUI(r, now) {
  const cov = updateGauge(binOfYaw(r.yaw));
  const set = (bar, num, v, need) => {
    $(bar).style.width = Math.min(100, (v / need) * 100) + '%';
    $(bar).classList.toggle('full', v >= need);
    $(num).textContent = `${Math.min(v, need)}/${need}`;
  };
  set('mCentre', 'nCentre', cov.centre, 4);
  set('mLeft', 'nLeft', cov.subjectLeft, 3);
  set('mRight', 'nRight', cov.subjectRight, 3);
  let hint = cov.hint;
  if (now - lastReason.t < 900 && REASON_TEXT[lastReason.r]) hint = REASON_TEXT[lastReason.r];
  $('scanHint').textContent = hint;
  $('hudHint').textContent = hint;
  $('hudStatus').textContent = `スキャン中 ${cov.frames} フレーム`;
  $('btnFinish').disabled = cov.frames < 6;
}

function beginScan() {
  S.scan.reset();
  S.faceCap = null;
  skinAcc.r = skinAcc.g = skinAcc.b = skinAcc.n = 0;
  S.scanning = true;
  $('btnScan').disabled = true;
  $('btnReset').disabled = false;
  $('btnFinish').disabled = true;
  $('gauge').innerHTML = '';
  updateGauge(-1);
  showTab('ar');
}

function resetScan() {
  S.scanning = false;
  S.scan.reset();
  S.analysis = null;
  S.recoIds = [];
  skinAcc.r = skinAcc.g = skinAcc.b = skinAcc.n = 0;
  S.head = buildHead();
  S.skin = '#d9a98a';
  S.faceCap = null;
  S.faceTex = null;
  applyHeadToStages();
  $('step2').hidden = true;
  $('btnScan').disabled = !S.camOn;
  $('btnFinish').disabled = true;
  $('btnReset').disabled = true;
  for (const k of ['mCentre', 'mLeft', 'mRight']) { $(k).style.width = '0'; $(k).classList.remove('full'); }
  $('nCentre').textContent = '0/4'; $('nLeft').textContent = '0/3'; $('nRight').textContent = '0/3';
  $('gauge').innerHTML = '';
  $('scanHint').textContent = '標準的な顔モデルに戻しました。もう一度「スキャン開始」を押してください。';
  $('viewerNote').textContent = 'ドラッグで回転 / ホイール・ピンチで拡大縮小(標準的な顔モデルを表示中)';
  markActiveStyle();
  refreshThumbs();
}

function applyHeadToStages() {
  for (const st of [S.viewStage, S.arStage]) if (st) { st.lastStyle = null; st.setHeadModel(S.head, S.skin, S.faceTex); }
  applyColor();
  regenerate();
}

function finishScan() {
  const cov = S.scan.coverage();
  S.scanning = false;
  const fin = S.scan.finalize();
  if (skinAcc.n > 0) {
    S.skin = '#' + hex2(skinAcc.r / skinAcc.n) + hex2(skinAcc.g / skinAcc.n) + hex2(skinAcc.b / skinAcc.n);
  }
  S.head = buildHead(fin.points);
  S.faceTex = S.faceCap ? { canvas: S.faceCap.canvas, uv: S.faceCap.uv } : null;
  const m = measureFace(fin.points);
  const cls = classifyFace(m);
  const reco = recommend(cls);
  S.analysis = { m, cls, reco, fin, cov };
  S.recoIds = reco.ids;
  applyHeadToStages();
  renderAnalysis();
  $('btnScan').disabled = false;
  $('btnScan').textContent = 'もう一度スキャン';
  $('btnFinish').disabled = true;
  $('hudStatus').textContent = 'スキャン完了';
  $('hudHint').textContent = 'スキャン済みの顔形状で表示中';
  $('scanHint').textContent = cov.ready
    ? 'スキャン完了。下の分析結果と髪型一覧をご覧ください。'
    : 'スキャン完了(角度が足りない部分は標準顔で補っています)。左右に振ってスキャンし直すと精度が上がります。';
  $('viewerNote').textContent = 'ドラッグで回転 / ホイール・ピンチで拡大縮小(スキャンした顔形状 + 推定した頭部・肩)';
  markActiveStyle();
  refreshThumbs();
  $('step2').hidden = false;
  $('step2').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderAnalysis() {
  const { m, cls, reco, fin, cov } = S.analysis;
  const p = cls.primary, s = cls.secondary;
  $('shapeMain').innerHTML = '';
  const b = document.createElement('b');
  b.textContent = p.ja;
  const sp = document.createElement('span');
  sp.textContent = `に最も近い(次点: ${s.ja})※目安`;
  $('shapeMain').append(b, sp);

  const bars = $('shapeBars');
  bars.innerHTML = '';
  for (const r of cls.ranked) {
    const row = document.createElement('div');
    row.className = 'sb';
    const name = document.createElement('span');
    name.textContent = r.ja;
    const bar = document.createElement('div');
    bar.className = 'bar';
    const i = document.createElement('i');
    i.style.width = Math.round(r.score * 100) + '%';
    bar.appendChild(i);
    const v = document.createElement('span');
    v.textContent = r.score.toFixed(2);
    row.append(name, bar, v);
    bars.appendChild(row);
  }

  const rat = $('ratios');
  rat.innerHTML = '';
  for (const d of describeRatios(m)) {
    const row = document.createElement('div');
    row.className = 'ratio';
    const l = document.createElement('span');
    l.textContent = d.label;
    const v = document.createElement('span');
    v.className = 'v';
    v.textContent = d.unit ? `${d.value.toFixed(0)}${d.unit}` : d.value.toFixed(2);
    const t = document.createElement('span');
    t.className = 't';
    const pct = d.unit ? `${(d.dev * 100).toFixed(0)}°` : `${d.dev >= 0 ? '+' : ''}${(d.dev * 100).toFixed(0)}%`;
    t.textContent = `${d.text}(標準顔との差 ${pct})`;
    row.append(l, v, t);
    rat.appendChild(row);
  }

  $('scanQuality').textContent =
    `取り込み ${fin.frames} フレーム(正面 ${cov.centre} / 左 ${cov.subjectLeft} / 右 ${cov.subjectRight})。` +
    (cov.ready ? '' : '角度が不足しているため、足りない部分は標準顔で補っています。') +
    ' 比率は標準顔モデルとの相対値で、実寸(cm)ではありません。';

  const chips = $('recoChips');
  chips.innerHTML = '';
  for (const id of reco.ids) {
    const st = STYLES.find((x) => x.id === id);
    if (!st) continue;
    const c = document.createElement('button');
    c.className = 'chip';
    c.textContent = st.name;
    c.addEventListener('click', () => selectStyle(id));
    chips.appendChild(c);
  }
  $('recoWhy').textContent = reco.why;
}

// ------------------------------------------------------------------ snapshot
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function snapshot() {
  let canvas;
  if (S.tab === 'ar' && S.arStage && S.camOn) {
    const W = video.videoWidth, H = video.videoHeight;
    canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const c = canvas.getContext('2d');
    c.translate(W, 0); c.scale(-1, 1); // same mirroring as the on-screen preview
    c.drawImage(video, 0, 0, W, H);
    S.arStage.render();
    c.drawImage($('arCanvas'), 0, 0, W, H);
  } else if (S.viewStage) {
    S.viewStage.render();
    canvas = $('viewCanvas');
  } else return;
  canvas.toBlob((b) => {
    if (!b) { toast('画像の作成に失敗しました'); return; }
    download(b, `hairsim-${stamp()}.png`);
    toast('画像を保存しました(端末のダウンロードフォルダ)');
  }, 'image/png');
}

// ------------------------------------------------------------------ main loop
function loop(now) {
  rafId = requestAnimationFrame(loop);
  if (S.tab === 'ar') arFrame(now);
  else if (S.viewStage) S.viewStage.render();
}

function init() {
  buildStyleGrid();
  buildSwatches();
  bindControls();
  setColor(S.color);
  if (!hasWebGL()) {
    $('camError').textContent = 'このブラウザでは WebGL2 が使えないため、描画できません。最新のブラウザでお試しください。';
    $('camError').hidden = false;
    $('btnCamera').disabled = true;
    return;
  }
  S.viewStage = new HairStage({ canvas: $('viewCanvas'), mode: 'viewer', width: 800, height: 600 });
  S.viewStage.setHeadModel(S.head, S.skin);
  applyColor();
  S.viewStage.setViewMode('threeQuarter');
  regenerate();
  new ResizeObserver(() => { if (S.tab === 'viewer') sizeViewer(); }).observe($('viewerWrap'));
  refreshThumbs();
  rafId = requestAnimationFrame(loop);
  if (params.has('viewer')) showTab('viewer');
  window.__ready = true;
}

await atlasReady; // hair-card texture (falls back to thin strands if it cannot be loaded)
init();
addEventListener('pagehide', () => { stopCamera(video); S.tracker?.close?.(); cancelAnimationFrame(rafId); });
