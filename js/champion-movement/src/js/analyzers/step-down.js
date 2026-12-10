// Step Down analyzer — multi-view, multi-rep (unilateral balance movement).
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round, isoDx, withFrameAspect } from '../pose/geometry.js';
import {
  findPeaks, buildAnalyzeView,
  checkKneeValgus,
} from './shared.js';

export { consolidateViews } from './shared.js';

// ── Compensation thresholds ───────────────────────────────────────────────────
const COMP = {
  hipDropThresh:       0.025, // left/right hip Y diff; lenient to catch moderate Trendelenburg
  trunkLeanThresh:     0.15,  // shoulder-mid X vs hip-mid X / torso height — catches visible lean
  heelLiftThresh:      0.03,  // heel Y above foot-index Y in normalised coords
  // Dynamic knee valgus: frontal-plane projection angle (FPPA) of the stance
  // leg at the bottom of the rep, relative to the athlete's own standing FPPA.
  // Clinical single-leg-squat screens treat ~8–10° of medial collapse as a
  // meaningful valgus and ~20° as marked.
  valgusDeg:           8,
  valgusSevereDeg:     20,
};

const T = {
  // Rep metric: (hipMidY_current - hipMidY_baseline) / legLen_baseline
  //
  // The hip midpoint descends during every step-down rep regardless of
  // strategy (knee flexion OR hip/trunk strategy). Normalized by the
  // person's own leg length so the threshold is body-size-independent.
  //
  // A personal baseline is established from the first few frames of recording
  // when the athlete is standing tall, eliminating per-person variability.
  //
  // descentThresh: hip drops 8% of leg length → rep in progress
  // returnThresh:  hip returns within 3% of standing → rep counted
  descentThresh: 0.08,
  returnThresh:  0.03,
  minRepGapMs:   900,
};

const VIZ = 0.1;  // lower than default — IMAGE+CPU mode visibility scores are noisier

// ── Hip-descent rep detector ──────────────────────────────────────────────────
// Measures how far the hip mid-point has dropped from the athlete's own
// standing baseline. Works for both knee-dominant and hip-dominant strategies.
// Only requires the two hip landmarks — always visible from any angle.

function getHipAndLeg(lm, side) {
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
  if (!lh || !rh || !visible(lh, VIZ) || !visible(rh, VIZ)) return null;
  const hipY = (lh.y + rh.y) / 2;

  // Use the stance ankle for leg-length normalisation.
  // Falls back to the lower of the two ankles when side is unspecified.
  const la = lm[L.LEFT_ANKLE], ra = lm[L.RIGHT_ANKLE];
  let ankleY = null;
  if (side === 'left'  && la && visible(la, VIZ)) ankleY = la.y;
  if (side === 'right' && ra && visible(ra, VIZ)) ankleY = ra.y;
  if (ankleY === null) {
    // auto or missing: use whichever ankle is lower (more reliable for stance)
    if (la && visible(la, VIZ)) ankleY = la.y;
    if (ra && visible(ra, VIZ)) ankleY = ankleY === null ? ra.y : Math.max(ankleY, ra.y);
  }
  if (ankleY === null) return null;
  const legLen = ankleY - hipY;
  if (legLen < 0.1) return null;   // implausible — bad detection
  return { hipY, legLen };
}

export function createRepDetector(opts = {}) {
  const side = opts.side;
  const BASELINE_FRAMES = 8;
  const SMOOTHING = 0.3;

  let baselineHipY   = null;
  let baselineLegLen = null;
  const baselineBuffer = [];
  let state = 'idle';
  let count = 0;
  let ema   = null;

  return {
    tick(lm, wlm) {
      const m = getHipAndLeg(lm, side);
      if (!m) return count;

      // Phase 1: collect baseline from standing frames at the start of recording.
      if (baselineHipY === null) {
        baselineBuffer.push(m);
        if (baselineBuffer.length >= BASELINE_FRAMES) {
          baselineHipY   = baselineBuffer.reduce((s, f) => s + f.hipY,   0) / BASELINE_FRAMES;
          baselineLegLen = baselineBuffer.reduce((s, f) => s + f.legLen, 0) / BASELINE_FRAMES;
        }
        return count;
      }

      // Normalized descent: positive when squatting, ~0 at standing.
      const raw = (m.hipY - baselineHipY) / baselineLegLen;
      ema = ema === null ? raw : SMOOTHING * raw + (1 - SMOOTHING) * ema;

      if (state === 'idle'   && ema > T.descentThresh) state = 'active';
      if (state === 'active' && ema < T.returnThresh)  { state = 'idle'; count++; }

      return count;
    },
    get count() { return count; },
    reset() {
      baselineBuffer.length = 0;
      baselineHipY = null; baselineLegLen = null;
      state = 'idle'; count = 0; ema = null;
    },
  };
}

// ── Rep peak detection (post-recording) ───────────────────────────────────────

export function findRepPeaks(frames, opts = {}) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  if (!usable.length) return [];

  const side = opts.side;
  const BASELINE_N = 8;

  // Establish personal baseline from the first valid standing frames.
  let bHipY = 0, bLegLen = 0, bn = 0;
  for (const f of usable) {
    if (bn >= BASELINE_N) break;
    const m = getHipAndLeg(f.lm, side);
    if (!m) continue;
    bHipY   += m.hipY;
    bLegLen += m.legLen;
    bn++;
  }
  if (bn < 3) return [];
  bHipY   /= bn;
  bLegLen /= bn;

  function hipDescentMetric(lm) {
    const m = getHipAndLeg(lm, side);
    if (!m) return null;
    return (m.hipY - bHipY) / bLegLen;
  }

  return findPeaks(usable, hipDescentMetric, T.descentThresh, 'above', T.minRepGapMs, 3, T.returnThresh);
}

// ── Compensation checks ───────────────────────────────────────────────────────
// All use VIZ = 0.1 (lenient) because IMAGE+CPU mode visibility scores are
// noisier than VIDEO+GPU, especially for lower-body landmarks.

// Hip drop (Trendelenburg): non-stance hip drops, left/right hip Y diverges.
function checkHipDrop(lm) {
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP];
  if (!visible(lh, VIZ) || !visible(rh, VIZ)) return [];
  const diff = lh.y - rh.y; // positive = left hip lower
  const c = [];
  if (diff >  COMP.hipDropThresh) c.push('Hip Drop (Left)');
  if (diff < -COMP.hipDropThresh) c.push('Hip Drop (Right)');
  return c;
}

// Lateral trunk lean: shoulder midpoint X shifts away from hip midpoint X.
// Measures trunk angle in the frontal plane — different from lateral shift
// (which measures whole-body translation hip-over-ankle).
function checkTrunkLateralLean(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls, VIZ) || !visible(rs, VIZ) || !visible(lh, VIZ) || !visible(rh, VIZ)) return [];
  const shoulderMid = midpoint(ls, rs);
  const hipMid      = midpoint(lh, rh);
  const torsoH = Math.max(Math.abs(shoulderMid.y - hipMid.y), 0.05);
  const lean = isoDx(hipMid, shoulderMid) / torsoH;   // isotropic: x scaled to frame-height units
  const c = [];
  if (lean >  COMP.trunkLeanThresh) c.push('Lateral Trunk Lean (Left)');
  if (lean < -COMP.trunkLeanThresh) c.push('Lateral Trunk Lean (Right)');
  return c;
}

// Heel lift: heel Y is significantly higher (smaller Y) than foot index Y.
// Best visible from side view where the foot profile is clear.
function checkHeelLift(lm) {
  const lheel = lm[L.LEFT_HEEL],  lfi = lm[L.LEFT_FOOT_INDEX];
  const rheel = lm[L.RIGHT_HEEL], rfi = lm[L.RIGHT_FOOT_INDEX];
  const c = [];
  if (visible(lheel, VIZ) && visible(lfi, VIZ) && lheel.y < lfi.y - COMP.heelLiftThresh)
    c.push('Heel Lifts Off Floor (Left)');
  if (visible(rheel, VIZ) && visible(rfi, VIZ) && rheel.y < rfi.y - COMP.heelLiftThresh)
    c.push('Heel Lifts Off Floor (Right)');
  return c;
}

// Stance-leg frontal-plane projection angle, degrees. + = knee collapsed
// medially (valgus) off the hip→ankle line, − = knee pushed out (varus).
// "Medial" is the direction of the other hip, so camera mirroring can't flip
// the sign. Angles are isotropic (see withFrameAspect).
export function stanceKneeFppa(lm, side) {
  const s = side === 'right' ? 'RIGHT' : 'LEFT';
  const o = side === 'right' ? 'LEFT' : 'RIGHT';
  const hip = lm[L[`${s}_HIP`]], knee = lm[L[`${s}_KNEE`]], ankle = lm[L[`${s}_ANKLE`]];
  const otherHip = lm[L[`${o}_HIP`]];
  if (![hip, knee, ankle, otherHip].every(p => visible(p, 0.3))) return null;
  const kx = isoDx(hip, knee), ky = knee.y - hip.y;
  const ax = isoDx(hip, ankle), ay = ankle.y - hip.y;
  if (ay < 1e-3) return null;
  const medial = Math.sign(isoDx(hip, otherHip)) || 1;
  const lineX = ax * (ky / ay);             // hip→ankle line at the knee's height
  const off = (kx - lineX) * medial;
  const bend = 180 - angleDeg(hip, knee, ankle);
  if (!Number.isFinite(bend)) return null;
  return off >= 0 ? bend : -bend;
}

function stanceSide(opts) {
  return opts.side === 'right' ? 'right' : 'left';
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

function checkStanceKneeValgus(lm, opts) {
  const side = stanceSide(opts);
  const atPeak = opts._fppaAtPeak?.get(lm);
  const fppa = Number.isFinite(atPeak) ? atPeak : stanceKneeFppa(lm, side);
  if (!Number.isFinite(fppa)) return { comps: [], valgus: null };
  const base = Number.isFinite(opts._fppaBaseline) ? Math.max(0, opts._fppaBaseline) : 0;
  const valgus = fppa - base;
  const label = `Knee Comes Inward/Outward/Wobble (${side === 'left' ? 'Left' : 'Right'})`;
  return { comps: valgus > COMP.valgusDeg ? [label] : [], valgus, fppa };
}

function _analyzeFront(lm, opts = {}, wlm = null) {
  const v = checkStanceKneeValgus(lm, opts);
  return {
    compensations: [
      ...checkTrunkLateralLean(lm),
      ...checkHipDrop(lm),
      ...v.comps,
    ],
    metrics: { kneeValgusDeg: round(v.valgus, 1), stanceFppaDeg: round(v.fppa, 1) },
  };
}

function _analyzeSide(lm, opts = {}) {
  return {
    compensations: checkHeelLift(lm),
    metrics: {},
  };
}

function _analyzeBack(lm, opts = {}, wlm = null) {
  return _analyzeFront(lm, opts, wlm);
}

// ── analyzeView ───────────────────────────────────────────────────────────────

const _baseAnalyzeView = buildAnalyzeView(
  findRepPeaks,
  { front: _analyzeFront, side: _analyzeSide, back: _analyzeBack },
);

// Front/back: the stance-knee FPPA is judged against the athlete's own
// standing FPPA (first frames), and at each rep bottom it is averaged over a
// short window so a single noisy frame can't hide or invent a knee cave.
export function analyzeView(frames, view, opts = {}) {
  if (view === 'side') return _baseAnalyzeView(frames, view, opts);
  return withFrameAspect(opts.videoAspect, () => {
    const usable = (frames || []).filter(f => f.lm?.length >= 33);
    const side = stanceSide(opts);
    const standing = usable.slice(0, 12).map(f => stanceKneeFppa(f.lm, side)).filter(Number.isFinite);
    const baseline = standing.length >= 3 ? median(standing) : null;
    const peaks = findRepPeaks(usable, { ...opts, view });
    const atPeak = new Map();
    for (const p of peaks) {
      const win = usable.filter(f => Math.abs(f.t - p.t) <= 180)
        .map(f => stanceKneeFppa(f.lm, side)).filter(Number.isFinite);
      if (win.length) atPeak.set(p.lm, median(win));
    }
    return _baseAnalyzeView(frames, view, { ...opts, _fppaBaseline: baseline, _fppaAtPeak: atPeak });
  });
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── Undetectable compensations ────────────────────────────────────────────────

export const UNDETECTABLE_COMPENSATIONS = [
  'Hypermobility',
  'Excessive Pronation/Supination (Left)',
  'Excessive Pronation/Supination (Right)',
  'Trunk Rotates During Movement',
  'Trunk Leans Forward/Backward',
];
