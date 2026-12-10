// MediaPipe Pose landmark indices.
export const L = {
  NOSE: 0,
  LEFT_EYE_INNER: 1, LEFT_EYE: 2, LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4, RIGHT_EYE: 5, RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7, RIGHT_EAR: 8,
  MOUTH_LEFT: 9, MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13, RIGHT_ELBOW: 14,
  LEFT_WRIST: 15, RIGHT_WRIST: 16,
  LEFT_PINKY: 17, RIGHT_PINKY: 18,
  LEFT_INDEX: 19, RIGHT_INDEX: 20,
  LEFT_THUMB: 21, RIGHT_THUMB: 22,
  LEFT_HIP: 23, RIGHT_HIP: 24,
  LEFT_KNEE: 25, RIGHT_KNEE: 26,
  LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
  LEFT_HEEL: 29, RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31, RIGHT_FOOT_INDEX: 32,
};

// ── Frame aspect (isotropic 2D geometry) ────────────────────────────────────
// Normalised image landmarks are anisotropic: x is a fraction of the frame
// WIDTH, y a fraction of the frame HEIGHT. On a portrait phone capture
// (width/height ≈ 0.5625) every horizontal distance is inflated ~1.78× against
// vertical ones, so a shallow squat reads as a deep knee angle and a modest
// forward lean reads as a big one. Analyzers run inside withFrameAspect(), which
// makes angleDeg / tiltFromVertical (and isoX) work in true, square units.
// Outside that scope the aspect is 1 (legacy behaviour).
let _aspect = 1;
export function withFrameAspect(aspect, fn) {
  const prev = _aspect;
  _aspect = Number.isFinite(aspect) && aspect > 0.2 && aspect < 5 ? aspect : 1;
  try { return fn(); } finally { _aspect = prev; }
}
export function frameAspect() { return _aspect; }
/** Horizontal distance in isotropic units (fractions of frame height). */
export function isoDx(a, b) { return (b.x - a.x) * _aspect; }

// Angle at point b, formed by vectors (b→a) and (b→c), in degrees.
export function angleDeg(a, b, c) {
  const v1x = (a.x - b.x) * _aspect, v1y = a.y - b.y;
  const v2x = (c.x - b.x) * _aspect, v2y = c.y - b.y;
  const dot = v1x * v2x + v1y * v2y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 === 0 || m2 === 0) return NaN;
  return Math.acos(clamp(dot / (m1 * m2), -1, 1)) * 180 / Math.PI;
}

// 3D version of angleDeg using x/y/z. Use with `worldLandmarks` (meters,
// view-invariant) for rep detection — produces a true joint angle that does
// not collapse when the limb tilts toward/away from the camera.
export function angleDeg3D(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y, v1z = (a.z ?? 0) - (b.z ?? 0);
  const v2x = c.x - b.x, v2y = c.y - b.y, v2z = (c.z ?? 0) - (b.z ?? 0);
  const dot = v1x * v2x + v1y * v2y + v1z * v2z;
  const m1 = Math.hypot(v1x, v1y, v1z);
  const m2 = Math.hypot(v2x, v2y, v2z);
  if (m1 === 0 || m2 === 0) return NaN;
  return Math.acos(clamp(dot / (m1 * m2), -1, 1)) * 180 / Math.PI;
}

// 2D cross product z-component of vectors (b→a) and (b→c).
// Positive = CCW rotation from v1 to v2. Flips sign when the joint
// passes through 180° (straight) into hyperextension.
export function crossProduct2D(a, b, c) {
  return (a.x - b.x) * (c.y - b.y) - (a.y - b.y) * (c.x - b.x);
}

// Signed tilt of the line from a to b, relative to vertical (image-y-down).
// 0° = straight up, +90° = pointing to image right, −90° = image left.
export function tiltFromVertical(a, b) {
  const dx = (b.x - a.x) * _aspect;
  const dy = b.y - a.y;
  return Math.atan2(dx, -dy) * 180 / Math.PI;
}

export function midpoint(a, b) {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    z: ((a.z ?? 0) + (b.z ?? 0)) / 2,
    visibility: Math.min(a.visibility ?? a.v ?? 1, b.visibility ?? b.v ?? 1),
  };
}

export function dist2D(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function visible(p, thresh = 0.5) {
  // Landmarks may arrive with `visibility` (live MediaPipe/RTMPose) or `v`
  // (downsampled frames stored for replay — see downsamplePitchingFrames).
  // Accept either so re-analysis of stored frames doesn't treat every joint
  // as fully visible.
  return !!p && (p.visibility ?? p.v ?? 1) >= thresh;
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function round(n, digits = 2) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

// Full-body visibility check — required landmarks must all have good confidence.
export function isFullBodyVisible(lm, threshold = 0.5) {
  const required = [
    L.NOSE,
    L.LEFT_SHOULDER, L.RIGHT_SHOULDER,
    L.LEFT_HIP, L.RIGHT_HIP,
    L.LEFT_KNEE, L.RIGHT_KNEE,
    L.LEFT_ANKLE, L.RIGHT_ANKLE,
  ];
  return required.every(i => visible(lm[i], threshold));
}

// Returns { ok: true } when the athlete is well-positioned, or
// { ok: false, msg: string } with a specific, actionable instruction.
// `mirrored` controls the lateral message — true for a CSS-mirrored front
// camera, false for a rear camera shown un-mirrored.
//
// `options.headRoom` (0..1, image-normalized): require the head to sit at
// least this far below the top of frame. Used when a movement extends the
// body upward (overhead reach, vertical jump) so wrists / jump apex stay in
// view.
// `options.floorRoom` (0..1): require feet to sit at least this far above
// the bottom of frame.
export function getFramingGuidance(lm, mirrored = true, options = {}) {
  const { headRoom = 0, floorRoom = 0 } = options;
  const see = i => lm && lm.length >= 33 && visible(lm[i], 0.4);

  if (!lm || lm.length < 33 || (!see(L.NOSE) && !see(L.LEFT_SHOULDER) && !see(L.RIGHT_SHOULDER))) {
    return { ok: false, msg: 'Position body fully in frame' };
  }

  // Body part presence — OR semantics. From side views the far-side landmarks
  // are typically occluded and have lower visibility, so requiring BOTH sides
  // would falsely block recording even when the athlete is entirely in frame.
  const hasHead      = see(L.NOSE) || see(L.LEFT_EAR) || see(L.RIGHT_EAR);
  const hasShoulders = see(L.LEFT_SHOULDER) || see(L.RIGHT_SHOULDER);
  const hasHips      = see(L.LEFT_HIP)      || see(L.RIGHT_HIP);
  const hasKnees     = see(L.LEFT_KNEE)     || see(L.RIGHT_KNEE);
  const hasFeet      = see(L.LEFT_ANKLE)    || see(L.RIGHT_ANKLE);

  if (!hasHead)      return { ok: false, msg: 'Step back — head is out of frame' };
  if (!hasFeet)      return { ok: false, msg: 'Step back — feet are out of frame' };
  if (!hasKnees)     return { ok: false, msg: 'Step back — legs are not fully visible' };
  if (!hasHips)      return { ok: false, msg: 'Step back — hips are not visible' };
  if (!hasShoulders) return { ok: false, msg: 'Step back — shoulders are not visible' };

  // Vertical clearance — needed for arms-overhead and jumping movements.
  if (headRoom > 0) {
    const headY = Math.min(
      see(L.NOSE)      ? lm[L.NOSE].y      : Infinity,
      see(L.LEFT_EAR)  ? lm[L.LEFT_EAR].y  : Infinity,
      see(L.RIGHT_EAR) ? lm[L.RIGHT_EAR].y : Infinity,
    );
    if (Number.isFinite(headY) && headY < headRoom) {
      return { ok: false, msg: 'Lower the camera — need clearance overhead' };
    }
  }
  if (floorRoom > 0) {
    const footY = Math.max(
      see(L.LEFT_ANKLE)  ? lm[L.LEFT_ANKLE].y  : -Infinity,
      see(L.RIGHT_ANKLE) ? lm[L.RIGHT_ANKLE].y : -Infinity,
    );
    if (Number.isFinite(footY) && footY > 1 - floorRoom) {
      return { ok: false, msg: 'Raise the camera — need clearance at the floor' };
    }
  }

  // Check lateral centering. Average over whichever shoulder/hip landmarks are
  // visible — works for side views where one side is occluded.
  const xs = [];
  if (see(L.LEFT_SHOULDER))  xs.push(lm[L.LEFT_SHOULDER].x);
  if (see(L.RIGHT_SHOULDER)) xs.push(lm[L.RIGHT_SHOULDER].x);
  if (see(L.LEFT_HIP))       xs.push(lm[L.LEFT_HIP].x);
  if (see(L.RIGHT_HIP))      xs.push(lm[L.RIGHT_HIP].x);
  if (xs.length) {
    const cx = xs.reduce((s, v) => s + v, 0) / xs.length;
    const highMsg = mirrored ? 'Move right — center yourself in the frame'
                              : 'Move left — center yourself in the frame';
    const lowMsg  = mirrored ? 'Move left — center yourself in the frame'
                              : 'Move right — center yourself in the frame';
    if (cx > 0.72) return { ok: false, msg: highMsg };
    if (cx < 0.28) return { ok: false, msg: lowMsg };
  }

  // Body too small in frame — every threshold downstream gets noisier when the
  // athlete only covers a small slice of the image. Head-to-ankle span while
  // standing (this runs during idle/ready, before any rep) is a fair proxy.
  const headTopY = Math.min(
    see(L.NOSE)      ? lm[L.NOSE].y      : Infinity,
    see(L.LEFT_EAR)  ? lm[L.LEFT_EAR].y  : Infinity,
    see(L.RIGHT_EAR) ? lm[L.RIGHT_EAR].y : Infinity,
  );
  const footBotY = Math.max(
    see(L.LEFT_ANKLE)  ? lm[L.LEFT_ANKLE].y  : -Infinity,
    see(L.RIGHT_ANKLE) ? lm[L.RIGHT_ANKLE].y : -Infinity,
  );
  if (Number.isFinite(headTopY) && Number.isFinite(footBotY)) {
    const bodyFrac = footBotY - headTopY;
    if (bodyFrac > 0 && bodyFrac < 0.30) {
      return { ok: false, msg: 'Move closer to the camera — you look too small in the frame' };
    }
  }

  return { ok: true, msg: null };
}

// Classifies the athlete's orientation relative to the camera.
//
// Combines four signals, in order of reliability:
//   1. wlm nose-vs-shoulder Z (3D depth) — when the model gives reliable
//      worldLandmarks, the nose Z relative to the shoulder plane is a clean
//      front/back discriminator. MediaPipe's wlm Z axis is negative-toward-
//      camera, so noseZ < shoulderMidZ means facing camera.
//   2. eye-vs-ear visibility — eyes have nothing to track from behind, so
//      eyeSum drops while earSum may stay similar. eyeSum > earSum is a
//      strong front signal; ear-dominant or both-low is back.
//   3. shoulder-width / torso-height ratio — collapses in profile.
//   4. left/right asymmetry of shoulder + ear visibility for side L/R.
//
// Returns one of: 'front' | 'back' | 'side-right' | 'side-left' | 'side'
// | 'turning' | 'unknown'.
export function getOrientation(lm, wlm) {
  const d = orientationDebug(lm, wlm);
  return d.orientation;
}

// Same logic as getOrientation, but returns the raw signals alongside the
// classification. Useful for an on-screen debug overlay so we can dial in
// thresholds against real-device captures rather than guessing.
export function orientationDebug(lm, wlm) {
  if (!lm || lm.length < 33) return { orientation: 'unknown', reason: 'no-landmarks' };
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (!ls || !rs || !lh || !rh) return { orientation: 'unknown', reason: 'no-torso' };

  const shoulderW    = Math.abs(ls.x - rs.x);
  const shoulderMidY = (ls.y + rs.y) / 2;
  const hipMidY      = (lh.y + rh.y) / 2;
  const torsoH       = Math.abs(shoulderMidY - hipMidY);
  if (torsoH < 1e-3) return { orientation: 'unknown', reason: 'flat-torso' };
  const wh = shoulderW / torsoH;

  const noseV = lm[L.NOSE]?.visibility      ?? 0;
  const lEyeV = lm[L.LEFT_EYE]?.visibility  ?? 0;
  const rEyeV = lm[L.RIGHT_EYE]?.visibility ?? 0;
  const lEarV = lm[L.LEFT_EAR]?.visibility  ?? 0;
  const rEarV = lm[L.RIGHT_EAR]?.visibility ?? 0;
  const lShV  = ls.visibility ?? 0;
  const rShV  = rs.visibility ?? 0;
  const eyeSum  = lEyeV + rEyeV;
  const earSum  = lEarV + rEarV;
  const bodyOk  = lShV > 0.5 || rShV > 0.5;

  // 3D depth signal: where is the nose relative to the shoulders?
  // Positive zDelta = nose closer to camera than shoulders → facing front.
  // Negative zDelta = nose behind shoulders → back-turned.
  // Skip this when wlm is missing or when the head landmarks have low 2D
  // visibility (the wlm Z prediction degrades alongside the 2D scores).
  let zDelta = NaN;
  if (wlm && wlm[L.NOSE] && wlm[L.LEFT_SHOULDER] && wlm[L.RIGHT_SHOULDER]) {
    const noseZ = wlm[L.NOSE].z;
    const shZ   = (wlm[L.LEFT_SHOULDER].z + wlm[L.RIGHT_SHOULDER].z) / 2;
    if (Number.isFinite(noseZ) && Number.isFinite(shZ)) zDelta = shZ - noseZ;
  }

  // 3D shoulder yaw: as the athlete turns sideways, the shoulder axis rotates
  // out of the image plane and into the depth axis. |dx| / |(dx, dz)| in the
  // world landmarks ≈ cos(yaw): ~1 facing the camera, ~0 in true profile.
  // Crucially this is aspect-ratio independent — the 2D wh ratio is built
  // from normalized image coords, so portrait phones (narrow frame width)
  // inflate x-distances and true profile often never dips below the wh
  // threshold, which made side recognition flaky on phones. Also grab the
  // shoulder depth ordering (which shoulder is nearer the camera) as an L/R
  // discriminator; wlm Z is negative toward the camera.
  let shoulderYawCos = NaN;
  let shoulderZDiff  = NaN;   // leftZ - rightZ: negative → left shoulder nearer
  if (wlm && wlm[L.LEFT_SHOULDER] && wlm[L.RIGHT_SHOULDER]) {
    const dx = wlm[L.LEFT_SHOULDER].x - wlm[L.RIGHT_SHOULDER].x;
    const dz = wlm[L.LEFT_SHOULDER].z - wlm[L.RIGHT_SHOULDER].z;
    const mag = Math.hypot(dx, dz);
    if (Number.isFinite(mag) && mag > 0.05) {
      shoulderYawCos = Math.abs(dx) / mag;
      shoulderZDiff  = dz;
    }
  }

  const signals = { wh, eyeSum, earSum, noseV, lEyeV, rEyeV, lEarV, rEarV, lShV, rShV, zDelta, shoulderYawCos, shoulderZDiff, bodyOk };

  // True profile: shoulders collapse toward each other on screen (wh), or the
  // 3D shoulder axis has clearly rotated into the depth axis (yaw beyond
  // ~60°). Either signal is sufficient.
  if (wh < 0.22 || (Number.isFinite(shoulderYawCos) && shoulderYawCos < 0.5)) {
    const leftScore  = lShV + lEarV;
    const rightScore = rShV + rEarV;
    if (rightScore > leftScore + 0.3)  return { orientation: 'side-right', signals };
    if (leftScore  > rightScore + 0.3) return { orientation: 'side-left',  signals };
    // Visibility asymmetry inconclusive — fall back to which shoulder is
    // physically nearer the camera in 3D.
    if (Number.isFinite(shoulderZDiff) && Math.abs(shoulderZDiff) > 0.06) {
      return { orientation: shoulderZDiff < 0 ? 'side-left' : 'side-right', signals };
    }
    return { orientation: 'side', signals };
  }

  // Strong 3D signal: nose clearly in front of or behind the shoulder plane.
  // Threshold 0.05m chosen because real captures show |zDelta| > 0.08-0.15
  // for clear orientations and < 0.03 for ambiguous mid-turns.
  if (Number.isFinite(zDelta) && Math.abs(zDelta) > 0.05 && bodyOk) {
    return { orientation: zDelta > 0 ? 'front' : 'back', signals };
  }

  // Eye-vs-ear: eyes need an eye to track; ears are predictable from head
  // silhouette even from behind. So earSum > eyeSum + 0.3 is a strong back
  // signal; eyeSum > earSum + 0.3 with both eyes visible is strongly front.
  if (eyeSum > earSum + 0.3 && eyeSum >= 1.0) {
    return { orientation: 'front', signals };
  }
  if (earSum > eyeSum + 0.3 && bodyOk) {
    return { orientation: 'back', signals };
  }

  // Wide pose with high eye visibility — front. Wide pose with both eyes
  // dark — back.
  if (wh > 0.35) {
    if (eyeSum >= 1.2 && noseV >= 0.5) return { orientation: 'front', signals };
    if (eyeSum < 0.6 && bodyOk)        return { orientation: 'back',  signals };
    return { orientation: 'unknown', signals };
  }

  // Between thresholds — partial rotation.
  if (eyeSum < 0.5 && bodyOk) return { orientation: 'back', signals };
  if (eyeSum >= 1.4)          return { orientation: 'front', signals };
  return { orientation: 'turning', signals };
}

// Maps a desired view ('front'|'side'|'back') to a corrective instruction
// when the athlete's current orientation doesn't match.
//
// Returns { ok: true } if orientation is acceptable, otherwise
// { ok: false, msg, audio } where `msg` is a short on-screen line and
// `audio` is a TTS-friendly sentence. Callers should rate-limit `audio`.
//
// `sideDirection` ('right' default | 'left'): which side the athlete should
// present in 'side' view.
export function getOrientationGuidance(lm, view, sideDirection = 'right', wlm = null) {
  const o = getOrientation(lm, wlm);
  // An unknown orientation is not evidence that the requested view is valid.
  // Keep the athlete in the positioning state instead of allowing an
  // unverified view to become a consumer movement conclusion.
  if (o === 'unknown' || o === 'turning') {
    return {
      ok: false,
      reasonCode: 'view_not_confirmed',
      msg: 'Hold the required camera position',
      audio: 'Hold still in the requested camera position.',
    };
  }

  if (view === 'front') {
    if (o === 'front') return { ok: true };
    if (o === 'back') {
      return { ok: false, msg: 'Turn around to face the camera',
               audio: 'Turn around to face the camera.' };
    }
    return { ok: false, msg: 'Face the camera', audio: 'Face the camera.' };
  }

  if (view === 'back') {
    if (o === 'back') return { ok: true };
    if (o === 'front') {
      return { ok: false, msg: 'Turn your back to camera',
               audio: 'Turn around so your back is to the camera.' };
    }
    return { ok: false, msg: 'Turn your back to camera',
             audio: 'Turn your back to the camera.' };
  }

  if (view === 'side') {
    const wantedSide = sideDirection === 'left' ? 'side-left' : 'side-right';
    const sideLabel  = sideDirection === 'left' ? 'left' : 'right';
    // Accept the wanted side, or ambiguous-side (heuristic couldn't pick L/R
    // but they're clearly in profile).
    if (o === wantedSide || o === 'side') return { ok: true };
    if (o === 'side-left' || o === 'side-right') {
      // Sideways but presenting the wrong side.
      return { ok: false, msg: `Turn so your ${sideLabel} side faces the camera`,
               audio: `Turn your ${sideLabel} side to the camera.` };
    }
    // Front, back, or mid-turn.
    return { ok: false, msg: `Turn so your ${sideLabel} side faces the camera`,
             audio: `Turn your ${sideLabel} side to the camera.` };
  }

  return { ok: true };
}
