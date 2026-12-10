export const MOVEMENT_CONTINUE_MAX_PAIN = 3;

export const MOVEMENT_SYMPTOM_STATE = Object.freeze({
  NO_PAIN_REPORTED: 'no_pain_reported',
  PAIN_REPORTED: 'pain_reported',
});

export const MOVEMENT_PAIN_SAFETY_STATE = Object.freeze({
  MAY_ELECT_TO_CONTINUE: 'may_elect_to_continue',
  STOP_AND_SEEK_EVALUATION: 'stop_and_seek_evaluation',
});

export const PAIN_SIDES = Object.freeze([
  'left', 'right', 'bilateral', 'midline', 'not_applicable', 'unknown',
]);

export const PAIN_BODY_REGIONS = Object.freeze([
  { id: 'neck', label: 'Neck', sideRelevant: true },
  { id: 'upper_back', label: 'Upper back', sideRelevant: true },
  { id: 'low_back', label: 'Low back', sideRelevant: true },
  { id: 'shoulder', label: 'Shoulder', sideRelevant: true },
  { id: 'upper_arm', label: 'Upper arm', sideRelevant: true },
  { id: 'elbow', label: 'Elbow', sideRelevant: true },
  { id: 'forearm', label: 'Forearm', sideRelevant: true },
  { id: 'wrist_hand', label: 'Wrist / hand', sideRelevant: true },
  { id: 'hip_groin', label: 'Hip / groin', sideRelevant: true },
  { id: 'thigh', label: 'Thigh', sideRelevant: true },
  { id: 'knee', label: 'Knee', sideRelevant: true },
  { id: 'lower_leg', label: 'Lower leg', sideRelevant: true },
  { id: 'ankle_foot', label: 'Ankle / foot', sideRelevant: true },
  { id: 'other', label: 'Other', sideRelevant: false },
]);

const REGION_IDS = new Set(PAIN_BODY_REGIONS.map(region => region.id));
const SIDE_IDS = new Set(PAIN_SIDES);

const MOVEMENT_REGION_FILTERS = Object.freeze({
  overhead_reach: ['neck', 'upper_back', 'low_back', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist_hand'],
  hinge: ['neck', 'upper_back', 'low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg', 'ankle_foot'],
  squat: ['upper_back', 'low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg', 'ankle_foot'],
  step_down: ['low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg', 'ankle_foot'],
  forward_lunge: ['low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg', 'ankle_foot'],
  lateral_lunge: ['low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg', 'ankle_foot'],
  rotation: ['neck', 'upper_back', 'low_back', 'shoulder', 'hip_groin', 'knee', 'ankle_foot'],
  push: ['neck', 'upper_back', 'low_back', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist_hand'],
  ankle_dorsiflexion: ['knee', 'lower_leg', 'ankle_foot'],
  hamstring_90_90: ['low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg'],
  tspine_rotation: ['neck', 'upper_back', 'low_back', 'shoulder'],
  hip_rotation: ['low_back', 'hip_groin', 'thigh', 'knee', 'lower_leg'],
  elbow_rom: ['shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist_hand'],
});

export function painRegionsForMovement(testId) {
  const allowed = new Set([...(MOVEMENT_REGION_FILTERS[testId] || PAIN_BODY_REGIONS.map(r => r.id)), 'other']);
  return PAIN_BODY_REGIONS.filter(region => allowed.has(region.id));
}

export function painRegionRequiresSide(bodyRegion) {
  return PAIN_BODY_REGIONS.find(region => region.id === bodyRegion)?.sideRelevant === true;
}

export function validateMovementPainInput({ painPresent, intensity, bodyRegion, anatomicalSide }) {
  if (painPresent !== true) return [];
  const errors = [];
  if (!REGION_IDS.has(bodyRegion)) errors.push('body_region_required');
  const numericIntensity = Number(intensity);
  if (!Number.isInteger(numericIntensity) || numericIntensity < 1 || numericIntensity > 10) {
    errors.push('pain_intensity_must_be_1_to_10');
  }
  if (painRegionRequiresSide(bodyRegion) && !SIDE_IDS.has(anatomicalSide)) {
    errors.push('anatomical_side_required');
  }
  return errors;
}

export function movementPainSafetyState(intensity) {
  const value = Number(intensity);
  if (!Number.isInteger(value) || value < 1 || value > 10) return null;
  return value <= MOVEMENT_CONTINUE_MAX_PAIN
    ? MOVEMENT_PAIN_SAFETY_STATE.MAY_ELECT_TO_CONTINUE
    : MOVEMENT_PAIN_SAFETY_STATE.STOP_AND_SEEK_EVALUATION;
}

export function mayRequestAdditionalMovementReps(pain) {
  return !pain?.painPresent || Number(pain.intensity) <= MOVEMENT_CONTINUE_MAX_PAIN;
}

export function buildMovementPainRecord({
  athleteId, assessmentId, movementId, painPresent, intensity = 0,
  anatomicalSide = 'not_applicable', bodyRegion = null, timestamp,
  athleteNote = null, entryPoint = 'post_capture', captureView = null,
  movementSide = null,
}) {
  if (!athleteId || !assessmentId || !movementId || !timestamp) {
    throw new TypeError('Movement pain requires athlete, assessment, movement, and timestamp.');
  }
  if (painPresent !== true) {
    return {
      athleteId, assessmentId, movementId, painPresent: false, intensity: 0,
      anatomicalSide: 'not_applicable', bodyRegion: null, timestamp,
      athleteNote: null, provenance: 'self_reported', safetyState: null,
      entryPoint, captureView, movementSide,
    };
  }
  const errors = validateMovementPainInput({ painPresent, intensity, bodyRegion, anatomicalSide });
  if (errors.length) throw new TypeError(`Invalid movement pain: ${errors.join(', ')}`);
  return {
    athleteId, assessmentId, movementId, painPresent: true, intensity: Number(intensity),
    anatomicalSide: painRegionRequiresSide(bodyRegion) ? anatomicalSide : (anatomicalSide || 'not_applicable'),
    bodyRegion, timestamp, athleteNote: athleteNote?.trim() || null,
    provenance: 'self_reported', safetyState: movementPainSafetyState(intensity),
    entryPoint, captureView, movementSide,
  };
}

export function movementSymptomState(record) {
  const painPresent = record?.pain?.painPresent === true
    || record?.painReported === true
    || record?.score === 0;
  return painPresent ? MOVEMENT_SYMPTOM_STATE.PAIN_REPORTED : MOVEMENT_SYMPTOM_STATE.NO_PAIN_REPORTED;
}

export function movementPainMessage(pain) {
  if (!pain?.painPresent) return null;
  const region = PAIN_BODY_REGIONS.find(item => item.id === pain.bodyRegion)?.label || 'Pain';
  const side = ['left', 'right', 'bilateral', 'midline'].includes(pain.anatomicalSide)
    ? `${pain.anatomicalSide[0].toUpperCase()}${pain.anatomicalSide.slice(1)} ` : '';
  return `${side}${region} — ${pain.intensity}/10`;
}

export function movementPainGuidance(pain) {
  if (!pain?.painPresent) return null;
  if (pain.intensity <= MOVEMENT_CONTINUE_MAX_PAIN) {
    return 'You can stop at any time. Continue only if this remains tolerable and does not increase.';
  }
  return `Because you reported ${pain.intensity}/10 pain during this movement, stop this test for now. Consider being evaluated by a qualified healthcare professional before continuing activities that reproduce these symptoms.`;
}
