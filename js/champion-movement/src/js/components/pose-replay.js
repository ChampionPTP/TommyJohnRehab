// 2D pose replay component.
// Replays captured MediaPipe Pose tracks (per side / per view) by drawing the
// 33-point stick figure onto a 2D canvas. The 2D landmarks are camera-frame
// authoritative — no ground inference, no rig retargeting — so they reproduce
// exactly what the camera saw, scaled into a fixed canvas via a bounding-box
// fit.

import { drawPose, makeHalfKneelFoot } from '../pose/draw.js';
import { L } from '../pose/geometry.js';

const VIEW_LABEL = { front: 'Front', side: 'Side', back: 'Back' };
const SIDE_LABEL = { left: 'Left side', right: 'Right side' };

// ── Public API ──────────────────────────────────────────────────────────────
//
// mountPoseReplay(options)
//   container    — element to mount into.
//   hasSides     — true when the test was captured per anatomical side.
//   viewTracks   — without sides: { front?, side?, back? } of frame arrays.
//                  with sides:    { left: { front?, side?, back? }, right: {...} }.
//   repCounts    — optional same shape as viewTracks (badge values).
//   peakFrames   — optional same shape (rep peak times in ms, drawn on scrubber).
//   defaultSide  — initial side (only with hasSides).
//   defaultView  — initial view tab.
export function mountPoseReplay({
  container, hasSides = false, viewTracks = {},
  repCounts = {}, peakFrames = {},
  defaultSide, defaultView,
  showFootLandmarks = false,
  halfKneelFoot = false,
  noArms = false,
  foldedTrunkViews = [],
}) {
  // Normalize into a sided structure so the rest of the code is uniform.
  // Without sides we use a single synthetic side key '_'.
  const sides = hasSides
    ? ['left', 'right'].filter(s => viewTracks[s] && hasAnyTrack(viewTracks[s]))
    : ['_'];
  if (!sides.length) return { destroy() {} };

  const tracksFor   = (s) => hasSides ? (viewTracks[s] || {}) : viewTracks;
  const repsFor     = (s) => hasSides ? (repCounts[s]  || {}) : repCounts;
  const peaksFor    = (s) => hasSides ? (peakFrames[s] || {}) : peakFrames;

  function viewsFor(s) {
    const t = tracksFor(s);
    return ['front', 'side', 'back'].filter(v => Array.isArray(t[v]) && t[v].length > 1);
  }

  let activeSide = (hasSides && defaultSide && sides.includes(defaultSide)) ? defaultSide : sides[0];
  const initialViews = viewsFor(activeSide);
  let activeView = (defaultView && initialViews.includes(defaultView)) ? defaultView : initialViews[0];

  // ── DOM scaffold ─────────────────────────────────────────────────────────
  container.innerHTML = '';
  container.classList.add('pose-replay');

  // Side tabs (only if hasSides and >1 side has data)
  let sideBtns = {};
  if (hasSides && sides.length > 1) {
    const sideTabs = document.createElement('div');
    sideTabs.className = 'pose-replay-tabs side';
    for (const s of sides) {
      const b = document.createElement('button');
      b.className = 'pose-replay-tab' + (s === activeSide ? ' active' : '');
      b.textContent = SIDE_LABEL[s] || s;
      b.addEventListener('click', () => setSide(s));
      sideBtns[s] = b;
      sideTabs.appendChild(b);
    }
    container.appendChild(sideTabs);
  }

  // View tabs
  const viewTabs = document.createElement('div');
  // 'views', not 'view' — the latter is the app's page-container class and
  // its flex/padding rules would blow the tab row up.
  viewTabs.className = 'pose-replay-tabs views';
  let viewBtns = {};
  function rebuildViewTabs() {
    viewTabs.innerHTML = '';
    viewBtns = {};
    for (const v of viewsFor(activeSide)) {
      const b = document.createElement('button');
      b.className = 'pose-replay-tab' + (v === activeView ? ' active' : '');
      b.textContent = VIEW_LABEL[v];
      b.addEventListener('click', () => setView(v));
      viewBtns[v] = b;
      viewTabs.appendChild(b);
    }
  }
  rebuildViewTabs();
  container.appendChild(viewTabs);

  // Stage with canvas + rep badge
  const stage = document.createElement('div');
  stage.className = 'pose-replay-stage';
  const canvas = document.createElement('canvas');
  canvas.className = 'pose-replay-canvas';
  const repBadge = document.createElement('div');
  repBadge.className = 'pose-replay-rep-badge';
  stage.appendChild(canvas);
  stage.appendChild(repBadge);
  container.appendChild(stage);

  // Timeline: play, scrub (with rep ticks), time
  const timeline = document.createElement('div');
  timeline.className = 'pose-replay-timeline';

  const playBtn = document.createElement('button');
  playBtn.className = 'pose-replay-play';
  timeline.appendChild(playBtn);

  const scrubWrap = document.createElement('div');
  scrubWrap.className = 'pose-replay-scrub-wrap';
  const scrub = document.createElement('input');
  scrub.type = 'range'; scrub.min = '0'; scrub.max = '1000'; scrub.value = '0'; scrub.step = '1';
  scrub.className = 'pose-replay-scrub';
  const peakLayer = document.createElement('div');
  peakLayer.className = 'pose-replay-peak-layer';
  scrubWrap.appendChild(peakLayer);
  scrubWrap.appendChild(scrub);
  timeline.appendChild(scrubWrap);

  const timeEl = document.createElement('div');
  timeEl.className = 'pose-replay-time';
  timeEl.textContent = '0.0s';
  timeline.appendChild(timeEl);

  container.appendChild(timeline);

  const hint = document.createElement('div');
  hint.className = 'pose-replay-hint';
  hint.textContent = 'Drag the slider to scrub · ticks mark each rep';
  container.appendChild(hint);
  if (showFootLandmarks) {
    const legend = document.createElement('div');
    legend.className = 'pose-replay-hint';
    legend.textContent = 'Foot landmark review: cyan = tested foot, amber = support foot. H = heel, T = predicted forefoot. The white ankle-to-toe line is NOT the heel-to-toe axis.';
    container.appendChild(legend);
  }

  // ── Render state ─────────────────────────────────────────────────────────
  const ctx = canvas.getContext('2d');
  let track = [];          // current track (frames)
  let bbox  = null;        // {minX, minY, maxX, maxY} in normalized coords
  let duration = 0;        // ms
  let curT = 0;            // current playback time, ms (from track[0].t)
  let startT0 = 0;         // track[0].t — frames may not start at 0
  let playing = false;
  let rafId = null;
  let lastNow = 0;

  const PLAY_ICON = '<div class="play-tri"></div>';
  const PAUSE_ICON = '<span></span><span></span>';
  function setPlayIcon() { playBtn.innerHTML = playing ? PAUSE_ICON : PLAY_ICON; }
  setPlayIcon();

  playBtn.addEventListener('click', () => {
    if (!track.length) return;
    if (curT >= duration - 1) curT = 0; // restart from beginning if at end
    playing = !playing;
    setPlayIcon();
    if (playing) {
      lastNow = performance.now();
      tickPlay();
    }
  });

  scrub.addEventListener('input', () => {
    const pct = Number(scrub.value) / 1000;
    curT = pct * duration;
    if (playing) { playing = false; setPlayIcon(); }
    drawAt(curT);
  });

  // Resize canvas to match its CSS box (devicePixelRatio aware).
  const ro = new ResizeObserver(() => { resizeCanvas(); drawAt(curT); });
  ro.observe(stage);

  function resizeCanvas() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width  * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width  !== w) canvas.width  = w;
    if (canvas.height !== h) canvas.height = h;
  }

  function loadActive() {
    track = (tracksFor(activeSide)[activeView] || []).filter(f => Array.isArray(f.lm) && f.lm.length >= 33);
    bbox = computeBbox(track);
    if (track.length) {
      startT0 = track[0].t || 0;
      const lastT = track[track.length - 1].t || 0;
      duration = Math.max(1, lastT - startT0);
    } else {
      startT0 = 0;
      duration = 1;
    }
    curT = 0;
    scrub.value = '0';
    timeEl.textContent = '0.0s';

    // Rep badge
    const reps = repsFor(activeSide)[activeView];
    if (Number.isFinite(reps)) {
      repBadge.textContent = `${reps} rep${reps === 1 ? '' : 's'}`;
      repBadge.style.display = '';
    } else {
      repBadge.style.display = 'none';
    }

    // Rep tick marks on scrubber
    peakLayer.innerHTML = '';
    const peaks = peaksFor(activeSide)[activeView] || [];
    for (const p of peaks) {
      const tMs = (typeof p === 'number') ? p : (p?.t ?? null);
      if (!Number.isFinite(tMs)) continue;
      const rel = tMs - startT0;
      if (rel < 0 || rel > duration) continue;
      const tick = document.createElement('div');
      tick.className = 'pose-replay-peak-tick';
      tick.style.left = `${(rel / duration) * 100}%`;
      peakLayer.appendChild(tick);
    }

    resizeCanvas();
    drawAt(0);
  }

  function setSide(s) {
    if (s === activeSide) return;
    activeSide = s;
    Object.entries(sideBtns).forEach(([k, b]) => b.classList.toggle('active', k === s));
    // If current view isn't available for new side, fall back to first.
    const avail = viewsFor(activeSide);
    if (!avail.includes(activeView)) activeView = avail[0];
    rebuildViewTabs();
    playing = false; setPlayIcon();
    loadActive();
  }

  function setView(v) {
    if (v === activeView) return;
    activeView = v;
    Object.entries(viewBtns).forEach(([k, b]) => b.classList.toggle('active', k === v));
    playing = false; setPlayIcon();
    loadActive();
  }

  function tickPlay() {
    if (!playing) return;
    const now = performance.now();
    const dt = now - lastNow;
    lastNow = now;
    curT += dt;
    if (curT >= duration) {
      curT = duration;
      playing = false;
      setPlayIcon();
    }
    scrub.value = String(Math.round((curT / duration) * 1000));
    drawAt(curT);
    if (playing) rafId = requestAnimationFrame(tickPlay);
  }

  const footSteadier = makeHalfKneelFoot();   // ankle test: steady front foot (pose/draw.js)
  function drawAt(tMs) {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!track.length || !bbox) return;

    const f = frameAt(tMs + startT0);
    if (!f) return;

    // Bbox-fit: map track bbox into canvas with 8% padding.
    const pad = 0.08;
    const bw = bbox.maxX - bbox.minX || 1;
    const bh = bbox.maxY - bbox.minY || 1;
    const availW = w * (1 - pad * 2);
    const availH = h * (1 - pad * 2);
    const scale = Math.min(availW / bw, availH / bh);
    const drawW = bw * scale;
    const drawH = bh * scale;
    const offsetX = (w - drawW) / 2 - bbox.minX * scale;
    const offsetY = (h - drawH) / 2 - bbox.minY * scale;

    // drawPose multiplies by (w, h) — we hand it landmarks already in pixel
    // space, divided back by (w, h) so the multiply restores them.
    const fitted = f.lm.map(p => ({
      x: (p.x * scale + offsetX) / w,
      y: (p.y * scale + offsetY) / h,
    }));

    // Faint ground line at the bbox bottom.
    const yGround = (bbox.maxY * scale + offsetY);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w * 0.1, yGround);
    ctx.lineTo(w * 0.9, yGround);
    ctx.stroke();
    ctx.restore();

    const legs = halfKneelFoot ? footSteadier.apply(fitted, w, h, activeSide) : { landmarks: fitted, opts: {} };
    drawPose(ctx, legs.landmarks, w, h, { ...legs.opts, ...(noArms ? { noArms: true } : {}), ...(foldedTrunkViews.includes(activeView) ? { hideFoldedTrunk: activeView } : {}) });
    if (showFootLandmarks && (activeSide === 'left' || activeSide === 'right')) {
      // Review-only annotations: draw the heel-to-forefoot axes that the ankle
      // measurement uses. The ordinary pose stick figure shows ANKLE→forefoot,
      // which can misleadingly look like the whole shoe in replay.
      drawFootReview(ctx, fitted, f.lm, activeSide, w, h);
    }

    timeEl.textContent = `${(tMs / 1000).toFixed(1)}s`;
  }

  // Binary search the frame whose time is at or before targetT.
  function frameAt(targetT) {
    if (!track.length) return null;
    if (targetT <= track[0].t) return track[0];
    if (targetT >= track[track.length - 1].t) return track[track.length - 1];
    let lo = 0, hi = track.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (track[mid].t <= targetT) lo = mid; else hi = mid;
    }
    return track[lo];
  }

  loadActive();

  return {
    destroy() {
      ro.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      playing = false;
      container.innerHTML = '';
      container.classList.remove('pose-replay');
    },
  };
}


/**
 * Raw MediaPipe foot coordinates used for the review overlay. Anatomical
 * side IDs are unchanged: LEFT heel/toe 29/31, RIGHT heel/toe 30/32.
 * Never substitutes one leg for the other or affects the analysis pipeline.
 */
export function footReviewLandmarks(landmarks, testedSide) {
  if (testedSide !== 'left' && testedSide !== 'right') return [];
  const ids = {
    left: { ankle: L.LEFT_ANKLE, heel: L.LEFT_HEEL, toe: L.LEFT_FOOT_INDEX },
    right: { ankle: L.RIGHT_ANKLE, heel: L.RIGHT_HEEL, toe: L.RIGHT_FOOT_INDEX },
  };
  return ['left', 'right'].map(side => ({
    side,
    tested: side === testedSide,
    landmarks: Object.fromEntries(
      Object.entries(ids[side]).map(([name, id]) => [name, {
        id,
        x: landmarks?.[id]?.x,
        y: landmarks?.[id]?.y,
        visibility: landmarks?.[id]?.visibility ?? 0,
      }]),
    ),
  }));
}

function drawFootReview(ctx, fitted, raw, testedSide, w, h) {
  for (const foot of footReviewLandmarks(raw, testedSide)) {
    const { heel, toe } = foot.landmarks;
    const valid = point => Number.isFinite(point.x) && Number.isFinite(point.y);
    if (!valid(heel) || !valid(toe)) continue;
    const a = fitted[heel.id], b = fitted[toe.id];
    if (!a || !b) continue;
    const color = foot.tested ? '#4de1ee' : '#f3b85b';
    const alpha = Math.min(1, Math.max(0.4,
      Math.min(heel.visibility, toe.visibility)));
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2, Math.min(w,h) / 175);
    if (!foot.tested) ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [label, p] of [['H', a], ['T', b]]) {
      const x = p.x * w, y = p.y * h;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillStyle = '#10151c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y);
      ctx.fillStyle = color;
    }
    ctx.restore();
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function hasAnyTrack(viewTracks) {
  return ['front', 'side', 'back'].some(v => Array.isArray(viewTracks[v]) && viewTracks[v].length > 1);
}

function computeBbox(track) {
  if (!track.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const f of track) {
    for (const p of f.lm) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}
