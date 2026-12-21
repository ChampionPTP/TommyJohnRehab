// Confidence view, on-screen parts — see pose/confidence-view.js for the why.
//
// Shown only while a test in the trial is recording (Anthony, Dec 4, 2026;
// which tests and what each shows: CONFIDENCE_VIEWS):
//   · the measured lines, drawn on the camera canvas;
//   · a bar on the right edge (depth for the squat, reach for overhead reach);
//   · a "Tracking" light at the top;
//   · a tick with the rep number each time a rep is counted.
//
// Rule 13 (AGENTS.md): nothing here pretends. The light is green only while
// the measured joints are really found; when they are lost it says so and
// the lines fade. Drawing only: it reads the landmarks, changes nothing.
//
// Styles are set here, not in main.css, and use no backdrop-filter (it
// stalls the live camera picture on iPhone: test/camera-compositing.test.js).

import {
  CONFIDENCE_VIEWS, makeNearSidePicker, makeStanceKeeper, figureLocked, pointFound, figureMeasure, figureReference, measureTrusted,
  makeLineSteadier, makeValueGlide, drawMeasuredLines,
} from '../pose/confidence-view.js';

const LOST_AFTER_MS = 350;    // shorter dropouts are not shown as "lost"
const FADE_MS = 550;          // lines fade out over this long once lost
const GREEN = '#4ade80', AMBER = '#fbbf24';

const mk = (style, text = '') => {
  const n = document.createElement('div');
  n.style.cssText = style;
  if (text) n.textContent = text;
  return n;
};

export function mountConfidenceHud(host, testId) {
  const cfg = CONFIDENCE_VIEWS[testId];
  if (!cfg) return null;
  const root = mk('position:absolute;inset:0;z-index:11;pointer-events:none;');
  root.className = 'confidence-hud';
  // Light and depth bar: only while recording. The rep tick sits beside them
  // so the tick for the last rep is not cut off when recording ends.
  const live = mk('position:absolute;inset:0;display:none;');

  // Tracking light.
  const dot = mk(`width:9px;height:9px;border-radius:50%;background:${GREEN};flex-shrink:0;`);
  const lockText = mk('', 'Tracking');
  const lock = mk('position:absolute;left:50%;transform:translateX(-50%);'
    + 'top:calc(16px + env(safe-area-inset-top,0px));display:inline-flex;align-items:center;gap:8px;'
    + 'padding:7px 13px;border-radius:999px;background:rgba(13,15,18,.72);border:1px solid rgba(255,255,255,.14);'
    + 'color:#fff;font:800 12px/1 -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:.8px;text-transform:uppercase;');
  lock.append(dot, lockText);

  // Bar: fills from the bottom; the green line near the top is the target.
  const bar = mk('position:absolute;right:16px;top:30%;height:40%;width:12px;border-radius:999px;'
    + 'background:rgba(13,15,18,.6);border:1px solid rgba(255,255,255,.22);overflow:hidden;transition:opacity .25s ease;');
  const fill = mk('position:absolute;left:0;right:0;bottom:0;height:0%;background:#fff;border-radius:999px;'
    + 'transition:height .12s linear, background-color .15s ease;');
  bar.append(fill);
  const mark = mk(`position:absolute;right:10px;width:24px;height:3px;border-radius:2px;background:${GREEN};`
    + 'box-shadow:0 0 0 1px rgba(10,12,16,.5);');
  let reachedAt = 1;
  const setTarget = view => {
    const r = cfg.reached(view);
    // No pass mark (a measurement with no target): no green line, never green.
    mark.style.display = r == null ? 'none' : '';
    reachedAt = r == null ? Infinity : r;
    if (r == null) return;
    mark.style.top = `calc(30% + ${((1 - reachedAt) * 40).toFixed(2)}%)`;
  };
  const barLabel = mk('position:absolute;right:6px;top:calc(70% + 8px);color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.8);'
    + 'font:800 10px/1 -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:.8px;', cfg.label);

  // Rep tick.
  const tick = mk('position:absolute;left:50%;top:22%;transform:translate(-50%,0) scale(.8);opacity:0;'
    + 'display:inline-flex;align-items:center;gap:10px;padding:12px 22px;border-radius:999px;'
    + `background:rgba(13,15,18,.78);border:2px solid ${GREEN};color:#fff;`
    + 'font:800 34px/1 -apple-system,BlinkMacSystemFont,sans-serif;transition:opacity .18s ease, transform .18s ease;');

  live.append(lock, bar, mark, barLabel);
  root.append(live, tick);
  host.append(root);

  const picker = makeNearSidePicker({ joints: cfg.nearJoints });
  const steadier = makeLineSteadier();
  const glide = makeValueGlide();
  const meter = cfg.makeMeter();
  const stanceKeeper = cfg.plantedLeg ? makeStanceKeeper() : null;
  let shown = false, lastLockedT = 0, lastFigure = null, lastPts = null, lockedShown = null, tickTimer = 0;
  let lastView = null;
  let startBuf = [], startValue = null;   // bar measured from the start position (cfg.barFromStart)
  // The athlete's usual sizes over the last few seconds of found frames, to
  // tell a figure on the body from one the tracker has put somewhere else.
  let recent = [], ref = null;

  function setLocked(on) {
    if (on === lockedShown) return;
    lockedShown = on;
    dot.style.background = on ? GREEN : AMBER;
    lockText.textContent = on ? 'Tracking' : 'Stay in frame';
    bar.style.opacity = on ? '1' : '.4';
  }

  return {
    // Call once per processed camera frame while recording. `lm` may be null
    // (body not found this frame). The canvas has already been cleared.
    // `side`: the leg being tested on a per-leg test ('left' | 'right').
    // `extra.repMetric`: for a test whose bar is the rep counter's own measure
    // (cfg.barFromRepMetric), this frame's value of it, 0-1, or null.
    frame(ctx, lm, w, h, view, t, side = null, extra = {}) {
      if (!shown) { shown = true; live.style.display = ''; lastLockedT = t; }
      if (`${view}:${side}` !== lastView) { lastView = `${view}:${side}`; recent = []; ref = null; setTarget(view); picker.reset(); steadier.reset(); glide.reset(); meter.reset(); stanceKeeper?.reset(); startBuf = []; startValue = null; barLabel.textContent = cfg.label; lastFigure = null; lastPts = null; }

      let lockedNow = false, depth = null, offBody = false;
      // Planted foot (step down, forward lunge; side view): if the tracker has swapped
      // the legs, swap them back for the drawing and the bar.
      if (stanceKeeper && lm && view === 'side' && (side === 'left' || side === 'right')) lm = stanceKeeper.apply(lm, cfg.plantedLeg(side));
      if (lm && lm.length >= 33) {
        const facing = picker.pick(lm);                 // the side facing the camera, held steady
        const near = side === 'left' || side === 'right' ? side : facing;
        const figure = cfg.figure(lm, view, near, h ? w / h : 1, facing);
        if (figure && figureLocked(figure)) {
          const aspect = h ? w / h : 1;
          const m = figureMeasure(figure, aspect);
          lockedNow = measureTrusted(m, ref, view);
          offBody = !lockedNow;
          if (m) {
            recent.push(m);
            if (recent.length > 40) recent.shift();
            ref = figureReference(recent);
          }
          // Lines and bar only move on a frame that is on the body.
          if (lockedNow) {
            lastFigure = figure;
            lastPts = steadier.steady(figure.points, t, figure.slow || null);
            // A joint the figure does not have to find (hidden behind the
            // back in a front-view toe touch) is left off while it is not
            // found, instead of being held where it last was.
            if (figure.lockOn) {
              for (const [name, p] of Object.entries(figure.points)) if (!pointFound(p)) delete lastPts[name];
            }
            if (!cfg.barFromRepMetric) depth = glide.next(meter.fraction(lm, view, near, aspect), t);
          }
        }
      }
      let gonioText = null;
      if (cfg.barFromRepMetric) {
        let v = Number.isFinite(extra.repMetric) ? extra.repMetric : null;
        // The goniometer prints the analyzer's own live angle, the same number
        // as under the bar (Training app, Dec 20, 2026).
        if (v != null && cfg.barReadout) gonioText = cfg.barReadout(v);
        if (v != null && cfg.barFromStart) {
          // The measure is in its own units (degrees). Show what has been
          // gained since the start position, learned from the first readings.
          if (startValue === null) {
            startBuf.push(v);
            if (startBuf.length >= 6) startValue = startBuf.slice().sort((a, b) => a - b)[startBuf.length >> 1];
          }
          if (cfg.barReadout) barLabel.textContent = cfg.barReadout(v);
          v = startValue === null ? 0 : Math.abs(v - startValue) / cfg.barFromStart;
        }
        depth = glide.next(v == null ? null : Math.min(1, Math.max(0, v)), t);
      }
      if (lockedNow) lastLockedT = t;
      const lostFor = t - lastLockedT;
      setLocked(lostFor < LOST_AFTER_MS);

      if (depth != null) {
        const reached = depth >= reachedAt;
        fill.style.height = `${Math.round(depth * 100)}%`;
        fill.style.backgroundColor = reached ? GREEN : '#fff';
      }
      if (!cfg.fullSkeleton && lastFigure && lastPts) {
        const strength = lostFor < LOST_AFTER_MS ? 1 : Math.max(0, 1 - (lostFor - LOST_AFTER_MS) / FADE_MS);
        drawMeasuredLines(ctx, lastFigure, lastPts, w, h, { strength, gonio: { text: gonioText, mirrored: !!extra.mirrored } });
      }
      // For a test that draws the original skeleton: may this frame's be
      // drawn? Not when the tracker has put it somewhere off the body.
      return { onBody: !offBody };
    },
    // True when the caller draws the original full skeleton for this test.
    fullSkeleton: !!cfg.fullSkeleton,
    // True when the caller must hand in the rep counter's measure each frame.
    barFromRepMetric: !!cfg.barFromRepMetric,
    // A rep was counted by the rep detector.
    rep(n) {
      tick.textContent = `✓ ${n}`;
      tick.style.opacity = '1';
      tick.style.transform = 'translate(-50%,0) scale(1)';
      clearTimeout(tickTimer);
      tickTimer = setTimeout(() => {
        tick.style.opacity = '0';
        tick.style.transform = 'translate(-50%,0) scale(.8)';
      }, 900);
    },
    hide() {
      if (!shown) return;
      shown = false;
      live.style.display = 'none';
      picker.reset(); steadier.reset(); glide.reset(); meter.reset(); stanceKeeper?.reset();
      startBuf = []; startValue = null; barLabel.textContent = cfg.label;
      lastFigure = null; lastPts = null; lockedShown = null; lastView = null;
      recent = []; ref = null;
      fill.style.height = '0%';
    },
  };
}
