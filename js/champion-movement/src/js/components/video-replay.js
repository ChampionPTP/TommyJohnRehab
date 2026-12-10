// Video replay — the athlete's own recording with the Champion tracking
// lines drawn over it and the analyzer's compensations shown as they happen.
//
// Replaces the 3D anatomical figure (Diwesh, Oct 14, 2026): the honest
// camera clip with landmarks on top is both more credible to the athlete
// and far simpler to keep working. The landmark track is the same one the
// analyzers scored, so what lights up red is exactly what was scored.
//
// Clips are recorded alongside pose detection (one per view, per side) and
// live in IndexedDB (video-store.js). Frame times on the landmark track are
// on the capture clock; each clip carries `offsetMs` — the capture-clock time
// at which the recorder actually started — so  videoTime = (t - offsetMs).
//
// mountVideoReplay(options)
//   container    — element to mount into.
//   hasSides     — true when the test was captured per anatomical side.
//   viewTracks   — without sides: { front?, side?, back? } of frame arrays
//                  ({ t, lm:[{x,y,z}] }); with sides: { left: {…}, right: {…} }.
//   clips        — same shape; each leaf { blob?|url?|key?, mime, offsetMs, mirrored }.
//   repCounts    — optional same shape (badge values).
//   peakFrames   — optional same shape (rep peak times in ms, drawn on scrubber).
//   repFindings  — optional same shape; each leaf [{ t, compensations: [label] }]
//                  — one entry per scored rep, in time order.
//   defaultSide / defaultView — initial tabs.
// Returns { destroy() }.

import { drawPose, makeHalfKneelFoot } from '../pose/draw.js';
import { getVideoBlob } from '../video-store.js';
import { prepareReplay, drawMeasuredLines } from '../pose/confidence-view.js';
import { makeSeekQueue, primeForSeeking } from './video-seek.js';
import { makeFrameWatch, stallAction } from './video-frames.js';
import { peakCrossed, calloutStep, repNearPeak, CLEAN_MS, mergeSidedLabels } from './replay-callouts.js';

const VIEW_LABEL = { front: 'Front', side: 'Side', back: 'Back' };
const SIDE_LABEL = { left: 'Left side', right: 'Right side' };
const BRAND_RED = '#dc2626';

// MediaPipe Pose landmark indices.
const LM = {
  nose: 0, lEar: 7, rEar: 8,
  lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16,
  lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28,
  lHeel: 29, rHeel: 30, lFt: 31, rFt: 32,
};
const BOTH = (l, r) => ({ left: l, right: r });
const JOINT_SETS = {
  knee:     BOTH([LM.lHip, LM.lKn, LM.lAn], [LM.rHip, LM.rKn, LM.rAn]),
  hip:      BOTH([LM.lHip], [LM.rHip]),
  shoulder: BOTH([LM.lSh], [LM.rSh]),
  elbow:    BOTH([LM.lSh, LM.lEl, LM.lWr], [LM.rSh, LM.rEl, LM.rWr]),
  arm:      BOTH([LM.lSh, LM.lEl, LM.lWr], [LM.rSh, LM.rEl, LM.rWr]),
  ankle:    BOTH([LM.lAn, LM.lHeel, LM.lFt], [LM.rAn, LM.rHeel, LM.rFt]),
  foot:     BOTH([LM.lAn, LM.lFt], [LM.rAn, LM.rFt]),
  trunk:    BOTH([LM.lSh, LM.lHip], [LM.rSh, LM.rHip]),
  depth:    BOTH([LM.lHip, LM.lKn], [LM.rHip, LM.rKn]),
  head:     BOTH([LM.nose, LM.lEar], [LM.nose, LM.rEar]),
  reach:    BOTH([LM.lWr, LM.lHip, LM.lAn], [LM.rWr, LM.rHip, LM.rAn]),
  trail:    BOTH([LM.lHip, LM.lKn], [LM.rHip, LM.rKn]),
};
// Label pattern → joint set. First match wins; order matters.
const JOINT_RULES = [
  [/knee/i, 'knee'],
  [/hip (drop|hike)|hips do not remain level/i, 'hip'],
  [/heel/i, 'ankle'],
  [/foot turns|pronation|supination/i, 'foot'],
  [/trail leg|rear hip/i, 'trail'],
  [/parallel depth|lunge depth|insufficient depth|poor depth|shift posteriorly|posterior/i, 'depth'],
  [/shrug|shoulder elevat/i, 'shoulder'],
  [/elbow/i, 'elbow'],
  [/arms widen|overhead reach/i, 'arm'],
  [/limited reach|cannot touch toes|plantarflexion/i, 'reach'],
  [/head/i, 'head'],
  [/trunk|torso|lateral|lumbar|spine|rib flare|anterior tilt|hips sag|hips pike|low back|hip dominant|rotation|separation|thoracic/i, 'trunk'],
];

/** Landmark indices to light up for one analyzer label. Exported for tests. */
export function jointsForCompensation(label) {
  const text = String(label || '');
  const side = /\(left\)/i.test(text) ? 'left' : /\(right\)/i.test(text) ? 'right' : null;
  const rule = JOINT_RULES.find(([re]) => re.test(text));
  const set = JOINT_SETS[rule ? rule[1] : 'trunk'];
  const idx = side ? set[side] : [...set.left, ...set.right];
  return Array.from(new Set(idx));
}

/**
 * Rep windows from peak times: each rep owns the span from the midpoint with
 * the previous peak to the midpoint with the next, clamped to the track.
 * Exported for tests.
 */
export function repWindows(findings, t0, t1) {
  const reps = (findings || []).filter(f => Number.isFinite(f?.t)).sort((a, b) => a.t - b.t);
  return reps.map((rep, i) => {
    const prev = reps[i - 1], next = reps[i + 1];
    const start = prev ? (prev.t + rep.t) / 2 : t0;
    const end   = next ? (rep.t + next.t) / 2 : t1;
    // Left + right of the same finding read as one (replay-callouts.js).
    return { index: i + 1, t: rep.t, start, end, compensations: mergeSidedLabels(rep.compensations || []) };
  });
}

/** Which of the athlete's sides is on the left and right of the picture.
 *  Only the front view gets labels; ['', ''] means show none. */
export function sideLabelsFor(view, mirrored) {
  if (view !== 'front') return ['', ''];
  return mirrored ? ['L', 'R'] : ['R', 'L'];
}

export function mountVideoReplay({
  container, hasSides = false, viewTracks = {}, clips = {},
  repCounts = {}, peakFrames = {}, repFindings = {},
  defaultSide, defaultView,
  halfKneelFoot = false,
  noArms = false,
  foldedTrunkViews = [],
  nearSideOnlyViews = [],
  confidenceTest = null,   // test id in the confidence-view trial, or null
}) {
  const pick = (obj, s) => hasSides ? (obj?.[s] || {}) : (obj || {});
  const hasTrack = (t, v) => Array.isArray(t?.[v]) && t[v].length > 1;
  const viewsFor = (s) => ['front', 'side', 'back'].filter(v => hasTrack(pick(viewTracks, s), v) && pick(clips, s)[v]);
  const sides = hasSides ? ['left', 'right'].filter(s => viewsFor(s).length) : ['_'];
  if (!sides.length) return null;

  let activeSide = (hasSides && defaultSide && sides.includes(defaultSide)) ? defaultSide : sides[0];
  const initialViews = viewsFor(activeSide);
  let activeView = (defaultView && initialViews.includes(defaultView)) ? defaultView : initialViews[0];

  // ── DOM ──────────────────────────────────────────────────────────────────
  container.innerHTML = '';
  container.classList.add('pose-replay', 'video-replay');

  const sideBtns = {};
  if (hasSides && sides.length > 1) {
    const sideTabs = mk('div', 'pose-replay-tabs side');
    for (const s of sides) {
      const b = mk('button', 'pose-replay-tab' + (s === activeSide ? ' active' : ''), SIDE_LABEL[s] || s);
      b.type = 'button';
      b.addEventListener('click', () => setSide(s));
      sideBtns[s] = b;
      sideTabs.appendChild(b);
    }
    container.appendChild(sideTabs);
  }

  const viewTabs = mk('div', 'pose-replay-tabs views');
  let viewBtns = {};
  function rebuildViewTabs() {
    viewTabs.innerHTML = '';
    viewBtns = {};
    for (const v of viewsFor(activeSide)) {
      const b = mk('button', 'pose-replay-tab' + (v === activeView ? ' active' : ''), VIEW_LABEL[v]);
      b.type = 'button';
      b.addEventListener('click', () => setView(v));
      viewBtns[v] = b;
      viewTabs.appendChild(b);
    }
  }
  rebuildViewTabs();
  container.appendChild(viewTabs);

  const stage = mk('div', 'pose-replay-stage video-replay-stage');
  const video = document.createElement('video');
  video.className = 'video-replay-video';
  video.playsInline = true; video.setAttribute('playsinline', '');
  video.muted = true; video.preload = 'auto';
  const canvas = mk('canvas', 'pose-replay-canvas video-replay-canvas');
  const repBadge = mk('div', 'pose-replay-rep-badge');
  const flagLayer = mk('div', 'video-replay-flags');
  const loading = mk('div', 'video-replay-loading', 'Loading replay…');
  // Left / right markers for the front view (Mike, Dec 1 2026: "my right
  // shoulder shows on the left"). The replay is shown as the camera saw it,
  // not as a mirror, so in a front view the athlete's right is on the left of
  // the picture. The badges always name the athlete's true sides.
  const sideBadge = (edge) => {
    const b = mk('div', 'video-replay-side');
    b.style.cssText = `position:absolute;top:50%;${edge}:8px;transform:translateY(-50%);width:34px;height:34px;border-radius:50%;`
      + 'display:none;align-items:center;justify-content:center;pointer-events:none;z-index:3;'
      + 'background:rgba(13,15,18,.8);border:1px solid rgba(255,255,255,.35);color:#fff;font:800 15px var(--font-display, sans-serif);';
    return b;
  };
  const sideBadgeL = sideBadge('left'), sideBadgeR = sideBadge('right');
  stage.append(video, canvas, repBadge, flagLayer, sideBadgeL, sideBadgeR, loading);
  container.appendChild(stage);

  const timeline = mk('div', 'pose-replay-timeline');
  const playBtn = mk('button', 'pose-replay-play'); playBtn.type = 'button';
  const scrubWrap = mk('div', 'pose-replay-scrub-wrap');
  const scrub = document.createElement('input');
  scrub.type = 'range'; scrub.min = '0'; scrub.max = '1000'; scrub.value = '0'; scrub.step = '1';
  scrub.className = 'pose-replay-scrub';
  const peakLayer = mk('div', 'pose-replay-peak-layer');
  scrubWrap.append(peakLayer, scrub);
  const timeEl = mk('div', 'pose-replay-time', '0.0s');
  timeline.append(playBtn, scrubWrap, timeEl);
  container.appendChild(timeline);
  container.appendChild(mk('div', 'pose-replay-hint', 'Pauses on each flagged rep · drag to scrub · ticks mark each rep'));

  // ── State ────────────────────────────────────────────────────────────────
  const ctx = canvas.getContext('2d');
  let track = [];        // frames for the active (side, view)
  let rawTrack = [], plan = null, planAspect = 0;   // confidence-view replay (pose/confidence-view.js)
  let windows = [];      // rep windows for the active (side, view)
  let t0 = 0, t1 = 1;    // track span, capture-clock ms
  let offsetMs = 0;      // capture-clock time at video 0
  let curT = 0;          // current capture-clock time
  let playing = false;
  let rafId = null;
  let objectUrl = null;
  let loadToken = 0;
  let destroyed = false;
  // Call-outs (components/replay-callouts.js).
  let hold = null;        // { rep, start } while paused on a flagged rep
  let cleanNote = null;   // { rep, until } while "Clean rep" shows in passing
  let lastT = 0;          // furthest point playback has reached this run
  // Frozen footage (components/video-frames.js).
  let starting = false;   // play pressed, waiting for the video to arrive where it was sent
  let rescuing = false;   // loading the clip again after it froze
  let rescues = 0;        // times this run has been rescued
  let lastTickAt = 0;     // when the play loop last ran

  const PLAY_ICON = '<div class="play-tri"></div>';
  const PAUSE_ICON = '<span></span><span></span>';
  const setPlayIcon = () => { playBtn.innerHTML = playing ? PAUSE_ICON : PLAY_ICON; };
  setPlayIcon();

  const toVideoSec = (t) => Math.max(0, (t - offsetMs) / 1000);
  const fromVideoSec = (s) => s * 1000 + offsetMs;

  playBtn.addEventListener('click', () => {
    if (!track.length) return;
    if (playing) { pause(); drawAt(curT); return; }
    seeks.clear();
    if (curT >= t1 - 40) seekTo(t0);
    playing = true; setPlayIcon();
    lastT = curT; hold = null; cleanNote = null;
    rescues = 0;
    if (loading.dataset.note) { loading.style.display = 'none'; delete loading.dataset.note; }
    // Play only once the video has arrived where it was sent (back to the
    // start, or wherever the scrubber left it). Told to play while still on
    // its way, an iPhone can keep the old picture up while the clock runs:
    // "only the stick figure moves, not the video" (beta tester, Dec 7 2026).
    starting = true;
    seeks.settled(() => {
      starting = false;
      if (!playing || destroyed) return;
      frames.mark();
      video.play().catch(() => { playing = false; setPlayIcon(); });
    });
    tick();
  });
  scrub.addEventListener('input', () => {
    if (playing) pause();
    seekTo(t0 + (Number(scrub.value) / 1000) * (t1 - t0));
  });
  video.addEventListener('ended', () => { if (playing) pause(); });
  // One seek at a time, always on to the latest place asked for, so the
  // picture follows the scrubber (components/video-seek.js).
  const seeks = makeSeekQueue(video, { onShown: () => { if (!playing) drawAt(curT); } });
  // Counts the pictures that really reach the screen, so frozen footage is noticed.
  const frames = makeFrameWatch(video);

  const ro = new ResizeObserver(() => { resizeCanvas(); drawAt(curT); });
  ro.observe(stage);

  function pause() {
    playing = false; setPlayIcon();
    starting = false;
    hold = null; cleanNote = null;
    video.pause();
    if (rafId) cancelAnimationFrame(rafId); rafId = null;
  }

  function seekTo(t) {
    curT = Math.min(t1, Math.max(t0, t));
    seeks.request(toVideoSec(curT));
    drawAt(curT);
  }

  function tick() {
    if (!playing || destroyed) return;
    // Paused on a flagged rep: show its compensations one at a time, then
    // carry on playing.
    if (hold) {
      const step = calloutStep(hold.rep, performance.now() - hold.start);
      if (step.done) {
        hold = null;
        video.play().catch(() => { pause(); drawAt(curT); });
        frames.mark();
      }
      drawAt(curT);
      rafId = requestAnimationFrame(tick);
      return;
    }
    // The footage and the skeleton must never part company. The skeleton is
    // placed from the video's own clock, so if the video has been told to
    // play but is not playing, say so by stopping both.
    // Play has been pressed and the video is still getting to its place, or
    // the clip is being loaded again: nothing moves until the footage does.
    if (starting || rescuing) { drawAt(curT); rafId = requestAnimationFrame(tick); return; }
    if (video.paused && !video.ended) { pause(); drawAt(curT); return; }
    // The clock is running but no new picture has reached the screen: the
    // footage is frozen. Do not let the skeleton run on alone.
    // (Scrolled out of sight, or the app was away: frames are not reported
    // then, so the count starts again instead.)
    const nowAt = performance.now();
    const away = nowAt - lastTickAt > 500 || !onScreen();
    lastTickAt = nowAt;
    if (away) frames.mark();
    else if (frames.stalled()) { rescue(); return; }
    curT = fromVideoSec(video.currentTime);
    if (curT >= t1) { curT = t1; pause(); drawAt(curT); return; }
    const crossed = peakCrossed(windows, lastT, curT);
    lastT = Math.max(lastT, curT);
    if (crossed && crossed.compensations.length) {
      // Stop right here: this tick is at most a frame or two past the scored
      // moment. The video is NOT moved back onto the exact peak. Doing that
      // (a seek while paused, then play) left the footage frozen on an iPhone
      // while its clock, and so the skeleton, ran on (Anthony, Dec 5 2026,
      // third rep). The skeleton is drawn for the frame the video is on.
      video.pause();
      hold = { rep: crossed, start: performance.now() };
    } else if (crossed) {
      cleanNote = { rep: crossed, until: performance.now() + CLEAN_MS };
    }
    drawAt(curT);
    rafId = requestAnimationFrame(tick);
  }

  function resizeCanvas() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  // Frame reports stop when the video is scrolled out of sight or the app is
  // in the background. That is not frozen footage.
  function onScreen() {
    try {
      if (document.visibilityState && document.visibilityState !== 'visible') return false;
      const r = stage.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      return r.bottom > 0 && r.top < vh && r.width > 0 && r.height > 0;
    } catch { return false; }
  }

  // The footage froze while its clock ran on. First time in a run: load the
  // clip again and carry on from the same spot. If it freezes again: stop
  // both and say so. The athlete is never shown a skeleton moving over a
  // still picture.
  async function rescue() {
    const token = loadToken;
    const at = video.currentTime;
    const step = stallAction(rescues);
    console.warn(`[video-replay] footage frozen at ${at.toFixed(2)}s (frames seen: ${frames.frames}) → ${step}`);
    if (step === 'stop') {
      pause(); drawAt(curT);
      loading.textContent = 'The video stopped playing. Tap play to try again.';
      loading.dataset.note = '1';
      loading.style.display = '';
      return;
    }
    rescues += 1;
    rescuing = true;
    rafId = requestAnimationFrame(tick);
    try {
      video.pause();
      video.load();
      await ready(video);
      if (token !== loadToken || destroyed || !playing) return;
      frames.rearm();
      // Play first, then move: a move made while the video is playing is
      // shown; a move made while paused, then play, is what froze it.
      await video.play();
      if (token !== loadToken || destroyed || !playing) return;
      video.currentTime = at;
      frames.mark();
    } catch (err) {
      console.warn('[video-replay] could not load the clip again:', err?.message || err);
      if (token === loadToken && !destroyed) {
        pause(); drawAt(curT);
        loading.textContent = 'The video stopped playing. Tap play to try again.';
        loading.dataset.note = '1';
        loading.style.display = '';
      }
    } finally {
      rescuing = false;
    }
  }

  async function loadActive() {
    const token = ++loadToken;
    pause();
    track = (pick(viewTracks, activeSide)[activeView] || []).filter(f => Array.isArray(f.lm) && f.lm.length >= 33);
    // Confidence-view tests: the plan (which frames are on the body, and the
    // repaired path) is worked out in drawAt, once the picture's shape is known.
    rawTrack = track; plan = null; planAspect = 0;
    const clip = pick(clips, activeSide)[activeView] || {};
    offsetMs = Number.isFinite(clip.offsetMs) ? clip.offsetMs : 0;
    t0 = track.length ? track[0].t : 0;
    t1 = track.length ? Math.max(t0 + 1, track[track.length - 1].t) : 1;
    windows = repWindows(pick(repFindings, activeSide)[activeView], t0, t1);
    curT = t0;
    scrub.value = '0';
    timeEl.textContent = '0.0s';
    flagLayer.innerHTML = '';
    // The replay is never flipped (Anthony, Dec 5 2026). The live view of a
    // front-camera test is a mirror, and the replay used to copy that, so an
    // athlete who stood with their LEFT side to the camera watched a replay
    // of what looked like their right side. The replay shows the recording
    // as the camera saw it: the side that faced the camera is the side seen.
    stage.classList.remove('mirrored');
    const [onLeft, onRight] = sideLabelsFor(activeView, false);
    sideBadgeL.textContent = onLeft; sideBadgeR.textContent = onRight;
    sideBadgeL.style.display = sideBadgeR.style.display = onLeft ? 'flex' : 'none';

    const reps = pick(repCounts, activeSide)[activeView];
    repBadge.textContent = Number.isFinite(reps) ? `${reps} rep${reps === 1 ? '' : 's'}` : '';
    repBadge.style.display = Number.isFinite(reps) ? '' : 'none';

    peakLayer.innerHTML = '';
    for (const p of pick(peakFrames, activeSide)[activeView] || []) {
      const tMs = typeof p === 'number' ? p : p?.t;
      if (!Number.isFinite(tMs) || tMs < t0 || tMs > t1) continue;
      const tick = mk('div', 'pose-replay-peak-tick');
      tick.style.left = `${((tMs - t0) / (t1 - t0)) * 100}%`;
      peakLayer.appendChild(tick);
    }

    // Resolve the clip source: in-memory blob, object URL, or IndexedDB key.
    loading.style.display = ''; delete loading.dataset.note;
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    let src = clip.url || null;
    try {
      let blob = clip.blob || null;
      if (!blob && !src && clip.key) blob = await getVideoBlob(clip.key);
      if (token !== loadToken || destroyed) return;
      if (blob) { objectUrl = URL.createObjectURL(blob); src = objectUrl; }
    } catch (err) {
      console.warn('[video-replay] clip load failed:', err?.message || err);
    }
    if (!src) { loading.textContent = 'Replay video unavailable for this view.'; return; }
    loading.textContent = 'Loading replay…';
    video.src = src;
    await ready(video);
    if (token !== loadToken || destroyed) return;
    if (video.videoWidth && video.videoHeight) stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    // iOS paints a seeked frame only after the clip has played once.
    await primeForSeeking(video);
    if (token !== loadToken || destroyed) return;
    loading.style.display = 'none';
    resizeCanvas();
    seekTo(t0);
  }

  function setSide(s) {
    if (s === activeSide) return;
    activeSide = s;
    for (const [k, b] of Object.entries(sideBtns)) b.classList.toggle('active', k === s);
    const avail = viewsFor(activeSide);
    if (!avail.includes(activeView)) activeView = avail[0];
    rebuildViewTabs();
    loadActive();
  }
  function setView(v) {
    if (v === activeView) return;
    activeView = v;
    for (const [k, b] of Object.entries(viewBtns)) b.classList.toggle('active', k === v);
    loadActive();
  }

  const footSteadier = makeHalfKneelFoot();   // ankle test: steady front foot (pose/draw.js)
  // ── Drawing ──────────────────────────────────────────────────────────────
  function drawAt(tMs) {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    scrub.value = String(Math.round(((tMs - t0) / (t1 - t0)) * 1000));
    timeEl.textContent = `${((tMs - t0) / 1000).toFixed(1)}s`;
    if (!track.length) return;

    // The video is object-fit: contain inside the stage — map normalized
    // landmarks onto the rendered picture, not the whole box.
    const vw = video.videoWidth || 4, vh = video.videoHeight || 3;
    const scale = Math.min(w / vw, h / vh);
    const dw = vw * scale, dh = vh * scale;
    const ox = (w - dw) / 2, oy = (h - dh) / 2;

    // Confidence-view tests: build the plan from the raw track the first time
    // the picture's shape is known (the on-the-body check needs true lengths).
    if (confidenceTest && (!plan || planAspect !== vw / vh)) {
      planAspect = vw / vh;
      plan = prepareReplay(rawTrack, confidenceTest, activeView, planAspect, { side: hasSides ? activeSide : null });
      if (plan) track = plan.frames;
    }

    const lm = frameAt(tMs);
    if (!lm) return;
    const fitted = lm.map(p => ({ x: (p.x * dw + ox) / w, y: (p.y * dh + oy) / h, ...(plan ? { visibility: p.visibility } : {}) }));

    const rep = windows.find(r => tMs >= r.start && tMs <= r.end) || null;
    // What is being pointed at right now (components/replay-callouts.js):
    //   paused on a flagged rep → one compensation at a time;
    //   playing                 → nothing (a clean rep says so as it passes);
    //   paused or scrubbing     → all of a rep's, only while on its peak.
    let shown = null, labels = [], intensity = 1, note = null;
    if (hold) {
      const step = calloutStep(hold.rep, performance.now() - hold.start);
      shown = hold.rep;
      if (!step.done) {
        labels = [step.label];
        note = step.count > 1 ? `${step.index + 1} of ${step.count}` : null;
        intensity = 0.75 + 0.25 * Math.sin(step.into * Math.PI);     // one soft pulse per call-out
      }
    } else if (playing) {
      if (cleanNote && performance.now() > cleanNote.until) cleanNote = null;
      shown = cleanNote ? cleanNote.rep : null;
    } else {
      shown = repNearPeak(windows, tMs);
      labels = shown ? shown.compensations : [];
    }
    const flagged = new Set(labels.flatMap(jointsForCompensation));

    // Confidence-view tests: where tracking was lost, nothing is drawn: no
    // lines and no red highlight on a body that is not there.
    if (plan && !drawableAt(tMs)) { renderChips(rep, shown, labels, note); return; }
    if (plan && !plan.fullSkeleton) {
      // Same measured lines as the live view.
      renderChips(rep, shown, labels, note);
      const figure = plan.figureOf(fitted);
      if (!figure) return;
      // A joint the camera hardly ever found has no path: leave its line off.
      const pts = Object.fromEntries(Object.entries(figure.points).filter(([, p]) => p.visibility !== 0));
      drawMeasuredLines(ctx, figure, pts, w, h);
      if (flagged.size) {
        // Red rings only on joints this figure draws.
        const drawnJoints = new Set(figure.shown);
        const on = new Set([...flagged].filter(i => drawnJoints.has(i)));
        if (on.size) drawFlags(ctx, fitted, on, w, h, intensity);
      }
      return;
    }

    const legs = halfKneelFoot ? footSteadier.apply(fitted, w, h, activeSide) : { landmarks: fitted, opts: {} };
    // Near side only: the plan worked out which side faced the camera from
    // the whole recording.
    const onlySide = plan && nearSideOnlyViews.includes(activeView) ? plan.near : null;
    drawPose(ctx, legs.landmarks, w, h, { ...legs.opts, ...(noArms ? { noArms: true } : {}), ...(foldedTrunkViews.includes(activeView) ? { hideFoldedTrunk: activeView } : {}), ...(onlySide ? { onlySide } : {}) });
    if (flagged.size) drawFlags(ctx, fitted, flagged, w, h, intensity);
    renderChips(rep, shown, labels, note);
  }

  function drawFlags(c, pts, flagged, w, h, intensity) {
    const u = Math.max(0.5, Math.min(w, h) / 390);
    c.save();
    c.globalAlpha = intensity;
    c.lineCap = 'round';
    // Red segments between flagged joints that are also drawn as limbs.
    const pairs = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [11, 12], [23, 24], [11, 23], [12, 24], [27, 29], [28, 30]];
    c.strokeStyle = BRAND_RED; c.lineWidth = 4 * u;
    for (const [a, b] of pairs) {
      if (!flagged.has(a) || !flagged.has(b)) continue;
      if (pts[a]?.visibility === 0 || pts[b]?.visibility === 0) continue;   // not drawn (cleaned track)
      c.beginPath(); c.moveTo(pts[a].x * w, pts[a].y * h); c.lineTo(pts[b].x * w, pts[b].y * h); c.stroke();
    }
    for (const i of flagged) {
      const p = pts[i]; if (!p || p.visibility === 0) continue;
      const x = p.x * w, y = p.y * h;
      c.fillStyle = 'rgba(220,38,38,.28)';
      c.beginPath(); c.arc(x, y, 15 * u, 0, Math.PI * 2); c.fill();
      c.strokeStyle = BRAND_RED; c.lineWidth = 2 * u;
      c.beginPath(); c.arc(x, y, 15 * u, 0, Math.PI * 2); c.stroke();
    }
    c.restore();
  }

  // The rep number shows through the rep. Compensations show only while they
  // are being pointed at (`shown` is that rep, `labels` what to list). A clean
  // rep says "Clean rep" while it is `shown` with nothing to list.
  let chipKey = null;
  function renderChips(rep, shown, labels, note) {
    const key = `${rep ? rep.index : ''}:${shown ? shown.index : ''}:${labels.join('|')}:${note || ''}`;
    if (key === chipKey) return;
    chipKey = key;
    flagLayer.innerHTML = '';
    const headRep = shown || rep;
    if (!headRep) return;
    flagLayer.appendChild(mk('div', 'video-replay-rep', `Rep ${headRep.index}`));
    if (!shown) return;
    if (!shown.compensations.length) {
      flagLayer.appendChild(mk('div', 'video-replay-flag clean', 'Clean rep'));
      return;
    }
    for (const label of labels) {
      const chip = mk('div', 'video-replay-flag');
      chip.append(mk('i'), document.createTextNode(label));
      flagLayer.appendChild(chip);
    }
    if (note) flagLayer.appendChild(mk('div', 'video-replay-rep', note));
  }

  // Confidence-view replay: is the moment tMs inside a tracked stretch?
  function drawableAt(tMs) {
    const n = track.length;
    if (!plan || !n) return false;
    if (tMs <= track[0].t) return plan.drawable[0];
    if (tMs >= track[n - 1].t) return plan.drawable[n - 1];
    let lo = 0, hi = n - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (track[mid].t <= tMs) lo = mid; else hi = mid;
    }
    return plan.drawable[lo] && plan.drawable[hi];
  }

  // Linear interpolation between the two frames around targetT so the 12 fps
  // track doesn't stutter over 30 fps video.
  function frameAt(targetT) {
    if (!track.length) return null;
    if (targetT <= track[0].t) return track[0].lm;
    if (targetT >= track[track.length - 1].t) return track[track.length - 1].lm;
    let lo = 0, hi = track.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (track[mid].t <= targetT) lo = mid; else hi = mid;
    }
    const a = track[lo], b = track[hi];
    const span = b.t - a.t;
    if (span <= 0 || span > 400) return a.lm;   // gap (pain pause): hold the frame
    const k = (targetT - a.t) / span;
    return a.lm.map((p, i) => {
      const q = b.lm[i] || p;
      return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, visibility: p.visibility };
    });
  }

  loadActive();

  return {
    destroy() {
      destroyed = true;
      pause();
      seeks.destroy();
      frames.destroy();
      ro.disconnect();
      try { video.pause(); video.removeAttribute('src'); video.load(); } catch { /* ignore */ }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      container.innerHTML = '';
      container.classList.remove('pose-replay', 'video-replay');
    },
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function mk(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

// Wait for metadata. MediaRecorder WebM (Chrome) reports Infinity duration
// and won't seek until the browser has scanned to the end — the standard fix
// is to seek far past the end once, then back to 0.
function ready(video) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    const onMeta = () => {
      if (video.duration === Infinity || Number.isNaN(video.duration)) {
        const back = () => { video.removeEventListener('timeupdate', back); video.currentTime = 0; finish(); };
        video.addEventListener('timeupdate', back);
        try { video.currentTime = 1e101; } catch { finish(); }
      } else finish();
    };
    if (video.readyState >= 1) onMeta();
    else video.addEventListener('loadedmetadata', onMeta, { once: true });
    video.addEventListener('error', finish, { once: true });
    setTimeout(finish, 4000);
  });
}
