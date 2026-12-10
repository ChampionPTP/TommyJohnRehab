import { L, visible } from '../pose/geometry.js';

export const MOVEMENT_EVIDENCE_STATUS = Object.freeze({
  ASSESSABLE: 'assessable',
  INSUFFICIENT: 'insufficient_evidence',
});

export const MIN_USABLE_REPS = 2;
export const EVIDENCE_VISIBILITY_THRESHOLD = 0.5;

const required = (...indices) => [indices];
const head = [[L.NOSE], [L.LEFT_EAR], [L.RIGHT_EAR]];
const shoulders = required(L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
const hips = required(L.LEFT_HIP, L.RIGHT_HIP);
const knees = required(L.LEFT_KNEE, L.RIGHT_KNEE);
const ankles = required(L.LEFT_ANKLE, L.RIGHT_ANKLE);
const leftFoot = required(L.LEFT_HEEL, L.LEFT_FOOT_INDEX);
const rightFoot = required(L.RIGHT_HEEL, L.RIGHT_FOOT_INDEX);
const elbowsWrists = [
  required(L.LEFT_ELBOW, L.LEFT_WRIST),
  required(L.RIGHT_ELBOW, L.RIGHT_WRIST),
];
const oneLeg = [
  [L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE],
  [L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE],
];
const oneEar = [[L.LEFT_EAR], [L.RIGHT_EAR]];
const oneFoot = [
  [L.LEFT_HEEL, L.LEFT_FOOT_INDEX],
  [L.RIGHT_HEEL, L.RIGHT_FOOT_INDEX],
];

// Each outer entry is a required group. A group passes when any alternative
// landmark set inside it is fully visible. Front/back views generally require
// bilateral evidence; side views permit one coherent near-side chain.
const REQUIREMENTS = {
  overhead_reach: {
    front: [head, shoulders, hips, ankles, ...elbowsWrists,
      required(L.LEFT_WRIST, L.RIGHT_WRIST)],
    side: [shoulders, hips, oneEar],
    // Arm-height evidence only needs bilateral shoulders/wrists. Hip/ankle
    // evidence remains opportunistic for the separate lateral-shift check.
    back: [shoulders, required(L.LEFT_WRIST, L.RIGHT_WRIST)],
  },
  hinge: {
    // Front-view Toe Touch supports frontal torso position from shoulders and
    // hips. Leg-dependent findings remain opportunistic in the analyzer, but
    // an ankle hidden at toe-touch depth must not invalidate the torso view.
    front: [shoulders, hips],
    side: [shoulders, hips, oneLeg],
    // The back view supports frontal-plane torso position. Knee flexion is
    // already assessed from the front/side views, so an occluded ankle at toe-
    // touch depth must not invalidate otherwise usable back-view evidence.
    back: [shoulders, hips],
  },
  squat: {
    front: [head, shoulders, hips, knees, ankles, leftFoot, rightFoot],
    side: [shoulders, hips, oneLeg, oneEar],
    back: [shoulders, hips, knees, ankles],
  },
  step_down: {
    front: [shoulders, hips, knees, ankles],
    side: [hips, oneLeg, oneFoot],
  },
  forward_lunge: {
    front: [shoulders, hips],
    side: [shoulders, hips, oneLeg],
  },
  lateral_lunge: {
    front: [shoulders, hips, knees, ankles, leftFoot, rightFoot],
    side: [shoulders, hips, oneLeg],
  },
  rotation: {
    front: [shoulders, hips, knees, ankles, leftFoot, rightFoot],
    back: [shoulders, hips, knees, ankles, leftFoot, rightFoot],
  },
  push: {
    front: [head, shoulders, hips, ankles, ...elbowsWrists],
    side: [shoulders, hips, oneLeg, oneEar],
  },
  pull: {
    front: [head, shoulders, hips, ...elbowsWrists],
    side: [shoulders, hips, oneEar],
    back: [head, shoulders, hips, ...elbowsWrists],
  },
};

function normalizeGroups(testId, view, side = null) {
  const groups = REQUIREMENTS[testId]?.[view] || [
    shoulders, hips, oneLeg,
  ];
  if (testId === 'forward_lunge' && view === 'front') {
    const activeHipKnee = side === 'left'
      ? required(L.LEFT_HIP, L.LEFT_KNEE)
      : side === 'right'
        ? required(L.RIGHT_HIP, L.RIGHT_KNEE)
        : [[L.LEFT_HIP, L.LEFT_KNEE], [L.RIGHT_HIP, L.RIGHT_KNEE]];
    return [...groups, activeHipKnee];
  }
  return groups;
}

function groupPasses(lm, alternatives, threshold) {
  return alternatives.some(indices => indices.every(index => visible(lm?.[index], threshold)));
}

export function landmarkCoverage(lm, testId, view, threshold = EVIDENCE_VISIBILITY_THRESHOLD, side = null) {
  const groups = normalizeGroups(testId, view, side);
  const passed = groups.filter(group => groupPasses(lm, group, threshold)).length;
  return {
    passedGroups: passed,
    requiredGroups: groups.length,
    ratio: groups.length ? passed / groups.length : 0,
    sufficient: groups.length > 0 && passed === groups.length,
    visibilityThreshold: threshold,
  };
}

export function assessMovementViewEvidence({
  frames = [],
  peaks = [],
  repResults = [],
  testId,
  view,
  side = null,
  attemptedRepCount,
  captureProvenance = null,
}) {
  const reasons = [];
  const attempted = Math.max(Number(attemptedRepCount) || 0, peaks.length);
  const guidedViewConfirmed = captureProvenance?.status === 'confirmed'
    && captureProvenance?.view === view
    && (!side || !captureProvenance?.side || captureProvenance.side === side);
  const evaluated = peaks.map((peak, index) => ({
    peak,
    result: repResults[index] || null,
    orientationValid: guidedViewConfirmed || peak?.viewOrientationValid === true,
    coverage: landmarkCoverage(peak?.lm, testId, view, EVIDENCE_VISIBILITY_THRESHOLD, side),
  }));
  const usable = evaluated.filter(item =>
    item.orientationValid && item.coverage.sufficient && item.result);
  const coverageRatio = evaluated.length
    ? evaluated.reduce((sum, item) => sum + item.coverage.ratio, 0) / evaluated.length
    : 0;
  const orientationValidCount = evaluated.filter(item => item.orientationValid).length;
  const usableFrameCount = frames.filter(frame =>
    (guidedViewConfirmed || frame?.viewOrientationValid === true)
      && landmarkCoverage(frame.lm, testId, view, EVIDENCE_VISIBILITY_THRESHOLD, side).sufficient).length;

  if (attempted < MIN_USABLE_REPS) reasons.push('not_enough_reps_captured');
  if (peaks.length < MIN_USABLE_REPS) reasons.push('not_enough_usable_peaks');
  if (orientationValidCount < MIN_USABLE_REPS) reasons.push('view_not_confirmed');
  if (evaluated.filter(item => item.coverage.sufficient).length < MIN_USABLE_REPS) {
    reasons.push('required_landmarks_not_visible');
  }
  if (usable.length < MIN_USABLE_REPS) reasons.push('not_enough_analyzable_reps');

  const status = usable.length >= MIN_USABLE_REPS
    ? MOVEMENT_EVIDENCE_STATUS.ASSESSABLE
    : MOVEMENT_EVIDENCE_STATUS.INSUFFICIENT;

  return {
    status,
    usableRepCount: usable.length,
    attemptedRepCount: attempted,
    detectedPeakCount: peaks.length,
    usableFrameCount,
    capturedFrameCount: frames.length,
    requiredLandmarkCoverage: Number(coverageRatio.toFixed(3)),
    viewOrientationValid: orientationValidCount >= MIN_USABLE_REPS,
    reasons: [...new Set(reasons)],
    provenance: {
      testId,
      view,
      minimumUsableReps: MIN_USABLE_REPS,
      visibilityThreshold: EVIDENCE_VISIBILITY_THRESHOLD,
      captureViewSource: guidedViewConfirmed ? 'guided_capture_gate' : 'recorded_frame_classifier',
      captureProvenance: guidedViewConfirmed ? captureProvenance : null,
    },
    usableIndices: usable.map(item => evaluated.indexOf(item)),
  };
}

export function consolidateMovementEvidence(viewResults) {
  const results = Array.isArray(viewResults) ? viewResults : Object.values(viewResults || {});
  const insufficient = results.filter(result =>
    result?.evidenceQuality?.status !== MOVEMENT_EVIDENCE_STATUS.ASSESSABLE);
  const assessable = results.filter(result =>
    result?.evidenceQuality?.status === MOVEMENT_EVIDENCE_STATUS.ASSESSABLE);
  const compensations = [...new Set(assessable.flatMap(result => result.compensations || []))];
  const status = results.length > 0 && insufficient.length === 0
    ? MOVEMENT_EVIDENCE_STATUS.ASSESSABLE
    : MOVEMENT_EVIDENCE_STATUS.INSUFFICIENT;
  return {
    status,
    score: status === MOVEMENT_EVIDENCE_STATUS.ASSESSABLE
      ? (compensations.length ? 2 : 3)
      : null,
    compensations,
    assessableViewCount: assessable.length,
    requiredViewCount: results.length,
    insufficientViewCount: insufficient.length,
    reasons: [...new Set(insufficient.flatMap(result => result?.evidenceQuality?.reasons || ['missing_view_evidence']))],
  };
}

export function movementRecordScore(record) {
  if (!record || record.evidenceQuality?.status === MOVEMENT_EVIDENCE_STATUS.INSUFFICIENT) return null;
  return Number.isFinite(record.score) ? record.score : null;
}

export function scoreAssessedMovement(evidenceStatus, supportedFindingCount) {
  if (evidenceStatus !== MOVEMENT_EVIDENCE_STATUS.ASSESSABLE) return null;
  return Number(supportedFindingCount) > 0 ? 2 : 3;
}
