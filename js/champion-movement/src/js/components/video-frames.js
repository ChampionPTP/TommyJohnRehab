// Is the replay video really showing new pictures?
//
// A beta tester, Dec 7 2026 (build 178, iPhone 15 Pro): "When I press play
// only the stick figure moves, not the video." Anthony saw the same thing on
// one rep on Dec 5. On an iPhone a video can be "playing" by every measure
// the page has (not paused, its clock running) while the picture on screen
// stays frozen. The skeleton follows the video's clock, so it carries on over
// a still picture.
//
// The browser can tell the page each time a new frame of the video actually
// reaches the screen (requestVideoFrameCallback). makeFrameWatch counts those.
// If the clock has run on and no frame has arrived, the footage is frozen and
// the replay can do something about it (components/video-replay.js) instead
// of letting the skeleton run alone.
//
// It only ever speaks up on a phone where frames have been seen arriving at
// least once for this video, so a browser that never reports frames is left
// exactly as it was.

// video:    an HTMLVideoElement (or anything with currentTime and, where the
//           browser has it, requestVideoFrameCallback).
// stallMs:  this long with no new frame …
// minClock: … while the video's clock moved on by at least this many seconds
//           = frozen. A paused or finished video's clock does not move, so it
//           is never called frozen.
export function makeFrameWatch(video, { now = () => performance.now(), stallMs = 700, minClock = 0.4 } = {}) {
  const can = typeof video?.requestVideoFrameCallback === 'function';
  let seen = 0;        // frames that have reached the screen, ever
  let lastAt = now();  // when the last one arrived (or when mark() was called)
  let lastClock = 0;   // the video's clock at that moment
  let handle = null;
  let dead = false;
  const clock = () => Number(video.currentTime) || 0;

  function onFrame() {
    if (dead) return;
    seen += 1; lastAt = now(); lastClock = clock();
    arm();
  }
  function arm() {
    if (!can || dead) return;
    try { handle = video.requestVideoFrameCallback(onFrame); } catch { handle = null; }
  }
  arm();

  return {
    /** True once this phone has been seen reporting frames for this video. */
    get trusted() { return can && seen > 0; },
    get frames() { return seen; },
    /** Start counting from now: call when play is pressed, resumed, or the video has been moved. */
    mark() { lastAt = now(); lastClock = clock(); },
    /** Ask again for frames: call after the video's source has been loaded again. */
    rearm() {
      try { if (handle != null) video.cancelVideoFrameCallback?.(handle); } catch { /* ignore */ }
      arm();
      this.mark();
    },
    /** The clock has run on but no new picture has arrived. */
    stalled() {
      if (!can || seen === 0 || dead) return false;
      return now() - lastAt > stallMs && clock() - lastClock > minClock;
    },
    destroy() {
      dead = true;
      try { if (handle != null) video.cancelVideoFrameCallback?.(handle); } catch { /* ignore */ }
    },
  };
}

/**
 * What to do about frozen footage, given how many times this run of the
 * replay has already been rescued.
 *   'reload'  first time: load the clip again and carry on from the same spot
 *   'stop'    it froze again: stop both and say so (never a skeleton running
 *             over a still picture)
 */
export function stallAction(rescues) {
  return rescues < 1 ? 'reload' : 'stop';
}
