// Set-up instruction videos shown from the "Watch set-up instructions" button
// on each test's instruction screen (before the camera starts). Unlisted
// YouTube links — played inside the app via openSetupVideoModal(), never by
// leaving the app. A test with no link (null) simply hides the button.
//
// Keys are the test ids used by test-runner (movement screen and follow-up tests), posture-runner
// ('posture') and jump-runner (cmj, cmr, sj, lateral_bound).

export const SETUP_VIDEOS = {
  // Posture
  posture:        'https://youtube.com/shorts/ldbgqCnIHZ8',

  // Movement screen
  overhead_reach: 'https://youtube.com/shorts/tjykFvku3XA',
  hinge:          'https://youtube.com/shorts/j5Z9ElQ-KKg',
  squat:          'https://youtube.com/shorts/amBe3gSJgv4',
  step_down:      'https://youtube.com/shorts/ZlQmYOYvuMo',
  forward_lunge:  'https://youtube.com/shorts/UjtiNTEpri8',
  lateral_lunge:  'https://youtube.com/shorts/UrbpSFHAe3o',
  rotation:       'https://youtube.com/shorts/vNJ2IUB6h5Y',
  push:           null,
  pull:           null,

  // Follow-up mobility tests (js/data/secondary-assessments.js)
  ankle_dorsiflexion: 'https://youtube.com/shorts/-yGYx7rlCuY',
  hamstring_90_90:    'https://youtube.com/shorts/4Yqji--TshI',
  tspine_rotation:    'https://youtube.com/shorts/misQ5B1E0Fw',
  hip_rotation:       'https://youtube.com/shorts/8rRizzY6drM',

  // Jump tests
  cmj:            'https://youtube.com/shorts/2GbkD1CKQpA',
  cmr:            'https://youtube.com/shorts/hPI1TrJRvEg',
  sj:             'https://youtube.com/shorts/5DxDE0D1LcY',
  lateral_bound:  'https://youtube.com/shorts/2MLlzOhdmIY',
};

export function getSetupVideo(testId) {
  return SETUP_VIDEOS[testId] || null;
}
