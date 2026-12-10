// Lateral Lunge analyzer — multi-view, multi-rep.
// Public API: createRepDetector, findRepPeaks, analyzeView, consolidateViews,
//             UNDETECTABLE_COMPENSATIONS

import { L, angleDeg, angleDeg3D, tiltFromVertical, midpoint, visible, round, isoDx } from '../pose/geometry.js';
import {
  findPeaks, makeDetector, buildAnalyzeView,
  checkHipHike, checkKneeValgus, checkFootTurnout,
} from './shared.js';

export { consolidateViews } from './shared.js';

const T = {
  // Composite "lunge depth" gate: the athlete must lower (hip drop and/or
  // knee bend) AND, from the front or back, step out wider than their own
  // standing stance. See lungeDepthMetric. Attempt gates only: a shallow
  // lunge still counts; movement quality remains a separate analyzer concern.
  depthThresh:       0.55,
  depthReturnThresh: 0.35,
  minRepGapMs:       900,
  trunkForwardDeg:   18,
  lumbFlexExtDeg:    25,
  trailKneeStraight: 145,
  shallowLungeKnee:  105, // stride knee angle > this at deepest point → insufficient depth
  // Loading the stance leg (Diwesh, Oct 14, 2026): at the bottom, nose,
  // sternum, belly button, stance knee and stance foot stack on one vertical
  // line. Trunk line sitting this far from the stance foot, as a fraction of
  // the distance between the feet, → not loaded over the stance leg.
  comOffsetMax:      0.30,
};

// ── Stride knee angle helper (still used by compensation checks elsewhere) ───

function kneeAngleFor(lm, wlm, side) {
  const src = wlm || lm;
  const angle = wlm ? angleDeg3D : angleDeg;
  const VIZ = 0.1;  // lenient — IMAGE-mode ankle/knee landmarks near floor score low
  const lOk = visible(lm[L.LEFT_HIP], VIZ) && visible(lm[L.LEFT_KNEE], VIZ) && visible(lm[L.LEFT_ANKLE], VIZ);
  const rOk = visible(lm[L.RIGHT_HIP], VIZ) && visible(lm[L.RIGHT_KNEE], VIZ) && visible(lm[L.RIGHT_ANKLE], VIZ);
  if (side === 'left' && lOk) {
    const a = angle(src[L.LEFT_HIP], src[L.LEFT_KNEE], src[L.LEFT_ANKLE]);
    return Number.isFinite(a) ? a : null;
  }
  if (side === 'right' && rOk) {
    const a = angle(src[L.RIGHT_HIP], src[L.RIGHT_KNEE], src[L.RIGHT_ANKLE]);
    return Number.isFinite(a) ? a : null;
  }
  if (lOk && rOk) {
    const lAng = angle(src[L.LEFT_HIP],  src[L.LEFT_KNEE],  src[L.LEFT_ANKLE]);
    const rAng = angle(src[L.RIGHT_HIP], src[L.RIGHT_KNEE], src[L.RIGHT_ANKLE]);
    if (Number.isFinite(lAng) && Number.isFinite(rAng)) return Math.min(lAng, rAng);
  }
  return null;
}

// ── Lunge depth metric ────────────────────────────────────────────────────────
// A rep needs the athlete to LOWER, and — where the camera can see it — to
// STEP OUT (Anthony, Nov 20, 2026). Before this, any one signal on its own
// counted, so side-stepping to get back into frame was scored as a rep.
//
//   Lowering (either is enough):
//     · hip drop  — midhip descent, torso-normalised and frame-normalised
//     · knee bend — the more-bent knee, against the athlete's own straightest
//
//   Stepping out (front / back view only):
//     · feet wider than the athlete's own STANDING stance. The standing
//       stance is learned while upright and is never narrower than the hips,
//       so feet passing close together mid-step cannot shrink it.
//     · if the ankles cannot be seen, a sideways hip shift stands in.
//
//   Front / back view: score = min(lowering, stepping out) — both required.
//   Side view: the step goes toward the phone and cannot be measured as a
//   step, and walking must not look like lowering. There a rep needs the hips
//   to come down the picture AND either the trunk to tip forward or both
//   knees to bend. Details and the footage it was built from are in the
//   side-view block of lungeDepthMetric.
//
// The view comes from opts.view when the caller knows it; otherwise it is
// read off the athlete (shoulders wide across the picture = facing the camera).

const KNEE_BEND_FULL_DEG = 55;   // knee bend that scores 1.0 → 0.55 gate ≈ 30°
// Side view (see lungeDepthMetric). Each scores 1.0 at the value given, so
// the 0.55 gate sits at a bit over half of it.
const SIDE_DROP_FULL = 0.6;        // hips down the picture, in standing torso lengths → gate ≈ 1/3 torso
const SIDE_LEAN_FULL_DEG = 30;     // trunk tipped forward beyond its standing angle → gate ≈ 16°
const SIDE_KNEES_FULL_DEG = 45;    // the straighter knee bent beyond its standing angle → gate ≈ 25°
const SIDE_UPRIGHT_SCORE = 0.3;    // below this on both: standing
const SIDE_STAND_WARMUP = 6;       // frames averaged for the first standing reference
const FRONTAL_SHOULDER_RATIO = 0.35; // shoulder width / torso length

function lungeDepthMetric(side, view = null) {
  let baselineHipY      = null;
  let baselineHipX      = null;  // standing hip X centroid — shifts laterally during lunge
  let baselineTorso     = null;
  let standAnkleSpan    = null;  // athlete's own standing ankle span (learned while upright)
  let standHipSpan      = null;  // hip width while upright — floor for the standing stance
  let straightKnee      = null;  // straightest knee angle seen (deg)
  let frontalEma        = null;  // smoothed shoulder-width / torso ratio
  // Side view standing reference (see the side-view block below).
  let sideSamples = 0, sideHipY = null, sideTorso = null, sideLean = null, sideKnee = null;

  const VIZ = 0.15;  // lenient — IMAGE-mode floor-level landmarks score low
  const forcedFrontal = view === 'front' || view === 'back' ? true : view === 'side' ? false : null;

  return function (lm, wlm) {
    const lh = lm[L.LEFT_HIP],  rh = lm[L.RIGHT_HIP];
    const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
    const la = lm[L.LEFT_ANKLE], ra = lm[L.RIGHT_ANKLE];
    if (!visible(lh, VIZ) || !visible(rh, VIZ) || !visible(ls, VIZ) || !visible(rs, VIZ)) return null;

    const hipX   = (lh.x + rh.x) / 2;
    const hipY   = (lh.y + rh.y) / 2;
    const torso  = Math.abs(hipY - (ls.y + rs.y) / 2);
    if (torso < 0.04) return null;

    // Track the most-upright hip position → standing baseline.
    if (baselineHipY === null || hipY < baselineHipY) {
      baselineHipY  = hipY;
      baselineHipX  = hipX;
      baselineTorso = torso;
    }
    const ref = baselineTorso || torso;

    // While near-standing (hip close to baseline Y), slowly track the hip X
    // centroid so the baseline stays centred on the athlete's actual position.
    const nearStanding = hipY < baselineHipY + ref * 0.10;
    if (nearStanding) {
      baselineHipX = 0.85 * baselineHipX + 0.15 * hipX;
    }

    // ── Lowering ────────────────────────────────────────────────────────────
    // Hip drop — torso-normalised, reliable from all views.
    const dropScore = clamp01((hipY - baselineHipY) / (ref * 0.35));
    // Raw hip descent — frame-height normalised failsafe (same as forward
    // lunge). Reaches 1.0 at 7% of frame height.
    const descentScore = clamp01((hipY - baselineHipY) / 0.07);
    // Knee bend — the more-bent knee against the straightest it has been.
    let kneeScore = 0;
    const knee = kneeAngleFor(lm, null, null) ?? kneeAngleFor(lm, null, side || 'left') ?? kneeAngleFor(lm, null, side === 'left' ? 'right' : 'left');
    if (Number.isFinite(knee)) {
      if (straightKnee === null || knee > straightKnee) straightKnee = Math.min(knee, 180);
      kneeScore = clamp01((straightKnee - knee) / KNEE_BEND_FULL_DEG);
    }
    const lowerScore = Math.max(dropScore, descentScore, kneeScore);

    // ── Which way is the athlete facing? ────────────────────────────────────
    const shoulderRatio = Math.abs(ls.x - rs.x) / torso;
    frontalEma = frontalEma === null ? shoulderRatio : 0.9 * frontalEma + 0.1 * shoulderRatio;
    const frontal = forcedFrontal !== null ? forcedFrontal : frontalEma >= FRONTAL_SHOULDER_RATIO;
    if (!frontal) {
      // ── Side view ─────────────────────────────────────────────────────────
      // Built from Anthony's own side-view recording (Nov 29, 2026, phone low
      // on the floor, lunging toward it). What that showed:
      //   · The feet cannot be the reference. The far foot is half hidden and
      //     its point jumps by a tenth of the picture; the near foot moves
      //     down the picture as it steps toward the phone. Hip height above
      //     the feet read anywhere from 1.5 to 1.85 torso lengths while he
      //     stood still, against 1.3 to 1.45 at the bottom of a lunge.
      //   · Three things are clean. The hips come down the picture by about
      //     three quarters of a torso length. The trunk tips forward 40 to
      //     55 degrees (it sits within about 5 degrees of its standing angle
      //     otherwise). Both knees read bent, where a step always leaves the
      //     standing leg straight.
      // So a side-view rep needs the hips to come down AND either the trunk
      // to tip forward or both knees to bend. Walking fails the first,
      // stepping closer to the phone fails the second.
      const shMid = midpoint(ls, rs), hipMid = midpoint(lh, rh);
      const lean = Math.atan2(Math.abs(isoDx(hipMid, shMid)), hipY - shMid.y) * 180 / Math.PI;
      const lKnee = kneeAngleFor(lm, null, 'left'), rKnee = kneeAngleFor(lm, null, 'right');
      const straighter = Math.max(lKnee ?? -Infinity, rKnee ?? -Infinity);   // the less bent knee
      const hasKnee = Number.isFinite(straighter);

      // Standing reference: the average of the first few frames, never one.
      if (sideSamples < SIDE_STAND_WARMUP) {
        sideSamples++;
        const k = 1 / sideSamples;
        sideHipY  = sideHipY  === null ? hipY  : sideHipY  + k * (hipY  - sideHipY);
        sideTorso = sideTorso === null ? torso : sideTorso + k * (torso - sideTorso);
        sideLean  = sideLean  === null ? lean  : sideLean  + k * (lean  - sideLean);
        if (hasKnee) sideKnee = sideKnee === null ? straighter : sideKnee + 0.3 * (straighter - sideKnee);
        return 0;
      }
      const leanScore = clamp01((lean - sideLean) / SIDE_LEAN_FULL_DEG);
      const bothKneesScore = hasKnee && sideKnee !== null ? clamp01((sideKnee - straighter) / SIDE_KNEES_FULL_DEG) : 0;
      const sideDropScore = clamp01((hipY - sideHipY) / sideTorso / SIDE_DROP_FULL);
      const bodyScore = Math.max(leanScore, bothKneesScore);

      // Keep the standing reference on the athlete as they stand. Standing =
      // trunk upright and a leg straight. Hips higher in the picture than the
      // reference always count as standing (stood taller, or stepped back).
      const upright = bodyScore < SIDE_UPRIGHT_SCORE;
      if (hipY < sideHipY) {
        sideHipY += 0.3 * (hipY - sideHipY);
      } else if (upright) {
        sideHipY += 0.12 * (hipY - sideHipY);
      }
      if (upright) {
        sideTorso += 0.12 * (torso - sideTorso);
        sideLean  += 0.05 * (lean - sideLean);
        if (hasKnee) sideKnee = sideKnee === null ? straighter : sideKnee + 0.05 * (straighter - sideKnee);
      }
      return Math.min(sideDropScore, bodyScore);
    }

    // ── Stepping out (front / back view) ────────────────────────────────────
    const upright = nearStanding && lowerScore < 0.25;
    const hipSpan = Math.abs(lh.x - rh.x);
    if (upright) standHipSpan = standHipSpan === null ? hipSpan : 0.9 * standHipSpan + 0.1 * hipSpan;

    let outScore;
    if (visible(la, VIZ) && visible(ra, VIZ)) {
      const ankleSpan = Math.abs(la.x - ra.x);
      if (standAnkleSpan === null) {
        standAnkleSpan = ankleSpan;
      } else if (upright && ankleSpan < standAnkleSpan * 1.3) {
        // Settle onto the stance the athlete is standing in. Slow, and only
        // while upright and not stepped out, so neither a lunge nor a
        // mid-step moment with the feet together moves it much.
        standAnkleSpan = 0.95 * standAnkleSpan + 0.05 * ankleSpan;
      }
      const stance = Math.max(standAnkleSpan, standHipSpan ?? hipSpan, 0.01);
      outScore = clamp01(ankleSpan / stance - 1.0);
    } else {
      // Ankles out of sight: fall back on the hips moving sideways.
      outScore = clamp01(Math.abs(hipX - baselineHipX) / (ref * 0.30));
    }

    return Math.min(lowerScore, outScore);
  };
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// ── Debug metric factory (for debug-analyzer.html) ───────────────────────────
export function createMetricFn(opts = {}) { return lungeDepthMetric(opts.side, opts.view); }
export const DEBUG_T = { threshold: 0.55, returnThresh: 0.35, direction: 'above', minRepGapMs: 900, label: 'Attempt Excursion (0–1)' };

// ── Live rep detector ─────────────────────────────────────────────────────────

export function createRepDetector(opts = {}) {
  return makeDetector(lungeDepthMetric(opts.side, opts.view), T.depthThresh, 'above',
    { returnThresh: T.depthReturnThresh });
}

// ── Rep peak detection ────────────────────────────────────────────────────────

export function findRepPeaks(frames, opts = {}) {
  const usable = frames.filter(f => f.lm?.length >= 33);
  return findPeaks(usable, lungeDepthMetric(opts.side, opts.view), T.depthThresh, 'above',
    T.minRepGapMs, 3, T.depthReturnThresh);
}

// ── Trail leg straight check ──────────────────────────────────────────────────
// In a lateral lunge, one knee should be deeply bent (stride) and the other near-straight (trail).
// If neither knee is straight → "Trail Leg Does Not Stay Straight".

function checkTrailLegStraight(lm) {
  const lh = lm[L.LEFT_HIP],  lk = lm[L.LEFT_KNEE],  la = lm[L.LEFT_ANKLE];
  const rh = lm[L.RIGHT_HIP], rk = lm[L.RIGHT_KNEE], ra = lm[L.RIGHT_ANKLE];
  if (!visible(lh)||!visible(lk)||!visible(la)||!visible(rh)||!visible(rk)||!visible(ra)) return [];
  const lAng = angleDeg(lh, lk, la);
  const rAng = angleDeg(rh, rk, ra);
  if (!Number.isFinite(lAng) || !Number.isFinite(rAng)) return [];
  // If both knees are bent past the straight threshold, the trail leg isn't staying straight.
  if (lAng < T.trailKneeStraight && rAng < T.trailKneeStraight) {
    const striderLeft  = lAng < rAng; // left knee more bent = left is stride leg
    return striderLeft
      ? ['Trail Leg Does Not Stay Straight (Right)']
      : ['Trail Leg Does Not Stay Straight (Left)'];
  }
  return [];
}

// ── Centre of mass over the stance leg ───────────────────────────────────────
// Front view, at the bottom of the lunge. The stance leg is the bent (stride)
// leg — the side being tested — and the trail leg is straight. The trunk
// line is the mean x of nose, shoulder midpoint ("sternum") and hip midpoint
// ("belly button"). comOffset = how far that line sits from the stance ankle
// toward the trail foot, as a fraction of the distance between the feet:
// 0 = stacked over the stance foot, 0.5 = still centred between the feet.

export function comOverStance(lm, side) {
  const VIZ = 0.15;  // floor-level landmarks score low in IMAGE mode
  const lh = lm[L.LEFT_HIP], rh = lm[L.RIGHT_HIP], ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const la = lm[L.LEFT_ANKLE], ra = lm[L.RIGHT_ANKLE];
  if (!visible(lh) || !visible(rh) || !visible(ls) || !visible(rs) || !visible(la, VIZ) || !visible(ra, VIZ)) return null;

  let stance = side;
  if (!stance) {
    // No side given: the more bent knee is the stance leg.
    const lAng = kneeAngleFor(lm, null, 'left'), rAng = kneeAngleFor(lm, null, 'right');
    if (!Number.isFinite(lAng) || !Number.isFinite(rAng)) return null;
    stance = lAng <= rAng ? 'left' : 'right';
  }
  const stanceAnkle = stance === 'left' ? la : ra;
  const trailAnkle  = stance === 'left' ? ra : la;
  const spread = Math.abs(trailAnkle.x - stanceAnkle.x);
  if (spread < 0.08) return null;   // not stepped out in this view

  const xs = [midpoint(lh, rh).x, midpoint(ls, rs).x];
  const nose = lm[L.NOSE];
  if (visible(nose)) xs.push(nose.x);
  const trunkX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const towardTrail = Math.sign(trailAnkle.x - stanceAnkle.x);
  const comOffset = ((trunkX - stanceAnkle.x) * towardTrail) / spread;
  return { stance, comOffset: round(comOffset, 3) };
}

function checkComOverStance(lm, side) {
  const r = comOverStance(lm, side);
  if (!r) return { compensations: [], metrics: {} };
  const c = [];
  if (r.comOffset > T.comOffsetMax) {
    c.push(`Unable to Load Center of Mass over Stance Leg (${r.stance === 'left' ? 'Left' : 'Right'})`);
  }
  return { compensations: c, metrics: { comOffset: r.comOffset } };
}

// ── Per-view analysis ─────────────────────────────────────────────────────────

export function _analyzeFront(lm, opts = {}, wlm = null) {
  const com = checkComOverStance(lm, opts.side || null);
  // No generic lateral-shift check here (Diwesh, Oct 14): shifting the hips
  // over the stance leg IS the lateral lunge. Failing to do so is the
  // centre-of-mass finding above.
  const c = [
    ...checkHipHike(lm).map(s => s.replace('Hip Hike', 'Hips Do Not Remain Level')),
    ...checkKneeValgus(lm, 'Stride Knee Comes Inward/Outward/Wobble'),
    ...checkFootTurnout(lm),
    // Heel lift is judged from the side view only (see _analyzeSide).
    ...checkTrailLegStraight(lm),
    ...com.compensations,
  ];

  return { compensations: c, metrics: { ...com.metrics } };
}

// ── Heel lift (side view) ────────────────────────────────────────────────────
// Anthony, Dec 5 2026: "it said my heel came off the ground even though it
// didnt ... we dont want false positives."
//
// The old rule: the heel point more than 3% of the picture's height above the
// toe point, on one frame, for either foot. A flat foot can read like that:
//   · The foot is turned toward or away from the phone. Heel and toe are then
//     at different distances from the camera, and the nearer one sits lower
//     in the picture. With the phone at chest height that alone is 3-5% for a
//     foot pointing at the camera.
//   · The heel point sits on the back of the heel, a little above the floor,
//     and the toe point on the floor. Add normal shake in the foot points and
//     a flat foot crosses 3%.
//
// Now a heel is called lifted only when the foot can be judged and is plainly
// tilted:
//   · the foot is seen from the side: its heel-to-toe length across the
//     picture is at least 0.35 of the shin's length (a side-on foot shows
//     about 0.6). A foot pointing at or away from the phone is not judged.
//   · the foot is tilted at least 20 degrees, heel above toe. That is roughly
//     9 cm of heel rise on an adult foot; the old rule fired at about 6.
//   · heel, toe, ankle and knee are all properly found.
const HEEL_LIFT = { sideOnMin: 0.35, liftDeg: 20 };
export function footPitchSideView(lm, side) {
  const s = side === 'right'
    ? [L.RIGHT_HEEL, L.RIGHT_FOOT_INDEX, L.RIGHT_KNEE, L.RIGHT_ANKLE]
    : [L.LEFT_HEEL, L.LEFT_FOOT_INDEX, L.LEFT_KNEE, L.LEFT_ANKLE];
  const [heel, toe, knee, ankle] = s.map(i => lm[i]);
  if (![heel, toe, knee, ankle].every(p => visible(p))) return null;
  const shin = Math.hypot(isoDx(knee, ankle), ankle.y - knee.y);
  if (!(shin > 0.05)) return null;
  const run = Math.abs(isoDx(heel, toe));
  if (run < HEEL_LIFT.sideOnMin * shin) return null;          // not seen from the side: cannot be judged
  return Math.atan2(toe.y - heel.y, run) * 180 / Math.PI;     // positive = heel above toe
}
export function checkHeelLiftSideView(lm) {
  const c = [];
  for (const [side, name] of [['left', 'Left'], ['right', 'Right']]) {
    const pitch = footPitchSideView(lm, side);
    if (pitch != null && pitch >= HEEL_LIFT.liftDeg) c.push(`Heel Lifts Off Floor (${name})`);
  }
  return c;
}

function _analyzeSide(lm) {
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!visible(ls)||!visible(rs)||!visible(lh)||!visible(rh)) return null;
  const sagTilt = tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs));
  const c = [...checkHeelLiftSideView(lm)];
  if (Math.abs(sagTilt) > T.trunkForwardDeg) c.push('Trunk Leans Forward');
  if (Math.abs(sagTilt) > T.lumbFlexExtDeg)  c.push('Excessive Lumbar Flexion/Extension');
  return { compensations: c, metrics: { sagTilt: round(sagTilt) } };
}

function _analyzeBack(lm, opts = {}, wlm = null) {
  return {
    compensations: [
      ...checkHipHike(lm).map(s => s.replace('Hip Hike', 'Hips Do Not Remain Level')),
      ...checkKneeValgus(lm, 'Stride Knee Comes Inward/Outward/Wobble'),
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
  'Insufficient Lunge Depth',
];
