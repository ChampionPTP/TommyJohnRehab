// Seeking a <video> while the athlete drags the replay scrubber.
//
// Anthony, Dec 5 2026: "when i scrub the replay video, the skeleton moves
// through the reps, but the actual video footage of myself doesnt move. this
// is for all movements."
//
// Two things stop the picture following the scrubber on an iPhone:
//
//  1. Dragging fires many "go to this time" requests a second. Each new one
//     cancels the seek before it, so while the finger keeps moving no seek
//     ever finishes and no new frame is ever shown. makeSeekQueue lets one
//     seek finish, then goes to the LATEST place asked for, skipping the ones
//     in between. The picture then follows the finger as fast as the phone
//     can show frames.
//
//  2. iOS does not paint a frame it has seeked to until the video has played
//     at least once. primeForSeeking plays the (muted) clip for an instant
//     and pauses it, before the athlete touches anything.

// video: an HTMLVideoElement (or anything with currentTime + 'seeked' events).
// onShown(sec): called each time the video has arrived at a requested time.
export function makeSeekQueue(video, { onShown = () => {}, stuckMs = 700, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let wanted = null;        // latest time asked for and not yet started
  let inFlight = null;      // time the video is travelling to now
  let timer = null;
  let dead = false;
  let waiting = [];         // callers of settled(), until the video has arrived

  function start() {
    if (dead || inFlight !== null || wanted === null) return;
    const sec = wanted; wanted = null;
    // Already there: the browser fires no 'seeked' for a seek to the same time.
    if (Math.abs((video.currentTime || 0) - sec) < 0.001 && !video.seeking) { onShown(sec); start(); return; }
    inFlight = sec;
    try { video.currentTime = sec; } catch { inFlight = null; return; }
    // If the browser never reports back, do not hang: carry on with whatever
    // was asked for since.
    timer = setTimer(arrived, stuckMs);
  }
  function arrived() {
    if (dead || inFlight === null) return;
    clearTimer(timer); timer = null;
    const sec = inFlight; inFlight = null;
    onShown(sec);
    start();
    if (inFlight === null && wanted === null && waiting.length) {
      const run = waiting; waiting = [];
      for (const fn of run) { try { fn(); } catch { /* one caller must not stop the next */ } }
    }
  }
  video.addEventListener('seeked', arrived);

  return {
    // Go to `sec`. Safe to call on every scrubber movement.
    request(sec) { if (!dead && Number.isFinite(sec)) { wanted = Math.max(0, sec); start(); } },
    // Drop anything not started yet (the athlete pressed play).
    clear() { wanted = null; },
    get busy() { return inFlight !== null; },
    // Run `fn` once the video is where it was last sent: now if nothing is on
    // its way, otherwise when the seek in the air has landed (or been given up
    // on). Play is started through this, because on an iPhone a video told to
    // play while it is still travelling to a new time can keep its old picture
    // on screen while its clock runs.
    settled(fn) {
      if (dead) return;
      if (inFlight === null && wanted === null) { fn(); return; }
      waiting.push(fn);
    },
    destroy() {
      dead = true; wanted = null; inFlight = null; waiting = [];
      if (timer) clearTimer(timer);
      video.removeEventListener('seeked', arrived);
    },
  };
}

// Play the muted clip for an instant so iOS will paint seeked frames. Never
// throws and never waits longer than `maxMs`.
export async function primeForSeeking(video, { maxMs = 800 } = {}) {
  try {
    video.muted = true;
    const started = video.play();
    if (started && typeof started.then === 'function') {
      await Promise.race([started.catch(() => {}), new Promise(r => setTimeout(r, maxMs))]);
    }
  } catch { /* autoplay refused: scrubbing still works once play is pressed */ }
  try { video.pause(); } catch { /* ignore */ }
}
