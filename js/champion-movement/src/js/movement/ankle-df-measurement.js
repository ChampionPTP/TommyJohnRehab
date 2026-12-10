// Internal single-iPhone, side-view weight-bearing ankle dorsiflexion pilot.
// Measures sagittal tibial inclination with the foot planted, NOT true talocrural
// joint ROM and NOT knee-to-wall distance. Never use it to change primary scores.
import { L, round, visible } from '../pose/geometry.js';

export const ANKLE_DF_CAPTURE_MS = 7000;
export const ANKLE_DF_SAMPLE_MS = 150;
export const ANKLE_DF_SIDES = Object.freeze(['left', 'right']);

// A side that measures under this shin angle is "limited": the program then
// adds ankle mobility work (js/programs/champion-methods.js rampTags).
// 35 deg sits in the range the weight-bearing lunge literature uses for a
// restricted ankle (under 30 deg to under about 36.5 deg). It is one number on
// purpose, so it can be moved once the camera reading has been compared with
// an inclinometer (Anthony, Dec 5 2026: "if we dont have one, lets create it").
export const ANKLE_DF_LIMITED_DEG = 35;
// More than this between the two sides also adds ankle mobility work, even
// when both sides clear the cutoff (Anthony, Dec 5 2026). It only counts when
// both sides were measured with a verified level phone: the athlete turns
// around between sides, so a tilted phone adds to one side and takes from the
// other. That is the same rule that decides whether the difference is shown.
export const ANKLE_DF_SIDE_DIFFERENCE_DEG = 5;

/**
 * Which sides of a saved ankle test measured under the cutoff.
 * Returns null when no side was measured (test not done / needs recapture),
 * so "not tested" is never read as "not limited".
 */
export function ankleDfLimited(result) {
  const deg = side => {
    const v = result?.[side]?.measurement?.tibialInclinationDeg;
    return Number.isFinite(v) ? v : null;
  };
  const leftDeg = deg('left');
  const rightDeg = deg('right');
  if (leftDeg == null && rightDeg == null) return null;
  const limitedSides = [['left', leftDeg], ['right', rightDeg]]
    .filter(([, v]) => v != null && v < ANKLE_DF_LIMITED_DEG).map(([side]) => side);
  const differenceDeg = leftDeg != null && rightDeg != null ? Math.abs(leftDeg - rightDeg) : null;
  const uneven = differenceDeg != null && result?.differenceReportable === true
    && differenceDeg > ANKLE_DF_SIDE_DIFFERENCE_DEG;
  return {
    leftDeg, rightDeg, limitedSides, limited: limitedSides.length > 0, cutoffDeg: ANKLE_DF_LIMITED_DEG,
    differenceDeg, uneven,
  };
}

const VISIBLE = 0.6;
const HEEL_VISIBLE = 0.5;
const MIN_VALID_FRAMES = 6;
const MIN_CAPTURE_SPAN_MS = 900;
const MIN_HOLD_SPAN_MS = 250;
const MAX_HOLD_SPAN_MS = 1400;
const MAX_HOLD_SPREAD_DEG = 5;
// A rep is rejected when the heel rises more than this fraction of shin
// length above its own settled starting position (~1.5 cm on an adult).
// Heel lift is judged from the ANKLE point rising above its settled start
// height. A real heel lift pivots the foot on the forefoot and carries the
// ankle up with it; a shin rotating over a planted foot does not move the
// ankle. The pose model's heel point is not used for this: it swings upward
// with the shin (it read as "lifted" on a flat foot at ~30 deg, Nov 14 2026).
export const MAX_ANKLE_RISE_SHIN_FRACTION = 0.04;

const indices = side => side === 'left'
  ? [L.LEFT_KNEE, L.LEFT_ANKLE, L.LEFT_HEEL, L.LEFT_FOOT_INDEX]
  : [L.RIGHT_KNEE, L.RIGHT_ANKLE, L.RIGHT_HEEL, L.RIGHT_FOOT_INDEX];

function validPoint(point, minVisibility = VISIBLE) {
  return visible(point, minVisibility)
    && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985;
}

function median(numbers) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

/**
 * A SINGLE projected video frame: the shin's (knee→ankle) tilt from vertical,
 * the same quantity an inclinometer on the tibial crest reads in the
 * weight-bearing lunge test.
 *
 * The toe (foot index) landmark is NOT required and never accepts or rejects
 * a frame: MediaPipe often places it under the shoe in a side view. It is
 * recorded only as a diagnostic (`footPitchDeg`).
 *
 * opts.forwardSign   +1/-1: image direction the knee travels (from the rep
 *                    detector). Without it the toe is used if visible,
 *                    otherwise the unsigned tilt is reported.
 * opts.heelBaselineY settled heel height (normalized y) before the reps. When
 *                    given, a heel rise beyond MAX_HEEL_RISE_SHIN_FRACTION of
 *                    shin length rejects the frame.
 * opts.rollDeg       phone roll from the motion sensor (see device-level.js);
 *                    corrects the image vertical to true vertical.
 */
export function measureAnkleDfFrame(landmarks, side, aspectRatio, opts = {}) {
  if (!ANKLE_DF_SIDES.includes(side)) throw new RangeError('Side must be left or right.');
  if (!Number.isFinite(aspectRatio) || aspectRatio < 0.3 || aspectRatio > 3) {
    return { valid: false, reason: 'invalid_video_aspect' };
  }
  const { forwardSign = null, heelBaselineY = null, ankleBaselineY = null, rollDeg = null } = opts || {};
  const [knee, ankle, heel, toe] = indices(side).map(i => landmarks?.[i]);
  if (!validPoint(knee) || !validPoint(ankle)) {
    return { valid: false, reason: 'required_leg_landmarks_not_visible' };
  }
  if (!validPoint(heel, HEEL_VISIBLE)) {
    return { valid: false, reason: 'heel_not_visible' };
  }
  const shankDx = (knee.x - ankle.x) * aspectRatio;
  const shankUp = ankle.y - knee.y;
  const shinLength = Math.hypot(shankDx, shankUp);
  // 0.09 (was 0.11): about 115 px of shin on a 1280-px-tall picture, roughly
  // half a degree per pixel. 0.11 sat right at the size of an athlete set up
  // a few steps back from a propped phone (Nov 16, 2026).
  if (shankUp < 0.065 || shinLength < 0.09) {
    return { valid: false, reason: 'shin_not_visible_in_profile' };
  }

  // Toe: diagnostic only.
  let footPitchDeg = null;
  let toeSign = 0;
  if (validPoint(toe, HEEL_VISIBLE)) {
    const footDx = (toe.x - heel.x) * aspectRatio;
    const footDy = toe.y - heel.y;
    if (Math.abs(footDx) > 1e-6) {
      footPitchDeg = round(Math.abs(Math.atan2(footDy, Math.abs(footDx)) * 180 / Math.PI), 2);
      toeSign = Math.sign(footDx);
    }
  }

  // Heel-point rise: diagnostic only, never decides anything (see above).
  let heelRiseShinFraction = null;
  if (Number.isFinite(heelBaselineY)) {
    // Image y grows downward, so a rising point has a smaller y.
    heelRiseShinFraction = (heelBaselineY - heel.y) / shinLength;
  }
  // Ankle rise flags a possible heel lift. It never rejects the frame: the
  // athlete also confirms heel contact by hand, so the angle is still shown.
  let ankleRiseShinFraction = null;
  let heelLiftSuspected = false;
  if (Number.isFinite(ankleBaselineY)) {
    ankleRiseShinFraction = (ankleBaselineY - ankle.y) / shinLength;
    heelLiftSuspected = ankleRiseShinFraction > MAX_ANKLE_RISE_SHIN_FRACTION;
  }

  const imageAngleDeg = Math.atan2(shankDx, shankUp) * 180 / Math.PI;
  const rollCorrected = Number.isFinite(rollDeg);
  // rollDeg is where TRUE vertical appears in the image (device-level.js),
  // so a truly vertical shin reads imageAngle === rollDeg.
  const trueAngleDeg = rollCorrected ? imageAngleDeg - rollDeg : imageAngleDeg;
  const sign = forwardSign === 1 || forwardSign === -1 ? forwardSign : toeSign;
  const tibialInclinationDeg = sign ? trueAngleDeg * sign : Math.abs(trueAngleDeg);
  if (tibialInclinationDeg < -10 || tibialInclinationDeg > 65) {
    return { valid: false, reason: 'unreasonable_sagittal_angle' };
  }
  return {
    valid: true,
    tibialInclinationDeg: round(tibialInclinationDeg, 2),
    footPitchDeg,
    heelRiseShinFraction: Number.isFinite(heelRiseShinFraction) ? round(heelRiseShinFraction, 3) : null,
    ankleRiseShinFraction: Number.isFinite(ankleRiseShinFraction) ? round(ankleRiseShinFraction, 3) : null,
    heelLiftSuspected,
    rollCorrected,
    forwardSource: forwardSign === 1 || forwardSign === -1 ? 'knee_travel' : toeSign ? 'toe' : 'unsigned',
  };
}

export function analyzeAnkleDfCapture(frames, {
  side, videoAspect, heelConfirmed = false, sideViewConfirmed = false,
  forwardSign = null, heelBaselineY = null, ankleBaselineY = null,
} = {}) {
  if (!ANKLE_DF_SIDES.includes(side)) throw new RangeError('Side must be left or right.');
  const candidates = (Array.isArray(frames) ? frames : []).map(frame => ({
    t: frame?.t,
    ...measureAnkleDfFrame(frame?.lm, side, videoAspect, {
      forwardSign, heelBaselineY, ankleBaselineY, rollDeg: frame?.roll,
    }),
  }));
  const valid = candidates.filter(sample => sample.valid && Number.isFinite(sample.t))
    .sort((a, b) => a.t - b.t);
  const rejectedReasons = Object.fromEntries([...new Set(candidates
    .filter(s => !s.valid).map(s => s.reason))].map(reason => [
      reason, candidates.filter(s => s.reason === reason).length,
    ]));
  const evidence = {
    collectedFrames: candidates.length, validFrames: valid.length,
    rejectedReasons, captureSpanMs: valid.length > 1 ? round(valid.at(-1).t - valid[0].t) : 0,
    side, videoAspect,
    heelContact: heelConfirmed ? 'operator_confirmed' : 'not_confirmed',
    cameraOrientation: sideViewConfirmed ? 'operator_confirmed' : 'not_confirmed',
  };
  const insufficient = reason => ({
    status: 'insufficient_evidence', reason, side,
    measurement: null, evidence,
  });
  if (valid.length < MIN_VALID_FRAMES) return insufficient('not_enough_visible_heel_down_frames');
  if (evidence.captureSpanMs < MIN_CAPTURE_SPAN_MS) return insufficient('capture_too_short');

  // Use the highest stable time window, not the biggest single frame. The old
  // pilot sampled every 150 ms, while the shared capture runner records at the
  // model's native frame rate. Building windows by elapsed time keeps the same
  // stability rule at either sampling rate.
  const windows = [];
  for (let start = 0; start <= valid.length - 3; start++) {
    for (let end = start + 2; end < valid.length; end++) {
      const span = valid[end].t - valid[start].t;
      if (span < MIN_HOLD_SPAN_MS) continue;
      if (span > MAX_HOLD_SPAN_MS) break;
      const sample = valid.slice(start, end + 1);
      const angles = sample.map(s => s.tibialInclinationDeg);
      if (Math.max(...angles) - Math.min(...angles) > MAX_HOLD_SPREAD_DEG) continue;
      windows.push({
        angle: median(angles), startMs: sample[0].t,
        endMs: sample.at(-1).t,
      });
    }
  }
  if (!windows.length) return insufficient('no_sustained_end_position');
  const best = windows.reduce((top, next) => next.angle > top.angle ? next : top);

  // Landmark geometry alone cannot prove heel contact or proper camera yaw.
  // Always require explicit confirmation before reporting a value.
  if (!heelConfirmed || !sideViewConfirmed) {
    return {
      status: 'confirmation_required', side, reason: 'heel_and_side_view_confirmation_required',
      measurement: null, evidence,
    };
  }
  return {
    status: 'provisional_measurement', side,
    measurement: {
      tibialInclinationDeg: round(best.angle, 1),
      unit: 'degrees',
      method: '2d_weight_bearing_tibial_inclination',
      interpretation: 'Unvalidated camera-based dorsiflexion proxy; not direct ankle ROM.',
      stableWindowMs: { start: best.startMs, end: best.endMs },
    },
    evidence,
  };
}

export function summarizeAnkleDfSides(left, right) {
  const bothValid = [left, right].every(s => s?.status === 'provisional_measurement');
  if (!bothValid) return {
    status: 'incomplete', left, right, differenceDeg: null,
    interpretation: 'Both sides require adequate evidence and operator confirmation.',
  };
  const difference = round(left.measurement.tibialInclinationDeg - right.measurement.tibialInclinationDeg, 1);
  return {
    status: 'provisional_bilateral', left, right,
    differenceDeg: Math.abs(difference),
    greaterInclinationSide: difference > 0 ? 'left' : difference < 0 ? 'right' : 'equal',
    interpretation: 'Side-to-side comparison is descriptive; no normative cutoff or diagnosis is applied.',
  };
}
