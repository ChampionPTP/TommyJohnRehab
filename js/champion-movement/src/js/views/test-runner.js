import { el } from '../util.js';
import { renderTestIntro } from '../components/test-intro.js';
import { getSetupVideo } from '../data/setup-videos.js';
import { store, isQuotaError } from '../storage.js';
import { go } from '../router.js';
import { MOVEMENT_SCREEN_TESTS, RADAR_AXES } from '../data/movement-screen.js';
import { secondaryAssessmentResultPatch, secondaryAssessmentTest } from '../data/secondary-assessments.js';
import { ANKLE_DF_LIMITED_DEG } from '../movement/ankle-df-measurement.js';
import { TSPINE_ROTATION_LIMITED_DEG } from '../movement/tspine-rotation-measurement.js';
import { HIP_ROTATION_TOTAL_ARC_LIMITED_DEG, HIP_ROTATION_SIDE_DIFFERENCE_DEG, expectsHipRotationAsymmetry } from '../movement/hip-rotation-measurement.js';
import { assessmentFlowItemComplete, clearFullFlow, nextAssessmentResultHref } from './assessment-flow.js';
import { buildFullQueue, includePowerFor } from './assessment-edit.js';
import { movementResultActions } from '../movement/result-presentation.js';
import {
  resetPoseLandmarker, releasePoseLandmarker, createRecordingLandmarker,
} from '../pose/loader.js';
import { createVideoInferenceGate } from '../pose/video-inference-gate.js';
import { createDeviceLevel, LEVEL_TOLERANCE_DEG } from '../pose/device-level.js';
import { GATE_GRACE_MS, gateDropout } from '../pose/gate-grace.js';
import { drawPose, makeDisplaySmoother, makeHalfKneelFoot, NO_ARMS_TEST_IDS, FOLDED_TRUNK_VIEWS, NEAR_SIDE_ONLY_VIEWS } from '../pose/draw.js';
import { drawLiveMetrics } from '../pose/overlay.js';
import { CONFIDENCE_VIEW_TESTS, makeNearSidePicker } from '../pose/confidence-view.js';
import { mountConfidenceHud } from '../components/confidence-hud.js';
import { downsampleTrack } from '../pose/track.js';
import { mountPoseReplay } from '../components/pose-replay.js';
import { mountVideoReplay } from '../components/video-replay.js';
import { L, getFramingGuidance, getOrientationGuidance, orientationDebug, withFrameAspect } from '../pose/geometry.js';
import * as overheadReach  from '../analyzers/overhead-reach.js';
import * as hinge          from '../analyzers/hinge.js';
import * as squat          from '../analyzers/squat.js';
import * as stepDown       from '../analyzers/step-down.js';
import * as forwardLunge   from '../analyzers/forward-lunge.js';
import * as lateralLunge   from '../analyzers/lateral-lunge.js';
import * as rotation       from '../analyzers/rotation.js';
import * as push           from '../analyzers/push.js';
import * as pull           from '../analyzers/pull.js';
import * as ankleDf        from '../analyzers/ankle-dorsiflexion.js?v=20261114-tspine-rotation-v3';
import * as hamstring9090 from '../analyzers/hamstring-90-90.js?v=20261114-tspine-rotation-v3';
import * as tspineRotation from '../analyzers/tspine-rotation.js?v=20261116-tspine-temple';
import * as hipRotation    from '../analyzers/hip-rotation.js?v=20261117-hip-cues';
import * as elbowRom       from '../analyzers/elbow-rom.js';
import { formatElbowExtension, ELBOW_EXTENSION_MATCH_DEG, ELBOW_FLEXION_MATCH_DEG } from '../movement/elbow-rom-measurement.js';
import { openFeedbackSheet } from './feedback.js';
import { summarizeTestResult } from '../feedback/feedback.js';
import { speak, playChime, primeSpeech, beginTestAudio, isAudioEnabled, setAudioEnabled, cancelSpeech, isSpeaking, audioDiagLine } from '../speech.js';
import { watchCameraFeed } from '../camera-watchdog.js';
import {
  MOVEMENT_COMMON_PROMPTS, MOVEMENT_SPEECH_RATE, ORIENTATION_RESPONSE_MS,
  movementAttemptPrompt, sideSwitchPrompt, viewPositionPrompt, sideViewCameraSide,
} from '../movement/audio-prompts.js';
import { saveFrames } from '../frames-store.js';
import { saveVideoBlob, pickRecorderMime, pruneVideos } from '../video-store.js';
import { buildMovementFindings, dedupePresentedFindings, presentMovementFinding, synthesizeMovementSummary, oneOffRepFlags, NO_FINDING_MESSAGE } from '../movement/finding-presentation.js';
import { buildCanonicalMovementFindings, detectedCanonicalFindings } from '../movement/canonical-findings.js';
import { scoreAssessedMovement } from '../movement/evidence-quality.js';
import { scoreMovementCriteria } from '../movement/criteria.js';
import { isTenPoint, tenPointTone, tenPointBand, fmtTen } from '../movement/ten-point.js';
import { completedRepTotal, livePainActionContract } from '../movement/live-pain.js';
import {
  buildMovementPainRecord, movementPainGuidance, movementPainMessage,
  painRegionRequiresSide, painRegionsForMovement,
} from '../movement/pain.js';

const ANALYZERS = {
  overhead_reach: overheadReach,
  hinge,
  squat,
  step_down:      stepDown,
  forward_lunge:  forwardLunge,
  lateral_lunge:  lateralLunge,
  rotation,
  push,
  pull,
  ankle_dorsiflexion: ankleDf,
  hamstring_90_90: hamstring9090,
  tspine_rotation: tspineRotation,
  hip_rotation: hipRotation,
  elbow_rom: elbowRom,
};

const DEFAULT_VIEW_SEQUENCE = ['front', 'side'];

const VIEW_INFO = {
  front: { label: 'Front view', cue: 'Face the camera. Feet shoulder-width apart.' },
  side:  { label: 'Side view',  cue: 'Turn your left side to the camera.' },
};

// Tests that capture each anatomical side (left then right) separately.
// The named side identifies the working part of the test: stance leg for step-down,
// stride/front leg for the lunges, rotation direction for the rotation test.
const SIDE_TESTS = new Set(['step_down', 'forward_lunge', 'lateral_lunge', 'rotation']);
const SIDE_SEQUENCE = ['left', 'right'];

const SIDE_LABEL = { left: 'Left side', right: 'Right side' };

const SIDE_CUE = {
  step_down:     { left: '', right: '' },
  forward_lunge: { left: '', right: '' },
  lateral_lunge: { left: '', right: '' },
  rotation:      { left: '', right: '' },
};

function angleCountText(n) {
  return ['zero', 'one', 'two', 'three', 'four'][n] || String(n);
}

// Arrow shown with the "turn your X side to the camera" cue. The athlete is
// facing the camera and reads the arrow as "rotate this way": presenting the
// LEFT side means turning to their right (clockwise from above), so the arrow
// points right; the right side is the mirror. (Was the other way round and
// read as backwards in testing — Diwesh, Oct 13 2026.)
export function turnArrow(camSide) { return camSide === 'left' ? '\u2192' : '\u2190'; }

// Message shown in the full-screen overlay when transitioning to the next angle.
const TURN_MSG = {
  side: 'Left side\nto camera',
};

// Text-to-speech is provided by ../speech.js — speak/primeSpeech/etc.
// Use primeSpeech() inside the first user-gesture handler (the "I'm ready"
// button) to unlock SpeechSynthesis on iOS Safari.

const INSTRUCTIONS = {
  overhead_reach: {
    title: 'Overhead Reach',
    videoSrc: null,
    framing: { headRoom: 0.22 },
    setup: [
      'Prop the phone vertically at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera with your whole body in frame.',
      'Feet shoulder-width apart, arms relaxed at your sides.',
      'You will do 3 reps from 2 angles (front, side) without moving the phone.',
      'Wear fitted clothing if you can — it helps the camera track you.',
    ],
    movement: [
      'Keeping both arms straight, reach both arms straight overhead as high as you can. Hold the top position for about 1 second. Lower your arms back down smoothly. Repeat 3 times.',
    ],
  },
  hinge: {
    title: 'Toe Touch',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, feet hip-width apart.',
      'Hands out in front of you.',
      'You will do 3 reps from 2 angles (front, side) without moving the phone.',
    ],
    movement: [
      'Reach forward and try to touch the floor just in front of your toes into a toe touch position.',
      'Stand back up fully to your starting position.',
      'Repeat for a total of 3 reps.',
    ],
  },
  squat: {
    title: 'Squat',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, feet shoulder-width apart.',
      'Toes pointed slightly outward — whatever feels natural.',
      'You will do 3 reps from 2 angles (front, side) without moving the phone.',
    ],
    movement: [
      'Perform 3 squats in a row. Hold 1 second at the bottom, then stand back up. Wait for the cue to begin the next rep.',
    ],
  },
  step_down: {
    title: 'Step Down',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera with your whole body in frame.',
      'You will do 3 reps per angle for each leg — left side first, then right.',
    ],
    movement: [
      'Place your hands on your hips and stand on your left leg while extending the right leg out in front of you. Bend your stance knee until your free heel lightly touches the floor, then stand back up. Repeat 3 times.',
    ],
  },
  forward_lunge: {
    title: 'Forward Lunge',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, feet together.',
      'You will do 3 reps per angle for each leg — left side first, then right.',
      'For the side view, turn so your back leg is closest to the camera — right side to camera for left-leg lunges, left side for right-leg lunges.',
    ],
    movement: [
      'Step your left foot forward into a lunge. Repeat 3 times.',
    ],
  },
  lateral_lunge: {
    title: 'Lateral Lunge',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, feet together.',
      'You will do 3 reps per angle for each side — left side first, then right.',
    ],
    movement: [
      'Step your left foot sideways into a lateral lunge. Repeat 3 times.',
    ],
  },
  rotation: {
    title: 'Rotation',
    videoSrc: null,
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, feet shoulder-width apart.',
      'Cross your arms over your shoulders, like the bar position in a front squat.',
      'You will do 3 reps per angle for each side — left side first, then right.',
    ],
    movement: [
      'Keeping your arms across your chest like a front squat, rotate your trunk to the left side as far as you can and look behind you. Repeat 3 times.',
    ],
  },
  push: {
    title: 'Push',
    videoSrc: null,
    setup: [
      'Prop the phone at about hip height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Set up with your left side facing the camera.',
      'You will perform 3 push-ups from the side view.',
    ],
    movement: [
      'Get into a push-up position and perform three push-ups.',
    ],
  },
  pull: {
    title: 'Pull',
    videoSrc: null,
    framing: { headRoom: 0.18 },
    setup: [
      'Prop the phone at about chest height, 6–8 feet away.',
      'Clear the space behind you — a plain wall is best.',
      'Stand facing the camera, arms extended forward at shoulder height.',
      'You will do 3 reps from 3 angles (front, side, back) without moving the phone.',
    ],
    movement: [
      'Reach your arms forward and row them back, bending your elbows.',
    ],
  },
  ankle_dorsiflexion: {
    title: 'Ankle Dorsiflexion',
    videoSrc: null,
    setup: [
      'Prop the phone at the same distance as for a squat movement screen.',
      'Clear the space behind you — a plain wall is best.',
      'Show your full body from head to feet, then turn to a side view with the tested leg nearest the camera.',
      'Barefoot, slowly drive the knee forward while keeping the heel planted.',
      'Pause at your furthest comfortable position, return to the start, and repeat three times.',
    ],
    movement: [
      'Perform three slow knee-over-toe rocks. Pause briefly at end range and return to the start after each rep.',
    ],
  },
  hamstring_90_90: {
    title: 'Hamstring 90-90',
    videoSrc: null,
    setup: [
      'Set the phone upright on the floor or a low stand, 7–8 feet away, with the lens about hip height when you lie down.',
      'Clear the space behind you — a plain wall is best.',
      'Lie on your back with the tested leg nearest the camera. Your whole body must be in frame, head to feet, with room above your knee.',
      'Bend the tested hip to 90° so the thigh points straight up, and hold behind the thigh with both hands. Knee bent, other leg flat on the floor.',
      'Keep the thigh still and let the foot relax. Slowly straighten the knee as far as you can, pause, then bend it back. Three reps.',
    ],
    movement: [
      'Keep your thigh straight up and your other leg flat. Slowly straighten your knee as far as you can, pause, then bend it back to the start.',
    ],
  },
  tspine_rotation: {
    title: 'T-Spine Rotation',
    videoSrc: null,
    setup: [
      'Set the phone upright and level on a low stool or step, 5–6 feet in front of where your head will be. About shoulder height when you are on all fours is best: a phone on the floor looks up at you and reads low.',
      'Clear the space behind you — a plain wall is best.',
      'Get on all fours facing the phone, then sit your hips back toward your heels. This locks your low back so the rotation comes from your mid back.',
      'Put the tested hand on your temple and keep the other hand flat on the floor. Your head and both shoulders must be in frame, with room above your shoulders.',
      'Keep your hips on your heels. Rotate your elbow up toward the ceiling as far as you can, pause, then bring it back down. Three reps per side.',
    ],
    movement: [
      'Keep your hips back on your heels. Rotate your elbow up toward the ceiling as far as you can, pause, then bring it back down.',
    ],
  },
  hip_rotation: {
    title: 'Hip Rotation',
    videoSrc: null,
    setup: [
      'Sit on a high surface (table, counter or tall box) so your feet hang off the floor. A normal chair is too low: your foot needs room to swing.',
      'Clear the space behind you — a plain wall is best.',
      'Set the phone upright and level about hip height, 6–7 feet in front of you. Your shoulders, hips, knees and feet must be in frame, with room beside each foot.',
      'Sit tall, knees bent and pointing at the phone, and hold the edge with both hands. Keep your thigh down on the table and your trunk still the whole time.',
      'Left hip first. External rotation: turn your foot in, toward your other leg, as far as you can, then back to the middle. Three reps.',
      'Then internal rotation on the same leg: turn your foot out, away from your other leg, as far as you can, then back to the middle. Three reps. Then repeat on the right hip.',
    ],
    movement: [
      'Keep your thigh down and your trunk still. External rotation first: turn your foot in, toward your other leg, as far as you can, then back to the middle. Three reps. Then internal rotation: foot out, back to the middle. Three reps.',
    ],
  },
};

INSTRUCTIONS.elbow_rom = {
  title: 'Elbow Bend & Straighten',
  videoSrc: null,
  setup: [
    'Prop the phone upright at about chest height, about 6 feet away.',
    'Clear the space behind you — a plain wall is best.',
    'Stand with the tested side facing the phone. Your shoulder, elbow, wrist and hip must be in frame.',
    'Let that arm hang by your side, thumb pointing forward. Keep your upper arm by your side the whole time.',
    'Bend and straighten your arm three times. Hold at each end for 2 seconds.',
  ],
  movement: [
    'Keep your upper arm by your side. Hold at each end for 2 seconds.',
  ],
};

const TARGET_REPS   = 3;
const MAX_REC_MS    = 20000;
const READY_HOLD_MS = 1500; // how long body must stay visible before auto-start
// Frames of the verified pre-recording half-kneeling hold, kept to prime
// both the live ankle rep detector and the final stored-clip reconstruction
// (analyzeView rebuilds its own tracker from scratch). ~2s at the recording
// model's frame rate.
const PRE_RECORD_BUFFER_MAX = 16;
// How often the ankle start-position cue repeats while the athlete is in
// frame but not yet in position.
const SETUP_CUE_REPEAT_MS = 9000;
const BODY_DETECT_MS = 500; // how long body must be visible to enter "ready" state

// Always opens on the front camera, so the athlete sees the skeleton
// tracking them on screen while they move.
// The Front/Rear button still switches for the test in progress, but the
// choice is no longer saved: before Nov 16, 2026 one tap in any test changed
// the camera every other test opened on, on that phone, from then on.
const DEFAULT_CAMERA = 'user';
function getCameraPref() { return DEFAULT_CAMERA; }

export function renderTestRunner(root, athleteId, assessmentId, testId) {
  const movementTest = MOVEMENT_SCREEN_TESTS.find(t => t.id === testId) || null;
  const secondaryTest = secondaryAssessmentTest(testId);
  const test       = movementTest || secondaryTest;
  const analyzer   = ANALYZERS[testId];
  const assessment = store.getAssessment(assessmentId);
  const athlete    = store.getAthlete(athleteId);

  if (!test || !assessment || !athlete) {
    root.append(el('div', { class: 'empty' }, 'Test or assessment not found.'));
    return;
  }

  if (!analyzer) {
    root.append(
      el('div', { class: 'card stack' },
        el('h2', {}, test.name),
        el('p', { class: 'muted' }, `Camera analysis for "${test.name}" is not yet implemented.`),
        el('a', { class: 'btn', href: `#/athletes/${athleteId}/assessments/${assessmentId}` }, '← Back'),
      ),
    );
    return;
  }

  const instructions = INSTRUCTIONS[testId] || { title: test.name, setup: [], movement: [] };
  const setupVideoUrl = getSetupVideo(testId);
  const viewSequence = test.captureViews || DEFAULT_VIEW_SEQUENCE;
  const hasSides = test.hasSides === true || SIDE_TESTS.has(testId);
  const isSecondary = !!secondaryTest;
  // Side order. Elbow test (Anthony, Dec 11 2026): always the non-surgical
  // arm first, when the host says which arm had surgery.
  // After the first measure the TJ app tests only the surgical arm.
  const surgerySideCtx = globalThis.__CHAMP_MOVEMENT_CONTEXT__?.surgerySide;
  const onlySurgicalCtx = test.nonSurgicalSideFirst && globalThis.__CHAMP_MOVEMENT_CONTEXT__?.onlySurgical === true
    && (surgerySideCtx === 'left' || surgerySideCtx === 'right');
  const FIRST_SIDE = onlySurgicalCtx ? surgerySideCtx
    : test.nonSurgicalSideFirst && (surgerySideCtx === 'left' || surgerySideCtx === 'right')
      ? (surgerySideCtx === 'left' ? 'right' : 'left') : 'left';
  const SECOND_SIDE = onlySurgicalCtx ? null : (FIRST_SIDE === 'left' ? 'right' : 'left');
  // A test line can be one string, or one per side ({ left, right }).
  const lineFor = (line, side) => (line && typeof line === 'object' ? line[side] : line);
  const timedHold = test.captureMode === 'timed_hold';
  const targetReps = timedHold ? null : (test.targetReps || TARGET_REPS);
  // Rep badge text. Hip rotation counts two blocks of three ("Ext 2 / 3").
  const repBadgeText = n => ANALYZERS[testId]?.formatRepBadge?.(n) ?? `${n} / ${targetReps}`;
  const captureLimitMs = test.captureMs || MAX_REC_MS;
  const useTrackingCapture = test.captureLandmarkerMode === 'video_tracking';
  const inferenceIntervalMs = test.captureInferenceIntervalMs || 0;
  const usePacedInference = inferenceIntervalMs > 0;
  const recordingInferenceIntervalMs = test.captureRecordingInferenceIntervalMs || 0;
  const captureCalibrationMs = test.captureCalibrationMs || 0;
  // Secondary (mobility) tests share the guided capture flow: a held start
  // position verified by the analyzer primes the rep detector. Camera gates
  // differ: ankle (half kneeling) uses the same full-body framing and
  // side-view checks as a squat; a lying-down test (hamstring 90-90) can't,
  // so it uses its analyzer's own leg framing and side-view checks.
  const useStartPositionGate = isSecondary && typeof analyzer.isStartPositionReady === 'function';
  const useStandardCameraGates = isSecondary && test.cameraGates === 'primary';
  const startPositionReady = (lm, side, videoAspect) => !!lm
    && analyzer.isStartPositionReady(lm, side, { videoAspect });
  // The same full-body positioning contract as the primary squat screen.
  const positioningText = 'Step into frame so your whole body is visible.';
  // viewFirst: cycle through all sides within each view before advancing view.
  // Sequence becomes: (view0,left) → (view0,right) → (view1,left) → (view1,right) → …
  const viewFirst = !!(test.viewFirst && hasSides);
  const backHref = isSecondary ? '#/assessments' : `#/athletes/${athleteId}/assessments/${assessmentId}`;

  const blankFrames   = () => Object.fromEntries(viewSequence.map(v => [v, []]));
  const blankAnalysis = () => Object.fromEntries(viewSequence.map(v => [v, null]));

  const runState = {
    phase: 'setup',
    viewFrames:   hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankFrames()]))   : blankFrames(),
    viewAnalysis: hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankAnalysis()])) : blankAnalysis(),
    result:              null,
    stream:              null,
    landmarker:          null,
    recordingLandmarker: null,  // fresh instance per recording set — no stale tracking
    recordingLandmarkerLoading: null,
    recordingLandmarkerRetryAt: 0,
    rafId:               null,
    repDetector:         null,
    debugMetricFn:       null,  // raw metric function for live chip display
    debugT:              null,  // DEBUG_T constants for live chip thresholds
    hasSpokenMovement:   false, // movement instructions spoken once per test session
    livePain:            null,
    captureConfirmations: {},
    // Replay clips: one per (side,) view — { blob, mime, offsetMs, mirrored }.
    // Recorded alongside pose detection; persisted to IndexedDB on save.
    videoClips:          hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, {}])) : {},
    clipRecorder:        null,
    clipFlushes:         [],
    captureGeneration:   0,
  };
  // Phone level (roll) for the ankle test: gates setup and corrects the shin
  // angle. Other tests never create it.
  runState.deviceLevel = isSecondary && test.requiresLevelPhone ? createDeviceLevel() : null;
  // Roll in the camera image's convention. The front camera's raw (unmirrored)
  // image runs opposite to the screen, so its sign flips.
  const cameraRollDeg = () => {
    const roll = runState.deviceLevel?.rollDeg;
    if (!Number.isFinite(roll)) return null;
    return runState.facingMode === 'user' ? -roll : roll;
  };

  // Side-aware getters/setters so the rest of the code stays oblivious to the dual structure.
  const framesAt   = (side, view) => hasSides ? runState.viewFrames[side][view]   : runState.viewFrames[view];
  const analysisAt = (side, view) => hasSides ? runState.viewAnalysis[side][view] : runState.viewAnalysis[view];
  const setFramesAt   = (side, view, val) => { if (hasSides) runState.viewFrames[side][view]   = val; else runState.viewFrames[view]   = val; };
  const setAnalysisAt = (side, view, val) => { if (hasSides) runState.viewAnalysis[side][view] = val; else runState.viewAnalysis[view] = val; };
  const setClipAt     = (side, view, val) => { if (hasSides) runState.videoClips[side][view] = val; else runState.videoClips[view] = val; };

  // ── Replay clip recording ──────────────────────────────────────────────────
  // A MediaRecorder runs on the camera stream from the moment a view starts
  // recording until the view is done, so the recap can play the athlete's own
  // footage under the tracking lines. Frame times on the landmark track are
  // `performance.now() - captureStartT`; the clip stores the recorder's actual
  // start on that same clock (`offsetMs`) so the replay can line the two up.
  // Everything here is best-effort — no recorder, no clip, the test still runs.
  const clipBitsPerSecond = isSecondary ? 1_500_000 : 2_500_000;
  function startClipRecording(side, view, captureStartT, mirrored) {
    discardClipRecording();
    const mime = pickRecorderMime();
    if (!mime || !runState.stream) return;
    // Follow-up tests (ankle, hamstring, T-spine, hip rotation) record a clip
    // too, so their results replay the athlete's own video like every other
    // test (Anthony, Nov 29, 2026). They were left out when the ankle test
    // was first built, so their replay was a skeleton on a blank background.
    // Their sets run longer (hip rotation up to 75 s a side), so the clip is
    // recorded lighter. It is kept for the results screen only, like their
    // landmark track, and is not saved to the phone.
    let rec;
    try {
      rec = new MediaRecorder(runState.stream, { mimeType: mime, videoBitsPerSecond: clipBitsPerSecond });
    } catch (err) {
      console.warn('[test-runner] MediaRecorder unavailable:', err?.message || err);
      return;
    }
    const entry = { rec, chunks: [], side, view, mime, captureStartT, startPerf: null, mirrored };
    rec.ondataavailable = (e) => { if (e.data && e.data.size) entry.chunks.push(e.data); };
    rec.onstart = () => { if (entry.startPerf == null) entry.startPerf = performance.now(); };
    entry.done = new Promise(resolve => { rec.onstop = () => resolve(); rec.onerror = () => resolve(); });
    try { rec.start(250); } catch (err) { console.warn('[test-runner] clip start failed:', err?.message || err); return; }
    if (entry.startPerf == null) entry.startPerf = performance.now();
    runState.clipRecorder = entry;
  }
  function finishClipRecording() {
    const entry = runState.clipRecorder;
    if (!entry) return Promise.resolve();
    runState.clipRecorder = null;
    try { if (entry.rec.state !== 'inactive') entry.rec.stop(); } catch { /* ignore */ }
    const flush = entry.done.then(() => {
      if (!entry.chunks.length) return;
      const blob = new Blob(entry.chunks, { type: entry.mime });
      setClipAt(entry.side, entry.view, {
        blob, mime: entry.mime, mirrored: entry.mirrored,
        offsetMs: Math.round((entry.startPerf ?? entry.captureStartT) - entry.captureStartT),
      });
    }).catch(err => console.warn('[test-runner] clip finish failed:', err?.message || err));
    runState.clipFlushes.push(flush);
    return flush;
  }
  function discardClipRecording() {
    const entry = runState.clipRecorder;
    if (!entry) return;
    runState.clipRecorder = null;
    try { if (entry.rec.state !== 'inactive') entry.rec.stop(); } catch { /* ignore */ }
  }

  // Drop everything captured on this run of the test (frames, analysis,
  // replay clips, capture confirmations, the result). Used by Restart on the
  // camera screen.
  function resetCaptured() {
    runState.viewFrames   = hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankFrames()]))   : blankFrames();
    runState.viewAnalysis = hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankAnalysis()])) : blankAnalysis();
    runState.videoClips   = hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, {}])) : {};
    runState.clipFlushes  = [];
    if (runState.captureConfirmations) runState.captureConfirmations = {};
    runState.livePain = null;
    runState.result = null;
  }

  const viewEl = el('div', {});
  root.append(viewEl);

  const cleanup = () => {
    try { document.getElementById('cap-diag')?.remove(); } catch { /* ignore */ }
    runState.captureGeneration += 1;
    if (runState.rafId)  cancelAnimationFrame(runState.rafId);
    if (runState.clipRecorder) finishClipRecording();
    if (runState.stream) runState.stream.getTracks().forEach(t => t.stop());
    runState.deviceLevel?.stop();
    // Invalidate an in-flight model creation. Its completion handler closes
    // the unused instance instead of attaching it to a finished capture.
    runState.recordingLandmarkerLoading = null;
    if (runState.recordingLandmarker) {
      try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
      runState.recordingLandmarker = null;
    }
    runState.stream = null;
    runState.landmarker = null;
  };

  function setPhase(next) {
    runState.phase = next;
    render();
  }

  function render() {
    viewEl.innerHTML = '';
    try {
      if      (runState.phase === 'setup')   renderSetup();
      else if (runState.phase === 'pain')    renderPain();
      else if (runState.phase === 'demo')    renderDemo();
      else if (runState.phase === 'capture') renderCapture();
      else if (runState.phase === 'results') renderResults();
    } catch (err) {
      // A crash here used to leave the page completely blank. Show a fallback
      // so the athlete can at least back out, and log the stack for debugging.
      console.error('[test-runner] render failed in phase', runState.phase, err);
      viewEl.innerHTML = '';
      viewEl.append(
        el('div', { class: 'card stack' },
          el('h2', {}, 'Something went wrong showing your results'),
          el('p', { class: 'muted' }, 'Your capture was saved. Tap below to head back to the assessment.'),
          el('p', { class: 'muted', style: 'font-size: 13px;' }, String(err?.message || err)),
          el('a', { class: 'btn', href: backHref, onClick: clearFullFlow }, '← Back to assessment'),
        ),
      );
    }
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  function renderSetup() {
    const idx = MOVEMENT_SCREEN_TESTS.findIndex(t => t.id === testId);
    const eyebrow = isSecondary
      ? test.eyebrow
      : idx >= 0 ? `Movement Screen \u00b7 ${idx + 1} of ${MOVEMENT_SCREEN_TESTS.length}` : 'Movement Screen';
    // The test just before this one, when it already has a result: one tap
    // back to redo it, instead of the phone's Back overshooting (Mike, Dec 1 2026).
    const prevTest = !isSecondary && idx > 0 ? MOVEMENT_SCREEN_TESTS[idx - 1] : null;
    const prevDone = prevTest && store.getAssessment(assessmentId)?.movementScreen?.[prevTest.id];
    viewEl.append(renderTestIntro({
      eyebrow,
      title: instructions.title,
      testId,
      videoUrl: setupVideoUrl,
      prev: prevDone ? { label: prevTest.name, href: `#/athletes/${athleteId}/assessments/${assessmentId}/tests/${prevTest.id}` } : null,
      backHref,
      onCancel: clearFullFlow,
      // Unlock SpeechSynthesis on iOS Safari — must run inside the gesture.
      onStart: () => {
        primeSpeech();
        // iPhone only allows motion-sensor access from inside a tap. Ask here,
        // then listen; a denial just means the level can't be verified.
        if (runState.deviceLevel) {
          runState.deviceLevel.requestPermission()
            .finally(() => runState.deviceLevel?.start());
        }
        setPhase('demo');
      },
    }));
  }

  // ── Studio intro helpers ────────────────────────────────────────────────────

  function studioStep(num, iconSvg, title, text) {
    return el('div', { class: 'studio-step', dataset: { num } },
      el('div', { class: 'studio-step-icon', html: iconSvg }),
      el('div', { class: 'studio-step-title' }, title),
      el('div', { class: 'studio-step-text' }, text),
    );
  }

  function measureChip(pathD, label) {
    const svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${pathD}"/></svg>`;
    return el('span', { class: 'measure-chip' },
      el('span', { html: svg, style: 'display: inline-flex;' }),
      label,
    );
  }

  function phoneIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><line x1="11" y1="18" x2="13" y2="18"/></svg>`;
  }
  function stanceIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><path d="M12 7.5v6M9 11l-2 4M15 11l2 4M9 22v-7M15 22v-7"/></svg>`;
  }
  function moveIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
  }

  function equipmentForTest(id) {
    if (id === 'step_down') return 'Low step';
    if (id === 'push' || id === 'pull') return 'Band or bar';
    return 'None';
  }

  // ── Pain check ─────────────────────────────────────────────────────────────

  function renderPain() {
    const heroIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg>';
    const dangerIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>';
    const safeIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';

    const showPainDetails = () => {
      const regions = painRegionsForMovement(testId);
      const regionSelect = el('select', { class: 'pain-field', 'aria-label': 'Pain location' },
        el('option', { value: '' }, 'Select location'),
        ...regions.map(region => el('option', { value: region.id }, region.label)),
      );
      const sideSelect = el('select', { class: 'pain-field', 'aria-label': 'Pain side' },
        el('option', { value: '' }, 'Select side'),
        el('option', { value: 'left' }, 'Left'),
        el('option', { value: 'right' }, 'Right'),
        el('option', { value: 'bilateral' }, 'Both sides'),
        el('option', { value: 'midline' }, 'Midline'),
        el('option', { value: 'unknown' }, 'Not sure'),
      );
      const sideWrap = el('label', { class: 'pain-detail-field' },
        el('span', {}, 'Which side?'), sideSelect);
      const rating = el('input', {
        class: 'pain-scale-input', type: 'range', min: '1', max: '10', step: '1', value: '1',
        'aria-label': 'Pain intensity from 1 to 10',
      });
      const ratingValue = el('strong', { class: 'pain-scale-value' }, '1/10');
      rating.addEventListener('input', () => { ratingValue.textContent = `${rating.value}/10`; });
      regionSelect.addEventListener('change', () => {
        sideWrap.hidden = !painRegionRequiresSide(regionSelect.value);
        if (sideWrap.hidden) sideSelect.value = '';
      });
      const error = el('p', { class: 'pain-form-error', role: 'alert' });
      const detail = el('div', { class: 'pain-detail-card' },
        el('label', { class: 'pain-detail-field' }, el('span', {}, 'Where?'), regionSelect),
        sideWrap,
        el('div', { class: 'pain-detail-field' },
          el('span', {}, 'How much?'),
          el('div', { class: 'pain-scale-head' },
            el('span', {}, '0 = no pain'), ratingValue, el('span', {}, '10 = worst imaginable pain')),
          rating,
        ),
        error,
        el('button', {
          type: 'button', class: 'btn',
          onClick: () => {
            try {
              const pain = buildMovementPainRecord({
                athleteId, assessmentId, movementId: testId, painPresent: true,
                intensity: Number(rating.value), bodyRegion: regionSelect.value,
                anatomicalSide: sideWrap.hidden ? 'not_applicable' : sideSelect.value,
                timestamp: new Date().toISOString(),
                entryPoint: 'post_capture',
              });
              runState.result.painReported = true;
              runState.result.pain = pain;
              runState.result.symptomState = 'pain_reported';
              runState.result.notes = 'Athlete reported pain during this test.';
              setPhase('results');
            } catch {
              error.textContent = 'Select where you felt pain, the side when relevant, and a 1–10 rating.';
            }
          },
        }, 'Save pain report'),
        // Tapped "Yes" by mistake: return to the question. The captured reps
        // and analysis are untouched — nothing is saved until the report is.
        el('button', {
          type: 'button', class: 'btn ghost',
          onClick: () => { viewEl.innerHTML = ''; renderPain(); },
        }, '\u2190 Back \u2014 I didn\u2019t mean to tap that'),
      );
      viewEl.innerHTML = '';
      viewEl.append(detail);
    };

    viewEl.append(
      el('div', { class: 'pain-check' },
        el('div', { class: 'pain-check-hero' },
          el('div', { class: 'pain-check-icon', html: heroIconSvg }),
          el('div', { class: 'pain-check-eyebrow' }, 'Safety check'),
          el('h2', { class: 'pain-check-title' },
            'Did you experience any pain during that test?'),
          el('p', { class: 'pain-check-sub' },
            'Different from normal soreness — sharp, pinching, or anything that didn\u2019t feel right.'),
        ),

        el('div', { class: 'pain-options' },
          el('button', {
            type: 'button', class: 'pain-option danger',
            onClick: showPainDetails,
          },
            el('div', { class: 'pain-option-icon', html: dangerIconSvg }),
            el('div', { class: 'pain-option-title' }, 'Yes, I felt pain'),
            el('div', { class: 'pain-option-sub' }, 'We\u2019ll flag it for your coach to review.'),
          ),

          el('button', {
            type: 'button', class: 'pain-option safe',
            onClick: () => {
              runState.result.painReported = false;
              runState.result.symptomState = 'no_pain_reported';
              runState.result.notes = '';
              runState.result.pain = buildMovementPainRecord({
                athleteId, assessmentId, movementId: testId, painPresent: false,
                timestamp: new Date().toISOString(),
              });
              setPhase('results');
            },
          },
            el('div', { class: 'pain-option-icon', html: safeIconSvg }),
            el('div', { class: 'pain-option-title' }, 'No, I\u2019m good'),
            el('div', { class: 'pain-option-sub' }, 'Continue to your results.'),
          ),
        ),

        el('div', { class: 'pain-check-footnote' },
          'Reporting pain doesn\u2019t hurt your overall score.'),
      ),
    );
  }

  function buildCaptureResult(pain = null) {
    const allViewResults = hasSides
      ? Object.values(runState.viewAnalysis).flatMap(side => Object.values(side))
      : Object.values(runState.viewAnalysis);
    const combined = analyzer.consolidateViews(allViewResults);
    const tracksForView = (frames, view) => downsampleTrack(frames[view] || [], 12, { keepWorld: true });
    const peaksForSide = sideAnalysis => Object.fromEntries(
      viewSequence.map(view => [view, sideAnalysis?.[view]?.peakFrames || []]));
    const metricsForSide = sideAnalysis => Object.fromEntries(
      viewSequence.map(view => [view, sideAnalysis?.[view]?.metrics || {}]));
    const viewTracks = hasSides
      ? Object.fromEntries(SIDE_SEQUENCE.map(side => [side,
          Object.fromEntries(viewSequence.map(view => [view, tracksForView(runState.viewFrames[side], view)])),
        ]))
      : Object.fromEntries(viewSequence.map(view => [view, tracksForView(runState.viewFrames, view)]));
    const peakFrames = hasSides
      ? Object.fromEntries(SIDE_SEQUENCE.map(side => [side, peaksForSide(runState.viewAnalysis[side])]))
      : peaksForSide(runState.viewAnalysis);
    const metrics = hasSides
      ? Object.fromEntries(SIDE_SEQUENCE.map(side => [side, metricsForSide(runState.viewAnalysis[side])]))
      : metricsForSide(runState.viewAnalysis);
    if (isSecondary) {
      return {
        ...combined,
        capturedAt: new Date().toISOString(),
        measurementMethod: testId === 'hamstring_90_90'
          ? 'three_rep_2d_supine_active_knee_extension_90_90'
          : testId === 'tspine_rotation'
            ? 'three_rep_2d_quadruped_lumbar_locked_thoracic_rotation'
            : testId === 'hip_rotation'
              ? 'three_rep_2d_seated_hip_rotation'
              : testId === 'elbow_rom'
                ? 'three_rep_2d_standing_elbow_flexion_extension'
              : 'three_rep_2d_weight_bearing_tibial_inclination',
        validationStatus: 'camera_validation_pilot',
        programEligibility: 'not_validated_for_automatic_prescription',
        painReported: pain?.painPresent === true,
        pain: pain || null,
        symptomState: pain?.painPresent ? 'pain_reported' : 'no_pain_reported',
        notes: pain?.painPresent ? 'Athlete reported pain during this test.' : '',
        hasSides,
        viewAnalysis: runState.viewAnalysis,
        metrics,
        peakFrames,
        viewTracks,
        videoAspect: runState.videoAspect || null,
      };
    }
    const structuredFindings = buildMovementFindings(testId, runState.viewAnalysis, hasSides);
    const canonicalFindings = withFrameAspect(runState.videoAspect, () => buildCanonicalMovementFindings(testId, runState.viewAnalysis, hasSides));
    const canonicalDetected = detectedCanonicalFindings(canonicalFindings);
    // 10-point criteria model (docs/movement-scoring-10pt-proposal.md). Falls
    // back to the legacy 2/3 rubric only if the criteria table has no entry.
    const painPresent = pain?.painPresent === true;
    const criteria = scoreMovementCriteria(testId, runState.viewAnalysis, {
      hasSides, painReported: painPresent, evidenceStatus: combined.status,
    });
    const scoreFields = criteria
      ? {
          score: criteria.score,
          scale: 10,
          measuredScore: criteria.measuredScore ?? criteria.score,
          criteria: criteria.criteria,
          sideScores: criteria.sideScores || null,
          sideCriteria: criteria.sideCriteria || null,
          asymmetry: criteria.asymmetry || null,
        }
      : { score: scoreAssessedMovement(combined.status, canonicalDetected.length) };
    return {
      ...scoreFields,
      compensations: combined.compensations,
      // `findings` remains the detected athlete-facing subset. The complete
      // canonical set retains continuous measurements and assessability.
      findings: canonicalDetected,
      canonicalFindings,
      legacyFindings: structuredFindings,
      evidenceQuality: {
        status: combined.status,
        assessableViewCount: combined.assessableViewCount,
        requiredViewCount: combined.requiredViewCount,
        insufficientViewCount: combined.insufficientViewCount,
        reasons: combined.reasons,
      },
      painReported: pain?.painPresent === true,
      pain: pain || null,
      symptomState: pain?.painPresent ? 'pain_reported' : 'no_pain_reported',
      capturedAt: new Date().toISOString(),
      notes: pain?.painPresent ? 'Athlete reported pain during this test.' : '',
      hasSides,
      viewAnalysis: runState.viewAnalysis,
      metrics,
      peakFrames,
      viewTracks,
      videoAspect: runState.videoAspect || null,
    };
  }

  // ── Demo video ─────────────────────────────────────────────────────────────

  function renderDemo() {
    if (!instructions.videoSrc) {
      // Speak after camera/model startup; pre-camera timer speech is unreliable
      // on iOS and previously caused silent Lateral Lunge and Push captures.
      setPhase('capture');
      return;
    }

    const videoEl = el('video', {
      src: instructions.videoSrc,
      autoplay: '',
      playsinline: '',
      muted: '',
      style: 'width: 100%; height: 100%; object-fit: contain;',
    });

    const titleEl = el('div', {
      style: 'position: absolute; top: 20px; left: 0; right: 0; text-align: center; color: #fff; font-size: 18px; font-weight: 700; letter-spacing: .4px; text-shadow: 0 1px 6px rgba(0,0,0,.7); z-index: 10;',
    }, instructions.title);

    const skipBtn = el('button', {
      style: 'position: absolute; bottom: 32px; right: 24px; z-index: 10; background: rgba(0,0,0,0.6); color: #fff; border: 1px solid rgba(255,255,255,0.3); border-radius: 8px; padding: 8px 18px; font-size: 13px; cursor: pointer;',
      onClick: () => {
        cancelSpeech();
        videoEl.pause();
        wrapper.style.opacity = '0';
        setTimeout(() => setPhase('capture'), 350);
      },
    }, 'Skip →');

    const wrapper = el('div', {
      style: 'position: fixed; inset: 0; z-index: 100; background: #000; transition: opacity 0.35s ease;',
    }, videoEl, titleEl, skipBtn);

    videoEl.onended = () => {
      wrapper.style.opacity = '0';
      setTimeout(() => setPhase('capture'), 350);
    };

    viewEl.append(wrapper);
  }

  // ── Capture — all required views flow automatically ────────────────────────

  function renderCapture() {
    beginTestAudio();   // every test starts with the cues on

    // Ankle used to keep all orientation and rep cues visual-only during
    // capture: Safari/WebKit froze the camera picture the moment
    // speechSynthesis spoke over an active getUserMedia stream (#59). That
    // cause is now handled for every movement screen (js/speech.js's
    // recorded-clip path plus js/camera-watchdog.js), so ankle no longer
    // needs its own silence — it uses the same captureSpeak path as a
    // primary movement test. The athlete asked for this because they can't
    // watch the screen and move at the same time (Nov 14, 2026, #56).
    cancelSpeech(); // clear pre-camera utterances before stream starts
    const captureSpeak = (line, interrupt = false, options = {}) => speak(line, interrupt, options);
    const captureCancelSpeech = () => cancelSpeech();
    const captureIsSpeaking = () => isSpeaking();
    // Ankle test only: draw the legs as they are in half kneeling (see
    // limbChainsFor in pose/draw.js). Every other test draws as before.
    const halfKneelFoot = makeHalfKneelFoot();
    const noArms = NO_ARMS_TEST_IDS.has(testId);
    const poseDrawFor = (lm, w, h, side) => {
      const drawn = testId === 'ankle_dorsiflexion' && (side === 'left' || side === 'right')
        ? halfKneelFoot.apply(lm, w, h, side) : { landmarks: lm, opts: {} };
      // cs (the capture state, declared below) holds the view being recorded.
      const hideFoldedTrunk = (FOLDED_TRUNK_VIEWS[testId] || []).includes(cs.view);
      // Side views that draw only the side of the body facing the camera
      // (toe touch). Which side that is, is judged from how well each leg is
      // seen and then held, so the drawing never hops to the far leg.
      let onlySide = null;
      if ((NEAR_SIDE_ONLY_VIEWS[testId] || []).includes(cs.view)) {
        if (nearSidePicker.view !== cs.view) { nearSidePicker.reset(); nearSidePicker.view = cs.view; }
        onlySide = nearSidePicker.pick(lm);
      }
      if (!noArms && !hideFoldedTrunk && !onlySide) return drawn;
      return { ...drawn, opts: { ...drawn.opts, ...(noArms ? { noArms: true } : {}), ...(hideFoldedTrunk ? { hideFoldedTrunk: cs.view } : {}), ...(onlySide ? { onlySide } : {}) } };
    };
    const nearSidePicker = makeNearSidePicker();
    // Lateral lunge only: tell the live rep counter which view is being
    // recorded, the same as the replay is told, so the side view is never
    // counted by the front-view rules or the other way round. Every other
    // test's live counter is created exactly as before.
    const liveDetectorView = view => (testId === 'lateral_lunge' ? { view } : {});
    // Ankle: "get on your right knee, left side to the camera" — spoken when
    // the athlete is in frame but not yet in that side's start position, and
    // repeated (not interrupting anything) while they are still getting there.
    const speakSetupCue = (cs, t) => {
      const cue = test.setupPrompts?.[cs.side];
      if (!cue || captureIsSpeaking()) return;
      if (cs.setupCueSide === cs.side && t - cs.setupCueAt < (test.setupCueRepeatMs || SETUP_CUE_REPEAT_MS)) return;
      cs.setupCueSide = cs.side;
      cs.setupCueAt = t;
      captureSpeak(cue, false, { rate: MOVEMENT_SPEECH_RATE });
    };

    const captureGeneration = ++runState.captureGeneration;
    const captureIsActive = () => (
      runState.phase === 'capture' && runState.captureGeneration === captureGeneration
    );
    const videoEl    = el('video', { playsinline: '', autoplay: '', muted: '' });
    // The muted attribute alone does not mute an element made in script; an
    // unmuted camera picture competes with the spoken cues for the phone's audio.
    videoEl.muted = true;
    const canvasEl   = el('canvas', {});
    let facingMode = getCameraPref();
    runState.facingMode = facingMode;
    const videoInferenceGate = createVideoInferenceGate(inferenceIntervalMs);
    // Drawing only (see the draw call in the loop). A joint that moves 3% of
    // the picture or more between frames is drawn exactly where it was found.
    const recordingDisplaySmoother = makeDisplaySmoother({ alpha: 0.3, resetMs: 500, adaptiveDist: 0.03 });
    // Recording-only throttle. The setup and body-framing path remains
    // identical to squat. This gate only creates a short, repaint-friendly
    // interval after a live ankle IMAGE/CPU recording detection completes.
    const recordingInferenceGate = recordingInferenceIntervalMs > 0
      ? createVideoInferenceGate(recordingInferenceIntervalMs) : null;
    let streamChanging = true;

    // ── Capture diagnostics (issue #59) ───────────────────────────────────────
    // A read-only readout for troubleshooting a capture: whether the camera is
    // delivering frames, whether the pose model is up, and what error the
    // detector is throwing. Shown ONLY with localStorage 'cta:diagBox' = '1'
    // (its own switch since Nov 19, 2026: 'cta:diag' also keeps debug frames,
    // and a phone left with that on kept showing the green box to athletes).
    // Until Nov 16, 2026 it also appeared on its own after 8-12 s of setup,
    // which put a green debug box over every athlete who took a moment to get
    // into position. It never changes what capture does.
    document.getElementById('cap-diag')?.remove();
    const diag = { startedAt: performance.now(), loops: 0, tries: 0, found: 0, errors: 0, lastError: '', shownAt: 0,
      recorded: false, lastVT: -1, vtChangedAt: performance.now(), vtStalls: 0, detectMs: 0, detectMax: 0, muteEvents: 0, watched: null };
    const diagEl = el('div', { id: 'cap-diag', hidden: true,
      style: 'position:fixed;left:6px;top:calc(6px + env(safe-area-inset-top,0px));z-index:99999;max-width:92vw;padding:6px 8px;border-radius:8px;background:rgba(0,0,0,.78);color:#9fe6a0;font:10px/1.35 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word;pointer-events:none;' });
    document.body.append(diagEl);
    let diagForced = false;
    try { diagForced = localStorage.getItem('cta:diagBox') === '1'; } catch { /* ignore */ }
    const updateDiag = (now, phase) => {
      if (now - diag.shownAt < 500) return;
      // Camera-frame clock: does the picture advance? A frozen picture with a
      // live detector looks like poses "bouncing" on one still frame.
      const vt = videoEl.currentTime || 0;
      if (vt !== diag.lastVT) { diag.lastVT = vt; diag.vtChangedAt = now; }
      else if (now - diag.vtChangedAt > 1500 && !diag.vtStalled) { diag.vtStalled = true; diag.vtStalls++; }
      if (vt !== diag.lastVT || now - diag.vtChangedAt <= 1500) diag.vtStalled = false;
      const track = runState.stream?.getVideoTracks?.()[0] || null;
      if (track && diag.watched !== track) {
        diag.watched = track;
        try { track.addEventListener('mute', () => { diag.muteEvents++; }); } catch { /* ignore */ }
      }
      if (phase === 'recording') diag.recorded = true;
      if (!diagForced) { if (!diagEl.hidden) diagEl.hidden = true; return; }
      diag.shownAt = now;
      let native = false;
      try { native = !!window.Capacitor?.isNativePlatform?.(); } catch { /* ignore */ }
      diagEl.hidden = false;
      diagEl.textContent = [
        `diag v${window.__CTA_VERSION__ || 'web'} ${native ? 'app' : 'browser'} ${Math.round((now - diag.startedAt) / 1000)}s`,
        `video rs=${videoEl.readyState} ${videoEl.videoWidth}x${videoEl.videoHeight} t=${(videoEl.currentTime || 0).toFixed(1)} paused=${videoEl.paused}`,
        `stream=${runState.stream ? runState.stream.getVideoTracks().map(tr => `${tr.readyState}${tr.muted ? '/muted' : ''}`).join(',') : 'none'} cam=${facingMode}`,
        `model=${runState.landmarker ? 'ready' : 'none'} rec=${runState.recordingLandmarker ? 'ready' : 'none'} phase=${phase}`,
        `loops=${diag.loops} tries=${diag.tries} found=${diag.found} errors=${diag.errors}`,
        `frame t ${now - diag.vtChangedAt > 1500 ? 'STALLED ' + Math.round((now - diag.vtChangedAt) / 1000) + 's' : 'moving'} stalls=${diag.vtStalls} mutes=${diag.muteEvents}`,
        `detect last=${Math.round(diag.detectMs)}ms max=${Math.round(diag.detectMax)}ms audio=${isAudioEnabled() ? 'on' : 'off'}`,
        audioDiagLine(),
        `${(navigator.userAgent.match(/OS [\d_]+/) || [''])[0]}`,
        diag.lastError ? `err: ${diag.lastError}` : '',
      ].filter(Boolean).join('\n');
    };

    const prepareRecordingLandmarker = reason => {
      if (useTrackingCapture) {
        runState.recordingLandmarkerLoading = null;
        if (runState.recordingLandmarker) {
          try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
          runState.recordingLandmarker = null;
        }
        return;
      }
      if (runState.recordingLandmarker || runState.recordingLandmarkerLoading) return;
      if (performance.now() < runState.recordingLandmarkerRetryAt) return;
      const loading = createRecordingLandmarker();
      runState.recordingLandmarkerLoading = loading;
      loading
        .then(fresh => {
          if (runState.recordingLandmarkerLoading !== loading) {
            try { fresh.close(); } catch { /* ignore */ }
            return;
          }
          runState.recordingLandmarker = fresh;
          runState.recordingLandmarkerRetryAt = 0;
        })
        .catch(error => {
          runState.recordingLandmarkerRetryAt = performance.now() + 2000;
          console.warn(`[test-runner] recording landmarker ${reason} failed:`, error);
        })
        .finally(() => {
          if (runState.recordingLandmarkerLoading === loading) {
            runState.recordingLandmarkerLoading = null;
          }
        });
    };

    const viewLabel = el('span', { class: 'cap-view-tag-name' }, VIEW_INFO[viewSequence[0]].label);
    const viewTag   = el('div', { class: 'cap-view-tag' },
      el('div', { class: 'cap-view-tag-row' },
        el('span', { class: 'cap-view-tag-dot' }),
        viewLabel,
      ),
    );

    const cameraToggleBtn = el('button', { class: 'cap-control-btn' });
    cameraToggleBtn.append(
      el('span', { html: cameraIconSvg() }),
      el('span', { class: 'cap-control-label' }, facingMode === 'environment' ? 'Rear' : 'Front'),
    );

    const audioIcon  = el('span', { html: isAudioEnabled() ? audioOnIconSvg() : audioOffIconSvg() });
    const audioLabel = el('span', { class: 'cap-control-label' }, isAudioEnabled() ? 'Audio' : 'Muted');
    const audioToggleBtn = el('button', {
      class: 'cap-control-btn' + (isAudioEnabled() ? '' : ' off'),
      onClick: () => {
        // Toggle also counts as a gesture — prime in case audio was muted from the start.
        primeSpeech();
        const on = !isAudioEnabled();
        setAudioEnabled(on);
        audioToggleBtn.classList.toggle('off', !on);
        audioIcon.innerHTML = on ? audioOnIconSvg() : audioOffIconSvg();
        audioLabel.textContent = on ? 'Audio' : 'Muted';
      },
    });
    audioToggleBtn.append(audioIcon, audioLabel);

    // Camera watchdog (js/camera-watchdog.js): acts only when the picture has
    // stopped — replays a paused camera view, reopens a camera that delivers
    // no frames, and after a second stall switches the cues off. It never
    // runs while the camera is being switched or before tracking is up.
    // Ankle is no longer an exception: see the audio notes near captureSpeak
    // below for why its cues were silenced before and why that's now safe.
    let restartStreamForWatchdog = null;
    watchCameraFeed({
      videoEl,
      isLive: () => captureIsActive() && !streamChanging && !!restartStreamForWatchdog
        && !!runState.stream && runState.stream.getVideoTracks().some(tr => tr.readyState === 'live'),
      restart: () => restartStreamForWatchdog?.(),
      onAutoMute: () => {
        audioToggleBtn.classList.add('off');
        audioIcon.innerHTML = audioOffIconSvg();
        audioLabel.textContent = 'Muted';
      },
    });

    const controls = el('div', { class: 'cap-controls' }, cameraToggleBtn, audioToggleBtn);
    const topbar   = el('div', { class: 'cap-topbar' }, viewTag, controls);

    const camWrap    = el('div', { class: facingMode === 'user' ? 'camera-wrap mirrored' : 'camera-wrap' }, videoEl, canvasEl);
    const bigOverlay = el('div', { class: 'camera-overlay hidden' }, '');
    const statusBar  = el('div', { class: 'cap-status' }, 'Starting camera…');
    const repBadge   = el('div', { class: 'cap-rec' }, '');
    const cancelBtn  = el('a', { class: 'cap-cancel-btn', href: backHref, onClick: clearFullFlow }, 'Cancel');
    const painStopBtn = el('button', {
      class: 'cap-pain-stop-btn', type: 'button', 'aria-label': 'Report pain and stop capture',
    }, 'Pain / Stop');

    // Reposition button — restarts the camera stream to force MediaPipe to
    // drop its stale tracker and do a fresh detection. Useful when the athlete
    // has stepped out of frame to adjust the phone and the skeleton has "locked".
    const repositionBtn = el('button', {
      class: 'cap-cancel-btn',
      style: 'margin-left:8px;',
      type: 'button',
    }, '↺ Reposition');
    // Restart — start this test over from the first position, without having
    // to finish it first (beta tester, Dec 7 2026, build 178: "guy walked
    // behind me so I had to move and accidentally did the wrong leg. Have to
    // go all the way to the end before I can start over"). It sits in the
    // bottom bar with Cancel and Reposition, so it hides with them once the
    // athlete is framed and comes back on a tap of the screen (Anthony:
    // "hidden like the other buttons unless the user taps the screen").
    const restartBtn = el('button', {
      class: 'cap-cancel-btn cap-restart-btn', type: 'button', 'aria-label': 'Restart this test from the beginning',
    }, 'Restart');
    cameraToggleBtn.disabled = true;
    repositionBtn.disabled = true;

    const bottombar  = el('div', { class: 'cap-bottombar' }, statusBar,
      el('div', { class: 'cap-safety-actions' }, painStopBtn, cancelBtn, repositionBtn, restartBtn));
    // Tiny live debug chip showing what orientation the system thinks it sees
    // — invaluable for diagnosing back-view issues on the user's actual device.
    // Toggle with `localStorage.cta:debugOrient = '1'` in the dev console.
    const debugChip  = el('div', {
      class: 'orient-debug',
      style: 'position:absolute;top:6px;left:6px;background:rgba(0,0,0,.55);color:#fff;font:11px/1.3 ui-monospace,monospace;padding:4px 6px;border-radius:4px;z-index:5;pointer-events:none;',
    }, '');
    const debugOn = localStorage.getItem('cta:debugOrient') === '1';
    let showLiveMetric = false;
    try { showLiveMetric = localStorage.getItem('cta:debugMetric') === '1'; } catch { /* ignore */ }
    if (!debugOn) debugChip.style.display = 'none';

    // ── Live metric chip ──────────────────────────────────────────────────────
    // Developer readout: the raw metric value + threshold, to see in real time
    // whether the signal is reaching the threshold. Hidden from athletes on
    // every assessment (Diwesh, Nov 19, 2026): it showed as a box of numbers
    // that turned green mid-rep on the lunges and follow-up tests. Shown only
    // with localStorage 'cta:debugMetric' = '1'. Display only: rep detection
    // never reads it.
    // Colour: grey = below threshold (direction=above) or above threshold (direction=below)
    //         green = threshold crossed → rep window open
    const metricChip = el('div', {
      style: 'position:absolute;bottom:54px;right:8px;background:rgba(0,0,0,.65);color:#fff;font:12px/1.5 ui-monospace,monospace;padding:4px 8px;border-radius:6px;z-index:5;pointer-events:none;display:none;max-width:160px;',
    }, '');

    // Small corner Pain / Stop — the only control left on screen once the
    // athlete is framed (the full bottom bar would sit over their feet).
    const cornerStopBtn = el('button', {
      class: 'cap-corner-stop', type: 'button', 'aria-label': 'Report pain and stop capture',
    }, 'Pain / Stop');

    const camWrapper = el('div', { class: 'cap-screen' },
      camWrap, debugChip, metricChip, bigOverlay, repBadge, topbar, bottombar, cornerStopBtn);
    // ── Clear view ──────────────────────────────────────────────────────────
    // Once the athlete is framed (ready) and while they do reps (recording),
    // the controls fade out so nothing covers their feet, hands or head; only
    // the rep counter and the corner Pain / Stop stay. Any other phase
    // (setting up, out of frame, between sets, pain sheet) brings them back.
    // A tap anywhere on the screen shows them for 4 s without interrupting.
    // Display only — capture, framing and rep detection are untouched.
    let chromeClean = false, peekTimer = 0;
    function syncClearView(phase) {
      const clean = phase === 'ready' || phase === 'recording';
      if (clean === chromeClean) return;
      chromeClean = clean;
      camWrapper.classList.toggle('cap-clean', clean);
      if (!clean) { clearTimeout(peekTimer); camWrapper.classList.remove('cap-peek'); }
    }
    camWrapper.addEventListener('pointerdown', (e) => {
      if (!chromeClean || e.target.closest('button, a, .live-pain-sheet')) return;
      camWrapper.classList.add('cap-peek');
      clearTimeout(peekTimer);
      peekTimer = setTimeout(() => camWrapper.classList.remove('cap-peek'), 4000);
    });

    viewEl.append(camWrapper);

    // Confidence view (trial, Anthony, Dec 4, 2026; squat and overhead reach
    // so far): while recording,
    // the full skeleton is replaced by the measured lines, a bar, a
    // tracking light and a rep tick. Drawing only; see pose/confidence-view.js.
    const confidenceHud = CONFIDENCE_VIEW_TESTS.has(testId) ? mountConfidenceHud(camWrapper, testId) : null;

    // Per-view capture state — lives entirely inside this render cycle.
    const cs = {
      side:             hasSides ? FIRST_SIDE : null,
      view:             viewSequence[0],
      // The ankle starts directly in the same 'idle' positioning state as
      // squat. Other sided primary tests retain their timed side introduction.
      phase:            hasSides && !isSecondary ? 'finishing' : 'idle',   // idle | ready | recording | finishing
      lastBodySeen:     0,
      readyAt:          0,
      recStartT:        0,
      spokenRep:        0,
      lastGuidanceMsg:  '',       // prevents repeating the same voice cue every frame
      lastOrientAudio:  '',       // last orientation cue spoken (rate-limit)
      lastOrientAt:     0,
      lastBodyMidY:     null,     // hip-midpoint Y from previous frame (camera-stability check)
      camMoveCooldown:  0,        // timestamp — ignore rep ticks until after this
      captureProvenance: null,    // required view confirmed by the guided pre-recording gate
      orientSilenceUntil: Infinity,
      repOffset:         0,
      captureStartT:     0,
      segmentStartT:     0,
      calibrating:       false,
      safetyPaused:      false,
      phaseBeforePain:   null,
      lastCompletedFrameCount: 0,
      lastCountedRep:    0,
      transitionVersion: 0,
      unframedSince:     0,       // idle: when the framing check last started failing
      lastTrackerReset:  0,       // last time the framing tracker was rebuilt
      trackerResetting:  false,
    };
    const ORIENT_REPEAT_MS = ORIENTATION_RESPONSE_MS;
    const FRAMING_STUCK_MS     = 5000;   // unframed this long in idle → rebuild framing tracker
    const FRAMING_RESET_GAP_MS = 8000;   // never rebuild more often than this
    const SIDE_INTRO_MS    = 3500;

    const currentRepCount = () => completedRepTotal(cs.repOffset, runState.repDetector?.count ?? 0);

    function analyzeInterruptedView() {
      const frames = framesAt(cs.side, cs.view);
      const attemptedRepCount = currentRepCount();
      const analyzeOpts = {
        ...(hasSides ? { side: cs.side } : {}), testId, attemptedRepCount,
        captureProvenance: cs.captureProvenance,
        videoAspect: runState.videoAspect || null,
      };
      let result;
      try { result = analyzer.analyzeView(frames, cs.view, analyzeOpts); }
      catch (error) {
        result = {
          repCount: 0, attemptedRepCount, compensations: [], metrics: {},
          notes: error.message,
          evidenceQuality: {
            status: 'insufficient_evidence', usableRepCount: 0,
            attemptedRepCount, reasons: ['not_enough_analyzable_reps'],
          },
          peakFrames: [], repResults: [],
        };
      }
      setAnalysisAt(cs.side, cs.view, result);
    }

    function finalizeLivePain() {
      if (!analysisAt(cs.side, cs.view)) analyzeInterruptedView();
      runState.result = buildCaptureResult(runState.livePain);
      cleanup();
      setPhase('results');
    }

    // Take the capture out of the pain pause and carry on from the last
    // completed rep — used after a saved report ("Continue Test") and when the
    // athlete tapped Pain / Stop by mistake ("Cancel"). Nothing captured so
    // far is discarded.
    function resumeCapture(sheet) {
      if (cs.phaseBeforePain === 'finishing') {
        cs.safetyPaused = false;
        sheet.remove();
        handleViewDone();
        return;
      }
      cs.repOffset = currentRepCount();
      runState.repDetector = analyzer.createRepDetector({
        ...(hasSides ? { side: cs.side } : {}),
        ...liveDetectorView(cs.view),
        videoAspect: runState.videoAspect || null,
        // Hip rotation needs this to resume in the right block; others ignore it.
        repOffset: cs.repOffset,
      });
      cs.safetyPaused = false;
      cs.segmentStartT = cs.calibrating ? Infinity : performance.now();
      cs.phase = cs.phaseBeforePain === 'recording' ? 'recording' : 'idle';
      cs.lastBodySeen = 0;
      cs.readyAt = 0;
      cs.spokenRep = cs.repOffset;
      repBadge.textContent = timedHold
        ? `${Math.ceil(captureLimitMs / 1000)} s`
        : repBadgeText(cs.repOffset);
      statusBar.textContent = cs.phase === 'recording'
        ? (cs.calibrating ? 'Hold your starting position…' : 'Recording resumed…')
        : positioningText;
      statusBar.className = cs.phase === 'recording' ? 'cap-status warn' : 'cap-status';
      sheet.remove();
    }

    function showLivePainDecision(sheet, pain) {
      sheet.innerHTML = '';
      const canContinue = livePainActionContract(pain).continueAvailable;
      sheet.append(
        el('div', { class: 'pain-check-eyebrow' }, 'Pain reported'),
        el('h2', { class: 'pain-check-title' }, movementPainMessage(pain)),
        el('p', { class: 'pain-check-sub' }, movementPainGuidance(pain)),
        el('div', { class: 'live-pain-actions' },
          canContinue && el('button', {
            class: 'btn', type: 'button',
            onClick: () => resumeCapture(sheet),
          }, 'Continue Test'),
          el('button', { class: 'btn ghost', type: 'button', onClick: finalizeLivePain }, 'End Test'),
        ),
      );
    }

    function showLivePainIntake() {
      if (cs.safetyPaused) return;
      cs.phaseBeforePain = cs.phase;
      cs.transitionVersion += 1;
      if (cs.phase === 'recording') {
        // Retain frames only through the last detector-confirmed completed rep.
        // This prevents a rep interrupted by the safety tap from joining a
        // later resumed segment and being counted as complete.
        const captured = framesAt(cs.side, cs.view);
        captured.splice(cs.lastCompletedFrameCount);
      }
      cs.safetyPaused = true;
      cs.phase = 'paused';
      syncClearView('paused');   // controls back while the pain sheet is open
      captureCancelSpeech();
      repBadge.classList.remove('active');
      statusBar.textContent = 'Capture paused for pain report.';
      statusBar.className = 'cap-status warn';

      const sheet = el('div', { class: 'live-pain-sheet', role: 'dialog', 'aria-modal': 'true' });
      const regions = painRegionsForMovement(testId);
      const regionSelect = el('select', { class: 'pain-field', 'aria-label': 'Pain location' },
        el('option', { value: '' }, 'Select location'),
        ...regions.map(region => el('option', { value: region.id }, region.label)));
      const sideSelect = el('select', { class: 'pain-field', 'aria-label': 'Pain side' },
        el('option', { value: '' }, 'Select side'),
        el('option', { value: 'left' }, 'Left'), el('option', { value: 'right' }, 'Right'),
        el('option', { value: 'bilateral' }, 'Both sides'), el('option', { value: 'midline' }, 'Midline'),
        el('option', { value: 'unknown' }, 'Not sure'));
      const sideWrap = el('label', { class: 'pain-detail-field' }, el('span', {}, 'Which side?'), sideSelect);
      const rating = el('input', { class: 'pain-scale-input', type: 'range', min: '1', max: '10', step: '1', value: '1', 'aria-label': 'Pain intensity from 1 to 10' });
      const ratingValue = el('strong', { class: 'pain-scale-value' }, '1/10');
      const note = el('textarea', { class: 'pain-field', rows: '2', maxlength: '240', placeholder: 'Optional note' });
      const error = el('p', { class: 'pain-form-error', role: 'alert' });
      rating.addEventListener('input', () => { ratingValue.textContent = `${rating.value}/10`; });
      regionSelect.addEventListener('change', () => {
        sideWrap.hidden = !painRegionRequiresSide(regionSelect.value);
        if (sideWrap.hidden) sideSelect.value = '';
      });
      sheet.append(
        el('div', { class: 'pain-check-eyebrow' }, 'Capture paused'),
        el('h2', { class: 'pain-check-title' }, 'Report pain'),
        el('label', { class: 'pain-detail-field' }, el('span', {}, 'Where?'), regionSelect),
        sideWrap,
        el('div', { class: 'pain-detail-field' }, el('span', {}, 'How much?'),
          el('div', { class: 'pain-scale-head' }, el('span', {}, '0 = no pain'), ratingValue, el('span', {}, '10 = worst imaginable pain')),
          rating),
        el('label', { class: 'pain-detail-field' }, el('span', {}, 'Note (optional)'), note),
        error,
        el('button', {
          class: 'btn', type: 'button',
          onClick: () => {
            try {
              runState.livePain = buildMovementPainRecord({
                athleteId, assessmentId, movementId: testId, painPresent: true,
                intensity: Number(rating.value), bodyRegion: regionSelect.value,
                anatomicalSide: sideWrap.hidden ? 'not_applicable' : sideSelect.value,
                athleteNote: note.value, timestamp: new Date().toISOString(),
                entryPoint: 'live_capture', captureView: cs.view,
                movementSide: hasSides ? cs.side : null,
              });
              showLivePainDecision(sheet, runState.livePain);
            } catch {
              error.textContent = 'Select where you felt pain, the side when relevant, and a 1–10 rating.';
            }
          },
        }, 'Save pain report'),
        el('button', {
          class: 'btn ghost', type: 'button',
          onClick: () => resumeCapture(sheet),
        }, 'Cancel \u2014 no pain, keep going'),
      );
      camWrapper.append(sheet);
    }

    painStopBtn.addEventListener('click', showLivePainIntake);
    // Everything captured on this run of the test is dropped (reps, replay
    // clips, the answers to "did your heel lift?") and the camera starts
    // again at the first position. Results saved from an earlier run are not
    // touched: nothing is saved until the results screen. Not while a
    // question or the pain sheet is on screen.
    restartBtn.addEventListener('click', () => {
      if (cs.phase === 'confirming' || cs.phase === 'paused' || cs.safetyPaused) return;
      captureCancelSpeech();
      discardClipRecording();
      cleanup();
      resetCaptured();
      setPhase('capture');
    });
    cornerStopBtn.addEventListener('click', showLivePainIntake);

    function showSideIntro(side) {
      const head = side === FIRST_SIDE ? `${FIRST_SIDE === 'left' ? 'Left' : 'Right'} side first` : 'Now switch sides';
      const cue  = SIDE_CUE[testId]?.[side] || '';
      bigOverlay.className = 'camera-overlay framing';
      bigOverlay.innerHTML = '';
      const headEl = el('div', { class: 'framing-head' }, head);
      const subEl  = el('div', { class: 'framing-sub'  }, cue);
      bigOverlay.append(headEl, subEl);
      const audio = side === FIRST_SIDE
        ? (test.attemptPromptNamesPosition
          ? test.attemptPrompt
          : `${viewPositionPrompt(cs.view)} ${test.attemptPrompt || movementAttemptPrompt(testId)}`)
        : (lineFor(test.sideSwitchPrompt, side) || sideSwitchPrompt(testId, side));
      if (side === FIRST_SIDE) runState.hasSpokenMovement = true;
      // The switch line already tells the athlete which knee and side; don't
      // repeat the same cue the moment it ends.
      if (test.setupPrompts) { cs.setupCueSide = side; cs.setupCueAt = performance.now() + 4000; }
      captureCancelSpeech();
      cs.orientSilenceUntil = Infinity;
      captureSpeak(audio, false, {
        rate: MOVEMENT_SPEECH_RATE,
        onEnd: () => { cs.orientSilenceUntil = performance.now() + ORIENTATION_RESPONSE_MS; },
      });
    }

    async function acquireStream(mode) {
      const videoConstraints = {
        facingMode: mode,
        width: { ideal: 1280 },
        height: { ideal: 720 },
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      // Phone rear cameras hunt for focus during fast motion (squat descent,
      // hinge fold), making the entire frame go briefly blurry. Lock focus,
      // exposure, and white balance once the stream is up so the picture stays
      // stable through a rep. Constraints are best-effort — silently skipped on
      // browsers/devices that don't support them.
      try {
        const [track] = stream.getVideoTracks();
        if (track && track.getCapabilities) {
          const caps = track.getCapabilities();
          const advanced = [];
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            advanced.push({ focusMode: 'continuous' });
          }
          if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
            advanced.push({ exposureMode: 'continuous' });
          }
          if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
            advanced.push({ whiteBalanceMode: 'continuous' });
          }
          if (advanced.length) await track.applyConstraints({ advanced });
        }
      } catch { /* not supported on this device — ignore */ }
      return stream;
    }

    cameraToggleBtn.addEventListener('click', async () => {
      if (streamChanging || !captureIsActive()) return;
      streamChanging = true;
      const next = facingMode === 'user' ? 'environment' : 'user';
      cameraToggleBtn.disabled = true;
      repositionBtn.disabled = true;
      let newStream = null;
      try {
        newStream = await acquireStream(next);
        if (!captureIsActive()) {
          newStream.getTracks().forEach(track => track.stop());
          return;
        }
        discardClipRecording();
        if (runState.stream) runState.stream.getTracks().forEach(t => t.stop());
        runState.stream = newStream;
        videoEl.srcObject = newStream;
        await videoEl.play();
        if (!captureIsActive()) {
          newStream.getTracks().forEach(track => track.stop());
          if (runState.stream === newStream) runState.stream = null;
          return;
        }
        videoInferenceGate.reset();
        facingMode = next;
        runState.facingMode = facingMode;
        camWrap.classList.toggle('mirrored', facingMode === 'user');
        const camLabel = cameraToggleBtn.querySelector('.cap-control-label');
        if (camLabel) camLabel.textContent = facingMode === 'environment' ? 'Rear' : 'Front';
      } catch (err) {
        if (newStream) {
          newStream.getTracks().forEach(track => track.stop());
          if (runState.stream === newStream) runState.stream = null;
        }
        if (!captureIsActive()) return;
        statusBar.textContent = 'Could not switch camera: ' + (err?.message || 'unavailable');
        statusBar.className = 'cap-status err';
      } finally {
        streamChanging = false;
        if (captureIsActive()) {
          cameraToggleBtn.disabled = false;
          repositionBtn.disabled = false;
        }
      }
    });

    (async () => {
      let initialStream = null;
      try {
        initialStream = await acquireStream(facingMode);
        if (!captureIsActive()) {
          initialStream.getTracks().forEach(track => track.stop());
          return;
        }
        runState.stream = initialStream;
        videoEl.srcObject = initialStream;
        await videoEl.play();
        if (!captureIsActive()) {
          initialStream.getTracks().forEach(track => track.stop());
          return;
        }
      } catch {
        if (initialStream && !captureIsActive()) {
          initialStream.getTracks().forEach(track => track.stop());
          return;
        }
        if (initialStream) {
          initialStream.getTracks().forEach(track => track.stop());
          if (runState.stream === initialStream) runState.stream = null;
        }
        statusBar.textContent = 'Camera access denied — allow camera in browser settings and reload.';
        statusBar.className = 'cap-status err';
        return;
      }

      try {
        statusBar.textContent = 'Loading pose model…';
        // Same fresh VIDEO/GPU framing tracker as the primary movement screen.
        // A tracker lock from an earlier test must not carry into this one.
        const freshLandmarker = await resetPoseLandmarker();
        if (!captureIsActive()) {
          await releasePoseLandmarker();
          return;
        }
        runState.landmarker = freshLandmarker;
      } catch (err) {
        if (!captureIsActive()) return;
        statusBar.textContent = 'Could not load pose model: ' + err.message;
        statusBar.className = 'cap-status err';
        return;
      }

      // Pre-create the recording landmarker NOW while the athlete positions
      // themselves. This gives it the full framing period (10-30 s) to
      // initialise so it is guaranteed ready when "Begin" fires — no race.
      prepareRecordingLandmarker('pre-create');

      statusBar.textContent = positioningText;
      statusBar.className = 'cap-status';
      if (!hasSides) {
        const initialPosition = viewPositionPrompt(cs.view);
        cs.lastOrientAudio = initialPosition;
        cs.lastOrientAt = performance.now();
        captureSpeak(initialPosition, false, {
          rate: MOVEMENT_SPEECH_RATE,
          onEnd: () => { cs.orientSilenceUntil = performance.now() + ORIENTATION_RESPONSE_MS; },
        });
      } else if (isSecondary && test.openingPrompt) {
        // Hip rotation: one short line as the test opens (be seated, which
        // leg is first). The set-up reminder then waits its usual gap.
        cs.setupCueSide = cs.side;
        cs.setupCueAt = performance.now();
        captureSpeak(lineFor(test.openingPrompt, cs.side), false, { rate: MOVEMENT_SPEECH_RATE });
      } else if (isSecondary && useStandardCameraGates && test.setupPrompts?.[cs.side]) {
        // Ankle: say how to set up as soon as the test opens, the way the
        // squat says "Face the camera." here. It used to stay silent until
        // the athlete was already in view of the camera (Anthony, Dec 5 2026).
        // Same line, same recorded clip; the in-frame reminder then waits its
        // usual gap before repeating.
        speakSetupCue(cs, performance.now());
      }

      // Restart the camera stream — forces MediaPipe to drop its stale tracker
      // and run fresh detection. Called by the Reposition button and by the
      // automatic pose-loss reset after 2 seconds out of frame.
      // Rebuild the shared VIDEO-mode framing tracker after pose loss.
      async function resetFramingTracker(reason) {
        if (cs.trackerResetting) return;
        cs.trackerResetting = true;
        cs.lastTrackerReset = performance.now();
        cs.unframedSince = 0;
        runState.landmarker = null;
        try {
          const freshLandmarker = await resetPoseLandmarker();
          if (!captureIsActive()) return;
          runState.landmarker = freshLandmarker;
          videoInferenceGate.reset();
          console.info('[test-runner] framing tracker rebuilt:', reason);
        } catch (err) {
          if (!captureIsActive()) return;
          console.warn('[test-runner] framing tracker rebuild failed:', err?.message || err);
          statusBar.textContent = 'Could not restart body tracking — reload the page.';
          statusBar.className = 'cap-status err';
        } finally {
          cs.trackerResetting = false;
          cs.unframedSince = 0;
        }
      }

      // Opt-in per secondary test (startSearchTrackerResetMs): the athlete is
      // on camera but the start position hasn't been found for this long, so
      // rebuild the framing tracker in case it is carrying a stale pose.
      const START_SEARCH_RESET_GAP_MS = 15000;
      function recoverStartSearch(t) {
        if (!test.startSearchTrackerResetMs || cs.phase !== 'idle') return;
        if (!cs.startSearchSince) { cs.startSearchSince = t; return; }
        if (t - cs.startSearchSince > test.startSearchTrackerResetMs
            && t - cs.lastTrackerReset > START_SEARCH_RESET_GAP_MS) {
          cs.startSearchSince = t;
          resetFramingTracker('start position not found for ' + Math.round(test.startSearchTrackerResetMs / 1000) + ' s');
        }
      }

      async function restartStream() {
        if (streamChanging || !captureIsActive()) return;
        streamChanging = true;
        cameraToggleBtn.disabled = true;
        repositionBtn.disabled = true;
        cancelAnimationFrame(runState.rafId);
        discardClipRecording();
        if (runState.stream) runState.stream.getTracks().forEach(t => t.stop());

        // Reset capture state to idle.
        cs.phase          = 'idle';
        cs.lastBodySeen   = 0;
        cs.readyAt        = 0;
        cs.spokenRep      = 0;
        cs.repOffset      = 0;
        cs.lastCountedRep = 0;
        cs.lastCompletedFrameCount = 0;
        cs.lastBodyMidY   = null;
        cs.camMoveCooldown = 0;
        cs.poseLastSeen   = 0;
        cs.calibrating    = false;
        cs.captureProvenance = null;
        runState.repDetector = null;

        bigOverlay.className = 'camera-overlay framing';
        bigOverlay.innerHTML = '';
        bigOverlay.append(
          el('div', { class: 'framing-head' }, 'Restarting camera…'),
          el('div', { class: 'framing-sub'  }, 'Step into frame and hold still'),
        );
        statusBar.textContent = 'Restarting…';
        statusBar.className   = 'cap-status';

        let newStream = null;
        try {
          newStream = await acquireStream(facingMode);
          if (!captureIsActive()) {
            newStream.getTracks().forEach(track => track.stop());
            return;
          }
          runState.stream = newStream;
          videoEl.srcObject = newStream;
          await videoEl.play();
          if (!captureIsActive()) {
            newStream.getTracks().forEach(track => track.stop());
            if (runState.stream === newStream) runState.stream = null;
            return;
          }
          videoInferenceGate.reset();
          bigOverlay.className = 'camera-overlay hidden';
          statusBar.textContent = positioningText;
          // The stream restart alone never cleared a stuck tracker — the lock
          // lives in the landmarker. Rebuild it too.
          resetFramingTracker('reposition');
          // Fresh recording landmarker for the next attempt — pre-created here
          // so it has the full re-framing period to initialise.
          if (runState.recordingLandmarker) {
            try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
            runState.recordingLandmarker = null;
          }
          prepareRecordingLandmarker('restart');
        } catch {
          if (newStream) {
            newStream.getTracks().forEach(track => track.stop());
            if (runState.stream === newStream) runState.stream = null;
          }
          if (!captureIsActive()) return;
          statusBar.textContent = 'Camera restart failed — reload the page.';
          statusBar.className   = 'cap-status err';
          return;
        } finally {
          streamChanging = false;
          if (captureIsActive()) {
            cameraToggleBtn.disabled = false;
            repositionBtn.disabled = false;
          }
        }

        if (!captureIsActive()) return;
        runState.rafId = requestAnimationFrame(loop);
      }
      restartStreamForWatchdog = restartStream;

      repositionBtn.addEventListener('click', () => { restartStream(); });

      // Primary sided tests keep their established intro. The ankle avoids
      // introducing overlay timers into the first live camera frames,
      // matching squat's direct positioning startup (one spoken line, above). Switching to right later
      // still uses the existing side-intro flow.
      if (hasSides && !isSecondary) {
        statusBar.textContent = `${SIDE_LABEL.left} — ${SIDE_CUE[testId]?.left || ''}`;
        showSideIntro('left');
        setTimeout(() => {
          if (bigOverlay.classList.contains('framing')) {
            bigOverlay.className = 'camera-overlay hidden';
            bigOverlay.innerHTML = '';
          }
          cs.phase = 'idle';
          statusBar.textContent = positioningText;
          statusBar.className = 'cap-status';
          // Suppress orientation re-prompts for a beat after the side cue.
          cs.lastOrientAudio = SIDE_CUE[testId]?.left || '';
          cs.lastOrientAt    = performance.now();
        }, SIDE_INTRO_MS);
      }

      const ctx = canvasEl.getContext('2d');

      function drawGuideBox(w, h, ready) {
        const px = w * 0.22, pt = h * 0.03;
        const bx = px, by = pt, bw = w - px * 2, bh = h - pt * 2;
        const cl = Math.min(w * 0.075, 26);
        const corner = ready ? 'rgba(74,222,128,0.95)' : 'rgba(255,255,255,0.85)';

        ctx.save();
        ctx.lineWidth = 3; ctx.strokeStyle = corner; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 6;
        [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]]
          .forEach(([ox, oy, sx, sy]) => {
            ctx.beginPath();
            ctx.moveTo(ox, oy + sy * cl);
            ctx.lineTo(ox, oy);
            ctx.lineTo(ox + sx * cl, oy);
            ctx.stroke();
          });
        ctx.restore();
      }

      function confirmHeelContact(side, onConfirm) {
        cs.phase = 'confirming';
        captureCancelSpeech();
        cameraToggleBtn.disabled = true;
        repositionBtn.disabled = true;
        painStopBtn.disabled = true;
        cornerStopBtn.disabled = true;
        statusBar.textContent = 'Confirm the capture before continuing.';
        statusBar.className = 'cap-status warn';
        repBadge.classList.remove('active');

        const sheet = el('div', {
          class: 'live-pain-sheet', role: 'dialog', 'aria-modal': 'true',
        });
        const unlockControls = () => {
          cameraToggleBtn.disabled = false;
          repositionBtn.disabled = false;
          painStopBtn.disabled = false;
          cornerStopBtn.disabled = false;
        };
        const resetSide = () => {
          sheet.remove();
          unlockControls();
          delete runState.captureConfirmations[side];
          setFramesAt(side, cs.view, []);
          setAnalysisAt(side, cs.view, null);
          cs.phase = 'idle';
          cs.lastBodySeen = 0;
          cs.readyAt = 0;
          cs.spokenRep = 0;
          cs.lastGuidanceMsg = '';
          cs.captureProvenance = null;
          statusBar.textContent = positioningText;
          statusBar.className = 'cap-status';
          if (runState.recordingLandmarker) {
            try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
            runState.recordingLandmarker = null;
          }
          prepareRecordingLandmarker('ankle retry');
          resetFramingTracker('ankle heel-confirmation retry');
        };

        sheet.append(
          el('div', { class: 'pain-check-eyebrow' }, `${SIDE_LABEL[side]} capture`),
          el('h2', { class: 'pain-check-title' }, 'Did your heel stay planted?'),
          el('p', { class: 'pain-check-sub' },
            'Confirm only if the tested heel stayed on the floor through all three reps and the foot remained side-on to the camera.'),
          el('button', {
            class: 'btn', type: 'button',
            onClick: () => {
              runState.captureConfirmations[side] = {
                heelConfirmed: true,
                sideViewConfirmed: true,
                confirmedAt: new Date().toISOString(),
                source: 'athlete_post_capture_confirmation',
              };
              sheet.remove();
              unlockControls();
              onConfirm();
            },
          }, 'Yes — review this capture'),
          el('button', { class: 'btn ghost', type: 'button', onClick: resetSide },
            'No / not sure — redo this side'),
        );
        camWrapper.append(sheet);
      }

      // Hamstring 90-90: shown ONLY when the camera saw the non-tested leg
      // come off the floor. Yes = redo this side; No = keep all the reps.
      function confirmTrailLegLift(side, liftedReps, onKeep) {
        cs.phase = 'confirming';
        cameraToggleBtn.disabled = true;
        repositionBtn.disabled = true;
        painStopBtn.disabled = true;
        cornerStopBtn.disabled = true;
        statusBar.textContent = 'Check the screen before continuing.';
        statusBar.className = 'cap-status warn';
        repBadge.classList.remove('active');
        metricChip.style.display = 'none';
        // Queued behind the spoken count of the last rep, not cutting it off.
        if (test.trailLegPrompt) captureSpeak(test.trailLegPrompt, false, { rate: MOVEMENT_SPEECH_RATE });

        const sheet = el('div', { class: 'live-pain-sheet', role: 'dialog', 'aria-modal': 'true' });
        const unlockControls = () => {
          cameraToggleBtn.disabled = false;
          repositionBtn.disabled = false;
          painStopBtn.disabled = false;
          cornerStopBtn.disabled = false;
        };
        const redoSide = () => {
          sheet.remove();
          unlockControls();
          captureCancelSpeech();
          delete runState.captureConfirmations[side];
          setFramesAt(side, cs.view, []);
          setAnalysisAt(side, cs.view, null);
          if (cs.primeFramesBySide) delete cs.primeFramesBySide[side];
          cs.preRecordBuffer = [];
          cs.phase = 'idle';
          cs.lastBodySeen = 0;
          cs.readyAt = 0;
          cs.spokenRep = 0;
          cs.lastCountedRep = 0;
          cs.lastGuidanceMsg = '';
          cs.captureProvenance = null;
          cs.setupCueSide = null;   // speak the setup cue again
          statusBar.textContent = 'Redo this side. Keep your other leg flat on the floor.';
          statusBar.className = 'cap-status';
          if (runState.recordingLandmarker) {
            try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
            runState.recordingLandmarker = null;
          }
          prepareRecordingLandmarker('trail-leg retry');
        };
        const otherLeg = side === 'left' ? 'right' : 'left';
        sheet.append(
          el('div', { class: 'pain-check-eyebrow' }, `${SIDE_LABEL[side]} capture`),
          el('h2', { class: 'pain-check-title' }, `Did your ${otherLeg} leg come off the floor?`),
          el('p', { class: 'pain-check-sub' },
            `The camera saw your ${otherLeg} leg lift or bend on ${liftedReps} rep${liftedReps === 1 ? '' : 's'}. It needs to stay flat for an accurate result.`),
          el('button', { class: 'btn', type: 'button', onClick: redoSide }, 'Yes — redo this side'),
          el('button', {
            class: 'btn ghost', type: 'button',
            onClick: () => {
              runState.captureConfirmations[side] = {
                ...(runState.captureConfirmations[side] || {}),
                trailLegLiftDenied: true,
              };
              sheet.remove();
              unlockControls();
              captureCancelSpeech();
              onKeep();
            },
          }, 'No — it stayed down, keep my reps'),
        );
        camWrapper.append(sheet);
      }

      // Called when a view's recording finishes (or fails).
      function handleViewDone() {
        const view = cs.view;
        const side = cs.side;
        const transitionVersion = cs.transitionVersion;
        // The clip for this view ends here. A no-rep retry re-records over it.
        finishClipRecording();

        if (test.requiresHeelConfirmation
            && runState.captureConfirmations[side]?.heelConfirmed !== true) {
          confirmHeelContact(side, handleViewDone);
          return;
        }
        if (isSecondary && !test.requiresHeelConfirmation && !runState.captureConfirmations[side]) {
          // No sheet is shown: the capture is accepted on the guided setup
          // gates, and heel lift is flagged from ankle rise in the analysis.
          runState.captureConfirmations[side] = {
            heelConfirmed: true, sideViewConfirmed: true,
            confirmedAt: new Date().toISOString(),
            source: 'guided_capture_gate_no_prompt',
          };
        }

        // Capture live rep count BEFORE analyzeView — the live detector ran with
        // proper standing-baseline context that post-analysis won't have.
        const liveRepCount = runState.repDetector?.count ?? 0;
        const totalRepCount = timedHold ? 1 : cs.repOffset + liveRepCount;
        const primeFramesForSide = cs.primeFramesBySide?.[side] || [];
        const analyzeOpts = {
          ...(hasSides ? { side } : {}),
          testId,
          attemptedRepCount: totalRepCount,
          captureProvenance: cs.captureProvenance,
          videoAspect: runState.videoAspect || null,
          heelConfirmed: runState.captureConfirmations[side]?.heelConfirmed === true,
          sideViewConfirmed: runState.captureConfirmations[side]?.sideViewConfirmed === true,
          heelConfirmationSource: runState.captureConfirmations[side]?.source || null,
          primeFrames: primeFramesForSide,
          trailLegLiftDenied: runState.captureConfirmations[side]?.trailLegLiftDenied === true,
        };

        let vr;
        try { vr = analyzer.analyzeView(framesAt(side, view), view, analyzeOpts); }
        catch (err) { vr = { repCount: 0, compensations: [], metrics: {}, notes: err.message }; }
        const trailLegLiftedReps = vr?.hamstring?.evidence?.otherLegLiftedRepCount || 0;
        if (test.confirmTrailLegLift && trailLegLiftedReps > 0) {
          confirmTrailLegLift(side, trailLegLiftedReps, handleViewDone);
          return;
        }
        if (isSecondary) {
          // Keep the real-time rep count distinct from the separately validated
          // three-rep measurement. A live rep is NOT a validated angle.
          // Store only aggregate quality counts, never raw camera images.
          vr.captureDiagnostics = {
            liveRepCount: totalRepCount,
            repSignal: runState.repDetector?.diagnostics || null,
            ...(test.requiresLevelPhone
              ? { levelSensor: runState.deviceLevel?.permission || 'unavailable' } : {}),
            ...analyzer.summarizeCaptureFrameQuality(framesAt(side, view), {
              side, videoAspect: runState.videoAspect || 1, primeFrames: primeFramesForSide,
            }),
          };
        }

        metricChip.style.display = 'none';
        if (!timedHold && vr.repCount === 0 && totalRepCount === 0) {
          // No reps detected — reset and let athlete try again without interrupting the loop.
          delete runState.captureConfirmations[side];
          setFramesAt(side, view, []);
          cs.phase = 'idle';
          cs.lastBodySeen = 0;
          cs.spokenRep = 0;
          cs.lastGuidanceMsg = '';
          repBadge.classList.remove('active');
          statusBar.textContent = 'No reps detected — step out and back in to retry.';
          statusBar.className = 'cap-status err';
          captureCancelSpeech();
          captureSpeak(MOVEMENT_COMMON_PROMPTS.retry, false, { rate: MOVEMENT_SPEECH_RATE });
          // Refresh the recording landmarker so the retry starts with clean
          // tracking state — athlete will step out and back in, giving it time.
          if (runState.recordingLandmarker) {
            try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
            runState.recordingLandmarker = null;
          }
          prepareRecordingLandmarker('retry refresh');
          resetFramingTracker('no-rep retry');
          return;
        }

        setAnalysisAt(side, view, vr);
        cs.phase = 'finishing';
        repBadge.classList.remove('active');
        // The athlete now walks to turn / switch sides — rebuild the framing
        // tracker during the ~3 s transition so it searches fresh.
        resetFramingTracker('next view/side');

        // Pre-create the next recording landmarker immediately — the 'turn'
        // overlay gives it ~3.4 s to initialise before the next idle phase.
        if (runState.recordingLandmarker) {
          try { runState.recordingLandmarker.close(); } catch { /* ignore */ }
          runState.recordingLandmarker = null;
        }
        prepareRecordingLandmarker('view refresh');

        // viewFirst mode: exhaust both sides within each view before advancing.
        // Normal mode: exhaust all views for each side before switching sides.
        let nextView, nextSide;
        if (viewFirst) {
          if (side === FIRST_SIDE) {
            // Still on first side — switch to the other within the same view.
            nextView = null;
            nextSide = SECOND_SIDE;
          } else {
            // Right side done for this view — advance to next view, reset to left.
            nextView = viewSequence[viewSequence.indexOf(view) + 1] || null;
            nextSide = null; // cs.side reset to 'left' happens inside the nextView block
          }
        } else {
          nextView = viewSequence[viewSequence.indexOf(view) + 1] || null;
          nextSide = (!nextView && hasSides && side === FIRST_SIDE) ? SECOND_SIDE : null;
        }

        // Flash green ✓
        bigOverlay.textContent = '✓';
        bigOverlay.className = 'camera-overlay success';

        if (nextView) {
          // For sided tests, the side view turn cue points to the test side
          // (left/right) rather than the default right.
          // Forward lunge flips this so the camera sees the trail leg.
          const camSide = sideViewCameraSide(testId, side);
          const turnMsg = (nextView === 'side' && hasSides)
            ? `Turn your\n${camSide} side ${turnArrow(camSide)}`
            : TURN_MSG[nextView];
          // In viewFirst mode the next view also resets to left side — include that in audio.
          const turnAudioBase = viewPositionPrompt(nextView,
            nextView === 'side' && hasSides ? camSide : null);
          const turnAudio = (viewFirst && hasSides)
            ? `${turnAudioBase} Left side first.`
            : turnAudioBase;
          setTimeout(() => {
            if (cs.safetyPaused || transitionVersion !== cs.transitionVersion) return;
            bigOverlay.textContent = turnMsg;
            bigOverlay.className = 'camera-overlay turn';
            captureCancelSpeech();
            cs.orientSilenceUntil = Infinity;
            captureSpeak(turnAudio, false, {
              rate: MOVEMENT_SPEECH_RATE,
              onEnd: () => { cs.orientSilenceUntil = performance.now() + ORIENTATION_RESPONSE_MS; },
            });

            setTimeout(() => {
              if (cs.safetyPaused || transitionVersion !== cs.transitionVersion) return;
              bigOverlay.className = 'camera-overlay hidden';
              // Update label & cue for next view, reset state.
              viewLabel.textContent = VIEW_INFO[nextView].label;
              cs.view = nextView;
              // viewFirst: reset side back to left for the new view.
              if (viewFirst) cs.side = FIRST_SIDE;
              cs.phase = 'idle';
              cs.lastBodySeen = 0;
              cs.readyAt = 0;
              cs.spokenRep = 0;
              cs.lastCountedRep = 0;
              cs.lastCompletedFrameCount = 0;
              cs.lastGuidanceMsg = '';
              // Suppress orientation re-prompt for a beat after the turn-cue.
              cs.lastOrientAudio = turnAudio || '';
              cs.lastOrientAt    = performance.now();
              setFramesAt(viewFirst ? 'left' : side, nextView, []);
              statusBar.textContent = positioningText;
              statusBar.className = 'cap-status';
            }, 2200);
          }, 1200);
        } else if (nextSide) {
          // Switch to the other side. In viewFirst mode this stays on the same view;
          // in normal mode it resets back to the first view.
          setTimeout(() => {
            if (cs.safetyPaused || transitionVersion !== cs.transitionVersion) return;
            showSideIntro(nextSide);
            setTimeout(() => {
              if (cs.safetyPaused || transitionVersion !== cs.transitionVersion) return;
              if (bigOverlay.classList.contains('framing')) {
                bigOverlay.className = 'camera-overlay hidden';
                bigOverlay.innerHTML = '';
              }
              cs.side = nextSide;
              cs.view = viewFirst ? view : viewSequence[0];
              viewLabel.textContent = VIEW_INFO[cs.view].label;
              cs.phase = 'idle';
              cs.lastBodySeen = 0;
              cs.readyAt = 0;
              cs.spokenRep = 0;
              cs.lastGuidanceMsg = '';
              cs.lastOrientAudio = SIDE_CUE[testId]?.[nextSide] || '';
              cs.lastOrientAt    = performance.now();
              setFramesAt(nextSide, cs.view, []);
              statusBar.textContent = positioningText;
              statusBar.className = 'cap-status';
            }, SIDE_INTRO_MS);
          }, 1200);
        } else {
          // All views (and sides, if applicable) done.
          // Ankle queues "All done" behind the spoken count of the last rep
          // (no cancel) and waits for both before leaving the camera screen.
          if (!isSecondary) captureCancelSpeech();
          captureSpeak(MOVEMENT_COMMON_PROMPTS.complete, false, { rate: MOVEMENT_SPEECH_RATE });
          const finishAt = performance.now();
          const finish = () => {
            if (cs.safetyPaused || transitionVersion !== cs.transitionVersion) return;
            if (isSecondary && captureIsSpeaking() && performance.now() - finishAt < 5000) {
              setTimeout(finish, 150);
              return;
            }
            runState.result = buildCaptureResult(runState.livePain);
            cleanup();
            setPhase(runState.livePain ? 'results' : 'pain');
          };
          setTimeout(finish, 1200);
        }
      }

      const loop = () => {
        if (!captureIsActive()) return;
        diag.loops++;
        updateDiag(performance.now(), cs.phase);

        const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
        if (vw && vh) {
          if (cs.phase === 'recording') runState.videoAspect = vw / vh;
          if (canvasEl.width  !== vw) canvasEl.width  = vw;
          if (canvasEl.height !== vh) canvasEl.height = vh;
        }

        const t = performance.now();
        if (videoEl.readyState >= 2 && vw && vh) {
          // Pose inference is synchronous. For slow configured assessments,
          // process only new camera frames at a controlled cadence so Safari
          // has time to paint the live video. Leave the last overlay in place
          // on skipped display frames instead of clearing it into a flicker.
          if (usePacedInference
              && !['idle', 'ready', 'recording'].includes(cs.phase)) {
            runState.rafId = requestAnimationFrame(loop); return;
          }
          const videoFrameTime = videoEl.currentTime;
          if (usePacedInference
              && !videoInferenceGate.shouldProcess(videoFrameTime, t)) {
            runState.rafId = requestAnimationFrame(loop); return;
          }
          // Only the ankle recording phase is paced; setup remains exactly
          // like squat. Monotonic key avoids stalled MediaStream.currentTime
          // suppressing all live pose detections on iPhone Safari.
          if (cs.phase === 'recording' && recordingInferenceGate
              && !recordingInferenceGate.shouldProcess(t, t)) {
            runState.rafId = requestAnimationFrame(loop); return;
          }

          // Every movement screen, including ankle DF, uses VIDEO/GPU for
          // framing and a fresh IMAGE/CPU detector during recording.
          let detection;
          const dedicatedRecordingNow = cs.phase === 'recording'
            && !useTrackingCapture
            && runState.recordingLandmarker;
          if (!dedicatedRecordingNow && !runState.landmarker) {
            // Framing tracker is being rebuilt — skip this frame.
            ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
            if (cs.phase === 'idle' || cs.phase === 'ready') drawGuideBox(canvasEl.width, canvasEl.height, false);
            runState.rafId = requestAnimationFrame(loop); return;
          }
          ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
          diag.tries++;
          const diagT0 = performance.now();
          try {
            if (dedicatedRecordingNow) {
              detection = runState.recordingLandmarker.detect(videoEl);
            } else {
              detection = runState.landmarker.detectForVideo(videoEl, t);
            }
          } catch (err) {
            console.warn('[test-runner] detection error:', cs.phase, err?.message || err);
            diag.errors++; diag.lastError = String(err?.message || err).slice(0, 160);
            runState.rafId = requestAnimationFrame(loop); return;
          } finally {
            const completedAt = performance.now();
            diag.detectMs = completedAt - diagT0;
            if (diag.detectMs > diag.detectMax) diag.detectMax = diag.detectMs;
            if (usePacedInference) {
              videoInferenceGate.markCompleted(videoFrameTime, completedAt);
            }
            if (cs.phase === 'recording' && recordingInferenceGate) {
              recordingInferenceGate.markCompleted(t, completedAt);
            }
          }

          let lm, wlm;
          try {
            lm  = detection.landmarks?.[0];
            wlm = detection.worldLandmarks?.[0];
            if (lm) diag.found++;

          // Ankle only: buffer landmarks from the verified pre-recording
          // half-kneeling hold (the same hold that gates READY_HOLD_MS) so
          // the rep detector can be primed with a known-good neutral start
          // instead of having to (re)learn one live, which can lock onto an
          // end-range pause if the athlete starts moving immediately.
          if (useStartPositionGate) {
            const stillReady = (cs.phase === 'idle' || cs.phase === 'ready')
              && startPositionReady(lm, cs.side, vw && vh ? vw / vh : runState.videoAspect);
            if (stillReady) {
              if (!cs.preRecordBuffer) cs.preRecordBuffer = [];
              cs.preRecordBuffer.push(lm);
              if (cs.preRecordBuffer.length > PRE_RECORD_BUFFER_MAX) cs.preRecordBuffer.shift();
              cs.startMissSince = 0;
            } else if (cs.phase !== 'recording') {
              // One or two unreadable frames do not throw away the verified
              // hold; only a real break in the start position does.
              if (!cs.startMissSince) cs.startMissSince = t;
              if (t - cs.startMissSince > GATE_GRACE_MS) cs.preRecordBuffer = [];
            }
          }

          if (cs.phase === 'idle' || cs.phase === 'ready') {
            drawGuideBox(canvasEl.width, canvasEl.height, cs.phase === 'ready');
          }

          syncClearView(cs.phase);
          const confidenceNow = !!confidenceHud && cs.phase === 'recording';
          if (confidenceHud && !confidenceNow) confidenceHud.hide();
          // The original full skeleton is drawn when the confidence view is
          // off, and for a test whose confidence view keeps it (toe touch),
          // as long as this frame's skeleton is on the body.
          let drawFullSkeleton = !confidenceNow;
          if (confidenceNow) {
            // Raw landmarks in; the hud steadies its own few lines. A frame
            // with no body found is passed on too, so the light can say so.
            // Lateral lunge and the follow-up tests: the bar shows the analyzer's own measure. A second
            // copy of that measure is run here, fed the same frames as the
            // counter, new for each recording. It only feeds the bar.
            let repMetric = null;
            if (confidenceHud.barFromRepMetric && analyzer.createMetricFn) {
              const key = `${cs.side}:${cs.view}:${cs.recStartT}`;
              if (runState.barMetricKey !== key) {
                runState.barMetricKey = key;
                runState.barMetric = analyzer.createMetricFn({ ...(hasSides ? { side: cs.side } : {}), ...liveDetectorView(cs.view), videoAspect: vw && vh ? vw / vh : runState.videoAspect, getRollDeg: cameraRollDeg });
              }
              repMetric = lm ? runState.barMetric(lm, wlm ?? null) : null;
            }
            const seen = confidenceHud.frame(ctx, lm || null, canvasEl.width, canvasEl.height, cs.view, t, cs.side, { repMetric, mirrored: camWrap.classList.contains('mirrored') });
            drawFullSkeleton = confidenceHud.fullSkeleton && seen.onBody;
          }
          if (lm && drawFullSkeleton) {
            // While recording, the body is found from scratch on every frame
            // (no frame-to-frame tracking), so the joints shimmer even when
            // the athlete is still. Steady the DRAWN skeleton only. The raw
            // landmarks are what get stored, counted and scored (below).
            const drawLm = dedicatedRecordingNow ? recordingDisplaySmoother.smooth(lm, t) : lm;
            if (!dedicatedRecordingNow) recordingDisplaySmoother.reset();
            const legs = poseDrawFor(drawLm, canvasEl.width, canvasEl.height, cs.side);
            drawPose(ctx, legs.landmarks, canvasEl.width, canvasEl.height, legs.opts);
            // Joint-angle numbers only while setting up; once framed they would
            // sit on the athlete's joints for the whole set.
            if (!chromeClean) drawLiveMetrics(ctx, lm, canvasEl.width, canvasEl.height, cs.view, facingMode === 'user');
          }

          if (cs.phase === 'idle' || cs.phase === 'ready') {
            const guidance = !useStandardCameraGates && analyzer.getCaptureFramingGuidance
              ? analyzer.getCaptureFramingGuidance(lm, {
                  side: cs.side,
                  videoAspect: vw / vh,
                  mirrored: facingMode === 'user',
                })
              : getFramingGuidance(lm, facingMode === 'user', instructions.framing || {});
            // For sided tests the camera should see the test side (left/right)
            // so the active leg is in profile. Non-sided tests consistently
            // present the left side, matching the setup instruction.
            const wantSideDir = hasSides && cs.view === 'side'
              ? sideViewCameraSide(testId, cs.side) : 'left';
            const orient = guidance.ok
              ? !useStandardCameraGates && analyzer.getCaptureOrientationGuidance
                ? analyzer.getCaptureOrientationGuidance(lm, {
                    side: cs.side,
                    videoAspect: vw / vh,
                    mirrored: facingMode === 'user',
                  })
                : getOrientationGuidance(lm, cs.view, wantSideDir, wlm)
              : { ok: true };

            if (debugOn && lm) {
              const dbg = orientationDebug(lm, wlm);
              const s = dbg.signals || {};
              const fmt = (n) => Number.isFinite(n) ? n.toFixed(2) : '–';
              debugChip.textContent =
                `want:${cs.view} got:${dbg.orientation} ` +
                `eye:${fmt(s.eyeSum)} ear:${fmt(s.earSum)} nose:${fmt(s.noseV)} ` +
                `wh:${fmt(s.wh)} z:${fmt(s.zDelta)}`;
            }

            // Beta feedback (Nov 23, 2026): tests were slow to "trigger". Every
            // check below used to restart the hold-still countdown on a single
            // bad frame, so a skeleton that flickered now and then never got
            // through. A dropout shorter than GATE_GRACE_MS is now ignored:
            // nothing changes on screen and the countdown keeps running.
            // Recording still only starts on a frame that passes every check.
            const levelOff = runState.deviceLevel
              && Number.isFinite(runState.deviceLevel?.rollDeg)
              && Math.abs(runState.deviceLevel.rollDeg) > LEVEL_TOLERANCE_DEG;
            const gatesPass = guidance.ok && orient.ok && !levelOff
              && (!useStartPositionGate || startPositionReady(lm, cs.side, vw / vh));
            const briefDropout = gateDropout(cs, gatesPass, t);

            if (briefDropout) {
              // Hold everything as it is for this frame.
            } else if (guidance.ok && !orient.ok) {
              // Framed but facing the wrong way. Block the ready/recording
              // transitions and prompt the athlete to turn.
              cs.lastBodySeen = 0;
              cs.unframedSince = 0;
              if (cs.phase === 'ready') cs.phase = 'idle';
              cs.lastGuidanceMsg = orient.msg;
              statusBar.textContent = orient.msg;
              statusBar.className = 'cap-status warn';

              // On the ankle screen show orientation instructions in the
              // existing status bar, not a full-screen translucent overlay:
              // turning sideways should never replace/recompose the camera
              // layer. Primary movement screens keep their existing banner.
              if (isSecondary) {
                if (!bigOverlay.classList.contains('hidden')) {
                  bigOverlay.className = 'camera-overlay hidden';
                  bigOverlay.textContent = '';
                }
              } else {
                const ORIENT_SUB = 'Hold the position once you are facing the right way.';
                if (!bigOverlay.classList.contains('framing')) {
                  bigOverlay.className = 'camera-overlay framing';
                  bigOverlay.innerHTML = '';
                  const head = el('div', { class: 'framing-head' }, orient.msg);
                  const sub  = el('div', { class: 'framing-sub'  }, ORIENT_SUB);
                  bigOverlay.append(head, sub);
                } else {
                  const head = bigOverlay.querySelector('.framing-head');
                  if (head && head.textContent !== orient.msg) head.textContent = orient.msg;
                  const sub = bigOverlay.querySelector('.framing-sub');
                  if (sub && sub.textContent !== ORIENT_SUB) sub.textContent = ORIENT_SUB;
                }
              }

              if (test.setupPrompts) {
                speakSetupCue(cs, t);
              } else if (orient.audio
                  && !captureIsSpeaking()
                  && t >= cs.orientSilenceUntil
                  && t - cs.lastOrientAt >= ORIENT_REPEAT_MS) {
                cs.lastOrientAudio = orient.audio;
                cs.lastOrientAt    = t;
                captureSpeak(orient.audio, false, { rate: MOVEMENT_SPEECH_RATE });
              }
            } else if (guidance.ok && runState.deviceLevel
                       && Number.isFinite(runState.deviceLevel?.rollDeg)
                       && Math.abs(runState.deviceLevel.rollDeg) > LEVEL_TOLERANCE_DEG) {
              // Phone rotated about the lens: the image vertical is not true
              // vertical, so wait for a level phone before recording. With
              // no sensor reading (denied/unavailable) this never blocks;
              // the result is then marked camera_level_unverified.
              cs.lastBodySeen = 0;
              if (cs.phase === 'ready') cs.phase = 'idle';
              statusBar.textContent =
                `Straighten the phone — it is tilted ${Math.abs(runState.deviceLevel.rollDeg).toFixed(1)}°. Keep it upright and level.`;
              statusBar.className = 'cap-status warn';
            } else if (guidance.ok && useStartPositionGate
                       && !startPositionReady(lm, cs.side, vw / vh)) {
              // Never initialize the ankle recording baseline during the
              // athlete's descent to the floor. Only an actual settled
              // half-kneeling start can enter the usual ready/recording path.
              cs.lastBodySeen = 0;
              if (cs.phase === 'ready') cs.phase = 'idle';
              // Say what is missing when the analyzer can tell (t-spine);
              // otherwise repeat the full setup instruction.
              const startGuidance = analyzer.getStartPositionGuidance
                ? analyzer.getStartPositionGuidance(lm, cs.side, { videoAspect: vw / vh }) : null;
              statusBar.textContent = startGuidance?.msg
                ? `${startGuidance.msg} Then hold still.`
                : test.setupPrompts?.[cs.side]
                  ? `${test.setupPrompts[cs.side]} ${test.startPositionHint || 'Then hold still.'}`
                  : 'Get into half kneeling: tested foot flat, other knee on the floor. Hold your starting position.';
              statusBar.className = 'cap-status warn';
              speakSetupCue(cs, t);
              recoverStartSearch(t);
            } else if (guidance.ok) {
              // Body is properly in frame and facing the right way — proceed with detection.
              cs.lastGuidanceMsg = '';
              cs.unframedSince = 0;
              cs.startSearchSince = 0;
              if (bigOverlay.classList.contains('framing')) {
                bigOverlay.className = 'camera-overlay hidden';
                bigOverlay.textContent = '';
              }
              if (!cs.lastBodySeen) cs.lastBodySeen = t;
              const bodyDur = t - cs.lastBodySeen;

              if (cs.phase === 'idle') {
                if (bodyDur < BODY_DETECT_MS) {
                  statusBar.textContent = 'Hold still…';
                  statusBar.className = 'cap-status';
                } else if (captureIsSpeaking()) {
                  // Wait for current speech (e.g. side intro) to finish before
                  // speaking movement instructions — prevents audio pile-up.
                  statusBar.textContent = 'Listen to instructions…';
                  statusBar.className = 'cap-status';
                } else {
                  cs.phase = 'ready';
                  cs.readyAt = t;
                  cs.captureProvenance = {
                    status: 'confirmed',
                    view: cs.view,
                    side: hasSides ? cs.side : null,
                    confirmedAt: new Date().toISOString(),
                    source: 'guided_capture_gate',
                  };
                  statusBar.textContent = timedHold
                    ? `${SIDE_LABEL[cs.side]} — prepare to hold your end position`
                    : hasSides
                      ? `${SIDE_LABEL[cs.side]} — perform ${targetReps} reps`
                      : `Ready to test — perform ${targetReps} reps`;
                  statusBar.className = 'cap-status ok';
                  // Speak movement instructions only once per test session.
                  // Subsequent views/sides just start — user already knows the movement.
                  if (!runState.hasSpokenMovement) {
                    runState.hasSpokenMovement = true;
                    if (isSecondary) {
                      // A test whose opening line already names the side
                      // (ankle) has no attempt prompt: it goes straight to "Go."
                      if (test.attemptPrompt) captureSpeak(test.attemptPrompt, false, { rate: MOVEMENT_SPEECH_RATE });
                    } else {
                      captureSpeak(movementAttemptPrompt(testId), false, { rate: MOVEMENT_SPEECH_RATE });
                    }
                  }
                }
              }

              if (cs.phase === 'ready' && t - cs.readyAt >= READY_HOLD_MS && !captureIsSpeaking()) {
                if (!useTrackingCapture
                    && !runState.recordingLandmarker) {
                  statusBar.textContent = 'Preparing movement tracking…';
                  statusBar.className = 'cap-status';
                  prepareRecordingLandmarker('ready wait');
                  runState.rafId = requestAnimationFrame(loop); return;
                }
                cs.phase = 'recording';
                cs.recStartT = t;
                cs.captureStartT = t;
                cs.calibrating = captureCalibrationMs > 0;
                cs.segmentStartT = cs.calibrating ? Infinity : t;
                startClipRecording(cs.side, cs.view, t, facingMode === 'user');
                cs.repOffset = 0;
                cs.spokenRep = 0;
                cs.lastCountedRep = 0;
                cs.lastCompletedFrameCount = 0;
                cs.lastBodyMidY   = null;
                cs.camMoveCooldown = 0;
                cs.poseLastSeen   = 0;
                setFramesAt(cs.side, cs.view, []);
                const detectorOpts = {
                  ...(hasSides ? { side: cs.side } : {}),
                  ...liveDetectorView(cs.view),
                  videoAspect: vw && vh ? vw / vh : runState.videoAspect,
                };
                runState.repDetector = analyzer.createRepDetector(detectorOpts);
                // Prime with the already-verified held start position so the
                // detector doesn't have to relearn a neutral baseline live —
                // which, with no audio "go" cue, can otherwise lock onto
                // whatever position the athlete happens to pause at first.
                // Kept (not just consumed here) so the FINAL analysis below
                // can prime its own independent reconstruction the same way —
                // it rebuilds a fresh tracker from the stored clip alone and
                // would otherwise face the identical cold-start problem.
                const primeFrames = useStartPositionGate ? (cs.preRecordBuffer || []) : [];
                if (primeFrames.length) {
                  for (const bufferedLm of primeFrames) {
                    runState.repDetector.tick(bufferedLm);
                  }
                  if (!cs.primeFramesBySide) cs.primeFramesBySide = {};
                  cs.primeFramesBySide[cs.side] = primeFrames;
                }
                cs.preRecordBuffer = [];
                // Debug metric chip — createMetricFn only exists on supported analyzers
                runState.debugMetricFn = analyzer.createMetricFn
                  ? analyzer.createMetricFn({
                      ...detectorOpts,
                      getRollDeg: cameraRollDeg,
                    })
                  : null;
                runState.debugT        = analyzer.DEBUG_T || null;
                repBadge.textContent = timedHold
                  ? `${Math.ceil(captureLimitMs / 1000)} s`
                  : repBadgeText(0);
                repBadge.classList.add('active');

                // recordingLandmarker was pre-created right after the main
                // landmarker loaded — it has had the entire framing/idle/ready
                // period to initialise and is guaranteed ready here with no
                // prior tracking history from the framing phase.

                const startMovement = () => {
                  if (cs.phase !== 'recording') return;
                  cs.calibrating = false;
                  cs.segmentStartT = performance.now();
                  statusBar.textContent = isSecondary
                    ? (test.goStatus || 'GO')
                    : 'Recording…';
                  statusBar.className = 'cap-status warn';
                  captureSpeak(MOVEMENT_COMMON_PROMPTS.go, false, { rate: MOVEMENT_SPEECH_RATE });

                  // Flash a "Begin" banner — mirrors the ✓ flash at end of set.
                  bigOverlay.textContent = '';
                  bigOverlay.className = 'camera-overlay begin';
                  setTimeout(() => {
                    if (bigOverlay.classList.contains('begin')) {
                      bigOverlay.className = 'camera-overlay hidden';
                    }
                  }, 1100);
                };

                if (cs.calibrating) {
                  statusBar.textContent = 'Hold your starting position…';
                  statusBar.className = 'cap-status';
                  bigOverlay.className = 'camera-overlay framing';
                  bigOverlay.innerHTML = '';
                  bigOverlay.append(
                    el('div', { class: 'framing-head' }, 'Hold your start position'),
                    el('div', { class: 'framing-sub' }, 'Begin when you hear “Go”'),
                  );
                  const calibrationCaptureStartT = cs.captureStartT;
                  const waitForNeutralBaseline = () => {
                    if (runState.phase !== 'capture') return;
                    if (cs.captureStartT !== calibrationCaptureStartT) return;
                    if (cs.phase !== 'recording') {
                      if (cs.safetyPaused) setTimeout(waitForNeutralBaseline, 100);
                      return;
                    }
                    if (runState.repDetector?.ready === true) startMovement();
                    else setTimeout(waitForNeutralBaseline, 100);
                  };
                  setTimeout(waitForNeutralBaseline, captureCalibrationMs);
                } else {
                  startMovement();
                }
              }
            } else {
              // Body is out of frame or not fully visible — give specific guidance.
              cs.lastBodySeen = 0;
              if (cs.phase === 'ready') cs.phase = 'idle';
              // During an ankle side-view turn, partial body occlusion can
              // temporarily fail full-body framing even when the MediaPipe
              // tracker is healthy. Do not tear down its GPU model in response
              // to this quality gate: that rebuild can interrupt iPhone video.
              // Athlete can still explicitly use Reposition to reset camera
              // and tracker. Primary movement screens keep their recovery.
              if (!cs.unframedSince) cs.unframedSince = t;
              else if (!isSecondary && cs.phase === 'idle'
                       && t - cs.unframedSince > FRAMING_STUCK_MS
                       && t - cs.lastTrackerReset > FRAMING_RESET_GAP_MS) {
                resetFramingTracker('no framed body for ' + Math.round((t - cs.unframedSince) / 1000) + ' s');
              }
              recoverStartSearch(t);

              cs.lastGuidanceMsg = guidance.msg;
              statusBar.textContent = guidance.msg;
              statusBar.className = 'cap-status';
              // A lying-down test can't use "step into frame": while the
              // athlete is getting down, keep repeating how to set up.
              if (isSecondary && !useStandardCameraGates) speakSetupCue(cs, t);

              // The ankle keeps its native camera unobscured during the
              // entire side-turn and framing phase. The same guidance text
              // stays visible in statusBar; do not mount the full-screen
              // tinted overlay until a deliberate recording/calibration phase.
              if (isSecondary) {
                if (!bigOverlay.classList.contains('hidden')) {
                  bigOverlay.className = 'camera-overlay hidden';
                  bigOverlay.textContent = '';
                }
              } else {
                const FRAMING_HEAD = 'Position body fully in frame';
                if (!bigOverlay.classList.contains('framing')) {
                  bigOverlay.className = 'camera-overlay framing';
                  bigOverlay.innerHTML = '';
                  const head = el('div', { class: 'framing-head' }, FRAMING_HEAD);
                  const sub  = el('div', { class: 'framing-sub' }, guidance.msg);
                  bigOverlay.append(head, sub);
                } else {
                  const head = bigOverlay.querySelector('.framing-head');
                  if (head && head.textContent !== FRAMING_HEAD) head.textContent = FRAMING_HEAD;
                  const sub = bigOverlay.querySelector('.framing-sub');
                  if (sub && sub.textContent !== guidance.msg) sub.textContent = guidance.msg;
                }
              }
            }
          } else if (cs.phase === 'recording') {
            if (lm) {
              const recordingSide = hasSides && cs.view === 'side'
                ? sideViewCameraSide(testId, cs.side) : 'left';
              const recordingOrientation = !useStandardCameraGates && analyzer.getCaptureOrientationGuidance
                ? analyzer.getCaptureOrientationGuidance(lm, {
                    side: cs.side,
                    videoAspect: vw / vh,
                    mirrored: facingMode === 'user',
                  })
                : getOrientationGuidance(lm, cs.view, recordingSide, wlm);
              framesAt(cs.side, cs.view).push({
                t:   t - cs.captureStartT,
                lm:  lm.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })),
                wlm: wlm ? wlm.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility })) : null,
                viewOrientationValid: recordingOrientation.ok === true,
                observedOrientationValid: recordingOrientation.ok === true,
                capturedView: cs.captureProvenance?.view || null,
                capturedSide: cs.captureProvenance?.side || null,
                // Phone roll (deg) at this frame; null when the sensor is
                // unavailable. Used to correct the ankle shin angle.
                ...(runState.deviceLevel ? { roll: cameraRollDeg() } : {}),
              });

              // Live metric chip — shows raw signal vs threshold for debugging
              try {
                if (showLiveMetric && runState.debugMetricFn) {
                  const mv = runState.debugMetricFn(lm, wlm);
                  if (mv !== null && Number.isFinite(mv)) {
                    metricChip.style.display = '';
                    if (isSecondary) {
                      metricChip.style.color = '#fff';
                      metricChip.textContent = analyzer.formatLiveMetric
                        ? analyzer.formatLiveMetric(mv)
                        : `Shin ${mv.toFixed(1)}°`;
                    } else if (runState.debugT) {
                      const thresh = runState.debugT.threshold;
                      const dir    = runState.debugT.direction;
                      const active = dir === 'above' ? mv > thresh : mv < thresh;
                      metricChip.style.color = active ? '#4ade80' : '#94a3b8';
                      metricChip.textContent = `${mv.toFixed(2)} / ${thresh}${active ? ' ✓' : ''}`;
                    }
                  }
                }
              } catch { /* ignore */ }

              // Camera-stability check: if the hip midpoint jumps more than 5%
              // of frame height in a single frame the phone is being moved, not
              // the athlete squatting. Freeze rep counting for 600 ms.
              const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
              const bodyMidY = (lh && rh) ? (lh.y + rh.y) / 2 : null;
              const CAM_JUMP_THRESH = 0.05;
              const CAM_COOLDOWN_MS = 600;
              if (bodyMidY !== null && cs.lastBodyMidY !== null) {
                if (Math.abs(bodyMidY - cs.lastBodyMidY) > CAM_JUMP_THRESH) {
                  cs.camMoveCooldown = t + CAM_COOLDOWN_MS;
                }
              }
              cs.lastBodyMidY = bodyMidY;

              if (timedHold) {
                const elapsed = t - cs.segmentStartT;
                const remaining = Math.max(0, Math.ceil((captureLimitMs - elapsed) / 1000));
                repBadge.textContent = remaining > 0 ? `${remaining} s` : '✓';
                statusBar.textContent = 'Recording — keep the heel planted and hold still…';
              } else {
                const segmentRepCount = t < cs.camMoveCooldown
                  ? runState.repDetector.count
                  : withFrameAspect(vw && vh ? vw / vh : runState.videoAspect, () => runState.repDetector.tick(lm, wlm));
                const repCount = cs.repOffset + segmentRepCount;
                repBadge.textContent = repBadgeText(repCount);

                if (repCount > cs.lastCountedRep) {
                  cs.lastCountedRep = repCount;
                  // Hip rotation counts 1-2-3 twice per side (out loud and on the
                  // badge), so the tick shows the same number.
                  confidenceHud?.rep(analyzer.spokenRepLabel?.(repCount) ?? repCount);
                  cs.lastCompletedFrameCount = framesAt(cs.side, cs.view).length;
                }

                if (repCount > cs.spokenRep) {
                  cs.spokenRep = repCount;
                  const spokenCount = String(repCount);
                  // Hip rotation counts 1-2-3 twice (external, then internal).
                  captureSpeak(analyzer.spokenRepLabel?.(repCount) ?? spokenCount, false,
                    { rate: MOVEMENT_SPEECH_RATE });
                }
                // A detector can ask for one spoken cue, said after the rep
                // number (hip rotation: a rep thrown out for trunk lean, a
                // lifting knee, the hand-over to internal rotation). Other
                // detectors don't have it.
                const detectorCue = runState.repDetector.takeCue?.();
                if (detectorCue?.startsWith?.('chime:')) playChime(detectorCue.slice(6));
                else if (detectorCue) captureSpeak(detectorCue, false, { rate: MOVEMENT_SPEECH_RATE });
                // Elbow test: show the 3-second hold countdown at each end.
                const liveLine = runState.repDetector.liveStatus;
                if (typeof liveLine === 'string') statusBar.textContent = liveLine || test.goStatus || statusBar.textContent;

                if (repCount >= targetReps || t - cs.segmentStartT >= captureLimitMs) {
                  cs.phase = 'finishing';
                  handleViewDone();
                }
              }
            } else {
              // Pose landmarks not returned — brief warning only.
              // User can tap ↺ Reposition if they've moved out of frame.
              statusBar.textContent = 'Stay in frame!';
              statusBar.className = 'cap-status err';
            }
            if (timedHold && t - cs.segmentStartT >= captureLimitMs) {
              cs.phase = 'finishing';
              handleViewDone();
            }
          }
          // 'finishing' phase: loop keeps running to maintain live feed during overlay.
          } catch (loopErr) {
            // Safety net: any uncaught error in the loop body must NOT kill the RAF
            // loop — a dead loop leaves the skeleton permanently frozen on screen.
            console.error('[test-runner] loop body error (phase=' + cs.phase + '):', loopErr);
          }
        } else {
          ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
        }
        runState.rafId = requestAnimationFrame(loop);
      };

      if (!captureIsActive()) return;
      streamChanging = false;
      cameraToggleBtn.disabled = false;
      repositionBtn.disabled = false;
      runState.rafId = requestAnimationFrame(loop);
    })();
  }

  // ── 2D movement replay ─────────────────────────────────────────────────────

  // Defensive wrapper — a crash inside the replay must not blank the rest of
  // the results page (score, compensations, per-angle breakdown).
  function safeBuildMovementReplay(r) {
    try {
      return buildMovementReplay(r);
    } catch (err) {
      console.error('[test-runner] movement replay failed:', err);
      return el('div', { class: 'studio-card', style: 'padding: 14px;' },
        el('p', { class: 'muted', style: 'margin: 0; font-size: 13px;' },
          'Movement replay unavailable for this capture.'),
      );
    }
  }

  function buildMovementReplay(r) {
    const tracks = r.viewTracks || {};
    const hasSidesR = !!r.hasSides;

    // Determine which (side,view) combos have a usable track.
    const hasAnyView = (t) => ['front', 'side', 'back'].some(v => Array.isArray(t[v]) && t[v].length > 1);
    const anyTrack = hasSidesR
      ? SIDE_SEQUENCE.some(s => tracks[s] && hasAnyView(tracks[s]))
      : hasAnyView(tracks);
    if (!anyTrack) return null;

    // Per-side / per-view rep counts for the badge.
    const repCounts = hasSidesR
      ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s,
          Object.fromEntries(viewSequence.map(v => [v, r.viewAnalysis?.[s]?.[v]?.repCount])),
        ]))
      : Object.fromEntries(viewSequence.map(v => [v, r.viewAnalysis?.[v]?.repCount]));

    // Per-rep findings — the analyzer scored each rep at its peak frame, so
    // the replay can light the flagged joints during that rep.
    const findingsFor = (va) => {
      if (!va) return [];
      const peaks = Array.isArray(va.peakFrames) ? va.peakFrames : [];
      const usable = va.evidenceQuality?.usableIndices;
      return (va.repResults || []).map((rep, i) => {
        const p = peaks[Array.isArray(usable) ? usable[i] : i];
        const t = typeof p === 'number' ? p : p?.t;
        return { t, compensations: rep?.compensations || [] };
      }).filter(f => Number.isFinite(f.t));
    };
    const repFindings = hasSidesR
      ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s,
          Object.fromEntries(viewSequence.map(v => [v, findingsFor(r.viewAnalysis?.[s]?.[v])])),
        ]))
      : Object.fromEntries(viewSequence.map(v => [v, findingsFor(r.viewAnalysis?.[v])]));

    // Clips: in-memory blobs from this capture first, else the keys a saved
    // record carries (hydrated from IndexedDB by the replay).
    const clipAt = (s, v) => (hasSidesR ? runState.videoClips?.[s]?.[v] : runState.videoClips?.[v])
      || (hasSidesR ? r.videoClips?.[s]?.[v] : r.videoClips?.[v]) || null;
    const clips = hasSidesR
      ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, Object.fromEntries(viewSequence.map(v => [v, clipAt(s, v)]))]))
      : Object.fromEntries(viewSequence.map(v => [v, clipAt(null, v)]));
    const anyClip = hasSidesR
      ? SIDE_SEQUENCE.some(s => viewSequence.some(v => clips[s][v]))
      : viewSequence.some(v => clips[v]);

    const host = el('div', { class: 'pose-replay-host' });
    const replayOpts = {
      container: host,
      hasSides: hasSidesR,
      viewTracks: tracks,
      repCounts,
      peakFrames: r.peakFrames || {},
      // Ankle-only replay evidence: show estimated heel and forefoot points
      // separately, without altering the live camera or clinical analysis.
      // The cyan/amber heel and toe review markers are off: they are the raw,
      // jumpy points, and the foot is now drawn properly (halfKneelFoot).
      showFootLandmarks: false,
      // Same half-kneeling leg drawing as the live view (pose/draw.js).
      halfKneelFoot: testId === 'ankle_dorsiflexion',
      // Floor tests where the arms are not part of the test.
      noArms: NO_ARMS_TEST_IDS.has(testId),
      // Views where a folded trunk is not drawn (toe touch, front view).
      foldedTrunkViews: FOLDED_TRUNK_VIEWS[testId] || [],
      // Side views that draw only the side of the body facing the camera.
      nearSideOnlyViews: NEAR_SIDE_ONLY_VIEWS[testId] || [],
      // Confidence-view tests: the replay draws the same measured lines as
      // the live view, repaired using the whole recording, and nothing where
      // tracking was lost (pose/confidence-view.js). Drawing only.
      confidenceTest: CONFIDENCE_VIEW_TESTS.has(testId) ? testId : null,
    };

    queueMicrotask(() => {
      try {
        // Video replay — the athlete's own footage with the tracking lines and
        // each rep's compensations drawn over it. Without a clip (recorder
        // unsupported, or an older record) fall back to the 2D landmark replay.
        const mounted = anyClip ? mountVideoReplay({ ...replayOpts, clips, repFindings }) : null;
        if (!mounted) mountPoseReplay(replayOpts);
      } catch (err) {
        console.error('[test-runner] movement replay mount failed:', err);
        host.innerHTML = '';
        host.append(
          el('div', { class: 'studio-card', style: 'padding: 14px;' },
            el('p', { class: 'muted', style: 'margin: 0; font-size: 13px;' },
              'Movement replay unavailable for this capture.'),
          ),
        );
      }
    });

    return el('div', {},
      el('div', { class: 'studio-section-head' },
        el('h3', {}, 'Movement Replay'),
        el('div', { class: 'rule' }),
      ),
      host,
    );
  }

  // ── Results ────────────────────────────────────────────────────────────────

  function renderSecondaryResults() {
    const r = runState.result;
    // Prefer the full analysis for truthful live-vs-validated counts and
    // quality reasons; the condensed summary omits those fields.
    const sideResult = side => r?.viewAnalysis?.[side]?.side || r?.[side] || null;
    const qualityReason = reason => ({
      required_leg_landmarks_not_visible: 'Knee or ankle not consistently visible',
      heel_not_visible: 'Heel not consistently visible',
      heel_lifted: 'Heel lifted off the floor',
      shin_not_visible_in_profile: 'Knee-to-ankle segment is not clearly visible',
      unreasonable_sagittal_angle: 'Projected shin angle is outside the usable range',
      invalid_video_aspect: 'Camera geometry could not be determined',
    }[reason] || reason || 'Insufficient valid lower-leg landmarks');
    const angle = (side, key) => {
      const result = sideResult(side);
      const value = result?.measurement?.[key] ?? result?.metrics?.[key];
      return Number.isFinite(value) ? value : null;
    };
    const primary = side => angle(side, 'tibialInclinationDeg');
    const left = primary('left');
    const right = primary('right');
    const complete = Number.isFinite(left) && Number.isFinite(right);
    // The side difference is shown only when both sides were measured with a
    // verified level phone (consolidateViews sets differenceReportable).
    const differenceReportable = complete && r?.differenceReportable === true;
    const difference = differenceReportable
      ? (Number.isFinite(r?.differenceDeg) ? r.differenceDeg : Math.abs(left - right))
      : null;
    const fmt = value => Number.isFinite(value) ? `${value.toFixed(1)}°` : 'Needs another capture';
    const heelLabel = evidence => evidence?.heelLiftSuspectedRepCount > 0
      ? 'Possible heel lift: check replay'
      : evidence?.heelCheck === 'tracked'
        ? 'Heel down: tracked' : 'Heel down: not tracked';
    const levelLabel = evidence => evidence?.cameraLevel === 'verified'
      ? 'Phone level: verified' : 'Phone level: not verified';

    const resultCard = side => {
      const tibia = primary(side);
      const result = sideResult(side);
      const evidence = result?.ankleDf?.evidence || result?.evidenceQuality?.ankleEvidence || null;
      const repAngles = result?.measurement?.repAnglesDeg || result?.metrics?.repAnglesDeg || [];
      const repeatability = result?.measurement?.repeatabilitySpreadDeg
        ?? result?.metrics?.repeatabilitySpreadDeg;
      const reasons = result?.evidenceQuality?.reasons || [];
      const diagnostics = result?.captureDiagnostics || null;
      const liveCount = diagnostics?.liveRepCount ?? result?.repCount;
      // A complete movement is not necessarily a measurable ankle angle.
      const acceptedCount = result?.measurableRepCount
        ?? result?.evidenceQuality?.usableRepCount ?? 0;
      return el('div', { class: 'studio-card', style: 'padding:18px;' },
        el('div', { class: 'reveal-eyebrow' }, `${SIDE_LABEL[side]} · Side view`),
        el('div', { style: 'font-size:34px;font-weight:800;line-height:1.15;margin:5px 0 2px;' }, fmt(tibia)),
        el('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px;' },
          'Ankle dorsiflexion (shin angle) \u00b7 median of measured reps'),
        el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Reps counted: ${liveCount ?? 0} / ${targetReps} \u00b7 Reps measured: ${acceptedCount ?? 0} / ${targetReps}`),
        repAngles.length > 0 && el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Rep angles: ${repAngles.map(value => fmt(value)).join(' · ')}`),
        Number.isFinite(tibia) && el('div', { class: 'reveal-stats' },
          // Ankle test only: under the cutoff, the program adds ankle mobility.
          testId === 'ankle_dorsiflexion' && tibia < ANKLE_DF_LIMITED_DEG
            && el('span', { class: 'pill' }, `Limited (under ${ANKLE_DF_LIMITED_DEG}°)`),
          Number.isFinite(repeatability)
            && el('span', { class: 'pill' }, `Rep spread ${fmt(repeatability)}`),
          el('span', { class: 'pill' }, heelLabel(evidence)),
          el('span', { class: 'pill' }, levelLabel(evidence)),
        ),
        !Number.isFinite(tibia) && el('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px;' },
          result?.notes || reasons.join(' · ') || 'The knee, ankle and heel were not stable enough to measure.'),
        diagnostics && el('div', {
          class: 'muted',
          style: 'margin-top:12px;font-size:13px;line-height:1.6;',
        },
        el('div', {},
          `Usable landmark frames: ${diagnostics.validFrames} / ${diagnostics.sampledFrames}`),
        diagnostics.mostCommonRejection && el('div', {},
          `Most common issue: ${qualityReason(diagnostics.mostCommonRejection)}`),
        diagnostics.levelSensor && diagnostics.levelSensor !== 'granted' && el('div', {},
          'Motion sensor not available, so the phone level could not be checked.'),
        diagnostics.repSignal && el('div', {},
          `Rep signal: ${diagnostics.repSignal.forwardStarts} forward starts; ${diagnostics.repSignal.postureResets} position resets; ${diagnostics.repSignal.lostShankFrames} unusable knee/ankle samples`),
        diagnostics.repSignal?.awaitingReturn && el('div', {},
          'The last forward rock had not returned to neutral when recording ended')),
      );
    };

    viewEl.append(
      el('div', { class: 'reveal' },
        el('section', { class: `reveal-hero ${complete ? 'success' : 'warn'}` },
          el('div', { class: 'reveal-score' },
            el('div', { class: 'reveal-score-inner' },
              el('div', { class: 'reveal-score-num' }, differenceReportable ? fmt(difference) : '—'),
              el('div', { class: 'reveal-score-out' }, 'SIDE DIFFERENCE'),
            ),
          ),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, 'Mobility Assessment · Validation Pilot'),
            el('h2', { class: 'reveal-headline' }, 'Ankle Dorsiflexion'),
            el('p', { class: 'reveal-rubric' }, differenceReportable
              ? 'Both sides were measured with the phone level.'
              : complete
                ? 'Both sides were measured, but the phone level was not verified on both, so no side difference is shown.'
                : 'One or both sides did not contain enough stable evidence. Re-record that side.'),
            el('div', { class: 'reveal-stats' },
              complete && el('span', { class: 'pill success' }, 'Bilateral capture complete'),
              el('span', { class: 'pill' }, 'Not included in movement score'),
            ),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'Joint Angles'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap:10px;' }, resultCard('left'), resultCard('right')),
        ),

        safeBuildMovementReplay(r),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size:13px;margin:0;' },
            'This validation pilot estimates weight-bearing ankle dorsiflexion as the shin angle from vertical (tibial inclination) in a 2D side view. It is descriptive, does not diagnose a restriction, and does not change movement scores or programming.'),
        ),

        movementResultActions({
          onRedo: () => {
            runState.viewFrames = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankFrames()]));
            runState.viewAnalysis = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankAnalysis()]));
            runState.captureConfirmations = {};
            runState.result = null;
            setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: 'Back to Assessments',
        }),
      ),
    );
  }

  function renderHamstringResults() {
    const r = runState.result;
    const sideResult = side => r?.viewAnalysis?.[side]?.side || r?.[side] || null;
    const qualityReason = reason => ({
      required_leg_landmarks_not_visible: 'Hip, knee or ankle not consistently visible',
      trunk_not_visible: 'Shoulder not visible, so the hip angle could not be checked',
      leg_too_small_in_frame: 'Leg too small in the frame — move the phone closer',
      head_out_of_frame: 'Head out of frame',
      feet_out_of_frame: 'Feet out of frame',
      angle_not_computable: 'Leg angle could not be computed',
    }[reason] || reason || 'Insufficient valid leg landmarks');
    const deficit = side => {
      const res = sideResult(side);
      const v = res?.measurement?.kneeExtensionDeficitDeg ?? res?.metrics?.kneeExtensionDeficitDeg;
      return Number.isFinite(v) ? v : null;
    };
    const left = deficit('left');
    const right = deficit('right');
    const complete = Number.isFinite(left) && Number.isFinite(right);
    const difference = complete
      ? (Number.isFinite(r?.differenceDeg) ? r.differenceDeg : Math.abs(left - right))
      : null;
    const fmt = v => Number.isFinite(v) ? `${v.toFixed(1)}°` : 'Needs another capture';
    const hipLabel = (evidence, hip) => evidence?.hipOffTargetRepCount > 0
      ? `Hip moved off 90° on ${evidence.hipOffTargetRepCount} rep(s): check replay`
      : Number.isFinite(hip) ? `Hip held near 90° (${hip.toFixed(0)}°)` : 'Hip angle: not checked';
    const otherLegLabel = evidence => evidence?.otherLegLiftedRepCount > 0
      ? `Other leg lifted on ${evidence.otherLegLiftedRepCount} rep(s): check replay`
      : evidence?.otherLegCheck === 'athlete_confirmed_flat' ? 'Other leg stayed flat (you confirmed)'
      : evidence?.otherLegCheck === 'tracked' ? 'Other leg stayed flat'
        : evidence?.otherLegCheck === 'unreliable' ? 'Other leg: tracking unreliable, not checked'
          : 'Other leg: not tracked';
    const moreLimited = complete && ['left', 'right'].includes(r?.moreLimitedSide)
      ? r.moreLimitedSide : null;

    const resultCard = side => {
      const value = deficit(side);
      const res = sideResult(side);
      const evidence = res?.hamstring?.evidence || res?.evidenceQuality?.hamstringEvidence || null;
      const repDeficits = res?.measurement?.repDeficitsDeg || res?.metrics?.repDeficitsDeg || [];
      const spread = res?.measurement?.repeatabilitySpreadDeg ?? res?.metrics?.repeatabilitySpreadDeg;
      const hip = res?.measurement?.hipFlexionDeg ?? res?.metrics?.hipFlexionDeg;
      const reasons = res?.evidenceQuality?.reasons || [];
      const diagnostics = res?.captureDiagnostics || null;
      const liveCount = diagnostics?.liveRepCount ?? res?.repCount;
      const acceptedCount = res?.measurableRepCount ?? res?.evidenceQuality?.usableRepCount ?? 0;
      return el('div', { class: 'studio-card', style: 'padding:18px;' },
        el('div', { class: 'reveal-eyebrow' }, `${SIDE_LABEL[side]} · Side view`),
        el('div', { style: 'font-size:34px;font-weight:800;line-height:1.15;margin:5px 0 2px;' }, fmt(value)),
        el('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px;' },
          'Knee extension deficit with hip at 90° (0° = fully straight) · median of measured reps'),
        el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Reps counted: ${liveCount ?? 0} / ${targetReps} · Reps measured: ${acceptedCount ?? 0} / ${targetReps}`),
        repDeficits.length > 0 && el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Rep deficits: ${repDeficits.map(v => fmt(v)).join(' · ')}`),
        Number.isFinite(value) && el('div', { class: 'reveal-stats' },
          Number.isFinite(spread) && el('span', { class: 'pill' }, `Rep spread ${fmt(spread)}`),
          el('span', { class: 'pill' }, hipLabel(evidence, hip)),
          el('span', { class: 'pill' }, otherLegLabel(evidence)),
        ),
        !Number.isFinite(value) && el('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px;' },
          res?.notes || reasons.join(' · ') || 'The hip, knee and ankle were not stable enough to measure.'),
        diagnostics && el('div', { class: 'muted', style: 'margin-top:12px;font-size:13px;line-height:1.6;' },
          el('div', {}, `Usable landmark frames: ${diagnostics.validFrames} / ${diagnostics.sampledFrames}`),
          diagnostics.mostCommonRejection && el('div', {},
            `Most common issue: ${qualityReason(diagnostics.mostCommonRejection)}`),
          diagnostics.repSignal && el('div', {},
            `Rep signal: ${diagnostics.repSignal.forwardStarts} straighten starts; ${diagnostics.repSignal.postureResets} position resets; ${diagnostics.repSignal.lostShankFrames} unusable hip/knee/ankle samples`),
          diagnostics.repSignal?.awaitingReturn && el('div', {},
            'The last rep had not bent back to the start when recording ended')),
      );
    };

    viewEl.append(
      el('div', { class: 'reveal' },
        el('section', { class: `reveal-hero ${complete ? 'success' : 'warn'}` },
          el('div', { class: 'reveal-score' },
            el('div', { class: 'reveal-score-inner' },
              el('div', { class: 'reveal-score-num' }, complete ? fmt(difference) : '—'),
              el('div', { class: 'reveal-score-out' }, 'SIDE DIFFERENCE'),
            ),
          ),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, 'Mobility Assessment · Validation Pilot'),
            el('h2', { class: 'reveal-headline' }, 'Hamstring 90-90'),
            el('p', { class: 'reveal-rubric' }, complete
              ? (moreLimited ? `Both sides measured. The ${moreLimited} knee stopped further from straight.` : 'Both sides measured. Both knees stopped at the same angle.')
              : 'One or both sides did not contain enough stable evidence. Re-record that side.'),
            el('div', { class: 'reveal-stats' },
              complete && el('span', { class: 'pill success' }, 'Bilateral capture complete'),
              el('span', { class: 'pill' }, 'Not included in movement score'),
            ),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'Joint Angles'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap:10px;' }, resultCard('left'), resultCard('right')),
        ),

        safeBuildMovementReplay(r),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size:13px;margin:0;' },
            'This validation pilot estimates how far short of a straight knee the leg stops with the hip held at 90° (active knee extension), from a 2D side view. It is descriptive, does not diagnose a restriction, and does not change movement scores or programming.'),
        ),

        movementResultActions({
          onRedo: () => {
            runState.viewFrames = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankFrames()]));
            runState.viewAnalysis = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankAnalysis()]));
            runState.captureConfirmations = {};
            runState.result = null;
            setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: 'Back to Assessments',
        }),
      ),
    );
  }

  // Elbow bend & straighten (Champion Tommy John app). When the host app
  // says which arm had surgery (globalThis.__CHAMP_MOVEMENT_CONTEXT__.
  // surgerySide = 'left' | 'right'), arms are named "Surgical arm" and
  // "Other arm" and straightening is compared with the 5° goal.
  function renderElbowResults() {
    const r = runState.result;
    const ctx = (typeof globalThis !== 'undefined' && globalThis.__CHAMP_MOVEMENT_CONTEXT__) || {};
    const surgery = ctx.surgerySide === 'left' || ctx.surgerySide === 'right' ? ctx.surgerySide : null;
    const other = surgery ? (surgery === 'left' ? 'right' : 'left') : null;
    // Surgical arm only (after the first measure): the other arm's numbers
    // come from its last reading in the app.
    const onlyArm = surgery && ctx.onlySurgical === true ? surgery : null;
    const otherArm = onlyArm && ctx.otherArm && Number.isFinite(ctx.otherArm.flexionDeg) && Number.isFinite(ctx.otherArm.extensionDeg)
      ? ctx.otherArm : null;
    const armName = side => (surgery ? (side === surgery ? 'Surgical arm' : 'Other arm') : `${SIDE_LABEL[side].replace(' side', '')} arm`);
    const sideResult = side => r?.viewAnalysis?.[side]?.side || r?.[side] || null;
    const qualityReason = reason => ({
      required_arm_landmarks_not_visible: 'Shoulder, elbow or wrist not consistently visible',
      arm_too_small_in_frame: 'Arm too small in the frame — move the phone closer',
    }[reason] || reason || 'Not enough clear arm landmarks');
    const val = (side, k) => {
      if (onlyArm && side === other) return otherArm ? otherArm[k] : null;
      const res = sideResult(side);
      const v = res?.measurement?.[k] ?? res?.metrics?.[k];
      return Number.isFinite(v) ? v : null;
    };
    const complete = ['left', 'right'].every(s => Number.isFinite(val(s, 'flexionDeg')) && Number.isFinite(val(s, 'extensionDeg')));
    const onlyArmDone = onlyArm && Number.isFinite(val(onlyArm, 'flexionDeg')) && Number.isFinite(val(onlyArm, 'extensionDeg'));
    const fmtDeg = v => (Number.isFinite(v) ? `${Math.round(v)}°` : '—');

    let headline, rubric, heroNum, heroLabel, tone;
    if (complete && surgery) {
      const extGap = val(surgery, 'extensionDeg') - val(other, 'extensionDeg');
      const flexGap = val(other, 'flexionDeg') - val(surgery, 'flexionDeg');
      heroNum = extGap <= 0.5 ? '✓' : fmtDeg(extGap);
      heroLabel = extGap <= 0.5 ? 'STRAIGHTENING MATCHES' : 'STRAIGHTENING GAP';
      tone = extGap <= ELBOW_EXTENSION_MATCH_DEG ? 'success' : 'warn';
      rubric = `${extGap <= ELBOW_EXTENSION_MATCH_DEG ? 'Straightening is within 5° of your other arm.' : `Straightening is ${Math.round(extGap)}° behind your other arm. The goal is within 5°.`} ${flexGap <= ELBOW_FLEXION_MATCH_DEG ? 'Bending matches your other arm.' : `Bending is ${Math.round(flexGap)}° behind your other arm.`}`;
    } else if (complete) {
      const d = Math.abs(val('left', 'extensionDeg') - val('right', 'extensionDeg'));
      heroNum = fmtDeg(d); heroLabel = 'SIDE DIFFERENCE'; tone = 'success';
      rubric = 'Both arms measured. The side difference is in how straight each elbow gets.';
    } else if (onlyArmDone) {
      heroNum = `${Math.round(val(onlyArm, 'flexionDeg'))}°`; heroLabel = 'BEND'; tone = 'success';
      rubric = 'Surgical arm measured.';
    } else {
      heroNum = '—'; heroLabel = 'NEEDS ANOTHER TRY'; tone = 'warn';
      rubric = onlyArm ? 'Not enough clear frames of your arm. Try again.' : 'One or both arms did not have enough clear frames. Redo that arm.';
    }
    headline = 'Elbow Bend & Straighten';

    const resultCard = side => {
      const res = sideResult(side);
      const flex = val(side, 'flexionDeg');
      const ext = val(side, 'extensionDeg');
      const m = res?.measurement || {};
      const evidence = res?.elbow?.evidence || res?.evidenceQuality?.elbowEvidence || null;
      const diagnostics = res?.captureDiagnostics || null;
      const liveCount = diagnostics?.liveRepCount ?? res?.repCount;
      const acceptedCount = res?.measurableRepCount ?? res?.evidenceQuality?.usableRepCount ?? 0;
      const ok = Number.isFinite(flex) && Number.isFinite(ext);
      return el('div', { class: 'studio-card', style: 'padding:18px;' },
        el('div', { class: 'reveal-eyebrow' }, `${armName(side)} · ${SIDE_LABEL[side]}`),
        ok && el('div', { style: 'display:flex;gap:18px;margin:6px 0 4px;flex-wrap:wrap;' },
          el('div', {},
            el('div', { style: 'font-size:34px;font-weight:800;line-height:1.1;' }, fmtDeg(flex)),
            el('div', { class: 'muted', style: 'font-size:13px;' }, 'Bend'),
          ),
          el('div', {},
            el('div', { style: 'font-size:22px;font-weight:800;line-height:1.1;padding-top:9px;' }, formatElbowExtension(ext)),
            el('div', { class: 'muted', style: 'font-size:13px;' }, 'Straighten'),
          ),
        ),
        el('p', { class: 'muted', style: 'margin:6px 0 10px;font-size:13px;' },
          `Reps counted: ${liveCount ?? 0} / ${targetReps} · Reps measured: ${acceptedCount ?? 0} / ${targetReps}`),
        ok && Array.isArray(m.repFlexionDeg) && el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Each rep: ${m.repFlexionDeg.map((f, i) => `${Math.round(f)}° / ${formatElbowExtension(m.repExtensionDeg?.[i])}`).join(' · ')}`),
        ok && evidence?.upperArmMovedRepCount > 0 && el('div', { class: 'reveal-stats' },
          el('span', { class: 'pill' }, `Upper arm moved off your side on ${evidence.upperArmMovedRepCount} rep(s): check replay`)),
        !ok && el('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px;' },
          res?.notes || (res?.evidenceQuality?.reasons || []).join(' · ') || 'The shoulder, elbow and wrist were not clear enough to measure.'),
        !ok && diagnostics?.mostCommonRejection && el('p', { class: 'muted', style: 'margin:6px 0 0;font-size:13px;' },
          `Most common issue: ${qualityReason(diagnostics.mostCommonRejection)}`),
      );
    };
    const order = onlyArm ? [onlyArm] : surgery ? [surgery, other] : ['left', 'right'];

    viewEl.append(
      el('div', { class: 'reveal' },
        el('section', { class: `reveal-hero ${tone}` },
          el('div', { class: 'reveal-score' },
            el('div', { class: 'reveal-score-inner' },
              el('div', { class: 'reveal-score-num' }, heroNum),
              el('div', { class: 'reveal-score-out' }, heroLabel),
            ),
          ),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, test.eyebrow),
            el('h2', { class: 'reveal-headline' }, headline),
            el('p', { class: 'reveal-rubric' }, rubric),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'Elbow Angles'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap:10px;' }, ...order.map(resultCard)),
        ),

        safeBuildMovementReplay(r),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size:13px;margin:0;' },
            'Your phone\u2019s camera estimates how far your elbow bends and straightens. Your PT\u2019s measurement is the one that counts.'),
        ),

        movementResultActions({
          onRedo: () => {
            runState.viewFrames = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankFrames()]));
            runState.viewAnalysis = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankAnalysis()]));
            runState.captureConfirmations = {};
            runState.result = null;
            setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: ctx.doneLabel || nextActionLabel(),
        }),
      ),
    );
  }

  function renderTspineResults() {
    const r = runState.result;
    const sideResult = side => r?.viewAnalysis?.[side]?.front || r?.[side] || null;
    const qualityReason = reason => ({
      shoulders_not_visible: 'Shoulders not consistently visible',
      shoulders_too_small_in_frame: 'Shoulders too small in the frame — move the phone closer',
      angle_not_computable: 'Shoulder line angle could not be computed',
    }[reason] || reason || 'Insufficient valid shoulder landmarks');
    const rotation = side => {
      const res = sideResult(side);
      const v = res?.measurement?.rotationDeg ?? res?.metrics?.rotationDeg;
      return Number.isFinite(v) ? v : null;
    };
    const left = rotation('left');
    const right = rotation('right');
    const complete = Number.isFinite(left) && Number.isFinite(right);
    // Shown only when both sides were measured with a verified level phone.
    const differenceReportable = complete && r?.differenceReportable === true;
    const difference = differenceReportable
      ? (Number.isFinite(r?.differenceDeg) ? r.differenceDeg : Math.abs(left - right))
      : null;
    const fmt = v => Number.isFinite(v) ? `${v.toFixed(1)}°` : 'Needs another capture';
    const hipLabel = evidence => evidence?.hipsRoseRepCount > 0
      ? `Hips came off heels on ${evidence.hipsRoseRepCount} rep(s): check replay`
      : evidence?.hipsShiftedRepCount > 0
        ? `Hips shifted sideways on ${evidence.hipsShiftedRepCount} rep(s): check replay`
        : evidence?.hipCheck === 'tracked' ? 'Hips stayed back: tracked'
          : evidence?.hipCheck === 'unreliable' ? 'Hips: tracking unreliable, not checked'
            : 'Hips: not tracked';
    const levelLabel = evidence => evidence?.cameraLevel === 'verified'
      ? 'Phone level: verified' : 'Phone level: not verified';
    const moreLimited = complete && ['left', 'right'].includes(r?.moreLimitedSide)
      ? r.moreLimitedSide : null;

    const resultCard = side => {
      const value = rotation(side);
      const res = sideResult(side);
      const evidence = res?.tspine?.evidence || res?.evidenceQuality?.tspineEvidence || null;
      const repAngles = res?.measurement?.repAnglesDeg || res?.metrics?.repAnglesDeg || [];
      const spread = res?.measurement?.repeatabilitySpreadDeg ?? res?.metrics?.repeatabilitySpreadDeg;
      const reasons = res?.evidenceQuality?.reasons || [];
      const diagnostics = res?.captureDiagnostics || null;
      const liveCount = diagnostics?.liveRepCount ?? res?.repCount;
      const acceptedCount = res?.measurableRepCount ?? res?.evidenceQuality?.usableRepCount ?? 0;
      return el('div', { class: 'studio-card', style: 'padding:18px;' },
        el('div', { class: 'reveal-eyebrow' }, `${SIDE_LABEL[side]} · Head-end view`),
        el('div', { style: 'font-size:34px;font-weight:800;line-height:1.15;margin:5px 0 2px;' }, fmt(value)),
        el('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px;' },
          'Thoracic rotation (shoulder line from level) · median of measured reps'),
        el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Reps counted: ${liveCount ?? 0} / ${targetReps} · Reps measured: ${acceptedCount ?? 0} / ${targetReps}`),
        repAngles.length > 0 && el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Rep angles: ${repAngles.map(v => fmt(v)).join(' · ')}`),
        Number.isFinite(value) && el('div', { class: 'reveal-stats' },
          // Under the cutoff, the program adds thoracic rotation mobility.
          value < TSPINE_ROTATION_LIMITED_DEG
            && el('span', { class: 'pill' }, `Limited (under ${TSPINE_ROTATION_LIMITED_DEG}°)`),
          Number.isFinite(spread) && el('span', { class: 'pill' }, `Rep spread ${fmt(spread)}`),
          el('span', { class: 'pill' }, hipLabel(evidence)),
          el('span', { class: 'pill' }, levelLabel(evidence)),
        ),
        !Number.isFinite(value) && el('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px;' },
          res?.notes || reasons.join(' · ') || 'The shoulders were not stable enough to measure.'),
        diagnostics && el('div', { class: 'muted', style: 'margin-top:12px;font-size:13px;line-height:1.6;' },
          el('div', {}, `Usable landmark frames: ${diagnostics.validFrames} / ${diagnostics.sampledFrames}`),
          diagnostics.mostCommonRejection && el('div', {},
            `Most common issue: ${qualityReason(diagnostics.mostCommonRejection)}`),
          diagnostics.levelSensor && diagnostics.levelSensor !== 'granted' && el('div', {},
            'Motion sensor not available, so the phone level could not be checked.'),
          diagnostics.repSignal && el('div', {},
            `Rep signal: ${diagnostics.repSignal.forwardStarts} rotation starts; ${diagnostics.repSignal.postureResets} position resets; ${diagnostics.repSignal.lostShankFrames} skipped shoulder samples`),
          diagnostics.repSignal?.awaitingReturn && el('div', {},
            'The last rep had not come back down when recording ended')),
      );
    };

    viewEl.append(
      el('div', { class: 'reveal' },
        el('section', { class: `reveal-hero ${complete ? 'success' : 'warn'}` },
          el('div', { class: 'reveal-score' },
            el('div', { class: 'reveal-score-inner' },
              el('div', { class: 'reveal-score-num' }, differenceReportable ? fmt(difference) : '—'),
              el('div', { class: 'reveal-score-out' }, 'SIDE DIFFERENCE'),
            ),
          ),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, 'Mobility Assessment · Validation Pilot'),
            el('h2', { class: 'reveal-headline' }, 'T-Spine Rotation'),
            el('p', { class: 'reveal-rubric' }, differenceReportable
              ? (moreLimited ? `Both sides measured with the phone level. The ${moreLimited} side rotated less.` : 'Both sides measured with the phone level. Both sides rotated the same.')
              : complete
                ? 'Both sides were measured, but the phone level was not verified on both, so no side difference is shown.'
                : 'One or both sides did not contain enough stable evidence. Re-record that side.'),
            el('div', { class: 'reveal-stats' },
              complete && el('span', { class: 'pill success' }, 'Bilateral capture complete'),
              el('span', { class: 'pill' }, 'Not included in movement score'),
            ),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'Rotation'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap:10px;' }, resultCard('left'), resultCard('right')),
        ),

        safeBuildMovementReplay(r),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size:13px;margin:0;' },
            'This validation pilot estimates lumbar-locked thoracic rotation as the shoulder line angle from level at end range, from a 2D view filmed from the head end. Only the shoulders are measured. It is descriptive, does not diagnose a restriction, and does not change movement scores or programming.'),
        ),

        movementResultActions({
          onRedo: () => {
            runState.viewFrames = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankFrames()]));
            runState.viewAnalysis = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankAnalysis()]));
            runState.captureConfirmations = {};
            runState.result = null;
            setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: 'Back to Assessments',
        }),
      ),
    );
  }

  function renderHipRotationResults() {
    const r = runState.result;
    const sideResult = side => r?.viewAnalysis?.[side]?.front || r?.[side] || null;
    const qualityReason = reason => ({
      shin_not_visible: 'Lower leg not consistently visible',
      hips_not_visible: 'Hips not consistently visible',
      hips_not_separated: 'Hips not clearly side by side — face the phone straight on',
      shin_too_small_in_frame: 'Legs too small in the frame — move the phone closer',
      shin_not_hanging: 'Lower leg not hanging below the knee',
      unreasonable_angle: 'Shin angle out of range',
    }[reason] || reason || 'Insufficient valid leg landmarks');
    const value = (side, key) => {
      const res = sideResult(side);
      const v = res?.measurement?.[key] ?? res?.metrics?.[key];
      return Number.isFinite(v) ? v : null;
    };
    const left = value('left', 'totalArcDeg');
    const right = value('right', 'totalArcDeg');
    const complete = Number.isFinite(left) && Number.isFinite(right);
    const difference = complete
      ? (Number.isFinite(r?.totalArcDifferenceDeg) ? r.totalArcDifferenceDeg : Math.abs(left - right))
      : null;
    const fmt = v => Number.isFinite(v) ? `${v.toFixed(1)}°` : 'Needs another capture';
    const moreLimited = complete && ['left', 'right'].includes(r?.moreLimitedSide) ? r.moreLimitedSide : null;
    const levelLabel = evidence => evidence?.cameraLevel === 'verified'
      ? 'Phone level: verified' : 'Phone level: not verified (total arc still valid)';

    const resultCard = side => {
      const arc = value(side, 'totalArcDeg');
      const ir = value(side, 'internalRotationDeg');
      const er = value(side, 'externalRotationDeg');
      const res = sideResult(side);
      const evidence = res?.hipRotation?.evidence || res?.evidenceQuality?.hipRotationEvidence || null;
      const repEr = res?.measurement?.repExternalDeg || res?.metrics?.repExternalDeg || [];
      const repIr = res?.measurement?.repInternalDeg || res?.metrics?.repInternalDeg || [];
      const spread = res?.measurement?.repeatabilitySpreadDeg ?? res?.metrics?.repeatabilitySpreadDeg;
      const reasons = res?.evidenceQuality?.reasons || [];
      const diagnostics = res?.captureDiagnostics || null;
      const liveCount = diagnostics?.liveRepCount ?? res?.repCount;
      const acceptedCount = res?.measurableRepCount ?? res?.evidenceQuality?.usableRepCount ?? 0;
      const rejected = evidence?.trunkLeanRejectedRepCount ?? diagnostics?.repSignal?.trunkLeanRejectedReps ?? 0;
      return el('div', { class: 'studio-card', style: 'padding:18px;' },
        el('div', { class: 'reveal-eyebrow' }, `${SIDE_LABEL[side]} hip · Front view, seated`),
        el('div', { style: 'font-size:34px;font-weight:800;line-height:1.15;margin:5px 0 2px;' }, fmt(arc)),
        el('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px;' },
          'Total arc (external + internal) · median of measured reps'),
        Number.isFinite(arc) && el('p', { style: 'margin:0 0 10px;font-size:15px;font-weight:600;' },
          `External ${fmt(er)} · Internal ${fmt(ir)}`),
        el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Reps counted: ${liveCount ?? 0} / ${targetReps} · Reps measured: ${acceptedCount ?? 0} / ${targetReps}`),
        repEr.length > 0 && el('p', { class: 'muted', style: 'margin:0 0 4px;font-size:13px;' },
          `External reps: ${repEr.map(v => fmt(v)).join(' · ')}`),
        repIr.length > 0 && el('p', { class: 'muted', style: 'margin:0 0 10px;font-size:13px;' },
          `Internal reps: ${repIr.map(v => fmt(v)).join(' · ')}`),
        Number.isFinite(arc) && el('div', { class: 'reveal-stats' },
          // Either of these adds hip mobility work to the program.
          arc < HIP_ROTATION_TOTAL_ARC_LIMITED_DEG
            && el('span', { class: 'pill' }, `Limited (total arc under ${HIP_ROTATION_TOTAL_ARC_LIMITED_DEG}°)`),
          // Not for baseball or softball players, where a difference is expected.
          !expectsHipRotationAsymmetry(athlete?.sport)
            && Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) > HIP_ROTATION_SIDE_DIFFERENCE_DEG
            && arc === Math.min(left, right)
            && el('span', { class: 'pill' }, `${Math.round(Math.abs(left - right))}° less than the other side`),
          Number.isFinite(spread) && el('span', { class: 'pill' }, `Rep spread ${fmt(spread)}`),
          el('span', { class: 'pill' }, rejected > 0
            ? `${rejected} rep(s) not counted: trunk leaned` : 'Trunk stayed still'),
          el('span', { class: 'pill' }, evidence?.kneeLiftedRepCount > 0
            ? `Knee lifted (thigh off table) on ${evidence.kneeLiftedRepCount} rep(s): check replay` : 'Thigh stayed down'),
          evidence?.pelvisHikedRepCount > 0 && el('span', { class: 'pill' },
            `Hip lifted off seat on ${evidence.pelvisHikedRepCount} rep(s): check replay`),
          evidence?.thighDriftedRepCount > 0 && el('span', { class: 'pill' },
            `Thigh moved on ${evidence.thighDriftedRepCount} rep(s): check replay`),
          el('span', { class: 'pill' }, levelLabel(evidence)),
        ),
        !Number.isFinite(arc) && el('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px;' },
          res?.notes || reasons.join(' · ') || 'The lower leg was not stable enough to measure.'),
        diagnostics && el('div', { class: 'muted', style: 'margin-top:12px;font-size:13px;line-height:1.6;' },
          el('div', {}, `Usable landmark frames: ${diagnostics.validFrames} / ${diagnostics.sampledFrames}`),
          diagnostics.mostCommonRejection && el('div', {},
            `Most common issue: ${qualityReason(diagnostics.mostCommonRejection)}`),
          diagnostics.levelSensor && diagnostics.levelSensor !== 'granted' && el('div', {},
            'Motion sensor not available, so the phone level could not be checked.'),
          diagnostics.repSignal && el('div', {},
            `Rep signal: ${diagnostics.repSignal.forwardStarts} direction starts; ${diagnostics.repSignal.postureResets} position resets; ${diagnostics.repSignal.lostShankFrames} skipped leg samples`),
          diagnostics.repSignal?.awaitingReturn && el('div', {},
            'The last rep was not finished when recording ended')),
      );
    };

    viewEl.append(
      el('div', { class: 'reveal' },
        el('section', { class: `reveal-hero ${complete ? 'success' : 'warn'}` },
          el('div', { class: 'reveal-score' },
            el('div', { class: 'reveal-score-inner' },
              el('div', { class: 'reveal-score-num' }, complete ? fmt(difference) : '—'),
              el('div', { class: 'reveal-score-out' }, 'TOTAL ARC DIFFERENCE'),
            ),
          ),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, 'Mobility Assessment · Validation Pilot'),
            el('h2', { class: 'reveal-headline' }, 'Hip Rotation'),
            el('p', { class: 'reveal-rubric' }, complete
              ? (moreLimited ? `Both hips measured. The ${moreLimited} hip has less total rotation.` : 'Both hips measured. Total rotation is the same on both sides.')
              : 'One or both sides did not contain enough stable evidence. Re-record that side.'),
            el('div', { class: 'reveal-stats' },
              complete && el('span', { class: 'pill success' }, 'Bilateral capture complete'),
              el('span', { class: 'pill' }, 'Not included in movement score'),
            ),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'Rotation'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap:10px;' }, resultCard('left'), resultCard('right')),
        ),

        safeBuildMovementReplay(r),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size:13px;margin:0;' },
            'This validation pilot estimates seated hip internal and external rotation as the shin angle from vertical at end range, from a 2D front view. Each hip does three external rotation reps, then three internal rotation reps. Total arc (external + internal) is compared side to side. Reps with trunk lean are not counted; a knee that lifts (thigh coming off the table) is flagged. It is descriptive, does not diagnose a restriction, and does not change movement scores or programming.'),
        ),

        movementResultActions({
          onRedo: () => {
            runState.viewFrames = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankFrames()]));
            runState.viewAnalysis = Object.fromEntries(SIDE_SEQUENCE.map(side => [side, blankAnalysis()]));
            runState.captureConfirmations = {};
            runState.result = null;
            setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: 'Back to Assessments',
        }),
      ),
    );
  }

  function renderResults() {
    // Auto-save the moment results render — fire-and-forget; persistRecord is
    // async because viewTracks go to IndexedDB. We don't await — the UI is fine
    // with optimistic display; surfaces failure via the toast on Save & continue.
    persistRecord().then(rec => {
      runState.savedRecord = rec;
      runState.savedAt = rec ? new Date().toLocaleTimeString() : null;
    });

    // ── Export frames to localStorage for debug-analyzer.html ─────────────────
    // Compact format: landmarks stored as [x, y, z, visibility] arrays (not objects)
    // and sub-sampled to every-other frame to stay well within the 5MB localStorage cap.
    // Only with the diagnostics switch on (localStorage 'cta:diag' = '1'): this
    // copy is several MB after a four-view test and was filling testers'
    // storage until their real results could no longer be saved (Nov 13, 2026).
    let exportDebugFrames = false;
    try { exportDebugFrames = localStorage.getItem('cta:diag') === '1'; } catch { /* ignore */ }
    if (!exportDebugFrames) { try { localStorage.removeItem('cta:debug:frames'); } catch { /* ignore */ } }
    if (!isSecondary && exportDebugFrames) {
      try {
        const compact = f => ({
          t: f.t,
          lm:  f.lm  ? f.lm .map(p => [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3), +p.visibility.toFixed(2)]) : null,
          wlm: f.wlm ? f.wlm.map(p => [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3), +p.visibility.toFixed(2)]) : null,
        });
        const subsample = frames => frames.filter((_, i) => i % 2 === 0).map(compact);

        const debugPayload = {
          testId,
          hasSides,
          viewSequence,
          savedAt: Date.now(),
          frames: hasSides
            ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s,
                Object.fromEntries(viewSequence.map(v => [v, subsample(framesAt(s, v))])),
              ]))
            : Object.fromEntries(viewSequence.map(v => [v, subsample(framesAt(null, v))])),
        };
        localStorage.setItem('cta:debug:frames', JSON.stringify(debugPayload));
      } catch (e) {
        console.warn('[test-runner] debug frame export failed:', e?.message || e);
      }
    }

    if (isSecondary) {
      if (testId === 'hamstring_90_90') renderHamstringResults();
      else if (testId === 'tspine_rotation') renderTspineResults();
      else if (testId === 'hip_rotation') renderHipRotationResults();
      else if (testId === 'elbow_rom') renderElbowResults();
      else renderSecondaryResults();
      appendReportProblemLink();
      return;
    }
    renderMovementResults();
    appendReportProblemLink();
  }

  // Beta feedback (Dec 2, 2026): one tap from any test result to report a
  // glitch while the tester still remembers it. The report carries the test,
  // the reps counted from each angle, the camera and the audio setting.
  function appendReportProblemLink() {
    const link = el('button', {
      type: 'button', class: 'btn ghost small report-problem-link',
      style: 'display:block;margin:18px auto 8px;',
      onClick: () => openFeedbackSheet({
        preset: { topic: 'movement_screen', kind: 'bug', source: 'test_result', testIds: [testId] },
        extra: {
          screenTitle: `${test.name} result`,
          test: summarizeTestResult({ testId, testName: test.name, result: runState.result, facingMode: runState.facingMode, audioOn: isAudioEnabled() }),
        },
      }),
    }, 'Something wrong with this test?');
    viewEl.append(link);
  }

  function renderMovementResults() {

    const r          = runState.result;
    const evidenceInsufficient = r.evidenceQuality?.status === 'insufficient_evidence';
    const tenPoint   = isTenPoint(r);
    const rubric     = tenPoint ? null : test.rubric.find(x => x.value === r.score);
    const tone       = evidenceInsufficient ? 'warn'
      : tenPoint ? tenPointTone(r.score)
      : r.score === 3 ? 'success' : r.score === 2 ? 'warn' : 'danger';
    const consumerFindings = [...new Map(
      (r.findings || buildMovementFindings(testId, r.viewAnalysis, r.hasSides))
        .map(finding => [finding.label, finding]),
    ).values()];
    const movementSummary = synthesizeMovementSummary(testId, consumerFindings);

    // Flatten view results across sides (if any) into a list of {label, vr} entries.
    const viewEntries = !r.viewAnalysis ? []
      : r.hasSides
        ? SIDE_SEQUENCE.flatMap(s => viewSequence
            .filter(v => r.viewAnalysis[s]?.[v])
            .map(v => ({ label: `${SIDE_LABEL[s]} — ${VIEW_INFO[v].label}`, vr: r.viewAnalysis[s][v] })))
        : viewSequence
            .filter(v => r.viewAnalysis[v])
            .map(v => ({ label: VIEW_INFO[v].label, vr: r.viewAnalysis[v] }));

    const totalReps = viewEntries.reduce((n, e) => n + (e.vr.repCount || 0), 0);
    const incompleteViewLabels = viewEntries
      .filter(entry => entry.vr.evidenceQuality?.status !== 'assessable')
      .map(entry => entry.label);
    const rerecordMessage = incompleteViewLabels.length
      ? `Re-record ${incompleteViewLabels.join(', ')}.`
      : 'Try recording the incomplete views again.';

    // Flags seen on one rep only: not a finding, but shown, so this screen
    // agrees with the replay and the score (finding-presentation.js).
    const seenOnce = [];
    const viewBreakdown = viewEntries.map(({ label, vr }) => {
          const repTone = vr.repCount >= targetReps ? 'success' : '';
          const findingView = label.toLowerCase().includes('side view') ? 'side'
            : label.toLowerCase().includes('back view') ? 'back' : 'front';
          const viewFindings = dedupePresentedFindings((vr.compensations || [])
            .map(c => presentMovementFinding(testId, c, {
              view: findingView,
              evidenceQuality: vr.evidenceQuality,
              metrics: vr.metrics,
            }))
            .filter(Boolean));
          const onceHere = dedupePresentedFindings(oneOffRepFlags(vr)
            .map(o => {
              const f = presentMovementFinding(testId, o.key, { view: findingView, evidenceQuality: vr.evidenceQuality, metrics: vr.metrics });
              return f ? { ...f, reps: `${o.count} of ${o.total} reps` } : null;
            })
            .filter(Boolean));
          for (const f of onceHere) seenOnce.push({ ...f, where: label });
          return el('div', { class: 'angle-row' },
            el('div', { class: 'angle-row-head' },
              el('span', { class: 'angle-row-name' }, label),
              el('span', { class: `angle-row-reps ${repTone}` },
                `${vr.repCount} rep${vr.repCount !== 1 ? 's' : ''}`),
            ),
            vr.evidenceQuality?.status !== 'assessable'
              ? el('div', { class: 'angle-row-clean' },
                  vr.notes || 'Unable to assess this view reliably. Try recording this view again.')
              : vr.compensations.length === 0 && onceHere.length === 0
              ? el('div', { class: 'angle-row-clean' }, 'No supported compensation detected from this view')
              : viewFindings.length === 0 && onceHere.length === 0
              ? el('div', { class: 'angle-row-clean' }, 'No clear finding from this view.')
              : el('div', { class: 'angle-row-comps' },
                  ...viewFindings.map(f => el('span', { class: 'comp-tag' }, f.label)),
                  ...onceHere.map(f => el('span', { class: 'comp-tag', style: 'opacity:.8;' }, `${f.label} (${f.reps})`)),
                ),
          );
        });

    viewEl.append(
      el('div', { class: 'reveal' },

        // Hero
        el('section', { class: `reveal-hero ${tone}` },
          buildScoreRing(r.score),
          el('div', { class: 'reveal-meta' },
            el('div', { class: 'reveal-eyebrow' }, headlineFor(r, tone)),
            el('h2', { class: 'reveal-headline' }, test.name),
            el('p', { class: 'reveal-rubric' },
              evidenceInsufficient
                  ? `Unable to assess every required view reliably. ${rerecordMessage}`
                  : tenPoint ? tenPointRubricLine(r) : (rubric?.label || ''),
            ),
            tenPoint && !evidenceInsufficient ? buildCriteriaBreakdown(r) : null,
            el('div', { class: 'reveal-stats' },
              totalReps > 0 &&
                el('span', { class: 'pill' }, `${totalReps} reps captured`),
              consumerFindings.length > 0 &&
                el('span', { class: 'pill warn' },
                  `${consumerFindings.length} finding${consumerFindings.length === 1 ? '' : 's'}`),
              r.compensations.length === 0 && !evidenceInsufficient && seenOnce.length === 0 &&
                el('span', { class: 'pill success' }, 'No clear finding'),
              r.compensations.length === 0 && !evidenceInsufficient && seenOnce.length > 0 &&
                el('span', { class: 'pill warn' }, `${seenOnce.length} seen on one rep`),
            ),
            runState.savedAt && el('div', { class: 'muted', style: 'font-size:13px; margin-top:6px;' },
              `Saved automatically at ${runState.savedAt}.`),
          ),
        ),

        r.pain?.painPresent && el('div', { class: 'studio-card pain-result-card' },
          el('div', { class: 'reveal-eyebrow' }, 'Pain reported'),
          el('h3', {}, movementPainMessage(r.pain)),
          el('p', { class: 'muted' }, movementPainGuidance(r.pain)),
        ),

        // A wrong tap on the pain question used to be final (Mike, Dec 1 2026).
        // The answer feeds the program, so it can be changed here. Not shown
        // when pain was reported with the Pain / Stop button mid-test.
        !runState.livePain && r.pain && el('div', {
          class: 'studio-card pain-change-row',
          style: 'display: flex; align-items: center; justify-content: space-between; gap: 12px;',
        },
          el('div', {},
            el('div', { class: 'reveal-eyebrow' }, 'Pain during this test'),
            el('div', { style: 'font-weight: 700;' }, r.pain.painPresent ? 'Pain reported' : 'None reported'),
          ),
          el('button', { class: 'btn secondary small', type: 'button', onClick: () => setPhase('pain') },
            'Change Pain Response'),
        ),

        // Compensations summary
        el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {},
              consumerFindings.length > 0
                ? 'Observed Movement Patterns'
                : evidenceInsufficient ? 'Evidence quality' : 'Form Check',
            ),
            el('div', { class: 'rule' }),
          ),
          consumerFindings.length > 0
            ? el('div', { class: 'studio-card' },
                el('p', { class: 'muted', style: 'font-size: 13px; margin: 0 0 12px;' },
                  'Seen in 2+ reps from at least one angle.'),
                el('div', { class: 'comp-grid' },
                  movementSummary.primary && el('div', { class: 'movement-primary' },
                    el('strong', {}, 'Primary observation'),
                    el('p', {}, movementSummary.primary.label),
                  ),
                  movementSummary.supporting.length > 0 && el('div', { class: 'movement-supporting' },
                    el('strong', {}, 'Supporting observations'),
                    ...movementSummary.supporting.map(f => el('span', { class: 'comp-tag' }, f.label)),
                  ),
                ),
              )
            : evidenceInsufficient
              ? el('div', { class: 'studio-card' },
                  el('p', { style: 'margin:0;font-weight:700;' }, 'Unable to assess reliably.'),
                  el('p', { class: 'muted', style: 'margin:6px 0 0;font-size:13px;' },
                    `Not enough usable evidence was captured in every required view. ${rerecordMessage} This result was not scored.`),
                )
              : seenOnce.length > 0
              ? el('div', { class: 'studio-card' },
                  el('p', { style: 'margin:0;font-weight:700;' }, 'Nothing repeated. Seen on one rep:'),
                  el('div', { class: 'angle-row-comps', style: 'margin-top:8px;' },
                    ...seenOnce.map(f => el('span', { class: 'comp-tag' }, `${f.label} (${f.where})`)),
                  ),
                )
              : el('div', { class: 'comp-empty' },
                el('div', { class: 'comp-empty-icon' }, '✓'),
                el('div', { class: 'comp-empty-body' },
                  el('div', { class: 'comp-empty-title' }, 'No clear compensation detected'),
                  el('div', { class: 'comp-empty-sub' }, NO_FINDING_MESSAGE),
                ),
              ),
        ),

        safeBuildMovementReplay(r),

        // Per-angle breakdown
        viewBreakdown.length > 0 && el('div', {},
          el('div', { class: 'studio-section-head' },
            el('h3', {}, 'By Angle'),
            el('div', { class: 'rule' }),
          ),
          el('div', { class: 'stack', style: 'gap: 10px;' },
            ...viewBreakdown,
          ),
        ),

        el('div', { class: 'studio-card' },
          el('p', { class: 'muted', style: 'font-size: 13px; margin: 0;' },
            'This screen reports visible movement patterns only. It does not diagnose their cause.'),
        ),

        // Result actions
        movementResultActions({
          onRedo: () => {
              runState.viewFrames   = hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankFrames()]))   : blankFrames();
              runState.viewAnalysis = hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, blankAnalysis()])) : blankAnalysis();
              runState.result = null;
              setPhase('setup');
          },
          onNext: saveAndNext,
          nextLabel: nextActionLabel(),
        }),
      ),
    );

    // Animate the score ring + count-up after mount
    if (Number.isFinite(r.score)) requestAnimationFrame(() => animateScoreReveal(r.score));
  }

  function tenPointRubricLine(r) {
    const band = tenPointBand(r.score);
    const lost = (r.criteria || []).filter(c => c.points < c.max);
    if (r.painReported) return `Pain reported — scored 0. Measured movement quality was ${fmtTen(r.measuredScore)}/10.`;
    if (r.asymmetry?.flagged && r.sideScores) return `${band} on the weaker side — L ${fmtTen(r.sideScores.left)} · R ${fmtTen(r.sideScores.right)}, a ${fmtTen(r.asymmetry.scoreDelta)}-point gap.`;
    if (!lost.length) return 'Every criterion was clean across your reps.';
    return `${band}: ${lost.length} of ${r.criteria.length} criteria lost points.`;
  }

  function buildCriteriaBreakdown(r) {
    const list = r.criteria || [];
    if (!list.length) return null;
    return el('div', { class: 'reveal-criteria' },
      ...list.map(c => {
        const pct = c.max ? Math.round((c.points / c.max) * 100) : 0;
        const lost = c.points < c.max;
        return el('div', { class: `reveal-criterion${lost ? ' lost' : ''}` },
          el('div', { class: 'reveal-criterion-head' },
            el('span', { class: 'reveal-criterion-name' }, c.label),
            el('span', { class: 'reveal-criterion-pts' }, `${fmtTen(c.points)}/${c.max}`),
          ),
          el('div', { class: 'reveal-criterion-bar' },
            el('div', { class: 'reveal-criterion-fill', style: `width:${pct}%` })),
          lost && c.reps && c.reps !== '0/0'
            ? el('div', { class: 'reveal-criterion-reps' }, `seen on ${c.reps} reps`)
            : null,
        );
      }),
    );
  }

  function buildScoreRing(score, max = isTenPoint(runState.result) ? 10 : 3) {
    if (!Number.isFinite(score)) {
      return el('div', { class: 'reveal-score' },
        el('div', { class: 'reveal-score-inner' },
          el('div', { class: 'reveal-score-num' }, '—'),
          el('div', { class: 'reveal-score-out' }, 'NOT SCORED'),
        ),
      );
    }
    const C = 2 * Math.PI * 50;
    const pct = Math.max(0, Math.min(max, score)) / max;
    const initialOffset = C; // start empty so we can animate to filled
    const finalOffset = C * (1 - pct);
    const ringSvg = `
      <svg viewBox="0 0 116 116" aria-hidden="true">
        <circle class="ring-track" cx="58" cy="58" r="50" fill="none" stroke-width="9"/>
        <circle class="ring-fill"  cx="58" cy="58" r="50" fill="none" stroke-width="9"
          stroke-dasharray="${C.toFixed(2)}"
          stroke-dashoffset="${initialOffset.toFixed(2)}"
          data-final-offset="${finalOffset.toFixed(2)}"/>
      </svg>`;
    return el('div', { class: 'reveal-score' },
      el('div', { html: ringSvg }),
      el('div', { class: 'reveal-score-inner' },
        el('div', { class: 'reveal-score-num', dataset: { target: String(score) } }, '0'),
        el('div', { class: 'reveal-score-out' }, `OUT OF ${max}`),
      ),
    );
  }

  function animateScoreReveal(targetScore) {
    const fillEl = viewEl.querySelector('.reveal-score .ring-fill');
    const numEl  = viewEl.querySelector('.reveal-score-num');
    if (fillEl) {
      const finalOffset = fillEl.getAttribute('data-final-offset');
      // next frame so transition kicks in
      requestAnimationFrame(() => { fillEl.style.strokeDashoffset = finalOffset; });
    }
    if (numEl && targetScore > 0) {
      const startT = performance.now();
      const dur    = 700;
      const step = (now) => {
        const t = Math.min(1, (now - startT) / dur);
        const eased = 1 - Math.pow(1 - t, 3);
        numEl.textContent = fmtTen(Math.round(targetScore * eased * 2) / 2);
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  }

  function headlineFor(r, tone) {
    if (r.painReported) return 'Pain Reported + Movement Result';
    if (r.evidenceQuality?.status === 'insufficient_evidence') return 'Unable to Assess';
    if (isTenPoint(r)) return tone === 'success' ? (r.score >= 9.5 ? 'Clean Movement' : 'Strong Movement') : tone === 'warn' ? 'Movement Findings' : 'Priority Movement';
    if (tone === 'success') return 'No Clear Finding';
    if (tone === 'warn')    return 'Movement Findings';
    return 'Limited Movement';
  }

  // ── Save ───────────────────────────────────────────────────────────────────

  async function persistRecord() {
    try {
      const current = store.getAssessment(assessmentId);
      if (!current) {
        runState.lastSaveError = `Assessment not found in storage (id: ${assessmentId.slice(0, 12)}…).`;
        console.warn('[test-runner] persistRecord: assessment not found', { assessmentId });
        return null;
      }
      if (!runState.result) {
        runState.lastSaveError = `No capture result to save (phase: ${runState.phase}).`;
        console.warn('[test-runner] persistRecord: runState.result is null', { testId, phase: runState.phase });
        return null;
      }

      if (isSecondary) {
        // Persist measurements and evidence only. Replay frames and camera clips
        // stay in memory for the immediate review screen and are not retained.
        const slimPeak = peak => peak && typeof peak === 'object' ? { t: peak.t } : peak;
        const slimSide = sideResult => {
          if (!sideResult || typeof sideResult !== 'object') return sideResult;
          return {
            ...sideResult,
            peakFrames: Array.isArray(sideResult.peakFrames)
              ? sideResult.peakFrames.map(slimPeak)
              : sideResult.peakFrames,
          };
        };
        const { viewTracks: _viewTracks, ...resultWithoutTracks } = runState.result;
        const record = {
          ...resultWithoutTracks,
          left: slimSide(resultWithoutTracks.left),
          right: slimSide(resultWithoutTracks.right),
          peakFrames: Object.fromEntries(SIDE_SEQUENCE.map(side => [
            side,
            Object.fromEntries(viewSequence.map(view => [
              view,
              (resultWithoutTracks.peakFrames?.[side]?.[view] || []).map(slimPeak),
            ])),
          ])),
          viewAnalysis: Object.fromEntries(SIDE_SEQUENCE.map(side => [
            side,
            Object.fromEntries(viewSequence.map(view => [
              view,
              slimSide(resultWithoutTracks.viewAnalysis?.[side]?.[view]),
            ])),
          ])),
        };
        const updated = store.updateAssessment(
          assessmentId,
          secondaryAssessmentResultPatch(current, test.resultKey, record),
        );
        if (!updated) {
          runState.lastSaveError = 'Storage write returned null.';
          return null;
        }
        runState.lastSaveError = null;
        runState.savedRecord = record;
        console.info('[test-runner] persistRecord: saved secondary assessment', {
          assessmentId, testId, status: record.status,
        });
        return record;
      }

      // viewTracks are huge (downsampled landmark arrays for every frame, every
      // view, every rep). They blow Mobile Safari's ~5MB localStorage cap fast.
      // Route them to IndexedDB and keep only a key reference in the inline
      // record. The labeler hydrates from IDB at mount time.
      const { viewTracks, ...rest } = runState.result;
      let viewTracksKey = runState.result.viewTracksKey || null;
      if (viewTracks && Object.keys(viewTracks).length) {
        viewTracksKey = `mvmt:${assessmentId}:${testId}`;
        try {
          await saveFrames(viewTracksKey, viewTracks);
        } catch (err) {
          console.warn('[test-runner] saveFrames(viewTracks) failed; saving without replay:', err);
          viewTracksKey = null;
        }
      }

      // Replay clips → IndexedDB (video-store); the record keeps key + timing.
      // Retention: one screen's worth of video per athlete — older
      // assessments' clips are dropped once this one is saved.
      await Promise.all(runState.clipFlushes).catch(() => {});
      let videoClips = rest.videoClips || null;
      const clipKeyPrefix = `mvmt:${athleteId}:${assessmentId}:${testId}:`;
      const leaves = rest.hasSides
        ? SIDE_SEQUENCE.flatMap(s => viewSequence.map(v => [s, v, runState.videoClips?.[s]?.[v]]))
        : viewSequence.map(v => [null, v, runState.videoClips?.[v]]);
      if (leaves.some(([, , c]) => c?.blob)) {
        videoClips = rest.hasSides ? Object.fromEntries(SIDE_SEQUENCE.map(s => [s, {}])) : {};
        for (const [side, view, clip] of leaves) {
          if (!clip?.blob) continue;
          const key = `${clipKeyPrefix}${side || '_'}:${view}`;
          try {
            await saveVideoBlob(key, clip.blob);
            const meta = { key, mime: clip.mime, offsetMs: clip.offsetMs, mirrored: !!clip.mirrored, bytes: clip.blob.size };
            if (side) videoClips[side][view] = meta; else videoClips[view] = meta;
          } catch (err) {
            console.warn('[test-runner] saveVideoBlob failed; replay video skipped for', view, err?.message || err);
          }
        }
        pruneVideos(`mvmt:${athleteId}:`, [`mvmt:${athleteId}:${assessmentId}:`]);
      }

      // Strip lm/wlm from peak frames before persisting. Downstream consumers
      // (pose-replay scrubber markers, labeler seeking) only read peak.t — the
      // landmark arrays exist solely so analyzers can derive repResults, which
      // already happened by now. Keeping them inline blows the localStorage cap.
      const slimPeak = (p) => (p && typeof p === 'object') ? { t: p.t } : p;
      const slimPeaksArr = (arr) => Array.isArray(arr) ? arr.map(slimPeak) : arr;
      const slimViewMap = (m) => {
        if (!m || typeof m !== 'object') return m;
        const out = {};
        for (const k of Object.keys(m)) out[k] = slimPeaksArr(m[k]);
        return out;
      };
      const slimTopPeaks = (root) => {
        if (!root || typeof root !== 'object') return root;
        if (!rest.hasSides) return slimViewMap(root);
        const out = {};
        for (const side of Object.keys(root)) out[side] = slimViewMap(root[side]);
        return out;
      };
      const slimAnalysisViews = (m) => {
        if (!m || typeof m !== 'object') return m;
        const out = {};
        for (const v of Object.keys(m)) {
          const va = m[v];
          out[v] = (va && typeof va === 'object' && Array.isArray(va.peakFrames))
            ? { ...va, peakFrames: va.peakFrames.map(slimPeak) }
            : va;
        }
        return out;
      };
      const slimViewAnalysis = (root) => {
        if (!root || typeof root !== 'object') return root;
        if (!rest.hasSides) return slimAnalysisViews(root);
        const out = {};
        for (const side of Object.keys(root)) out[side] = slimAnalysisViews(root[side]);
        return out;
      };

      const record = {
        ...rest,
        peakFrames: slimTopPeaks(rest.peakFrames),
        viewAnalysis: slimViewAnalysis(rest.viewAnalysis),
        viewTracksKey,
        videoClips,
      };

      const updated = store.updateAssessment(assessmentId, {
        movementScreen: { ...current.movementScreen, [testId]: record },
      });
      if (!updated) {
        runState.lastSaveError = `Storage write returned null.`;
        return null;
      }
      runState.lastSaveError = null;
      // Keep the in-memory result pointing at the slim record so re-saves are idempotent.
      runState.result = record;
      console.info('[test-runner] persistRecord: saved', { assessmentId, testId, score: record.score, viewTracksKey });
      return record;
    } catch (err) {
      runState.lastSaveError = isQuotaError(err)
        ? 'The app ran out of storage space on this phone, so this test was not saved. Tap Next to try again.'
        : `Save threw: ${err.message}`;
      console.error('[test-runner] persistRecord failed:', err);
      return null;
    }
  }

  function showSaveError(message) {
    const toast = el('div', {
      style: 'position:fixed; left:50%; bottom:24px; transform:translateX(-50%); background:#b00020; color:#fff; padding:12px 18px; border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,0.3); z-index:9999; max-width:90vw; font-size:13px; text-align:center;',
    }, `Save failed: ${message}`);
    document.body.append(toast);
    setTimeout(() => toast.remove(), 6000);
  }

  function nextResultHref(advanceActiveFlow = false) {
    if (isSecondary) {
      // Launched from a finished screen's follow-up card: go back to it.
      const current = store.getAssessment(assessmentId);
      const fromScreen = Object.values(current?.movementScreen || {}).some(r => r && r.score != null);
      return fromScreen ? `#/athletes/${athleteId}/assessments/${assessmentId}/summary` : '#/assessments';
    }
    return nextAssessmentResultHref({
      athleteId, assessmentId, currentTestId: testId,
      assessment: store.getAssessment(assessmentId),
      queue: buildFullQueue(includePowerFor(store.getAthlete(athleteId))), isComplete: assessmentFlowItemComplete, advanceActiveFlow,
    });
  }

  function nextActionLabel() {
    if (isSecondary) return nextResultHref().endsWith('/summary') ? 'Back to Movement Profile' : 'Back to Assessments';
    return nextResultHref().endsWith('/summary') ? 'View Movement Profile' : 'Next';
  }

  async function saveAndNext() {
    const saved = await persistRecord();
    if (!saved) {
      showSaveError(runState.lastSaveError || 'Unknown error');
      return;
    }
    go(nextResultHref(true).replace(/^#/, ''));
  }

  render();
  return cleanup;
}

function cameraIconSvg() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h3l2-2h8l2 2h3v12H3z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
}
function audioOnIconSvg() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M16 9c1.5 1 1.5 5 0 6"/><path d="M19 6c3 2 3 10 0 12"/></svg>`;
}
function audioOffIconSvg() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M22 9l-5 6"/><path d="M17 9l5 6"/></svg>`;
}
