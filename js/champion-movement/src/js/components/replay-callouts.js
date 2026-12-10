// Replay call-outs: the replay stops on each flagged rep and points at what
// was flagged, one thing at a time.
//
// Anthony, Dec 5 2026: "can we add a feature ... where the replay video stops
// and highlights the compensations that it is mentioning as opposed to the
// compensations being listed at the bottom of the video throughout the
// duration?"
//
// How it plays:
//   · Between reps nothing is listed; only the rep number shows.
//   · When playback reaches a rep's scored moment (its peak) and that rep was
//     flagged, the video pauses there. Each compensation is shown on its own
//     for CALLOUT_MS, with just its joints lit, then the video carries on.
//   · A clean rep does not pause: "Clean rep" shows briefly as it passes.
//   · Paused or scrubbing by hand: within NEAR_PEAK_MS of a rep's peak, all of
//     that rep's compensations show together; anywhere else, none.
//
// Pure timing rules only, so they can be tested without a browser.

export const CALLOUT_MS = 1800;      // time on screen for each compensation
export const CLEAN_MS = 1000;        // how long "Clean rep" shows as it passes
export const NEAR_PEAK_MS = 350;     // scrubbing: this close to a peak counts as on it

// The rep whose peak playback has just passed, going from prevT to curT
// (capture-clock ms), or null. Only forward movement counts.
export function peakCrossed(windows, prevT, curT) {
  if (!Array.isArray(windows) || !(curT > prevT)) return null;
  return windows.find(r => r.t > prevT && r.t <= curT) || null;
}

// During a pause on a flagged rep: which compensation is showing after
// `elapsedMs`, or { done: true } once every one has had its turn.
export function calloutStep(rep, elapsedMs) {
  const labels = rep?.compensations || [];
  const index = Math.floor(Math.max(0, elapsedMs) / CALLOUT_MS);
  if (index >= labels.length) return { done: true };
  return { done: false, index, count: labels.length, label: labels[index], into: (Math.max(0, elapsedMs) % CALLOUT_MS) / CALLOUT_MS };
}

// Paused or scrubbing: the rep whose peak the scrubber is resting on, or null.
export function repNearPeak(windows, tMs) {
  if (!Array.isArray(windows)) return null;
  let best = null;
  for (const r of windows) {
    const d = Math.abs(tMs - r.t);
    if (d <= NEAR_PEAK_MS && (!best || d < Math.abs(tMs - best.t))) best = r;
  }
  return best;
}

// How long the whole pause on a rep lasts.
export const holdMs = rep => (rep?.compensations?.length || 0) * CALLOUT_MS;

// One finding, not two, when both sides were flagged for the same thing:
// "X (Left)" + "X (Right)" → "X (Both Sides)". Anthony, Dec 5 2026: a knee
// bend deemed bilateral was still read out one side at a time. Everything
// else keeps its place and its wording.
export function mergeSidedLabels(labels) {
  const list = Array.isArray(labels) ? labels : [];
  const base = l => String(l).replace(/\s*\((Left|Right)\)\s*$/i, '');
  const sideOf = l => (/\(Left\)\s*$/i.test(l) ? 'left' : /\(Right\)\s*$/i.test(l) ? 'right' : null);
  const out = [], done = new Set();
  for (const label of list) {
    const side = sideOf(label);
    if (!side) { out.push(label); continue; }
    const b = base(label);
    if (done.has(b)) continue;
    const other = list.some(l => l !== label && sideOf(l) && sideOf(l) !== side && base(l) === b);
    if (other) { out.push(`${b} (Both Sides)`); done.add(b); } else out.push(label);
  }
  return out;
}
