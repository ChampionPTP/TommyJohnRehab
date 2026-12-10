// Thin, post-rep interpretation layer for the Movement Screen MVP.
//
// This module consumes analyzer outputs and the peak frames those analyzers have
// already selected. It must never participate in rep detection or select a
// different analysis frame.

import { L, angleDeg, angleDeg3D, dist2D, midpoint, round, tiltFromVertical, visible } from '../pose/geometry.js';

const NAMES = Object.freeze({
  overhead_reach: 'Overhead Reach', hinge: 'Toe Touch', squat: 'Squat',
  step_down: 'Step Down', forward_lunge: 'Forward Lunge',
  lateral_lunge: 'Lateral Lunge', rotation: 'Rotation', push: 'Push',
});

const DEFINITIONS = Object.freeze({
  overhead_reach: [
    ['reach_height_asymmetry', 'Reach Height / Asymmetry', 'front'],
    ['elbow_bend_asymmetry', 'Elbow Bend / Asymmetry', 'front'],
    ['head_to_arm_space', 'Head-to-Arm Space', 'front'],
    ['shoulder_shrug', 'Shoulder Shrug', 'front'],
    ['arm_widening', 'Arm Widening / Abduction', 'front'],
  ],
  hinge: [
    ['reach_depth_relative_to_toes', 'Reach Depth Relative to Foot/Toes', 'side'],
    ['knee_bend', 'Knee Bend', 'side'],
    ['lateral_hip_shift', 'Lateral Hip Shift', 'front'],
    ['posterior_hip_excursion', 'Reduced Posterior Hip Excursion', 'side', true],
  ],
  squat: [
    ['squat_depth', 'Squat Depth', 'side'],
    ['lateral_hip_shift', 'Lateral Hip Shift', 'front'],
    ['knee_to_hip_flexion_strategy', 'Knee-to-Hip Flexion Strategy', 'side'],
    ['torso_inclination', 'Torso Inclination', 'side'],
    ['dynamic_knee_valgus', 'Dynamic Knee Valgus', 'front'],
    ['heel_rise', 'Heel Rise', 'side'],
  ],
  forward_lunge: [
    ['depth', 'Depth / Side-to-Side Depth Difference', 'front'],
    ['dynamic_knee_valgus', 'Dynamic Knee Valgus', 'front'],
    ['front_shin_angle', 'Front Shin Angle', 'side'],
    ['torso_inclination', 'Torso Inclination', 'side'],
    ['trail_hip_extension', 'Trail Hip Extension', 'side'],
    ['heel_rise', 'Front Heel Rise', 'side'],
    ['foot_turnout', 'Foot Turnout', 'front', true],
  ],
  lateral_lunge: [
    ['depth', 'Depth / Side-to-Side Difference', 'front'],
    ['lead_shin_angle', 'Lead Shin Angle', 'side'],
    ['torso_inclination', 'Torso Inclination', 'side'],
    ['dynamic_knee_valgus', 'Dynamic Knee Valgus', 'front'],
    ['heel_rise', 'Heel Rise', 'side'],
    ['trail_knee_bend', 'Trail Knee Bend', 'front', true],
    ['foot_turnout', 'Foot Turnout', 'front', true],
  ],
  step_down: [
    ['dynamic_knee_valgus', 'Dynamic Knee Valgus', 'front'],
    ['contralateral_hip_drop', 'Contralateral Hip Drop', 'front'],
    ['torso_alignment', 'Torso Alignment', 'front'],
    ['heel_rise', 'Heel Rise', 'side'],
  ],
  rotation: [
    ['rotation_difference', 'Side-to-Side Rotation Difference', 'front'],
    ['foot_movement_turnout', 'Foot Movement / Turnout', 'front'],
    ['hip_rotation_ratio', 'Trunk-to-Hip Rotation Ratio', 'front'],
  ],
  push: [
    ['hip_drop_sag', 'Hip Drop / Sag', 'side'],
    ['depth', 'Depth', 'side'],
    ['head_position', 'Head Position', 'side', true],
  ],
});

const entries = (analysis, hasSides) => {
  const out = [];
  if (hasSides) {
    for (const [side, views] of Object.entries(analysis || {}))
      for (const [view, result] of Object.entries(views || {})) out.push({ side, view, result });
  } else {
    for (const [view, result] of Object.entries(analysis || {})) out.push({ side: null, view, result });
  }
  return out;
};

const assessable = entry => entry?.result?.evidenceQuality?.status === 'assessable';
const comps = entry => entry?.result?.compensations || [];
const has = (entry, text, side = null) => comps(entry).some(key =>
  key.includes(text) && (!side || key.endsWith(`(${cap(side)})`) || !/ \((Left|Right)\)$/.test(key)));
const cap = side => side ? side[0].toUpperCase() + side.slice(1) : '';
const metric = (entry, key) => Number.isFinite(entry?.result?.metrics?.[key])
  ? entry.result.metrics[key] : null;
const mean = values => {
  const usable = values.filter(Number.isFinite);
  return usable.length ? round(usable.reduce((a, b) => a + b, 0) / usable.length, 2) : null;
};
const delta = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? round(a - b, 2) : null;
const peaks = entry => entry?.result?.peakFrames || [];
const nearSide = (lm, side) => side === 'left'
  ? [L.LEFT_SHOULDER, L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE]
  : [L.RIGHT_SHOULDER, L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE];

function perSidePeak(entry, calculate) {
  return mean(peaks(entry).map(frame => calculate(frame?.lm, entry.side)).filter(Number.isFinite));
}

function toeReach(lm) {
  if (!lm) return null;
  const hands = [L.LEFT_INDEX, L.RIGHT_INDEX, L.LEFT_PINKY, L.RIGHT_PINKY]
    .map(i => lm[i]).filter(p => visible(p, 0.4));
  if (!hands.length) [L.LEFT_WRIST, L.RIGHT_WRIST].map(i => lm[i]).filter(p => visible(p, 0.4)).forEach(p => hands.push(p));
  const toes = [lm[L.LEFT_FOOT_INDEX], lm[L.RIGHT_FOOT_INDEX]].filter(p => visible(p, 0.4));
  const shoulders = [lm[L.LEFT_SHOULDER], lm[L.RIGHT_SHOULDER]];
  const hips = [lm[L.LEFT_HIP], lm[L.RIGHT_HIP]];
  if (!hands.length || !toes.length || !shoulders.every(p => visible(p, 0.4)) || !hips.every(p => visible(p, 0.4))) return null;
  const torso = dist2D(midpoint(...shoulders), midpoint(...hips)) || 1e-6;
  // Positive means the hand is below the toe landmark; negative remains above.
  return round((Math.max(...hands.map(p => p.y)) - mean(toes.map(p => p.y))) / torso, 3);
}

function jointFlexion(lm, side, joint) {
  if (!lm) return null;
  const [sh, hip, knee, ankle] = nearSide(lm, side || 'left').map(i => lm[i]);
  const points = joint === 'hip' ? [sh, hip, knee] : [hip, knee, ankle];
  if (!points.every(p => visible(p, 0.3))) return null;
  const angle = angleDeg(...points);
  return Number.isFinite(angle) ? round(180 - angle, 2) : null;
}

function shinAngle(lm, side) {
  if (!lm || !side) return null;
  const knee = lm[side === 'left' ? L.LEFT_KNEE : L.RIGHT_KNEE];
  const ankle = lm[side === 'left' ? L.LEFT_ANKLE : L.RIGHT_ANKLE];
  if (!visible(knee, 0.3) || !visible(ankle, 0.3)) return null;
  return round(Math.atan2(knee.x - ankle.x, ankle.y - knee.y) * 180 / Math.PI, 2);
}

function depthRatio(lm, side) {
  if (!lm || !side) return null;
  const shoulders = [lm[L.LEFT_SHOULDER], lm[L.RIGHT_SHOULDER]];
  const hips = [lm[L.LEFT_HIP], lm[L.RIGHT_HIP]];
  const knee = lm[side === 'left' ? L.LEFT_KNEE : L.RIGHT_KNEE];
  if (![...shoulders, ...hips, knee].every(p => visible(p, 0.3))) return null;
  const midS = midpoint(...shoulders), midH = midpoint(...hips);
  return round((knee.y - midH.y) / (dist2D(midS, midH) || 1e-6), 3);
}

function postureMetric(definition, viewAnalysis) {
  const front = viewAnalysis?.front?.metrics || {};
  const side = viewAnalysis?.side?.metrics || {};
  if (definition === 'forward_head') return { rawMeasurement: side.forwardHeadOffset ?? null, normalizedMeasurement: side.forwardHeadOffset ?? null, sourceView: 'side' };
  if (definition === 'shoulder_height_asymmetry') return { rawMeasurement: front.shoulderTilt ?? null, normalizedMeasurement: front.shoulderTilt ?? null, laterality: front.shoulderTilt > 0 ? 'right_lower' : front.shoulderTilt < 0 ? 'left_lower' : null, sourceView: 'front' };
  return { rawMeasurement: front.hipTilt ?? null, normalizedMeasurement: front.hipTilt ?? null, laterality: front.hipTilt > 0 ? 'right_higher' : front.hipTilt < 0 ? 'left_higher' : null, sourceView: 'front' };
}

export function buildCanonicalPostureFindings(viewAnalysis) {
  const defs = [['forward_head', 'Forward Head'], ['shoulder_height_asymmetry', 'Shoulder Height Asymmetry'], ['pelvic_height_asymmetry', 'Pelvic Height Asymmetry']];
  const legacy = [...(viewAnalysis?.front?.findings || []), ...(viewAnalysis?.side?.findings || [])];
  const isDetected = id => id === 'forward_head'
    ? legacy.some(f => f.includes('Head appeared forward'))
    : id === 'shoulder_height_asymmetry'
      ? legacy.some(f => f.includes('shoulder lower'))
      : legacy.some(f => f.includes('hip higher'));
  return defs.map(([findingId, displayName]) => ({
    findingId, displayName, key: findingId, label: displayName, movement: 'Posture', secondary: false,
    findingState: isDetected(findingId) ? 'detected' : 'measured', assessability: 'assessable', confidence: 'supported_observation',
    sourceMetric: findingId === 'forward_head' ? 'forwardHeadOffset' : findingId === 'shoulder_height_asymmetry' ? 'shoulderTilt' : 'hipTilt',
    ...postureMetric(findingId, viewAnalysis),
  }));
}

function measurements(testId, id, list) {
  const byView = view => list.filter(e => e.view === view && assessable(e));
  const front = byView('front'), side = byView('side');
  const sided = list.some(e => e.side);
  const sideValues = (source, fn) => Object.fromEntries(['left', 'right'].map(s => [s, mean(source.filter(e => e.side === s).map(fn))]));
  const result = { rawMeasurement: null, normalizedMeasurement: null, laterality: null, sideToSideDelta: null };

  if (testId === 'overhead_reach') {
    const e = front[0];
    if (id === 'reach_height_asymmetry') result.rawMeasurement = { left: null, right: null, asymmetryRatio: metric(e, 'wristHeightAsymmetryRatio'), shoulderFlexionDeg: metric(side[0], 'shoulderFlexDeg') };
    if (id === 'elbow_bend_asymmetry') result.rawMeasurement = { leftAngleDeg: metric(e, 'leAng'), rightAngleDeg: metric(e, 'reAng'), angleDifferenceDeg: delta(metric(e, 'leAng'), metric(e, 'reAng')) };
    if (id === 'head_to_arm_space') result.normalizedMeasurement = { left: metric(e, 'leftHeadToWristRatio'), right: metric(e, 'rightHeadToWristRatio') };
    if (id === 'shoulder_shrug') result.normalizedMeasurement = { left: metric(e, 'leftShrug'), right: metric(e, 'rightShrug') };
    if (id === 'arm_widening') result.normalizedMeasurement = metric(e, 'wristSpanRatio');
  } else if (testId === 'hinge') {
    if (id === 'reach_depth_relative_to_toes') { const g = metric(side[0], 'reachGap'); result.normalizedMeasurement = g ?? mean(front.flatMap(e => peaks(e).map(f => toeReach(f.lm)))); }
    if (id === 'knee_bend') { const e = side[0] || front[0]; result.rawMeasurement = { leftAngleDeg: metric(e, 'lKneeAng'), rightAngleDeg: metric(e, 'rKneeAng'), leftFlexionDeg: Number.isFinite(metric(e, 'lKneeAng')) ? round(180-metric(e, 'lKneeAng')) : null, rightFlexionDeg: Number.isFinite(metric(e, 'rKneeAng')) ? round(180-metric(e, 'rKneeAng')) : null }; }
    if (id === 'lateral_hip_shift') result.normalizedMeasurement = metric(front[0], 'lateralShift');
    if (id === 'posterior_hip_excursion') result.normalizedMeasurement = metric(side[0], 'hipOffset');
  } else if (testId === 'squat') {
    if (id === 'squat_depth') { const a=metric(side[0], 'kneeAng'); result.rawMeasurement={kneeAngleDeg:a,kneeFlexionDeg:Number.isFinite(a)?round(180-a):null,thighAngleAboveHorizontalDeg:metric(side[0],'thighAngle')}; }
    if (id === 'lateral_hip_shift') result.normalizedMeasurement = metric(front[0], 'lateralShift');
    if (id === 'knee_to_hip_flexion_strategy') { const frames=side.flatMap(peaks); const knee=mean(frames.map(f=>mean(['left','right'].map(s=>jointFlexion(f.lm,s,'knee'))))); const hip=mean(frames.map(f=>mean(['left','right'].map(s=>jointFlexion(f.lm,s,'hip'))))); result.rawMeasurement={kneeFlexionDeg:knee,hipFlexionDeg:hip,strategyDeltaDeg:delta(knee,hip)}; }
    if (id === 'torso_inclination') result.rawMeasurement = metric(side[0], 'sagTilt');
  } else if (testId === 'forward_lunge' || testId === 'lateral_lunge') {
    if (id === 'depth') { const vals=sideValues(front,e=>perSidePeak(e,depthRatio)); result.normalizedMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
    if (id === 'front_shin_angle' || id === 'lead_shin_angle') { const vals=sideValues(side,e=>perSidePeak(e,shinAngle)); result.rawMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
    if (id === 'torso_inclination') { const vals=sideValues(side,e=>metric(e,'sagTilt')); result.rawMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
    // Keyed by the lunge (lead-leg) side; the value describes the opposite, trailing hip.
    if (id === 'trail_hip_extension') { const vals=sideValues(side,e=>metric(e,'trailHipFlexDeg')); result.rawMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
  } else if (testId === 'rotation') {
    if (id === 'rotation_difference') { const vals=sideValues(front,e=>metric(e,'shoulderRatio')); result.normalizedMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
    if (id === 'hip_rotation_ratio') { const vals=sideValues(front,e=>metric(e,'hipLagDeg') ?? metric(e,'hipRatio')); result.normalizedMeasurement=vals; result.sideToSideDelta=delta(vals.left,vals.right); }
  } else if (testId === 'push' && id === 'depth') {
    result.rawMeasurement = { bottomElbowAngleDeg: mean(side.flatMap(e => peaks(e).map(f => {
      const lm=f.lm, wlm=f.wlm; const source=wlm?.length>=33?wlm:lm; if(!source)return null;
      const ang=wlm?.length>=33?angleDeg3D:angleDeg; return mean([[L.LEFT_SHOULDER,L.LEFT_ELBOW,L.LEFT_WRIST],[L.RIGHT_SHOULDER,L.RIGHT_ELBOW,L.RIGHT_WRIST]].map(ix=>ang(...ix.map(i=>source[i]))));
    }))) };
  }
  if (!sided && result.laterality === null) result.laterality = null;
  return result;
}

function detected(testId, id, list) {
  const relevant = list.filter(assessable);
  const tested = entry => entry.side;
  const match = entry => {
    const side = tested(entry);
    if (id === 'dynamic_knee_valgus') return has(entry, testId === 'lateral_lunge' ? 'Stride Knee Comes Inward' : 'Knee Comes Inward', side);
    if (id === 'heel_rise') return has(entry, 'Heel Lifts Off Floor', side);
    if (id === 'contralateral_hip_drop') return has(entry, `Hip Drop (${cap(side === 'left' ? 'right' : 'left')})`);
    if (id === 'torso_alignment') return has(entry, 'Lateral Trunk Lean');
    if (id === 'hip_drop_sag') return has(entry, 'Hips Sag');
    if (id === 'head_position') return has(entry, 'Head Does Not Maintain Neutral');
    if (id === 'shoulder_shrug') return has(entry, 'Shoulder Shrug');
    if (id === 'arm_widening' || id === 'head_to_arm_space') return has(entry, 'Arms Widen');
    // Short shoulder flexion seen from the side counts as limited reach, so it
    // can anchor the T-spine rotation prompt (Anthony, Nov 14, 2026).
    if (id === 'reach_height_asymmetry') return has(entry, 'Limited Overhead Reach') || has(entry, 'Limited Shoulder Flexion');
    if (id === 'elbow_bend_asymmetry') return has(entry, 'Elbow Flexes');
    if (id === 'knee_bend') return has(entry, 'Excessive Knee Flexion');
    if (id === 'lateral_hip_shift') return has(entry, 'Lateral Shift');
    if (id === 'posterior_hip_excursion') return has(entry, 'Hips Do Not Shift Posteriorly');
    if (id === 'squat_depth') return has(entry, 'Does Not Reach Parallel Depth');
    if (id === 'reach_depth_relative_to_toes') return has(entry, 'Limited Reach');
    if (id === 'depth') return has(entry, 'Poor Lunge Depth');
    if (id === 'torso_inclination') return has(entry, 'Forward Trunk Lean') || has(entry, 'Trunk Leans Forward') || has(entry, 'Hip Dominant Movement Pattern');
    if (id === 'foot_turnout' || id === 'foot_movement_turnout') return has(entry, 'Foot Turns Outward', side);
    if (id === 'trail_knee_bend') return has(entry, 'Trail Leg Does Not Stay Straight');
    if (id === 'trail_hip_extension') return has(entry, 'Rear Hip Does Not Get To Neutral Extension');
    if (id === 'hip_rotation_ratio') return has(entry, 'Limited Trunk/Hip Rotation');
    return false;
  };
  return relevant.some(match);
}

export function buildCanonicalMovementFindings(testId, viewAnalysis, hasSides = false) {
  const definitions = DEFINITIONS[testId] || [];
  const list = entries(viewAnalysis, hasSides);
  const anyAssessable = list.some(assessable);
  return definitions.map(([findingId, displayName, sourceView, secondary = false]) => ({
    findingId,
    displayName,
    key: findingId,
    label: displayName,
    movement: NAMES[testId] || testId,
    side: null,
    findingState: !anyAssessable ? 'unable_to_assess' : detected(testId, findingId, list) ? 'detected' : 'measured',
    assessability: anyAssessable ? 'assessable' : 'insufficient_evidence',
    confidence: anyAssessable ? 'supported_observation' : 'insufficient_evidence',
    sourceMetric: findingId,
    sourceView,
    sourceRep: 'existing_selected_peak',
    secondary,
    ...measurements(testId, findingId, list),
  }));
}

export function detectedCanonicalFindings(canonicalFindings) {
  return (canonicalFindings || []).filter(f => f.findingState === 'detected');
}
