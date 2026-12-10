// Seated hip internal / external rotation pilot: single-frame geometry.
//
// The athlete sits tall on a high surface (table, counter, tall box) facing
// the phone, feet off the floor, hands holding the edge. Thighs point at the
// camera and the shins hang straight down. One leg at a time, the shin
// swings like a pendulum:
//   foot OUT (away from the other leg) = hip INTERNAL rotation
//   foot IN  (toward the other leg)    = hip EXTERNAL rotation
// From the front, that swing happens flat to the lens, so the shin's angle
// from true vertical is the hip rotation angle (the same reading a
// goniometer takes in this position).
//
// Sign: positive = foot out (internal rotation), negative = foot in
// (external rotation). "Out" is worked out from where the tested hip sits
// relative to the other hip in the picture, so it is the same on the front
// camera's raw image, a mirrored image or the rear camera.
//
// Order (Anthony, Nov 17, 2026): left hip first, three external rotation
// reps, then three internal rotation reps on the same leg, then the right
// hip the same way. Each rep goes one way and back to the middle.
//
// The angle is measured against true vertical, so each frame's phone roll
// (device-level.js) is corrected. A roll error adds to one direction and
// takes the same amount off the other, so the TOTAL ARC (internal +
// external) does not depend on the phone being level.
//
// Trunk and pelvis readings (shoulder line, hip line, shoulders over hips)
// are returned for the compensation checks. This is a camera estimate, not
// a goniometer reading, and never changes movement scores.
import { L, round, visible } from '../pose/geometry.js';

export const HIP_ROTATION_SIDES = Object.freeze(['left', 'right']);

// When the saved result changes the program (Anthony, Dec 5 2026). Both rules
// read total arc (internal + external), the side-to-side number that matters
// clinically, and either one adds hip mobility work
// (js/programs/champion-methods.js rampTags):
//   - a side whose total arc is under 70 deg, or
//   - the two sides more than 10 deg apart. Not for baseball or softball
//     players: "we would expect differences side to side there".
// One constant each. This is active rotation read by a camera, not a passive
// goniometer measure. Total arc does not depend on the phone being level.
export const HIP_ROTATION_TOTAL_ARC_LIMITED_DEG = 70;
export const HIP_ROTATION_SIDE_DIFFERENCE_DEG = 10;
// "Both internal and external rotation limited" on a hip: each direction
// under half the total arc cutoff. Adds the hip airplane to the program.
// Anthony gave the rule (Dec 5 2026), not this number: it is a first guess.
export const HIP_ROTATION_DIRECTION_LIMITED_DEG = 35;

/** Sports where a side-to-side hip rotation difference is expected. */
export function expectsHipRotationAsymmetry(sport) {
  return /baseball|softball/i.test(String(sport || ''));
}

/**
 * Which sides of a saved hip rotation test are under the total arc cutoff,
 * and whether the sides are too far apart. Returns null when no side was
 * measured, so "not tested" is never read as "not limited".
 * opts.sport: the athlete's sport; the side-difference rule is skipped for
 * baseball and softball. The total arc rule applies to everyone.
 */
export function hipRotationLimited(result, { sport = null } = {}) {
  const arc = side => {
    const v = result?.[side]?.measurement?.totalArcDeg;
    return Number.isFinite(v) ? v : null;
  };
  const leftArcDeg = arc('left');
  const rightArcDeg = arc('right');
  if (leftArcDeg == null && rightArcDeg == null) return null;
  const limitedSides = [['left', leftArcDeg], ['right', rightArcDeg]]
    .filter(([, v]) => v != null && v < HIP_ROTATION_TOTAL_ARC_LIMITED_DEG).map(([side]) => side);
  const differenceDeg = leftArcDeg != null && rightArcDeg != null ? Math.abs(leftArcDeg - rightArcDeg) : null;
  const short = v => Number.isFinite(v) && v < HIP_ROTATION_DIRECTION_LIMITED_DEG;
  const bothWaysLimitedSides = HIP_ROTATION_SIDES.filter(side => {
    const m = result?.[side]?.measurement;
    return short(m?.internalRotationDeg) && short(m?.externalRotationDeg);
  });
  const asymmetryExpected = expectsHipRotationAsymmetry(sport);
  const uneven = !asymmetryExpected && differenceDeg != null && differenceDeg > HIP_ROTATION_SIDE_DIFFERENCE_DEG;
  return {
    leftArcDeg, rightArcDeg, limitedSides, limited: limitedSides.length > 0,
    differenceDeg, uneven, asymmetryExpected, bothWaysLimitedSides,
    // The side with less total arc, when the sides are too far apart.
    shorterSide: uneven ? (leftArcDeg < rightArcDeg ? 'left' : 'right') : null,
    flagged: limitedSides.length > 0 || uneven,
  };
}

const VISIBLE = 0.5;
// Shin length (aspect-corrected, fraction of frame height) below this is too
// small for a stable angle.
export const MIN_SHIN_LENGTH = 0.06;
// Beyond this the reading is not a seated hip rotation (tracking error, or
// the athlete is not seated).
const MAX_ABS_ANGLE_DEG = 80;

const IDS = Object.freeze({
  left: Object.freeze({ hip: L.LEFT_HIP, knee: L.LEFT_KNEE, ankle: L.LEFT_ANKLE, shoulder: L.LEFT_SHOULDER }),
  right: Object.freeze({ hip: L.RIGHT_HIP, knee: L.RIGHT_KNEE, ankle: L.RIGHT_ANKLE, shoulder: L.RIGHT_SHOULDER }),
});

export function otherSide(side) {
  return side === 'left' ? 'right' : 'left';
}

export function aspectOf(videoAspect) {
  return Number.isFinite(videoAspect) && videoAspect >= 0.3 && videoAspect <= 3 ? videoAspect : 1;
}

export function usablePoint(point, minVisibility = VISIBLE) {
  return visible(point, minVisibility)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.01 && point.x <= 0.99
    && point.y >= 0.01 && point.y <= 0.99;
}

/** Landmarks for the tested leg and the other side. */
export function legPoints(landmarks, side) {
  const t = IDS[side], o = IDS[otherSide(side)];
  if (!t) return null;
  return {
    hip: landmarks?.[t.hip], knee: landmarks?.[t.knee], ankle: landmarks?.[t.ankle],
    shoulder: landmarks?.[t.shoulder],
    otherHip: landmarks?.[o.hip], otherKnee: landmarks?.[o.knee], otherAnkle: landmarks?.[o.ankle],
    otherShoulder: landmarks?.[o.shoulder],
  };
}

/**
 * Signed shin angle from true vertical, degrees. Positive = ankle out to
 * the tested side (internal rotation). outSign is +1 when "out" is toward
 * image right. rollDeg (device-level.js, already in this camera's image
 * convention) is where true vertical "up" appears in the image.
 */
export function shinAngleDeg(knee, ankle, outSign, videoAspect = 1, rollDeg = null) {
  const aspect = aspectOf(videoAspect);
  const dx = (ankle.x - knee.x) * aspect;
  const down = ankle.y - knee.y; // image y runs down
  // Angle of the knee→ankle line from straight down in the image. The
  // ankle→knee line from straight up is the negative of this, and a truly
  // vertical shin reads rollDeg there, so true = image + roll.
  let deg = Math.atan2(dx, down) * 180 / Math.PI;
  if (Number.isFinite(rollDeg)) deg += rollDeg;
  return deg * outSign;
}

/** Tilt of the line a–b from horizontal in square units, degrees; + when a is higher. */
function lineTiltDeg(a, b, aspect) {
  const dx = Math.abs((b.x - a.x) * aspect);
  return Math.atan2(b.y - a.y, Math.max(dx, 1e-6)) * 180 / Math.PI; // image y runs down
}

/**
 * One video frame. Returns { valid, reason?, rotationDeg (signed: + out /
 * internal, − in / external), shinLength, outSign, rollCorrected, trunk }.
 * trunk (null when shoulders or hips are not tracked well enough) holds
 * image-plane readings for the compensation checks: shoulderTiltDeg and
 * hipTiltDeg (tested side up = positive), shoulderWidth, and the shoulder
 * midpoint's sideways offset over the hip midpoint (trunkShiftX, square
 * units, + toward the tested side).
 */
export function measureHipRotationFrame(landmarks, side, videoAspect = 1, { rollDeg = null, minVisibility = VISIBLE } = {}) {
  if (!HIP_ROTATION_SIDES.includes(side)) throw new RangeError('Side must be left or right.');
  const aspect = aspectOf(videoAspect);
  const p = legPoints(landmarks, side);
  if (![p.knee, p.ankle].every(pt => usablePoint(pt, minVisibility))) {
    return { valid: false, reason: 'shin_not_visible' };
  }
  if (![p.hip, p.otherHip].every(pt => usablePoint(pt, Math.min(minVisibility, 0.3)))) {
    return { valid: false, reason: 'hips_not_visible' };
  }
  const hipDx = p.hip.x - p.otherHip.x;
  if (Math.abs(hipDx * aspect) < 0.01) return { valid: false, reason: 'hips_not_separated' };
  const outSign = hipDx > 0 ? 1 : -1;
  const shinLength = Math.hypot((p.ankle.x - p.knee.x) * aspect, p.ankle.y - p.knee.y);
  if (shinLength < MIN_SHIN_LENGTH) return { valid: false, reason: 'shin_too_small_in_frame' };
  if (p.ankle.y <= p.knee.y) return { valid: false, reason: 'shin_not_hanging' };
  const rotation = shinAngleDeg(p.knee, p.ankle, outSign, aspect, rollDeg);
  if (!Number.isFinite(rotation) || Math.abs(rotation) > MAX_ABS_ANGLE_DEG) {
    return { valid: false, reason: 'unreasonable_angle' };
  }
  let trunk = null;
  if ([p.shoulder, p.otherShoulder].every(pt => usablePoint(pt, 0.3))) {
    const shoulderMid = { x: (p.shoulder.x + p.otherShoulder.x) / 2, y: (p.shoulder.y + p.otherShoulder.y) / 2 };
    const hipMid = { x: (p.hip.x + p.otherHip.x) / 2, y: (p.hip.y + p.otherHip.y) / 2 };
    trunk = {
      shoulderTiltDeg: round(lineTiltDeg(p.shoulder, p.otherShoulder, aspect), 2),
      hipTiltDeg: round(lineTiltDeg(p.hip, p.otherHip, aspect), 2),
      shoulderWidth: Math.hypot((p.shoulder.x - p.otherShoulder.x) * aspect, p.shoulder.y - p.otherShoulder.y),
      trunkShiftX: (shoulderMid.x - hipMid.x) * aspect * outSign,
      shoulderMid, hipMid,
    };
  }
  return {
    valid: true,
    rotationDeg: round(rotation, 2),
    shinLength,
    outSign,
    rollCorrected: Number.isFinite(rollDeg),
    knee: { x: p.knee.x, y: p.knee.y },
    // The resting leg's knee: the reference for the tested knee lifting.
    otherKnee: usablePoint(p.otherKnee, 0.3) ? { x: p.otherKnee.x, y: p.otherKnee.y } : null,
    trunk,
  };
}

/**
 * Descriptive left/right comparison built on total arc (internal +
 * external), the side-to-side number that matters clinically. No normative
 * cutoff or diagnosis.
 */
export function summarizeHipRotationSides(left, right) {
  const bothValid = [left, right].every(s => s?.status === 'provisional_measurement');
  if (!bothValid) return {
    status: 'incomplete', left, right, totalArcDifferenceDeg: null,
    interpretation: 'Both sides need enough clear reps to compare.',
  };
  const l = left.measurement.totalArcDeg;
  const r = right.measurement.totalArcDeg;
  const diff = round(l - r, 1);
  return {
    status: 'provisional_bilateral', left, right,
    totalArcDifferenceDeg: Math.abs(diff),
    // Less total arc = more limited.
    moreLimitedSide: diff < 0 ? 'left' : diff > 0 ? 'right' : 'equal',
    internalDifferenceDeg: round(Math.abs(left.measurement.internalRotationDeg - right.measurement.internalRotationDeg), 1),
    externalDifferenceDeg: round(Math.abs(left.measurement.externalRotationDeg - right.measurement.externalRotationDeg), 1),
    interpretation: 'Side-to-side total arc comparison is descriptive; no normative cutoff or diagnosis is applied.',
  };
}
