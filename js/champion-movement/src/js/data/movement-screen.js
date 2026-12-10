// Canonical C-PS movement screen data.
// Extracted from the Champion PT & Performance "Assessment/Reassessment Form" (Google Forms).

export const DEFAULT_RUBRIC = [
  { value: 0, label: 'Pain during movement' },
  { value: 1, label: 'Could not complete movement' },
  { value: 2, label: 'Completed with an observable finding' },
  { value: 3, label: 'No supported compensation detected' },
];

export const POSTURE_FINDINGS = [
  'Front/Back: Asymmetry',
  'Forward Head Posture',
  '> T-Kyphosis',
  '< T-Kyphosis',
  'Anterior Pelvic Tilt',
  'Posterior Pelvic Tilt',
  'Forward Pelvis',
];

// Category mapping feeds the Z-score radar.
// Axes: upper_mc, lower_mc, vertical_power, horizontal_power, lateral_power.
export const RADAR_AXES = {
  upper_mc: 'Upper Body Mobility & Control',
  lower_mc: 'Lower Body Mobility & Control',
  vertical_power: 'Vertical Power',
  horizontal_power: 'Horizontal Power',
  lateral_power: 'Lateral Power',
};

const MOVEMENT_SCREEN_CATALOG = [
  {
    id: 'overhead_reach',
    name: 'Overhead Reach',
    axis: 'upper_mc',
    captureViews: ['front', 'side'],
    // Records with the frame-to-frame tracker (Anthony, Dec 4 2026). Finding
    // the body from scratch on every frame lost him at the top of every side
    // view rep, when the raised arm covers the head: the hip was put on a bag
    // on the floor, on the very frames the reach is scored from. The tracker
    // follows the body from where it was a moment ago. This changes the
    // landmarks the rep counter and the scoring see for this test.
    captureLandmarkerMode: 'video_tracking',
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobile',
      'Head Does Not Maintain Neutral',
      'Shoulder Shrug (Left)',
      'Shoulder Shrug (Right)',
      'Arms Widen (Left)',
      'Arms Widen (Right)',
      'Limited Scapular Upward Rotation (Left)',
      'Limited Scapular Upward Rotation (Right)',
      'Excessive Scapular Upward Rotation (Left)',
      'Excessive Scapular Upward Rotation (Right)',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Limited Scapular Protraction (Left)',
      'Limited Scapular Protraction (Right)',
      'Elbow Flexes (Left)',
      'Elbow Flexes (Right)',
      'Thoracic Spine Remains Kyphotic',
      'Excessive Lumbar Extension/Anterior Tilt/Rib Flare',
    ],
  },
  {
    id: 'hinge',
    name: 'Toe Touch',
    axis: 'lower_mc',
    captureViews: ['front', 'side'],
    // Records with the frame-to-frame tracker, same as the overhead reach
    // above (Anthony, Dec 5 2026). Folded over, the face and chest are
    // hidden, which is what the from-scratch detector looks for.
    captureLandmarkerMode: 'video_tracking',
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Lack of Uniform Curve',
      'Sacral Angle <70 Degrees',
      'Lack of Posterior Weight Shift',
      'Excessive Knee Flexion (Left)',
      'Excessive Knee Flexion (Right)',
      'Limited Reach (Cannot Touch Toes)',
      'Lack of Ankle Plantarflexion (Left)',
      'Lack of Ankle Plantarflexion (Right)',
    ],
  },
  {
    id: 'squat',
    name: 'Squat',
    axis: 'lower_mc',
    captureViews: ['front', 'side'],
    // Records with the frame-to-frame tracker, same as the overhead reach
    // above (Anthony, Dec 4 2026).
    captureLandmarkerMode: 'video_tracking',
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Hip Hike (Left)',
      'Hip Hike (Right)',
      'Asymmetrical Hip Rotation (Left)',
      'Asymmetrical Hip Rotation (Right)',
      'Knee Comes Inward/Outward (Left)',
      'Knee Comes Inward/Outward (Right)',
      'Foot Turns Outward (Left)',
      'Foot Turns Outward (Right)',
      'Excessive Pronation/Supination (Left)',
      'Excessive Pronation/Supination (Right)',
      'Forward Trunk Lean',
      'Does Not Reach Parallel Depth',
      'Posterior Pelvic Tilt Before Femur Parallel With Ground',
      'Heel Lifts Off Floor (Left)',
      'Heel Lifts Off Floor (Right)',
    ],
  },
  {
    id: 'step_down',
    name: 'Step Down',
    axis: 'lower_mc',
    captureViews: ['front', 'side'],
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Hip Drop (Left)',
      'Hip Drop (Right)',
      'Knee Comes Inward/Outward/Wobble (Left)',
      'Knee Comes Inward/Outward/Wobble (Right)',
      'Foot Turns Outward (Left)',
      'Foot Turns Outward (Right)',
      'Excessive Pronation/Supination (Left)',
      'Excessive Pronation/Supination (Right)',
      'Trunk Leans Forward/Backward (Left)',
      'Trunk Leans Forward/Backward (Right)',
      'Lack of Ankle Dorsiflexion (Left)',
      'Lack of Ankle Dorsiflexion (Right)',
    ],
  },
  {
    id: 'forward_lunge',
    name: 'Forward Lunge',
    axis: 'lower_mc',
    captureViews: ['front', 'side'],
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Hip Drop (Left)',
      'Hip Drop (Right)',
      'Knee Comes Inward/Outward/Wobble (Left)',
      'Knee Comes Inward/Outward/Wobble (Right)',
      'Foot Turns Outward (Left)',
      'Foot Turns Outward (Right)',
      'Excessive Pronation/Supination (Left)',
      'Excessive Pronation/Supination (Right)',
      'Trunk Leans Forward (Left)',
      'Trunk Leans Forward (Right)',
      'Excessive Lumbar Flexion/Extension',
      'Rear Hip Does Not Get To Neutral Extension (Left)',
      'Rear Hip Does Not Get To Neutral Extension (Right)',
      'Heel Lifts Off Floor (Left)',
      'Heel Lifts Off Floor (Right)',
    ],
  },
  {
    id: 'lateral_lunge',
    name: 'Lateral Lunge',
    axis: 'lower_mc',
    captureViews: ['front', 'side'],
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Unable to Load Center of Mass over Stance Leg (Left)',
      'Unable to Load Center of Mass over Stance Leg (Right)',
      'Hips Do Not Remain Level (Left)',
      'Hips Do Not Remain Level (Right)',
      'Trail Leg Does Not Stay Straight (Left)',
      'Trail Leg Does Not Stay Straight (Right)',
      'Stride Knee Comes Inward/Outward/Wobble (Left)',
      'Stride Knee Comes Inward/Outward/Wobble (Right)',
      'Foot Turns Outward (Left)',
      'Foot Turns Outward (Right)',
      'Excessive Pronation/Supination (Left)',
      'Excessive Pronation/Supination (Right)',
      'Trunk Leans Forward',
      'Excessive Lumbar Flexion/Extension',
      'Heel Lifts Off Floor (Left)',
      'Heel Lifts Off Floor (Right)',
    ],
  },
  {
    id: 'rotation',
    name: 'Rotation',
    axis: 'upper_mc',
    captureViews: ['front'],
    viewFirst: true,   // sequence: front-left, front-right
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Lateral Shift/Lean/Bend (Left)',
      'Lateral Shift/Lean/Bend (Right)',
      'Limited Trunk/Hip Rotation Less than 1:1 Ratio (Left)',
      'Limited Trunk/Hip Rotation Less than 1:1 Ratio (Right)',
      'Foot Turns Outward (Left)',
      'Foot Turns Outward (Right)',
      'Excessive Pronation/Supination (Left)',
      'Excessive Pronation/Supination (Right)',
      'Excessive Knee Flexion (Left)',
      'Excessive Knee Flexion (Right)',
    ],
  },
  {
    id: 'push',
    name: 'Push',
    axis: 'upper_mc',
    captureViews: ['side'],
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobility',
      'Scapular Winging (Left)',
      'Scapular Winging (Right)',
      'Asymmetrical Scapular Motions',
      'Elbows Flare Inward/Outward (Left)',
      'Elbows Flare Inward/Outward (Right)',
      'Lateral Shift/Lean/Rotation',
      'Head Does Not Maintain Neutral',
      'Elbow Does Not Extend (Left)',
      'Elbow Does Not Extend (Right)',
      'Unable to Maintain Neutral Spine',
      'Excessive Lumbar Extension/Anterior Tilt',
      'Anterior Humeral Glide',
    ],
  },
  {
    id: 'pull',
    name: 'Pull',
    axis: 'upper_mc',
    captureViews: ['front', 'side', 'back'],
    rubric: DEFAULT_RUBRIC,
    compensations: [
      'Hypermobile',
      'Head Does Not Maintain Neutral',
      'Asymmetrical Scapular Motions',
      'Elbow Flares (Left)',
      'Elbow Flares (Right)',
      'Lateral Shift/Lean/Rotation (Left)',
      'Lateral Shift/Lean/Rotation (Right)',
      'Excessive Anterior Shoulder Tilt/Glide (Left)',
      'Excessive Anterior Shoulder Tilt/Glide (Right)',
      'Unable To Maintain Neutral Spine',
    ],
  },
];

// Retired tests stay in the catalog solely so historical assessments can be
// named and rendered; they are not part of new Champion Movement Screens.
//   pull — never shipped in the camera screen.
//   push — retired Oct 13, 2026 (Diwesh): by far the hardest test to record
//          accurately. Push/pull capacity now comes from two intake questions
//          (bodyweight push-up and pull-up max — see programs/bodyweight-capacity.js).
//          Remove 'push' from RETIRED_TEST_IDS to bring the test back.
export const RETIRED_TEST_IDS = new Set(['pull', 'push']);
export const LEGACY_MOVEMENT_SCREEN_TESTS = MOVEMENT_SCREEN_CATALOG.filter(test => RETIRED_TEST_IDS.has(test.id));
export const MOVEMENT_SCREEN_TESTS = MOVEMENT_SCREEN_CATALOG.filter(test => !RETIRED_TEST_IDS.has(test.id));
export const ALL_MOVEMENT_SCREEN_TESTS = [...MOVEMENT_SCREEN_TESTS, ...LEGACY_MOVEMENT_SCREEN_TESTS];

export function findMovementScreenTest(testId, { includeLegacy = false } = {}) {
  const tests = includeLegacy ? ALL_MOVEMENT_SCREEN_TESTS : MOVEMENT_SCREEN_TESTS;
  return tests.find(test => test.id === testId) || null;
}

export const POWER_TESTS = [
  {
    id: 'cmj',
    name: 'Countermovement Jump',
    axis: 'vertical_power',
    unit: 'in',
    isBilateral: false,
    description: 'Hands on hips throughout. Feet shoulder-width apart. Dip rapidly into a quarter squat then immediately jump as high as possible. Hands-on-hips isolates lower-body power by removing arm-swing contribution.',
    cues: [
      'Hands stay on hips — no arm swing',
      'Rapid countermovement — no pause at the bottom',
      'Full hip, knee, and ankle extension at take-off',
      'Absorb the landing and hold for 2 seconds',
    ],
  },
  {
    id: 'sj',
    name: 'Squat Jump',
    axis: 'vertical_power',
    unit: 'in',
    isBilateral: false,
    description: 'Hands on hips. Squat down to roughly a half squat and hold completely still. After a 3-second pause the app says "Jump" — jump as high as possible straight from the held position with no dip. Removes the stretch-shortening cycle, so it isolates concentric (contractile) power; compared with the CMJ it shows how much an athlete gains from the countermovement.',
    cues: [
      'Hands stay on hips — no arm swing',
      'Squat to a half squat and hold — no bouncing, no creeping up',
      'Wait for the "Jump" command, then drive straight up — no extra dip',
      'Full hip, knee, and ankle extension at take-off',
      'Absorb the landing and hold for 2 seconds',
    ],
  },
  {
    id: 'cmr',
    name: 'Countermovement Rebound',
    axis: 'vertical_power',
    unit: 'in',
    isBilateral: false,
    description: 'Hands on hips. Perform a countermovement jump, then the instant you land, rebound straight into a second maximal jump. The rebound measures reactive strength — how quickly force is re-applied after landing (RSI = rebound height ÷ ground contact time).',
    cues: [
      'Hands stay on hips — no arm swing',
      'First jump maximal — then rebound immediately on landing',
      'Minimal ground time — spring straight back up off stiff legs',
      'Stick the second landing and hold for 1 second',
    ],
  },
  {
    id: 'lateral_bound',
    name: 'Lateral Bound',
    axis: 'lateral_power',
    unit: 'in',
    isBilateral: true,
    description: 'Stand on one leg. Push off laterally and stick the landing on the opposite leg. Measure from take-off foot to landing foot. Perform 3 trials from each side.',
    cues: [
      'Stick and hold the landing for 2 seconds',
      'No extra steps or hops on landing',
      'Record Left-push and Right-push distances separately',
    ],
  },
];
