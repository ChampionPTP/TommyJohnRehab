// Pull analyzer — multi-view, multi-rep (standing pull/row pattern).
// Rep detection: elbow flexion cycle (extended → flexed → extended = 1 rep).
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView,
  checkLateralShift, checkHeadNeutralFront, checkHeadNeutralSide, checkShoulderShrug,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // Relative metric: 0 at rest, rises during pull. Works from all views.
  repScore:        0.30,  // score must exceed 30% of pull range to open gate
  repReturn:       0.08,  // rep counted once score falls back below 8% (near standing)
  minRepGapMs:     1200,
  flexPeakAngle:    90,   // elbow angle at full pull-back (for normalization)
  spreadFull:      0.40,  // elbow-span / shoulder-span increase that maps to score 1.0
  // Compensation analysis thresholds (unchanged)
  elbowFlareFrac:  0.35,
  trunkSagDeg:      15,
  lumbHyperextDeg:  22,
  shoulderTiltFrac: 0.05,
};

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// ── Row depth metric ──────────────────────────────────────────────────────────
// ── Row depth metric factory ──────────────────────────────────────────────────
// Returns 0 at rest, rising toward 1 at peak elbow pull-back. Works from any
// camera angle because both sub-scores are relative to the athlete's OWN
// starting position — absolute angle offsets cancel out.
//
// Sub-score 1 (flexScore): how much the elbow has bent BELOW the standing
//   baseline angle. 0 at rest, rises as elbows flex during the pull.
//   Reliable from side view; also contributes from front/back.
//
// Sub-score 2 (spreadScore): how much the elbow span has WIDENED beyond the
//   standing baseline. 0 at rest, rises as elbows flare out during pull-back.
//   Reliable from front/back; suppressed from side (shoulder span collapses).

function makeRowMetric() {
  let baselineElbow     = null; // largest elbow angle seen = most extended = rest
  let baselineSpread    = null; // elbow-span / shoulder-span ratio at rest
  let baselineElbowDrop = null; // minimum (elbowY-shoulderY)/torso seen = arms most forward
  const VIZ = 0.05;

  return function (lm, wlm) {
    const src     = wlm || lm;
    const angleFn = wlm ? angleDeg3D : angleDeg;

    // ── Sub-score 1: relative elbow flex ─────────────────────────────────────
    // Primary signal from side view, or any view when 3D world landmarks work.
    let flexScore = 0;
    const candidates = [];
    for (const [s, e, w] of [
      [L.LEFT_SHOULDER,  L.LEFT_ELBOW,  L.LEFT_WRIST],
      [L.RIGHT_SHOULDER, L.RIGHT_ELBOW, L.RIGHT_WRIST],
    ]) {
      if (!visible(lm[s], VIZ) || !visible(lm[e], VIZ) || !visible(lm[w], VIZ)) continue;
      const a = angleFn(src[s], src[e], src[w]);
      if (!Number.isFinite(a)) continue;
      const vis = Math.min(lm[s].visibility ?? 0, lm[e].visibility ?? 0, lm[w].visibility ?? 0);
      candidates.push({ a, vis });
    }
    if (candidates.length > 0) {
      let elbowAngle;
      if (candidates.length === 1) {
        elbowAngle = candidates[0].a;
      } else {
        const [c0, c1] = candidates;
        elbowAngle = Math.abs(c0.vis - c1.vis) > 0.25
          ? (c0.vis > c1.vis ? c0.a : c1.a)
          : Math.min(c0.a, c1.a);
      }
      if (baselineElbow === null || elbowAngle > baselineElbow) baselineElbow = elbowAngle;
      const range = Math.max(baselineElbow - T.flexPeakAngle, 20);
      flexScore = clamp01((baselineElbow - elbowAngle) / range);
    }

    // ── Sub-score 2: relative elbow spread ───────────────────────────────────
    // Elbows flare wider than shoulders during pull-back — front/back views.
    let spreadScore = 0;
    const le = lm[L.LEFT_ELBOW], re = lm[L.RIGHT_ELBOW];
    const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
    if (visible(le, VIZ) && visible(re, VIZ) && visible(ls, VIZ) && visible(rs, VIZ)) {
      const shoulderSpan = Math.abs(ls.x - rs.x);
      if (shoulderSpan >= 0.08) {
        const spreadRatio = Math.abs(le.x - re.x) / shoulderSpan;
        if (baselineSpread === null || spreadRatio < baselineSpread) baselineSpread = spreadRatio;
        spreadScore = clamp01((spreadRatio - baselineSpread) / T.spreadFull);
      }
    }

    // ── Sub-score 3: elbow foreshortening drop (front/back views) ────────────
    // When arms are extended toward/away from the camera, the upper arm is
    // horizontal — elbows appear foreshortened near shoulder Y in the 2D frame.
    // When arms are pulled back to sides, elbows drop to their anatomical Y
    // position below the shoulder. Track minimum (elbowY-shoulderY)/torso as
    // the baseline; score rises as elbows drop back to the natural position.
    // This directly captures depth-axis rowing motion from a front/back camera.
    let foreshortenScore = 0;
    const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
    if (visible(le, VIZ) && visible(re, VIZ) &&
        visible(ls, VIZ) && visible(rs, VIZ) &&
        visible(lh, VIZ) && visible(rh, VIZ)) {
      const elbowY   = (le.y + re.y) / 2;
      const shoulderY = (ls.y + rs.y) / 2;
      const hipY     = (lh.y + rh.y) / 2;
      const torso    = Math.max(Math.abs(hipY - shoulderY), 0.05);
      const dropRatio = (elbowY - shoulderY) / torso;
      // Baseline = minimum dropRatio = elbows closest to shoulder Y = arms extended
      if (baselineElbowDrop === null || dropRatio < baselineElbowDrop) {
        baselineElbowDrop = dropRatio;
      }
      // Score rises as elbows descend past baseline (anatomical drop during pull)
      foreshortenScore = clamp01((dropRatio - baselineElbowDrop) / 0.40);
    }

    return Math.max(flexScore, spreadScore, foreshortenScore);
  };
}

// ── Debug metric factory (for debug-analyzer.html) ───────────────────────────
export function createMetricFn(_opts = {}) { return makeRowMetric(); }
export const DEBUG_T = { threshold: 0.30, returnThresh: 0.08, direction: 'above', minRepGapMs: 1200, label: 'Row Score (0–1)' };

// ── Live rep detector ─────────────────────────────────────────────────────────

export function createRepDetector() {
  return makeDetector(makeRowMetric(), T.repScore, 'above',
    { returnThresh: T.repReturn });
}

// ── Rep peak detection ────────────────────────────────────────────────────────

export function findRepPeaks(frames) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  return findPeaks(usable, makeRowMetric(), T.repScore, 'above',
    T.minRepGapMs, 3, T.repReturn);
}

// ── Elbow flare check ─────────────────────────────────────────────────────────

function checkElbowFlare(lm) {
  const ls = lm[L.LEFT_SHOULDER],  le = lm[L.LEFT_ELBOW];
  const rs = lm[L.RIGHT_SHOULDER], re = lm[L.RIGHT_ELBOW];
  if (!visible(ls)||!visible(le)||!visible(rs)||!visible(re)) return [];
  const shoulderSpan = Math.abs(ls.x - rs.x) || 0.2;
  const c = [];
  if (Math.abs(le.x - ls.x) > shoulderSpan * T.elbowFlareFrac) c.push('Elbow Flares (Left)');
  if (Math.abs(re.x - rs.x) > shoulderSpan * T.elbowFlareFrac) c.push('Elbow Flares (Right)');
  return c;
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

function _analyzeFront(lm) {
  const c = [
    ...checkLateralShift(lm),
    ...checkElbowFlare(lm),
    ...checkHeadNeutralFront(lm),
    ...checkShoulderShrug(lm, 0.18),
  ];
  return { compensations: c, metrics: {} };
}

function _analyzeSide(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const c = [...checkHeadNeutralSide(lm)];

  if (visible(ls)&&visible(rs)&&visible(lh)&&visible(rh)) {
    const sagTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
    // At peak row (elbows fully pulled back), excessive lumbar extension = hyperextension
    if (Math.abs(sagTilt) > T.lumbHyperextDeg) c.push('Low Back Hyperextension at End Range');
    else if (Math.abs(sagTilt) > T.trunkSagDeg) c.push('Unable To Maintain Neutral Spine');
  }

  return { compensations: [...new Set(c)], metrics: {} };
}

function _analyzeBack(lm) {
  return {
    compensations: [
      ...checkLateralShift(lm, true),
      ...checkElbowFlare(lm),
      ...checkHeadNeutralFront(lm),
      ...checkShoulderShrug(lm, 0.18),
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
  'Hypermobile',
  'Asymmetrical Scapular Motions',
  'Excessive Anterior Shoulder Tilt/Glide (Left)',
  'Excessive Anterior Shoulder Tilt/Glide (Right)',
];
