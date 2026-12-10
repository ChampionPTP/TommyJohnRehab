// Forward Lunge analyzer — multi-view, multi-rep.
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round, frameAspect } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView,
  checkLateralShift, checkFootTurnout,
} from './shared.js';

const VIZ = 0.1; // lenient — IMAGE+CPU mode visibility scores are noisier

export { consolidateViews } from './shared.js';

const T = {
  // Rep detection: hip DESCENT from standing baseline.
  // A forward lunge from a front-facing camera happens in the depth axis —
  // joint angles are unreliable from that view. Hip Y descent is visible from
  // any angle and requires no joint angle calculation.
  lungeDescentThresh:  0.055, // hips must descend 5.5% of frame height (normalized coords)
  lungeReturnThresh:   0.015, // rep counted when hips return within 1.5% of standing
  minRepGapMs:         1400,
  minRepGapAnalysis:   1400,
  trunkForwardDeg: 20,
  lumbFlexExtDeg:  25,
  hipDropThresh:   0.03,
  shallowFlexMin:  20,
  // Trail-leg hip extension (side view, camera on the trail-leg side).
  // Hip flexion remaining at the bottom of the lunge, in degrees: 0 = trunk
  // and rear thigh in one line (neutral), positive = hip still flexed.
  trailHipFlexDeg: 15,
};

// ── Raw knee angle (hip-knee-ankle) ──────────────────────────────────────────
// Returns absolute angle in degrees, or null if landmarks are not visible.
// Lenient VIZ=0.1 because ankle landmarks near the floor score low in IMAGE mode.

function rawKneeAngle(side, lm, wlm) {
  const src = wlm || lm;
  const angle = wlm ? angleDeg3D : angleDeg;
  const VIZ = 0.1;
  const lOk = visible(lm[L.LEFT_HIP],  VIZ) && visible(lm[L.LEFT_KNEE],  VIZ) && visible(lm[L.LEFT_ANKLE],  VIZ);
  const rOk = visible(lm[L.RIGHT_HIP], VIZ) && visible(lm[L.RIGHT_KNEE], VIZ) && visible(lm[L.RIGHT_ANKLE], VIZ);

  if (side === 'left')  return lOk ? (a => Number.isFinite(a) ? a : null)(angle(src[L.LEFT_HIP],  src[L.LEFT_KNEE],  src[L.LEFT_ANKLE]))  : null;
  if (side === 'right') return rOk ? (a => Number.isFinite(a) ? a : null)(angle(src[L.RIGHT_HIP], src[L.RIGHT_KNEE], src[L.RIGHT_ANKLE])) : null;

  if (!lOk || !rOk) return null;
  const lAng = angle(src[L.LEFT_HIP],  src[L.LEFT_KNEE],  src[L.LEFT_ANKLE]);
  const rAng = angle(src[L.RIGHT_HIP], src[L.RIGHT_KNEE], src[L.RIGHT_ANKLE]);
  if (!Number.isFinite(lAng) || !Number.isFinite(rAng)) return null;
  return Math.min(lAng, rAng);
}

// ── Hip descent metric ────────────────────────────────────────────────────────
// Tracks how far the hips have dropped below the athlete's own standing baseline.
// Returns 0 when standing, positive when descending into a lunge.
// Works from front, side, or back — no joint angle math required.

function makeLungeHipMetric() {
  let baseline = null; // minimum hip Y seen (highest position in frame = standing)
  return function (lm) {
    const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
    if (!visible(lh, 0.25) || !visible(rh, 0.25)) return null;
    const hipY = (lh.y + rh.y) / 2;
    if (baseline === null || hipY < baseline) baseline = hipY;
    return hipY - baseline; // 0 at rest, ~0.08–0.15 at lunge depth
  };
}

// ── Live rep detector ─────────────────────────────────────────────────────────

export function createRepDetector(_opts = {}) {
  return makeDetector(makeLungeHipMetric(), T.lungeDescentThresh, 'above',
    { returnThresh: T.lungeReturnThresh });
}

// ── Debug metric factory (for debug-analyzer.html) ───────────────────────────
export function createMetricFn(_opts = {}) { return makeLungeHipMetric(); }
export const DEBUG_T = { threshold: 0.055, returnThresh: 0.015, direction: 'above', minRepGapMs: 1400, label: 'Hip Descent (frame %)' };

// ── Rep peak detection ────────────────────────────────────────────────────────

export function findRepPeaks(frames, _opts = {}) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  return findPeaks(usable, makeLungeHipMetric(), T.lungeDescentThresh, 'above',
    T.minRepGapAnalysis, 3, T.lungeReturnThresh);
}

// ── Hip drop helper ───────────────────────────────────────────────────────────

function checkHipDrop(lm) {
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
  if (!visible(lh) || !visible(rh)) return [];
  const diff = lh.y - rh.y;
  const c = [];
  if (diff >  T.hipDropThresh) c.push('Hip Drop (Left)');
  if (diff < -T.hipDropThresh) c.push('Hip Drop (Right)');
  return c;
}

function withSide(label, side) {
  if (side !== 'left' && side !== 'right') return label;
  return `${label} (${side === 'left' ? 'Left' : 'Right'})`;
}

// Front-foot heel lift only — back foot naturally rises during a lunge.
// opts.side tells us which foot is forward ('left' → left foot, 'right' → right foot).
function checkFrontHeelLift(lm, side) {
  const THRESH = 0.03;
  if (side === 'left') {
    const heel = lm[L.LEFT_HEEL], fi = lm[L.LEFT_FOOT_INDEX];
    if (visible(heel, VIZ) && visible(fi, VIZ) && heel.y < fi.y - THRESH)
      return ['Heel Lifts Off Floor (Front Foot)'];
  } else if (side === 'right') {
    const heel = lm[L.RIGHT_HEEL], fi = lm[L.RIGHT_FOOT_INDEX];
    if (visible(heel, VIZ) && visible(fi, VIZ) && heel.y < fi.y - THRESH)
      return ['Heel Lifts Off Floor (Front Foot)'];
  }
  // Unknown side: skip to avoid false positives on the naturally-rising back foot.
  return [];
}

// Local knee valgus with lenient visibility (VIZ=0.1) and tighter threshold (0.03)
// to catch both sides symmetrically in IMAGE+CPU mode.
function checkLungeKneeValgus(lm) {
  const lh = lm[L.LEFT_HIP],  lk = lm[L.LEFT_KNEE];
  const rh = lm[L.RIGHT_HIP], rk = lm[L.RIGHT_KNEE];
  const THRESH = 0.03;
  const c = [];
  if (visible(lh, VIZ) && visible(lk, VIZ) && lk.x < lh.x - THRESH)
    c.push('Knee Comes Inward/Outward/Wobble (Left)');
  if (visible(rh, VIZ) && visible(rk, VIZ) && rk.x > rh.x + THRESH)
    c.push('Knee Comes Inward/Outward/Wobble (Right)');
  return c;
}

// Poor lunge depth: hip still well above front-knee level at the peak frame.
// Ratio = (frontKneeY - hipMidY) / torso — at proper depth this approaches ~0.2;
// a shallow lunge keeps it above 0.70 even at the deepest point.
function checkPoorDepth(lm, side) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls, VIZ) || !visible(rs, VIZ) || !visible(lh, VIZ) || !visible(rh, VIZ)) return [];

  const hipMidY      = (lh.y + rh.y) / 2;
  const shoulderMidY = (ls.y + rs.y) / 2;
  const torso = Math.max(hipMidY - shoulderMidY, 0.05);

  let frontKneeY = null;
  const lk = lm[L.LEFT_KNEE], rk = lm[L.RIGHT_KNEE];
  if (side === 'left' && visible(lk, VIZ)) {
    frontKneeY = lk.y;
  } else if (side === 'right' && visible(rk, VIZ)) {
    frontKneeY = rk.y;
  } else if (visible(lk, VIZ) && visible(rk, VIZ)) {
    // Unknown side: pick whichever knee is closest to hip height (deepest descent proxy)
    const lRatio = (lk.y - hipMidY) / torso;
    const rRatio = (rk.y - hipMidY) / torso;
    frontKneeY = lRatio < rRatio ? lk.y : rk.y;
  }
  if (frontKneeY === null) return [];

  const depthRatio = (frontKneeY - hipMidY) / torso;
  // depthRatio > 0.70 means hip is still >70% of a torso-length above the front knee
  if (depthRatio > 0.70) return ['Poor Lunge Depth'];
  return [];
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

function _analyzeFront(lm, opts = {}, wlm = null) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const c = [
    ...checkLateralShift(lm),
    ...checkHipDrop(lm),
    ...checkLungeKneeValgus(lm),               // local: VIZ=0.1 + threshold 0.03
    ...checkFootTurnout(lm),
    // Front-foot heel lift is judged from the side view only (see _analyzeSide).
    ...checkPoorDepth(lm, opts.side),           // flag shallow reps
  ];

  if (visible(ls) && visible(rs) && visible(lh) && visible(rh)) {
    const trunkTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
    if (Math.abs(trunkTilt) > T.trunkForwardDeg)
      c.push(withSide('Hip Dominant Movement Pattern', opts.side));
  }

  return { compensations: c, metrics: {} };
}

// ── Trail-leg hip extension (side view) ──────────────────────────────────────
// Measured on the analyzer's existing peak frame (bottom of the rep), so rep
// detection and peak selection are untouched. The camera faces the trail leg
// (left-leg lunge → right side to camera), so the rear hip and knee are the
// near-side landmarks.
//
//   trunkLean  = shoulder→hip line from vertical, + when leaning forward
//   trailThigh = hip→knee line from vertical,   + when the knee is ahead of the hip
//   hip flexion remaining = trunkLean + trailThigh   (0 = neutral, − = extended)
//
// Forward direction comes from the feet (lead foot is well ahead of the trail
// foot at the bottom of a lunge), falling back to nose-vs-ear.

function forwardSign(lm, leadSide, trailSide) {
  const ank = s => lm[s === 'left' ? L.LEFT_ANKLE : L.RIGHT_ANKLE];
  const lead = ank(leadSide), trail = ank(trailSide);
  if (visible(lead, VIZ) && visible(trail, VIZ) && Math.abs(lead.x - trail.x) > 0.03) {
    return Math.sign(lead.x - trail.x);
  }
  const nose = lm[L.NOSE];
  const ear = lm[trailSide === 'left' ? L.LEFT_EAR : L.RIGHT_EAR];
  if (visible(nose, 0.3) && visible(ear, 0.3) && Math.abs(nose.x - ear.x) > 1e-3) {
    return Math.sign(nose.x - ear.x);
  }
  return 0;
}

export function measureTrailHip(lm, leadSide) {
  if (!lm || (leadSide !== 'left' && leadSide !== 'right')) return null;
  const trailSide = leadSide === 'left' ? 'right' : 'left';
  const R = trailSide === 'right';
  const sh   = lm[R ? L.RIGHT_SHOULDER : L.LEFT_SHOULDER];
  const hip  = lm[R ? L.RIGHT_HIP      : L.LEFT_HIP];
  const knee = lm[R ? L.RIGHT_KNEE     : L.LEFT_KNEE];
  if (!visible(sh, 0.3) || !visible(hip, 0.3) || !visible(knee, 0.3)) return null;
  const fwd = forwardSign(lm, leadSide, trailSide);
  if (!fwd) return null;
  const a = frameAspect();
  const deg = r => r * 180 / Math.PI;
  const trunkLean  = deg(Math.atan2(fwd * (sh.x - hip.x) * a,   hip.y - sh.y));
  const trailThigh = deg(Math.atan2(fwd * (knee.x - hip.x) * a, knee.y - hip.y));
  return {
    trailSide,
    trailHipFlexDeg: round(trunkLean + trailThigh),
    trailThighDeg: round(trailThigh),
  };
}

function _analyzeSide(lm, opts = {}) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls)||!visible(rs)||!visible(lh)||!visible(rh)) return null;
  const sagTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
  const c = [...checkFrontHeelLift(lm, opts.side)];
  if (Math.abs(sagTilt) > T.lumbFlexExtDeg) c.push('Hip Dominant Movement Pattern');
  const metrics = { sagTilt: round(sagTilt) };

  const trail = measureTrailHip(lm, opts.side);
  if (trail) {
    metrics.trailHipFlexDeg = trail.trailHipFlexDeg;
    metrics.trailThighDeg = trail.trailThighDeg;
    if (trail.trailHipFlexDeg > T.trailHipFlexDeg) {
      c.push(withSide('Rear Hip Does Not Get To Neutral Extension', trail.trailSide));
    }
  }
  return { compensations: c, metrics };
}

function _analyzeBack(lm, opts = {}, wlm = null) {
  return {
    compensations: [
      ...checkLateralShift(lm, true),
      ...checkHipDrop(lm),
      ...checkLungeKneeValgus(lm),
      // Front-foot heel lift is judged from the side view only (see _analyzeSide).
    ],
    metrics: {},
  };
}

// ── analyzeView ───────────────────────────────────────────────────────────────

export const analyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront, side: _analyzeSide, back: _analyzeBack },
);

// ── Undetectable compensations ────────────────────────────────────────────────

export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobility',
  'Excessive Pronation/Supination (Left)',
  'Excessive Pronation/Supination (Right)',
  'Trunk Rotates During Movement',
];
