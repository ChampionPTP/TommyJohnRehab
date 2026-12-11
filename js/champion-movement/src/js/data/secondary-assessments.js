// Camera-based secondary assessments that reuse the guided movement-capture
// runner without becoming part of the scored Movement Screen catalog.
export const ANKLE_DF_TEST_ID = 'ankle_dorsiflexion';
export const ANKLE_DF_RESULT_KEY = 'wb_ankle_dorsiflexion';
export const HAMSTRING_9090_TEST_ID = 'hamstring_90_90';
export const HAMSTRING_9090_RESULT_KEY = 'supine_hamstring_90_90';
export const TSPINE_ROTATION_TEST_ID = 'tspine_rotation';
export const TSPINE_ROTATION_RESULT_KEY = 'quadruped_tspine_rotation';
export const HIP_ROTATION_TEST_ID = 'hip_rotation';
export const HIP_ROTATION_RESULT_KEY = 'seated_hip_rotation';
export const ELBOW_ROM_TEST_ID = 'elbow_rom';
export const ELBOW_ROM_RESULT_KEY = 'standing_elbow_rom';

export const SECONDARY_ASSESSMENT_TESTS = Object.freeze([
  Object.freeze({
    id: ANKLE_DF_TEST_ID,
    name: 'Ankle Dorsiflexion',
    eyebrow: 'Mobility Assessment · Validation Pilot',
    captureViews: Object.freeze(['side']),
    hasSides: true,
    captureMode: 'reps',
    targetReps: 3,
    // Intentionally no camera/model override: the same VIDEO/GPU framing,
    // fresh IMAGE/CPU recording, and normal frame loop as a primary squat.
    // Only the side-specific ankle analyzer and test protocol differ.
    // Keep the successful squat-style setup/positioning untouched. After
    // recording starts, allow Safari a brief repaint window after each
    // synchronous IMAGE/CPU pose detection. Skeleton and reps stay live.
    captureRecordingInferenceIntervalMs: 80,
    captureCalibrationMs: 800,
    // No post-capture "did your heel stay planted?" sheet: it cut off the
    // spoken count of the last rep and stalled the hands-free flow (Nov 14,
    // 2026). Heel lift is flagged from ankle rise instead.
    requiresHeelConfirmation: false,
    resultKey: ANKLE_DF_RESULT_KEY,
    // Standing-style full-body framing and side-view gates (same as squat).
    cameraGates: 'primary',
    // Shin angle is measured from true vertical, so the phone must be level.
    requiresLevelPhone: true,
    startPositionHint: 'Front foot flat, then hold still.',
    goStatus: 'GO — perform three slow knee-forward and return reps.',
    // The left line is spoken as soon as the test opens (like "Face the
    // camera." on the squat), then repeated only while the athlete is in
    // frame and still not in the start position. The right line is only that
    // reminder: the switch line below already says it.
    setupPrompts: Object.freeze({
      left: 'Get on your right knee, with your left side facing the camera.',
      right: 'Get on your left knee, with your right side facing the camera.',
    }),
    // No attemptPrompt: "Left side first." used to follow once in position,
    // but the opening line already names the left side, so it goes straight
    // to "Go." (Anthony, Dec 5 2026: mirror the other tests, simplify).
    // Spoken right after the third left rep is counted aloud.
    sideSwitchPrompt: 'Now switch. Left knee down, right side to the camera.',
  }),
  Object.freeze({
    id: HAMSTRING_9090_TEST_ID,
    name: 'Hamstring 90-90',
    eyebrow: 'Mobility Assessment · Validation Pilot',
    captureViews: Object.freeze(['side']),
    hasSides: true,
    captureMode: 'reps',
    targetReps: 3,
    captureRecordingInferenceIntervalMs: 80,
    captureCalibrationMs: 800,
    requiresHeelConfirmation: false,
    resultKey: HAMSTRING_9090_RESULT_KEY,
    // Lying down: the standing full-body and facing checks can't work, so
    // the analyzer's own leg framing and side-view checks are used.
    cameraGates: 'analyzer',
    // Knee and hip angles are segment-to-segment, so phone tilt doesn't
    // change them: no level gate or motion permission.
    requiresLevelPhone: false,
    startPositionHint: 'Thigh straight up, knee bent, other leg flat. Then hold still.',
    goStatus: 'GO — slowly straighten your knee, pause, and bend it back. Three reps.',
    setupPrompts: Object.freeze({
      left: 'Lie on your back with your left side facing the camera. Hold your left thigh straight up with both hands, knee bent.',
      right: 'Lie on your back with your right side facing the camera. Hold your right thigh straight up with both hands, knee bent.',
    }),
    attemptPrompt: 'Left side first.',
    sideSwitchPrompt: 'Now switch. Right side to the camera, right thigh straight up.',
    // Only when the camera saw the non-tested leg come off the floor: ask
    // the athlete. Yes = redo that side; No = keep all reps.
    confirmTrailLegLift: true,
    trailLegPrompt: 'It looked like your other leg came off the floor. Please check the screen.',
  }),
  Object.freeze({
    id: TSPINE_ROTATION_TEST_ID,
    name: 'T-Spine Rotation',
    eyebrow: 'Mobility Assessment · Validation Pilot',
    // Filmed from the head end, so both shoulders are in view.
    captureViews: Object.freeze(['front']),
    hasSides: true,
    captureMode: 'reps',
    targetReps: 3,
    captureRecordingInferenceIntervalMs: 80,
    captureCalibrationMs: 800,
    requiresHeelConfirmation: false,
    resultKey: TSPINE_ROTATION_RESULT_KEY,
    // On all fours: the standing full-body and facing checks can't work, so
    // the analyzer's own head-end framing and orientation checks are used.
    cameraGates: 'analyzer',
    // The shoulder line is measured against true horizontal, so the phone
    // must be level (same gate and per-frame correction as the ankle test).
    requiresLevelPhone: true,
    startPositionHint: 'Hips back toward your heels, hand on your temple, shoulders level. Then hold still.',
    // If the start position still isn't found after this long, rebuild the
    // body tracker (what leaving and re-entering the screen does by hand).
    // It can lock onto the athlete walking away from the phone and then
    // misread them on all fours (Nov 14, 2026 phone test).
    startSearchTrackerResetMs: 10000,
    goStatus: 'GO — rotate your elbow up toward the ceiling, pause, and come back down. Three reps.',
    setupPrompts: Object.freeze({
      left: 'Get on all fours with your head toward the camera. Sit your hips back toward your heels, and put your left hand on your temple.',
      right: 'Get on all fours with your head toward the camera. Sit your hips back toward your heels, and put your right hand on your temple.',
    }),
    attemptPrompt: 'Left side first.',
    sideSwitchPrompt: 'Now switch. Right hand on your temple.',
  }),
  Object.freeze({
    id: HIP_ROTATION_TEST_ID,
    name: 'Hip Rotation',
    eyebrow: 'Mobility Assessment · Validation Pilot',
    // Seated facing the phone: the shin swings flat to the lens.
    captureViews: Object.freeze(['front']),
    hasSides: true,
    captureMode: 'reps',
    // Per side: three external rotation reps, then three internal rotation
    // reps on the same leg (js/analyzers/hip-rotation.js).
    targetReps: 6,
    // Two blocks, a spoken hand-over between them, and a rep with trunk lean
    // must be redone.
    captureMs: 75000,
    captureRecordingInferenceIntervalMs: 80,
    captureCalibrationMs: 800,
    requiresHeelConfirmation: false,
    resultKey: HIP_ROTATION_RESULT_KEY,
    // Seated: the standing full-body and facing checks can't work, so the
    // analyzer's own framing and front-view checks are used.
    cameraGates: 'analyzer',
    // Internal and external rotation are shin angles from true vertical, so
    // the phone must be level (total arc is not affected by tilt).
    requiresLevelPhone: true,
    startPositionHint: 'Sit tall, hold the edge, both lower legs hanging straight down. Then hold still.',
    startSearchTrackerResetMs: 10000,
    goStatus: 'GO — external rotation first: foot in, back to the middle, 3 reps. Then internal: foot out, back to the middle, 3 reps.',
    // Short on purpose (Anthony, Dec 5, 2026: "repetitive and too long ...
    // you dont need to describe the whole test"). The voice says only: be
    // seated, left leg first; foot in; foot out; then the right leg.
    // Worded by where the FOOT goes, which cannot be misread: foot in is
    // external rotation (the first block), foot out is internal rotation.
    // Spoken as soon as the test opens.
    openingPrompt: 'Sit tall facing the camera. Left leg first.',
    // Spoken once the athlete is in position, before "Go".
    attemptPrompt: 'Bring your foot in, three times.',
    sideSwitchPrompt: 'Now your right leg. Bring your foot in, three times.',
    // Reminder only: repeats while the athlete is still not in the start
    // position.
    setupPrompts: Object.freeze({
      left: 'Sit tall facing the camera.',
      right: 'Sit tall facing the camera.',
    }),
    setupCueRepeatMs: 12000,
  }),
  // Elbow flexion / extension, for the Champion Tommy John app (Dec 10,
  // 2026). Same flow as the other follow-up tests: standing side view,
  // left arm first, three bend-and-straighten reps per arm.
  Object.freeze({
    id: ELBOW_ROM_TEST_ID,
    name: 'Elbow Bend & Straighten',
    eyebrow: 'Range of Motion · Camera Estimate',
    captureViews: Object.freeze(['side']),
    hasSides: true,
    captureMode: 'reps',
    targetReps: 3,
    // Each rep holds both ends for 3 s (Anthony, Dec 11 2026), so allow a minute.
    captureMs: 60000,
    captureRecordingInferenceIntervalMs: 80,
    captureCalibrationMs: 800,
    requiresHeelConfirmation: false,
    resultKey: ELBOW_ROM_RESULT_KEY,
    // The analyzer's own arm framing and side-view checks: only the arm,
    // shoulder and hip need to be in frame, so the athlete can stand closer.
    cameraGates: 'analyzer',
    // Segment-to-segment angle: phone tilt does not change it.
    requiresLevelPhone: false,
    startPositionHint: 'Arm hanging by your side, thumb forward. Then hold still.',
    startSearchTrackerResetMs: 10000,
    goStatus: 'GO — bend and straighten 3 times. Hold each end 3 s.',
    // Anthony, Dec 11 2026 (build 114): short cues only, and always the
    // non-surgical arm first. The runner picks the side order from the
    // surgical side; these lines are keyed by the side being tested.
    nonSurgicalSideFirst: true,
    openingPrompt: Object.freeze({
      left: 'Stand with your left side facing the camera.',
      right: 'Stand with your right side facing the camera.',
    }),
    attemptPrompt: 'Bend and straighten your arm three times. Hold at end range for three seconds.',
    sideSwitchPrompt: Object.freeze({
      left: 'Now stand with your left side facing the camera.',
      right: 'Now stand with your right side facing the camera.',
    }),
    setupPrompts: Object.freeze({
      left: 'Stand with your left side facing the camera.',
      right: 'Stand with your right side facing the camera.',
    }),
    setupCueRepeatMs: 12000,
  }),
]);

export function secondaryAssessmentTest(testId) {
  return SECONDARY_ASSESSMENT_TESTS.find(test => test.id === testId) || null;
}

export function secondaryAssessmentResultPatch(assessment, resultKey, result) {
  if (!resultKey) throw new TypeError('Secondary assessment result key is required.');
  return {
    secondaryAssessments: {
      ...(assessment?.secondaryAssessments || {}),
      [resultKey]: result,
    },
  };
}
