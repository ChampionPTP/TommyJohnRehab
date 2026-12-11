// Time-based prescriptions ("20s", "20s ea", "30–45s ea", "3 min") and the
// timer that runs them (Anthony, Nov 29, 2026: "add a working timer to all
// exercises that are to be done on a time based routine, i.e. 2x20s pogo
// jumps").
//
// Pure logic only, so it can be tested: what counts as timed, and exactly
// when each phase and each sound happens. The card and the sounds themselves
// are in components/exercise-timer.js.

const UNIT = '(s|sec|secs|second|seconds|min|mins|minute|minutes)';
// "30s hard / 60s easy": a hard effort and an easy one, back and forth.
const INTERVAL = new RegExp(`^\\s*(\\d+)\\s*${UNIT}\\s*(?:hard|on|work)\\s*/\\s*(\\d+)\\s*${UNIT}\\s*(?:easy|off|rest)\\b`, 'i');
const TIMED = new RegExp(`^\\s*(\\d+)(?:\\s*[–—-]\\s*(\\d+))?\\s*${UNIT}\\b(.*)$`, 'i');

/**
 * Reads a reps prescription. Returns null unless it is a time.
 *   "20s"        → { seconds: 20, perSide: false }
 *   "20s ea"     → { seconds: 20, perSide: true }   (also "20s/ea", "20s each side", "20s per side")
 *   "30–45s ea"  → { seconds: 45, low: 30, perSide: true }   a range runs to its top end
 *   "3 min"      → { seconds: 180, perSide: false }
 *   "10s ea angle" → { seconds: 10, perSide: false }  "each" of something other than a side: one run per tap
 *   "5 breaths", "8ea", "10yd" → null
 *   "30s hard / 60s easy" → { seconds: 30, perSide: false, interval: { work: 30, easy: 60 } }
 *                          (also "on / off" and "work / rest"): see intervalPlan()
 */
export function parseTimedReps(reps) {
  const iv = INTERVAL.exec(String(reps ?? ''));
  if (iv) {
    const secs = (n, unit) => parseInt(n, 10) * (/^m/i.test(unit) ? 60 : 1);
    const work = secs(iv[1], iv[2]), easy = secs(iv[3], iv[4]);
    if (work > 0 && easy > 0 && work <= 3600 && easy <= 3600) return { seconds: work, perSide: false, interval: { work, easy } };
  }
  const m = TIMED.exec(String(reps ?? ''));
  if (!m) return null;
  const per = /^m/i.test(m[3]) ? 60 : 1;
  const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : null;
  const seconds = (b != null && b > a ? b : a) * per;
  if (!(seconds > 0) || seconds > 3600) return null;
  const rest = m[4].trim().toLowerCase();
  const perSide = /^(\/\s*)?(ea|each)(\s+(side|leg|arm))?\.?$/.test(rest) || /^per\s+(side|leg|arm)\.?$/.test(rest);
  const out = { seconds, perSide };
  if (b != null && b > a) out.low = a * per;
  return out;
}

export const TIMER_READY_SEC = 3;    // get into position
// Change sides. Was 5; Mike (Program B feedback, Dec 4 2026): "in between
// switching sides, it only gives you five seconds to switch. Maybe we should
// bump that to 10?" Anthony, Dec 5: build it as 10.
export const TIMER_SWITCH_SEC = 10;
export const TIMER_WARN_SEC = 3;     // "almost done" beeps

/**
 * The whole run, in seconds from the tap on Start.
 *   phases: [{ kind: 'ready' | 'work' | 'switch', start, end, side? }]
 *   tones:  [{ at, kind: 'count' | 'go' | 'switch' | 'finish' }]
 *
 * As Anthony described it: a race-style 3, 2, 1 and a ding as the timer
 * starts; a 3, 2, 1 as it is about to end; a finishing chime. A per-side
 * exercise does that for one side, gives a short "switch sides" countdown,
 * and repeats, with the finishing chime only at the very end.
 */
export function timerPlan({ seconds, perSide = false }) {
  const phases = [], tones = [];
  let t = 0;
  const countIn = (kind, dur) => {
    phases.push({ kind, start: t, end: t + dur });
    for (let k = Math.min(3, dur); k >= 1; k--) tones.push({ at: t + dur - k, kind: 'count' });
    t += dur;
    tones.push({ at: t, kind: 'go' });
  };
  const work = (side, last) => {
    phases.push({ kind: 'work', start: t, end: t + seconds, ...(side ? { side } : {}) });
    // Only when there is room after the start ding for them to mean "almost done".
    if (seconds > TIMER_WARN_SEC + 1) for (let k = TIMER_WARN_SEC; k >= 1; k--) tones.push({ at: t + seconds - k, kind: 'count' });
    t += seconds;
    tones.push({ at: t, kind: last ? 'finish' : 'switch' });
  };
  countIn('ready', TIMER_READY_SEC);
  if (perSide) { work(1, false); countIn('switch', TIMER_SWITCH_SEC); work(2, true); }
  else work(null, true);
  return { phases, tones, total: t };
}

/**
 * A hard / easy interval block, run from one tap on Start (Mike, Dec 4 2026:
 * "can we have the Easy/Rest set countdown begin immediately after the working
 * set is finished? So a timer for both on and off, alternating").
 *
 *   rounds     how many rounds this run covers
 *   firstRound the number of its first round (5 when rounds 1-4 are already
 *              done), so a block stopped part-way picks up where it left off
 *
 * Get ready, then hard → easy → hard → easy … The last hard effort ends the
 * block with the finishing chime; there is no easy period after it (the
 * cool-down is next). Same sounds as the other timers: 3, 2, 1 before every
 * change, the ding when a hard effort starts, two quick beeps when it turns
 * easy.
 *   phases: [{ kind: 'ready' | 'work' | 'easy', start, end, round? }]
 */
// quiet (TJ app holds, Anthony Dec 11 2026): 3, 2, 1 before the first hold only;
// then just the start ding as each hold starts and the lower stop ding as it ends.
export function intervalPlan({ work, easy, rounds = 1, firstRound = 1, quiet = false }) {
  const phases = [], tones = [];
  let t = 0;
  const warn = (dur) => { if (!quiet && dur > TIMER_WARN_SEC + 1) for (let k = TIMER_WARN_SEC; k >= 1; k--) tones.push({ at: t + dur - k, kind: 'count' }); };
  phases.push({ kind: 'ready', start: 0, end: TIMER_READY_SEC });
  for (let k = TIMER_READY_SEC; k >= 1; k--) tones.push({ at: TIMER_READY_SEC - k, kind: 'count' });
  t = TIMER_READY_SEC;
  const n = Math.max(1, rounds);
  for (let i = 0; i < n; i++) {
    const round = firstRound + i, last = i === n - 1;
    tones.push({ at: t, kind: 'go' });
    phases.push({ kind: 'work', start: t, end: t + work, round });
    warn(work);
    t += work;
    if (last) { tones.push({ at: t, kind: quiet ? 'stop' : 'finish' }); break; }
    tones.push({ at: t, kind: quiet ? 'stop' : 'switch' });
    phases.push({ kind: 'easy', start: t, end: t + easy, round });
    warn(easy);
    t += easy;
  }
  return { phases, tones, total: t };
}

/** Rounds whose hard effort is finished, `elapsed` seconds into an interval run. */
export function intervalRoundsDone(plan, elapsed) {
  return plan.phases.filter(p => p.kind === 'work' && elapsed >= p.end).length;
}

/** Where a run is, `elapsed` seconds after Start. */
export function timerAt(plan, elapsed) {
  if (elapsed >= plan.total) return { done: true };
  const phase = plan.phases.find(p => elapsed >= p.start && elapsed < p.end) || plan.phases[0];
  const left = phase.end - elapsed;
  return { done: false, phase, left, shown: Math.max(1, Math.ceil(left - 1e-6)), fraction: 1 - left / (phase.end - phase.start) };
}
