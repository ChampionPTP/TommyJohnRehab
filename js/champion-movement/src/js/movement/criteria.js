// Live 10-point criteria scorer for the movement screen.
//
// Turns a capture's per-view analysis (compensation labels per rep, plus the
// continuous metrics the analyzers already emit) into the `scale: 10` record
// shape the results screens, athlete facts and program rules already consume:
//   { score, scale: 10, criteria: [{ id, label, max, points, metrics, severity, persist, reps }],
//     sideScores?, sideCriteria?, asymmetry? }
//
// Model (docs/movement-scoring-10pt-proposal.md §2.1–2.2): each movement is a
// set of criteria that sum to 10. The test's primary movement (depth, reach,
// knee tracking on the step down, rotation range) carries 4 of the 10 so a
// single primary fault on every rep lands near 7 instead of 8.5; the
// secondary criteria share the remaining 6 (Oct 31, 2026). A criterion starts at full points and loses
//   max × severity × persistWeight
// where persistWeight is 0.4 / 0.8 / 1.0 for a fault seen on 1/3, 2/3, 3/3 of
// the usable reps, and severity is graded from the criterion's metric between
// its clean threshold (t0, today's detection threshold) and a severe threshold
// (t2). When the analyzer only gives a yes/no label (no magnitude yet), a
// detected fault counts as DEFAULT_SEVERITY. Points round to the nearest 0.5,
// and a criterion with any flagged rep loses at least 0.5 (MIN_FLAGGED_LOSS).
//
// Sided tests (step down, lunges, rotation) are scored per side; the movement
// score is the weaker side and the gap is reported as `asymmetry`.
//
// This never touches rep detection or peak selection: it only re-reads what
// the analyzers produced for the peak frames.

import { round } from '../pose/geometry.js';

export const DEFAULT_SEVERITY = 0.75;
// The least a criterion loses once any rep is flagged for it.
export const MIN_FLAGGED_LOSS = 0.5;
export const ASYMMETRY_FLAG_DELTA = 1.5;

// metric: { key, t0, t2 } graded on the view's per-rep metrics. `t2` may be
// above or below `t0`; the direction is inferred. `abs` grades |value|.
const M = (key, t0, t2, abs = false) => ({ key, t0, t2, abs });

export const CRITERIA = Object.freeze({
  overhead_reach: [
    // Reach height is graded on side-view shoulder flexion (165° clean → 150°
    // loses all 4). A front-view "wrist below ear / one arm lower" flag has no
    // magnitude, so it keeps the default severity as a floor. Elbow and arm
    // path grade over a narrower range than before (was 150° and 2.0×), so a
    // clearly bent elbow or wide arms cost more than half a point.
    // Thresholds set with Anthony, Nov 14 2026.
    { id: 'reach_height',       label: 'Reach height',        max: 4, labels: ['Limited Overhead Reach', 'Limited Shoulder Flexion'], metrics: [M('shoulderFlexDeg', 165, 150)], labelSeverity: { 'Limited Overhead Reach': DEFAULT_SEVERITY } },
    { id: 'elbow_extension',    label: 'Elbow extension',     max: 1.5, labels: ['Elbow Flexes'], metrics: [M('leAng', 170, 160), M('reAng', 170, 160)] },
    { id: 'arm_path',           label: 'Arm path',            max: 1.5, labels: ['Arms Widen'], metrics: [M('wristSpanRatio', 1.5, 1.8)] },
    { id: 'shoulder_elevation', label: 'Shoulder elevation',  max: 1.5, labels: ['Shoulder Shrug', 'Shoulder Elevates'], metrics: [M('leftShrug', 0.18, 0.10), M('rightShrug', 0.18, 0.10)] },
    { id: 'trunk_spine',        label: 'Trunk & spine',       max: 1.5, labels: ['Excessive Lumbar Extension', 'Lateral Shift', 'Head Does Not Maintain Neutral'], metrics: [M('sagTilt', 15, 25, true), M('lateralShift', 0.04, 0.09, true)] },
  ],
  hinge: [
    { id: 'reach_depth',        label: 'Reach depth',         max: 4, labels: ['Limited Reach'], metrics: [M('reachGap', 0.15, 0.75)] },
    { id: 'posterior_hip_shift',label: 'Posterior hip shift', max: 3, labels: ['Hips Do Not Shift Posteriorly', 'Lack of Posterior Weight Shift'] },
    { id: 'knee_bend',          label: 'Knee bend',           max: 1.5, labels: ['Excessive Knee Flexion'], metrics: [M('lKneeAng', 150, 130), M('rKneeAng', 150, 130)] },
    { id: 'symmetry',           label: 'Symmetry / lateral shift', max: 1.5, labels: ['Lateral Shift', 'Torso Rotates/Leans Sideways'] },
  ],
  squat: [
    { id: 'depth',              label: 'Depth',               max: 4, labels: ['Does Not Reach Parallel Depth'], metrics: [M('thighAngle', 5, 30)] },
    { id: 'knee_tracking',      label: 'Knee tracking',       max: 2, labels: ['Knee Comes Inward'] },
    { id: 'trunk_hip_strategy', label: 'Trunk & hip strategy', max: 1.5, labels: ['Forward Trunk Lean'], metrics: [M('sagTilt', 18, 40, true)] },
    { id: 'foot_ankle',         label: 'Foot & ankle',        max: 1, labels: ['Heel Lifts Off Floor', 'Foot Turns Outward'] },
    { id: 'symmetry',           label: 'Symmetry',            max: 1.5, labels: ['Lateral Shift', 'Hip Hike', 'Torso Rotates/Leans Sideways', 'Asymmetrical Hip Rotation'], metrics: [M('lateralShift', 0.04, 0.09, true)] },
  ],
  step_down: [
    { id: 'knee_tracking',      label: 'Knee tracking',       max: 4, labels: ['Knee Comes Inward'], metrics: [M('kneeValgusDeg', 8, 20)] },
    { id: 'pelvic_control',     label: 'Pelvic control',      max: 2.5, labels: ['Hip Drop'] },
    { id: 'trunk_alignment',    label: 'Trunk alignment',     max: 2, labels: ['Lateral Trunk Lean'] },
    { id: 'ankle',              label: 'Ankle',               max: 1.5, labels: ['Heel Lifts Off Floor'] },
    // 'Control' (Wobble) removed Oct 31, 2026: there is no wobble detector, and the
    // knee flag's wording ("…/Wobble") made one knee cave deduct twice.
  ],
  forward_lunge: [
    { id: 'depth',              label: 'Depth',               max: 4, labels: ['Poor Lunge Depth'] },
    { id: 'knee_tracking',      label: 'Front knee tracking', max: 2, labels: ['Knee Comes Inward'] },
    { id: 'trunk',              label: 'Trunk',               max: 1.5, labels: ['Hip Dominant'], metrics: [M('sagTilt', 20, 30, true)] },
    { id: 'foot_ankle',         label: 'Front foot & ankle',  max: 1, labels: ['Heel Lifts Off Floor', 'Foot Turns Outward'] },
    { id: 'pelvis_balance',     label: 'Pelvis & balance',    max: 1.5, labels: ['Hip Drop', 'Lateral Shift', 'Rear Hip Does Not Get To Neutral'], metrics: [M('trailHipFlexDeg', 15, 30)] },
  ],
  lateral_lunge: [
    { id: 'depth',              label: 'Excursion / depth',   max: 4, labels: ['Insufficient Lunge Depth', 'Poor Lunge Depth'] },
    { id: 'trail_leg',          label: 'Trail leg',           max: 1.5, labels: ['Trail Leg Does Not Stay Straight'] },
    { id: 'knee_tracking',      label: 'Stride knee tracking', max: 1.5, labels: ['Stride Knee Comes Inward'] },
    { id: 'trunk',              label: 'Trunk',               max: 1.5, labels: ['Trunk Leans Forward', 'Excessive Lumbar Flexion/Extension'], metrics: [M('sagTilt', 18, 30, true)] },
    { id: 'pelvis',             label: 'Pelvis & stance',     max: 1.5, labels: ['Hips Do Not Remain Level', 'Lateral Shift', 'Unable to Load Center of Mass', 'Heel Lifts Off Floor', 'Foot Turns Outward'] },
  ],
  rotation: [
    { id: 'rotation_range',     label: 'Rotation range',      max: 4, labels: ['Limited Trunk Rotation'], metrics: [M('shoulderRatio', 0.60, 0.85)] },
    { id: 'hip_ratio',          label: 'Hips turn with shoulders (1:1)', max: 2, labels: ['Limited Trunk/Hip Rotation Less than 1:1 Ratio'], metrics: [M('hipLagDeg', 20, 40)] },
    { id: 'lateral_bend',       label: 'Lateral bend',        max: 2, labels: ['Lateral Shift/Lean/Bend', 'Lateral Shift/Lean/Rotation'] },
    { id: 'base',               label: 'Base',                max: 2, labels: ['Excessive Knee Flexion', 'Foot Turns Outward'] },
  ],
  push: [
    { id: 'depth',              label: 'Depth',               max: 3, labels: ['Insufficient Depth', 'Poor Depth'] },
    { id: 'body_line',          label: 'Body line',           max: 3, labels: ['Hips Sag', 'Hips Pike', 'Unable to Maintain Neutral Spine', 'Excessive Lumbar Extension'] },
    { id: 'elbow_path',         label: 'Elbow path',          max: 2, labels: ['Elbows Flare'] },
    { id: 'head_neck',          label: 'Head & neck',         max: 1, labels: ['Head Does Not Maintain Neutral'] },
    { id: 'lockout',            label: 'Lockout',             max: 1, labels: ['Elbow Does Not Extend'] },
  ],
});

export const SIDED_TESTS = new Set(['step_down', 'forward_lunge', 'lateral_lunge', 'rotation']);

// ── helpers ────────────────────────────────────────────────────────────────

const clamp01 = v => Math.max(0, Math.min(1, v));
const half = v => Math.round(v * 2) / 2;

export function persistWeight(flagged, total) {
  if (!total || !flagged) return 0;
  const frac = flagged / total;
  if (frac <= 0.34) return 0.4;
  if (frac <= 0.67) return 0.8;
  return 1.0;
}

export function gradeSeverity(value, { t0, t2, abs = false }) {
  if (!Number.isFinite(value)) return null;
  const v = abs ? Math.abs(value) : value;
  if (t2 === t0) return v > t0 ? 1 : 0;
  return clamp01((v - t0) / (t2 - t0));
}

const median = arr => {
  const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// View results for one side (or the whole test when it has no sides).
function viewResults(viewAnalysis, side) {
  const src = side ? viewAnalysis?.[side] : viewAnalysis;
  return Object.values(src || {}).filter(v => v && typeof v === 'object');
}

const assessable = v => v?.evidenceQuality?.status === 'assessable';
const repList = v => (Array.isArray(v?.repResults) ? v.repResults : []).filter(Boolean);
const matches = (comp, labels) => labels.some(l => comp.includes(l));

/** Score one criterion against the (assessable) views of one side. */
export function scoreCriterion(def, views) {
  const usable = views.filter(assessable);
  let flagged = 0, total = 0;
  let labelFloor = 0;   // severity floor from a label that carries no magnitude
  const floorFor = comp => Math.max(0, ...Object.entries(def.labelSeverity || {})
    .filter(([label]) => comp.includes(label)).map(([, sev]) => sev));
  const metricVals = {};
  for (const v of usable) {
    const reps = repList(v);
    // Reps are per view; the criterion's persistence is the max across views
    // so a fault that shows in every side-view rep is not diluted by a clean front view.
    let vFlag = 0;
    for (const rep of reps) {
      const hits = (rep.compensations || []).filter(c => matches(c, def.labels));
      if (hits.length) vFlag++;
      for (const c of hits) labelFloor = Math.max(labelFloor, floorFor(c));
      for (const m of def.metrics || []) {
        const val = rep.metrics?.[m.key];
        if (Number.isFinite(val)) (metricVals[m.key] ??= []).push(val);
      }
    }
    if (reps.length && vFlag / reps.length > (total ? flagged / total : -1)) { flagged = vFlag; total = reps.length; }
    else if (!total) total = reps.length;
    // View-level compensations are the analyzer's own persisted verdict; if a
    // view flagged the fault but exposed no per-rep detail, treat it as every rep.
    if (!reps.length && (v.compensations || []).some(c => matches(c, def.labels))) {
      flagged = Math.max(flagged, v.repCount || 1); total = Math.max(total, v.repCount || 1);
      for (const c of v.compensations) if (matches(c, def.labels)) labelFloor = Math.max(labelFloor, floorFor(c));
    }
  }
  const detected = flagged > 0;
  const pw = persistWeight(flagged, total);

  // Severity: worst graded metric among the criterion's metrics; fallback when
  // the analyzer gives no magnitude for this fault.
  let severity = 0;
  const metrics = {};
  for (const m of def.metrics || []) {
    const med = median(metricVals[m.key] || []);
    if (med == null) continue;
    metrics[m.key] = round(med, 3);
    if (detected) severity = Math.max(severity, gradeSeverity(med, m) ?? 0);
  }
  if (detected && !(def.metrics || []).some(m => metrics[m.key] != null)) severity = DEFAULT_SEVERITY;
  if (detected) severity = Math.max(severity, labelFloor);
  if (detected && severity === 0) severity = 0.25; // a label fired: never a fully clean criterion

  let points = half(def.max * (1 - severity * pw));
  // A flagged criterion never shows full marks (Anthony, Dec 5 2026: "if
  // compensations are detected ... shouldnt it be scored less than a 10?").
  // A fault on one rep of a small criterion worked out to a loss of 0.15 or
  // so, which rounding to the nearest half point wiped out: the replay and
  // the findings called the fault out and the score still read 10. Any
  // criterion with a flagged rep now loses at least half a point.
  if (detected && points >= def.max) points = def.max - MIN_FLAGGED_LOSS;
  return {
    id: def.id, label: def.label, max: def.max,
    points: Math.max(0, Math.min(def.max, points)),
    metrics, severity: round(severity, 2), persist: pw,
    reps: `${flagged}/${total || 0}`,
  };
}

function scoreSide(testId, views) {
  const defs = CRITERIA[testId] || [];
  if (!views.some(assessable)) return null;
  const criteria = defs.map(d => scoreCriterion(d, views));
  const score = round(criteria.reduce((s, c) => s + c.points, 0), 1);
  return { score, criteria };
}

/**
 * Score a capture on the 10-point criteria model.
 * @param {string} testId
 * @param {object} viewAnalysis  runState.viewAnalysis — {view: result} or {side: {view: result}}
 * @param {object} [opts]        { hasSides, painReported, evidenceStatus }
 * @returns {object|null}        { score, scale, criteria, sideScores?, sideCriteria?, asymmetry? } or null when unscorable
 */
export function scoreMovementCriteria(testId, viewAnalysis, { hasSides = false, painReported = false, evidenceStatus = 'assessable' } = {}) {
  if (!CRITERIA[testId]) return null;
  if (evidenceStatus && evidenceStatus !== 'assessable') return null;

  let out;
  if (hasSides) {
    const sides = {};
    for (const side of ['left', 'right']) {
      const r = scoreSide(testId, viewResults(viewAnalysis, side));
      if (r) sides[side] = r;
    }
    const keys = Object.keys(sides);
    if (!keys.length) return null;
    const weak = keys.reduce((a, b) => sides[b].score < sides[a].score ? b : a);
    const sideScores = Object.fromEntries(keys.map(k => [k, sides[k].score]));
    const delta = keys.length === 2 ? round(Math.abs(sides.left.score - sides.right.score), 1) : 0;
    out = {
      score: sides[weak].score,
      criteria: sides[weak].criteria,
      sideScores: keys.length === 2 ? sideScores : { ...sideScores },
      sideCriteria: Object.fromEntries(keys.map(k => [k, sides[k].criteria])),
      asymmetry: { scoreDelta: delta, flagged: delta >= ASYMMETRY_FLAG_DELTA, weakSide: keys.length === 2 && delta > 0 ? weak : null },
    };
  } else {
    const r = scoreSide(testId, viewResults(viewAnalysis, null));
    if (!r) return null;
    out = { score: r.score, criteria: r.criteria };
  }

  out.measuredScore = out.score;
  if (painReported) out.score = 0;
  out.scale = 10;
  return out;
}
