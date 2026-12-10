// T-spine rotation (quadruped, lumbar-locked, hand on the temple) pilot:
// single-frame geometry.
//
// The athlete is on all fours with the hips sat back toward the heels
// (lumbar locked), the tested hand on the temple, and rotates that elbow up
// toward the ceiling. The phone films from the head end, so both shoulders
// are in view. The outcome is the shoulder line's angle from true
// horizontal at end range (0° = shoulders level).
//
// Only the two shoulders are used for the angle. The elbow and wrist are
// never read: with the arm folded they overlap the head and each other.
//
// History: v1 (hand behind head, shoulder line) miscounted reps on a phone.
// v2 (straight-arm reach, arm angle) counted well but let the shoulder
// joint add motion, so it was not strictly thoracic. v3 (Nov 16, 2026) goes
// back to the shoulder line with the hand on the temple and a rep counter
// built to ride through brief tracking glitches.
//
// The angle is measured against horizontal, so the phone must be level: each
// frame's phone roll (device-level.js) is added back. A camera well below
// shoulder height looks up the spine and makes the angle read low. This is
// a camera estimate, not an inclinometer reading, and never changes
// movement scores.
import { L, round, visible } from '../pose/geometry.js';

export const TSPINE_ROTATION_SIDES = Object.freeze(['left', 'right']);

// A side that rotates less than this is "limited": the program then adds
// thoracic rotation mobility work (js/programs/champion-methods.js rampTags).
// 40 deg is about the average for healthy adults on the lumbar-locked test
// with an inclinometer (Johnson et al. 2012: 40.8 +/- 10.7); the SFMA pass
// mark is 50. One number on purpose: this is a camera estimate from the
// shoulder line, not an inclinometer on the spine, so it may need to move
// (Anthony, Dec 5 2026: "what about a cut off here").
export const TSPINE_ROTATION_LIMITED_DEG = 40;

/**
 * Which sides of a saved T-spine test measured under the cutoff.
 * Returns null when no side was measured, so "not tested" is never read as
 * "not limited".
 */
export function tspineRotationLimited(result) {
  const deg = side => {
    const v = result?.[side]?.measurement?.rotationDeg;
    return Number.isFinite(v) ? v : null;
  };
  const leftDeg = deg('left');
  const rightDeg = deg('right');
  if (leftDeg == null && rightDeg == null) return null;
  const limitedSides = [['left', leftDeg], ['right', rightDeg]]
    .filter(([, v]) => v != null && v < TSPINE_ROTATION_LIMITED_DEG).map(([side]) => side);
  return { leftDeg, rightDeg, limitedSides, limited: limitedSides.length > 0, cutoffDeg: TSPINE_ROTATION_LIMITED_DEG };
}

const VISIBLE = 0.5;
const HIP_VISIBLE = 0.3;
// Shoulder width (aspect-corrected, fraction of frame height) below this is
// too small to give a stable angle.
export const MIN_SHOULDER_WIDTH = 0.05;

const SHOULDER = Object.freeze({ left: L.LEFT_SHOULDER, right: L.RIGHT_SHOULDER });

export function otherSide(side) {
  return side === 'left' ? 'right' : 'left';
}

export function usablePoint(point, minVisibility = VISIBLE) {
  return visible(point, minVisibility)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985;
}

export function aspectOf(videoAspect) {
  return Number.isFinite(videoAspect) && videoAspect >= 0.3 && videoAspect <= 3 ? videoAspect : 1;
}

/** Tested and other shoulder for a side. */
export function shoulderPoints(landmarks, side) {
  if (!SHOULDER[side]) return null;
  return { tested: landmarks?.[SHOULDER[side]], other: landmarks?.[SHOULDER[otherSide(side)]] };
}

/** Hip midpoint when both hips are tracked well enough, else null. */
export function hipMidpoint(landmarks) {
  const a = landmarks?.[L.LEFT_HIP], b = landmarks?.[L.RIGHT_HIP];
  if (![a, b].every(p => usablePoint(p, HIP_VISIBLE))) return null;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Signed tilt of the shoulder line from horizontal, in degrees: positive
 * when the tested shoulder is higher. rollDeg (device-level.js convention:
 * where true vertical appears in the image) corrects to true horizontal.
 * A shoulder line pointing either way across the image reads the same, so a
 * left/right label swap only flips the sign, never the size.
 */
export function shoulderLineTiltDeg(tested, other, videoAspect = 1, rollDeg = null) {
  const aspect = aspectOf(videoAspect);
  const dx = (tested.x - other.x) * aspect;
  const up = other.y - tested.y; // image y runs down
  let phi = Math.atan2(up, dx) * 180 / Math.PI;
  if (Number.isFinite(rollDeg)) phi += rollDeg;
  const r = phi * Math.PI / 180;
  return Math.atan2(Math.sin(r), Math.abs(Math.cos(r))) * 180 / Math.PI;
}

/**
 * One video frame. Returns { valid, reason?, tiltDeg (signed, tested side
 * up = positive), rotationDeg (size of the tilt), shoulderWidth,
 * shoulderMid, rollCorrected, hipMid }.
 */
export function measureTspineRotationFrame(landmarks, side, videoAspect = 1, { rollDeg = null, minVisibility = VISIBLE } = {}) {
  if (!TSPINE_ROTATION_SIDES.includes(side)) throw new RangeError('Side must be left or right.');
  const aspect = aspectOf(videoAspect);
  const p = shoulderPoints(landmarks, side);
  if (![p.tested, p.other].every(pt => usablePoint(pt, minVisibility))) {
    return { valid: false, reason: 'shoulders_not_visible' };
  }
  const width = Math.hypot((p.tested.x - p.other.x) * aspect, p.tested.y - p.other.y);
  if (width < MIN_SHOULDER_WIDTH) return { valid: false, reason: 'shoulders_too_small_in_frame' };
  const tilt = shoulderLineTiltDeg(p.tested, p.other, aspect, rollDeg);
  if (!Number.isFinite(tilt)) return { valid: false, reason: 'angle_not_computable' };
  return {
    valid: true,
    tiltDeg: round(tilt, 2),
    rotationDeg: round(Math.abs(tilt), 2),
    shoulderWidth: width,
    shoulderMid: { x: (p.tested.x + p.other.x) / 2, y: (p.tested.y + p.other.y) / 2 },
    rollCorrected: Number.isFinite(rollDeg),
    hipMid: hipMidpoint(landmarks),
  };
}

/** Descriptive left/right comparison; no normative cutoff or diagnosis. */
export function summarizeTspineRotationSides(left, right) {
  const bothValid = [left, right].every(s => s?.status === 'provisional_measurement');
  if (!bothValid) return {
    status: 'incomplete', left, right, differenceDeg: null,
    interpretation: 'Both sides need enough clear reps to compare.',
  };
  const l = left.measurement.rotationDeg;
  const r = right.measurement.rotationDeg;
  const diff = round(l - r, 1);
  return {
    status: 'provisional_bilateral', left, right,
    differenceDeg: Math.abs(diff),
    // Less rotation = more limited.
    moreLimitedSide: diff < 0 ? 'left' : diff > 0 ? 'right' : 'equal',
    interpretation: 'Side-to-side comparison is descriptive; no normative cutoff or diagnosis is applied.',
  };
}
