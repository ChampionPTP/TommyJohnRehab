// Rotation analyzer — multi-view, multi-rep.
// The athlete performs trunk rotations from a standing position.
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, tiltFromVertical, midpoint, visible, round } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView,
  checkLateralShift, checkFootTurnout,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // FRONT view: shoulders go from spread (rest) → stacked (rotated). Metric is
  // shoulder-x-span / torso-height. Drops as the athlete rotates.
  frontRotatedRatio:   0.45,
  frontReturnRatio:    0.70,
  // SIDE view: at rest the camera sees the side, so shoulders are already
  // stacked in image space (small x-span). When the athlete rotates toward the
  // camera the shoulders spread and the x-span GROWS — opposite direction.
  // We use a yaw-style score that combines image-space spread with 3D world-
  // landmark rotation angle so the gate still works when the athlete starts
  // pointing the other way or wlm is missing.
  sideRotationOpen:    0.45,  // 0..1 yaw score — 1 ≈ fully facing camera
  sideRotationClose:   0.18,
  minRepGapMs:         900,
  kneeBendDeg:         155,
  lateralBendDeg:      12,
  limitedRotationRatio: 0.60, // shoulderSpan/torso still too high at peak → limited rotation
  // Hips should turn WITH the shoulders, 1:1 (Diwesh, Oct 14, 2026): the test
  // is a full-body turn, so hips lagging the shoulder line is the fault.
  hipLagDeg:           20,    // shoulder yaw − hip yaw (3D world landmarks) beyond this → hips lag
  hipSquareRatio:      0.40,  // 2D fallback: shoulders stacked but hipSpan/torso still this wide → hips lag
};

// Yaw of a left→right landmark line about the vertical axis, from world
// landmarks: 0° = square to the camera, 90° = side-on.
function lineYawDeg(wl, wr) {
  if (!wl || !wr) return null;
  const dx = wl.x - wr.x, dz = wl.z - wr.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.02) return null;
  return Math.atan2(Math.abs(dz), Math.abs(dx)) * 180 / Math.PI;
}

// ── Front-view metric: shoulder-x-span / torso-height ─────────────────────────

function shoulderRatio(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls) || !visible(rs) || !visible(lh) || !visible(rh)) return null;
  const span  = Math.abs(ls.x - rs.x);
  const midSY = (ls.y + rs.y) / 2;
  const midHY = (lh.y + rh.y) / 2;
  const torso = Math.abs(midSY - midHY);
  if (torso < 0.04) return null;
  return span / torso;
}

// ── Side-view metric: yaw score in 0..1 ──────────────────────────────────────
// Tracks how far the shoulders have rotated AWAY from the side-on stance. At
// rest (true side view) shoulders stack in image x → tiny x-span. As the
// athlete twists toward (or away from) the camera the x-span grows. We
// normalise relative to a running max-torso-height reference so the score is
// camera-distance invariant, and we cap at 1.0 = full-forward rotation.
// When 3D world landmarks are available we ALSO compute the actual shoulder
// yaw angle (degrees off the camera depth axis) and take the larger signal,
// giving us a true rotational measure that survives partial occlusion.

function sideYawMetric() {
  let baselineSpan = null;
  let torsoMax = 0;

  return function (lm, wlm) {
    const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
    const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
    if (!visible(ls) || !visible(rs) || !visible(lh) || !visible(rh)) return null;

    const torso = Math.abs(((ls.y + rs.y) / 2) - ((lh.y + rh.y) / 2));
    if (torso < 0.04) return null;
    if (torso > torsoMax) torsoMax = torso;

    // 2D image-space score: shoulder x-span normalised by torso.
    const span2D = Math.abs(ls.x - rs.x);
    const ratio2D = span2D / (torsoMax || torso);
    // Track the smallest ratio seen so far as the side-on baseline.
    if (baselineSpan === null || ratio2D < baselineSpan) baselineSpan = ratio2D;
    // 0 when at baseline; ≥1 once ratio reaches a clear forward-facing pose
    // (~0.8 ratio + baseline of ~0.1 → grows by 0.7).
    const score2D = clamp01((ratio2D - baselineSpan) / 0.55);

    // 3D yaw score using world landmarks (in meters; z is camera depth).
    let score3D = 0;
    if (wlm && wlm[L.LEFT_SHOULDER] && wlm[L.RIGHT_SHOULDER]) {
      const wls = wlm[L.LEFT_SHOULDER], wrs = wlm[L.RIGHT_SHOULDER];
      const dx = wls.x - wrs.x;
      const dz = wls.z - wrs.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.02) {
        // Yaw off camera-depth axis: cos of angle between shoulder line and z.
        const cosYaw = Math.abs(dz) / len;
        // cosYaw = 1 when shoulders aligned along z (side-on); 0 when along x
        // (facing camera). Score is 1 - cosYaw, so 0 at rest → 1 at face-on.
        score3D = clamp01(1 - cosYaw);
      }
    }

    return Math.max(score2D, score3D);
  };
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// ── Live rep detector ─────────────────────────────────────────────────────────
// View-agnostic metric: the magnitude of trunk rotation away from the FIRST
// few frames' shoulder orientation. We learn a baseline shoulder vector over
// the opening ~0.5 s and then report the rotation angle (degrees) of the
// current shoulder line relative to that baseline. Works for both front and
// side views because the absolute amount of rotation is the same regardless
// of camera position. Falls back to a 2D image-space angle when world
// landmarks aren't available.

const LIVE_GATE_DEG    = 35;  // rep gate — clear, undeniable rotation
const LIVE_RETURN_DEG  = 12;  // rep counted once athlete re-faces baseline

export function createRepDetector() {
  const baselineSamples = [];
  const BASELINE_N = 12;
  let baseline2D = null, baseline3D = null;

  const norm = (v) => {
    const m = Math.hypot(v.x, v.z != null ? v.z : v.y);
    if (m < 1e-6) return null;
    return v.z != null ? { x: v.x / m, z: v.z / m } : { x: v.x / m, y: v.y / m };
  };

  const angleBetween3D = (a, b) => {
    const cos = Math.abs(a.x * b.x + a.z * b.z);
    return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  };
  const angleBetween2D = (a, b) => {
    const cos = Math.abs(a.x * b.x + a.y * b.y);
    return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  };

  const liveMetric = (lm, wlm) => {
    const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
    if (!visible(ls) || !visible(rs)) return null;

    let curr3D = null;
    if (wlm && wlm[L.LEFT_SHOULDER] && wlm[L.RIGHT_SHOULDER]) {
      const wls = wlm[L.LEFT_SHOULDER], wrs = wlm[L.RIGHT_SHOULDER];
      curr3D = norm({ x: wls.x - wrs.x, z: wls.z - wrs.z });
    }
    const curr2D = norm({ x: ls.x - rs.x, y: ls.y - rs.y });

    if (baselineSamples.length < BASELINE_N) {
      baselineSamples.push({ d2: curr2D, d3: curr3D });
      if (baselineSamples.length === BASELINE_N) {
        const valid3 = baselineSamples.map(s => s.d3).filter(Boolean);
        if (valid3.length >= BASELINE_N / 2) {
          const sx = valid3.reduce((a, b) => a + b.x, 0) / valid3.length;
          const sz = valid3.reduce((a, b) => a + b.z, 0) / valid3.length;
          baseline3D = norm({ x: sx, z: sz });
        }
        const valid2 = baselineSamples.map(s => s.d2).filter(Boolean);
        if (valid2.length) {
          const sx = valid2.reduce((a, b) => a + b.x, 0) / valid2.length;
          const sy = valid2.reduce((a, b) => a + b.y, 0) / valid2.length;
          baseline2D = norm({ x: sx, y: sy });
        }
      }
      return 0;
    }

    if (baseline3D && curr3D) return angleBetween3D(curr3D, baseline3D);
    if (baseline2D && curr2D) return angleBetween2D(curr2D, baseline2D);
    return 0;
  };

  return makeDetector(liveMetric, LIVE_GATE_DEG, 'above',
    { returnThresh: LIVE_RETURN_DEG });
}

// ── Rep peak detection ────────────────────────────────────────────────────────

export function findRepPeaks(frames, opts = {}) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  if (opts.view === 'side') {
    return findPeaks(usable, sideYawMetric(), T.sideRotationOpen, 'above',
      T.minRepGapMs, 3, T.sideRotationClose);
  }
  // Front / back: use the same angle-from-baseline metric as createRepDetector so
  // athletes with a narrow standing shoulderRatio (< frontReturnRatio) can still
  // trigger the deactivation threshold and get reps counted correctly.
  const BASELINE_N = 12;
  const baselineSamples = [];
  let baseline2D = null, baseline3D = null;

  const norm = (v) => {
    const m = Math.hypot(v.x, v.z != null ? v.z : v.y);
    if (m < 1e-6) return null;
    return v.z != null ? { x: v.x / m, z: v.z / m } : { x: v.x / m, y: v.y / m };
  };
  const angleBetween3D = (a, b) => {
    const cos = Math.abs(a.x * b.x + a.z * b.z);
    return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  };
  const angleBetween2D = (a, b) => {
    const cos = Math.abs(a.x * b.x + a.y * b.y);
    return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  };

  const angleMetric = (lm, wlm) => {
    const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
    if (!visible(ls) || !visible(rs)) return null;

    let curr3D = null;
    if (wlm && wlm[L.LEFT_SHOULDER] && wlm[L.RIGHT_SHOULDER]) {
      const wls = wlm[L.LEFT_SHOULDER], wrs = wlm[L.RIGHT_SHOULDER];
      curr3D = norm({ x: wls.x - wrs.x, z: wls.z - wrs.z });
    }
    const curr2D = norm({ x: ls.x - rs.x, y: ls.y - rs.y });

    if (baselineSamples.length < BASELINE_N) {
      baselineSamples.push({ d2: curr2D, d3: curr3D });
      if (baselineSamples.length === BASELINE_N) {
        const valid3 = baselineSamples.map(s => s.d3).filter(Boolean);
        if (valid3.length >= BASELINE_N / 2) {
          const sx = valid3.reduce((a, b) => a + b.x, 0) / valid3.length;
          const sz = valid3.reduce((a, b) => a + b.z, 0) / valid3.length;
          baseline3D = norm({ x: sx, z: sz });
        }
        const valid2 = baselineSamples.map(s => s.d2).filter(Boolean);
        if (valid2.length) {
          const sx = valid2.reduce((a, b) => a + b.x, 0) / valid2.length;
          const sy = valid2.reduce((a, b) => a + b.y, 0) / valid2.length;
          baseline2D = norm({ x: sx, y: sy });
        }
      }
      return 0;
    }

    if (baseline3D && curr3D) return angleBetween3D(curr3D, baseline3D);
    if (baseline2D && curr2D) return angleBetween2D(curr2D, baseline2D);
    return 0;
  };

  return findPeaks(usable, angleMetric, LIVE_GATE_DEG, 'above',
    T.minRepGapMs, 3, LIVE_RETURN_DEG);
}

// ── Excessive knee flexion check ──────────────────────────────────────────────

function checkExcessiveKneeFlexion(lm) {
  const lh = lm[L.LEFT_HIP],  lk = lm[L.LEFT_KNEE],  la = lm[L.LEFT_ANKLE];
  const rh = lm[L.RIGHT_HIP], rk = lm[L.RIGHT_KNEE], ra = lm[L.RIGHT_ANKLE];
  const c = [];
  if (visible(lh)&&visible(lk)&&visible(la)) {
    const ang = angleDeg(lh, lk, la);
    if (Number.isFinite(ang) && ang < T.kneeBendDeg) c.push('Excessive Knee Flexion (Left)');
  }
  if (visible(rh)&&visible(rk)&&visible(ra)) {
    const ang = angleDeg(rh, rk, ra);
    if (Number.isFinite(ang) && ang < T.kneeBendDeg) c.push('Excessive Knee Flexion (Right)');
  }
  return c;
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

export function _analyzeFront(lm, opts = {}, wlm = null) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const c = [
    ...checkLateralShift(lm).map(s => s.replace('Lateral Shift/Lean/Rotation', 'Lateral Shift/Lean/Bend')),
    ...checkFootTurnout(lm),
    ...checkExcessiveKneeFlexion(lm),
  ];

  const metrics = {};

  // Lateral trunk bend during rotation
  if (visible(ls) && visible(rs) && visible(lh) && visible(rh)) {
    const trunkTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
    if (trunkTilt >  T.lateralBendDeg) c.push('Lateral Shift/Lean/Bend (Left)');
    if (trunkTilt < -T.lateralBendDeg) c.push('Lateral Shift/Lean/Bend (Right)');
  }

  // Limited rotation: at peak, shoulder span is still too wide (never stacked)
  const shRatio = shoulderRatio(lm);
  if (shRatio !== null) {
    metrics.shoulderRatio = round(shRatio, 3);
    if (shRatio > T.limitedRotationRatio) c.push('Limited Trunk Rotation');
  }

  // Trunk-to-hip ratio: the hips are meant to turn as far as the shoulders
  // (1:1). Preferred signal is the yaw of each line from the 3D world
  // landmarks; without them, fall back to the 2D spans — shoulders stacked
  // (rotated) while the hip span is still wide (square) means the hips lagged.
  if (visible(ls) && visible(rs) && visible(lh) && visible(rh)) {
    const sideTag = opts.side ? ` (${opts.side === 'left' ? 'Left' : 'Right'})` : '';
    const torso = Math.abs(((ls.y + rs.y) / 2) - ((lh.y + rh.y) / 2));
    let hipRatio = null;
    if (torso > 0.04) {
      hipRatio = Math.abs(lh.x - rh.x) / torso;
      metrics.hipRatio = round(hipRatio, 3);
    }
    const shoulderYaw = wlm ? lineYawDeg(wlm[L.LEFT_SHOULDER], wlm[L.RIGHT_SHOULDER]) : null;
    const hipYaw      = wlm ? lineYawDeg(wlm[L.LEFT_HIP], wlm[L.RIGHT_HIP]) : null;
    if (Number.isFinite(shoulderYaw) && Number.isFinite(hipYaw)) {
      const hipLagDeg = shoulderYaw - hipYaw;
      metrics.shoulderYaw = round(shoulderYaw);
      metrics.hipYaw      = round(hipYaw);
      metrics.hipLagDeg   = round(hipLagDeg);
      if (hipLagDeg > T.hipLagDeg) c.push(`Limited Trunk/Hip Rotation Less than 1:1 Ratio${sideTag}`);
    } else if (shRatio !== null && hipRatio !== null && shRatio < 0.55 && hipRatio > T.hipSquareRatio) {
      c.push(`Limited Trunk/Hip Rotation Less than 1:1 Ratio${sideTag}`);
    }
  }

  return { compensations: c, metrics };
}

function _analyzeSide(lm) {
  // Side view — check foot turnout visible from this angle.
  return { compensations: [...checkFootTurnout(lm)], metrics: {} };
}

// ── analyzeView ───────────────────────────────────────────────────────────────

export const analyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront },
);

// ── Undetectable compensations ────────────────────────────────────────────────

export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobility',
  'Excessive Pronation/Supination (Left)',
  'Excessive Pronation/Supination (Right)',
  // NOTE: Limited Trunk Rotation and the trunk-to-hip 1:1 ratio are DETECTED above.
];
