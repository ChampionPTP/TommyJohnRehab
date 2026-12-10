// Hamstring 90-90 (supine active knee extension) analyzer for the shared
// movement-capture runner. Same shape as the ankle dorsiflexion pilot:
// a live rep detector primed from the verified start position, then a
// stricter end-range measurement from the saved landmarks.
//
// Outcome: knee extension deficit (degrees short of a straight knee) with
// the hip held at 90°. A hip that drifts from 90° or a non-tested leg that
// lifts is flagged on the rep (angle still shown), never silently accepted.

import { L, round, visible } from '../pose/geometry.js';
import {
  HAMSTRING_9090_SIDES, HIP_TOLERANCE_DEG, OTHER_HIP_MAX_FLEX_DEG, OTHER_KNEE_MIN_DEG,
  legPoints, measureHamstring9090Frame, otherSide,
  summarizeHamstring9090Sides, trunkFromHorizontalDeg, usablePoint,
} from '../movement/hamstring-90-90-measurement.js';

const TARGET_REPS = 3;
// Start position (90/90): thigh vertical, knee bent, lying flat.
const START_HIP_MIN_DEG = 65;
const START_HIP_MAX_DEG = 115;
const START_KNEE_MAX_DEG = 125;
const START_TRUNK_MAX_FROM_HORIZONTAL_DEG = 35;
const START_OTHER_KNEE_MIN_DEG = 135;
// In a true side view the two hips (and two shoulders) nearly overlap in the
// image. Separation beyond this fraction of trunk length = camera not square.
const MAX_SIDE_VIEW_SEPARATION = 0.4;
const MIN_THIGH_IN_FRAME = 0.06;
// Whole body in frame before the test starts. With the head or feet cut
// off, the pose model tracked the legs poorly and rep angles were noisier
// (Nov 14, 2026 phone tests: rep spread 6–7.5° cut off vs 2–3.5° in frame).
const FRAME_EDGE = 0.03;
const HEAD_VISIBLE = 0.4;
// Room above the hip for the straightened leg (fraction of leg length).
const HEADROOM_LEG_FRACTION = 1.0;

function insideFrame(p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y)
    && p.x >= FRAME_EDGE && p.x <= 1 - FRAME_EDGE && p.y >= FRAME_EDGE && p.y <= 1 - FRAME_EDGE;
}

/** Null when head and both feet are in frame, else a reason code. */
export function wholeBodyFramingIssue(landmarks) {
  const head = [L.NOSE, L.LEFT_EAR, L.RIGHT_EAR].map(i => landmarks?.[i]);
  if (!head.some(p => visible(p, HEAD_VISIBLE) && insideFrame(p))) return 'head_out_of_frame';
  // The far ankle is often dim in a side view, so judge it by position only.
  if (![L.LEFT_ANKLE, L.RIGHT_ANKLE].every(i => insideFrame(landmarks?.[i]))) return 'feet_out_of_frame';
  return null;
}

// Rep detector (knee angle, degrees).
const REP_VISIBILITY = 0.3;
const DETECTOR_BASELINE_FRAMES = 4;
const DETECTOR_BASELINE_SPREAD_DEG = 4;
const DETECTOR_MIN_ADVANCE_DEG = 12;
const DETECTOR_MIN_PEAK_DEG = 15;
// Return to start: back within the larger of 10° or 20% of that rep's
// excursion. A rep is not counted on the way down.
const DETECTOR_RETURN_MIN_DEG = 10;
const DETECTOR_RETURN_FRACTION = 0.2;
const DETECTOR_MIN_ACTIVE_FRAMES = 2;
const DETECTOR_SMOOTHING = 0.45;
// The pelvis barely moves in this test. A big hip shift means the athlete is
// getting up, rolling or repositioning: relearn the start.
const MAX_REP_HIP_SHIFT = 0.08;

// Measurement.
const PEAK_SMOOTHING = 0.4;
const SPIKE_DEG = 6;
const PEAK_WINDOW_MS = 300;
const PEAK_BAND_DEG = 3;
const FLAG_FRAMES = 2;
const MIN_REP_DURATION_MS = 300;
const MIN_REP_GAP_MS = 500;
const MIN_ASSESSABLE_REPS = 2;
// Other-leg check. A real lift is steady across the end-range window; a
// mistracked far leg jumps around. Needs enough tracked frames, and a far
// leg whose angles swing more than this within the window is "unreliable"
// (no flag either way) instead of "lifted".
const OTHER_LEG_MIN_TRACKED_FRAMES = 3;
const OTHER_LEG_MIN_TRACKED_FRACTION = 0.5;
const OTHER_LEG_MAX_JITTER_DEG = 25;

/**
 * Other-leg verdict for one rep from every valid frame around its peak:
 * { check: 'tracked' | 'unreliable' | 'not_tracked', lifted }.
 */
function otherLegVerdict(samples) {
  const tracked = samples.filter(s => s.m.otherLegTracked);
  if (tracked.length < OTHER_LEG_MIN_TRACKED_FRAMES
      || tracked.length < OTHER_LEG_MIN_TRACKED_FRACTION * samples.length) {
    return { check: tracked.length ? 'unreliable' : 'not_tracked', lifted: false };
  }
  const hips = tracked.map(s => s.m.otherHipFlexionDeg).filter(Number.isFinite);
  const knees = tracked.map(s => s.m.otherKneeAngleDeg).filter(Number.isFinite);
  const range = v => v.length ? Math.max(...v) - Math.min(...v) : 0;
  if (range(hips) > OTHER_LEG_MAX_JITTER_DEG || range(knees) > OTHER_LEG_MAX_JITTER_DEG) {
    return { check: 'unreliable', lifted: false };
  }
  const lifted = (hips.length > 0 && median(hips) > OTHER_HIP_MAX_FLEX_DEG)
    || (knees.length > 0 && median(knees) < OTHER_KNEE_MIN_DEG);
  return { check: 'tracked', lifted };
}

function validSide(side) { return HAMSTRING_9090_SIDES.includes(side); }
function aspectOf(v) { return Number.isFinite(v) && v >= 0.3 && v <= 3 ? v : 1; }
function sideLabel(side) { return side === 'right' ? 'right' : 'left'; }
function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function messageForReason(reason, side) {
  const leg = sideLabel(side);
  switch (reason) {
    case 'required_leg_landmarks_not_visible':
      return `Keep your ${leg} hip, knee and ankle in view of the camera.`;
    case 'trunk_not_visible':
      return `Keep your ${leg} shoulder in view so the camera can see your hip angle.`;
    case 'leg_too_small_in_frame':
      return 'Move the phone closer so your leg fills more of the frame.';
    default:
      return 'Reposition the phone so your whole side is clear, shoulder to foot.';
  }
}

/** Side-view check that works lying down: hips/shoulders overlap in 2D. */
export function sideViewSeparation(landmarks, videoAspect = 1) {
  const aspect = aspectOf(videoAspect);
  const lh = landmarks?.[L.LEFT_HIP], rh = landmarks?.[L.RIGHT_HIP];
  const ls = landmarks?.[L.LEFT_SHOULDER], rs = landmarks?.[L.RIGHT_SHOULDER];
  if (![lh, rh, ls, rs].every(p => visible(p, 0.2) && Number.isFinite(p?.x) && Number.isFinite(p?.y))) return null;
  const midHip = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };
  const midSh = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const trunk = Math.hypot((midSh.x - midHip.x) * aspect, midSh.y - midHip.y);
  if (trunk < 0.05) return null;
  const sep = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y) / trunk;
  return Math.max(sep(lh, rh), sep(ls, rs));
}

/** Framing gate: tested shoulder, hip, knee and ankle in frame and big enough. */
export function getCaptureFramingGuidance(landmarks, { side = 'left', videoAspect = 1, mirrored = false } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right leg to test.' };
  const aspect = aspectOf(videoAspect);
  const p = legPoints(landmarks, side);
  if (!landmarks || ![p.hip, p.knee, p.ankle].every(pt => usablePoint(pt))) {
    return {
      ok: false, reasonCode: 'required_leg_landmarks_not_visible',
      msg: `Lie on your back with your ${sideLabel(side)} side to the camera. Keep your ${sideLabel(side)} hip, knee and ankle in view.`,
    };
  }
  const measured = measureHamstring9090Frame(landmarks, side, aspect);
  if (!measured.valid) {
    return { ok: false, reasonCode: measured.reason, msg: messageForReason(measured.reason, side) };
  }
  const cx = (p.hip.x + p.knee.x) / 2;
  if (cx > 0.85) return { ok: false, reasonCode: 'tested_leg_not_centered', msg: mirrored ? 'Move the phone so your hip sits nearer the middle of the screen (move right).' : 'Move the phone so your hip sits nearer the middle of the screen (move left).' };
  if (cx < 0.15) return { ok: false, reasonCode: 'tested_leg_not_centered', msg: mirrored ? 'Move the phone so your hip sits nearer the middle of the screen (move left).' : 'Move the phone so your hip sits nearer the middle of the screen (move right).' };
  const thigh = Math.hypot((p.knee.x - p.hip.x) * aspect, p.knee.y - p.hip.y);
  if (thigh < MIN_THIGH_IN_FRAME) {
    return { ok: false, reasonCode: 'leg_too_small_in_frame', msg: 'Move the phone closer so your leg fills more of the frame.' };
  }
  const bodyIssue = wholeBodyFramingIssue(landmarks);
  if (bodyIssue) {
    return {
      ok: false, reasonCode: bodyIssue,
      msg: bodyIssue === 'head_out_of_frame'
        ? 'Your head is out of frame. Move the phone back until your whole body shows, head to feet.'
        : 'Your feet are out of frame. Move the phone back until your whole body shows, head to feet.',
    };
  }
  // The straightened leg reaches about one leg length above the hip.
  const shin = Math.hypot((p.ankle.x - p.knee.x) * aspect, p.ankle.y - p.knee.y);
  if (p.hip.y - HEADROOM_LEG_FRACTION * (thigh + shin) < FRAME_EDGE) {
    return { ok: false, reasonCode: 'no_room_above_leg', msg: 'Tilt the phone up or move it back so there is room above your knee for your foot.' };
  }
  return { ok: true, msg: null };
}

/** Orientation gate: camera square to the athlete's side. */
export function getCaptureOrientationGuidance(landmarks, { side = 'left', videoAspect = 1 } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right leg to test.' };
  const separation = sideViewSeparation(landmarks, videoAspect);
  // Far-side hip/shoulder often untracked lying down: no reading is not a
  // failure. Only a clear rotation blocks.
  if (Number.isFinite(separation) && separation > MAX_SIDE_VIEW_SEPARATION) {
    const msg = `Turn the phone so it films your ${sideLabel(side)} side straight on, not from your head or feet.`;
    return { ok: false, reasonCode: 'side_view_not_confirmed', msg, audio: null };
  }
  return { ok: true, msg: null };
}

/**
 * Start position for the runner: lying on the back, tested hip ~90°, knee
 * bent, other leg straight (when it can be seen). Capture never starts while
 * the athlete is sitting, standing or still getting into position.
 */
export function isStartPositionReady(landmarks, side, { videoAspect = 1 } = {}) {
  if (!validSide(side) || !landmarks) return false;
  const aspect = aspectOf(videoAspect);
  const m = measureHamstring9090Frame(landmarks, side, aspect);
  if (!m.valid) return false;
  const trunk = trunkFromHorizontalDeg(landmarks, side, aspect);
  if (!Number.isFinite(trunk) || trunk > START_TRUNK_MAX_FROM_HORIZONTAL_DEG) return false;
  if (m.hipFlexionDeg < START_HIP_MIN_DEG || m.hipFlexionDeg > START_HIP_MAX_DEG) return false;
  if (m.kneeAngleDeg > START_KNEE_MAX_DEG) return false;
  if (Number.isFinite(m.otherKneeAngleDeg) && m.otherKneeAngleDeg < START_OTHER_KNEE_MIN_DEG) return false;
  return true;
}

/** Live metric: knee angle (180° = straight). */
export function createMetricFn({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = aspectOf(videoAspect);
  return landmarks => {
    if (!validSide(side)) return null;
    const m = measureHamstring9090Frame(landmarks, side, aspect);
    return m.valid ? m.kneeAngleDeg : null;
  };
}

export function formatLiveMetric(kneeAngleDeg) {
  return `Knee ${Math.max(0, 180 - kneeAngleDeg).toFixed(0)}° from straight`;
}

function kneePoseForRep(landmarks, side, aspect) {
  const p = legPoints(landmarks, side);
  if (!p || ![p.hip, p.knee, p.ankle].every(pt => usablePoint(pt, REP_VISIBILITY))) return null;
  const thigh = Math.hypot((p.knee.x - p.hip.x) * aspect, p.knee.y - p.hip.y);
  const shin = Math.hypot((p.ankle.x - p.knee.x) * aspect, p.ankle.y - p.knee.y);
  if (thigh < 0.04 || shin < 0.04) return null;
  const v1x = (p.hip.x - p.knee.x) * aspect, v1y = p.hip.y - p.knee.y;
  const v2x = (p.ankle.x - p.knee.x) * aspect, v2y = p.ankle.y - p.knee.y;
  const cos = (v1x * v2x + v1y * v2y) / (thigh * shin);
  const angle = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  return { angle, hipX: p.hip.x, hipY: p.hip.y };
}

/**
 * Knee-straighten-and-return state machine (live and replay). Counts a rep
 * only after a clear extension AND a return close to the start angle.
 */
export function createRepDetector({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = aspectOf(videoAspect);
  let samples = [];
  let baseline = null, baseHipX = null, baseHipY = null;
  let ema = 0, state = 'idle', activeFrames = 0, count = 0;
  let activeStartT = null, peak = null, peakExcursion = -Infinity;
  const completedReps = [];
  let examinedFrames = 0, lostShankFrames = 0, postureResets = 0, forwardStarts = 0;

  const relearn = () => {
    samples = []; baseline = null; baseHipX = null; baseHipY = null;
    ema = 0; state = 'idle'; activeFrames = 0; activeStartT = null; peak = null; peakExcursion = -Infinity;
  };

  return {
    tick(landmarks, _wlm = null, frame = null) {
      if (count >= TARGET_REPS) return count;
      examinedFrames++;
      const pose = kneePoseForRep(landmarks, side, aspect);
      if (!pose) { lostShankFrames++; return count; }
      if (!Number.isFinite(baseline)) {
        samples.push(pose);
        if (samples.length >= DETECTOR_BASELINE_FRAMES) {
          const spread = k => Math.max(...samples.map(s => s[k])) - Math.min(...samples.map(s => s[k]));
          if (spread('angle') <= DETECTOR_BASELINE_SPREAD_DEG && spread('hipX') <= 0.025 && spread('hipY') <= 0.025) {
            baseline = median(samples.map(s => s.angle));
            baseHipX = median(samples.map(s => s.hipX));
            baseHipY = median(samples.map(s => s.hipY));
            samples = [];
          } else {
            samples.shift();
          }
        }
        return count;
      }
      if (Math.abs(pose.hipX - baseHipX) > MAX_REP_HIP_SHIFT || Math.abs(pose.hipY - baseHipY) > MAX_REP_HIP_SHIFT) {
        postureResets++;
        relearn();
        return count;
      }
      const excursion = pose.angle - baseline;
      ema = DETECTOR_SMOOTHING * excursion + (1 - DETECTOR_SMOOTHING) * ema;
      if (state === 'idle') {
        if (ema >= DETECTOR_MIN_ADVANCE_DEG) {
          state = 'active'; forwardStarts++; activeFrames = 1;
          activeStartT = Number.isFinite(frame?.t) ? frame.t : null;
          peak = frame; peakExcursion = excursion;
        }
      } else {
        if (ema >= DETECTOR_MIN_ADVANCE_DEG) activeFrames++;
        if (excursion > peakExcursion) { peakExcursion = excursion; peak = frame; }
        const returnBand = Math.max(DETECTOR_RETURN_MIN_DEG, DETECTOR_RETURN_FRACTION * peakExcursion);
        if (ema <= returnBand) {
          if (activeFrames >= DETECTOR_MIN_ACTIVE_FRAMES && peakExcursion >= DETECTOR_MIN_PEAK_DEG) {
            count++;
            if (peak) completedReps.push({
              peakFrame: peak,
              durationMs: Number.isFinite(frame?.t) && activeStartT !== null ? frame.t - activeStartT : null,
              baselineKneeAngleDeg: round(baseline, 1),
              peakExcursionDeg: round(peakExcursion, 1),
            });
          }
          state = 'idle'; activeFrames = 0; activeStartT = null; peak = null; peakExcursion = -Infinity;
        }
      }
      return count;
    },
    get count() { return count; },
    get ready() { return Number.isFinite(baseline); },
    get completedReps() { return completedReps; },
    get baselineKneeAngleDeg() { return baseline; },
    get diagnostics() {
      return { examinedFrames, lostShankFrames, postureResets, forwardStarts, awaitingReturn: state === 'active' };
    },
    reset() {
      relearn(); count = 0; completedReps.length = 0;
      examinedFrames = 0; lostShankFrames = 0; postureResets = 0; forwardStarts = 0;
    },
  };
}

function smoothForwardBackward(values, alpha = PEAK_SMOOTHING) {
  if (values.length < 3) return [...values];
  const fwd = []; let e = null;
  for (const v of values) { e = e === null ? v : alpha * v + (1 - alpha) * e; fwd.push(e); }
  const out = new Array(values.length); e = null;
  for (let i = fwd.length - 1; i >= 0; i--) { e = e === null ? fwd[i] : alpha * fwd[i] + (1 - alpha) * e; out[i] = e; }
  return out;
}

function runRepTracker(frames, side, aspect, primeFrames = []) {
  const tracker = createRepDetector({ side, videoAspect: aspect });
  for (const lm of Array.isArray(primeFrames) ? primeFrames : []) if (lm?.length >= 33) tracker.tick(lm);
  for (const f of Array.isArray(frames) ? frames : []) if (f?.lm?.length >= 33) tracker.tick(f.lm, f.wlm, f);
  return tracker;
}

/** Evidence-only frame counts for the results screen. */
export function summarizeCaptureFrameQuality(frames, { side, videoAspect = 1 } = {}) {
  const samples = Array.isArray(frames) ? frames : [];
  if (!validSide(side)) return { sampledFrames: samples.length, validFrames: 0, rejectedReasons: {}, mostCommonRejection: null };
  const aspect = aspectOf(videoAspect);
  const rejectedReasons = {};
  let validFrames = 0;
  for (const f of samples) {
    const m = f?.lm ? measureHamstring9090Frame(f.lm, side, aspect) : { valid: false, reason: 'no_landmarks' };
    if (m.valid) validFrames++;
    else rejectedReasons[m.reason] = (rejectedReasons[m.reason] || 0) + 1;
  }
  const sorted = Object.entries(rejectedReasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { sampledFrames: samples.length, validFrames, rejectedReasons, mostCommonRejection: sorted[0]?.[0] || null };
}

/** End range of one rep: median of the straightest frames near the peak. */
function measurePeak(frames, rep, side, aspect) {
  const peakT = rep.peakFrame.t;
  const candidates = (Array.isArray(frames) ? frames : [])
    .filter(f => f?.lm?.length >= 33 && Number.isFinite(f.t) && Math.abs(f.t - peakT) <= PEAK_WINDOW_MS)
    .sort((a, b) => a.t - b.t)
    .map(f => ({ frame: f, m: measureHamstring9090Frame(f.lm, side, aspect) }))
    .filter(s => s.m.valid);
  if (!candidates.length) return null;
  const raw = candidates.map(s => s.m.kneeAngleDeg);
  const smoothed = smoothForwardBackward(raw);
  const steady = candidates.map((s, i) => ({ ...s, angle: raw[i], spike: Math.abs(raw[i] - smoothed[i]) > SPIKE_DEG }));
  const pool = steady.some(s => !s.spike) ? steady.filter(s => !s.spike) : steady;
  const top = Math.max(...pool.map(s => s.angle));
  const near = pool.filter(s => s.angle >= top - PEAK_BAND_DEG);
  const kneeAngle = median(near.map(s => s.angle));
  const hips = near.map(s => s.m.hipFlexionDeg).filter(Number.isFinite);
  const otherLeg = otherLegVerdict(candidates);
  return {
    kneeAngleDeg: round(kneeAngle, 1),
    kneeExtensionDeficitDeg: round(Math.max(0, 180 - kneeAngle), 1),
    hipFlexionDeg: hips.length ? round(median(hips), 1) : null,
    hipOffTarget: near.filter(s => s.m.hipOffTarget).length >= Math.min(FLAG_FRAMES, near.length),
    otherLegCheck: otherLeg.check,
    otherLegLiftSuspected: otherLeg.lifted,
    startKneeAngleDeg: rep.baselineKneeAngleDeg ?? null,
    peakTimeMs: peakT,
  };
}

function insufficientResult({ side, attemptedRepCount, reason, notes, repCount = 0, usableRepCount = 0, peakFrames = [] }) {
  return {
    status: 'insufficient_evidence', side, measurement: null,
    repCount, measurableRepCount: usableRepCount, attemptedRepCount,
    compensations: [], metrics: {}, peakFrames, repResults: [], notes,
    evidenceQuality: {
      status: 'insufficient_evidence', usableRepCount, attemptedRepCount, reasons: [reason],
      limitations: ['Camera yaw (not filming square to the side) changes a 2D knee angle.'],
    },
    hamstring: { status: 'insufficient_evidence', side, reason, measurement: null,
      evidence: { side, attemptedRepCount, detectedRepCount: repCount } },
  };
}

/** Analyze three straighten-and-return reps filmed from the side. */
export function analyzeView(frames, view, opts = {}) {
  const side = opts.side;
  const attemptedRepCount = Number.isFinite(opts.attemptedRepCount) ? opts.attemptedRepCount : TARGET_REPS;
  if (view !== 'side' || !validSide(side)) {
    return insufficientResult({
      side, attemptedRepCount, reason: view !== 'side' ? 'side_view_required' : 'invalid_side',
      notes: view !== 'side' ? 'The hamstring 90-90 test requires a side view.' : 'Choose a left or right test side.',
    });
  }
  const aspect = aspectOf(opts.videoAspect);
  const completed = runRepTracker(frames, side, aspect, opts.primeFrames).completedReps;
  const peakFrames = completed.map(r => r.peakFrame);

  let prevT = -Infinity;
  const reps = completed.map((rep, index) => {
    const at = rep.peakFrame?.t;
    if (!Number.isFinite(rep.durationMs) || rep.durationMs < MIN_REP_DURATION_MS
        || !Number.isFinite(at) || at - prevT < MIN_REP_GAP_MS) return null;
    const m = measurePeak(frames, rep, side, aspect);
    if (!m) return null;
    prevT = at;
    return { ...m, index };
  }).filter(Boolean);

  if (reps.length < MIN_ASSESSABLE_REPS) {
    return insufficientResult({
      side, attemptedRepCount, reason: 'not_enough_valid_peak_measurements',
      notes: `${peakFrames.length} complete reps detected, but only ${reps.length} had a clear hip, knee and ankle at the straightest point. Keep your whole side in view and redo this side.`,
      repCount: peakFrames.length, usableRepCount: reps.length, peakFrames,
    });
  }

  const deficits = reps.map(r => r.kneeExtensionDeficitDeg);
  const hips = reps.map(r => r.hipFlexionDeg).filter(Number.isFinite);
  const hipOffTargetRepCount = reps.filter(r => r.hipOffTarget).length;
  const detectedLiftRepCount = reps.filter(r => r.otherLegLiftSuspected).length;
  // The runner asks the athlete only when the camera saw a lift. If they say
  // the leg stayed down, every rep counts and the flag is cleared.
  const liftDenied = opts.trailLegLiftDenied === true && detectedLiftRepCount > 0;
  const otherLegLiftedRepCount = liftDenied ? 0 : detectedLiftRepCount;
  // "tracked" only when every measured rep had a steady view of the far leg.
  const otherLegCheck = liftDenied ? 'athlete_confirmed_flat'
    : reps.every(r => r.otherLegCheck === 'tracked') ? 'tracked'
    : reps.some(r => r.otherLegCheck !== 'not_tracked') ? 'unreliable' : 'not_tracked';
  const measurement = {
    kneeExtensionDeficitDeg: round(median(deficits), 1),
    bestKneeExtensionDeficitDeg: round(Math.min(...deficits), 1),
    repDeficitsDeg: deficits,
    repeatabilitySpreadDeg: round(Math.max(...deficits) - Math.min(...deficits), 1),
    kneeAngleDeg: round(median(reps.map(r => r.kneeAngleDeg)), 1),
    hipFlexionDeg: hips.length ? round(median(hips), 1) : null,
    repHipFlexionDeg: reps.map(r => r.hipFlexionDeg),
    unit: 'degrees',
    method: 'three_rep_2d_supine_active_knee_extension_90_90',
    interpretation: 'Camera estimate of how far short of a straight knee the leg stops with the hip at 90°. 0° = fully straight.',
    geometryVersion: 1,
  };
  const evidence = {
    side, videoAspect: aspect, attemptedRepCount,
    detectedRepCount: peakFrames.length, usableRepCount: reps.length,
    hipOffTargetRepCount, hipToleranceDeg: HIP_TOLERANCE_DEG,
    otherLegLiftedRepCount,
    cameraDetectedOtherLegLiftRepCount: detectedLiftRepCount,
    otherLegCheck,
    cameraOrientation: 'guided_side_view',
  };
  const flags = [
    hipOffTargetRepCount ? `Hip moved away from 90° on ${hipOffTargetRepCount} rep(s)` : null,
    otherLegLiftedRepCount ? `Other leg lifted or bent on ${otherLegLiftedRepCount} rep(s)` : null,
  ].filter(Boolean);
  return {
    status: 'provisional_measurement', side, measurement,
    repCount: peakFrames.length, measurableRepCount: reps.length, attemptedRepCount,
    compensations: [],
    metrics: {
      kneeExtensionDeficitDeg: measurement.kneeExtensionDeficitDeg,
      bestKneeExtensionDeficitDeg: measurement.bestKneeExtensionDeficitDeg,
      repDeficitsDeg: deficits,
      repeatabilitySpreadDeg: measurement.repeatabilitySpreadDeg,
      hipFlexionDeg: measurement.hipFlexionDeg,
    },
    peakFrames,
    repResults: reps.map(r => ({ compensations: [], metrics: {
      kneeExtensionDeficitDeg: r.kneeExtensionDeficitDeg, hipFlexionDeg: r.hipFlexionDeg,
    } })),
    notes: `${peakFrames.length} complete reps detected; ${reps.length} measured.${flags.length ? ` ${flags.join('; ')}: angle shown, check the replay.` : ''} No clinical classification applied.`,
    evidenceQuality: {
      status: 'assessable', usableRepCount: reps.length, attemptedRepCount,
      usableIndices: reps.map(r => r.index), reasons: [],
      limitations: [
        'MediaPipe landmarks are model estimates, not anatomical markers.',
        'Knee and hip angles are 2D projections; filming off-square distorts them.',
        'Hip angle uses the shoulder–hip line as the trunk; it cannot see pelvic tilt.',
      ],
      hamstringEvidence: evidence,
    },
    hamstring: { status: 'provisional_measurement', side, measurement, evidence },
  };
}

export function findRepPeaks(frames, opts = {}) {
  if (!validSide(opts.side)) return [];
  return runRepTracker(frames, opts.side, aspectOf(opts.videoAspect), opts.primeFrames).completedReps.map(r => r.peakFrame);
}

/** Bilateral, descriptive result; never a movement score. */
export function consolidateViews(viewResults) {
  const flat = (Array.isArray(viewResults) ? viewResults.flat(Infinity) : []).filter(Boolean);
  const captureFor = side => {
    const matches = flat.filter(r => r.side === side && r.hamstring);
    return matches.find(r => r.hamstring.status === 'provisional_measurement')?.hamstring || matches[0]?.hamstring || null;
  };
  const left = captureFor('left');
  const right = captureFor('right');
  const summary = summarizeHamstring9090Sides(left, right);
  const validSides = [left, right].filter(r => r?.status === 'provisional_measurement').length;
  const complete = summary.status === 'provisional_bilateral';
  const reasons = complete ? [] : [
    left?.reason || (!left ? 'left_capture_missing' : null),
    right?.reason || (!right ? 'right_capture_missing' : null),
  ].filter(Boolean);
  return {
    ...summary,
    // Segment-to-segment angles don't depend on phone tilt, so the side
    // difference is reportable whenever both sides were measured.
    differenceReportable: complete,
    metrics: complete ? {
      leftKneeExtensionDeficitDeg: left.measurement.kneeExtensionDeficitDeg,
      rightKneeExtensionDeficitDeg: right.measurement.kneeExtensionDeficitDeg,
      differenceDeg: summary.differenceDeg,
    } : {},
    compensations: [],
    assessableViewCount: validSides,
    requiredViewCount: 2,
    insufficientViewCount: 2 - validSides,
    reasons,
    evidenceQuality: {
      status: complete ? 'assessable' : 'insufficient_evidence',
      assessableViewCount: validSides, requiredViewCount: 2, insufficientViewCount: 2 - validSides, reasons,
      limitations: [
        'Both sides require the same camera placement and test setup.',
        'No normative restriction threshold or diagnosis is applied.',
      ],
    },
  };
}

export { otherSide };
