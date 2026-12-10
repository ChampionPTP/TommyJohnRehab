import { mayRequestAdditionalMovementReps } from './pain.js';

export function completedRepTotal(repOffset = 0, segmentRepCount = 0) {
  return Math.max(0, Number(repOffset) || 0) + Math.max(0, Number(segmentRepCount) || 0);
}

export function livePainActionContract(pain) {
  return {
    continueAvailable: mayRequestAdditionalMovementReps(pain),
    endAvailable: pain?.painPresent === true,
    requestAdditionalReps: false,
    diagnosis: null,
  };
}

export function interruptedCaptureSnapshot({
  phase, repOffset = 0, segmentRepCount = 0, movementSide = null,
  captureView = null,
}) {
  return {
    phaseBeforePain: phase,
    completedRepCount: completedRepTotal(repOffset, segmentRepCount),
    movementSide,
    captureView,
    discardIncompleteActiveRep: phase === 'recording',
  };
}
