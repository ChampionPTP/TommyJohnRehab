// Keeps the capture camera alive.
//
// On some iPhones the camera picture inside the app stops on one frame when a
// spoken cue starts (Nov 12–13, 2026, issue #59): WebKit pauses the <video>
// showing the camera, or stops delivering frames altogether. The pose detector
// keeps running on the stale frame, so the test sits on "Position body fully
// in frame" forever.
//
// This watchdog never touches a healthy capture. It only acts when the picture
// has stopped:
//   1. the <video> got paused        → play it again (nothing else changes)
//   2. no new camera frame for 2.5 s → ask the runner to restart the camera
//   3. second restart in one capture → turn the audio cues off, but only if
//      the phone's own voice spoke during this capture. That voice is the one
//      thing known to knock the camera over (see js/speech.js); the recorded
//      clips do not. The runner shows the switch on its Audio button.
//
// A frozen PAGE is not a frozen CAMERA. When the app itself is busy for a few
// seconds (loading the pose model, saving, a wearable sync), no frame
// callbacks run either, so the picture looked "stalled" the moment the page
// woke up. Before Nov 24, 2026 that restarted a healthy camera, and two such
// pauses in one test switched the cues off without a word (#108 was one case
// of it). The watchdog now notices its own timer running late and gives the
// camera a fresh 2.5 s instead.
//
// It stops by itself once the <video> leaves the page.

import { isAudioEnabled, setAudioEnabled, noteCameraEvent, phoneVoiceCount } from './speech.js';

export const STALL_MS = 2500;
export const MAX_RESTARTS = 3;
export const AUTO_MUTE_AT_RESTART = 2;
export const TICK_MS = 500;
// The timer runs every 500 ms. A gap this long between two runs means the
// page itself was frozen, so "no new frame" says nothing about the camera.
export const PAGE_STALL_MS = 1500;

/** Was the page itself frozen since the watchdog last looked? */
export function pageWasStalled(tickGap) {
  return Number.isFinite(tickGap) && tickGap >= PAGE_STALL_MS;
}

/**
 * Pure decision: what should the watchdog do right now?
 * @returns {'none'|'restart'}
 */
export function stallDecision({ now, lastFrameAt, live, hidden, restarting, restarts }) {
  if (!live || hidden || restarting) return 'none';
  if (restarts >= MAX_RESTARTS) return 'none';
  if (!Number.isFinite(lastFrameAt) || now - lastFrameAt < STALL_MS) return 'none';
  return 'restart';
}

/**
 * Should this restart also switch the cues off? Only when the phone's own
 * voice spoke during this capture: recorded clips never freeze the camera, so
 * muting them fixes nothing and only leaves the athlete without cues.
 */
export function shouldAutoMute(restarts, audioOn, phoneVoiceSpoke) {
  return !!audioOn && !!phoneVoiceSpoke && restarts >= AUTO_MUTE_AT_RESTART;
}

/**
 * @param {object} o
 * @param {HTMLVideoElement} o.videoEl
 * @param {() => boolean} o.isLive   true while the runner expects a moving picture
 * @param {() => Promise<void>} o.restart  reopen the camera (same lens)
 * @param {() => void} [o.onAutoMute]  cues were switched off — refresh the Audio button
 */
export function watchCameraFeed({ videoEl, isLive, restart, onAutoMute }) {
  const stats = { resumes: 0, restarts: 0, pageStalls: 0, autoMuted: false };
  let lastFrameAt = NaN;      // NaN until the first frame of this stream
  let lastVT = -1;
  let restarting = false;
  let stopped = false;
  let lastTickAt = NaN;
  const phoneVoiceAtStart = phoneVoiceCount();
  const useRvfc = typeof videoEl.requestVideoFrameCallback === 'function';
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const onFrame = () => {
    if (stopped) return;
    lastFrameAt = clock();
    try { videoEl.requestVideoFrameCallback(onFrame); } catch { /* ignore */ }
  };
  if (useRvfc) { try { videoEl.requestVideoFrameCallback(onFrame); } catch { /* ignore */ } }

  // "Live" also means the camera view is actually drawn on the page: a hidden
  // <video> presents no frames, and that is not a stall.
  const live = () => {
    try { return !!videoEl.srcObject && videoEl.getClientRects().length > 0 && !!isLive(); } catch { return false; }
  };

  // 1. A paused camera picture: play it again.
  const onPause = () => {
    if (stopped || !live()) return;
    stats.resumes++;
    noteCameraEvent('resume');
    try { const p = videoEl.play(); if (p?.catch) p.catch(() => {}); } catch { /* ignore */ }
  };
  videoEl.addEventListener('pause', onPause);
  // A new stream starts a new clock.
  const onLoaded = () => { lastFrameAt = NaN; lastVT = -1; };
  videoEl.addEventListener('loadedmetadata', onLoaded);

  const tick = async () => {
    if (stopped) return;
    if (!videoEl.isConnected) { stop(); return; }
    const now = clock();
    const tickGap = now - lastTickAt;
    lastTickAt = now;
    // The page was frozen, not the camera: start the camera's clock again.
    if (pageWasStalled(tickGap) && Number.isFinite(lastFrameAt)) { lastFrameAt = now; stats.pageStalls++; }
    if (!useRvfc) {
      const vt = videoEl.currentTime || 0;
      if (vt !== lastVT) { lastVT = vt; if (vt > 0) lastFrameAt = now; }
    }
    if (live() && videoEl.paused) onPause();
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (hidden || !live()) { lastFrameAt = NaN; return; }   // back from the background, a camera switch, a hidden view: start fresh
    if (stallDecision({ now, lastFrameAt, live: live(), hidden, restarting, restarts: stats.restarts }) !== 'restart') return;
    restarting = true;
    stats.restarts++;
    noteCameraEvent('restart');
    if (shouldAutoMute(stats.restarts, isAudioEnabled(), phoneVoiceCount() > phoneVoiceAtStart)) {
      setAudioEnabled(false);
      stats.autoMuted = true;
      noteCameraEvent('automute');
      try { onAutoMute?.(); } catch { /* ignore */ }
    }
    try { await restart(); } catch { /* the runner reports its own errors */ }
    lastFrameAt = NaN; lastVT = -1;
    restarting = false;
  };
  const timer = setInterval(tick, TICK_MS);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    try { videoEl.removeEventListener('pause', onPause); videoEl.removeEventListener('loadedmetadata', onLoaded); } catch { /* ignore */ }
  }
  return { stop, stats };
}
