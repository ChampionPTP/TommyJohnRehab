// Clean a recorded landmark track for the REPLAY drawing.
//
// Live, each frame is drawn the moment it is found, so a bad frame shows as a
// jump. On the replay the whole recording is in hand, so each joint's path
// can be repaired using the frames before AND after it:
//   1. frames where a joint was not really found (low visibility) or sits far
//      from its neighbours in time (a one- or two-frame leap) are thrown out;
//   2. the hole is filled by a straight line between the good frames on
//      either side;
//   3. the path is lightly averaged over time, centred on each frame, which
//      removes shimmer without making the skeleton lag behind the video.
//
// DRAWING ONLY (Anthony, Dec 4, 2026, squat trial). The stored track is not
// changed, and the analyzers and scores never see this copy.

const conf = p => (p ? (p.visibility ?? p.v ?? 1) : 0);

const median = arr => {
  const s = arr.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
};

// frames: [{ t (ms), lm: [{x, y, z?, visibility?}] }]. Returns new frames with
// the same times. On each joint, x / y are the repaired path and `visibility`
// says whether to draw it: 1 for a repaired path, 0 for a joint the camera
// hardly ever found during that stretch (usually the limb facing away). Such
// a joint has no real path to repair, so it is left off the drawing instead
// of being shown jumping.
export function cleanTrackForDisplay(frames, {
  minVisibility = 0.3,   // below this the joint was guessed, not found
  leap = 0.05,           // further than this from its neighbours' median = a jump
  sigmaMs = 70,          // width of the time average
  gapMs = 400,           // a longer gap is a pause in recording: never bridged
  minFoundShare = 0.5,   // found in fewer frames than this share = not drawn
} = {}) {
  if (!Array.isArray(frames) || frames.length < 3) return frames;
  const out = frames.map(f => ({ ...f, lm: f.lm.map(p => ({ ...p })) }));

  // Split at pauses so nothing is filled or averaged across one.
  const segments = [];
  let start = 0;
  for (let i = 1; i <= frames.length; i++) {
    if (i === frames.length || frames[i].t - frames[i - 1].t > gapMs) {
      segments.push([start, i - 1]);
      start = i;
    }
  }

  const nLm = Math.min(...frames.map(f => f.lm.length));
  for (const [a, b] of segments) {
    const n = b - a + 1;
    if (n < 3) continue;
    const ts = [];
    for (let i = a; i <= b; i++) ts.push(frames[i].t);

    for (let j = 0; j < nLm; j++) {
      const xs = new Array(n), ys = new Array(n), good = new Array(n);
      for (let k = 0; k < n; k++) {
        const p = frames[a + k].lm[j];
        xs[k] = p.x; ys[k] = p.y;
        good[k] = Number.isFinite(p.x) && Number.isFinite(p.y) && conf(p) >= minVisibility;
      }
      // A joint that was hardly ever found (the far ankle from the side) has
      // no path to repair: mark it not to be drawn.
      const goodCount = good.filter(Boolean).length;
      if (goodCount < Math.max(3, n * minFoundShare)) {
        for (let k = 0; k < n; k++) out[a + k].lm[j].visibility = 0;
        continue;
      }

      // 1. Throw out leaps: compare with the median of the good frames nearby.
      const keep = good.slice();
      for (let k = 0; k < n; k++) {
        if (!good[k]) continue;
        const nx = [], ny = [];
        for (let m = Math.max(0, k - 2); m <= Math.min(n - 1, k + 2); m++) {
          if (good[m]) { nx.push(xs[m]); ny.push(ys[m]); }
        }
        if (nx.length >= 3 && Math.hypot(xs[k] - median(nx), ys[k] - median(ny)) > leap) keep[k] = false;
      }

      // 2. Fill holes between good frames (hold the nearest at the ends).
      const fx = xs.slice(), fy = ys.slice();
      let last = -1;
      for (let k = 0; k < n; k++) {
        if (!keep[k]) continue;
        if (last === -1) { for (let m = 0; m < k; m++) { fx[m] = xs[k]; fy[m] = ys[k]; } }
        else if (k - last > 1) {
          const span = ts[k] - ts[last] || 1;
          for (let m = last + 1; m < k; m++) {
            const r = (ts[m] - ts[last]) / span;
            fx[m] = xs[last] + r * (xs[k] - xs[last]);
            fy[m] = ys[last] + r * (ys[k] - ys[last]);
          }
        }
        last = k;
      }
      if (last === -1) {
        for (let k = 0; k < n; k++) out[a + k].lm[j].visibility = 0;
        continue;
      }
      for (let m = last + 1; m < n; m++) { fx[m] = xs[last]; fy[m] = ys[last]; }

      // 3. Centred time average (weights fall off with distance in time).
      for (let k = 0; k < n; k++) {
        let sw = 0, sx = 0, sy = 0;
        for (let m = k; m >= 0 && ts[k] - ts[m] <= 3 * sigmaMs; m--) {
          const wgt = Math.exp(-0.5 * ((ts[k] - ts[m]) / sigmaMs) ** 2);
          sw += wgt; sx += wgt * fx[m]; sy += wgt * fy[m];
        }
        for (let m = k + 1; m < n && ts[m] - ts[k] <= 3 * sigmaMs; m++) {
          const wgt = Math.exp(-0.5 * ((ts[m] - ts[k]) / sigmaMs) ** 2);
          sw += wgt; sx += wgt * fx[m]; sy += wgt * fy[m];
        }
        out[a + k].lm[j].x = sx / sw;
        out[a + k].lm[j].y = sy / sw;
        out[a + k].lm[j].visibility = 1;
      }
    }
  }
  return out;
}
