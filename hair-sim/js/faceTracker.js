// Camera + MediaPipe FaceLandmarker wrapper. Everything (wasm, model) is loaded from this site's own files,
// so no video frame ever leaves the browser and no third-party CDN is contacted.

import { FilesetResolver, FaceLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';

const WASM_BASE = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
const MODEL = new URL('../models/face_landmarker.task', import.meta.url).href;

export async function createTracker({ delegate = 'auto', onStatus = () => {} } = {}) {
  onStatus('顔認識モデルを読み込み中…');
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const make = (d) => FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL, delegate: d },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  let lm, used;
  if (delegate === 'auto' || delegate === 'gpu') {
    try { lm = await make('GPU'); used = 'GPU'; } catch (e) { console.warn('GPU delegate unavailable, using CPU', e); }
  }
  if (!lm) { lm = await make('CPU'); used = 'CPU'; }
  return {
    delegate: used,
    detect: (video, ts) => lm.detectForVideo(video, ts),
    close: () => lm.close(),
  };
}

export async function startCamera(video, facing = 'user') {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('このページではカメラを使えません。https:// か http://localhost で開いてください。');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
  });
  video.srcObject = stream;
  await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  return stream;
}

export function stopCamera(video) {
  const s = video.srcObject;
  if (s) for (const t of s.getTracks()) t.stop();
  video.srcObject = null;
}
