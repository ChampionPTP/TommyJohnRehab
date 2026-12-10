// Squat analyzer — multi-view, multi-rep.
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round, isoDx } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView,
  checkLateralShift, checkHipHike, checkKneeValgus,
  checkFootTurnout, checkHeelLift, checkHeadNeutralFront, checkHeadNeutralSide,
  checkTrunkSagittal,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // Knee angle (hip-knee-ankle): standing ~175°, parallel ≈ 90°.
  // Activation is permissive — adequate knee/hip bending is enough to count a rep.
  kneeFlexThresh:  155,  // activate when avg knee angle drops below this — counts shallow squats
  kneeReturnThresh: 165, // rep counted only once knees straighten back above this
  minRepGapMs:     1500,
  trunkForwardDeg: 20,   // side view forward lean
  trunkSagDeg:     18,   // side view forward lean (looser threshold)
  trunkLateralDeg: 8,    // front/back view lateral torso lean
  // Depth is judged by the thigh itself, not the knee angle: parallel means the
  // hip has come down to knee height (thigh horizontal from the side). The
  // knee angle depends on shin lean — with a forward shin a parallel squat is
  // only ~60° included, so a knee-angle cut-off let half squats through.
  parallelThighDeg: 5,   // thigh still pointing this many degrees up at the bottom = above parallel
};

// Side view: angle of the thigh above horizontal (knee → hip), degrees.
// + = hip above the knee (above parallel), 0 = parallel, − = below parallel.
// Uses the nearer (more visible) leg; the far leg is often occluded.
export function thighAngleFromHorizontal(lm) {
  const legs = [
    [lm[L.LEFT_HIP], lm[L.LEFT_KNEE]],
    [lm[L.RIGHT_HIP], lm[L.RIGHT_KNEE]],
  ].filter(([h, k]) => visible(h, 0.3) && visible(k, 0.3));
  if (!legs.length) return null;
  const vis = ([h, k]) => Math.min(h.visibility ?? h.v ?? 1, k.visibility ?? k.v ?? 1);
  const [h, k] = legs.sort((a, b) => vis(b) - vis(a))[0];
  const dx = Math.abs(isoDx(k, h));
  const dy = k.y - h.y;                     // image y grows downward
  if (Math.hypot(dx, dy) < 1e-4) return null;
  return Math.atan2(dy, dx) * 180 / Math.PI;
}

// ── Average knee angle (hip-knee-ankle) ──────────────────────────────────────
// Works reliably from front, back, and side views. Uses a relaxed visibility
// threshold so the side view (where the far leg is partially occluded) still
// produces a usable signal — compensation analysis below keeps the strict 0.5.

// Average knee angle in 2D image space — well-calibrated for the activation
// thresholds below. 2D from the front view foreshortens slightly, but a real
// squat still drops well below 150°. Sticking to 2D avoids the rep counter
// getting pinned by occasional bad 3D world-landmark frames.
function avgKneeAngle(lm) {
  const VIZ = 0.3;
  const lOk = visible(lm[L.LEFT_HIP],  VIZ) && visible(lm[L.LEFT_KNEE],  VIZ) && visible(lm[L.LEFT_ANKLE],  VIZ);
  const rOk = visible(lm[L.RIGHT_HIP], VIZ) && visible(lm[L.RIGHT_KNEE], VIZ) && visible(lm[L.RIGHT_ANKLE], VIZ);
  const angles = [];
  if (lOk) {
    const a = angleDeg(lm[L.LEFT_HIP],  lm[L.LEFT_KNEE],  lm[L.LEFT_ANKLE]);
    if (Number.isFinite(a)) angles.push(a);
  }
  if (rOk) {
    const a = angleDeg(lm[L.RIGHT_HIP], lm[L.RIGHT_KNEE], lm[L.RIGHT_ANKLE]);
    if (Number.isFinite(a)) angles.push(a);
  }
  return angles.length ? angles.reduce((s, x) => s + x, 0) / angles.length : null;
}

// ── Live rep detector ─────────────────────────────────────────────────────────
// Complete rep = knees flex below kneeFlexThresh AND extend back above kneeReturnThresh.

export function createRepDetector() {
  return makeDetector(avgKneeAngle, T.kneeFlexThresh, 'below', { returnThresh: T.kneeReturnThresh });
}

// ── Rep peak detection ────────────────────────────────────────────────────────

export function findRepPeaks(frames) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  return findPeaks(usable, avgKneeAngle, T.kneeFlexThresh, 'below', T.minRepGapMs, 3, T.kneeReturnThresh);
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

function _analyzeFront(lm) {
  const need = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP];
  if (!need.every(i => visible(lm[i]))) return null;

  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const midH = midpoint(lh, rh), midS = midpoint(ls, rs);
  // From the front, this captures lateral torso tilt (left-right), not sagittal lean.
  const lateralTilt = tiltFromVertical(midH, midS);

  const c = [
    ...checkLateralShift(lm),
    ...checkHipHike(lm),
    ...checkKneeValgus(lm, 'Knee Comes Inward/Outward'),
    ...checkFootTurnout(lm),
    // Heel lift is judged from the side view only (see _analyzeSide): from the
    // front, heel vs forefoot height is not legible and produced false flags.
    ...checkHeadNeutralFront(lm),
  ];

  if (Math.abs(lateralTilt) > T.trunkLateralDeg) c.push('Torso Rotates/Leans Sideways');

  // Retain the image-plane knee angle for technical provenance. Approximate
  // depth is presented only from the side view, where sagittal geometry is
  // actually visible.
  const kneeAng = avgKneeAngle(lm);

  return {
    compensations: c,
    metrics: {
      lateralTilt: round(lateralTilt), kneeAng: round(kneeAng),
      lateralShift: round(midH.x - midpoint(lm[L.LEFT_ANKLE], lm[L.RIGHT_ANKLE]).x, 3),
    },
  };
}

function _analyzeSide(lm) {
  const need = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP];
  if (!need.every(i => visible(lm[i]))) return null;

  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const midH = midpoint(lh, rh), midS = midpoint(ls, rs);
  const sagTilt = tiltFromVertical(midH, midS);

  const c = [
    ...checkHeadNeutralSide(lm),
    ...checkHeelLift(lm),
  ];
  if (Math.abs(sagTilt) > T.trunkSagDeg) c.push('Forward Trunk Lean');

  const kneeAng = avgKneeAngle(lm);
  const thighAngle = thighAngleFromHorizontal(lm);
  if (Number.isFinite(thighAngle) && thighAngle > T.parallelThighDeg) {
    c.push('Does Not Reach Parallel Depth');
  }

  return {
    compensations: c,
    metrics: { sagTilt: round(sagTilt), kneeAng: round(kneeAng), thighAngle: round(thighAngle) },
  };
}

// ── analyzeView ───────────────────────────────────────────────────────────────

export const analyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront, side: _analyzeSide },
);

// ── Undetectable compensations ────────────────────────────────────────────────

export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobility',
  'Asymmetrical Hip Rotation (Left)',
  'Asymmetrical Hip Rotation (Right)',
  'Excessive Pronation/Supination (Left)',
  'Excessive Pronation/Supination (Right)',
  // "Butt wink" (posterior pelvic tilt below parallel) is not directly detectable
  // from 33 MediaPipe landmarks — no pelvis/sacrum marker. The 'Forward Trunk Lean'
  // flag on the side view catches its most clinically relevant consequence.
  'Posterior Pelvic Tilt Before Femur Parallel With Ground (Butt Wink)',
];
