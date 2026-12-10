// Push analyzer — multi-view, multi-rep (standing push/press pattern).
// Rep detection: elbow extension cycle (bent → extended → bent = 1 rep).
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round } from '../pose/geometry.js';
import {
  makeTwoGateDetector, buildAnalyzeView,
  checkLateralShift, checkHeadNeutralFront, checkHeadNeutralSide,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // Two-gate cycle: elbows must first LOAD (bend) below the load threshold, then
  // PRESS back above the extension threshold to complete a rep. Earlier 105/150
  // gates missed shallow push-ups and any rep where the elbow angle from the
  // pose stayed in the 110–145° band the whole way.
  elbowLoadThresh: 120,
  elbowExtThresh:  140,
  // Horizontal push-ups use change from the athlete's own support position to
  // identify an attempt. These are capture-quality gates, not a depth grade.
  pushUpLoadExcursion: 12,
  pushUpReturnExcursion: 8,
  minRepGapMs:     1000,
  elbowFlareFrac:  0.30,
  trunkSagDeg:     15,
  lumbExtDeg:      20,
};

// ── Average elbow angle metric ────────────────────────────────────────────────

function avgElbowAngle(lm, wlm) {
  const src = wlm || lm;
  const angle = wlm ? angleDeg3D : angleDeg;
  const angles = [];
  if (visible(lm[L.LEFT_SHOULDER])&&visible(lm[L.LEFT_ELBOW])&&visible(lm[L.LEFT_WRIST])) {
    const a = angle(src[L.LEFT_SHOULDER], src[L.LEFT_ELBOW], src[L.LEFT_WRIST]);
    if (Number.isFinite(a)) angles.push(a);
  }
  if (visible(lm[L.RIGHT_SHOULDER])&&visible(lm[L.RIGHT_ELBOW])&&visible(lm[L.RIGHT_WRIST])) {
    const a = angle(src[L.RIGHT_SHOULDER], src[L.RIGHT_ELBOW], src[L.RIGHT_WRIST]);
    if (Number.isFinite(a)) angles.push(a);
  }
  return angles.length ? angles.reduce((s, v) => s + v, 0) / angles.length : null;
}

// ── Debug metric factory (for debug-analyzer.html) ───────────────────────────
export function createMetricFn(_opts = {}) { return avgElbowAngle; }
// Push uses a two-gate system; the debug page shows the raw elbow angle.
// Threshold shown = load threshold (elbows must dip below this).
export const DEBUG_T = { threshold: 120, returnThresh: 140, direction: 'below', minRepGapMs: 1000, label: 'Elbow Angle (°)' };

// ── Live rep detector ─────────────────────────────────────────────────────────
// Two-gate: elbows must first LOAD below elbowLoadThresh, then PRESS above
// elbowExtThresh. Prevents counting a rep from a barely-bent starting position.

function makePushUpAttemptDetector(onPeak = null) {
  let supportAngle = null;
  let minimumAngle = null;
  let minimumFrame = null;
  let loaded = false;
  let count = 0;
  return {
    get count() { return count; },
    tick(lm, wlm = null, frame = null) {
      const angle = avgElbowAngle(lm, wlm);
      if (!Number.isFinite(angle)) return count;
      if (!loaded) {
        supportAngle = supportAngle === null ? angle : Math.max(supportAngle, angle);
        if (supportAngle - angle >= T.pushUpLoadExcursion) {
          loaded = true;
          minimumAngle = angle;
          minimumFrame = frame;
        }
      } else {
        if (angle < minimumAngle) {
          minimumAngle = angle;
          minimumFrame = frame;
        }
        if (angle - minimumAngle >= T.pushUpReturnExcursion) {
          count += 1;
          if (minimumFrame && onPeak) onPeak(minimumFrame);
          loaded = false;
          supportAngle = angle;
          minimumAngle = null;
          minimumFrame = null;
        }
      }
      return count;
    },
  };
}

export function createRepDetector() {
  const standing = makeTwoGateDetector(avgElbowAngle, T.elbowLoadThresh, 'below', T.elbowExtThresh);
  const pushUp = makePushUpAttemptDetector();
  let horizontal = null;
  return {
    get count() { return horizontal ? pushUp.count : standing.count; },
    tick(lm, wlm = null) {
      if (horizontal === null) horizontal = isHorizontalPush(lm);
      return horizontal ? pushUp.tick(lm, wlm) : standing.tick(lm, wlm);
    },
  };
}

// ── Rep peak detection ────────────────────────────────────────────────────────
// Peak frame captured at the press position (most extended) after the load gate.

export function findRepPeaks(frames) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  const horizontal = usable.find(frame => frame.lm)?.lm;
  if (horizontal && isHorizontalPush(horizontal)) {
    const peaks = [];
    const detector = makePushUpAttemptDetector(frame => peaks.push(frame));
    for (const frame of usable) {
      detector.tick(frame.lm, frame.wlm, frame);
      if (peaks.length >= 3) break;
    }
    return peaks;
  }
  // Match the live Push detector exactly: one peak is accepted when a loaded
  // elbow cycle crosses back into extension. The previous generic offline
  // helper waited for the following descent and also imposed a second timing
  // filter, so valid live-counted push-ups could disappear after capture.
  const peaks = [];
  let ema = null;
  let state = 'pre';
  for (const frame of usable) {
    const raw = avgElbowAngle(frame.lm, frame.wlm);
    if (!Number.isFinite(raw)) continue;
    ema = ema === null ? raw : 0.4 * raw + 0.6 * ema;
    if (state === 'pre' && ema < T.elbowLoadThresh) {
      state = 'loaded';
    } else if (state === 'loaded' && ema > T.elbowExtThresh) {
      peaks.push(frame);
      state = 'pre';
      if (peaks.length >= 3) break;
    }
  }
  return peaks;
}

// ── Elbow flare check ─────────────────────────────────────────────────────────
// Elbows should track roughly in line with the shoulders.
// Flare = elbow's x deviation from shoulder exceeds threshold fraction of shoulder span.

function checkElbowFlare(lm) {
  const ls = lm[L.LEFT_SHOULDER],  le = lm[L.LEFT_ELBOW];
  const rs = lm[L.RIGHT_SHOULDER], re = lm[L.RIGHT_ELBOW];
  if (!visible(ls)||!visible(le)||!visible(rs)||!visible(re)) return [];
  const shoulderSpan = Math.abs(ls.x - rs.x) || 0.2;
  const c = [];
  if (Math.abs(le.x - ls.x) > shoulderSpan * T.elbowFlareFrac) c.push('Elbows Flare Inward/Outward (Left)');
  if (Math.abs(re.x - rs.x) > shoulderSpan * T.elbowFlareFrac) c.push('Elbows Flare Inward/Outward (Right)');
  return c;
}

// ── Elbow full-extension check ────────────────────────────────────────────────

function checkElbowExtension(lm) {
  const ls = lm[L.LEFT_SHOULDER],  le = lm[L.LEFT_ELBOW],  lw = lm[L.LEFT_WRIST];
  const rs = lm[L.RIGHT_SHOULDER], re = lm[L.RIGHT_ELBOW], rw = lm[L.RIGHT_WRIST];
  const c = [];
  if (visible(ls)&&visible(le)&&visible(lw)) {
    const a = angleDeg(ls, le, lw);
    if (Number.isFinite(a) && a < T.elbowExtThresh - 20) c.push('Elbow Does Not Extend (Left)');
  }
  if (visible(rs)&&visible(re)&&visible(rw)) {
    const a = angleDeg(rs, re, rw);
    if (Number.isFinite(a) && a < T.elbowExtThresh - 20) c.push('Elbow Does Not Extend (Right)');
  }
  return c;
}

// ── Hip sag / pike check (plank/push-up position) ─────────────────────────────
// Detects when the athlete's hips drop (sag) or rise (pike) out of a straight
// shoulder-hip-ankle line. Only fires when the body is roughly horizontal —
// vertical stance presses are skipped.

export function isHorizontalPush(lm) {
  const ls = lm[L.LEFT_SHOULDER],  rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],       rh = lm[L.RIGHT_HIP];
  const la = lm[L.LEFT_ANKLE],     ra = lm[L.RIGHT_ANKLE];
  if (!visible(ls)||!visible(rs)||!visible(lh)||!visible(rh)||!visible(la)||!visible(ra)) return false;

  const midS = midpoint(ls, rs);
  const midA = midpoint(la, ra);

  // Only apply when body is in roughly horizontal plank position.
  // If the shoulder-to-ankle vertical span is large, athlete is standing.
  const vertSpread = Math.abs(midS.y - midA.y);
  return vertSpread <= 0.35;
}

function checkHipSagPike(lm) {
  if (!isHorizontalPush(lm)) return [];
  const midS = midpoint(lm[L.LEFT_SHOULDER], lm[L.RIGHT_SHOULDER]);
  const midH = midpoint(lm[L.LEFT_HIP], lm[L.RIGHT_HIP]);
  const midA = midpoint(lm[L.LEFT_ANKLE], lm[L.RIGHT_ANKLE]);

  // Expected hip Y = average of shoulder Y and ankle Y (straight plank line)
  const expectedHipY = (midS.y + midA.y) / 2;
  const tol = 0.05; // ~5% of image height
  const c = [];
  if (midH.y > expectedHipY + tol) c.push('Hips Sag / Low Back Drops');
  if (midH.y < expectedHipY - tol) c.push('Hips Pike Upward');
  return c;
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

function _analyzeFront(lm, opts = {}, wlm = null) {
  const c = [
    ...checkLateralShift(lm),
    ...checkElbowFlare(lm),
    ...checkElbowExtension(lm),
    ...checkHeadNeutralFront(lm),
  ];
  return { compensations: c, metrics: {} };
}

function _analyzeSide(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  const c = [
    ...checkHeadNeutralSide(lm),
    ...checkHipSagPike(lm),
  ];

  // A push-up is horizontal by design. Vertical-standing trunk language is
  // only meaningful for a standing press; push-up body-line findings come
  // from the shoulder-to-hip-to-ankle check above.
  if (!isHorizontalPush(lm) && visible(ls)&&visible(rs)&&visible(lh)&&visible(rh)) {
    const sagTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
    if (Math.abs(sagTilt) > T.lumbExtDeg) c.push('Excessive Lumbar Extension/Anterior Tilt');
    if (Math.abs(sagTilt) > T.trunkSagDeg) c.push('Unable to Maintain Neutral Spine');
  }

  return { compensations: [...new Set(c)], metrics: {} };
}

function _analyzeBack(lm) {
  return {
    compensations: [
      ...checkLateralShift(lm, true),
      ...checkElbowFlare(lm),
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
  'Scapular Winging (Left)',
  'Scapular Winging (Right)',
  'Asymmetrical Scapular Motions',
  'Anterior Humeral Glide',
  'Trunk Rotates During Movement',
];
