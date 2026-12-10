/**
 * Pace synchronous live-video inference without losing the newest camera frame.
 *
 * MediaPipe's live APIs block the browser's main thread even with the GPU
 * delegate. Processing every display refresh can therefore prevent a phone's
 * <video> element from repainting. Call `markCompleted` after inference so the
 * quiet interval starts after that blocking work has finished.
 */
export function createVideoInferenceGate(minIntervalMs = 0) {
  const interval = Number.isFinite(minIntervalMs) && minIntervalMs > 0
    ? minIntervalMs
    : 0;
  let lastVideoTime = null;
  let lastCompletedAt = -Infinity;

  return {
    shouldProcess(videoTime, now) {
      if (!Number.isFinite(videoTime) || !Number.isFinite(now)) return false;
      if (lastVideoTime !== null && videoTime === lastVideoTime) return false;
      return now - lastCompletedAt >= interval;
    },

    markCompleted(videoTime, now) {
      if (Number.isFinite(videoTime)) lastVideoTime = videoTime;
      if (Number.isFinite(now)) lastCompletedAt = now;
    },

    reset() {
      lastVideoTime = null;
      lastCompletedAt = -Infinity;
    },
  };
}
