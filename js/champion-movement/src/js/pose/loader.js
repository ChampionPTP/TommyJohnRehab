// Lazy-loads MediaPipe Pose Landmarker from CDN.
// Returns a singleton PoseLandmarker configured for VIDEO running mode.

const TASKS_VERSION = '0.10.14';
const TASKS_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VERSION}/vision_bundle.mjs`;
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VERSION}/wasm`;
// Full > Lite for pitching: the throwing wrist/elbow at MER → BR moves several
// percent of frame width per frame. Lite's smaller backbone visibly drifts off
// fast joints; Full holds them. Heavy is slower without much extra precision
// for upper-body motion at this video resolution.
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task';
// Heavy model is reserved for the ROI refinement pass. It's ~3× the inference
// cost of Full but materially better at sub-pixel localisation of fast joints,
// which is the entire point of pass 2.
const MODEL_URL_HEAVY = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task';

let cachedVideo = null;
let loadingVideo = null;
let cachedImage = null;
let loadingImage = null;

async function makeLandmarker(runningMode, modelUrl = MODEL_URL, delegate = 'GPU') {
  const { PoseLandmarker, FilesetResolver } = await import(/* @vite-ignore */ TASKS_URL);
  const vision = await FilesetResolver.forVisionTasks(WASM_URL);
  return PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode,
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputSegmentationMasks: false,
  });
}

export async function getPoseLandmarker() {
  if (cachedVideo) return cachedVideo;
  if (loadingVideo) return loadingVideo;
  loadingVideo = (async () => {
    cachedVideo = await makeLandmarker('VIDEO');
    return cachedVideo;
  })();
  return loadingVideo;
}

// Release the shared VIDEO tracker without immediately creating a replacement.
// Slow, paced assessments can then own one IMAGE instance instead of
// keeping a second full pose model resident on memory-constrained phones.
export async function releasePoseLandmarker() {
  let old = cachedVideo;
  if (!old && loadingVideo) { try { old = await loadingVideo; } catch { old = null; } }
  cachedVideo = null;
  loadingVideo = null;
  if (old) { try { old.close(); } catch { /* already closed */ } }
}

// Throw away the shared VIDEO-mode landmarker and build a fresh one.
//
// VIDEO mode tracks: once it has a pose it stops searching the whole frame
// and only looks near the previous one. If it locks onto the wrong thing
// (the athlete up close while setting the phone down, a partial body at the
// frame edge, something person-shaped in the background) it can stay stuck
// there — the athlete stands in plain view while the app keeps saying "step
// into frame". Restarting the camera stream does NOT clear this; the state
// lives in the landmarker, so the only cure is a new instance. Model and
// WASM are already in the browser cache, so this takes about a second.
//
// The old instance is closed BEFORE the new one is created: on iOS Safari
// two GPU-delegate landmarkers cannot coexist. Callers must not run
// detectForVideo on the old instance after calling this.
export async function resetPoseLandmarker() {
  // A tracker that was warmed up and never used has no lock to clear: use it.
  if (_unused && (cachedVideo || loadingVideo)) {
    try { const lm = await (cachedVideo || loadingVideo); if (_unused && lm) { _unused = false; return lm; } } catch { /* rebuild below */ }
  }
  _unused = false;
  await releasePoseLandmarker();
  return getPoseLandmarker();
}

// Dec 11, 2026 (TJ build 109: "took 5-7 seconds to pick my body up"): the
// pose model was only downloaded and started once the camera was on. The
// test page now starts it while the athlete reads the instructions and sets
// the phone down, and the camera step picks up the ready tracker.
let _unused = false;
export function warmPoseLandmarker() {
  if (cachedVideo || loadingVideo) return loadingVideo || Promise.resolve(cachedVideo);
  _unused = true;
  const p = getPoseLandmarker();
  p.catch(() => { _unused = false; loadingVideo = null; });
  return p;
}

// Separate IMAGE-mode landmarker (Full model) — kept around in case any caller
// wants one-shot inference outside the refinement pipeline.
export async function getPoseLandmarkerImage() {
  if (cachedImage) return cachedImage;
  if (loadingImage) return loadingImage;
  loadingImage = (async () => {
    cachedImage = await makeLandmarker('IMAGE');
    return cachedImage;
  })();
  return loadingImage;
}

// Fresh Heavy + VIDEO landmarker for each ROI refinement run.
//
// Heavy: pass 2 is the precision pass — Heavy resolves fast wrists/elbows
// noticeably better than Full at the cost of ~3× inference time per frame.
// We only pay it on a tightly cropped 512² canvas, so the absolute cost is
// still bounded.
//
// VIDEO mode: temporal tracking between adjacent cropped frames keeps joints
// sub-pixel-stable from frame to frame instead of being re-detected from
// scratch each time. detectForVideo requires monotonically increasing
// timestamps from a single source — frames are iterated in chronological
// order, so f.t is monotonic within a single refinement run.
//
// Not cached: a new instance per run guarantees the timestamp clock resets
// between uploads. Caller is expected to call .close() in a finally block.
export async function createRefinementLandmarker() {
  return makeLandmarker('VIDEO', MODEL_URL_HEAVY);
}

// Fresh Full + VIDEO landmarker for each upload pass-1 run. Same reason as
// the refinement landmarker: detectForVideo requires monotonically
// increasing timestamps within a single instance, so a cached singleton
// across uploads breaks the second run (video #2's timestamps start at 0
// but the cached landmarker's internal clock is wherever video #1 ended,
// which silently fails the monotonic check and yields zero landmarks).
// Caller is expected to call .close() in a finally block.
export async function createUploadLandmarker() {
  return makeLandmarker('VIDEO');
}

// Fresh Full + IMAGE landmarker for each standard movement-screen recording set.
//
// Why IMAGE not VIDEO:
//   The VIDEO-mode singleton builds GPU tracking state while the athlete
//   stands still during framing — causing the "skeleton locks at standing
//   position" bug. IMAGE mode detects fresh every frame with no tracking
//   state, so it can never lock.
//
// Why CPU delegate:
//   Standard screens keep the VIDEO/GPU framing tracker alive while this
//   recording model is prepared. A second GPU model can fail on iOS Safari.
//   Their existing smoothing absorbs the extra frame-to-frame noise.
//
// Caller is expected to call .close() when the recording set ends.
export async function createRecordingLandmarker() {
  return makeLandmarker('IMAGE', MODEL_URL, 'CPU');
}
