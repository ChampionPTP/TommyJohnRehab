// Elbow flexion / extension analyzer for the shared movement-capture runner.
// Same shape as the hamstring 90-90 follow-up: a live rep detector primed
// from the verified start position, then a stricter end-range measurement
// from the saved landmarks.
//
// One rep = bend all the way, then straighten all the way. Per rep:
//   flexion   = most bent (held end range around the rep's peak)
//   extension = most straight on the way back (positive = short of
//               straight, negative = past straight / hyperextension)
// A rep is counted only once each end has been held still for 2 seconds
// (3 s until build 115; Anthony asked for 2 s on Dec 11 2026)
// (bend, then straight), so the straightened position of the last rep is in
// the recording before the runner stops.

import { L, round } from '../pose/geometry.js';
import {
  ELBOW_ROM_SIDES, UPPER_ARM_MAX_FROM_VERTICAL_DEG, BEND_REFERENCE_MIN_DEG,
  aspectOf, armPoints, learnBendSign, measureElbowFrame, otherSide,
  summarizeElbowRomSides, usablePoint,
} from '../movement/elbow-rom-measurement.js';

const TARGET_REPS = 3;

// Start position: arm hanging by the side, as straight as it goes. Early
// after surgery the arm may not get near straight, so the start allows a
// bent elbow (the rep is measured from wherever the athlete starts).
const START_MAX_FLEX_DEG = 60;
const START_MAX_UPPER_ARM_FROM_VERTICAL_DEG = 30;
// Side view: the two shoulders nearly overlap in the picture.
const MAX_SIDE_VIEW_SEPARATION = 0.45;
// The tested arm faces the camera: it must be at least about as visible as
// the far arm.
const NEAR_ARM_VISIBILITY_MARGIN = 0.15;
const MIN_UPPER_ARM_IN_FRAME = 0.06;
const FRAME_EDGE = 0.03;

// Rep detector (elbow flexion, degrees from the start).
const REP_VISIBILITY = 0.3;
// Start position: the middle of a few steady frames. The spread limits
// ignore the single most outlying frame (one bad tracking frame must not
// block the start; build 114 counted no reps at all).
const DETECTOR_BASELINE_FRAMES = 6;
const DETECTOR_BASELINE_SPREAD_DEG = 10;
const DETECTOR_BASELINE_SHOULDER_SPREAD = 0.04;
const DETECTOR_MIN_ADVANCE_DEG = 15;
const DETECTOR_MIN_PEAK_DEG = 30;
// Back near the start: within the larger of 12° or 15% of the rep's bend...
const DETECTOR_RETURN_MIN_DEG = 12;
const DETECTOR_RETURN_FRACTION = 0.15;
const DETECTOR_MIN_ACTIVE_FRAMES = 2;
const DETECTOR_SMOOTHING = 0.45;
// The shoulder barely moves. A big shift = stepping, turning, repositioning:
// relearn the start.
const MAX_REP_SHOULDER_SHIFT = 0.08;

// Measurement.
const PEAK_SMOOTHING = 0.4;
const SPIKE_DEG = 6;
const PEAK_WINDOW_MS = 500;
const PEAK_BAND_DEG = 3;
const MIN_REP_DURATION_MS = 400;
const MIN_REP_GAP_MS = 500;
const MIN_ASSESSABLE_REPS = 2;
const FLAG_FRAMES = 2;
const STRAIGHT_TAIL_MS = 800;

function validSide(side) { return ELBOW_ROM_SIDES.includes(side); }
function sideLabel(side) { return side === 'right' ? 'right' : 'left'; }
function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const conf = p => (p ? (p.visibility ?? p.v ?? 1) : 0);

function insideFrame(p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y)
    && p.x >= FRAME_EDGE && p.x <= 1 - FRAME_EDGE && p.y >= FRAME_EDGE && p.y <= 1 - FRAME_EDGE;
}

function messageForReason(reason, side) {
  const arm = sideLabel(side);
  switch (reason) {
    case 'required_arm_landmarks_not_visible':
      return `Keep your ${arm} shoulder, elbow and wrist in view of the camera.`;
    case 'arm_too_small_in_frame':
      return 'Move the phone closer so your arm fills more of the frame.';
    default:
      return 'Reposition the phone so your whole arm is clear, shoulder to wrist.';
  }
}

/** Side-view check: shoulders (and hips) overlap in 2D when side-on. */
export function sideViewSeparation(landmarks, videoAspect = 1) {
  const aspect = aspectOf(videoAspect);
  const lh = landmarks?.[L.LEFT_HIP], rh = landmarks?.[L.RIGHT_HIP];
  const ls = landmarks?.[L.LEFT_SHOULDER], rs = landmarks?.[L.RIGHT_SHOULDER];
  const ok = p => conf(p) >= 0.2 && Number.isFinite(p?.x) && Number.isFinite(p?.y);
  if (![lh, rh, ls, rs].every(ok)) return null;
  const midHip = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };
  const midSh = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const trunk = Math.hypot((midSh.x - midHip.x) * aspect, midSh.y - midHip.y);
  if (trunk < 0.05) return null;
  const sep = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y) / trunk;
  return Math.max(sep(lh, rh), sep(ls, rs));
}

function armVisibility(landmarks, side) {
  const p = armPoints(landmarks, side);
  return Math.min(conf(p.shoulder), conf(p.elbow), conf(p.wrist));
}

/** Framing gate: tested shoulder, elbow, wrist and hip in frame and big enough. */
export function getCaptureFramingGuidance(landmarks, { side = 'left', videoAspect = 1, mirrored = false } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right arm to test.' };
  const aspect = aspectOf(videoAspect);
  const p = armPoints(landmarks, side);
  if (!landmarks || ![p.shoulder, p.elbow, p.wrist].every(pt => usablePoint(pt))) {
    return {
      ok: false, reasonCode: 'required_arm_landmarks_not_visible',
      msg: `Stand with your ${sideLabel(side)} side to the camera. Keep your ${sideLabel(side)} shoulder, elbow and wrist in view.`,
    };
  }
  if (![p.shoulder, p.elbow, p.wrist].every(insideFrame)) {
    return { ok: false, reasonCode: 'arm_at_frame_edge', msg: 'Step back a little so your whole arm is in view.' };
  }
  const m = measureElbowFrame(landmarks, side, aspect);
  if (!m.valid) return { ok: false, reasonCode: m.reason, msg: messageForReason(m.reason, side) };
  if (m.upperArmLength < MIN_UPPER_ARM_IN_FRAME) {
    return { ok: false, reasonCode: 'arm_too_small_in_frame', msg: 'Move the phone closer so your arm fills more of the frame.' };
  }
  const cx = p.elbow.x;
  if (cx > 0.85) return { ok: false, reasonCode: 'arm_not_centered', msg: mirrored ? 'Move a little so your arm sits nearer the middle of the screen (move right).' : 'Move a little so your arm sits nearer the middle of the screen (move left).' };
  if (cx < 0.15) return { ok: false, reasonCode: 'arm_not_centered', msg: mirrored ? 'Move a little so your arm sits nearer the middle of the screen (move left).' : 'Move a little so your arm sits nearer the middle of the screen (move right).' };
  // Room above the elbow for the hand when the elbow is fully bent
  // (about one forearm above the elbow).
  const fore = Math.hypot((p.wrist.x - p.elbow.x) * aspect, p.wrist.y - p.elbow.y);
  if (p.elbow.y - fore < FRAME_EDGE && p.shoulder.y - 0.25 * fore < FRAME_EDGE) {
    return { ok: false, reasonCode: 'no_room_above_arm', msg: 'Tilt the phone up or step back so there is room above your shoulder.' };
  }
  return { ok: true, msg: null };
}

/** Orientation gate: tested side square to the camera. */
export function getCaptureOrientationGuidance(landmarks, { side = 'left', videoAspect = 1 } = {}) {
  if (!validSide(side)) return { ok: false, msg: 'Choose the left or right arm to test.' };
  const near = armVisibility(landmarks, side);
  const far = armVisibility(landmarks, otherSide(side));
  if (far - near > NEAR_ARM_VISIBILITY_MARGIN) {
    return { ok: false, reasonCode: 'wrong_side_to_camera', msg: `Turn so your ${sideLabel(side)} side faces the camera.`, audio: null };
  }
  const separation = sideViewSeparation(landmarks, videoAspect);
  if (Number.isFinite(separation) && separation > MAX_SIDE_VIEW_SEPARATION) {
    return { ok: false, reasonCode: 'side_view_not_confirmed', msg: `Turn so your ${sideLabel(side)} side faces the camera straight on.`, audio: null };
  }
  return { ok: true, msg: null };
}

/** Start position: arm hanging by the side, elbow as straight as it goes. */
export function isStartPositionReady(landmarks, side, { videoAspect = 1 } = {}) {
  if (!validSide(side) || !landmarks) return false;
  const m = measureElbowFrame(landmarks, side, aspectOf(videoAspect));
  if (!m.valid) return false;
  if (m.flexionDeg > START_MAX_FLEX_DEG) return false;
  if (m.upperArmFromVerticalDeg > START_MAX_UPPER_ARM_FROM_VERTICAL_DEG) return false;
  const p = armPoints(landmarks, side);
  return p.wrist.y > p.elbow.y && p.elbow.y > p.shoulder.y;
}

export function getStartPositionGuidance(landmarks, side, { videoAspect = 1 } = {}) {
  if (!validSide(side) || !landmarks) return null;
  const m = measureElbowFrame(landmarks, side, aspectOf(videoAspect));
  if (!m.valid) return null;
  if (m.upperArmFromVerticalDeg > START_MAX_UPPER_ARM_FROM_VERTICAL_DEG) return 'Let your upper arm hang by your side.';
  if (m.flexionDeg > START_MAX_FLEX_DEG) return 'Let your arm hang as straight as it goes, thumb forward.';
  return null;
}

/** Live metric: elbow flexion (0° = straight). */
export function createMetricFn({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = aspectOf(videoAspect);
  return landmarks => {
    if (!validSide(side)) return null;
    const m = measureElbowFrame(landmarks, side, aspect, { minVisibility: REP_VISIBILITY });
    return m.valid ? m.flexionDeg : null;
  };
}

export function formatLiveMetric(flexionDeg) {
  return `Elbow ${Math.max(0, flexionDeg).toFixed(0)}° bend`;
}

/**
 * Bend-and-straighten state machine (live and replay).
 *
 * Anthony, Dec 11 2026 (TestFlight build 109): reps were counted while he was
 * still creeping toward each end. Now each end of the rep has to be HELD:
 * the elbow stops moving (readings steady for STILL_MS), then stays there for
 * HOLD_MS. Creeping further into the range restarts the hold. So a rep is:
 *   bend -> stop -> hold 3 s ("Hold." ... "Straighten.")
 *   straighten -> stop -> hold 3 s ("Hold." ... then the rep is counted)
 * Leaving the bend before its 3 s is up does not count ("Try again.").
 */
export const HOLD_MS = 2000;
export const CUE_STRAIGHTEN = 'chime:go';
const STILL_MS = 600;
const STILL_RANGE_DEG = 8;
// Build 114 (Anthony): not a single rep. Without the old "holding" chime the
// athlete counts 3 s on their own, which often ends before the detector's
// clock (it starts once the arm is seen to stop). An end held at least
// SOFT_HOLD_MS still counts when the athlete moves on: the bend goes to the
// straighten phase (no ding needed) and a held straight counts the rep as
// the next bend starts. The ding and the rep number still come at HOLD_MS.
// Time in the end zone (near the top of the bend / back near the start)
// counts as well, so tracking jitter that keeps restarting the stillness
// clock cannot hold a rep up forever.
const SOFT_HOLD_MS = 1100;
const ZONE_HOLD_MS = 4000;
const ZONE_CREEP_DEG = 4;
const ZONE_BAND_DEG = 8;       // "at the end" for zone time: this close to the furthest point reached
const MEDIAN_FRAMES = 5;       // tracking spikes (one bad frame) are ignored
const HOLD_CREEP_DEG = 6;      // further into the range than this = still moving: restart
const HOLD_LEAVE_DEG = 14;     // this far back out of the range = left the end
const TOP_BAND_DEG = 15;       // "at the bend" = within this of the most bent so far
const MAX_TICK_GAP_MS = 250;   // a stalled camera frame does not count as held time
const SHOULDER_SHIFT_FRAMES = 4;

export function createRepDetector({ side = 'left', videoAspect = 1 } = {}) {
  const aspect = aspectOf(videoAspect);
  let samples = [];
  let baseline = null, baseShX = null, baseShY = null;
  let ema = 0, state = 'idle', activeFrames = 0, count = 0;
  let activeStartT = null, peak = null, peakExcursion = -Infinity;
  let raw = [], win = [], anchor = null, heldMs = 0, bestHeld = 0, zoneMs = 0, zoneExt = null, reachedStraight = false, lastT = null, holdCued = false, shiftFrames = 0;
  let bendSign = 0;
  let cues = [];
  const completedReps = [];
  let examinedFrames = 0, lostArmFrames = 0, postureResets = 0, bendStarts = 0, shortHolds = 0;

  const clearHold = () => { anchor = null; heldMs = 0; };
  const endPhase = () => { clearHold(); bestHeld = 0; zoneMs = 0; zoneExt = null; reachedStraight = false; };
  // Time spent within ZONE_BAND_DEG of the furthest point (dir +1 = most bent, -1 = most straight).
  const zoneTick = (dt, dir, v) => {
    // Still moving further into the range (more than a few degrees past
    // the furthest point so far): the zone clock starts over.
    if (zoneExt === null || (v - zoneExt) * dir > ZONE_CREEP_DEG) { zoneExt = v; zoneMs = 0; return; }
    if ((v - zoneExt) * dir > 0) zoneExt = v;
    if (Math.abs(v - zoneExt) <= ZONE_BAND_DEG) zoneMs += dt;
  };
  const toIdle = () => {
    state = 'idle'; activeFrames = 0; activeStartT = null; peak = null; peakExcursion = -Infinity;
    endPhase(); holdCued = false;
  };
  const relearn = () => {
    samples = []; baseline = null; baseShX = null; baseShY = null; ema = 0; raw = []; win = []; shiftFrames = 0;
    toIdle();
  };
  const nowOf = frame => (Number.isFinite(frame?.t) ? frame.t
    : (typeof performance !== 'undefined' ? performance.now() : Date.now()));

  // dir +1 = holding the bend, -1 = holding straight. True once held HOLD_MS.
  // The clock starts when the elbow stops (readings steady for STILL_MS),
  // keeps running through tracking jitter, restarts if the arm creeps further
  // into the range, and stops if the arm clearly leaves the end.
  const holdAt = (now, dt, dir, v) => {
    const span = win.length ? now - win[0].t : 0;
    const vals = win.map(w => w.v);
    if (anchor === null) {
      const still = span >= STILL_MS * 0.8 && Math.max(...vals) - Math.min(...vals) <= STILL_RANGE_DEG;
      if (!still) return false;
      anchor = vals.reduce((x, y) => x + y, 0) / vals.length;
      heldMs = span;                                  // it stopped at the start of the window
      holdCued = true;
    } else if ((v - anchor) * dir > HOLD_CREEP_DEG) {
      anchor = v; heldMs = 0;                         // still moving toward the end
    } else if (Math.abs(v - anchor) > HOLD_LEAVE_DEG) {
      clearHold(); return false;                      // left the end
    } else {
      heldMs += dt;
    }
    if (heldMs > bestHeld) bestHeld = heldMs;
    return heldMs >= HOLD_MS;
  };

  return {
    tick(landmarks, _wlm = null, frame = null) {
      if (count >= TARGET_REPS) return count;
      examinedFrames++;
      const m = measureElbowFrame(landmarks, side, aspect, { bendSign, minVisibility: REP_VISIBILITY });
      if (!m.valid) { lostArmFrames++; return count; }
      if (m.flexionDeg >= BEND_REFERENCE_MIN_DEG && Math.abs(m.cross) > 1e-4) bendSign = Math.sign(m.cross);
      const pose = { angle: m.flexionDeg, shX: m.shoulderX, shY: m.shoulderY };
      if (!Number.isFinite(baseline)) {
        samples.push(pose);
        if (samples.length >= DETECTOR_BASELINE_FRAMES) {
          const spread = k => {
            const xs = samples.map(s => s[k]).sort((x, y) => x - y);
            return Math.min(xs[xs.length - 2] - xs[0], xs[xs.length - 1] - xs[1]);
          };
          if (spread('angle') <= DETECTOR_BASELINE_SPREAD_DEG
              && spread('shX') <= DETECTOR_BASELINE_SHOULDER_SPREAD && spread('shY') <= DETECTOR_BASELINE_SHOULDER_SPREAD) {
            baseline = median(samples.map(s => s.angle));
            baseShX = median(samples.map(s => s.shX));
            baseShY = median(samples.map(s => s.shY));
            samples = [];
          } else {
            samples.shift();
          }
        }
        return count;
      }
      // Stepping or turning (the shoulder moves a lot for several frames)
      // relearns the start, but only between reps: a jumpy shoulder point
      // during a 3-second hold must not throw the rep away (build 112).
      if (Math.abs(pose.shX - baseShX) > MAX_REP_SHOULDER_SHIFT || Math.abs(pose.shY - baseShY) > MAX_REP_SHOULDER_SHIFT) {
        if (state === 'idle' && ++shiftFrames >= SHOULDER_SHIFT_FRAMES) {
          postureResets++;
          relearn();
          return count;
        }
      } else shiftFrames = 0;
      const now = nowOf(frame);
      // Build 113: the saved-clip analysis primes the detector with the start
      // position (no timestamps, so the page clock: minutes) and then replays
      // the clip (timestamps from 0). The clock going backwards left stale
      // readings in the window, no hold was ever found, and the results
      // screen showed no measurements. A clock change starts the window over.
      if (lastT !== null && now < lastT) { win = []; lastT = null; }
      const dt = lastT === null ? 0 : Math.max(0, Math.min(MAX_TICK_GAP_MS, now - lastT));
      lastT = now;
      const excursion = pose.angle - baseline;
      ema = DETECTOR_SMOOTHING * excursion + (1 - DETECTOR_SMOOTHING) * ema;
      raw.push(excursion);
      if (raw.length > MEDIAN_FRAMES) raw.shift();
      const v = median(raw);
      win.push({ t: now, v });
      while (win.length > 2 && now - win[1].t >= STILL_MS) win.shift();

      if (state === 'idle') {
        if (ema >= DETECTOR_MIN_ADVANCE_DEG) {
          state = 'bend'; bendStarts++; activeFrames = 1; endPhase(); holdCued = false;
          activeStartT = Number.isFinite(frame?.t) ? frame.t : null;
          peak = frame; peakExcursion = excursion;
        }
        return count;
      }
      if (ema >= DETECTOR_MIN_ADVANCE_DEG) activeFrames++;
      const returnBand = Math.max(DETECTOR_RETURN_MIN_DEG, DETECTOR_RETURN_FRACTION * peakExcursion);

      if (state === 'bend') {
        if (excursion > peakExcursion) { peakExcursion = excursion; peak = frame; }
        const bendHeld = peakExcursion >= DETECTOR_MIN_PEAK_DEG && Math.max(bestHeld, zoneMs) >= SOFT_HOLD_MS;
        const toDown = () => { state = 'down'; endPhase(); holdCued = false; win = []; };
        const atTop = peakExcursion >= DETECTOR_MIN_PEAK_DEG && ema >= peakExcursion - TOP_BAND_DEG;
        if (atTop) zoneTick(dt, 1, v);
        if (!atTop) {
          // Held long enough, now on the way down: go on to the straight hold.
          if (bendHeld) { toDown(); return count; }
          if (ema <= returnBand) {
            // Came back down without holding the bend.
            if (peakExcursion >= DETECTOR_MIN_PEAK_DEG) shortHolds++;
            toIdle();
            return count;
          }
          clearHold(); return count;
        }
        if (holdAt(now, dt, 1, v) || zoneMs >= ZONE_HOLD_MS) {
          toDown();
          cues.push(CUE_STRAIGHTEN);
        }
        return count;
      }

      // state === 'down': straightening, then holding straight.
      if (ema > returnBand) {
        // Still on the way down from the bend: nothing to do yet.
        if (!reachedStraight || ema < DETECTOR_MIN_ADVANCE_DEG) { clearHold(); return count; }
        // Bending again. After a straight hold of at least SOFT_HOLD_MS the
        // rep counts now (the athlete counted 3 s and moved on). Otherwise
        // this is a new bend: start it over rather than lose the next rep.
        if (Math.max(bestHeld, zoneMs) < SOFT_HOLD_MS) {
          state = 'bend'; bendStarts++; activeFrames = 1; endPhase(); holdCued = false;
          activeStartT = Number.isFinite(frame?.t) ? frame.t : null;
          peak = frame; peakExcursion = excursion;
          return count;
        }
      } else { reachedStraight = true; zoneTick(dt, -1, v); }
      if (ema > returnBand || holdAt(now, dt, -1, v) || zoneMs >= ZONE_HOLD_MS) {
        if (activeFrames >= DETECTOR_MIN_ACTIVE_FRAMES && peakExcursion >= DETECTOR_MIN_PEAK_DEG) {
          count++;
          if (peak) completedReps.push({
            peakFrame: peak,
            returnFrame: frame,
            startT: activeStartT,
            durationMs: Number.isFinite(frame?.t) && activeStartT !== null ? frame.t - activeStartT : null,
            baselineFlexionDeg: round(baseline, 1),
            peakExcursionDeg: round(peakExcursion, 1),
          });
        }
        toIdle(); win = [];
      }
      return count;
    },
    /** One cue for the runner, or null. 'chime:*' cues are sounds, not speech. */
    takeCue() { return cues.length ? cues.shift() : null; },
    /** On-screen line while recording ('' = the test's usual line). */
    get liveStatus() {
      if (count >= TARGET_REPS) return '';
      if (anchor !== null) {
        const s = Math.max(1, Math.ceil((HOLD_MS - heldMs) / 1000));
        return state === 'bend' ? `Hold the bend… ${s}` : `Hold it straight… ${s}`;
      }
      if (state === 'bend') return 'Bend all the way, then hold still';
      if (state === 'down') return 'Straighten all the way, then hold still';
      return '';
    },
    get count() { return count; },
    get ready() { return Number.isFinite(baseline); },
    get completedReps() { return completedReps; },
    get baselineFlexionDeg() { return baseline; },
    get diagnostics() {
      return { examinedFrames, lostArmFrames, postureResets, bendStarts, shortHolds, awaitingReturn: state !== 'idle' };
    },
    reset() {
      relearn(); count = 0; completedReps.length = 0; bendSign = 0; cues = [];
      examinedFrames = 0; lostArmFrames = 0; postureResets = 0; bendStarts = 0; shortHolds = 0;
    },
  };
}

// Zero-phase smoothing. The ends are padded with their own value so a
// window that stops right after the arm arrives (the last rep: the runner
// stops recording on the count) is not dragged back toward the motion.
const EDGE_PAD = 6;
function smoothForwardBackward(values, alpha = PEAK_SMOOTHING) {
  if (values.length < 3) return [...values];
  const padded = [...Array(EDGE_PAD).fill(values[0]), ...values, ...Array(EDGE_PAD).fill(values[values.length - 1])];
  const fwd = []; let e = null;
  for (const v of padded) { e = e === null ? v : alpha * v + (1 - alpha) * e; fwd.push(e); }
  const out = new Array(padded.length); e = null;
  for (let i = fwd.length - 1; i >= 0; i--) { e = e === null ? fwd[i] : alpha * fwd[i] + (1 - alpha) * e; out[i] = e; }
  return out.slice(EDGE_PAD, EDGE_PAD + values.length);
}

function runRepTracker(frames, side, aspect, primeFrames = []) {
  const tracker = createRepDetector({ side, videoAspect: aspect });
  for (const lm of Array.isArray(primeFrames) ? primeFrames : []) if (lm?.length >= 33) tracker.tick(lm);
  for (const f of Array.isArray(frames) ? frames : []) if (f?.lm?.length >= 33) tracker.tick(f.lm, f.wlm, f);
  return tracker;
}

/** Evidence-only frame counts for the results screen. */
export function summarizeCaptureFrameQuality(frames, { side, videoAspect = 1 } = {}) {
  const samples = Array.isArray(frames) ? frames : [];
  if (!validSide(side)) return { sampledFrames: samples.length, validFrames: 0, rejectedReasons: {}, mostCommonRejection: null };
  const aspect = aspectOf(videoAspect);
  const rejectedReasons = {};
  let validFrames = 0;
  for (const f of samples) {
    const m = f?.lm ? measureElbowFrame(f.lm, side, aspect) : { valid: false, reason: 'no_landmarks' };
    if (m.valid) validFrames++;
    else rejectedReasons[m.reason] = (rejectedReasons[m.reason] || 0) + 1;
  }
  const sorted = Object.entries(rejectedReasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { sampledFrames: samples.length, validFrames, rejectedReasons, mostCommonRejection: sorted[0]?.[0] || null };
}

/**
 * Held end range in a window: dir +1 = most bent, -1 = most straight.
 * Spike rejection against a forward-backward smoothed path, then the median
 * of clean frames within a few degrees of the extreme, close to it in time.
 */
function measureEnd(frames, t0, t1, side, aspect, bendSign, dir) {
  const c = (Array.isArray(frames) ? frames : [])
    .filter(f => f?.lm?.length >= 33 && Number.isFinite(f.t) && f.t >= t0 && f.t <= t1)
    .sort((a, b) => a.t - b.t)
    .map(f => ({ t: f.t, m: measureElbowFrame(f.lm, side, aspect, { bendSign, minVisibility: REP_VISIBILITY }) }))
    .filter(s => s.m.valid);
  if (c.length < 3) return null;
  const raw = c.map(s => s.m.flexionDeg * dir);
  const sm = smoothForwardBackward(raw);
  const st = c.map((s, i) => ({ ...s, a: raw[i], s: sm[i], spike: Math.abs(raw[i] - sm[i]) > SPIKE_DEG }));
  const pool = st.some(s => !s.spike) ? st.filter(s => !s.spike) : st;
  let pk = pool[0];
  for (const s of pool) if (s.s > pk.s) pk = s;
  const near = pool.filter(s => Math.abs(s.t - pk.t) <= PEAK_WINDOW_MS && s.s >= pk.s - PEAK_BAND_DEG);
  const use = near.length ? near : [pk];
  return {
    angle: median(use.map(s => s.a)) * dir,
    upperArmFromVerticalDeg: median(use.map(s => s.m.upperArmFromVerticalDeg)),
    upperArmMoved: use.filter(s => s.m.upperArmFromVerticalDeg > UPPER_ARM_MAX_FROM_VERTICAL_DEG).length >= Math.min(FLAG_FRAMES, use.length),
    t: pk.t,
  };
}

function insufficientResult({ side, attemptedRepCount, reason, notes, repCount = 0, usableRepCount = 0, peakFrames = [] }) {
  return {
    status: 'insufficient_evidence', side, measurement: null,
    repCount, measurableRepCount: usableRepCount, attemptedRepCount,
    compensations: [], metrics: {}, peakFrames, repResults: [], notes,
    evidenceQuality: {
      status: 'insufficient_evidence', usableRepCount, attemptedRepCount, reasons: [reason],
      limitations: ['Camera yaw (not filming square to the side) changes a 2D elbow angle.'],
    },
    elbow: { status: 'insufficient_evidence', side, reason, measurement: null,
      evidence: { side, attemptedRepCount, detectedRepCount: repCount } },
  };
}

/** Analyze three bend-and-straighten reps filmed from the side. */
export function analyzeView(frames, view, opts = {}) {
  const side = opts.side;
  const attemptedRepCount = Number.isFinite(opts.attemptedRepCount) ? opts.attemptedRepCount : TARGET_REPS;
  if (view !== 'side' || !validSide(side)) {
    return insufficientResult({
      side, attemptedRepCount, reason: view !== 'side' ? 'side_view_required' : 'invalid_side',
      notes: view !== 'side' ? 'The elbow test requires a side view.' : 'Choose a left or right arm.',
    });
  }
  const aspect = aspectOf(opts.videoAspect);
  const completed = runRepTracker(frames, side, aspect, opts.primeFrames).completedReps;
  const peakFrames = completed.map(r => r.peakFrame);
  const bendSign = learnBendSign(frames, side, aspect);

  let prevT = -Infinity;
  const reps = completed.map((rep, index) => {
    const at = rep.peakFrame?.t;
    if (!Number.isFinite(rep.durationMs) || rep.durationMs < MIN_REP_DURATION_MS
        || !Number.isFinite(at) || at - prevT < MIN_REP_GAP_MS) return null;
    const flex = measureEnd(frames, at - PEAK_WINDOW_MS, at + PEAK_WINDOW_MS, side, aspect, bendSign, 1);
    // Straightening: from the bend to a little after the count (the held
    // straight position), never into the next rep.
    const nextStart = completed[index + 1]?.startT;
    const countT = Number.isFinite(rep.returnFrame?.t) ? rep.returnFrame.t : at + 4000;
    const endT = Math.min(countT + STRAIGHT_TAIL_MS, Number.isFinite(nextStart) ? nextStart : Infinity);
    const ext = measureEnd(frames, at, endT, side, aspect, bendSign, -1);
    if (!flex || !ext) return null;
    prevT = at;
    return {
      index,
      flexionDeg: round(flex.angle, 1),
      extensionDeg: round(ext.angle, 1),
      upperArmMoved: flex.upperArmMoved,
      upperArmFromVerticalDeg: round(flex.upperArmFromVerticalDeg, 1),
      startFlexionDeg: rep.baselineFlexionDeg ?? null,
      peakTimeMs: at, straightTimeMs: ext.t,
    };
  }).filter(Boolean);

  if (reps.length < MIN_ASSESSABLE_REPS) {
    return insufficientResult({
      side, attemptedRepCount, reason: 'not_enough_valid_peak_measurements',
      notes: `${peakFrames.length} complete reps detected, but only ${reps.length} had a clear shoulder, elbow and wrist at both ends. Keep your whole arm in view and redo this side.`,
      repCount: peakFrames.length, usableRepCount: reps.length, peakFrames,
    });
  }

  const flexions = reps.map(r => r.flexionDeg);
  const extensions = reps.map(r => r.extensionDeg);
  const upperArmMovedRepCount = reps.filter(r => r.upperArmMoved).length;
  const measurement = {
    flexionDeg: round(median(flexions), 1),
    extensionDeg: round(median(extensions), 1),
    arcDeg: round(median(flexions) - median(extensions), 1),
    bestFlexionDeg: round(Math.max(...flexions), 1),
    bestExtensionDeg: round(Math.min(...extensions), 1),
    repFlexionDeg: flexions,
    repExtensionDeg: extensions,
    flexionSpreadDeg: round(Math.max(...flexions) - Math.min(...flexions), 1),
    extensionSpreadDeg: round(Math.max(...extensions) - Math.min(...extensions), 1),
    unit: 'degrees',
    method: 'three_rep_2d_standing_elbow_flexion_extension',
    interpretation: 'Camera estimate. Flexion = how far the elbow bends (0° = straight). Extension = how far short of straight it stops (negative = past straight).',
    geometryVersion: 1,
  };
  const evidence = {
    side, videoAspect: aspect, attemptedRepCount,
    detectedRepCount: peakFrames.length, usableRepCount: reps.length,
    upperArmMovedRepCount, upperArmToleranceDeg: UPPER_ARM_MAX_FROM_VERTICAL_DEG,
    bendDirectionKnown: bendSign !== 0,
    cameraOrientation: 'guided_side_view',
  };
  const flags = [upperArmMovedRepCount ? `Upper arm moved away from your side on ${upperArmMovedRepCount} rep(s)` : null].filter(Boolean);
  return {
    status: 'provisional_measurement', side, measurement,
    repCount: peakFrames.length, measurableRepCount: reps.length, attemptedRepCount,
    compensations: [],
    metrics: {
      flexionDeg: measurement.flexionDeg,
      extensionDeg: measurement.extensionDeg,
      arcDeg: measurement.arcDeg,
      repFlexionDeg: flexions,
      repExtensionDeg: extensions,
    },
    peakFrames,
    repResults: reps.map(r => ({ compensations: [], metrics: { flexionDeg: r.flexionDeg, extensionDeg: r.extensionDeg } })),
    notes: `${peakFrames.length} complete reps detected; ${reps.length} measured.${flags.length ? ` ${flags.join('; ')}: angle shown, check the replay.` : ''}`,
    evidenceQuality: {
      status: 'assessable', usableRepCount: reps.length, attemptedRepCount,
      usableIndices: reps.map(r => r.index), reasons: [],
      limitations: [
        'MediaPipe landmarks are model estimates, not anatomical markers.',
        'Elbow angles are 2D projections; filming off-square distorts them.',
      ],
      elbowEvidence: evidence,
    },
    elbow: { status: 'provisional_measurement', side, measurement, evidence },
  };
}

export function findRepPeaks(frames, opts = {}) {
  if (!validSide(opts.side)) return [];
  return runRepTracker(frames, opts.side, aspectOf(opts.videoAspect), opts.primeFrames).completedReps.map(r => r.peakFrame);
}

/** Bilateral, descriptive result; never a movement score. */
export function consolidateViews(viewResults) {
  const flat = (Array.isArray(viewResults) ? viewResults.flat(Infinity) : []).filter(Boolean);
  const captureFor = side => {
    const matches = flat.filter(r => r.side === side && r.elbow);
    return matches.find(r => r.elbow.status === 'provisional_measurement')?.elbow || matches[0]?.elbow || null;
  };
  const left = captureFor('left');
  const right = captureFor('right');
  const summary = summarizeElbowRomSides(left, right);
  const validSides = [left, right].filter(r => r?.status === 'provisional_measurement').length;
  const complete = summary.status === 'provisional_bilateral';
  const reasons = complete ? [] : [
    left?.reason || (!left ? 'left_capture_missing' : null),
    right?.reason || (!right ? 'right_capture_missing' : null),
  ].filter(Boolean);
  return {
    ...summary,
    differenceReportable: complete,
    metrics: complete ? {
      leftFlexionDeg: left.measurement.flexionDeg,
      rightFlexionDeg: right.measurement.flexionDeg,
      leftExtensionDeg: left.measurement.extensionDeg,
      rightExtensionDeg: right.measurement.extensionDeg,
      flexionDifferenceDeg: summary.flexionDifferenceDeg,
      extensionDifferenceDeg: summary.extensionDifferenceDeg,
    } : {},
    compensations: [],
    assessableViewCount: validSides,
    requiredViewCount: 2,
    insufficientViewCount: 2 - validSides,
    reasons,
    evidenceQuality: {
      status: complete ? 'assessable' : 'insufficient_evidence',
      assessableViewCount: validSides, requiredViewCount: 2, insufficientViewCount: 2 - validSides, reasons,
      limitations: ['Both arms need the same camera placement and setup.'],
    },
  };
}

export { otherSide };
