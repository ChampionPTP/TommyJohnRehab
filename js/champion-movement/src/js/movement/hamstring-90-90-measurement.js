// Hamstring 90-90 (active knee extension) pilot: single-frame geometry.
//
// The athlete lies on their back, holds the tested thigh vertical (hip at
// 90°), and actively straightens the knee. The outcome is the knee
// extension deficit: how many degrees short of a straight knee (180°) the
// leg stops, with the hip held at 90°. 0° = fully straight.
//
// Every angle here is between two body segments (trunk–thigh, thigh–shin),
// so phone tilt about the lens does not change it. Camera yaw (not filming
// square to the side) still distorts a 2D projection. This is a camera
// estimate, not a goniometer reading, and never changes movement scores.
import { L, angleDeg, round, visible, withFrameAspect } from '../pose/geometry.js';

export const HAMSTRING_9090_SIDES = Object.freeze(['left', 'right']);

const VISIBLE = 0.5;
const TRUNK_VISIBLE = 0.35;
const OTHER_LEG_VISIBLE = 0.35;
// Segment lengths (aspect-corrected, fraction of frame height) below this are
// too small to give a stable angle.
const MIN_SEGMENT = 0.045;

export const HIP_TARGET_DEG = 90;
// A rep's hip angle more than this far from 90° is flagged (not rejected).
export const HIP_TOLERANCE_DEG = 10;
// The non-tested leg should stay flat: flag when its hip bends past this...
export const OTHER_HIP_MAX_FLEX_DEG = 20;
// ...or its knee bends below this.
export const OTHER_KNEE_MIN_DEG = 150;

// Far-leg segments outside this range of the tested leg's length are
// treated as mistracked.
const OTHER_LEG_MIN_LENGTH_RATIO = 0.6;
const OTHER_LEG_MAX_LENGTH_RATIO = 1.6;

const IDS = Object.freeze({
  left: Object.freeze({
    shoulder: L.LEFT_SHOULDER, hip: L.LEFT_HIP, knee: L.LEFT_KNEE, ankle: L.LEFT_ANKLE,
  }),
  right: Object.freeze({
    shoulder: L.RIGHT_SHOULDER, hip: L.RIGHT_HIP, knee: L.RIGHT_KNEE, ankle: L.RIGHT_ANKLE,
  }),
});

export function otherSide(side) {
  return side === 'left' ? 'right' : 'left';
}

export function usablePoint(point, minVisibility = VISIBLE) {
  return visible(point, minVisibility)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985;
}

function aspectOf(videoAspect) {
  return Number.isFinite(videoAspect) && videoAspect >= 0.3 && videoAspect <= 3 ? videoAspect : 1;
}

function segment(a, b, aspect) {
  return Math.hypot((b.x - a.x) * aspect, b.y - a.y);
}

export function legPoints(landmarks, side) {
  const ids = IDS[side];
  if (!ids) return null;
  return {
    shoulder: landmarks?.[ids.shoulder],
    hip: landmarks?.[ids.hip],
    knee: landmarks?.[ids.knee],
    ankle: landmarks?.[ids.ankle],
  };
}

/** Trunk reference point: tested-side shoulder, else the other shoulder. */
function trunkPoint(landmarks, side) {
  const near = legPoints(landmarks, side)?.shoulder;
  if (usablePoint(near, TRUNK_VISIBLE)) return near;
  const far = legPoints(landmarks, otherSide(side))?.shoulder;
  return usablePoint(far, TRUNK_VISIBLE) ? far : null;
}

/** Trunk (shoulder→hip) angle from image horizontal, 0–90°. */
export function trunkFromHorizontalDeg(landmarks, side, videoAspect = 1) {
  const aspect = aspectOf(videoAspect);
  const hip = legPoints(landmarks, side)?.hip;
  const shoulder = trunkPoint(landmarks, side);
  if (!shoulder || !usablePoint(hip, TRUNK_VISIBLE)) return null;
  const dx = Math.abs((shoulder.x - hip.x) * aspect);
  const dy = Math.abs(shoulder.y - hip.y);
  if (Math.hypot(dx, dy) < MIN_SEGMENT) return null;
  return Math.atan2(dy, dx) * 180 / Math.PI;
}

/**
 * Non-tested leg check: hip flexion and knee angle of the leg that should
 * stay flat on the floor. Null fields when the far leg isn't tracked well
 * enough (it is often partly hidden in a side view).
 */
function otherLegAngles(landmarks, side, aspect) {
  const p = legPoints(landmarks, otherSide(side));
  const shoulder = trunkPoint(landmarks, side);
  const none = { otherHipFlexionDeg: null, otherKneeAngleDeg: null };
  if (!p || ![p.hip, p.knee, p.ankle].every(pt => usablePoint(pt, OTHER_LEG_VISIBLE))) {
    return none;
  }
  // The far leg is partly hidden and the pose model sometimes throws its
  // knee/ankle to the wrong place. Both legs are the same length, so a far
  // thigh or shin that is much longer or shorter than the tested one is a
  // tracking error, not a real position: treat it as not tracked.
  const near = legPoints(landmarks, side);
  const ratio = (a, b, c, d) => segment(a, b, aspect) / Math.max(segment(c, d, aspect), 1e-6);
  const thighRatio = ratio(p.hip, p.knee, near.hip, near.knee);
  const shinRatio = ratio(p.knee, p.ankle, near.knee, near.ankle);
  if (![thighRatio, shinRatio].every(r => r >= OTHER_LEG_MIN_LENGTH_RATIO && r <= OTHER_LEG_MAX_LENGTH_RATIO)) {
    return none;
  }
  return withFrameAspect(aspect, () => {
    const knee = angleDeg(p.hip, p.knee, p.ankle);
    const hip = shoulder ? 180 - angleDeg(shoulder, p.hip, p.knee) : NaN;
    return {
      otherHipFlexionDeg: Number.isFinite(hip) ? round(hip, 1) : null,
      otherKneeAngleDeg: Number.isFinite(knee) ? round(knee, 1) : null,
    };
  });
}

/**
 * One video frame. Returns { valid, reason? , kneeAngleDeg,
 * kneeExtensionDeficitDeg, hipFlexionDeg, otherHipFlexionDeg,
 * otherKneeAngleDeg, otherLegLiftSuspected, hipOffTarget }.
 */
export function measureHamstring9090Frame(landmarks, side, videoAspect = 1) {
  if (!HAMSTRING_9090_SIDES.includes(side)) throw new RangeError('Side must be left or right.');
  const aspect = aspectOf(videoAspect);
  const p = legPoints(landmarks, side);
  if (![p.hip, p.knee, p.ankle].every(pt => usablePoint(pt))) {
    return { valid: false, reason: 'required_leg_landmarks_not_visible' };
  }
  const shoulder = trunkPoint(landmarks, side);
  if (!shoulder) return { valid: false, reason: 'trunk_not_visible' };
  if (segment(p.hip, p.knee, aspect) < MIN_SEGMENT || segment(p.knee, p.ankle, aspect) < MIN_SEGMENT
      || segment(shoulder, p.hip, aspect) < MIN_SEGMENT) {
    return { valid: false, reason: 'leg_too_small_in_frame' };
  }
  const { knee, hip } = withFrameAspect(aspect, () => ({
    knee: angleDeg(p.hip, p.knee, p.ankle),
    hip: 180 - angleDeg(shoulder, p.hip, p.knee),
  }));
  if (!Number.isFinite(knee) || !Number.isFinite(hip)) {
    return { valid: false, reason: 'angle_not_computable' };
  }
  const other = otherLegAngles(landmarks, side, aspect);
  const otherLegLiftSuspected = (Number.isFinite(other.otherHipFlexionDeg)
      && other.otherHipFlexionDeg > OTHER_HIP_MAX_FLEX_DEG)
    || (Number.isFinite(other.otherKneeAngleDeg) && other.otherKneeAngleDeg < OTHER_KNEE_MIN_DEG);
  return {
    valid: true,
    kneeAngleDeg: round(knee, 2),
    kneeExtensionDeficitDeg: round(Math.max(0, 180 - knee), 2),
    hipFlexionDeg: round(hip, 2),
    hipOffTarget: Math.abs(hip - HIP_TARGET_DEG) > HIP_TOLERANCE_DEG,
    ...other,
    otherLegTracked: Number.isFinite(other.otherHipFlexionDeg) || Number.isFinite(other.otherKneeAngleDeg),
    otherLegLiftSuspected,
  };
}

/** Descriptive left/right comparison; no normative cutoff or diagnosis. */
export function summarizeHamstring9090Sides(left, right) {
  const bothValid = [left, right].every(s => s?.status === 'provisional_measurement');
  if (!bothValid) return {
    status: 'incomplete', left, right, differenceDeg: null,
    interpretation: 'Both sides need enough clear reps to compare.',
  };
  const l = left.measurement.kneeExtensionDeficitDeg;
  const r = right.measurement.kneeExtensionDeficitDeg;
  const diff = round(l - r, 1);
  return {
    status: 'provisional_bilateral', left, right,
    differenceDeg: Math.abs(diff),
    moreLimitedSide: diff > 0 ? 'left' : diff < 0 ? 'right' : 'equal',
    interpretation: 'Side-to-side comparison is descriptive; no normative cutoff or diagnosis is applied.',
  };
}
