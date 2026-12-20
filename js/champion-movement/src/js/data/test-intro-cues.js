// Three cues shown under the set-up video on each test's intro screen —
// phone, stance, reps — plus an optional note for a rule the athlete can get
// wrong before the camera is on. Worded from the set-up video scripts
// (tools/setup-video/clips/scripts.md) so the screen never contradicts the
// narration. Keep each cue to one short line.

export const TEST_INTRO_CUES = {
  posture: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet hip width, look straight ahead',
    reps:   'Eyes closed, one deep breath, hold. Front, then left side',
  },
  overhead_reach: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet hip width, arms at your sides',
    reps:   '3 facing camera, then 3 on your left side',
  },
  hinge: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet together, facing camera',
    reps:   '3 facing camera, then 3 on your left side',
  },
  squat: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet shoulder width, arms crossed',
    reps:   '3 facing camera, then 3 on your left side',
  },
  step_down: {
    phone:  'Chest height, whole body in frame',
    stance: 'Hands on hips, stand on your left leg',
    reps:   '3 per leg, front then side',
    note:   'Tap your free heel to the floor in front of you on each rep.',
  },
  forward_lunge: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet hip width, hands on hips',
    reps:   '3 per leg, front then side',
    note:   'Side view shows your back leg: left-leg lunges with your right side to the camera, right-leg lunges with your left.',
  },
  lateral_lunge: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet hip width, arms crossed',
    reps:   '3 per side, front then side',
    note:   'Keep the trailing leg straight and both feet pointing at the camera.',
  },
  rotation: {
    phone:  'Chest height, whole body in frame',
    stance: 'Feet together, arms crossed',
    reps:   '3 turning left, then 3 turning right',
  },
  push: {
    phone:  'Hip height, left side to camera',
    stance: 'Push-up position',
    reps:   '3 push-ups',
  },
  pull: {
    phone:  'Chest height, whole body in frame',
    stance: 'Arms forward at shoulder height',
    reps:   '3 reps from front, side and back',
  },

  ankle_dorsiflexion: {
    phone:  'Lower-leg height, tested leg nearest the camera',
    stance: 'Barefoot, foot straight ahead, heel planted',
    reps:   '3 slow knee-forward rocks per side',
    note:   'Pause briefly at your furthest comfortable position, then return to the start after each rep. Keep the tested knee, ankle, heel and toes visible from the side.',
  },

  hamstring_90_90: {
    phone:  'Upright on the floor, 7–8 ft away, whole body in frame head to feet',
    stance: 'On your back, tested leg nearest the camera, thigh straight up, other leg flat',
    reps:   '3 slow knee straightens per side',
    note:   'Hold behind the thigh with both hands so it stays at 90°. Let the foot relax, straighten the knee as far as you can, pause, then bend it back to the start.',
  },

  tspine_rotation: {
    phone:  'Upright and level on a low stool or step (about shoulder height when you are on all fours), 5–6 ft in front of your head',
    stance: 'All fours, hips sat back toward your heels, head toward the camera',
    reps:   '3 slow rotations per side',
    note:   'Tested hand on your temple, other hand flat on the floor. Keep your hips on your heels, rotate the elbow up toward the ceiling as far as you can, pause, then come back down.',
  },

  hip_rotation: {
    phone:  'Upright and level about hip height, 6–7 ft in front of you, shoulders to feet in frame',
    stance: 'Seated tall on a high surface (table, counter, tall box), feet off the floor, hands on the edge',
    reps:   'Left hip first. 3 reps external rotation (foot in, back to the middle), then 3 reps internal rotation (foot out, back to the middle). Then the right hip.',
    note:   'Knees point at the phone. Keep your thigh down on the table and your trunk still: a rep where you lean does not count, and a lifting knee is flagged.',
  },

  elbow_rom: {
    phone:  'Upright at chest height, about 6 ft away, shoulder to hip in frame',
    stance: 'Standing, tested side to the camera, arm hanging by your side, thumb forward',
    reps:   'Bend and straighten 3 times, holding each end for 2 seconds. The first time, your non-surgical arm goes first; after that, only your surgical arm.',
    note:   'Keep your upper arm by your side. Bend and hold still until you hear the ding, then straighten and hold still until you hear the rep number. Your phone\'s camera estimates how far your elbow bends and straightens, so only go as far as is comfortable.',
  },

  // Power tests
  cmj: {
    phone:  'Chest height, left side to camera',
    stance: 'Feet hip width, hands on hips',
    reps:   '3 jumps — stand still after each landing',
  },
  sj: {
    phone:  'Chest height, left side to camera',
    stance: 'Feet hip width, hands on hips',
    reps:   '3 jumps — hold the squat 3 s, jump on the cue',
    note:   'Only upward movement after "jump": no dip of the head, chest or hips.',
  },
  cmr: {
    phone:  'Chest height, left side to camera',
    stance: 'Feet hip width, hands on hips',
    reps:   '3 reps — jump, land, rebound straight back up',
  },
  lateral_bound: {
    phone:  'Chest height, facing the camera',
    stance: 'Stand on your left leg to start',
    reps:   '3 bounds each way, alternating',
    note:   'Stay still after each landing so the camera can re-stabilize; step back into frame if needed.',
  },
};

export function getIntroCues(testId) {
  return TEST_INTRO_CUES[testId] || null;
}
