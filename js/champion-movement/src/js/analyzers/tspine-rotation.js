// T-spine rotation (quadruped, lumbar-locked, hand on the temple) analyzer
// for the shared movement-capture runner. Same shape as the ankle
// dorsiflexion and hamstring 90-90 pilots: a live rep detector primed from
// the verified start position, then a stricter end-range measurement from
// the saved landmarks.
//
// Outcome: shoulder line angle from true horizontal at end range, filmed
// from the head end. Only the shoulders are measured; the elbow and wrist
// are never read. Hips lifting off the heels (lumbar lock lost) or shifting
// sideways are flagged on the rep (angle still shown), never silently
// accepted.

import { L, round, visible } from '../pose/geometry.js';
import { LEVEL_TOLERANCE_DEG } from '../pose/device-level.js';
import {
  TSPINE_ROTATION_SIDES, aspectOf, measureTspineRotationFrame, otherSide,
  shoulderPoints, summarizeTspineRotationSides, usablePoint,
} from '../movement/tspine-rotation-measurement.js';

const TARGET_REPS = 3;

// Framing.
const FRAME_EDGE = 0.03;
const HEAD_VISIBLE = 0.4;
const MIN_SHOULDER_WIDTH_FRAMING = 0.1;
const MAX_SHOULDER_WIDTH_FRAMING = 0.6;
// Room above the shoulders for the tested shoulder to rise (fraction of
// shoulder width; about 0.9 at 60° of rotation).
const HEADROOM_SHOULDER_FRACTION = 1.0;
// Head end: the nose sits between the shoulders. Allowed overhang outside
// them, as a fraction of shoulder width.
const NOSE_OVERHANG_FRACTION = 0.2;

// Start position: all fours, sat back, shoulders level.
const START_VISIBILITY = 0.3;
const START_MAX_SHOULDER_TILT_DEG = 20;
// Telling all fours from standing or tall kneeling. Filmed from the head
// end, the hips, knees and feet are behind the shoulders, so they sit close
// under them in the picture. Upright, they are far below. Only clearly seen
// points count. (Head height is not used: a head lifted to look at the
// phone looks like standing.)
const UPRIGHT_VISIBLE = 0.5;
const UPRIGHT_LEG_BELOW_SHOULDERS = 1.9;   // × shoulder width (standing knees: about 2.4)
const UPRIGHT_HIP_BELOW_SHOULDERS = 1.15;  // × shoulder width (standing hips: about 1.3)

// Rep detector (shoulder line tilt from the held start, degrees).
const REP_VISIBILITY = 0.3;
const DETECTOR_BASELINE_FRAMES = 4;
const DETECTOR_BASELINE_SPREAD_DEG = 5;
const DETECTOR_MIN_ADVANCE_DEG = 12;
const DETECTOR_MIN_PEAK_DEG = 20;
// Return to start: back within the larger of 10° or 20% of that rep's
// rotation. A rep is not counted on the way back down.
const DETECTOR_RETURN_MIN_DEG = 10;
const DETECTOR_RETURN_FRACTION = 0.2;
const DETECTOR_MIN_ACTIVE_FRAMES = 2;
const DETECTOR_SMOOTHING = 0.45;
// With the arm folded the pose model can misplace a shoulder for a frame or
// two (the v1 phone test showed 3 "position resets" in one set). A frame
// whose shoulders jump or shrink this much is skipped as a glitch. Only when
// that keeps up for RESET_PERSIST_FRAMES in a row (about half a second) has
// the athlete really moved, and the start is relearned.
const MAX_REP_SHOULDER_SHIFT = 1.2;   // × start shoulder width
const MIN_REP_WIDTH_RATIO = 0.4;
const RESET_PERSIST_FRAMES = 6;
// One-frame jumps in the tilt larger than this are skipped the same way.
const MAX_TILT_JUMP_DEG = 35;

// Measurement.
const PEAK_SMOOTHING = 0.4;
const SPIKE_DEG = 6;
const PEAK_WINDOW_MS = 300;
const PEAK_BAND_DEG = 3;
const MIN_REP_DURATION_MS = 300;
const MIN_REP_GAP_MS = 500;
const MIN_ASSESSABLE_REPS = 2;
// Hip checks (lumbar lock). Need enough tracked frames near the peak; hips
// that jump around more than HIP_MAX_JITTER are "unreliable", not a flag.
const HIP_MIN_TRACKED_FRAMES = 3;
const HIP_MIN_TRACKED_FRACTION = 0.5;
const HIP_MAX_JITTER = 0.5;      // × start shoulder width
const HIP_RISE_FLAG = 0.35;      // hips up off the heels, × start shoulder width
const HIP_SHIFT_FLAG = 0.4;      // hips sideways, × start shoulder width

function validSide(side) { return TSPINE_ROTATION_SIDES.includes(side); }
function sideLabel(side) { return side === 'right' ? 'right' : 'left'; }
function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function insideFrame(p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y)
    && p.x >= FRAME_EDGE && p.x <= 1 - FRAME_EDGE && p.y >= FRAME_EDGE && p.y <= 1 - FRAME_EDGE;
}
function headVisible(landmarks) {
  return [L.NOSE, L.LEFT_EAR, L.RIGHT_EAR, L.LEFT_EYE, L.RIGHT_EYE]
    .map(i => landmarks?.[i]).some(p => visible(p, HEAD_VISIBLE) && insideFrame(p));
}

/** Framing gate: both shoulders and the head in frame, big enough, room above. */
export function getCaptureFramingGuidance(landmarks, { side = 'left', videoAspect = 1, mirrored = false } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right side to test.' };
  const aspect = aspectOf(videoAspect);
  const p = shoulderPoints(landmarks, side);
  if (!landmarks || ![p.tested, p.other].every(pt => usablePoint(pt))) {
    return {
      ok: false, reasonCode: 'shoulders_not_visible',
      msg: 'Get on all fours with your head toward the phone. Keep both shoulders in view.',
    };
  }
  const width = Math.hypot((p.tested.x - p.other.x) * aspect, p.tested.y - p.other.y);
  if (width < MIN_SHOULDER_WIDTH_FRAMING) {
    return { ok: false, reasonCode: 'shoulders_too_small_in_frame', msg: 'Move the phone closer so your shoulders fill more of the frame.' };
  }
  if (width > MAX_SHOULDER_WIDTH_FRAMING) {
    return { ok: false, reasonCode: 'too_close', msg: 'Move the phone back a little so your shoulders and head fit easily in the frame.' };
  }
  if (!headVisible(landmarks)) {
    return { ok: false, reasonCode: 'head_out_of_frame', msg: 'Your head is out of frame. Tilt the phone or move it back until your head and both shoulders show.' };
  }
  const mid = { x: (p.tested.x + p.other.x) / 2, y: (p.tested.y + p.other.y) / 2 };
  if (mid.x > 0.8 || mid.x < 0.2) {
    const move = (mid.x > 0.8) !== mirrored ? 'left' : 'right';
    return { ok: false, reasonCode: 'not_centered', msg: `Move the phone so you are in the middle of the screen (move ${move}).` };
  }
  if (mid.y - HEADROOM_SHOULDER_FRACTION * width < FRAME_EDGE) {
    return { ok: false, reasonCode: 'no_room_above_shoulders', msg: 'Tilt the phone up or move it back so there is room above your shoulders.' };
  }
  return { ok: true, msg: null };
}

/** Orientation gate: filmed from the head end (nose between the shoulders). */
export function getCaptureOrientationGuidance(landmarks, { side = 'left', videoAspect = 1 } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right side to test.' };
  const nose = landmarks?.[L.NOSE];
  const a = landmarks?.[L.LEFT_SHOULDER], b = landmarks?.[L.RIGHT_SHOULDER];
  // No reading is not a failure; only a clear side-on view blocks.
  if (![nose, a, b].every(pt => visible(pt, 0.3) && Number.isFinite(pt?.x))) return { ok: true, msg: null };
  const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
  const overhang = NOSE_OVERHANG_FRACTION * (hi - lo);
  if (nose.x < lo - overhang || nose.x > hi + overhang) {
    return {
      ok: false, reasonCode: 'head_end_view_not_confirmed', audio: null,
      msg: 'Turn so your head points straight at the phone, not your side.',
    };
  }
  return { ok: true, msg: null };
}

function looksUpright(landmarks, m) {
  const w = m.shoulderWidth;
  const seen = i => {
    const p = landmarks?.[i];
    return visible(p, UPRIGHT_VISIBLE) && Number.isFinite(p?.y) ? p : null;
  };
  const legs = [L.LEFT_KNEE, L.RIGHT_KNEE, L.LEFT_ANKLE, L.RIGHT_ANKLE].map(seen).filter(Boolean);
  if (legs.some(p => p.y - m.shoulderMid.y > UPRIGHT_LEG_BELOW_SHOULDERS * w)) return true;
  const lh = seen(L.LEFT_HIP), rh = seen(L.RIGHT_HIP);
  return !!(lh && rh && (lh.y + rh.y) / 2 - m.shoulderMid.y > UPRIGHT_HIP_BELOW_SHOULDERS * w);
}

/**
 * Start position for the runner, with the reason when it is not met: on all
 * fours, sat back, head toward the camera, shoulders level. Capture never
 * starts while the athlete is standing, kneeling tall or already rotated.
 */
export function getStartPositionGuidance(landmarks, side, { videoAspect = 1 } = {}) {
  if (!validSide(side) || !landmarks) return { ok: false, reasonCode: 'no_pose', msg: 'Get on all fours with your head toward the phone.' };
  const aspect = aspectOf(videoAspect);
  const m = measureTspineRotationFrame(landmarks, side, aspect, { minVisibility: START_VISIBILITY });
  if (!m.valid) return { ok: false, reasonCode: m.reason, msg: 'Keep both shoulders in view of the phone.' };
  if (looksUpright(landmarks, m)) {
    return { ok: false, reasonCode: 'upright', msg: 'Get down on all fours and sit your hips back toward your heels.' };
  }
  if (m.rotationDeg > START_MAX_SHOULDER_TILT_DEG) {
    return { ok: false, reasonCode: 'shoulders_not_level', msg: `Start with your shoulders level: ${sideLabel(side)} hand on your temple, elbow pointing down at the floor.` };
  }
  return { ok: true, msg: null };
}

export function isStartPositionReady(landmarks, side, opts = {}) {
  return getStartPositionGuidance(landmarks, side, opts).ok;
}

/** Live metric: shoulder line rotation (degrees from level, phone-level corrected). */
export function createMetricFn({ side = 'left', videoAspect = 1, getRollDeg = null } = {}) {
  const aspect = aspectOf(videoAspect);
  return landmarks => {
    if (!validSide(side)) return null;
    const rollDeg = typeof getRollDeg === 'function' ? getRollDeg() : null;
    const m = measureTspineRotationFrame(landmarks, side, aspect, { rollDeg, minVisibility: REP_VISIBILITY });
    return m.valid ? m.rotationDeg : null;
  };
}

export function formatLiveMetric(rotationDeg) {
  return `Rotation ${rotationDeg.toFixed(0)}°`;
}

function shoulderPoseForRep(landmarks, side, aspect) {
  // Image horizontal: phone roll cancels out of a change from the start.
  const m = measureTspineRotationFrame(landmarks, side, aspect, { minVisibility: REP_VISIBILITY });
  if (!m.valid) return null;
  return { tilt: m.tiltDeg, width: m.shoulderWidth, midX: m.shoulderMid.x, midY: m.shoulderMid.y, hip: m.hipMid };
}

/**
 * Rotate-and-return state machine (live and replay). Counts a rep only
 * after a clear rotation AND a return close to the start. Single-frame
 * tracking glitches are skipped, not treated as the athlete moving away.
 */
export function createRepDetector({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = aspectOf(videoAspect);
  let samples = [];
  let baseline = null, baseMid = null, baseWidth = null, baseHip = null;
  let ema = 0, state = 'idle', activeFrames = 0, count = 0;
  let activeStartT = null, peak = null, peakExcursion = -Infinity;
  let lastExcursion = null, offFrames = 0, jumpFrames = 0;
  const completedReps = [];
  let examinedFrames = 0, lostShoulderFrames = 0, glitchFrames = 0, postureResets = 0, forwardStarts = 0;

  const relearn = () => {
    samples = []; baseline = null; baseMid = null; baseWidth = null; baseHip = null;
    ema = 0; state = 'idle'; activeFrames = 0; activeStartT = null; peak = null; peakExcursion = -Infinity;
    lastExcursion = null; offFrames = 0; jumpFrames = 0;
  };

  return {
    tick(landmarks, _wlm = null, frame = null) {
      if (count >= TARGET_REPS) return count;
      examinedFrames++;
      const pose = shoulderPoseForRep(landmarks, side, aspect);
      if (!pose) { lostShoulderFrames++; return count; }
      if (!Number.isFinite(baseline)) {
        samples.push(pose);
        if (samples.length >= DETECTOR_BASELINE_FRAMES) {
          const spread = k => Math.max(...samples.map(s => s[k])) - Math.min(...samples.map(s => s[k]));
          if (spread('tilt') <= DETECTOR_BASELINE_SPREAD_DEG && spread('midX') <= 0.025 && spread('midY') <= 0.025) {
            baseline = median(samples.map(s => s.tilt));
            baseMid = { x: median(samples.map(s => s.midX)), y: median(samples.map(s => s.midY)) };
            baseWidth = median(samples.map(s => s.width));
            const hips = samples.map(s => s.hip).filter(Boolean);
            baseHip = hips.length >= samples.length / 2
              ? { x: median(hips.map(h => h.x)), y: median(hips.map(h => h.y)) } : null;
            samples = [];
          } else {
            samples.shift();
          }
        }
        return count;
      }
      const shift = Math.hypot((pose.midX - baseMid.x) * aspect, pose.midY - baseMid.y);
      if (shift > MAX_REP_SHOULDER_SHIFT * baseWidth || pose.width < MIN_REP_WIDTH_RATIO * baseWidth) {
        glitchFrames++;
        if (++offFrames >= RESET_PERSIST_FRAMES) { postureResets++; relearn(); }
        return count;
      }
      offFrames = 0;
      // Size of the change: a left/right label swap flips the sign only.
      const excursion = Math.abs(pose.tilt - baseline);
      // A real shoulder cannot jump this far between frames. Skip the frame,
      // unless the "jump" holds, in which case it is the real position.
      if (lastExcursion !== null && Math.abs(excursion - lastExcursion) > MAX_TILT_JUMP_DEG && ++jumpFrames < 3) {
        glitchFrames++;
        return count;
      }
      jumpFrames = 0;
      lastExcursion = excursion;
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
              baselineTiltDeg: round(baseline, 1),
              peakExcursionDeg: round(peakExcursion, 1),
              baseWidth, baseHip,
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
    get baselineTiltDeg() { return baseline; },
    get diagnostics() {
      // lostShankFrames: the shared results screen's field name for
      // "unusable samples".
      return { examinedFrames, lostShankFrames: lostShoulderFrames + glitchFrames, postureResets, forwardStarts, awaitingReturn: state === 'active' };
    },
    reset() {
      relearn(); count = 0; completedReps.length = 0;
      examinedFrames = 0; lostShoulderFrames = 0; glitchFrames = 0; postureResets = 0; forwardStarts = 0;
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
    const m = f?.lm ? measureTspineRotationFrame(f.lm, side, aspect) : { valid: false, reason: 'no_landmarks' };
    if (m.valid) validFrames++;
    else rejectedReasons[m.reason] = (rejectedReasons[m.reason] || 0) + 1;
  }
  const sorted = Object.entries(rejectedReasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { sampledFrames: samples.length, validFrames, rejectedReasons, mostCommonRejection: sorted[0]?.[0] || null };
}

/**
 * Hip verdict for one rep: { check: 'tracked' | 'unreliable' | 'not_tracked',
 * hipsRose, hipsShifted }.
 */
function hipVerdict(samples, rep, aspect) {
  const none = { check: 'not_tracked', hipsRose: false, hipsShifted: false };
  if (!rep.baseHip || !Number.isFinite(rep.baseWidth)) return none;
  const hips = samples.map(s => s.m.hipMid).filter(Boolean);
  if (hips.length < HIP_MIN_TRACKED_FRAMES || hips.length < HIP_MIN_TRACKED_FRACTION * samples.length) {
    return { ...none, check: hips.length ? 'unreliable' : 'not_tracked' };
  }
  const range = v => Math.max(...v) - Math.min(...v);
  if (range(hips.map(h => h.y)) > HIP_MAX_JITTER * rep.baseWidth
      || range(hips.map(h => h.x)) * aspect > HIP_MAX_JITTER * rep.baseWidth) {
    return { ...none, check: 'unreliable' };
  }
  const y = median(hips.map(h => h.y)), x = median(hips.map(h => h.x));
  return {
    check: 'tracked',
    hipsRose: (rep.baseHip.y - y) > HIP_RISE_FLAG * rep.baseWidth,
    hipsShifted: Math.abs(x - rep.baseHip.x) * aspect > HIP_SHIFT_FLAG * rep.baseWidth,
  };
}

/**
 * End range of one rep: median of the most rotated frames near the peak.
 * Frames where the shoulders jumped or shrank (a tracking glitch) are left
 * out, so a single bad frame cannot become the "peak".
 */
function measurePeak(frames, rep, side, aspect) {
  const peakT = rep.peakFrame.t;
  const candidates = (Array.isArray(frames) ? frames : [])
    .filter(f => f?.lm?.length >= 33 && Number.isFinite(f.t) && Math.abs(f.t - peakT) <= PEAK_WINDOW_MS)
    .sort((a, b) => a.t - b.t)
    .map(f => ({ frame: f, m: measureTspineRotationFrame(f.lm, side, aspect, {
      rollDeg: Number.isFinite(f.roll) ? f.roll : null, minVisibility: REP_VISIBILITY,
    }) }))
    .filter(s => s.m.valid
      && (!Number.isFinite(rep.baseWidth) || s.m.shoulderWidth >= MIN_REP_WIDTH_RATIO * rep.baseWidth));
  if (!candidates.length) return null;
  const raw = candidates.map(s => s.m.rotationDeg);
  const smoothed = smoothForwardBackward(raw);
  const steady = candidates.map((s, i) => ({ ...s, angle: raw[i], spike: Math.abs(raw[i] - smoothed[i]) > SPIKE_DEG }));
  const pool = steady.some(s => !s.spike) ? steady.filter(s => !s.spike) : steady;
  const top = Math.max(...pool.map(s => s.angle));
  const near = pool.filter(s => s.angle >= top - PEAK_BAND_DEG);
  const rolls = near.map(s => s.frame.roll).filter(Number.isFinite);
  const levelVerified = rolls.length === near.length && rolls.every(r => Math.abs(r) <= LEVEL_TOLERANCE_DEG);
  const hip = hipVerdict(candidates, rep, aspect);
  return {
    rotationDeg: round(median(near.map(s => s.angle)), 1),
    rotationFromStartDeg: rep.peakExcursionDeg ?? null,
    startTiltDeg: rep.baselineTiltDeg ?? null,
    levelVerified,
    medianRollDeg: rolls.length ? round(median(rolls), 1) : null,
    hipCheck: hip.check,
    hipsRose: hip.hipsRose,
    hipsShifted: hip.hipsShifted,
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
      limitations: ['A trunk that is not lined up with the lens changes a 2D shoulder line angle.'],
    },
    tspine: { status: 'insufficient_evidence', side, reason, measurement: null,
      evidence: { side, attemptedRepCount, detectedRepCount: repCount } },
  };
}

/** Analyze three rotate-and-return reps filmed from the head end. */
export function analyzeView(frames, view, opts = {}) {
  const side = opts.side;
  const attemptedRepCount = Number.isFinite(opts.attemptedRepCount) ? opts.attemptedRepCount : TARGET_REPS;
  if (view !== 'front' || !validSide(side)) {
    return insufficientResult({
      side, attemptedRepCount, reason: view !== 'front' ? 'head_end_view_required' : 'invalid_side',
      notes: view !== 'front' ? 'The T-spine rotation test is filmed from the head end.' : 'Choose a left or right test side.',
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
      notes: `${peakFrames.length} complete reps detected, but only ${reps.length} had both shoulders clearly visible at end range. Keep your head and both shoulders in view and redo this side.`,
      repCount: peakFrames.length, usableRepCount: reps.length, peakFrames,
    });
  }

  const angles = reps.map(r => r.rotationDeg);
  const levelVerified = reps.every(r => r.levelVerified);
  const hipsRoseRepCount = reps.filter(r => r.hipsRose).length;
  const hipsShiftedRepCount = reps.filter(r => r.hipsShifted).length;
  const hipCheck = reps.every(r => r.hipCheck === 'tracked') ? 'tracked'
    : reps.some(r => r.hipCheck !== 'not_tracked') ? 'unreliable' : 'not_tracked';
  const measurement = {
    rotationDeg: round(median(angles), 1),
    bestRotationDeg: round(Math.max(...angles), 1),
    repAnglesDeg: angles,
    repeatabilitySpreadDeg: round(Math.max(...angles) - Math.min(...angles), 1),
    rotationFromStartDeg: round(median(reps.map(r => r.rotationFromStartDeg).filter(Number.isFinite)), 1),
    unit: 'degrees',
    method: 'three_rep_2d_quadruped_lumbar_locked_thoracic_rotation',
    interpretation: 'Camera estimate of the shoulder line angle from level at end range, filmed from the head end. 0° = shoulders level.',
    geometryVersion: 3,
  };
  const evidence = {
    side, videoAspect: aspect, attemptedRepCount,
    detectedRepCount: peakFrames.length, usableRepCount: reps.length,
    cameraLevel: levelVerified ? 'verified' : 'camera_level_unverified',
    medianRollDeg: reps.map(r => r.medianRollDeg).some(Number.isFinite)
      ? round(median(reps.map(r => r.medianRollDeg).filter(Number.isFinite)), 1) : null,
    hipCheck, hipsRoseRepCount, hipsShiftedRepCount,
    cameraOrientation: 'guided_head_end_view',
  };
  const flags = [
    hipsRoseRepCount ? `Hips came up off the heels on ${hipsRoseRepCount} rep(s)` : null,
    hipsShiftedRepCount ? `Hips shifted sideways on ${hipsShiftedRepCount} rep(s)` : null,
  ].filter(Boolean);
  return {
    status: 'provisional_measurement', side, measurement,
    repCount: peakFrames.length, measurableRepCount: reps.length, attemptedRepCount,
    compensations: [],
    metrics: {
      rotationDeg: measurement.rotationDeg,
      bestRotationDeg: measurement.bestRotationDeg,
      repAnglesDeg: angles,
      repeatabilitySpreadDeg: measurement.repeatabilitySpreadDeg,
    },
    peakFrames,
    repResults: reps.map(r => ({ compensations: [], metrics: { rotationDeg: r.rotationDeg } })),
    notes: `${peakFrames.length} complete reps detected; ${reps.length} measured.${flags.length ? ` ${flags.join('; ')}: angle shown, check the replay.` : ''} No clinical classification applied.`,
    evidenceQuality: {
      status: 'assessable', usableRepCount: reps.length, attemptedRepCount,
      usableIndices: reps.map(r => r.index), reasons: [],
      limitations: [
        'MediaPipe landmarks are model estimates, not anatomical markers.',
        'The shoulder line angle is a 2D projection; a trunk not lined up with the lens distorts it.',
        'A camera well below shoulder height makes the angle read low.',
        'Kneeling and all-fours poses track less reliably than standing.',
      ],
      tspineEvidence: evidence,
    },
    tspine: { status: 'provisional_measurement', side, measurement, evidence },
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
    const matches = flat.filter(r => r.side === side && r.tspine);
    return matches.find(r => r.tspine.status === 'provisional_measurement')?.tspine || matches[0]?.tspine || null;
  };
  const left = captureFor('left');
  const right = captureFor('right');
  const summary = summarizeTspineRotationSides(left, right);
  const validSides = [left, right].filter(r => r?.status === 'provisional_measurement').length;
  const complete = summary.status === 'provisional_bilateral';
  // The angle is against true horizontal, so the side difference is shown
  // only when the phone was verified level on both sides.
  const levelBothSides = complete && [left, right].every(r => r.evidence?.cameraLevel === 'verified');
  const reasons = complete ? [] : [
    left?.reason || (!left ? 'left_capture_missing' : null),
    right?.reason || (!right ? 'right_capture_missing' : null),
  ].filter(Boolean);
  return {
    ...summary,
    differenceReportable: levelBothSides,
    metrics: complete ? {
      leftRotationDeg: left.measurement.rotationDeg,
      rightRotationDeg: right.measurement.rotationDeg,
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
