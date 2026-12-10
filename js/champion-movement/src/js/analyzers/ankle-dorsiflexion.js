// Ankle dorsiflexion analyzer adapter for the shared movement-capture runner.
//
// The primary outcome is weight-bearing tibial inclination (shin angle from
// true vertical), measured from the knee and ankle only. The heel is checked
// against its own settled start height; the toe is a diagnostic only. The
// projected shank-foot value is a 2D review aid, not direct talocrural motion
// or a clinical diagnosis.

import { L, angleDeg, round, visible, withFrameAspect } from '../pose/geometry.js';
import {
  ANKLE_DF_SIDES,
  measureAnkleDfFrame,
  summarizeAnkleDfSides,
} from '../movement/ankle-df-measurement.js';
import { LEVEL_TOLERANCE_DEG } from '../pose/device-level.js';

const REQUIRED_VISIBILITY = 0.6;
// In a true side view the left and right hips (and shoulders) nearly overlap
// horizontally. Separation beyond this fraction of torso length means the
// athlete is rotated toward or away from the camera.
const MAX_SIDE_VIEW_HIP_SEPARATION = 0.35;
const HEEL_VISIBILITY = 0.5;
// Same running-average weight the movement screens use (analyzers/shared.js).
const PEAK_SMOOTHING = 0.4;
// A frame further than this from the smoothed curve is a tracking spike.
const SPIKE_DEG = 5;
// Two or more heel-lifted frames around a rep's end range reject that rep.
const HEEL_LIFT_FLAG_FRAMES = 2;
const TARGET_REPS = 3;
const DETECTOR_BASELINE_FRAMES = 4;
const DETECTOR_MIN_ADVANCE_DEG = 5;
const DETECTOR_RETURN_DEG = 2;
const DETECTOR_MIN_ACTIVE_FRAMES = 2;
const DETECTOR_SMOOTHING = 0.45;
const MIN_REP_DURATION_MS = 240;
const MIN_REP_GAP_MS = 500;
const PEAK_WINDOW_MS = 260;
const PEAK_BAND_DEG = 2.5;
const MIN_ASSESSABLE_REPS = 2;

const SIDE_LANDMARKS = Object.freeze({
  left: Object.freeze({
    knee: L.LEFT_KNEE,
    ankle: L.LEFT_ANKLE,
    heel: L.LEFT_HEEL,
    toe: L.LEFT_FOOT_INDEX,
  }),
  right: Object.freeze({
    knee: L.RIGHT_KNEE,
    ankle: L.RIGHT_ANKLE,
    heel: L.RIGHT_HEEL,
    toe: L.RIGHT_FOOT_INDEX,
  }),
});

function validSide(side) {
  return ANKLE_DF_SIDES.includes(side);
}

function captureAspect(videoAspect) {
  return Number.isFinite(videoAspect) && videoAspect >= 0.3 && videoAspect <= 3
    ? videoAspect
    : 1;
}

function sidePoints(landmarks, side) {
  if (!validSide(side)) return null;
  const ids = SIDE_LANDMARKS[side];
  return {
    knee: landmarks?.[ids.knee],
    ankle: landmarks?.[ids.ankle],
    heel: landmarks?.[ids.heel],
    toe: landmarks?.[ids.toe],
  };
}

function pointUsable(point) {
  return visible(point, REQUIRED_VISIBILITY)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985;
}

function requiredPoints(points) {
  return points ? [points.knee, points.ankle, points.heel] : [];
}

function requiredPointsUsable(points) {
  return !!points && pointUsable(points.knee) && pointUsable(points.ankle)
    && visible(points.heel, HEEL_VISIBILITY)
    && Number.isFinite(points.heel?.x) && Number.isFinite(points.heel?.y);
}

/**
 * Side-view check from big landmarks: in profile the two hips (and the two
 * shoulders) nearly overlap horizontally. Returns null when not visible.
 */
export function sideViewHipSeparation(landmarks, videoAspect = 1) {
  const aspect = captureAspect(videoAspect);
  const lh = landmarks?.[L.LEFT_HIP], rh = landmarks?.[L.RIGHT_HIP];
  const ls = landmarks?.[L.LEFT_SHOULDER], rs = landmarks?.[L.RIGHT_SHOULDER];
  if (![lh, rh, ls, rs].every(p => visible(p, 0.3) && Number.isFinite(p?.x) && Number.isFinite(p?.y))) {
    return null;
  }
  const midHip = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };
  const midSh = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const torso = Math.hypot((midSh.x - midHip.x) * aspect, midSh.y - midHip.y);
  if (torso < 0.05) return null;
  const hipSep = Math.abs(lh.x - rh.x) * aspect / torso;
  const shSep = Math.abs(ls.x - rs.x) * aspect / torso;
  return Math.max(hipSep, shSep);
}

function sideLabel(side) {
  return side === 'right' ? 'right' : 'left';
}

function messageForMeasurementReason(reason, side) {
  const leg = sideLabel(side);
  switch (reason) {
    case 'required_leg_landmarks_not_visible':
      return `Keep your ${leg} knee, ankle, and heel in frame.`;
    case 'heel_not_visible':
      return `Keep your ${leg} heel in view of the camera.`;
    case 'shin_not_visible_in_profile':
      return `Show the full ${leg} shin from knee to ankle.`;
    case 'heel_lifted':
      return `Keep your ${leg} heel down.`;
    case 'unreasonable_sagittal_angle':
      return `Return your ${leg} ankle to a comfortable start position.`;
    default:
      return 'Reposition the phone so the tested shin and foot are clear.';
  }
}

/**
 * Lower-leg framing gate for the shared capture runner.
 *
 * Unlike the movement screen's whole-body gate, this requires only the tested
 * knee, ankle, heel, and forefoot. `mirrored` is used only to make centering
 * instructions match what the athlete sees on screen.
 */
export function getCaptureFramingGuidance(landmarks, {
  side = 'left', videoAspect = 1, mirrored = false,
} = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right ankle to test.' };

  const points = sidePoints(landmarks, side);
  if (!requiredPointsUsable(points)) {
    return {
      ok: false,
      reasonCode: 'required_leg_landmarks_not_visible',
      msg: messageForMeasurementReason('required_leg_landmarks_not_visible', side),
    };
  }

  const xs = requiredPoints(points).map(point => point.x);
  const ys = requiredPoints(points).map(point => point.y);
  const centerX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  if (centerX > 0.82) {
    return {
      ok: false,
      reasonCode: 'tested_leg_not_centered',
      msg: mirrored ? 'Move right to center the tested ankle.' : 'Move left to center the tested ankle.',
    };
  }
  if (centerX < 0.18) {
    return {
      ok: false,
      reasonCode: 'tested_leg_not_centered',
      msg: mirrored ? 'Move left to center the tested ankle.' : 'Move right to center the tested ankle.',
    };
  }
  if (Math.min(...ys) < 0.035 || Math.max(...ys) > 0.965) {
    return {
      ok: false,
      reasonCode: 'tested_leg_near_frame_edge',
      msg: 'Step back slightly so the full tested shin and foot stay in frame.',
    };
  }

  const aspect = captureAspect(videoAspect);
  const measurement = measureAnkleDfFrame(landmarks, side, aspect);
  if (!measurement.valid) {
    return {
      ok: false,
      reasonCode: measurement.reason,
      msg: messageForMeasurementReason(measurement.reason, side),
    };
  }

  return { ok: true, msg: null };
}

/**
 * Side-profile gate from the hips and shoulders (never the foot). It rejects
 * clear rotation, but a single 2D pose stream cannot prove exact camera yaw.
 */
export function getCaptureOrientationGuidance(landmarks, {
  side = 'left', videoAspect = 1,
} = {}) {
  if (!validSide(side)) {
    return {
      ok: false,
      msg: 'Choose the left or right ankle to test.',
      audio: 'Choose the left or right ankle to test.',
    };
  }

  const separation = sideViewHipSeparation(landmarks, videoAspect);
  if (!Number.isFinite(separation) || separation > MAX_SIDE_VIEW_HIP_SEPARATION) {
    const msg = `Turn so your ${sideLabel(side)} side faces the camera and point the tested foot across the frame.`;
    return { ok: false, reasonCode: 'side_view_not_confirmed', msg, audio: msg };
  }
  return { ok: true, msg: null };
}

/**
 * Aspect-corrected angle between ankle-to-knee and heel-to-forefoot axes.
 * Using the heel-to-forefoot axis avoids treating the elevated ankle landmark
 * as the floor line and makes the value invariant to modest image rotation.
 */
export function projectedAnkleAngles(landmarks, side, videoAspect = 1) {
  const points = sidePoints(landmarks, side);
  if (!points || !Object.values(points).every(pointUsable)) return null;
  const footAxisPoint = {
    x: points.ankle.x + (points.toe.x - points.heel.x),
    y: points.ankle.y + (points.toe.y - points.heel.y),
  };
  const projectedShankFootAngleDeg = withFrameAspect(captureAspect(videoAspect), () => (
    angleDeg(points.knee, points.ankle, footAxisPoint)
  ));
  if (!Number.isFinite(projectedShankFootAngleDeg)) return null;
  return {
    projectedShankFootAngleDeg: round(projectedShankFootAngleDeg, 2),
    footReferencedDorsiflexionDeg: round(90 - projectedShankFootAngleDeg, 2),
  };
}

export function createMetricFn({ side = 'left', videoAspect = 1, getRollDeg = null } = {}) {
  const aspect = captureAspect(videoAspect);
  return landmarks => {
    if (!validSide(side)) return null;
    const rollDeg = typeof getRollDeg === 'function' ? getRollDeg() : null;
    const measured = measureAnkleDfFrame(landmarks, side, aspect, { rollDeg });
    return measured.valid ? measured.tibialInclinationDeg : null;
  };
}

/** Count a rep only after a real knee-forward excursion returns to neutral. */
// A rep signal needs only the near-side knee and ankle, like other Champion
// movement counters. Heel/toe reliability belongs to MEASUREMENT validation,
// not to deciding whether a knee-forward-and-return cycle occurred.
const REP_VISIBILITY = 0.25;

/**
 * A weight-bearing half-kneeling ankle test must NOT start while the athlete
 * is still standing or descending to the floor. Require the non-tested knee
 * close to the floor beside the tested ankle and clearly BELOW the tested
 * knee. A poorly tracked support knee delays capture; it never creates a rep.
 * This is a capture-start position cue, NOT a measurement validity check.
 */
// Smallest tested shin (as a fraction of picture height) the start gate accepts.
const MIN_START_SHIN_DROP = 0.08;

export function isAnkleHalfKneelingReady(landmarks, side) {
  const ids = SIDE_LANDMARKS[side];
  if (!ids) return false;
  const knee = landmarks?.[ids.knee];
  const ankle = landmarks?.[ids.ankle];
  const otherKnee = landmarks?.[side === 'left' ? L.RIGHT_KNEE : L.LEFT_KNEE];
  if (![knee, ankle, otherKnee].every(point =>
    visible(point, 0.18) && Number.isFinite(point?.x)
    && Number.isFinite(point?.y) && point.y >= 0.015 && point.y <= 0.985)) {
    return false;
  }
  // Sized to the athlete, not the frame. These were fixed fractions of the
  // picture height (0.12 / 0.13 / 0.12), which only pass when the shin fills
  // ~20% of the frame: an athlete set up further back, with a shin ~12% of
  // the frame, was held at "Get on your right knee…" in a correct half
  // kneel (Nov 16, 2026).
  const shinDrop = ankle.y - knee.y;
  return shinDrop >= MIN_START_SHIN_DROP
    && otherKnee.y - knee.y >= 0.6 * shinDrop
    && Math.abs(ankle.y - otherKnee.y) <= 0.6 * shinDrop;
}

/** Shared runner hook: the verified start position for this test. */
export function isStartPositionReady(landmarks, side) {
  return isAnkleHalfKneelingReady(landmarks, side);
}

/**
 * A geometric (motion-independent) forward direction: in half kneeling, the
 * tested ankle sits in front of the body and the support (other) knee is
 * planted behind it. The tested knee travels further in that SAME direction
 * during a genuine forward rock. This can be read from a single frame and is
 * never wrong because a neutral baseline was learned late or from a noisy
 * moment — unlike inferring direction from the first large excursion.
 */
function geometricForwardSign(ankle, otherKnee, aspect) {
  if (!visible(otherKnee, REP_VISIBILITY) || !Number.isFinite(otherKnee?.x)
      || otherKnee.x < 0.015 || otherKnee.x > 0.985) return null;
  const fromSupport = (ankle.x - otherKnee.x) * aspect;
  return Math.abs(fromSupport) > 0.02 ? Math.sign(fromSupport) : null;
}

function shankPoseForRep(landmarks, side, aspect) {
  const ids = SIDE_LANDMARKS[side];
  if (!ids) return null;
  const knee = landmarks?.[ids.knee], ankle = landmarks?.[ids.ankle];
  if (![knee, ankle].every(point =>
    visible(point, REP_VISIBILITY)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985)) return null;
  const up = ankle.y - knee.y;
  const dx = (knee.x - ankle.x) * aspect;
  if (up < 0.065 || Math.hypot(dx, up) < 0.11) return null;
  const heel = landmarks?.[ids.heel];
  const heelY = visible(heel, HEEL_VISIBILITY) && Number.isFinite(heel?.y)
    && heel.y >= 0.015 && heel.y <= 0.985 ? heel.y : null;
  const otherKnee = landmarks?.[side === 'left' ? L.RIGHT_KNEE : L.LEFT_KNEE];
  return {
    angle: Math.atan2(dx, up) * 180 / Math.PI,
    kneeY: knee.y, ankleY: ankle.y, heelY,
    geometricForwardSign: geometricForwardSign(ankle, otherKnee, aspect),
  };
}

// A half-kneeling setup move can change the shank angle and then return
// without being an ankle rock. A large vertical displacement of the tested
// knee or ankle means the athlete is changing position, not completing a
// planted-foot movement. These are conservative screen-relative guards;
// neither is used to accept an angle measurement.
const MAX_REP_KNEE_VERTICAL_SHIFT = 0.08;
const MAX_REP_ANKLE_VERTICAL_SHIFT = 0.05;


/**
 * Shared state machine for live and replay-based ankle rep detection.
 * Learns a knee/ankle neutral baseline and selects movement direction from
 * the FIRST clear knee/ankle excursion after settling into half kneeling,
 * and counts only a forward movement followed by a return near baseline.
 * The forefoot landmark is NEVER used for deciding rep direction because
 * MediaPipe can place it under the shoe in a side view. Invalid shank frames
 * are skipped; missing heel/toe frames do not interrupt live counting.
 * An individual full rep counts once.
 */
export function createRepDetector({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = captureAspect(videoAspect);
  let baselineSamples = [];
  let baseline = null;
  let baselineKneeY = null;
  let baselineAnkleY = null;
  let baselineHeelY = null;
  let forwardSign = null;
  let ema = 0;
  let state = 'idle';
  let activeFrames = 0;
  let count = 0;
  let activeStartT = null;
  let peak = null;
  let peakExcursion = -Infinity;
  const completedReps = [];
  // Evidence-only counters; they must never influence the counting decisions.
  let examinedFrames = 0;
  let lostShankFrames = 0;
  let postureResets = 0;
  let forwardStarts = 0;

  return {
    tick(landmarks, _worldLandmarks = null, frame = null) {
      if (count >= TARGET_REPS) return count;
      examinedFrames++;
      const pose = shankPoseForRep(landmarks, side, aspect);
      if (!pose) { lostShankFrames++; return count; }
      // Lock the geometric forward sign as soon as the support knee is seen,
      // even before a baseline settles. Once locked it is never recomputed:
      // a momentary bad support-knee read must not flip direction mid-side.
      if (forwardSign === null && pose.geometricForwardSign !== null) {
        forwardSign = pose.geometricForwardSign;
      }
      const raw = pose.angle;
      if (!Number.isFinite(baseline)) {
        baselineSamples.push(pose);
        if (baselineSamples.length >= DETECTOR_BASELINE_FRAMES) {
          // Four moving frames are not a neutral pose. Slide the window
          // until the knee, ankle and shank angle have settled.
          const spread = key => {
            const values = baselineSamples.map(sample => sample[key]);
            return Math.max(...values) - Math.min(...values);
          };
          if (spread('kneeY') <= 0.025
              && spread('ankleY') <= 0.025
              && spread('angle') <= 3) {
            baseline = median(baselineSamples.map(sample => sample.angle));
            baselineKneeY = median(baselineSamples.map(sample => sample.kneeY));
            baselineAnkleY = median(baselineSamples.map(sample => sample.ankleY));
            // Settled heel height for the relative heel-lift check. Needs at
            // least two frames with a visible heel; otherwise unknown.
            const heelYs = baselineSamples.map(sample => sample.heelY).filter(Number.isFinite);
            baselineHeelY = heelYs.length >= 2 ? median(heelYs) : null;
            baselineSamples = [];
          } else {
            baselineSamples.shift();
          }
        }
        return count;
      }

      if (Math.abs(pose.kneeY - baselineKneeY) > MAX_REP_KNEE_VERTICAL_SHIFT
          || Math.abs(pose.ankleY - baselineAnkleY) > MAX_REP_ANKLE_VERTICAL_SHIFT) {
        // An athlete entering/leaving half kneeling must NOT advance the
        // counter. Relearn the settled start pose on subsequent frames.
        // Already completed reps from this side are retained.
        postureResets++;
        baseline = null;
        baselineKneeY = null;
        baselineAnkleY = null;
        baselineHeelY = null;
        baselineSamples = [];
        forwardSign = null;
        ema = 0;
        state = 'idle';
        activeFrames = 0;
        activeStartT = null;
        peak = null;
        peakExcursion = -Infinity;
        return count;
      }

      const delta = raw - baseline;
      // Fallback ONLY when the support knee was never visible (so the
      // geometric sign above never locked): infer direction from the first
      // clear excursion, same as before. Kept fixed once set either way.
      if (forwardSign === null && Math.abs(delta) >= DETECTOR_MIN_ADVANCE_DEG) {
        forwardSign = Math.sign(delta);
      }
      if (forwardSign === null) return count;
      const excursion = delta * forwardSign;
      ema = DETECTOR_SMOOTHING * excursion + (1 - DETECTOR_SMOOTHING) * ema;

      if (state === 'idle') {
        if (ema >= DETECTOR_MIN_ADVANCE_DEG) {
          state = 'active';
          forwardStarts++;
          activeFrames = 1;
          activeStartT = Number.isFinite(frame?.t) ? frame.t : null;
          peak = frame;
          peakExcursion = excursion;
        }
      } else {
        if (ema >= DETECTOR_MIN_ADVANCE_DEG) activeFrames++;
        if (excursion > peakExcursion) {
          peakExcursion = excursion;
          peak = frame;
        }
        if (ema <= DETECTOR_RETURN_DEG) {
          if (activeFrames >= DETECTOR_MIN_ACTIVE_FRAMES) {
            count++;
            if (peak) completedReps.push({
              peakFrame: peak,
              durationMs: Number.isFinite(frame?.t) && activeStartT !== null
                ? frame.t - activeStartT : null,
              // Image direction of knee travel and the settled heel height
              // in force for this rep; used by the measurement, never by
              // the counting decisions above.
              forwardSign,
              heelBaselineY: baselineHeelY,
              ankleBaselineY: baselineAnkleY,
            });
          }
          state = 'idle';
          activeFrames = 0;
          activeStartT = null;
          peak = null;
          peakExcursion = -Infinity;
        }
      }
      return count;
    },
    get count() { return count; },
    get ready() { return Number.isFinite(baseline); },
    get completedReps() { return completedReps; },
    get forwardSign() { return forwardSign; },
    get heelBaselineY() { return baselineHeelY; },
    get ankleBaselineY() { return baselineAnkleY; },
    get diagnostics() {
      return {
        examinedFrames,
        lostShankFrames,
        postureResets,
        forwardStarts,
        awaitingReturn: state === 'active',
      };
    },
    reset() {
      baselineSamples = [];
      baseline = null;
      baselineKneeY = null;
      baselineAnkleY = null;
      baselineHeelY = null;
      forwardSign = null;
      ema = 0;
      state = 'idle';
      activeFrames = 0;
      count = 0;
      activeStartT = null;
      peak = null;
      peakExcursion = -Infinity;
      completedReps.length = 0;
      examinedFrames = 0;
      lostShankFrames = 0;
      postureResets = 0;
      forwardStarts = 0;
    },
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function measureOpts(frame, rep) {
  return {
    forwardSign: rep?.forwardSign ?? null,
    heelBaselineY: rep?.heelBaselineY ?? null,
    ankleBaselineY: rep?.ankleBaselineY ?? null,
    rollDeg: Number.isFinite(frame?.roll) ? frame.roll : null,
  };
}

// Zero-lag version of the movement screens' running average: smooth forward,
// then backward, so the end-range peak is not shifted or flattened by lag.
function smoothForwardBackward(values, alpha = PEAK_SMOOTHING) {
  if (values.length < 3) return [...values];
  const forward = [];
  let ema = null;
  for (const value of values) {
    ema = ema === null ? value : alpha * value + (1 - alpha) * ema;
    forward.push(ema);
  }
  const out = new Array(values.length);
  ema = null;
  for (let i = forward.length - 1; i >= 0; i--) {
    ema = ema === null ? forward[i] : alpha * forward[i] + (1 - alpha) * ema;
    out[i] = ema;
  }
  return out;
}

/**
 * Evidence-only summary for the validation pilot: how many recorded frames
 * passed the measurement checks, and why the rest were rejected. Uses the
 * same knee-travel direction and heel baseline as the measurement. Stores
 * only counts: no pictures or raw landmarks are added to results.
 */
export function summarizeCaptureFrameQuality(frames, { side, videoAspect = 1, primeFrames = [] } = {}) {
  const samples = Array.isArray(frames) ? frames : [];
  if (!validSide(side)) return {
    sampledFrames: samples.length, validFrames: 0, rejectedReasons: {},
    mostCommonRejection: null, medianTrackedFootPitchDeg: null,
    levelVerifiedFrames: 0,
  };
  const aspect = captureAspect(videoAspect);
  const tracker = runRepTracker(samples, side, aspect, primeFrames);
  const reference = {
    forwardSign: tracker.completedReps[0]?.forwardSign ?? tracker.forwardSign,
    heelBaselineY: tracker.completedReps[0]?.heelBaselineY ?? tracker.heelBaselineY,
    ankleBaselineY: tracker.completedReps[0]?.ankleBaselineY ?? tracker.ankleBaselineY,
  };
  const rejectedReasons = {};
  const observedFootPitches = [];
  let validFrames = 0;
  let levelVerifiedFrames = 0;
  for (const frame of samples) {
    const measurement = measureAnkleDfFrame(frame?.lm, side, aspect, measureOpts(frame, reference));
    if (Number.isFinite(measurement.footPitchDeg)) {
      observedFootPitches.push(measurement.footPitchDeg);
    }
    if (Number.isFinite(frame?.roll) && Math.abs(frame.roll) <= LEVEL_TOLERANCE_DEG) {
      levelVerifiedFrames += 1;
    }
    if (measurement.valid) {
      validFrames += 1;
    } else {
      const reason = measurement.reason || 'unrecognized_quality_failure';
      rejectedReasons[reason] = (rejectedReasons[reason] || 0) + 1;
    }
  }
  const sortedReasons = Object.entries(rejectedReasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    sampledFrames: samples.length,
    validFrames,
    rejectedReasons,
    mostCommonRejection: sortedReasons[0]?.[0] || null,
    // Image-relative heel–toe tilt: a diagnostic only. It never accepts or
    // rejects a frame and does NOT determine heel lift.
    medianTrackedFootPitchDeg: observedFootPitches.length
      ? round(median(observedFootPitches), 1) : null,
    levelVerifiedFrames,
  };
}

function runRepTracker(frames, side, aspect, primeFrames = []) {
  // Re-run the SAME knee/ankle state machine on the saved landmarks. The
  // number of completed reps is independent of whether a frame's heel
  // evidence is good enough to support a measured angle.
  const tracker = createRepDetector({ side, videoAspect: aspect });
  // Prime with the verified pre-recording held position (same landmarks the
  // live capture used to prime its own tracker) so this independent
  // reconstruction doesn't have to relearn a neutral baseline from scratch —
  // which, replaying motion-only frames, could otherwise settle on whatever
  // position happens to look momentarily still, including an end-range pause.
  for (const lm of Array.isArray(primeFrames) ? primeFrames : []) {
    if (lm?.length >= 33) tracker.tick(lm);
  }
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (frame?.lm?.length >= 33) tracker.tick(frame.lm, frame.wlm, frame);
  }
  return tracker;
}

function detectRepPeaks(frames, side, aspect, primeFrames = []) {
  return runRepTracker(frames, side, aspect, primeFrames).completedReps;
}

/**
 * Measure one rep's end range: frames within PEAK_WINDOW_MS of the detector's
 * peak, measured with that rep's knee-travel direction, heel baseline and
 * per-frame phone roll. A risen ankle flags a possible heel lift; it never
 * rejects the rep.
 */
function measurePeak(frames, rep, side, aspect) {
  const peakT = rep.peakFrame.t;
  const windowFrames = (Array.isArray(frames) ? frames : [])
    .filter(frame => frame?.lm?.length >= 33 && Number.isFinite(frame.t)
      && Math.abs(frame.t - peakT) <= PEAK_WINDOW_MS)
    .sort((a, b) => a.t - b.t)
    .map(frame => ({ frame, measured: measureAnkleDfFrame(frame.lm, side, aspect, measureOpts(frame, rep)) }));
  const candidates = windowFrames.filter(sample => sample.measured.valid);
  if (!candidates.length) return null;
  // The smoother (same weight as the movement screens) is used only to spot
  // single-frame tracking spikes. The reported value is the median of the RAW
  // angles at end range, so a brief end-range touch is not biased low by lag.
  const raw = candidates.map(s => s.measured.tibialInclinationDeg);
  const smoothed = smoothForwardBackward(raw);
  const steady = candidates
    .map((sample, i) => ({ ...sample, angle: raw[i], spike: Math.abs(raw[i] - smoothed[i]) > SPIKE_DEG }));
  const pool = steady.some(s => !s.spike) ? steady.filter(s => !s.spike) : steady;
  const peakAngle = Math.max(...pool.map(s => s.angle));
  const nearPeak = pool.filter(sample => sample.angle >= peakAngle - PEAK_BAND_DEG);
  if (!nearPeak.length) return null;
  const projected = nearPeak
    .map(sample => projectedAnkleAngles(sample.frame.lm, side, aspect))
    .filter(Boolean);
  const pitches = nearPeak.map(s => s.measured.footPitchDeg).filter(Number.isFinite);
  const rolls = nearPeak.map(s => s.frame.roll).filter(Number.isFinite);
  const levelVerified = rolls.length === nearPeak.length
    && rolls.every(roll => Math.abs(roll) <= LEVEL_TOLERANCE_DEG);
  const heelRises = nearPeak.map(s => s.measured.heelRiseShinFraction).filter(Number.isFinite);
  const ankleRises = nearPeak.map(s => s.measured.ankleRiseShinFraction).filter(Number.isFinite);
  return {
    tibialInclinationDeg: round(median(nearPeak.map(s => s.angle)), 1),
    projectedShankFootAngleDeg: projected.length
      ? round(median(projected.map(value => value.projectedShankFootAngleDeg)), 1) : null,
    footReferencedDorsiflexionDeg: projected.length
      ? round(median(projected.map(value => value.footReferencedDorsiflexionDeg)), 1) : null,
    medianFootPitchDeg: pitches.length ? round(median(pitches), 1) : null,
    maxHeelRiseShinFraction: heelRises.length ? round(Math.max(...heelRises), 3) : null,
    maxAnkleRiseShinFraction: ankleRises.length ? round(Math.max(...ankleRises), 3) : null,
    // Two or more end-range frames with the ankle risen: flag, never reject.
    heelLiftSuspected: nearPeak.filter(s => s.measured.heelLiftSuspected).length >= HEEL_LIFT_FLAG_FRAMES,
    heelCheck: Number.isFinite(rep.ankleBaselineY) ? 'tracked' : 'heel_baseline_unavailable',
    levelVerified,
    medianRollDeg: rolls.length ? round(median(rolls), 1) : null,
    peakTimeMs: peakT,
    stableWindowMs: {
      start: nearPeak[0].frame.t,
      end: nearPeak.at(-1).frame.t,
    },
  };
}

function insufficientResult({ side, attemptedRepCount, reason, notes, repCount = 0, usableRepCount = 0, peakFrames = [] }) {
  return {
    status: 'insufficient_evidence', side, measurement: null,
    repCount, measurableRepCount: usableRepCount, attemptedRepCount,
    compensations: [], metrics: {}, peakFrames, repResults: [],
    notes,
    evidenceQuality: {
      status: 'insufficient_evidence', usableRepCount,
      attemptedRepCount, reasons: [reason],
      limitations: [
        'Heel contact cannot be verified from pose landmarks alone.',
        'Camera yaw and foot turnout can change a projected 2D angle.',
      ],
    },
    ankleDf: {
      status: 'insufficient_evidence', side, reason,
      measurement: null,
      evidence: { side, attemptedRepCount, detectedRepCount: repCount },
    },
  };
}

/** Analyze three knee-forward-and-return cycles captured from the side. */
export function analyzeView(frames, view, opts = {}) {
  const side = opts.side;
  const attemptedRepCount = Number.isFinite(opts.attemptedRepCount)
    ? opts.attemptedRepCount
    : TARGET_REPS;

  if (view !== 'side' || !validSide(side)) {
    const reason = view !== 'side' ? 'side_view_required' : 'invalid_side';
    return insufficientResult({
      side, attemptedRepCount, reason,
      notes: view !== 'side'
        ? 'Ankle dorsiflexion requires a side view.'
        : 'Choose a left or right test side.',
    });
  }

  const provenanceConfirmsSide = opts.captureProvenance?.status === 'confirmed'
    && opts.captureProvenance?.view === 'side'
    && (!opts.captureProvenance?.side || opts.captureProvenance.side === side);
  const sideViewConfirmed = opts.sideViewConfirmed === true || provenanceConfirmsSide;
  const aspect = captureAspect(opts.videoAspect);
  const completed = detectRepPeaks(frames, side, aspect, opts.primeFrames);
  const peakFrames = completed.map(rep => rep.peakFrame);

  if (opts.heelConfirmed !== true || !sideViewConfirmed) {
    return {
      status: 'confirmation_required', side, measurement: null,
      repCount: peakFrames.length, measurableRepCount: 0, attemptedRepCount,
      compensations: [], metrics: {}, peakFrames, repResults: [],
      notes: 'Confirm that the tested heel stayed down and the foot remained side-on before accepting this capture.',
      evidenceQuality: {
        status: 'insufficient_evidence', usableRepCount: 0,
        attemptedRepCount, reasons: ['heel_and_side_view_confirmation_required'],
        limitations: [
          'Heel contact cannot be verified from pose landmarks alone.',
          'Camera yaw and foot turnout can change a projected 2D angle.',
        ],
      },
      ankleDf: {
        status: 'confirmation_required', side,
        reason: 'heel_and_side_view_confirmation_required', measurement: null,
        evidence: { side, attemptedRepCount, detectedRepCount: peakFrames.length },
      },
    };
  }

  // Clinical evidence is deliberately stricter than rep detection.
  // Preserve the original timing and full foot-based measurement checks.
  let previousEligiblePeakT = -Infinity;
  const repMeasurements = completed.map((rep, index) => {
    const at = rep.peakFrame?.t;
    if (!Number.isFinite(rep.durationMs) || rep.durationMs < MIN_REP_DURATION_MS
        || !Number.isFinite(at) || at - previousEligiblePeakT < MIN_REP_GAP_MS) return null;
    const measurement = measurePeak(frames, rep, side, aspect);
    if (!measurement) return null;
    previousEligiblePeakT = at;
    return { ...measurement, index };
  }).filter(Boolean);
  if (repMeasurements.length < MIN_ASSESSABLE_REPS) {
    return insufficientResult({
      side, attemptedRepCount,
      reason: 'not_enough_valid_peak_measurements',
      notes: `${peakFrames.length} complete knee-forward reps detected, but only ${repMeasurements.length} had a clear knee, ankle and heel at end range. Keep the heel down and the shin in view, then redo this side.`,
      repCount: peakFrames.length,
      usableRepCount: repMeasurements.length,
      peakFrames,
    });
  }

  const repAnglesDeg = repMeasurements.map(rep => rep.tibialInclinationDeg);
  const tibialInclinationDeg = round(median(repAnglesDeg), 1);
  const projectedValues = repMeasurements
    .map(rep => rep.projectedShankFootAngleDeg).filter(Number.isFinite);
  const footReferencedValues = repMeasurements
    .map(rep => rep.footReferencedDorsiflexionDeg).filter(Number.isFinite);
  const measurement = {
    tibialInclinationDeg,
    peakTibialInclinationDeg: round(Math.max(...repAnglesDeg), 1),
    repAnglesDeg,
    repeatabilitySpreadDeg: round(Math.max(...repAnglesDeg) - Math.min(...repAnglesDeg), 1),
    projectedShankFootAngleDeg: projectedValues.length
      ? round(median(projectedValues), 1) : null,
    footReferencedDorsiflexionDeg: footReferencedValues.length
      ? round(median(footReferencedValues), 1) : null,
    unit: 'degrees',
    method: 'three_rep_2d_weight_bearing_tibial_inclination',
    interpretation: 'Three-rep camera estimate of shin angle from vertical; not direct ankle ROM.',
    projectedAngleMethod: '2d_ankle_to_knee_vs_heel_to_foot_index',
    // v5: knee/ankle only, knee-travel direction, ankle-rise heel-lift flag,
    // phone-roll correction; toe is diagnostic only.
    geometryVersion: 5,
  };
  const levelVerified = repMeasurements.every(rep => rep.levelVerified);
  const heelLiftSuspectedReps = repMeasurements.filter(rep => rep.heelLiftSuspected).length;
  const heelTracked = repMeasurements.every(rep => rep.heelCheck === 'tracked');
  const evidence = {
    side, videoAspect: aspect,
    attemptedRepCount, detectedRepCount: peakFrames.length,
    usableRepCount: repMeasurements.length,
    heelLiftSuspectedRepCount: heelLiftSuspectedReps,
    // Label only: says whether the athlete was asked to confirm heel contact
    // (the post-capture sheet) or the capture was accepted on tracking alone.
    heelContact: opts.heelConfirmationSource === 'guided_capture_gate_no_prompt'
      ? (heelLiftSuspectedReps ? 'possible_lift_tracked_only' : heelTracked ? 'tracked_only' : 'not_tracked')
      : heelLiftSuspectedReps ? 'possible_lift_athlete_confirmed'
        : heelTracked ? 'tracked_and_athlete_confirmed' : 'athlete_confirmed',
    heelCheck: heelTracked ? 'tracked' : 'heel_baseline_unavailable',
    cameraOrientation: 'guided_and_athlete_confirmed',
    cameraLevel: levelVerified ? 'verified' : 'camera_level_unverified',
  };
  const ankleDf = { status: 'provisional_measurement', side, measurement, evidence };
  const metrics = {
    tibialInclinationDeg: measurement.tibialInclinationDeg,
    peakTibialInclinationDeg: measurement.peakTibialInclinationDeg,
    repAnglesDeg,
    repeatabilitySpreadDeg: measurement.repeatabilitySpreadDeg,
    projectedShankFootAngleDeg: measurement.projectedShankFootAngleDeg,
    footReferencedDorsiflexionDeg: measurement.footReferencedDorsiflexionDeg,
  };
  const repResults = repMeasurements.map(rep => ({
    compensations: [],
    metrics: {
      tibialInclinationDeg: rep.tibialInclinationDeg,
      projectedShankFootAngleDeg: rep.projectedShankFootAngleDeg,
      footReferencedDorsiflexionDeg: rep.footReferencedDorsiflexionDeg,
    },
  }));

  return {
    status: 'provisional_measurement', side,
    measurement,
    repCount: peakFrames.length, measurableRepCount: repMeasurements.length,
    attemptedRepCount,
    compensations: [], metrics,
    peakFrames, repResults,
    notes: `${peakFrames.length} complete reps detected; ${repMeasurements.length} measured.${heelLiftSuspectedReps ? ` Possible heel lift on ${heelLiftSuspectedReps} rep(s); angle shown, check the replay.` : ''} No clinical classification applied.`,
    evidenceQuality: {
      status: 'assessable', usableRepCount: repMeasurements.length,
      attemptedRepCount,
      usableIndices: repMeasurements.map(rep => rep.index), reasons: [],
      limitations: [
        'MediaPipe landmarks are model estimates, not anatomical markers.',
        'Shin angle is a 2D projection; foot turnout or camera yaw can distort it.',
        'Heel contact is inferred from ankle height relative to its start and requires explicit confirmation.',
      ],
      ankleEvidence: evidence,
    },
    ankleDf,
  };
}

export function findRepPeaks(frames, opts = {}) {
  if (!validSide(opts.side)) return [];
  return detectRepPeaks(frames, opts.side, captureAspect(opts.videoAspect), opts.primeFrames)
    .map(rep => rep.peakFrame);
}

/** Persistence-friendly descriptive bilateral result; never a movement score. */
export function consolidateViews(viewResults) {
  const flat = (Array.isArray(viewResults) ? viewResults.flat(Infinity) : [])
    .filter(Boolean);
  const captureFor = side => {
    const matches = flat.filter(result => result.side === side && result.ankleDf);
    return matches.find(result => result.ankleDf.status === 'provisional_measurement')?.ankleDf
      || matches[0]?.ankleDf
      || null;
  };
  const left = captureFor('left');
  const right = captureFor('right');
  const summary = summarizeAnkleDfSides(left, right);
  // Left–right difference is shown only when both sides were measured with
  // a verified level phone; otherwise the camera tilt could explain it.
  const levelVerifiedBothSides = [left, right].every(result =>
    result?.status === 'provisional_measurement'
    && result?.evidence?.cameraLevel === 'verified');
  const validSides = [left, right].filter(result => result?.status === 'provisional_measurement').length;
  const reasons = summary.status === 'provisional_bilateral'
    ? []
    : [
        left?.reason || (!left ? 'left_capture_missing' : null),
        right?.reason || (!right ? 'right_capture_missing' : null),
      ].filter(Boolean);
  const evidenceStatus = summary.status === 'provisional_bilateral'
    ? 'assessable'
    : 'insufficient_evidence';
  const requiredViewCount = 2;
  const insufficientViewCount = requiredViewCount - validSides;

  return {
    ...summary,
    levelVerifiedBothSides,
    differenceReportable: summary.status === 'provisional_bilateral' && levelVerifiedBothSides,
    metrics: summary.status === 'provisional_bilateral' ? {
      leftTibialInclinationDeg: left.measurement.tibialInclinationDeg,
      rightTibialInclinationDeg: right.measurement.tibialInclinationDeg,
      differenceDeg: summary.differenceDeg,
    } : {},
    compensations: [],
    assessableViewCount: validSides,
    requiredViewCount,
    insufficientViewCount,
    reasons,
    evidenceQuality: {
      status: evidenceStatus,
      assessableViewCount: validSides,
      requiredViewCount,
      insufficientViewCount,
      reasons,
      limitations: [
        'Both sides require the same camera placement and test setup.',
        'No normative restriction threshold or diagnosis is applied.',
      ],
    },
  };
}
