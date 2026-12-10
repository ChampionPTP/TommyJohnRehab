// Central athlete-facing speech contract for the current Movement Screen.
// Prompts describe capture and the requested attempt; they do not coach quality.
//
// One pattern on every test (Anthony, Nov 29, 2026: "standardize it and make
// them short and concise"): position, what to do, "Go.", the count,
// the side switch, "All done." Follow-up tests say only "Left side first."
// once the athlete is in position: the written directions and the demo video
// already explain the movement. The ankle test opens with its position line
// instead, which names the side (Dec 5, 2026).
// test/audio-cue-standard.test.js holds this.
export const MOVEMENT_SPEECH_RATE = 0.92;
export const ORIENTATION_RESPONSE_MS = 4500;

export const MOVEMENT_ATTEMPT_PROMPTS = Object.freeze({
  overhead_reach: 'Perform three overhead reaches.',
  hinge: 'Perform three toe touches. Stand up fully after each one.',
  squat: 'Perform three squats.',
  step_down: 'Stand on your left leg and perform three step downs.',
  forward_lunge: 'Step forward with your left leg for three lunges.',
  lateral_lunge: 'Step left and perform three lateral lunges.',
  rotation: 'Cross your arms and rotate left three times.',
  push: 'Get into a push-up position and perform three push-ups.',
});

export function movementAttemptPrompt(testId) {
  return MOVEMENT_ATTEMPT_PROMPTS[testId] || 'Perform three reps.';
}

// Which body side should face the camera in the side view.
// Most sided tests show the working side. The forward lunge shows the TRAIL
// leg so rear-hip extension is visible: left-leg lunge → right side to camera.
const TRAIL_LEG_SIDE_VIEW = new Set(['forward_lunge']);

export function sideViewCameraSide(testId, side = null) {
  if (side !== 'left' && side !== 'right') return 'left';
  if (TRAIL_LEG_SIDE_VIEW.has(testId)) return side === 'left' ? 'right' : 'left';
  return side;
}

export function viewPositionPrompt(view, side = null) {
  if (view === 'front') return 'Face the camera.';
  if (view === 'back') return 'Turn so your back faces the camera.';
  const bodySide = side === 'right' ? 'right' : 'left';
  return `Turn your ${bodySide} side to the camera.`;
}

export function sideSwitchPrompt(testId, side) {
  if (testId === 'rotation') return `Now rotate ${side}.`;
  return `Now your ${side} leg.`;
}

export const MOVEMENT_COMMON_PROMPTS = Object.freeze({
  retry: 'No reps detected. Try again.',
  go: 'Go.',
  complete: 'All done.',
});
