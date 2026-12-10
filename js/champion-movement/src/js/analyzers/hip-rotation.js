// Seated hip internal / external rotation analyzer for the shared
// movement-capture runner. Same shape as the ankle dorsiflexion, hamstring
// 90-90 and T-spine rotation pilots: a live rep detector primed from the
// verified start position, then a stricter end-range measurement from the
// saved landmarks.
//
// Order per side (Anthony, Nov 17, 2026), left side first:
//   1. three EXTERNAL rotation reps: foot IN as far as it goes, back to the
//      middle;
//   2. three INTERNAL rotation reps on the same leg: foot OUT as far as it
//      goes, back to the middle.
// A swing the wrong way for the current block is not counted. Outcome per
// side: external rotation, internal rotation and their total arc, as shin
// angles from true vertical, filmed from the front (front-facing camera, so
// the athlete sees the skeleton).
//
// Compensations:
// - Trunk lean (Nov 16, 2026): shoulders tip or slide sideways past the
//   limits below for more than a moment during a rep. That rep is a false
//   read: NOT counted, and the athlete is told to sit tall.
// - Knee lift (Nov 17, 2026): the tested knee rises against the resting
//   knee, meaning the thigh is coming off the table. The athlete is told to
//   keep the thigh down and the rep is flagged on the results (angle still
//   shown).
// - Pelvis hiking and the thigh sliding sideways are flagged on the measured
//   reps, never silently accepted.

import { round } from '../pose/geometry.js';
import { LEVEL_TOLERANCE_DEG } from '../pose/device-level.js';
import {
  HIP_ROTATION_SIDES, aspectOf, legPoints, measureHipRotationFrame,
  summarizeHipRotationSides, usablePoint,
} from '../movement/hip-rotation-measurement.js';

export const REPS_PER_DIRECTION = 3;
export const DIRECTION_ORDER = Object.freeze(['external', 'internal']);
const TARGET_REPS = REPS_PER_DIRECTION * DIRECTION_ORDER.length;   // per side

// Framing.
const FRAME_EDGE = 0.02;
const MIN_SHIN_FRAMING = 0.08;      // shin length, fraction of frame height
const MAX_BODY_HEIGHT = 0.96;       // shoulders to ankles, fraction of frame height
// Room beside the ankle for the foot to swing out (× shin length; about 50°).
const SWING_ROOM_SHIN_FRACTION = 0.6;
// Facing the camera: shoulder width against shin length. Front-on is about
// 0.9; side-on, the shoulders overlap and it drops below 0.4.
const MIN_FACING_RATIO = 0.5;

// Start position: seated tall, shins hanging straight down.
const START_VISIBILITY = 0.3;
const START_MAX_SHIN_DEG = 15;
// Seated with the thighs pointing at the camera, the knee shows close under
// the hip. Standing, hip to knee is about one shin length.
const SEATED_MAX_HIP_TO_KNEE = 0.65;   // × shin length
const START_MAX_SHOULDER_TILT_DEG = 12;

// Rep detector (signed shin angle change from the held start, degrees).
const REP_VISIBILITY = 0.3;
const DETECTOR_BASELINE_FRAMES = 4;
const DETECTOR_BASELINE_SPREAD_DEG = 4;
const DETECTOR_ADVANCE_DEG = 7;
const DETECTOR_MIN_PEAK_DEG = 10;
// Back to the middle: within the larger of 5° or 25% of that direction's
// rotation.
const DETECTOR_RETURN_MIN_DEG = 5;
const DETECTOR_RETURN_FRACTION = 0.25;
const DETECTOR_MIN_ACTIVE_FRAMES = 2;
const DETECTOR_SMOOTHING = 0.45;
// Tracking glitches: a frame whose shin shrinks or whose knee jumps this much
// is skipped. Only when that keeps up for RESET_PERSIST_FRAMES in a row has
// the athlete really moved, and the start is relearned.
const MIN_REP_SHIN_RATIO = 0.5;
const MAX_REP_KNEE_SHIFT = 1.0;      // × start shin length
const RESET_PERSIST_FRAMES = 6;
const MAX_ANGLE_JUMP_DEG = 30;

// Trunk lean (rep does not count). Held this many frames in a row (about a
// quarter second at the 80 ms inference interval) so one bad frame can't
// throw out a good rep.
const TRUNK_TILT_LIMIT_DEG = 12;     // shoulder line tipping from the start
const TRUNK_SHIFT_LIMIT = 0.3;       // shoulders sliding sideways, × start shoulder width
const TRUNK_PERSIST_FRAMES = 3;
export const TRUNK_LEAN_CUE = 'Sit tall and keep your trunk still. That rep did not count.';

// Knee lift: the tested knee rising against the resting knee (or against its
// own start height when the resting knee is not tracked), as a fraction of
// the start shin length. 0.12 is about 5 cm on an adult. Held like trunk lean.
const KNEE_LIFT_LIMIT = 0.12;
const KNEE_LIFT_PERSIST_FRAMES = 3;
export const KNEE_LIFT_CUE = 'Keep your thigh down on the table.';

// Spoken when the three external rotation reps (foot in) are done. One short
// line, the same on both sides (Anthony, Dec 5, 2026).
export const INTERNAL_BLOCK_CUES = Object.freeze({
  left: 'Now bring your foot out, three times.',
  right: 'Now bring your foot out, three times.',
});
// Spoken once per block when the foot clearly swings the wrong way.
export const WRONG_WAY_CUES = Object.freeze({
  external: 'Turn your foot in, toward your other leg.',
  internal: 'Turn your foot out, away from your other leg.',
});

// Measurement.
const PEAK_SMOOTHING = 0.4;
const SPIKE_DEG = 6;
const PEAK_WINDOW_MS = 300;
const PEAK_BAND_DEG = 3;
const MIN_REP_DURATION_MS = 500;
const MIN_REP_GAP_MS = 500;
const MIN_ASSESSABLE_REPS = 2;
// Flags on measured reps (angle still shown).
const PELVIS_HIKE_FLAG_DEG = 8;      // hip line tipping from the start
const THIGH_DRIFT_FLAG = 0.35;       // knee sliding sideways, × start shin length

function validSide(side) { return HIP_ROTATION_SIDES.includes(side); }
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
function shinLengthOf(knee, ankle, aspect) {
  return Math.hypot((ankle.x - knee.x) * aspect, ankle.y - knee.y);
}

/** Framing gate: shoulders, hips, knees and ankles in frame, big enough, room to swing. */
export function getCaptureFramingGuidance(landmarks, { side = 'left', videoAspect = 1, mirrored = false } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right side to test.' };
  const aspect = aspectOf(videoAspect);
  const p = landmarks ? legPoints(landmarks, side) : null;
  const all = p ? [p.shoulder, p.otherShoulder, p.hip, p.otherHip, p.knee, p.otherKnee, p.ankle, p.otherAnkle] : [];
  if (!p || ![p.knee, p.ankle, p.otherKnee, p.otherAnkle].every(pt => usablePoint(pt))) {
    return {
      ok: false, reasonCode: 'legs_not_visible',
      msg: 'Sit facing the phone with both lower legs and feet in view.',
    };
  }
  if (![p.shoulder, p.otherShoulder, p.hip, p.otherHip].every(pt => usablePoint(pt, 0.3))) {
    return {
      ok: false, reasonCode: 'trunk_not_visible',
      msg: 'Move the phone back or tilt it up so your shoulders and hips are in view too.',
    };
  }
  if (!all.every(insideFrame)) {
    return { ok: false, reasonCode: 'body_at_edge', msg: 'Move the phone back a little so you fit inside the frame, shoulders to feet.' };
  }
  const shin = shinLengthOf(p.knee, p.ankle, aspect);
  if (shin < MIN_SHIN_FRAMING) {
    return { ok: false, reasonCode: 'too_small_in_frame', msg: 'Move the phone closer so your legs fill more of the frame.' };
  }
  const top = Math.min(p.shoulder.y, p.otherShoulder.y);
  const bottom = Math.max(p.ankle.y, p.otherAnkle.y);
  if (bottom - top > MAX_BODY_HEIGHT) {
    return { ok: false, reasonCode: 'too_close', msg: 'Move the phone back a little so your shoulders and feet fit easily in the frame.' };
  }
  const midX = (p.hip.x + p.otherHip.x) / 2;
  if (midX > 0.75 || midX < 0.25) {
    const move = (midX > 0.75) !== mirrored ? 'left' : 'right';
    return { ok: false, reasonCode: 'not_centered', msg: `Move the phone so you are in the middle of the screen (move ${move}).` };
  }
  // Room for the foot to swing out to the tested side.
  const outSign = p.hip.x > p.otherHip.x ? 1 : -1;
  const reachX = p.ankle.x + outSign * (SWING_ROOM_SHIN_FRACTION * shin) / aspect;
  if (reachX < FRAME_EDGE || reachX > 1 - FRAME_EDGE) {
    return { ok: false, reasonCode: 'no_room_to_swing', msg: `Move the phone back so there is room beside your ${sideLabel(side)} foot.` };
  }
  return { ok: true, msg: null };
}

/** Orientation gate: facing the phone (shoulders wide in the picture). */
export function getCaptureOrientationGuidance(landmarks, { side = 'left', videoAspect = 1 } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right side to test.' };
  const aspect = aspectOf(videoAspect);
  const p = landmarks ? legPoints(landmarks, side) : null;
  // No reading is not a failure; only a clear side-on view blocks.
  if (!p || ![p.shoulder, p.otherShoulder, p.knee, p.ankle].every(pt => usablePoint(pt, 0.3))) return { ok: true, msg: null };
  const shoulderWidth = Math.hypot((p.shoulder.x - p.otherShoulder.x) * aspect, p.shoulder.y - p.otherShoulder.y);
  const shin = shinLengthOf(p.knee, p.ankle, aspect);
  if (shin > 0 && shoulderWidth < MIN_FACING_RATIO * shin) {
    return {
      ok: false, reasonCode: 'front_view_not_confirmed', audio: null,
      msg: 'Turn so you face the phone straight on, knees pointing at it.',
    };
  }
  return { ok: true, msg: null };
}

/**
 * Start position for the runner, with the reason when it is not met:
 * seated, both shins hanging straight down, shoulders level. Capture never
 * starts while the athlete is standing or already rotated.
 */
export function getStartPositionGuidance(landmarks, side, { videoAspect = 1 } = {}) {
  if (!validSide(side) || !landmarks) return { ok: false, reasonCode: 'no_pose', msg: 'Sit tall facing the phone with your feet off the floor.' };
  const aspect = aspectOf(videoAspect);
  const m = measureHipRotationFrame(landmarks, side, aspect, { minVisibility: START_VISIBILITY });
  if (!m.valid) return { ok: false, reasonCode: m.reason, msg: 'Keep both lower legs and feet in view of the phone.' };
  const p = legPoints(landmarks, side);
  if (p.knee.y - p.hip.y > SEATED_MAX_HIP_TO_KNEE * m.shinLength) {
    return { ok: false, reasonCode: 'not_seated', msg: 'Sit on a high surface facing the phone, knees bent, feet off the floor.' };
  }
  if (Math.abs(m.rotationDeg) > START_MAX_SHIN_DEG) {
    return { ok: false, reasonCode: 'shin_not_vertical', msg: `Let your ${sideLabel(side)} lower leg hang straight down, then hold still.` };
  }
  if (m.trunk && Math.abs(m.trunk.shoulderTiltDeg) > START_MAX_SHOULDER_TILT_DEG) {
    return { ok: false, reasonCode: 'shoulders_not_level', msg: 'Sit tall with your shoulders level and hold the edge with both hands.' };
  }
  return { ok: true, msg: null };
}

export function isStartPositionReady(landmarks, side, opts = {}) {
  return getStartPositionGuidance(landmarks, side, opts).ok;
}

/** Live metric: signed shin angle (+ foot out / internal, − foot in / external). */
export function createMetricFn({ side = 'left', videoAspect = 1, getRollDeg = null } = {}) {
  const aspect = aspectOf(videoAspect);
  return landmarks => {
    if (!validSide(side)) return null;
    const rollDeg = typeof getRollDeg === 'function' ? getRollDeg() : null;
    const m = measureHipRotationFrame(landmarks, side, aspect, { rollDeg, minVisibility: REP_VISIBILITY });
    return m.valid ? m.rotationDeg : null;
  };
}

export function formatLiveMetric(rotationDeg) {
  return rotationDeg >= 0
    ? `Internal ${rotationDeg.toFixed(0)}°`
    : `External ${(-rotationDeg).toFixed(0)}°`;
}

/** Which block a rep belongs to, from the reps already done on this side. */
export function directionForRep(completedCount) {
  return completedCount < REPS_PER_DIRECTION ? 'external' : 'internal';
}

/** Rep badge for the runner: "Ext 2 / 3", then "Int 1 / 3". */
export function formatRepBadge(repCount) {
  const n = Math.max(0, Math.min(TARGET_REPS, repCount || 0));
  if (n >= TARGET_REPS) return `Int ${REPS_PER_DIRECTION} / ${REPS_PER_DIRECTION}`;
  const dir = directionForRep(n);
  const done = dir === 'external' ? n : n - REPS_PER_DIRECTION;
  return `${dir === 'external' ? 'Ext' : 'Int'} ${done} / ${REPS_PER_DIRECTION}`;
}

/** The number spoken after a rep: 1, 2, 3, then 1, 2, 3 again. */
export function spokenRepLabel(repCount) {
  return String(((Math.max(1, repCount) - 1) % REPS_PER_DIRECTION) + 1);
}

function poseForRep(landmarks, side, aspect) {
  // Image vertical: phone roll cancels out of a change from the start.
  const m = measureHipRotationFrame(landmarks, side, aspect, { minVisibility: REP_VISIBILITY });
  if (!m.valid) return null;
  return { rot: m.rotationDeg, shin: m.shinLength, knee: m.knee, otherKnee: m.otherKnee, trunk: m.trunk };
}

/**
 * One-way-and-back state machine (live and replay). The first three counted
 * reps on a side are external rotation (foot in), the next three internal
 * rotation (foot out). A rep counts after a clear rotation the right way and
 * a return to the middle, with no sustained trunk lean. A swing the wrong
 * way is ignored. Single-frame tracking glitches are skipped.
 * repOffset: reps already counted on this side before this detector was
 * made (the runner resumes with a new detector after a pause).
 */
export function createRepDetector({ side = 'left', videoAspect = 1, repOffset = 0 } = {}) {
  const aspect = aspectOf(videoAspect);
  const offset = Number.isFinite(repOffset) && repOffset > 0 ? Math.min(TARGET_REPS, Math.floor(repOffset)) : 0;
  let samples = [];
  let baseline = null, baseKnee = null, baseShin = null, baseTrunk = null, baseKneeGap = null;
  let ema = 0, state = 'center', activeFrames = 0, lastExcursion = null, offFrames = 0, jumpFrames = 0;
  let rep = null;
  let count = 0, pendingCue = null;
  const wrongWayCued = { external: false, internal: false };
  const completedReps = [];
  let examinedFrames = 0, lostShinFrames = 0, glitchFrames = 0, postureResets = 0, forwardStarts = 0;
  let trunkLeanRejected = 0, wrongWaySwings = 0;

  const wanted = () => directionForRep(offset + count);
  // Foot out (+) is internal rotation, foot in (−) is external rotation.
  const directionOf = st => (st === 'out' ? 'internal' : 'external');
  const newRep = () => ({
    startT: null, peak: 0, frame: null,
    tiltRun: 0, shiftRun: 0, leaned: false, maxTiltDeg: 0, maxShift: 0,
    kneeRun: 0, kneeLifted: false, maxKneeRise: 0,
  });
  const relearn = () => {
    samples = []; baseline = null; baseKnee = null; baseShin = null; baseTrunk = null; baseKneeGap = null;
    ema = 0; state = 'center'; activeFrames = 0; lastExcursion = null; offFrames = 0; jumpFrames = 0;
    rep = null;
  };

  function learnBaseline(pose) {
    samples.push(pose);
    if (samples.length < DETECTOR_BASELINE_FRAMES) return;
    const spread = f => Math.max(...samples.map(f)) - Math.min(...samples.map(f));
    if (spread(s => s.rot) <= DETECTOR_BASELINE_SPREAD_DEG
        && spread(s => s.knee.x) <= 0.03 && spread(s => s.knee.y) <= 0.03) {
      baseline = median(samples.map(s => s.rot));
      baseKnee = { x: median(samples.map(s => s.knee.x)), y: median(samples.map(s => s.knee.y)) };
      baseShin = median(samples.map(s => s.shin));
      const trunks = samples.map(s => s.trunk).filter(Boolean);
      baseTrunk = trunks.length >= samples.length / 2 ? {
        shoulderTiltDeg: median(trunks.map(t => t.shoulderTiltDeg)),
        hipTiltDeg: median(trunks.map(t => t.hipTiltDeg)),
        shoulderWidth: median(trunks.map(t => t.shoulderWidth)),
        midX: median(trunks.map(t => t.shoulderMid.x)),
        midY: median(trunks.map(t => t.shoulderMid.y)),
      } : null;
      // How much higher the tested knee sits than the resting knee at the start.
      const gaps = samples.filter(s => s.otherKnee).map(s => s.otherKnee.y - s.knee.y);
      baseKneeGap = gaps.length >= samples.length / 2 ? median(gaps) : null;
      samples = [];
      rep = newRep();
    } else {
      samples.shift();
    }
  }

  function watchTrunk(pose) {
    if (!baseTrunk || !pose.trunk || !rep) return;
    const t = pose.trunk;
    const tilt = Math.abs(t.shoulderTiltDeg - baseTrunk.shoulderTiltDeg);
    const shift = Math.hypot((t.shoulderMid.x - baseTrunk.midX) * aspect, t.shoulderMid.y - baseTrunk.midY)
      / baseTrunk.shoulderWidth;
    rep.maxTiltDeg = Math.max(rep.maxTiltDeg, tilt);
    rep.maxShift = Math.max(rep.maxShift, shift);
    rep.tiltRun = tilt > TRUNK_TILT_LIMIT_DEG ? rep.tiltRun + 1 : 0;
    rep.shiftRun = shift > TRUNK_SHIFT_LIMIT ? rep.shiftRun + 1 : 0;
    if (rep.tiltRun >= TRUNK_PERSIST_FRAMES || rep.shiftRun >= TRUNK_PERSIST_FRAMES) rep.leaned = true;
  }

  // Knee height against the start (image y runs down, so a rise is positive).
  // Measured against the resting knee when it is tracked, so a bumped phone
  // or a shifted seat does not read as a lift.
  function watchKnee(pose) {
    if (!rep || !Number.isFinite(baseShin) || baseShin <= 0) return;
    const rise = (baseKneeGap !== null && pose.otherKnee
      ? (pose.otherKnee.y - pose.knee.y) - baseKneeGap
      : baseKnee.y - pose.knee.y) / baseShin;
    rep.maxKneeRise = Math.max(rep.maxKneeRise, rise);
    rep.kneeRun = rise > KNEE_LIFT_LIMIT ? rep.kneeRun + 1 : 0;
    if (rep.kneeRun >= KNEE_LIFT_PERSIST_FRAMES && !rep.kneeLifted) {
      rep.kneeLifted = true;
      if (state !== 'center' && directionOf(state) === wanted() && !pendingCue) pendingCue = KNEE_LIFT_CUE;
    }
  }

  function finishSwing(dir, frame) {
    const clear = activeFrames >= DETECTOR_MIN_ACTIVE_FRAMES && rep.peak >= DETECTOR_MIN_PEAK_DEG;
    const direction = directionOf(dir);
    if (clear && direction !== wanted()) {
      wrongWaySwings++;
      if (!wrongWayCued[wanted()]) { wrongWayCued[wanted()] = true; pendingCue = WRONG_WAY_CUES[wanted()]; }
    } else if (clear && rep.leaned) {
      trunkLeanRejected++;
      pendingCue = TRUNK_LEAN_CUE;
    } else if (clear) {
      count++;
      completedReps.push({
        direction, peakFrame: rep.frame, excursionDeg: round(rep.peak, 1),
        durationMs: Number.isFinite(frame?.t) && rep.startT !== null ? frame.t - rep.startT : null,
        baselineDeg: round(baseline, 1), baseKnee, baseShin, baseTrunk,
        maxTrunkTiltDeg: round(rep.maxTiltDeg, 1), maxTrunkShift: round(rep.maxShift, 2),
        kneeLifted: rep.kneeLifted, maxKneeRise: round(rep.maxKneeRise, 2),
      });
      // External block done: tell the athlete to switch to internal rotation.
      if (offset + count === REPS_PER_DIRECTION) pendingCue = INTERNAL_BLOCK_CUES[side] || INTERNAL_BLOCK_CUES.left;
    }
    rep = newRep();
  }

  return {
    tick(landmarks, _wlm = null, frame = null) {
      if (offset + count >= TARGET_REPS) return count;
      examinedFrames++;
      const pose = poseForRep(landmarks, side, aspect);
      if (!pose) { lostShinFrames++; return count; }
      if (!Number.isFinite(baseline)) { learnBaseline(pose); return count; }
      const kneeShift = Math.hypot((pose.knee.x - baseKnee.x) * aspect, pose.knee.y - baseKnee.y);
      if (pose.shin < MIN_REP_SHIN_RATIO * baseShin || kneeShift > MAX_REP_KNEE_SHIFT * baseShin) {
        glitchFrames++;
        if (++offFrames >= RESET_PERSIST_FRAMES) { postureResets++; relearn(); }
        return count;
      }
      offFrames = 0;
      const excursion = pose.rot - baseline; // + out, − in
      if (lastExcursion !== null && Math.abs(excursion - lastExcursion) > MAX_ANGLE_JUMP_DEG && ++jumpFrames < 3) {
        glitchFrames++;
        return count;
      }
      jumpFrames = 0;
      lastExcursion = excursion;
      ema = DETECTOR_SMOOTHING * excursion + (1 - DETECTOR_SMOOTHING) * ema;
      const t = Number.isFinite(frame?.t) ? frame.t : null;
      if (state !== 'center' || Math.abs(ema) >= DETECTOR_ADVANCE_DEG) { watchTrunk(pose); }

      if (state === 'center') {
        if (Math.abs(ema) >= DETECTOR_ADVANCE_DEG) {
          state = ema > 0 ? 'out' : 'in';
          forwardStarts++; activeFrames = 1;
          rep.startT = t;
          rep.peak = state === 'out' ? excursion : -excursion;
          rep.frame = frame;
          watchKnee(pose);
        }
        return count;
      }
      watchKnee(pose);
      const size = state === 'out' ? excursion : -excursion;
      const emaSize = state === 'out' ? ema : -ema;
      if (emaSize >= DETECTOR_ADVANCE_DEG) activeFrames++;
      if (size > rep.peak) { rep.peak = size; rep.frame = frame; }
      const returnBand = Math.max(DETECTOR_RETURN_MIN_DEG, DETECTOR_RETURN_FRACTION * rep.peak);
      if (emaSize <= returnBand) {
        const dir = state;
        state = 'center';
        finishSwing(dir, frame);
        activeFrames = 0;
      }
      return count;
    },
    /** A spoken cue the runner should say now (once), or null. */
    takeCue() { const c = pendingCue; pendingCue = null; return c; },
    get count() { return count; },
    get ready() { return Number.isFinite(baseline); },
    get completedReps() { return completedReps; },
    get baselineDeg() { return baseline; },
    /** 'external' or 'internal': the block the next rep belongs to. */
    get direction() { return wanted(); },
    get diagnostics() {
      // lostShankFrames: the shared results screen's field name for
      // "unusable samples".
      return {
        examinedFrames, lostShankFrames: lostShinFrames + glitchFrames, postureResets, forwardStarts,
        trunkLeanRejectedReps: trunkLeanRejected, wrongWaySwings,
        awaitingReturn: state !== 'center',
      };
    },
    reset() {
      relearn(); count = 0; completedReps.length = 0; pendingCue = null;
      wrongWayCued.external = false; wrongWayCued.internal = false;
      examinedFrames = 0; lostShinFrames = 0; glitchFrames = 0; postureResets = 0; forwardStarts = 0;
      trunkLeanRejected = 0; wrongWaySwings = 0;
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
    const m = f?.lm ? measureHipRotationFrame(f.lm, side, aspect) : { valid: false, reason: 'no_landmarks' };
    if (m.valid) validFrames++;
    else rejectedReasons[m.reason] = (rejectedReasons[m.reason] || 0) + 1;
  }
  const sorted = Object.entries(rejectedReasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { sampledFrames: samples.length, validFrames, rejectedReasons, mostCommonRejection: sorted[0]?.[0] || null };
}

/**
 * End range of one direction: median of the furthest frames near the peak,
 * signed (+ out, − in). dir = +1 for out, −1 for in. Glitch frames (shin
 * shrunk) and spikes are left out, so one bad frame can't become the peak.
 */
function measurePeak(frames, peakFrame, dir, rep, side, aspect) {
  const peakT = peakFrame?.t;
  if (!Number.isFinite(peakT)) return null;
  const candidates = (Array.isArray(frames) ? frames : [])
    .filter(f => f?.lm?.length >= 33 && Number.isFinite(f.t) && Math.abs(f.t - peakT) <= PEAK_WINDOW_MS)
    .sort((a, b) => a.t - b.t)
    .map(f => ({ frame: f, m: measureHipRotationFrame(f.lm, side, aspect, {
      rollDeg: Number.isFinite(f.roll) ? f.roll : null, minVisibility: REP_VISIBILITY,
    }) }))
    .filter(s => s.m.valid && (!Number.isFinite(rep.baseShin) || s.m.shinLength >= MIN_REP_SHIN_RATIO * rep.baseShin));
  if (!candidates.length) return null;
  const raw = candidates.map(s => dir * s.m.rotationDeg);
  const smoothed = smoothForwardBackward(raw);
  const steady = candidates.map((s, i) => ({ ...s, angle: raw[i], spike: Math.abs(raw[i] - smoothed[i]) > SPIKE_DEG }));
  const pool = steady.some(s => !s.spike) ? steady.filter(s => !s.spike) : steady;
  const top = Math.max(...pool.map(s => s.angle));
  const near = pool.filter(s => s.angle >= top - PEAK_BAND_DEG);
  const rolls = near.map(s => s.frame.roll).filter(Number.isFinite);
  const levelVerified = rolls.length === near.length && rolls.every(r => Math.abs(r) <= LEVEL_TOLERANCE_DEG);
  // Flags at end range, against the held start.
  const hipTilts = near.map(s => s.m.trunk?.hipTiltDeg).filter(Number.isFinite);
  const pelvisHiked = !!rep.baseTrunk && hipTilts.length > 0
    && Math.abs(median(hipTilts) - rep.baseTrunk.hipTiltDeg) > PELVIS_HIKE_FLAG_DEG;
  const kneeX = median(near.map(s => s.m.knee.x));
  const thighDrifted = !!rep.baseKnee && Number.isFinite(rep.baseShin)
    && Math.abs(kneeX - rep.baseKnee.x) * aspect > THIGH_DRIFT_FLAG * rep.baseShin;
  return {
    signedDeg: dir * median(near.map(s => s.angle)),
    levelVerified,
    medianRollDeg: rolls.length ? median(rolls) : null,
    pelvisHiked, thighDrifted,
  };
}

function insufficientResult({ side, attemptedRepCount, reason, notes, repCount = 0, usableRepCount = 0, peakFrames = [], trunkLeanRejectedRepCount = 0 }) {
  return {
    status: 'insufficient_evidence', side, measurement: null,
    repCount, measurableRepCount: usableRepCount, attemptedRepCount,
    compensations: [], metrics: {}, peakFrames, repResults: [], notes,
    evidenceQuality: {
      status: 'insufficient_evidence', usableRepCount, attemptedRepCount, reasons: [reason],
      limitations: ['A shin that swings toward or away from the lens changes a 2D angle.'],
    },
    hipRotation: { status: 'insufficient_evidence', side, reason, measurement: null,
      evidence: { side, attemptedRepCount, detectedRepCount: repCount, trunkLeanRejectedRepCount } },
  };
}

/** Analyze three external then three internal rotation reps filmed from the front. */
export function analyzeView(frames, view, opts = {}) {
  const side = opts.side;
  const attemptedRepCount = Number.isFinite(opts.attemptedRepCount) ? opts.attemptedRepCount : TARGET_REPS;
  if (view !== 'front' || !validSide(side)) {
    return insufficientResult({
      side, attemptedRepCount, reason: view !== 'front' ? 'front_view_required' : 'invalid_side',
      notes: view !== 'front' ? 'The hip rotation test is filmed from the front.' : 'Choose a left or right test side.',
    });
  }
  const aspect = aspectOf(opts.videoAspect);
  const tracker = runRepTracker(frames, side, aspect, opts.primeFrames);
  const completed = tracker.completedReps;
  const trunkLeanRejectedRepCount = tracker.diagnostics.trunkLeanRejectedReps;
  const peakFrames = completed.map(r => r.peakFrame).filter(Boolean);

  let prevT = -Infinity;
  const reps = completed.map((rep, index) => {
    const peakT = rep.peakFrame?.t;
    if (!Number.isFinite(rep.durationMs) || rep.durationMs < MIN_REP_DURATION_MS
        || !Number.isFinite(peakT) || peakT - prevT < MIN_REP_GAP_MS) return null;
    const sign = rep.direction === 'internal' ? 1 : -1;
    const peak = measurePeak(frames, rep.peakFrame, sign, rep, side, aspect);
    if (!peak) return null;
    prevT = peakT;
    return {
      index, direction: rep.direction,
      deg: round(sign * peak.signedDeg, 1),
      levelVerified: peak.levelVerified,
      medianRollDeg: peak.medianRollDeg,
      pelvisHiked: peak.pelvisHiked,
      thighDrifted: peak.thighDrifted,
      kneeLifted: rep.kneeLifted === true,
      maxKneeRise: rep.maxKneeRise,
      maxTrunkTiltDeg: rep.maxTrunkTiltDeg,
      maxTrunkShift: rep.maxTrunkShift,
    };
  }).filter(Boolean);
  const er = reps.filter(r => r.direction === 'external').map(r => r.deg);
  const ir = reps.filter(r => r.direction === 'internal').map(r => r.deg);

  if (er.length < MIN_ASSESSABLE_REPS || ir.length < MIN_ASSESSABLE_REPS) {
    const detected = dir => completed.filter(r => r.direction === dir).length;
    return insufficientResult({
      side, attemptedRepCount, reason: 'not_enough_valid_peak_measurements',
      notes: `External rotation: ${detected('external')} reps detected, ${er.length} measured. Internal rotation: ${detected('internal')} reps detected, ${ir.length} measured.${trunkLeanRejectedRepCount ? ` ${trunkLeanRejectedRepCount} rep(s) did not count because the trunk leaned.` : ''} Each direction needs at least ${MIN_ASSESSABLE_REPS} clear reps. Keep both legs and your shoulders in view, sit tall, and redo this side.`,
      repCount: completed.length, usableRepCount: reps.length, peakFrames, trunkLeanRejectedRepCount,
    });
  }

  const spread = v => round(Math.max(...v) - Math.min(...v), 1);
  const levelVerified = reps.every(r => r.levelVerified);
  const pelvisHikedRepCount = reps.filter(r => r.pelvisHiked).length;
  const thighDriftedRepCount = reps.filter(r => r.thighDrifted).length;
  const kneeLiftedRepCount = reps.filter(r => r.kneeLifted).length;
  const externalRotationDeg = round(median(er), 1);
  const internalRotationDeg = round(median(ir), 1);
  const measurement = {
    externalRotationDeg,
    internalRotationDeg,
    // External plus internal: the phone's roll adds to one and takes the
    // same amount off the other, so it cancels.
    totalArcDeg: round(externalRotationDeg + internalRotationDeg, 1),
    repExternalDeg: er, repInternalDeg: ir,
    externalSpreadDeg: spread(er), internalSpreadDeg: spread(ir),
    repeatabilitySpreadDeg: Math.max(spread(er), spread(ir)),
    unit: 'degrees',
    method: 'three_rep_2d_seated_hip_rotation',
    interpretation: 'Camera estimate of shin angle from true vertical at end range, filmed from the front, seated. Three external rotation reps (foot in), then three internal rotation reps (foot out). Each value is the median of its reps. Total arc = external + internal.',
    geometryVersion: 2,
  };
  const rolls = reps.map(r => r.medianRollDeg).filter(Number.isFinite);
  const evidence = {
    side, videoAspect: aspect, attemptedRepCount,
    detectedRepCount: completed.length, usableRepCount: reps.length,
    externalRepCount: er.length, internalRepCount: ir.length,
    cameraLevel: levelVerified ? 'verified' : 'camera_level_unverified',
    medianRollDeg: rolls.length ? round(median(rolls), 1) : null,
    trunkLeanRejectedRepCount,
    kneeLiftedRepCount, pelvisHikedRepCount, thighDriftedRepCount,
    maxKneeRise: round(Math.max(...reps.map(r => r.maxKneeRise || 0)), 2),
    maxTrunkTiltDeg: round(Math.max(...reps.map(r => r.maxTrunkTiltDeg || 0)), 1),
    cameraOrientation: 'guided_front_view',
  };
  const flags = [
    trunkLeanRejectedRepCount ? `${trunkLeanRejectedRepCount} rep(s) did not count because the trunk leaned` : null,
    kneeLiftedRepCount ? `Knee lifted (thigh off the table) on ${kneeLiftedRepCount} rep(s)` : null,
    pelvisHikedRepCount ? `Hip lifted off the seat on ${pelvisHikedRepCount} rep(s)` : null,
    thighDriftedRepCount ? `Thigh moved sideways on ${thighDriftedRepCount} rep(s)` : null,
  ].filter(Boolean);
  return {
    status: 'provisional_measurement', side, measurement,
    repCount: completed.length, measurableRepCount: reps.length, attemptedRepCount,
    compensations: [],
    metrics: {
      externalRotationDeg, internalRotationDeg,
      totalArcDeg: measurement.totalArcDeg,
      repExternalDeg: er, repInternalDeg: ir,
      repeatabilitySpreadDeg: measurement.repeatabilitySpreadDeg,
    },
    peakFrames,
    repResults: reps.map(r => ({ compensations: [], metrics: {
      direction: r.direction,
      ...(r.direction === 'external' ? { externalRotationDeg: r.deg } : { internalRotationDeg: r.deg }),
    } })),
    notes: `${completed.length} complete reps detected; ${reps.length} measured.${flags.length ? ` ${flags.join('; ')}: check the replay.` : ''} No clinical classification applied.`,
    evidenceQuality: {
      status: 'assessable', usableRepCount: reps.length, attemptedRepCount,
      usableIndices: reps.map(r => r.index), reasons: [],
      limitations: [
        'MediaPipe landmarks are model estimates, not anatomical markers.',
        'The shin angle is a 2D projection; it assumes the thigh points at the camera.',
        'Internal and external rotation need a level phone; total arc does not.',
        'Seated poses with the thighs toward the lens track the knee less precisely than standing.',
      ],
      hipRotationEvidence: evidence,
    },
    hipRotation: { status: 'provisional_measurement', side, measurement, evidence },
  };
}

export function findRepPeaks(frames, opts = {}) {
  if (!validSide(opts.side)) return [];
  return runRepTracker(frames, opts.side, aspectOf(opts.videoAspect), opts.primeFrames).completedReps
    .map(r => r.peakFrame).filter(Boolean);
}

/** Bilateral, descriptive result; never a movement score. */
export function consolidateViews(viewResults) {
  const flat = (Array.isArray(viewResults) ? viewResults.flat(Infinity) : []).filter(Boolean);
  const captureFor = side => {
    const matches = flat.filter(r => r.side === side && r.hipRotation);
    return matches.find(r => r.hipRotation.status === 'provisional_measurement')?.hipRotation || matches[0]?.hipRotation || null;
  };
  const left = captureFor('left');
  const right = captureFor('right');
  const summary = summarizeHipRotationSides(left, right);
  const validSides = [left, right].filter(r => r?.status === 'provisional_measurement').length;
  const complete = summary.status === 'provisional_bilateral';
  // Total arc is the same whether or not the phone was level, so its side
  // difference is always shown. Separate internal / external side
  // differences need a verified level phone on both sides.
  const levelBothSides = complete && [left, right].every(r => r.evidence?.cameraLevel === 'verified');
  const reasons = complete ? [] : [
    left?.reason || (!left ? 'left_capture_missing' : null),
    right?.reason || (!right ? 'right_capture_missing' : null),
  ].filter(Boolean);
  return {
    ...summary,
    directionDifferencesReportable: levelBothSides,
    metrics: complete ? {
      leftInternalDeg: left.measurement.internalRotationDeg,
      leftExternalDeg: left.measurement.externalRotationDeg,
      leftTotalArcDeg: left.measurement.totalArcDeg,
      rightInternalDeg: right.measurement.internalRotationDeg,
      rightExternalDeg: right.measurement.externalRotationDeg,
      rightTotalArcDeg: right.measurement.totalArcDeg,
      totalArcDifferenceDeg: summary.totalArcDifferenceDeg,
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
        'Both sides require the same camera placement and seat.',
        'No normative restriction threshold or diagnosis is applied.',
      ],
    },
  };
}
