// Phone level (camera roll) for side-view measurements such as the ankle
// dorsiflexion test.
//
// The shin angle is measured against the image's vertical. If the phone is
// rotated about the lens axis, that vertical is no longer true vertical and
// every angle is off by the same amount. This module reads gravity from the
// phone's motion sensor and reports that rotation ("roll") so the test can
// (1) wait until the phone is level and (2) correct each frame's angle.
//
// Sign convention (image coordinates, x right, y down):
//   rollDeg is the angle at which TRUE vertical "up" appears in the rear-camera
//   image, measured the same way the ankle analyzer measures the shin:
//   atan2(dx, up). A truly vertical shin therefore reads rollDeg in the image,
//   and the corrected angle is imageAngle - rollDeg. (Example: phone turned
//   clockwise by 3° as seen from the screen → rollDeg = -3.) The front camera's
//   raw image runs the other way, so callers negate rollDeg for it.
//
// Platform sign differences: iOS reports accelerationIncludingGravity along
// gravity (down), the W3C/Android convention reports the opposite (up). The
// phone is required to be upright in portrait, where "down" points toward the
// bottom of the screen (negative device y). So whichever sign the platform
// uses, flipping the vector until its y is negative gives "down" without
// sniffing the user agent.

// How far the phone may be rotated about the lens before a test waits for it
// to be straightened. Was 2 until Nov 16, 2026: that blocked a real ankle
// test on an ordinary propped phone with nothing spoken to say why. The
// measured roll is still subtracted from every frame's angle, so a phone
// inside this band is corrected, not ignored.
export const LEVEL_TOLERANCE_DEG = 5;
const SMOOTHING = 0.2;
const STALE_MS = 1000;
const MIN_UPRIGHT_FRACTION = 0.6; // |y| must dominate: phone roughly upright

/**
 * Pure helper: device-frame gravity reading → image-plane roll in degrees.
 * Returns null when the phone is not roughly upright in portrait (flat on a
 * table, or landscape), where roll is not meaningful for this test.
 */
export function rollFromGravity(ax, ay, az = 0) {
  if (![ax, ay].every(Number.isFinite)) return null;
  const mag = Math.hypot(ax, ay, Number.isFinite(az) ? az : 0);
  if (mag < 1) return null;
  // Normalize to "down" in device coordinates (x right, y toward top of screen).
  const sign = ay > 0 ? -1 : 1;
  const downX = ax * sign;
  const downY = ay * sign; // now <= 0
  if (Math.abs(downY) / mag < MIN_UPRIGHT_FRACTION) return null;
  // Down in image coordinates (y down) is (downX, -downY). True "up" is the
  // opposite: (-downX, downY). Its angle in the analyzer's convention:
  // atan2(dxImage, upImage) where upImage = -yImage.
  const upImageX = -downX;
  const upImageUp = -downY; // positive
  return Math.atan2(upImageX, upImageUp) * 180 / Math.PI;
}

/** Status label for a roll reading. */
export function levelStatus(rollDeg, tolerance = LEVEL_TOLERANCE_DEG) {
  if (!Number.isFinite(rollDeg)) return 'unknown';
  return Math.abs(rollDeg) <= tolerance ? 'level' : 'tilted';
}

/**
 * Creates a level monitor. Call `requestPermission()` from inside a tap
 * (iPhone requirement), then `start()`. `rollDeg` is null until a recent,
 * upright reading exists.
 */
export function createDeviceLevel({ windowRef = (typeof window !== 'undefined' ? window : null) } = {}) {
  let rollDeg = null;
  let smoothed = null;
  let lastAt = 0;
  let permission = 'unknown'; // 'granted' | 'denied' | 'unavailable' | 'unknown'
  let listening = false;

  const supported = !!(windowRef && 'DeviceMotionEvent' in windowRef);
  if (!supported) permission = 'unavailable';

  function onMotion(event) {
    const g = event?.accelerationIncludingGravity;
    const roll = g ? rollFromGravity(g.x, g.y, g.z) : null;
    if (!Number.isFinite(roll)) { rollDeg = null; return; }
    smoothed = smoothed === null ? roll : SMOOTHING * roll + (1 - SMOOTHING) * smoothed;
    rollDeg = smoothed;
    lastAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (permission === 'unknown') permission = 'granted';
  }

  return {
    get supported() { return supported; },
    get permission() { return permission; },
    /** Latest smoothed roll, or null when unknown or stale. */
    get rollDeg() {
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      return Number.isFinite(rollDeg) && now - lastAt <= STALE_MS ? rollDeg : null;
    },
    /** Must be called synchronously inside a user tap on iPhone. */
    async requestPermission() {
      if (!supported) { permission = 'unavailable'; return permission; }
      const Ctor = windowRef.DeviceMotionEvent;
      if (typeof Ctor?.requestPermission === 'function') {
        try {
          const answer = await Ctor.requestPermission();
          permission = answer === 'granted' ? 'granted' : 'denied';
        } catch {
          permission = 'denied';
        }
      } else {
        // Android / desktop: no prompt. Confirmed once a reading arrives.
        permission = 'unknown';
      }
      return permission;
    },
    start() {
      if (!supported || listening || permission === 'denied') return;
      windowRef.addEventListener('devicemotion', onMotion);
      listening = true;
    },
    stop() {
      if (!listening) return;
      windowRef.removeEventListener('devicemotion', onMotion);
      listening = false;
      rollDeg = null;
      smoothed = null;
    },
  };
}
