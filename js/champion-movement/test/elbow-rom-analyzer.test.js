import test from 'node:test';
import assert from 'node:assert/strict';
import * as elbow from '../src/js/analyzers/elbow-rom.js';
import { measureElbowFrame } from '../src/js/movement/elbow-rom-measurement.js';

const ASPECT = 720 / 1280; // portrait phone
// Standing, left side to the camera, upper arm hanging; flexion `deg`
// (negative = past straight). Forward is -x on screen.
export function pose(deg, { side = 'left', shoulderX = 0.5, upperFwdDeg = 0, noise = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.9 }));
  const n = () => (Math.random() - 0.5) * 2 * noise;
  const I = side === 'left' ? { sh: 11, el: 13, wr: 15, hip: 23 } : { sh: 12, el: 14, wr: 16, hip: 24 };
  const F = side === 'left' ? { sh: 12, el: 14, wr: 16, hip: 24 } : { sh: 11, el: 13, wr: 15, hip: 23 };
  const sh = { x: shoulderX, y: 0.3 };
  const ua = upperFwdDeg * Math.PI / 180, up = 0.16, fo = 0.14;
  const el = { x: sh.x - Math.sin(ua) * up / ASPECT, y: sh.y + Math.cos(ua) * up };
  const fa = ua + deg * Math.PI / 180;
  const wr = { x: el.x - Math.sin(fa) * fo / ASPECT, y: el.y + Math.cos(fa) * fo };
  const set = (i, p, v = 0.92) => { lm[i] = { x: p.x + n(), y: p.y + n(), z: 0, visibility: v }; };
  set(I.sh, sh); set(I.el, el); set(I.wr, wr); set(I.hip, { x: shoulderX, y: 0.58 });
  set(F.sh, { x: shoulderX + 0.01, y: 0.3 }, 0.6); set(F.el, { x: shoulderX + 0.01, y: 0.46 }, 0.5);
  set(F.wr, { x: shoulderX + 0.01, y: 0.6 }, 0.4); set(F.hip, { x: shoulderX + 0.01, y: 0.58 }, 0.6);
  set(0, { x: shoulderX - 0.03, y: 0.18 }); set(7, { x: shoulderX, y: 0.17 }); set(8, { x: shoulderX + 0.01, y: 0.17 }, 0.5);
  return lm;
}

// Three reps: hold straight, bend to `flex`, hold, back to `ext`, hold.
function session({ flex = 140, ext = 5, startExt = ext, reps = 3, dt = 80, noise = 0, side = 'left', holdMs = 3400 } = {}) {
  const frames = []; let t = 0;
  const hold = (deg, ms) => { for (let k = 0; k < ms / dt; k++) { frames.push({ t, lm: pose(deg, { noise, side }) }); t += dt; } };
  const move = (a, b, ms) => { const n = ms / dt; for (let k = 1; k <= n; k++) { frames.push({ t, lm: pose(a + (b - a) * k / n, { noise, side }) }); t += dt; } };
  hold(startExt, 800);
  let prev = startExt;
  for (let r = 0; r < reps; r++) { move(prev, flex, 900); hold(flex, holdMs); move(flex, ext, 900); hold(ext, holdMs); prev = ext; }
  return frames;
}

test('frame angle: straight, bent, past straight once bend direction is known', () => {
  const s = measureElbowFrame(pose(0), 'left', ASPECT);
  assert.ok(Math.abs(s.flexionDeg) < 0.5);
  const b = measureElbowFrame(pose(120), 'left', ASPECT);
  assert.ok(Math.abs(b.flexionDeg - 120) < 0.5);
  const h = measureElbowFrame(pose(-8), 'left', ASPECT, { bendSign: Math.sign(b.cross) });
  assert.ok(Math.abs(h.flexionDeg + 8) < 0.5, String(h.flexionDeg));
});

test('counts three reps and measures flexion and extension', () => {
  const frames = session({ flex: 142, ext: 6 });
  const r = elbow.analyzeView(frames, 'side', { side: 'left', videoAspect: ASPECT });
  assert.equal(r.status, 'provisional_measurement');
  assert.equal(r.repCount, 3);
  assert.ok(Math.abs(r.measurement.flexionDeg - 142) <= 1.5, String(r.measurement.flexionDeg));
  assert.ok(Math.abs(r.measurement.extensionDeg - 6) <= 1.5, String(r.measurement.extensionDeg));
});

test('the live detector does not count the last rep until the arm is straight again', () => {
  const frames = session({ flex: 130, ext: 0 });
  const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
  let countedAt = null;
  for (const f of frames) { if (det.tick(f.lm, null, f) === 3 && countedAt === null) countedAt = f; }
  assert.ok(countedAt);
  const m = measureElbowFrame(countedAt.lm, 'left', ASPECT);
  assert.ok(m.flexionDeg < 12, `counted while still bent ${m.flexionDeg}`);
});

test('hyperextension reads as negative extension', () => {
  const r = elbow.analyzeView(session({ flex: 145, ext: -7, startExt: 0 }), 'side', { side: 'left', videoAspect: ASPECT });
  assert.ok(Math.abs(r.measurement.extensionDeg + 7) <= 1.5, String(r.measurement.extensionDeg));
});

test('post-op arm that starts bent still measures', () => {
  const r = elbow.analyzeView(session({ flex: 100, ext: 35, side: 'right' }), 'side', { side: 'right', videoAspect: ASPECT, primeFrames: [] });
  assert.equal(r.status, 'provisional_measurement', r.notes);
  assert.ok(Math.abs(r.measurement.extensionDeg - 35) <= 1.5);
  assert.ok(Math.abs(r.measurement.flexionDeg - 100) <= 1.5);
});

test('noisy tracking stays within a few degrees', () => {
  const r = elbow.analyzeView(session({ flex: 138, ext: 4, noise: 0.004 }), 'side', { side: 'left', videoAspect: ASPECT });
  assert.equal(r.repCount, 3);
  assert.ok(Math.abs(r.measurement.flexionDeg - 138) <= 4, String(r.measurement.flexionDeg));
  assert.ok(Math.abs(r.measurement.extensionDeg - 4) <= 4, String(r.measurement.extensionDeg));
});

test('gates: start position, side facing, framing', () => {
  assert.equal(elbow.isStartPositionReady(pose(5), 'left', { videoAspect: ASPECT }), true);
  assert.equal(elbow.isStartPositionReady(pose(90), 'left', { videoAspect: ASPECT }), false);
  assert.equal(elbow.getCaptureOrientationGuidance(pose(5), { side: 'left', videoAspect: ASPECT }).ok, true);
  assert.equal(elbow.getCaptureOrientationGuidance(pose(5, { side: 'right' }), { side: 'left', videoAspect: ASPECT }).ok, false);
  assert.equal(elbow.getCaptureFramingGuidance(pose(5), { side: 'left', videoAspect: ASPECT }).ok, true);
});

test('consolidates both arms', () => {
  const L_ = elbow.analyzeView(session({ flex: 140, ext: 2 }), 'side', { side: 'left', videoAspect: ASPECT });
  const R_ = elbow.analyzeView(session({ flex: 125, ext: 12, side: 'right' }), 'side', { side: 'right', videoAspect: ASPECT });
  const c = elbow.consolidateViews([L_, R_]);
  assert.equal(c.status, 'provisional_bilateral');
  assert.ok(Math.abs(c.extensionDifferenceDeg - 10) <= 2);
  assert.equal(c.lessExtensionSide, 'right');
});

test('a pause halfway down is one rep, and a small wiggle is not a rep', () => {
  const frames = []; let t = 0; const dt = 80;
  const hold = (deg, ms) => { for (let k = 0; k < ms / dt; k++) { frames.push({ t, lm: pose(deg) }); t += dt; } };
  const move = (a, b, ms) => { const n = ms / dt; for (let k = 1; k <= n; k++) { frames.push({ t, lm: pose(a + (b - a) * k / n) }); t += dt; } };
  hold(5, 800);
  move(5, 20, 300); move(20, 5, 300); hold(5, 600);              // wiggle
  move(5, 140, 900); hold(140, 3400); move(140, 70, 500); hold(70, 700); move(70, 5, 500); hold(5, 3400);
  const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
  for (const f of frames) det.tick(f.lm, null, f);
  assert.equal(det.count, 1);
});

test('a rep is counted only after the arm has been still at straight for the full hold', () => {
  const frames = []; let t = 0; const dt = 80;
  const hold = (deg, ms) => { for (let k = 0; k < ms / dt; k++) { frames.push({ t, lm: pose(deg) }); t += dt; } };
  const move = (a, b, ms) => { const n = ms / dt; for (let k = 1; k <= n; k++) { frames.push({ t, lm: pose(a + (b - a) * k / n) }); t += dt; } };
  hold(5, 800);
  move(5, 140, 900); hold(140, 3400);
  move(140, 14, 900);
  move(14, 5, 2400);                 // creeping the last few degrees, as in build 109
  const stoppedAt = t;
  hold(5, 4000);
  const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
  let countedAt = null;
  for (const f of frames) { if (det.tick(f.lm, null, f) === 1 && countedAt === null) countedAt = f.t; }
  assert.ok(countedAt !== null, 'never counted');
  assert.ok(countedAt - stoppedAt >= elbow.HOLD_MS - 700, `counted ${countedAt - stoppedAt} ms after the arm stopped`);
});

test('leaving the bend after a brief pause does not count, and makes no sound', () => {
  const frames = []; let t = 0; const dt = 80;
  const hold = (deg, ms) => { for (let k = 0; k < ms / dt; k++) { frames.push({ t, lm: pose(deg) }); t += dt; } };
  const move = (a, b, ms) => { const n = ms / dt; for (let k = 1; k <= n; k++) { frames.push({ t, lm: pose(a + (b - a) * k / n) }); t += dt; } };
  hold(5, 800); move(5, 140, 900); hold(140, 500); move(140, 5, 900); hold(5, 4000);
  const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
  const cues = [];
  for (const f of frames) { det.tick(f.lm, null, f); let c; while ((c = det.takeCue())) cues.push(c); }
  assert.equal(det.count, 0);
  assert.deepEqual(cues, []);
});

test('one rep makes one ding, after the bend is held', () => {
  const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
  const cues = [];
  for (const f of session({ reps: 1 })) { det.tick(f.lm, null, f); let c; while ((c = det.takeCue())) cues.push(c); }
  assert.equal(det.count, 1);
  assert.deepEqual(cues, ['chime:go']);
});

const realWorld = (noise, holdMs) => test(`real-world tracking (noise ${noise}, ${holdMs}-${holdMs + 600} ms holds) still counts 3 reps`, () => {
  const run = () => {
    let t = 0; const fr = [];
    const push = (deg, shx, upper = 0) => { fr.push({ t, lm: pose(deg, { noise, shoulderX: shx, upperFwdDeg: upper }) }); t += 70 + Math.random() * 40; };
    const hold = (deg, ms, shx = 0.5, osc = 0) => { const t0 = t; while (t - t0 < ms) { const e = (t - t0) / 1000; push(deg + osc * Math.exp(-e * 1.5) * Math.sin(e * 7.5), shx + (Math.random() < 0.03 ? 0.1 : 0)); } };
    const move = (a, b, ms, shA, shB, upA, upB) => { const t0 = t; while (t - t0 < ms) { const k = (t - t0) / ms; push(a + (b - a) * k, shA + (shB - shA) * k, upA + (upB - upA) * k); } };
    hold(4, 1000);
    const h = () => holdMs + Math.random() * 600;
    for (let r = 0; r < 3; r++) { move(4, 145, 1000, 0.5, 0.47, 0, 12); hold(145, h(), 0.47); move(145, 4, 1000, 0.47, 0.5, 12, 0); hold(4, h(), 0.5, 7); }
    hold(4, 3000);   // standing straight, waiting for the last number
    return fr;
  };
  let full = 0;
  for (let i = 0; i < 10; i++) {
    const det = elbow.createRepDetector({ side: 'left', videoAspect: ASPECT });
    for (const f of run()) det.tick(f.lm, null, f);
    if (det.count === 3) full++;
  }
  assert.ok(full >= 9, `only ${full}/10 sessions counted all 3 reps`);
});
realWorld(0.005, 3000);
// Build 114: athletes count the hold on their own, often a bit short, and
// tracking can be jumpy. 2 s holds since build 116 (Anthony).
realWorld(0.005, 1500);
realWorld(0.01, 1500);

test('the saved-clip analysis measures reps after priming with the start position (page clock in minutes)', () => {
  const realPerf = globalThis.performance;
  globalThis.performance = { now: () => 600000 };
  try {
    const prime = [...Array(12)].map(() => pose(4));
    const r = elbow.analyzeView(session({ flex: 140, ext: 4 }), 'side', { side: 'left', videoAspect: ASPECT, primeFrames: prime });
    assert.equal(r.status, 'provisional_measurement', r.notes);
    assert.equal(r.repCount, 3);
  } finally { globalThis.performance = realPerf; }
});
