// Hinge analyzer — multi-view, multi-rep.
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round, isoDx } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView, consolidateViews as _consolidateViews,
  checkLateralShift, checkKneeValgus,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // Hip angle (shoulder-hip-knee) at depth: standing ~175°, hinge ≤ ~140° qualifies as movement
  hipAngleThresh:  140,   // activate when shoulders begin folding down (more lenient)
  hipAngleReturn:  160,   // rep counted only once angle rises back above this (standing)
  // Fallback hip-descent metric for views where the hip angle is not reliable
  hipNormThresh:   0.50,
  hipNormReturn:   0.46,
  // Tertiary fallback: shoulder y / ankle y ratio (rises as athlete folds).
  // Standing ≈ 0.31, full hinge ≈ 0.55+. Threshold chosen well above standing.
  shoulderDescentThresh: 0.40,
  shoulderDescentReturn: 0.36,
  minRepGapMs:     1500,
  // Flag a knee bent 30° or more (knee angle 150° or less). Anthony, Dec 3
  // 2026: his own toe touch had about 22° of bend, which is plain to see, and
  // the old 40° cutoff (140°) was too far away to catch real knee bend.
  kneeFlexDeg:     150,
  // Minimum hip angle seen at peak frame to qualify as a real hinge
  hipAngleAtPeak:  150,
  // Posterior hip shift: at peak, hips should be on the opposite side of ankles vs shoulders.
  posteriorShiftMin: 0.02,
  // Front/back-view torso lateral lean (tilt of midHip→midShoulder line from vertical)
  torsoLeanDeg:    8,
  // The trunk counts as folded (front/back view) once the shoulders are less
  // than one shoulder-width above the hips in the picture. Folded, a sideways
  // lean is the shoulders' midpoint sitting more than a quarter of that width
  // off the hips' midpoint. Starting values, to tune against recordings.
  foldedTrunkRatio: 1.0,
  foldedLeanOffset: 0.25,
  // Reach: fingertips vs toes at the bottom of the toe touch, as a fraction of
  // the athlete's shin length (knee→ankle). MediaPipe's hand point sits around
  // the index knuckle, a few cm short of the fingertip, so the clean cut-off
  // allows ~15% of a shin (≈6 cm). 0.75 ≈ fingertips around mid-shin or higher.
  reachGapClean:   0.15,
  reachGapSevere:  0.75,
};

// Side view: how far the hands stayed ABOVE the toes at the bottom of the
// toe touch, in shin lengths. ≤ 0 = hands at or past the toes.
export function toeReachGap(lm) {
  const VIZ = 0.3;
  const hands = [L.LEFT_INDEX, L.RIGHT_INDEX, L.LEFT_PINKY, L.RIGHT_PINKY, L.LEFT_THUMB, L.RIGHT_THUMB]
    .map(i => lm[i]).filter(p => visible(p, VIZ));
  if (!hands.length) [L.LEFT_WRIST, L.RIGHT_WRIST].map(i => lm[i]).filter(p => visible(p, VIZ)).forEach(p => hands.push(p));
  const legs = [
    [lm[L.LEFT_KNEE], lm[L.LEFT_ANKLE], lm[L.LEFT_FOOT_INDEX]],
    [lm[L.RIGHT_KNEE], lm[L.RIGHT_ANKLE], lm[L.RIGHT_FOOT_INDEX]],
  ].filter(ps => ps.every(p => visible(p, VIZ)));
  if (!hands.length || !legs.length) return null;
  const shin = legs.map(([k, a]) => Math.hypot(isoDx(k, a), a.y - k.y)).reduce((x, y) => Math.max(x, y), 0);
  if (shin < 0.03) return null;
  const toeY = Math.max(...legs.map(([, , t]) => t.y));        // lower toe (image y down)
  const handY = Math.max(...hands.map(p => p.y));              // lowest hand point
  return (toeY - handY) / shin;
}

// ── Average hip angle (shoulder-hip-knee) ─────────────────────────────────────
// Best from side view; falls back gracefully on front/back. Uses a relaxed
// visibility threshold so a partially occluded far side still feeds the signal.

function avgHipAngle(lm, wlm) {
  const src = wlm || lm;
  const angle = wlm ? angleDeg3D : angleDeg;
  const ls = src[L.LEFT_SHOULDER],  lh = src[L.LEFT_HIP],  lk = src[L.LEFT_KNEE];
  const rs = src[L.RIGHT_SHOULDER], rh = src[L.RIGHT_HIP], rk = src[L.RIGHT_KNEE];
  const VIZ = 0.3;
  const lOk = visible(lm[L.LEFT_SHOULDER],  VIZ) && visible(lm[L.LEFT_HIP],  VIZ) && visible(lm[L.LEFT_KNEE],  VIZ);
  const rOk = visible(lm[L.RIGHT_SHOULDER], VIZ) && visible(lm[L.RIGHT_HIP], VIZ) && visible(lm[L.RIGHT_KNEE], VIZ);
  const angles = [];
  if (lOk) { const a = angle(ls, lh, lk); if (Number.isFinite(a)) angles.push(a); }
  if (rOk) { const a = angle(rs, rh, rk); if (Number.isFinite(a)) angles.push(a); }
  return angles.length ? angles.reduce((s, x) => s + x, 0) / angles.length : null;
}

// ── Hip-descent fallback (for front/back views, also catches side view) ──────
// Picks the best-visible side per landmark group so the metric still works
// when the far side is occluded from the camera.

function hipNorm(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const la = lm[L.LEFT_ANKLE],    ra = lm[L.RIGHT_ANKLE];
  const VIZ = 0.3;
  const pickY = (l, r) => {
    const lv = visible(l, VIZ), rv = visible(r, VIZ);
    if (lv && rv) return (l.y + r.y) / 2;
    if (lv) return l.y;
    if (rv) return r.y;
    return null;
  };
  const sY = pickY(ls, rs), hY = pickY(lh, rh), aY = pickY(la, ra);
  if (sY === null || hY === null || aY === null) return null;
  const denom = aY - sY;
  if (denom < 0.1) return null;
  return (hY - sY) / denom;
}

// ── Shoulder descent (front/back fallback) ───────────────────────────────────
// When bending forward into a hinge the shoulders drop sharply in image y.
// This works from the front/back even when the hip-shoulder-knee angle is
// nearly degenerate (limbs collapsing into the depth axis). Returns shoulder
// y normalized by shoulder→ankle distance so capture distance doesn't matter.
// Rises as the athlete folds (positive direction = below standing baseline).
function shoulderDescent(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const la = lm[L.LEFT_ANKLE],    ra = lm[L.RIGHT_ANKLE];
  const VIZ = 0.3;
  const pickY = (l, r) => {
    const lv = visible(l, VIZ), rv = visible(r, VIZ);
    if (lv && rv) return (l.y + r.y) / 2;
    if (lv) return l.y;
    if (rv) return r.y;
    return null;
  };
  const sY = pickY(ls, rs), aY = pickY(la, ra);
  if (sY === null || aY === null) return null;
  // Standing: shoulder y ≈ 0.30, ankle y ≈ 0.95 → ratio ≈ 0.31
  // Full hinge: shoulder y ≈ 0.55, ankle y ≈ 0.95 → ratio ≈ 0.58
  return sY / aY;
}

// ── Live rep detector ─────────────────────────────────────────────────────────
// Uses hip angle as primary criterion — a complete rep requires descending below
// hipAngleThresh AND returning above hipAngleReturn (full hinge-stand cycle).

export function createRepDetector() {
  return makeDetector(avgHipAngle, T.hipAngleThresh, 'below', { returnThresh: T.hipAngleReturn });
}

// ── Rep peak detection ────────────────────────────────────────────────────────
// Hip-angle peaks with fallback to hipNorm when hip angle is not available.
// Peak frames are additionally validated to ensure adequate hinge depth.

export function findRepPeaks(frames) {
  const usable = frames.filter(f => f.lm?.length >= 33);

  // Try hip-angle based detection first
  let peaks = findPeaks(usable, avgHipAngle, T.hipAngleThresh, 'below', T.minRepGapMs, 3, T.hipAngleReturn);

  // Fallback: if hip angle didn't fire (e.g. front/back view obscures landmarks),
  // use hip-descent metric to still capture peak frames for compensation analysis.
  if (peaks.length === 0) {
    peaks = findPeaks(usable, hipNorm, T.hipNormThresh, 'above', T.minRepGapMs, 3, T.hipNormReturn);
  }

  // Tertiary fallback: when bending toward the camera the hip-shoulder-knee
  // triangle collapses into the depth axis and hipNorm denominator (ankle-shoulder
  // y-distance) shrinks, both rendering those metrics unreliable. Shoulder/ankle
  // y-ratio rises monotonically with fold depth and survives this projection.
  if (peaks.length === 0) {
    peaks = findPeaks(usable, shoulderDescent, T.shoulderDescentThresh, 'above', T.minRepGapMs, 3, T.shoulderDescentReturn);
  }

  // Validate: discard any peak where the hip wasn't sufficiently flexed.
  // null hip angle (landmark unavailable) is allowed through so fallback peaks pass.
  return peaks.filter(f => {
    const a = avgHipAngle(f.lm, f.wlm);
    return a === null || a < T.hipAngleAtPeak;
  });
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

// Lateral torso lean — tilt of midHip→midShoulder line from vertical, viewed from front/back.
function checkTorsoLeanLateral(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls) || !visible(rs) || !visible(lh) || !visible(rh)) return [];
  const midH = midpoint(lh, rh), midS = midpoint(ls, rs);
  // From the front, folding forward drops the shoulders to hip height in the
  // picture. The hip-to-shoulder line then has almost no length, and the tilt
  // of a line that short swings wildly on a point's worth of wobble: every rep
  // was flagged as a sideways lean on a centered athlete (Diwesh's recording,
  // Dec 1 2026). While the trunk is folded that far, judge the lean by how far
  // the shoulders sit off-center over the hips instead of by the tilt.
  const width = Math.max(Math.abs(isoDx(ls, rs)), Math.abs(isoDx(lh, rh)));
  const trunkHeight = midH.y - midS.y;            // shoulders above hips: positive
  if (width > 0 && trunkHeight < width * T.foldedTrunkRatio) {
    const offCenter = Math.abs(isoDx(midH, midS)) / width;
    return offCenter > T.foldedLeanOffset ? ['Torso Rotates/Leans Sideways'] : [];
  }
  const tilt = tiltFromVertical(midH, midS);
  return Math.abs(tilt) > T.torsoLeanDeg ? ['Torso Rotates/Leans Sideways'] : [];
}

function _analyzeFront(lm) {
  const lh = lm[L.LEFT_HIP],   rh = lm[L.RIGHT_HIP];
  const lk = lm[L.LEFT_KNEE],  rk = lm[L.RIGHT_KNEE];
  const la = lm[L.LEFT_ANKLE], ra = lm[L.RIGHT_ANKLE];
  const lLegVisible = visible(lh) && visible(lk) && visible(la);
  const rLegVisible = visible(rh) && visible(rk) && visible(ra);

  const lKneeAng = lLegVisible ? angleDeg(lh, lk, la) : null;
  const rKneeAng = rLegVisible ? angleDeg(rh, rk, ra) : null;

  // No "Foot Turns Outward" on the toe touch (Anthony, Dec 5 2026). The feet
  // do not move during a toe touch: a turned-out foot is how the athlete set
  // up, not something that happens in the rep, and it was being called out on
  // every rep. The other lower-body tests keep the check.
  const c = [
    ...checkLateralShift(lm),
    ...checkTorsoLeanLateral(lm),
  ];

  // Knee flexion check — any meaningful bend during a hinge is a compensation.
  // Label must match the canonical vocabulary in movement-screen.js ('Excessive
  // Knee Flexion'); a mismatched string never reconciles with coach labels.
  // On the toe touch a bent knee is always reported for both sides, in the
  // front view as well as the side view (Anthony, Dec 5 2026: "excessive knee
  // flexion would be deemed bilateral"; he was still shown "(Right)" alone).
  // The angles below stay per knee.
  const bent = a => Number.isFinite(a) && a < T.kneeFlexDeg;
  if (bent(lKneeAng) || bent(rKneeAng)) c.push('Excessive Knee Flexion (Left)', 'Excessive Knee Flexion (Right)');

  return {
    compensations: c,
    metrics: {
      lKneeAng: round(lKneeAng),
      rKneeAng: round(rKneeAng),
    },
  };
}

function _analyzeSide(lm) {
  const c = [];
  const VIZ = 0.3;
  // Side view: the far limbs are often occluded, so average whatever is
  // visible (at a relaxed threshold) instead of requiring both sides.
  const pickMid = (a, b) => {
    const pa = lm[a], pb = lm[b];
    const va = visible(pa, VIZ), vb = visible(pb, VIZ);
    if (va && vb) return midpoint(pa, pb);
    return va ? pa : vb ? pb : null;
  };
  const midS = pickMid(L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
  const midH = pickMid(L.LEFT_HIP, L.RIGHT_HIP);
  const midA = pickMid(L.LEFT_ANKLE, L.RIGHT_ANKLE);
  const metrics = {};

  if (midS && midH && midA) {
    // Posterior hip shift: at hinge depth, hips should sit on the opposite side of
    // the ankles from the shoulders (torso forward → hips back). If they're on the
    // same side or barely shifted, flag.
    const shoulderSign = Math.sign(midS.x - midA.x);
    const hipOffset = midH.x - midA.x;
    if (shoulderSign !== 0 && shoulderSign * hipOffset > -T.posteriorShiftMin) {
      c.push('Hips Do Not Shift Posteriorly');
    }
    metrics.hipOffset = round(hipOffset, 3);
  }

  // Knee flexion is a sagittal-plane fault — the side view sees it most clearly.
  const lk = angleDeg(lm[L.LEFT_HIP], lm[L.LEFT_KNEE], lm[L.LEFT_ANKLE]);
  const rk = angleDeg(lm[L.RIGHT_HIP], lm[L.RIGHT_KNEE], lm[L.RIGHT_ANKLE]);
  const lkOk = visible(lm[L.LEFT_KNEE], VIZ) && visible(lm[L.LEFT_ANKLE], VIZ) && visible(lm[L.LEFT_HIP], VIZ);
  const rkOk = visible(lm[L.RIGHT_KNEE], VIZ) && visible(lm[L.RIGHT_ANKLE], VIZ) && visible(lm[L.RIGHT_HIP], VIZ);
  // From the side one leg hides the other, so the camera cannot tell which
  // knee is bending, and "(Left)" only named the leg it happened to read.
  // Anthony, Dec 5 2026: "if the user demonstrates excessive knee bend,
  // assume it is both sides." The more-bent readable knee decides, and both
  // sides get the flag and that angle.
  const readable = [lkOk ? lk : null, rkOk ? rk : null].filter(Number.isFinite);
  const mostBent = readable.length ? Math.min(...readable) : null;
  if (mostBent != null && mostBent < T.kneeFlexDeg) {
    c.push('Excessive Knee Flexion (Left)', 'Excessive Knee Flexion (Right)');
    metrics.lKneeAng = round(mostBent);
    metrics.rKneeAng = round(mostBent);
  } else {
    metrics.lKneeAng = lkOk ? round(lk) : null;
    metrics.rKneeAng = rkOk ? round(rk) : null;
  }

  // Reach: couldn't get the hands down to the toes.
  const gap = toeReachGap(lm);
  if (Number.isFinite(gap) && gap > T.reachGapClean) c.push('Limited Reach (Cannot Touch Toes)');
  metrics.reachGap = round(gap, 3);

  return { compensations: c, metrics };
}

// ── analyzeView ───────────────────────────────────────────────────────────────

// Peak-frame front analysis, exported for focused tests.
export const analyzeFrontPeak = _analyzeFront;
export const analyzeSidePeak = _analyzeSide;

export const analyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront, side: _analyzeSide },
);

// ── Undetectable compensations ────────────────────────────────────────────────

export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobility',
  'Lack of Uniform Curve',
  'Sacral Angle <70 Degrees',
  'Lack of Posterior Weight Shift',
  'Lack of Ankle Plantarflexion (Left)',
  'Lack of Ankle Plantarflexion (Right)',
];
