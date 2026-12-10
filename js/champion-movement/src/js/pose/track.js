// Landmark track helpers shared by the capture runners and the replays.

/**
 * Thin a per-frame landmark track to ~targetFps, rounding coordinates to
 * 3 decimals. Frames without a full 33-point set are dropped. Used before a
 * track is persisted (IndexedDB) or handed to a replay.
 */
export function downsampleTrack(frames, targetFps = 12, { keepWorld = false } = {}) {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  const minDt = 1000 / targetFps;
  const out = [];
  let lastT = -Infinity;
  for (const f of frames) {
    if (!f.lm || f.lm.length < 33) continue;
    if (f.t - lastT < minDt) continue;
    lastT = f.t;
    const frame = {
      t: Math.round(f.t),
      lm: f.lm.map(p => ({
        x: round3(p.x), y: round3(p.y), z: round3(p.z ?? 0),
      })),
    };
    if (keepWorld && Array.isArray(f.wlm) && f.wlm.length >= 33) {
      frame.wlm = f.wlm.map(p => ({ x: round3(p.x), y: round3(p.y), z: round3(p.z ?? 0) }));
    }
    out.push(frame);
  }
  return out;
}

function round3(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}
