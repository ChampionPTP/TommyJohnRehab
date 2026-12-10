// Overhead Reach analyzer — multi-view, multi-rep.
// Public API:
//   createRepDetector()               live rep counter (stateful ticker)
//   analyzeView(frames, view)         post-hoc: finds peaks, analyzes each rep, consolidates
//   consolidateViews(viewResults)     merges front/side into final score + comp list
//   UNDETECTABLE_COMPENSATIONS        list of compensations not detectable from landmarks
//
// Thresholds are heuristic — tune against real captures.

import { L, angleDeg, tiltFromVertical, midpoint, dist2D, visible, round } from '../pose/geometry.js';
import { makeDetector, findPeaks, buildAnalyzeView, checkShoulderShrug } from './shared.js';
export { consolidateViews } from './shared.js';

const T = {
  // Front view
  wristAboveShoulderFrac: 0.05,
  wristReturnFrac:       -0.05, // arms must come back below shoulder level before next rep
  lateralShiftFrac: 0.04,
  shrugNormalized: 0.18,
  headTiltFrontDeg: 10,
  elbowFlexDeg: 170,    // flag any elbow bend > ~10° from straight
  armsWidenRatio: 1.5,  // wrist span vs shoulder span; lowered from 1.8 — coach labels flagged
                        // arms-widen the algorithm was missing (3 confirmed FN, 0 FP).
  headToWristRatio: 0.85, // per-wrist x distance from nose / shoulder span; lowered from 1.0 (same FN evidence).
  meaningfulReachAsymmetryRatio: 0.15,
  trunkLateralDeg: -8,
  // Side view
  trunkSagittalDeg: 15,
  headForwardSideFrac: 0.045, // lowered from 0.06 — side-view forward-head was missed (2 confirmed FN, 0 FP).
  // Shoulder flexion at the top of the reach, side view: angle at the shoulder
  // between the trunk (hip→shoulder) and the upper arm (shoulder→elbow). 180°
  // is the arm in line with the trunk. Below this the reach is flagged; the
  // score grades it from here down to 150° (js/movement/criteria.js).
  // Set with Anthony, Nov 14 2026: an athlete could stop well short of
  // overhead and lose nothing as long as the wrists passed the ears.
  shoulderFlexLimitDeg: 165,
  // Rep detection
  minRepGapMs: 1500,
};

// ── Wrist-height metric ───────────────────────────────────────────────────────
// Positive when wrists are above shoulders; at full overhead reach ≈ 0.15–0.25.
// Falls back to a single visible side so the side view (where the far wrist
// and shoulder are typically occluded) still produces a usable rep signal.

function wristHeight(lm) {
  const lw = lm[L.LEFT_WRIST], rw = lm[L.RIGHT_WRIST];
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const VIZ = 0.3;
  const lOk = visible(lw, VIZ) && visible(ls, VIZ);
  const rOk = visible(rw, VIZ) && visible(rs, VIZ);
  if (lOk && rOk) return ((ls.y + rs.y) - (lw.y + rw.y)) / 2;
  if (lOk) return ls.y - lw.y;
  if (rOk) return rs.y - rw.y;
  return null;
}

// ── Live rep detection ────────────────────────────────────────────────────────

export function createRepDetector() {
  // Arms must reach overhead (wrists above shoulders) AND fully return below
  // shoulder level before the next rep counts.
  return makeDetector(wristHeight, T.wristAboveShoulderFrac, 'above', { returnThresh: T.wristReturnFrac });
}

// ── Rep peak detection (post-hoc) ─────────────────────────────────────────────

function findRepPeaks(frames /* , opts */) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  return findPeaks(usable, lm => wristHeight(lm), T.wristAboveShoulderFrac, 'above', T.minRepGapMs, 3, T.wristReturnFrac);
}

// ── Per-view, per-rep analysis ────────────────────────────────────────────────

function _analyzeFront(lm) {
  const need = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_WRIST, L.RIGHT_WRIST,
                L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_ANKLE, L.RIGHT_ANKLE,
                L.LEFT_EAR, L.RIGHT_EAR, L.NOSE, L.LEFT_ELBOW, L.RIGHT_ELBOW];
  if (!need.every(i => visible(lm[i]))) return null;

  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lw = lm[L.LEFT_WRIST],    rw = lm[L.RIGHT_WRIST];
  const le = lm[L.LEFT_ELBOW],    re = lm[L.RIGHT_ELBOW];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const la = lm[L.LEFT_ANKLE],    ra = lm[L.RIGHT_ANKLE];
  const lEar = lm[L.LEFT_EAR],  rEar = lm[L.RIGHT_EAR];
  const nose  = lm[L.NOSE];

  const midH = midpoint(lh, rh), midS = midpoint(ls, rs), midA = midpoint(la, ra);
  const torsoLen       = dist2D(midS, midH) || 1e-6;
  const lateralShift   = midH.x - midA.x;
  const leAng          = angleDeg(ls, le, lw);
  const reAng          = angleDeg(rs, re, rw);
  const shoulderSpan   = Math.abs(ls.x - rs.x) || 1e-6;
  const wristSpan      = Math.abs(lw.x - rw.x);
  const wristHeightAsymmetry = (lw.y - rw.y) / shoulderSpan;
  const trunkTilt      = tiltFromVertical(midH, midS);
  const neckTilt       = tiltFromVertical(midS, nose);
  const leftShrug      = (ls.y - lEar.y) / torsoLen;
  const rightShrug     = (rs.y - rEar.y) / torsoLen;

  const c = [];
  if (lateralShift > T.lateralShiftFrac)       c.push('Lateral Shift/Lean/Rotation (Left)');
  if (lateralShift < -T.lateralShiftFrac)      c.push('Lateral Shift/Lean/Rotation (Right)');
  if (leftShrug  < T.shrugNormalized)          c.push('Shoulder Shrug (Left)');
  if (rightShrug < T.shrugNormalized)          c.push('Shoulder Shrug (Right)');
  // Arms did not reach fully overhead — wrists should clear ear height at peak
  const lEarChk = lm[L.LEFT_EAR], rEarChk = lm[L.RIGHT_EAR];
  if (visible(lEarChk) && visible(lw) && lw.y > lEarChk.y) c.push('Limited Overhead Reach (Left)');
  if (visible(rEarChk) && visible(rw) && rw.y > rEarChk.y) c.push('Limited Overhead Reach (Right)');
  // Within-athlete image-plane comparison catches a visibly lower side even
  // when both wrists happen to clear ear height. The normalized deadband keeps
  // small pose noise from becoming a meaningful asymmetry.
  if (wristHeightAsymmetry > T.meaningfulReachAsymmetryRatio) c.push('Limited Overhead Reach (Left)');
  if (wristHeightAsymmetry < -T.meaningfulReachAsymmetryRatio) c.push('Limited Overhead Reach (Right)');
  if (Math.abs(neckTilt) > T.headTiltFrontDeg) c.push('Head Does Not Maintain Neutral');
  if (leAng < T.elbowFlexDeg)                  c.push('Elbow Flexes (Left)');
  if (reAng < T.elbowFlexDeg)                  c.push('Elbow Flexes (Right)');
  if (wristSpan / shoulderSpan > T.armsWidenRatio) {
    c.push('Arms Widen (Left)'); c.push('Arms Widen (Right)');
  }
  // Each wrist's horizontal offset from the head — flags individual side widening.
  const lWristOffset = Math.abs(lw.x - nose.x) / shoulderSpan;
  const rWristOffset = Math.abs(rw.x - nose.x) / shoulderSpan;
  if (lWristOffset > T.headToWristRatio) c.push('Arms Widen (Left)');
  if (rWristOffset > T.headToWristRatio) c.push('Arms Widen (Right)');
  if (trunkTilt < T.trunkLateralDeg) c.push('Excessive Lumbar Extension/Anterior Tilt/Rib Flare');

  return {
    compensations: c,
    metrics: {
      leAng: round(leAng), reAng: round(reAng),
      lateralShift: round(lateralShift, 3),
      trunkTilt: round(trunkTilt), neckTilt: round(neckTilt),
      leftShrug: round(leftShrug, 3), rightShrug: round(rightShrug, 3),
      wristSpanRatio: round(wristSpan / shoulderSpan, 2),
      wristHeightAsymmetryRatio: round(wristHeightAsymmetry, 2),
      leftHeadToWristRatio: round(lWristOffset, 3),
      rightHeadToWristRatio: round(rWristOffset, 3),
    },
  };
}

// Shoulder flexion (deg) of the arm the camera sees best, or null when the
// hip, shoulder and elbow of neither side are clearly visible. Measured to the
// elbow, not the wrist, so a bent elbow is not counted as lost shoulder range.
function shoulderFlexionDeg(lm) {
  const chain = (hip, shoulder, elbow) => {
    const pts = [lm[hip], lm[shoulder], lm[elbow]];
    if (!pts.every(p => visible(p))) return null;
    return { vis: Math.min(...pts.map(p => p.visibility ?? p.v ?? 1)), deg: angleDeg(...pts) };
  };
  const left  = chain(L.LEFT_HIP,  L.LEFT_SHOULDER,  L.LEFT_ELBOW);
  const right = chain(L.RIGHT_HIP, L.RIGHT_SHOULDER, L.RIGHT_ELBOW);
  const best = left && right ? (left.vis >= right.vis ? left : right) : (left || right);
  return best && Number.isFinite(best.deg) ? best.deg : null;
}

function _analyzeSide(lm) {
  const need = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP];
  if (!need.every(i => visible(lm[i]))) return null;

  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const midH = midpoint(lh, rh), midS = midpoint(ls, rs);

  // From side, tiltFromVertical captures sagittal lean (abs value — direction depends on which way athlete faces).
  const sagTilt = tiltFromVertical(midH, midS);
  const c = [];
  if (Math.abs(sagTilt) > T.trunkSagittalDeg) c.push('Excessive Lumbar Extension/Anterior Tilt/Rib Flare');

  // Forward head: ear x-offset from ipsilateral shoulder (sagittal protrusion from side).
  const rEar = lm[L.RIGHT_EAR], lEar = lm[L.LEFT_EAR];
  const ear      = visible(rEar) ? rEar : visible(lEar) ? lEar : null;
  const shoulder = visible(rEar) ? rs    : visible(lEar) ? ls    : null;
  if (ear && shoulder && Math.abs(ear.x - shoulder.x) > T.headForwardSideFrac) {
    c.push('Head Does Not Maintain Neutral');
  }

  const flexDeg = shoulderFlexionDeg(lm);
  if (flexDeg != null && flexDeg < T.shoulderFlexLimitDeg) c.push('Limited Shoulder Flexion');

  return {
    compensations: c,
    metrics: { sagTilt: round(sagTilt), ...(flexDeg != null ? { shoulderFlexDeg: round(flexDeg) } : {}) },
  };
}

// Deterministic peak-frame boundaries used by focused analyzer validation.
export const analyzeFrontPeak = _analyzeFront;
export const analyzeSidePeak = _analyzeSide;

// ── analyzeView ───────────────────────────────────────────────────────────────
// Use the shared builder so peakFrames are surfaced in the return shape —
// without this, the review-queue exports lose all per-rep frames and downstream
// label-vs-frame tuning can't run.

export { findRepPeaks };

export const analyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront, side: _analyzeSide },
);

// Compensations that require visual coaching review — not detectable from skeleton landmarks.
export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobile',
  'Limited Scapular Upward Rotation (Left)',
  'Limited Scapular Upward Rotation (Right)',
  'Excessive Scapular Upward Rotation (Left)',
  'Excessive Scapular Upward Rotation (Right)',
  'Limited Scapular Protraction (Left)',
  'Limited Scapular Protraction (Right)',
  'Thoracic Spine Remains Kyphotic',
  // NOTE: Limited Overhead Reach and Elbow Flexion are now DETECTED above.
];
