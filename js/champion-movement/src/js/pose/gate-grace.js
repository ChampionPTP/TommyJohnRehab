// Ready-gate grace period.
//
// Before a movement test starts recording, the athlete has to pass a chain of
// checks on every camera frame (whole body in frame, facing the right way,
// phone level, start position) and keep passing them while the hold-still
// countdown runs. Pose tracking on a phone drops the odd frame, and one bad
// frame used to restart the countdown, so the test could take a long time to
// start or never start. A dropout shorter than GATE_GRACE_MS is ignored.

export const GATE_GRACE_MS = 400;

/**
 * Call once per frame while waiting to record.
 * @param {object} cs      capture state; uses cs.lastBodySeen (set by the
 *                         runner when the checks pass) and cs.gateMissSince.
 * @param {boolean} pass   did this frame pass every check?
 * @param {number} t       frame time in ms
 * @returns {boolean} true when this failing frame should be ignored.
 */
export function gateDropout(cs, pass, t, graceMs = GATE_GRACE_MS) {
  if (pass) { cs.gateMissSince = 0; return false; }
  // Only a countdown that is already running can be protected.
  if (!cs.lastBodySeen) { cs.gateMissSince = 0; return false; }
  if (!cs.gateMissSince) cs.gateMissSince = t;
  return t - cs.gateMissSince <= graceMs;
}
