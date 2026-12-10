// Shared utilities imported by every analyzer.
// These replace per-file duplicates and enforce a consistent API contract.

import { L, angleDeg, tiltFromVertical, midpoint, visible, round, withFrameAspect } from '../pose/geometry.js';
import {
  MOVEMENT_EVIDENCE_STATUS,
  assessMovementViewEvidence,
  consolidateMovementEvidence,
  landmarkCoverage,
} from '../movement/evidence-quality.js';

// ── Internal geometry helpers ─────────────────────────────────────────────────
function _hypot2D(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

// ── Generic peak finder ───────────────────────────────────────────────────────
// frames:    array of { t, lm } objects (already filtered to lm.length >= 33)
// metricFn:  (lm) -> number | null
// threshold: numeric threshold
// direction: 'above' — active when metric > threshold, captures the max value
//            'below' — active when metric < threshold, captures the min value
// minGapMs:  minimum ms between successive peaks
// maxReps:   stop after this many peaks
// Returns array of peak frame objects (same shape as frames[i])

// returnThresh (optional): if supplied, a rep is only counted once the metric
// fully crosses this value on the way back — ensuring the full range is completed.
// E.g. for a squat (direction='below', threshold=115°), set returnThresh=155° so
// the athlete must stand back up before a rep is counted.
//
// metricFn signature is (lm, wlm) where wlm is the optional 3D world landmark
// array (in meters, view-invariant). Analyzers prefer wlm when available for
// rep-detection geometry; 2D landmarks remain authoritative for image-space
// compensation checks.
//
// Reps additionally require an internal "true peak" — at least one sample
// where the smoothed metric reverses direction (sign-change in delta) inside
// the active window. This gates out partial / wobbly motions that briefly
// cross the activate threshold without completing the rep.
export function findPeaks(frames, metricFn, threshold, direction = 'above', minGapMs = 1500, maxReps = 3, returnThresh) {
  const alpha      = 0.4;
  const hysteresis = Math.abs(threshold) * 0.07;
  const activateT   = threshold;
  const deactivateT = returnThresh !== undefined
    ? returnThresh
    : (direction === 'above' ? threshold - hysteresis : threshold + hysteresis);

  let ema = null;
  const smoothed = frames.map(f => {
    const raw = metricFn(f.lm, f.wlm);
    if (raw === null || !Number.isFinite(raw)) return null;
    ema = ema === null ? raw : alpha * raw + (1 - alpha) * ema;
    return ema;
  });

  const peaks = [];
  let inActive = false;
  let seqBestVal = direction === 'above' ? -Infinity : Infinity;
  let seqBestIdx = -1;
  let prevVal = null, peakSeen = false;

  for (let i = 0; i < frames.length; i++) {
    const val = smoothed[i];
    if (val === null || !Number.isFinite(val)) continue;

    const shouldActivate   = direction === 'above' ? val > activateT   : val < activateT;
    const shouldDeactivate = direction === 'above' ? val < deactivateT : val > deactivateT;

    if (shouldActivate && !inActive) {
      inActive = true;
      seqBestVal = val;
      seqBestIdx = i;
      peakSeen = false;
    } else if (inActive && !shouldDeactivate) {
      const better = direction === 'above' ? val > seqBestVal : val < seqBestVal;
      if (better) { seqBestVal = val; seqBestIdx = i; }
      // Detect a true reversal: derivative changes sign relative to the
      // activation direction. For 'above' (peak = max), reversal = val drops
      // after rising. For 'below' (peak = min), reversal = val rises after dropping.
      if (prevVal !== null) {
        const delta = val - prevVal;
        if (direction === 'above' && delta < -1e-6) peakSeen = true;
        if (direction === 'below' && delta >  1e-6) peakSeen = true;
      }
    } else if (inActive && shouldDeactivate) {
      inActive = false;
      const lastT = peaks.length ? peaks[peaks.length - 1].t : -Infinity;
      if (peakSeen && seqBestIdx >= 0 && frames[seqBestIdx].t - lastT >= minGapMs) {
        peaks.push(frames[seqBestIdx]);
        if (peaks.length >= maxReps) break;
      }
      seqBestVal = direction === 'above' ? -Infinity : Infinity;
      seqBestIdx = -1;
      peakSeen = false;
    }
    prevVal = val;
  }

  return peaks;
}

// Two-gate peak finder for movements where the rep cycle crosses the metric in
// BOTH directions (e.g. push: elbows must first LOAD below gate1Thresh, then
// PRESS above gate2Thresh). The peak frame captured is the best frame in the
// gate2 (press) window — the compensation-analysis position of interest.
// gate1Dir: direction to reach the load gate ('below' or 'above').
// gate2Thresh: threshold the metric must hit on the return/press leg.
export function findRepPeaksTwoGate(frames, metricFn, gate1Thresh, gate1Dir, gate2Thresh, minGapMs = 1500, maxReps = 3) {
  const gate2Dir = gate1Dir === 'below' ? 'above' : 'below';
  const alpha = 0.4;
  let ema = null;

  const smoothed = frames.map(f => {
    const raw = metricFn(f.lm, f.wlm);
    if (raw === null || !Number.isFinite(raw)) return null;
    ema = ema === null ? raw : alpha * raw + (1 - alpha) * ema;
    return ema;
  });

  const at1 = v => gate1Dir === 'below' ? v < gate1Thresh : v > gate1Thresh;
  const at2 = v => gate2Dir === 'below' ? v < gate2Thresh : v > gate2Thresh;
  const betterGate2 = gate2Dir === 'above'
    ? (a, b) => a > b
    : (a, b) => a < b;

  const peaks = [];
  let state = 'pre'; // 'pre' → 'loaded' (gate1 hit) → rep captured when gate2 hit
  let g2BestVal = gate2Dir === 'above' ? -Infinity : Infinity;
  let g2BestIdx = -1;

  for (let i = 0; i < frames.length; i++) {
    const val = smoothed[i];
    if (val === null) continue;

    if (state === 'pre') {
      if (at1(val)) { state = 'loaded'; g2BestVal = gate2Dir === 'above' ? -Infinity : Infinity; g2BestIdx = -1; }
    } else {
      if (at2(val)) {
        if (betterGate2(val, g2BestVal)) { g2BestVal = val; g2BestIdx = i; }
      } else if (g2BestIdx >= 0 && at1(val)) {
        // Left gate2 zone and back in gate1 — finalise this rep
        const lastT = peaks.length ? peaks[peaks.length - 1].t : -Infinity;
        if (frames[g2BestIdx].t - lastT >= minGapMs) {
          peaks.push(frames[g2BestIdx]);
          if (peaks.length >= maxReps) break;
        }
        g2BestVal = gate2Dir === 'above' ? -Infinity : Infinity;
        g2BestIdx = -1;
      } else if (!at2(val) && !at1(val)) {
        // Transition zone — stay in 'loaded', keep accumulating if gate2 was hit
      }
    }
  }

  // Flush any rep still at gate2 at recording end
  if (g2BestIdx >= 0) {
    const lastT = peaks.length ? peaks[peaks.length - 1].t : -Infinity;
    if (frames[g2BestIdx].t - lastT >= minGapMs) peaks.push(frames[g2BestIdx]);
  }

  return peaks;
}

// ── Generic live rep detector factory ────────────────────────────────────────
// Returns an object with { tick(lm) -> count, get count, reset() }

// options.smoothing:    EMA alpha (0–1). Default 0.4.
// options.hysteresis:   fallback deactivation gap (used only when returnThresh is absent).
// options.returnThresh: if set, a rep is only counted once the metric fully
//   crosses this value on the return leg, guaranteeing the full range was completed.
export function makeDetector(metricFn, threshold, direction = 'above', options = {}) {
  const {
    smoothing    = 0.4,
    hysteresis   = Math.abs(threshold) * 0.07,
    returnThresh,
  } = options;

  const activateT   = threshold;
  const deactivateT = returnThresh !== undefined
    ? returnThresh
    : (direction === 'above' ? threshold - hysteresis : threshold + hysteresis);

  let state = 'idle', count = 0, ema = null, prev = null, peakSeen = false;

  return {
    tick(lm, wlm) {
      const raw = metricFn(lm, wlm);
      if (raw === null || !Number.isFinite(raw)) return count;

      ema = ema === null ? raw : smoothing * raw + (1 - smoothing) * ema;

      const shouldActivate   = direction === 'above' ? ema > activateT   : ema < activateT;
      const shouldDeactivate = direction === 'above' ? ema < deactivateT : ema > deactivateT;

      // Track derivative reversal during the active window. This requires
      // that the athlete really hit a peak (or trough) — not just briefly
      // crossed the activate threshold.
      if (state === 'active' && prev !== null) {
        const delta = ema - prev;
        if (direction === 'above' && delta < -1e-6) peakSeen = true;
        if (direction === 'below' && delta >  1e-6) peakSeen = true;
      }

      if (state === 'idle' && shouldActivate) {
        state = 'active';
        peakSeen = false;
      } else if (state === 'active' && shouldDeactivate) {
        state = 'idle';
        if (peakSeen) count++;
        peakSeen = false;
      }
      prev = ema;
      return count;
    },
    get count() { return count; },
    reset() { state = 'idle'; count = 0; ema = null; prev = null; peakSeen = false; },
  };
}

// ── Two-gate live rep detector ────────────────────────────────────────────────
// For movements where the rep cycle crosses the metric in BOTH directions.
// Example (push): elbows must first LOAD below gate1Thresh, then PRESS above
// gate2Thresh. A rep is counted at the press peak, not on the return.
// gate1Dir: direction to reach the load gate ('below' or 'above').
export function makeTwoGateDetector(metricFn, gate1Thresh, gate1Dir, gate2Thresh, options = {}) {
  const { smoothing = 0.4 } = options;
  const gate2Dir = gate1Dir === 'below' ? 'above' : 'below';

  const at1 = v => gate1Dir === 'below' ? v < gate1Thresh : v > gate1Thresh;
  const at2 = v => gate2Dir === 'below' ? v < gate2Thresh : v > gate2Thresh;

  let ema = null, state = 'pre', count = 0;

  return {
    tick(lm, wlm) {
      const raw = metricFn(lm, wlm);
      if (raw === null || !Number.isFinite(raw)) return count;
      ema = ema === null ? raw : smoothing * raw + (1 - smoothing) * ema;

      if (state === 'pre' && at1(ema))          state = 'loaded';
      else if (state === 'loaded' && at2(ema)) { state = 'pre'; count++; }
      return count;
    },
    get count() { return count; },
    reset() { state = 'pre'; count = 0; ema = null; },
  };
}

// ── Generic analyzeView builder ───────────────────────────────────────────────
// repsFn:        (frames, opts) -> peakFrames[]
// viewAnalyzers: { front, side, back } — each is (lm, opts) -> { compensations, metrics } | null
// Returns analyzeView(frames, view, opts) -> { repCount, compensations, metrics, notes }
// opts may include { side: 'left' | 'right' } for unilateral tests.
// A compensation is flagged if seen in >= min(2, repCount) reps.

export function buildAnalyzeView(repsFn, viewAnalyzers) {
  // opts.videoAspect (frame width / height) makes every 2D angle isotropic —
  // see withFrameAspect in geometry.js.
  return function analyzeView(frames, view, opts = {}) {
    return withFrameAspect(opts.videoAspect, () => analyzeViewInner(frames, view, opts));
  };
  function analyzeViewInner(frames, view, opts) {
    const usable = frames.filter(f => f.lm?.length >= 33);
    if (usable.length < 5) {
      return insufficientViewResult(frames, view, opts, [], [], 'Not enough frames captured.');
    }

    const peaks = repsFn(usable, { ...opts, view });
    if (peaks.length === 0) {
      return insufficientViewResult(
        usable, view, opts, [], [],
        'No reps detected — ensure your whole body was visible throughout.',
      );
    }

    const fn = viewAnalyzers[view];
    if (!fn) {
      return insufficientViewResult(usable, view, opts, peaks, [], `No analyzer for view: ${view}`);
    }

    const guidedViewConfirmed = opts.captureProvenance?.status === 'confirmed'
      && opts.captureProvenance?.view === view
      && (!opts.side || !opts.captureProvenance?.side || opts.captureProvenance.side === opts.side);
    const allRepResults = peaks.map(f => (
      (guidedViewConfirmed || f?.viewOrientationValid === true)
      && landmarkCoverage(f.lm, opts.testId, view, undefined, opts.side).sufficient
        ? fn(f.lm, opts, f.wlm ?? null)
        : null
    ));
    const evidenceQuality = assessMovementViewEvidence({
      frames: usable,
      peaks,
      repResults: allRepResults,
      testId: opts.testId,
      view,
      side: opts.side,
      attemptedRepCount: opts.attemptedRepCount,
      captureProvenance: opts.captureProvenance,
    });
    const repResults = evidenceQuality.usableIndices.map(index => allRepResults[index]);
    if (evidenceQuality.status !== MOVEMENT_EVIDENCE_STATUS.ASSESSABLE) {
      return {
        repCount: evidenceQuality.usableRepCount,
        attemptedRepCount: evidenceQuality.attemptedRepCount,
        compensations: [],
        metrics: {},
        notes: evidenceNote(evidenceQuality),
        evidenceQuality,
        peakFrames: peaks,
        repResults: [],
      };
    }

    const minSeen = Math.min(2, repResults.length);
    const counts = {}, metricAccum = {};

    for (const rep of repResults) {
      for (const comp of rep.compensations) counts[comp] = (counts[comp] || 0) + 1;
      for (const [k, v] of Object.entries(rep.metrics || {})) {
        if (typeof v === 'number') (metricAccum[k] ??= []).push(v);
      }
    }

    const compensations = Object.entries(counts).filter(([, n]) => n >= minSeen).map(([c]) => c);
    const metrics = { repCount: repResults.length };
    for (const [k, vals] of Object.entries(metricAccum)) {
      metrics[k] = round(vals.reduce((a, b) => a + b, 0) / vals.length, 2);
    }

    return {
      repCount: repResults.length,
      attemptedRepCount: evidenceQuality.attemptedRepCount,
      compensations,
      metrics,
      peakFrames: peaks,
      repResults,
      evidenceQuality,
    };
  }
}

function evidenceNote(quality) {
  if (quality.reasons.includes('view_not_confirmed')) return 'Unable to confirm the required camera view.';
  if (quality.reasons.includes('required_landmarks_not_visible')) return 'Required body positions were not visible reliably.';
  return 'Not enough usable reps were captured.';
}

function insufficientViewResult(frames, view, opts, peaks, repResults, notes) {
  const evidenceQuality = assessMovementViewEvidence({
    frames,
    peaks,
    repResults,
    testId: opts.testId,
    view,
    side: opts.side,
    attemptedRepCount: opts.attemptedRepCount,
    captureProvenance: opts.captureProvenance,
  });
  return {
    repCount: 0,
    attemptedRepCount: evidenceQuality.attemptedRepCount,
    compensations: [],
    metrics: {},
    notes,
    evidenceQuality,
    peakFrames: peaks,
    repResults: [],
  };
}

// ── Merge all view results into final score ───────────────────────────────────
// Returns { score: 2|3, compensations: [] }

export function consolidateViews(viewResults) {
  return consolidateMovementEvidence(viewResults);
}

// ── Common compensation check helpers ────────────────────────────────────────

// Hip midpoint x vs ankle midpoint x offset.
// flipped=true for back view (anatomical left/right are swapped).
// threshold 0.04.
export function checkLateralShift(lm, flipped = false) {
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
  const la = lm[L.LEFT_ANKLE], ra = lm[L.RIGHT_ANKLE];
  if (!visible(lh) || !visible(rh) || !visible(la) || !visible(ra)) return [];
  const midH = midpoint(lh, rh);
  const midA = midpoint(la, ra);
  const shift = midH.x - midA.x;
  const c = [];
  if (!flipped) {
    if (shift >  0.04) c.push('Lateral Shift/Lean/Rotation (Left)');
    if (shift < -0.04) c.push('Lateral Shift/Lean/Rotation (Right)');
  } else {
    if (shift < -0.04) c.push('Lateral Shift/Lean/Rotation (Left)');
    if (shift >  0.04) c.push('Lateral Shift/Lean/Rotation (Right)');
  }
  return c;
}

// Left hip higher (smaller y) → Hip Hike (Left), and vice versa.
export function checkHipHike(lm) {
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
  if (!visible(lh) || !visible(rh)) return [];
  const diff = lh.y - rh.y; // negative = left hip higher, positive = right hip higher
  const c = [];
  if (diff < -0.03) c.push('Hip Hike (Left)');
  if (diff >  0.03) c.push('Hip Hike (Right)');
  return c;
}

// Knee x deviates medially from the hip-ankle line by > 0.04.
// Left knee valgus: LEFT_KNEE.x < LEFT_HIP.x - 0.04
// Right knee valgus: RIGHT_KNEE.x > RIGHT_HIP.x + 0.04
export function checkKneeValgus(lm, labelPrefix = 'Knee Comes Inward/Outward') {
  const lh = lm[L.LEFT_HIP], lk = lm[L.LEFT_KNEE];
  const rh = lm[L.RIGHT_HIP], rk = lm[L.RIGHT_KNEE];
  const c = [];
  if (visible(lh) && visible(lk) && lk.x < lh.x - 0.04) c.push(`${labelPrefix} (Left)`);
  if (visible(rh) && visible(rk) && rk.x > rh.x + 0.04) c.push(`${labelPrefix} (Right)`);
  return c;
}

// Foot index vs heel x offset — turned-out foot.
// LEFT foot turned out: LEFT_FOOT_INDEX.x > LEFT_HEEL.x + 0.04
// RIGHT foot turned out: RIGHT_FOOT_INDEX.x < RIGHT_HEEL.x - 0.04
export function checkFootTurnout(lm) {
  const lfi = lm[L.LEFT_FOOT_INDEX], lh = lm[L.LEFT_HEEL];
  const rfi = lm[L.RIGHT_FOOT_INDEX], rh = lm[L.RIGHT_HEEL];
  const c = [];
  if (visible(lfi) && visible(lh)  && lfi.x > lh.x  + 0.04) c.push('Foot Turns Outward (Left)');
  if (visible(rfi) && visible(rh)  && rfi.x < rh.x  - 0.04) c.push('Foot Turns Outward (Right)');
  return c;
}

// Heel y significantly above foot index y (y=0 is top → smaller y = higher).
// LEFT_HEEL.y < LEFT_FOOT_INDEX.y - 0.03 → left heel lifted.
export function checkHeelLift(lm) {
  const lheel = lm[L.LEFT_HEEL], lfi = lm[L.LEFT_FOOT_INDEX];
  const rheel = lm[L.RIGHT_HEEL], rfi = lm[L.RIGHT_FOOT_INDEX];
  const c = [];
  if (visible(lheel) && visible(lfi) && lheel.y < lfi.y - 0.03) c.push('Heel Lifts Off Floor (Left)');
  if (visible(rheel) && visible(rfi) && rheel.y < rfi.y - 0.03) c.push('Heel Lifts Off Floor (Right)');
  return c;
}

// Front view: tiltFromVertical(midShoulder, nose) > 10° → head not neutral.
export function checkHeadNeutralFront(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const nose = lm[L.NOSE];
  if (!visible(ls) || !visible(rs) || !visible(nose)) return [];
  const midS = midpoint(ls, rs);
  const tilt = tiltFromVertical(midS, nose);
  return Math.abs(tilt) > 10 ? ['Head Does Not Maintain Neutral'] : [];
}

// Side view: abs(ear.x - shoulder.x) > 0.06 → forward head.
export function checkHeadNeutralSide(lm) {
  const rEar = lm[L.RIGHT_EAR], lEar = lm[L.LEFT_EAR];
  const rs = lm[L.RIGHT_SHOULDER], ls = lm[L.LEFT_SHOULDER];
  const ear      = visible(rEar) ? rEar : visible(lEar) ? lEar : null;
  const shoulder = visible(rEar) ? rs   : visible(lEar) ? ls   : null;
  if (!ear || !shoulder) return [];
  return Math.abs(ear.x - shoulder.x) > 0.06 ? ['Head Does Not Maintain Neutral'] : [];
}

// Side view: abs(tiltFromVertical(midHip, midShoulder)) > threshDeg.
// Returns ['Excessive Lumbar Extension/Anterior Tilt/Rib Flare'] if violated.
export function checkTrunkSagittal(lm, threshDeg = 15) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls) || !visible(rs) || !visible(lh) || !visible(rh)) return [];
  const midS = midpoint(ls, rs);
  const midH = midpoint(lh, rh);
  const tilt = tiltFromVertical(midH, midS);
  return Math.abs(tilt) > threshDeg ? ['Excessive Lumbar Extension/Anterior Tilt/Rib Flare'] : [];
}

// ── Trunk rotation (3D, requires world landmarks) ─────────────────────────────
// Measures the angle between the shoulder vector and hip vector in the horizontal
// (XZ) world plane. A large angle means the trunk has twisted relative to the
// hips — detected during unilateral movements (lunge, step-down) and push/pull.
// wlm = worldLandmarks array (meters). Returns [] when world landmarks unavailable.
export function checkTrunkRotationWld(wlm, threshDeg = 20) {
  if (!wlm) return [];
  const wls = wlm[L.LEFT_SHOULDER], wrs = wlm[L.RIGHT_SHOULDER];
  const wlh = wlm[L.LEFT_HIP],      wrh = wlm[L.RIGHT_HIP];
  if (!wls || !wrs || !wlh || !wrh) return [];

  const shDx  = wls.x - wrs.x, shDz  = (wls.z  ?? 0) - (wrs.z  ?? 0);
  const hipDx = wlh.x - wrh.x, hipDz = (wlh.z  ?? 0) - (wrh.z  ?? 0);
  const shLen  = Math.hypot(shDx,  shDz);
  const hipLen = Math.hypot(hipDx, hipDz);
  if (shLen < 0.05 || hipLen < 0.05) return [];

  const cos      = (shDx * hipDx + shDz * hipDz) / (shLen * hipLen);
  const angleDiff = Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  return angleDiff > threshDeg ? ['Trunk Rotates During Movement'] : [];
}

// ── Shoulder elevation (shrug) ────────────────────────────────────────────────
// shoulder-to-ear gap / torso length < threshFrac → shoulder has elevated.
// Useful for pull and overhead-reach when checking for excessive shoulder shrug.
export function checkShoulderShrug(lm, threshFrac = 0.18) {
  const ls  = lm[L.LEFT_SHOULDER],  rs  = lm[L.RIGHT_SHOULDER];
  const lh  = lm[L.LEFT_HIP],       rh  = lm[L.RIGHT_HIP];
  const lEar = lm[L.LEFT_EAR],      rEar = lm[L.RIGHT_EAR];
  if (!visible(ls) || !visible(rs) || !visible(lh) || !visible(rh)) return [];
  const midS = midpoint(ls, rs), midH = midpoint(lh, rh);
  const torsoLen = _hypot2D(midS, midH) || 1e-6;
  const c = [];
  if (visible(lEar) && (ls.y - lEar.y) / torsoLen < threshFrac) c.push('Shoulder Elevates/Shrugs (Left)');
  if (visible(rEar) && (rs.y - rEar.y) / torsoLen < threshFrac) c.push('Shoulder Elevates/Shrugs (Right)');
  return c;
}

// ── Landing mechanics ─────────────────────────────────────────────────────────
// Knee angle at landing. flag < minFlexDeg means too stiff (not enough bend).
// stiffThresh: knee angle above which landing is classified as stiff (default 155°).
export function checkLandingKneeFlexion(lm, stiffThresh = 155) {
  const lh = lm[L.LEFT_HIP],   lk = lm[L.LEFT_KNEE],  la = lm[L.LEFT_ANKLE];
  const rh = lm[L.RIGHT_HIP],  rk = lm[L.RIGHT_KNEE], ra = lm[L.RIGHT_ANKLE];
  const angles = [];
  if (visible(lh) && visible(lk) && visible(la)) {
    const a = angleDeg(lh, lk, la);
    if (Number.isFinite(a)) angles.push(a);
  }
  if (visible(rh) && visible(rk) && visible(ra)) {
    const a = angleDeg(rh, rk, ra);
    if (Number.isFinite(a)) angles.push(a);
  }
  if (!angles.length) return [];
  const avg = angles.reduce((s, v) => s + v, 0) / angles.length;
  return avg > stiffThresh ? ['Stiff Landing (Insufficient Knee Flexion)'] : [];
}

// Knee valgus at landing (front view). Same geometry as checkKneeValgus but
// labelled specifically for landing context.
export function checkLandingKneeValgus(lm) {
  const lh = lm[L.LEFT_HIP],  lk = lm[L.LEFT_KNEE];
  const rh = lm[L.RIGHT_HIP], rk = lm[L.RIGHT_KNEE];
  const c = [];
  if (visible(lh) && visible(lk) && lk.x < lh.x - 0.04) c.push('Landing Knee Caves Inward (Left)');
  if (visible(rh) && visible(rk) && rk.x > rh.x + 0.04) c.push('Landing Knee Caves Inward (Right)');
  return c;
}
