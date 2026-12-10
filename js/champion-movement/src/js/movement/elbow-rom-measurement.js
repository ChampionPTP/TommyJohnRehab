// Elbow flexion / extension (range of motion) test: single-frame geometry.
//
// Built for the Champion Tommy John app on the Training app's movement-test
// framework (same shape as the hamstring 90-90 and hip rotation follow-ups).
//
// The athlete stands with the tested side to the camera, arm hanging by the
// side, thumb forward. They bend the elbow all the way, then straighten it
// all the way, three times. Each frame gives one angle:
//   flexion = 180° − the inside angle at the elbow (shoulder–elbow–wrist).
//   0° = straight. A straight arm that keeps going the other way
//   (hyperextension) is negative: the bend direction of the arm is learned
//   from clearly bent frames (cross product sign), and a near-straight frame
//   whose sign is the opposite one is past straight.
//
// Segment-to-segment angle, so phone tilt about the lens does not change it.
// Camera yaw (not filming square to the side) still distorts a 2D angle.
// A camera estimate, not a goniometer reading.
import { L, round, visible } from '../pose/geometry.js';

export const ELBOW_ROM_SIDES = Object.freeze(['left', 'right']);

const VISIBLE = 0.5;
// Segment lengths (aspect-corrected, fraction of frame height) below this
// are too small to give a stable angle.
const MIN_SEGMENT = 0.04;
// Frames bent at least this much decide which way the arm bends.
export const BEND_REFERENCE_MIN_DEG = 40;
// Only frames this close to straight can be read as past straight.
const HYPEREXTENSION_MAX_INSIDE_DEG = 200 - 40; // inside angle ≥ 160°

// Goal for the surgery arm (Tommy John rehab): straightening within this
// many degrees of the other arm.
export const ELBOW_EXTENSION_MATCH_DEG = 5;
// Bending this far behind the other arm is called out.
export const ELBOW_FLEXION_MATCH_DEG = 10;
// The upper arm should stay by the side. Further forward or back than this
// from vertical at end range is flagged (angle still shown).
export const UPPER_ARM_MAX_FROM_VERTICAL_DEG = 35;

const IDS = Object.freeze({
  left: Object.freeze({ shoulder: L.LEFT_SHOULDER, elbow: L.LEFT_ELBOW, wrist: L.LEFT_WRIST, hip: L.LEFT_HIP }),
  right: Object.freeze({ shoulder: L.RIGHT_SHOULDER, elbow: L.RIGHT_ELBOW, wrist: L.RIGHT_WRIST, hip: L.RIGHT_HIP }),
});

export function otherSide(side) { return side === 'left' ? 'right' : 'left'; }

export function aspectOf(videoAspect) {
  return Number.isFinite(videoAspect) && videoAspect >= 0.3 && videoAspect <= 3 ? videoAspect : 1;
}

export function usablePoint(point, minVisibility = VISIBLE) {
  return visible(point, minVisibility)
    && Number.isFinite(point?.x) && Number.isFinite(point?.y)
    && point.x >= 0.015 && point.x <= 0.985
    && point.y >= 0.015 && point.y <= 0.985;
}

export function armPoints(landmarks, side) {
  const ids = IDS[side];
  if (!ids || !landmarks) return { shoulder: null, elbow: null, wrist: null, hip: null };
  return {
    shoulder: landmarks[ids.shoulder] || null,
    elbow: landmarks[ids.elbow] || null,
    wrist: landmarks[ids.wrist] || null,
    hip: landmarks[ids.hip] || null,
  };
}

/**
 * One frame. `bendSign` is the cross-product sign of a clearly bent elbow
 * on this arm (0 = not known yet: no frame is read as past straight).
 */
export function measureElbowFrame(landmarks, side, videoAspect = 1, { bendSign = 0, minVisibility = VISIBLE } = {}) {
  if (!ELBOW_ROM_SIDES.includes(side)) return { valid: false, reason: 'invalid_side' };
  const aspect = aspectOf(videoAspect);
  const p = armPoints(landmarks, side);
  if (![p.shoulder, p.elbow, p.wrist].every(pt => usablePoint(pt, minVisibility))) {
    return { valid: false, reason: 'required_arm_landmarks_not_visible' };
  }
  const ax = (p.shoulder.x - p.elbow.x) * aspect, ay = p.shoulder.y - p.elbow.y;
  const bx = (p.wrist.x - p.elbow.x) * aspect, by = p.wrist.y - p.elbow.y;
  const upper = Math.hypot(ax, ay), fore = Math.hypot(bx, by);
  if (upper < MIN_SEGMENT || fore < MIN_SEGMENT) return { valid: false, reason: 'arm_too_small_in_frame' };
  const cos = (ax * bx + ay * by) / (upper * fore);
  const inside = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  const cross = ax * by - ay * bx;
  let flexionDeg = 180 - inside;
  if (bendSign && inside >= HYPEREXTENSION_MAX_INSIDE_DEG && Math.abs(cross) > 1e-4 && Math.sign(cross) !== bendSign) {
    flexionDeg = -flexionDeg;
  }
  // Upper arm from vertical (shoulder straight above the elbow = 0°).
  const upperArmFromVerticalDeg = Math.atan2(Math.abs(ax), -ay) * 180 / Math.PI;
  return {
    valid: true,
    flexionDeg,
    insideAngleDeg: inside,
    cross,
    upperArmFromVerticalDeg,
    shoulderX: p.shoulder.x,
    shoulderY: p.shoulder.y,
    upperArmLength: upper,
  };
}

/** Sign of the cross product on clearly bent frames (majority), or 0. */
export function learnBendSign(frames, side, videoAspect = 1) {
  let pos = 0, neg = 0;
  for (const f of Array.isArray(frames) ? frames : []) {
    const m = f?.lm ? measureElbowFrame(f.lm, side, videoAspect, { minVisibility: 0.3 }) : null;
    if (!m?.valid || m.flexionDeg < BEND_REFERENCE_MIN_DEG || Math.abs(m.cross) <= 1e-4) continue;
    if (m.cross > 0) pos++; else neg++;
  }
  if (!pos && !neg) return 0;
  return pos >= neg ? 1 : -1;
}

/** Text for an extension value: positive = short of straight, negative = past straight. */
export function formatElbowExtension(ext) {
  if (!Number.isFinite(ext)) return '–';
  if (ext > 0.5) return `${Math.round(ext)}° short of straight`;
  if (ext < -0.5) return `${Math.round(-ext)}° past straight`;
  return 'Fully straight';
}

/** Bilateral summary. `left`/`right` are per-side capture records or null. */
export function summarizeElbowRomSides(left, right) {
  const ok = r => r?.status === 'provisional_measurement' && r.measurement
    && Number.isFinite(r.measurement.flexionDeg) && Number.isFinite(r.measurement.extensionDeg);
  if (!ok(left) || !ok(right)) {
    return {
      status: ok(left) || ok(right) ? 'provisional_unilateral' : 'insufficient_evidence',
      left: left || null, right: right || null,
      flexionDifferenceDeg: null, extensionDifferenceDeg: null,
    };
  }
  const L_ = left.measurement, R_ = right.measurement;
  return {
    status: 'provisional_bilateral',
    left, right,
    // Positive = right bends further / left straightens less fully, etc.
    flexionDifferenceDeg: round(Math.abs(L_.flexionDeg - R_.flexionDeg), 1),
    extensionDifferenceDeg: round(Math.abs(L_.extensionDeg - R_.extensionDeg), 1),
    lessFlexionSide: L_.flexionDeg === R_.flexionDeg ? null : L_.flexionDeg < R_.flexionDeg ? 'left' : 'right',
    lessExtensionSide: L_.extensionDeg === R_.extensionDeg ? null : L_.extensionDeg > R_.extensionDeg ? 'left' : 'right',
  };
}
