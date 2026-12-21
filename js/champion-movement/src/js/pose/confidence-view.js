// Confidence view — what the athlete sees WHILE a movement test is recording.
//
// Trial, going test by test (Anthony, Dec 4-5, 2026): squat, overhead reach,
// toe touch, step down, forward lunge, lateral lunge, rotation. Posture is not
// part of it. The measurements are good;
// the full skeleton drawn live is not: it jumps, mostly on the limbs facing
// away from the camera, and athletes read a jumpy picture as bad data.
//
// So during recording the full skeleton is not drawn. The athlete sees:
//   · only the lines the test measures (trunk, thigh, shin), held steady;
//   · a depth bar that fills as they go down;
//   · a "Tracking" light that is on only while those joints are really found;
//   · a tick on every counted rep.
// The full skeleton is drawn on the replay, where the whole recording is in
// hand and it can be cleaned up properly (pose/track-clean.js).
//
// DRAWING ONLY. Nothing here is stored, counted or scored. The rep counter
// and the analyzers still get the raw landmarks, exactly as before.

import { L } from './geometry.js';
import { cleanTrackForDisplay } from './track-clean.js';



const LEG = {
  left:  { sh: L.LEFT_SHOULDER,  hip: L.LEFT_HIP,  knee: L.LEFT_KNEE,  ankle: L.LEFT_ANKLE },
  right: { sh: L.RIGHT_SHOULDER, hip: L.RIGHT_HIP, knee: L.RIGHT_KNEE, ankle: L.RIGHT_ANKLE },
};
const ARM = {
  left:  { hip: L.LEFT_HIP,  sh: L.LEFT_SHOULDER,  elbow: L.LEFT_ELBOW,  wrist: L.LEFT_WRIST },
  right: { hip: L.RIGHT_HIP, sh: L.RIGHT_SHOULDER, elbow: L.RIGHT_ELBOW, wrist: L.RIGHT_WRIST },
};
const conf = p => (p ? (p.visibility ?? p.v ?? 1) : 0);
const finite = p => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visibility: Math.min(conf(a), conf(b)) });
const clamp01 = v => Math.min(1, Math.max(0, v));

// Joints must be at least this visible to count as "found".
export const LOCK_VISIBILITY = 0.5;

// ── Which leg faces the camera (side view) ───────────────────────────────────
// Decided from how visible each leg has been, and then held: the drawn leg
// must never hop from one side to the other mid-squat. It only changes when
// the other leg has been clearly better for a while (the athlete turned).
// `joints` says which joints to judge by: { left: [indices], right: [indices] }
// (the leg for a squat, the arm for an overhead reach).
const LEG_JOINTS = { left: [LEG.left.hip, LEG.left.knee, LEG.left.ankle], right: [LEG.right.hip, LEG.right.knee, LEG.right.ankle] };
const ARM_JOINTS = { left: [ARM.left.sh, ARM.left.elbow, ARM.left.wrist], right: [ARM.right.sh, ARM.right.elbow, ARM.right.wrist] };
export function makeNearSidePicker({ follow = 0.1, switchMargin = 0.15, joints = LEG_JOINTS } = {}) {
  let score = 0, side = null;       // score > 0: left more visible
  const legVis = (lm, s) => Math.min(...joints[s].map(i => conf(lm[i])));
  return {
    pick(lm) {
      const diff = legVis(lm, 'left') - legVis(lm, 'right');
      score = side === null ? diff : score + follow * (diff - score);
      if (side === null) side = score >= 0 ? 'left' : 'right';
      else if (side === 'left' && score < -switchMargin) side = 'right';
      else if (side === 'right' && score > switchMargin) side = 'left';
      return side;
    },
    reset() { score = 0; side = null; },
  };
}

// ── The measured lines ───────────────────────────────────────────────────────
// Returns the points to draw, as named joints, and the lines between them.
//   side view:  shoulder → hip → knee → ankle of the leg facing the camera.
//   front view: middle of shoulders → middle of hips, and both legs.
// Each point carries its visibility so the caller can tell found from guessed.
export function measuredFigure(lm, view, nearSide) {
  if (!lm || lm.length < 33) return null;
  if (view === 'side') {
    const j = LEG[nearSide === 'right' ? 'right' : 'left'];
    const points = { sh: lm[j.sh], hip: lm[j.hip], knee: lm[j.knee], ankle: lm[j.ankle] };
    return { points, lines: [['sh', 'hip'], ['hip', 'knee'], ['knee', 'ankle']], joints: ['hip', 'knee', 'ankle'], trunk: ['sh', 'hip'], anchor: 'hip', shown: [j.sh, j.hip, j.knee, j.ankle] };
  }
  const l = LEG.left, r = LEG.right;
  if (![l.sh, r.sh, l.hip, r.hip].every(i => finite(lm[i]))) return null;
  const points = {
    shMid: mid(lm[l.sh], lm[r.sh]), hipMid: mid(lm[l.hip], lm[r.hip]),
    lHip: lm[l.hip], lKnee: lm[l.knee], lAnkle: lm[l.ankle],
    rHip: lm[r.hip], rKnee: lm[r.knee], rAnkle: lm[r.ankle],
  };
  return {
    points,
    lines: [['shMid', 'hipMid'], ['lHip', 'rHip'], ['lHip', 'lKnee'], ['lKnee', 'lAnkle'], ['rHip', 'rKnee'], ['rKnee', 'rAnkle']],
    joints: ['lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [l.sh, r.sh, l.hip, r.hip, l.knee, r.knee, l.ankle, r.ankle],
  };
}

// True when every measured joint is really found in this frame.
// A figure may name the joints that must be found (`lockOn`); its other
// points are drawn when found and left off when not. Without `lockOn`, every
// point must be found.
export const pointFound = p => finite(p) && conf(p) >= LOCK_VISIBILITY;
export function figureLocked(figure) {
  if (!figure) return false;
  const need = figure.lockOn ? figure.lockOn.map(n => figure.points[n]) : Object.values(figure.points);
  return need.every(pointFound);
}

// ── Is the figure on the body at all? ────────────────────────────────────────
// Sometimes the tracker loses the athlete and reports a confident skeleton
// somewhere else in the room, or stretched from hip to hand (Anthony's
// overhead reach side view, Dec 4, 2026). Visibility alone does not catch
// that. A body does not change size or teleport, so each frame is compared
// with what the same athlete has measured over the test:
//   · the trunk line is not much longer than usual (and, from the side, where
//     it cannot foreshorten, not much shorter);
//   · no drawn line is far longer than usual;
//   · the hips are not far from where they have been.
// A frame that fails is treated as "not tracked": nothing is drawn from it.
const median = arr => { const a = arr.slice().sort((x, y) => x - y); return a[a.length >> 1]; };

// Sizes of one figure, in picture heights. `aspect` is width / height.
export function figureMeasure(figure, aspect = 1) {
  if (!figure) return null;
  const P = figure.points;
  // With `lockOn`, a line to a joint that is not found has no length to judge.
  const usable = p => finite(p) && (!figure.lockOn || pointFound(p));
  const len = ([a, b]) => (usable(P[a]) && usable(P[b]) ? Math.hypot((P[a].x - P[b].x) * aspect, P[a].y - P[b].y) : null);
  const anchor = P[figure.anchor];
  if (!finite(anchor)) return null;
  const trunk = len(figure.trunk);
  if (trunk == null) return null;
  return { trunk, ax: anchor.x * aspect, ay: anchor.y, lens: figure.lines.map(len) };
}

// The athlete's usual sizes, from frames where every joint was found.
export function figureReference(measures) {
  const ms = measures.filter(Boolean);
  if (ms.length < 5) return null;
  return {
    trunk: median(ms.map(m => m.trunk)),
    ax: median(ms.map(m => m.ax)), ay: median(ms.map(m => m.ay)),
    lens: ms[0].lens.map((_, i) => {
      const seen = ms.map(m => m.lens[i]).filter(v => v != null);
      return seen.length ? median(seen) : 0;
    }),
  };
}

export function measureTrusted(m, ref, view) {
  if (!m) return false;
  if (!ref || ref.trunk < 1e-4) return true;            // nothing to compare with yet
  if (m.trunk > 1.5 * ref.trunk) return false;
  if (view === 'side' && m.trunk < 0.5 * ref.trunk) return false;
  if (Math.hypot(m.ax - ref.ax, m.ay - ref.ay) > 1.5 * ref.trunk) return false;
  return m.lens.every((l, i) => l == null || l <= 1.7 * Math.max(ref.lens[i] || 0, 0.3 * ref.trunk));
}

// ── Squat depth, 0 (standing) → 1 (thigh parallel) ───────────────────────────
// How far the hip has come down toward knee height, from heights in the
// picture only: (knee height − hip height) against (ankle height − knee
// height). Standing, the thigh is about as tall as the shin (≈ 1). At
// parallel the hip is level with the knee (0). It reads the same from the
// front and from the side, and uses none of the points that jump.
// For the bar on screen only. Depth is SCORED by the squat analyzer.
const STANDING_RATIO = 0.95;
// Green a little later than the analyzer's cut-off (thigh within 5° of level),
// so the bar does not show green for a squat that is scored as short.
export const DEPTH_REACHED = 0.93;
export function squatDepthFraction(lm, view, nearSide) {
  if (!lm || lm.length < 33) return null;
  const sides = view === 'side' ? [nearSide === 'right' ? 'right' : 'left'] : ['left', 'right'];
  const vals = [];
  for (const s of sides) {
    const hip = lm[LEG[s].hip], knee = lm[LEG[s].knee], ankle = lm[LEG[s].ankle];
    if (![hip, knee, ankle].every(p => finite(p) && conf(p) >= 0.3)) continue;
    const shin = ankle.y - knee.y;
    if (shin <= 1e-4) continue;
    vals.push(clamp01(1 - ((knee.y - hip.y) / shin) / STANDING_RATIO));
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

// ── Overhead reach: arms and trunk only ──────────────────────────────────────
// The mirror of the squat (Anthony, Dec 4, 2026): nothing from the hips down.
//   side view:  hip → shoulder → elbow → wrist of the arm facing the camera.
//   front view: shoulder line, middle of shoulders → middle of hips, both arms.
// The hip is only where the trunk line ends; it gets no dot.
export function reachFigure(lm, view, nearSide) {
  if (!lm || lm.length < 33) return null;
  if (view === 'side') {
    const j = ARM[nearSide === 'right' ? 'right' : 'left'];
    const points = { hip: lm[j.hip], sh: lm[j.sh], elbow: lm[j.elbow], wrist: lm[j.wrist] };
    return { points, lines: [['hip', 'sh'], ['sh', 'elbow'], ['elbow', 'wrist']], joints: ['sh', 'elbow', 'wrist'], trunk: ['hip', 'sh'], anchor: 'hip', shown: [j.sh, j.elbow, j.wrist] };
  }
  const l = ARM.left, r = ARM.right;
  if (![l.sh, r.sh, l.hip, r.hip].every(i => finite(lm[i]))) return null;
  const points = {
    shMid: mid(lm[l.sh], lm[r.sh]), hipMid: mid(lm[l.hip], lm[r.hip]),
    lSh: lm[l.sh], lElbow: lm[l.elbow], lWrist: lm[l.wrist],
    rSh: lm[r.sh], rElbow: lm[r.elbow], rWrist: lm[r.wrist],
  };
  return {
    points,
    lines: [['shMid', 'hipMid'], ['lSh', 'rSh'], ['lSh', 'lElbow'], ['lElbow', 'lWrist'], ['rSh', 'rElbow'], ['rElbow', 'rWrist']],
    joints: ['lSh', 'rSh', 'lElbow', 'rElbow', 'lWrist', 'rWrist'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [l.sh, r.sh, l.elbow, r.elbow, l.wrist, r.wrist],
  };
}

// Reach, 0 (arms down) → 1 (arms straight overhead). For the bar only; the
// reach is SCORED by the overhead reach analyzer.
//
// Side view: the shoulder angle the analyzer scores, between the trunk
// (shoulder → hip) and the upper arm (shoulder → elbow): 0° with the arm by
// the side, 180° with the arm in line with the trunk. The bar turns green at
// the analyzer's own limit, 165°. `aspect` is picture width / height.
export const REACH_LIMIT_DEG = 165;
export function sideReachFraction(lm, nearSide, aspect = 1) {
  if (!lm || lm.length < 33) return null;
  const j = ARM[nearSide === 'right' ? 'right' : 'left'];
  const hip = lm[j.hip], sh = lm[j.sh], el = lm[j.elbow];
  if (![hip, sh, el].every(p => finite(p) && conf(p) >= 0.3)) return null;
  const ax = (hip.x - sh.x) * aspect, ay = hip.y - sh.y;
  const bx = (el.x - sh.x) * aspect, by = el.y - sh.y;
  const na = Math.hypot(ax, ay), nb = Math.hypot(bx, by);
  if (na < 1e-4 || nb < 1e-4) return null;
  const deg = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (na * nb)))) * 180 / Math.PI;
  return clamp01(deg / 180);
}

// Front view: the arms come forward toward the camera, so their angle cannot
// be read from the picture. Height can: how high each wrist is against that
// athlete's own arm length, from hanging straight down (0) to straight up (1).
// The arm length is learned from the athlete at the start of the test, while
// the arms hang (shoulder → elbow → wrist), never more than 1.3 trunks. The LOWER arm sets the bar: both must get up.
export const FRONT_REACH_REACHED = 0.96;   // wrists within about 20° of straight up
export function makeFrontReachMeter() {
  const armLen = { left: 0, right: 0 };
  return {
    fraction(lm, aspect = 1) {
      if (!lm || lm.length < 33) return null;
      const d = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
      const vals = [];
      for (const s of ['left', 'right']) {
        const j = ARM[s];
        const hip = lm[j.hip], sh = lm[j.sh], el = lm[j.elbow], wr = lm[j.wrist];
        if (![hip, sh, el, wr].every(p => finite(p) && conf(p) >= 0.5)) continue;
        const trunk = d(sh, hip);
        if (trunk < 1e-4) continue;
        // Learn only while the arm hangs (it is then flat to the camera), and
        // creep up toward a longer reading so one bad frame barely moves it.
        const seen = Math.min(d(sh, el) + d(el, wr), 1.3 * trunk);
        if (el.y > sh.y && wr.y > el.y) {
          armLen[s] = armLen[s] === 0 ? seen : armLen[s] + (seen > armLen[s] ? 0.2 : 0) * (seen - armLen[s]);
        }
        if (armLen[s] < 0.5 * trunk) continue;            // not measured yet
        vals.push(clamp01((sh.y + armLen[s] - wr.y) / (2 * armLen[s])));
      }
      return vals.length === 2 ? Math.min(...vals) : null;
    },
    reset() { armLen.left = 0; armLen.right = 0; },
  };
}

// ── Toe touch ────────────────────────────────────────────────────────────────
// The toe touch DRAWS the original full skeleton, live and on the replay,
// with the upper body left off once the athlete has folded (pose/draw.js,
// hideFoldedTrunk). Anthony, Dec 5 2026, after trying the measured lines and
// two spines: "it now looks way different from the rest. bring back the
// original model but allow the upper body segments disappear on the way
// down."
//
// It keeps the rest of the confidence view: the reach bar, the tracking
// light, the rep tick, and the check that the skeleton is on the body. The
// figure below is not drawn. It is only what that check and the light read:
//   side view:  trunk, leg and arm of the side facing the camera.
//   front view: both legs and both arms. Folded over, the hips and shoulders
//               are hidden behind the back, so only knees, ankles and wrists
//               have to be found.
export function toeTouchFigure(lm, view, nearSide) {
  if (!lm || lm.length < 33) return null;
  if (view === 'side') {
    const s = nearSide === 'right' ? 'right' : 'left';
    const g = LEG[s], a = ARM[s];
    const points = { sh: lm[a.sh], hip: lm[g.hip], knee: lm[g.knee], ankle: lm[g.ankle], elbow: lm[a.elbow], wrist: lm[a.wrist] };
    return {
      points,
      lines: [['hip', 'sh'], ['hip', 'knee'], ['knee', 'ankle'], ['sh', 'elbow'], ['elbow', 'wrist']],
      joints: ['sh', 'hip', 'knee', 'ankle', 'wrist'],
      trunk: ['sh', 'hip'], anchor: 'hip',
      shown: [a.sh, g.hip, g.knee, g.ankle, a.elbow, a.wrist],
    };
  }
  const l = LEG.left, r = LEG.right, la = ARM.left, ra = ARM.right;
  const points = {
    lHip: lm[l.hip], lKnee: lm[l.knee], lAnkle: lm[l.ankle],
    rHip: lm[r.hip], rKnee: lm[r.knee], rAnkle: lm[r.ankle],
    lSh: lm[la.sh], lElbow: lm[la.elbow], lWrist: lm[la.wrist],
    rSh: lm[ra.sh], rElbow: lm[ra.elbow], rWrist: lm[ra.wrist],
  };
  return {
    points,
    lines: [['lHip', 'lKnee'], ['lKnee', 'lAnkle'], ['rHip', 'rKnee'], ['rKnee', 'rAnkle'],
      ['lSh', 'lElbow'], ['lElbow', 'lWrist'], ['rSh', 'rElbow'], ['rElbow', 'rWrist']],
    joints: ['lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lWrist', 'rWrist'],
    lockOn: ['lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lWrist', 'rWrist'],
    // Size ruler and position check from the shin: it faces the camera and
    // does not move, while the trunk folds toward it.
    trunk: ['lKnee', 'lAnkle'], anchor: 'lAnkle',
    shown: [l.hip, r.hip, l.knee, r.knee, l.ankle, r.ankle, la.sh, ra.sh, la.elbow, ra.elbow, la.wrist, ra.wrist],
  };
}

// Toe reach, 0 (standing) → 1 (hands at the toes). The bar is the analyzer's
// own measure: how far the lowest hand point is above the lower toe, in shin
// lengths. Standing, that gap is about 1.8 shins. The bar turns green at the
// analyzer's "clean" cut-off, a gap of 0.15 of a shin. For the bar only; the
// reach is SCORED by the toe touch analyzer. `aspect` is width / height.
export const TOE_GAP_STANDING = 1.8;
export const TOE_GAP_CLEAN = 0.15;
export function toeGapShins(lm, aspect = 1) {
  if (!lm || lm.length < 33) return null;
  const ok = p => finite(p) && conf(p) >= 0.3;
  let hands = [L.LEFT_INDEX, L.RIGHT_INDEX, L.LEFT_PINKY, L.RIGHT_PINKY, L.LEFT_THUMB, L.RIGHT_THUMB].map(i => lm[i]).filter(ok);
  if (!hands.length) hands = [L.LEFT_WRIST, L.RIGHT_WRIST].map(i => lm[i]).filter(ok);
  const legs = [
    [lm[L.LEFT_KNEE], lm[L.LEFT_ANKLE], lm[L.LEFT_FOOT_INDEX]],
    [lm[L.RIGHT_KNEE], lm[L.RIGHT_ANKLE], lm[L.RIGHT_FOOT_INDEX]],
  ].filter(ps => ps.every(ok));
  if (!hands.length || !legs.length) return null;
  const shin = Math.max(...legs.map(([k, a]) => Math.hypot((k.x - a.x) * aspect, a.y - k.y)));
  if (shin < 0.03) return null;
  const toeY = Math.max(...legs.map(([, , t]) => t.y));
  const handY = Math.max(...hands.map(p => p.y));
  return (toeY - handY) / shin;
}
export function toeReachFraction(lm, aspect = 1) {
  const gap = toeGapShins(lm, aspect);
  return gap == null ? null : clamp01(1 - gap / TOE_GAP_STANDING);
}

// ── Step down ────────────────────────────────────────────────────────────────
// Squat-style lines: trunk and legs, no arms, no head, no feet. `stance` is
// the leg being tested (the one standing on the step).
//   front view: trunk (middle of shoulders → middle of hips), the hip line
//               (where a hip drop shows), the stance leg, and the free leg.
//   side view:  trunk and leg of the stance side only.
// In the front view the free leg reaches out toward the camera and is often
// half hidden, so it is drawn when it is found and left off when it is not;
// it never has to be found for tracking to hold.
export function stepDownFigure(lm, view, stance) {
  if (!lm || lm.length < 33) return null;
  const s = stance === 'right' ? 'right' : 'left', f = s === 'left' ? 'right' : 'left';
  const S = LEG[s], F = LEG[f];
  if (view === 'side') {
    // Stance leg only. The leg held out in front is not drawn from the side
    // (Anthony, Dec 5 2026: "we only care about the knee thats bending").
    const points = { sh: lm[S.sh], hip: lm[S.hip], knee: lm[S.knee], ankle: lm[S.ankle] };
    return {
      points,
      lines: [['sh', 'hip'], ['hip', 'knee'], ['knee', 'ankle']],
      joints: ['hip', 'knee', 'ankle'],
      slow: ['ankle'],                      // the planted foot: follows slowly
      trunk: ['sh', 'hip'], anchor: 'hip',
      shown: [S.sh, S.hip, S.knee, S.ankle],
    };
  }
  if (![LEG.left.sh, LEG.right.sh, LEG.left.hip, LEG.right.hip].every(i => finite(lm[i]))) return null;
  const points = {
    shMid: mid(lm[LEG.left.sh], lm[LEG.right.sh]), hipMid: mid(lm[LEG.left.hip], lm[LEG.right.hip]),
    hip: lm[S.hip], knee: lm[S.knee], ankle: lm[S.ankle],
    fHip: lm[F.hip], fKnee: lm[F.knee], fAnkle: lm[F.ankle],
  };
  return {
    points,
    lines: [['shMid', 'hipMid'], ['hip', 'fHip'], ['hip', 'knee'], ['knee', 'ankle'], ['fHip', 'fKnee'], ['fKnee', 'fAnkle']],
    joints: ['hip', 'fHip', 'knee', 'ankle', 'fKnee', 'fAnkle'],
    lockOn: ['shMid', 'hipMid', 'hip', 'fHip', 'knee', 'ankle'],
    slow: ['ankle'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [LEG.left.sh, LEG.right.sh, S.hip, F.hip, S.knee, S.ankle, F.knee, F.ankle],
  };
}

// ── Forward lunge ────────────────────────────────────────────────────────────
// Squat-style lines: trunk and both legs, no arms, head or feet. `lead` is the
// leg stepping forward (the side being tested).
//   front view: trunk, hip line, the lead leg, and the trail leg. The trail
//               leg is behind the body from the front, so it is drawn when it
//               is found and never needed for tracking.
//   side view:  the athlete stands with the TRAIL leg nearest the camera, so
//               the trunk is drawn on that side, with both legs. The side view
//               reads the front heel and the rear hip, so both are needed;
//               only the trail ankle, down by the floor, may drop out.
export function forwardLungeFigure(lm, view, lead) {
  if (!lm || lm.length < 33) return null;
  const a = lead === 'right' ? 'right' : 'left', b = a === 'left' ? 'right' : 'left';
  const A = LEG[a], B = LEG[b];                      // A = lead, B = trail
  if (view === 'side') {
    const points = { sh: lm[B.sh], hip: lm[B.hip], tKnee: lm[B.knee], tAnkle: lm[B.ankle], lHip: lm[A.hip], knee: lm[A.knee], ankle: lm[A.ankle] };
    return {
      points,
      lines: [['sh', 'hip'], ['hip', 'tKnee'], ['tKnee', 'tAnkle'], ['lHip', 'knee'], ['knee', 'ankle']],
      joints: ['hip', 'tKnee', 'tAnkle', 'knee', 'ankle'],
      lockOn: ['sh', 'hip', 'tKnee', 'lHip', 'knee', 'ankle'],
      trunk: ['sh', 'hip'], anchor: 'hip',
      shown: [B.sh, B.hip, B.knee, B.ankle, A.hip, A.knee, A.ankle],
    };
  }
  if (![LEG.left.sh, LEG.right.sh, LEG.left.hip, LEG.right.hip].every(i => finite(lm[i]))) return null;
  const points = {
    shMid: mid(lm[LEG.left.sh], lm[LEG.right.sh]), hipMid: mid(lm[LEG.left.hip], lm[LEG.right.hip]),
    hip: lm[A.hip], knee: lm[A.knee], ankle: lm[A.ankle],
    tHip: lm[B.hip], tKnee: lm[B.knee], tAnkle: lm[B.ankle],
  };
  return {
    points,
    lines: [['shMid', 'hipMid'], ['hip', 'tHip'], ['hip', 'knee'], ['knee', 'ankle'], ['tHip', 'tKnee'], ['tKnee', 'tAnkle']],
    joints: ['hip', 'tHip', 'knee', 'ankle', 'tKnee', 'tAnkle'],
    lockOn: ['shMid', 'hipMid', 'hip', 'tHip', 'knee', 'ankle'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [LEG.left.sh, LEG.right.sh, A.hip, B.hip, A.knee, A.ankle, B.knee, B.ankle],
  };
}

// Lunge depth for the bar: the analyzer's own measure, how far the front knee
// is below the hips, in trunk lengths (hips to shoulders, up and down in the
// picture). The analyzer calls the lunge deep enough at 0.70 or less. The
// athlete's own standing value is learned from the first frames, so the bar
// starts empty for everyone; it turns green at the analyzer's 0.70, which is
// always at the same mark, and is full at 0.45. For the bar only: depth is
// SCORED by the forward lunge analyzer, from the front view.
export const LUNGE_RATIO_DEEP_ENOUGH = 0.70;
export const LUNGE_RATIO_BAR_FULL = 0.45;
export const LUNGE_BAR_REACHED = 0.6;
export function lungeDepthRatio(lm, lead) {
  if (!lm || lm.length < 33) return null;
  const ls = lm[LEG.left.sh], rs = lm[LEG.right.sh], lh = lm[LEG.left.hip], rh = lm[LEG.right.hip];
  const knee = lm[LEG[lead === 'right' ? 'right' : 'left'].knee];
  if (![ls, rs, lh, rh, knee].every(p => finite(p) && conf(p) >= 0.1)) return null;
  const hipY = (lh.y + rh.y) / 2;
  const torso = Math.max(hipY - (ls.y + rs.y) / 2, 0.05);
  return (knee.y - hipY) / torso;
}
export function makeLungeDepthMeter({ baselineFrames = 8 } = {}) {
  let buf = [], standing = null;
  return {
    fraction(lm, view, lead) {
      const r = lungeDepthRatio(lm, lead);
      if (r == null) return null;
      if (standing === null) {
        buf.push(r);
        if (buf.length >= baselineFrames) {
          const sorted = buf.slice().sort((a, b) => a - b);
          // Never so close to the cut-off that the bar has no room to rise.
          standing = Math.max(sorted[sorted.length >> 1], LUNGE_RATIO_DEEP_ENOUGH + 0.1);
        }
        return 0;
      }
      if (r >= LUNGE_RATIO_DEEP_ENOUGH) return clamp01(LUNGE_BAR_REACHED * (standing - r) / (standing - LUNGE_RATIO_DEEP_ENOUGH));
      return clamp01(LUNGE_BAR_REACHED + (1 - LUNGE_BAR_REACHED) * (LUNGE_RATIO_DEEP_ENOUGH - r) / (LUNGE_RATIO_DEEP_ENOUGH - LUNGE_RATIO_BAR_FULL));
    },
    reset() { buf = []; standing = null; },
  };
}

// ── Lateral lunge ────────────────────────────────────────────────────────────
// Squat-style lines: trunk and legs, no arms, head or feet. `stride` is the leg
// stepping out sideways (the side being tested).
//   front view: trunk, hip line and both legs; both are in plain sight.
//   side view:  the step goes toward or away from the phone, so the legs sit
//               one behind the other. Only the trunk and the leg facing the
//               camera (`nearSide`) are drawn.
export function lateralLungeFigure(lm, view, stride, aspect, nearSide) {
  if (!lm || lm.length < 33) return null;
  if (view === 'side') {
    const N = LEG[nearSide === 'right' ? 'right' : 'left'];
    const points = { sh: lm[N.sh], hip: lm[N.hip], knee: lm[N.knee], ankle: lm[N.ankle] };
    return {
      points,
      lines: [['sh', 'hip'], ['hip', 'knee'], ['knee', 'ankle']],
      joints: ['hip', 'knee', 'ankle'],
      trunk: ['sh', 'hip'], anchor: 'hip',
      shown: [N.sh, N.hip, N.knee, N.ankle],
    };
  }
  const a = stride === 'right' ? 'right' : 'left', b = a === 'left' ? 'right' : 'left';
  const A = LEG[a], B = LEG[b];
  if (![LEG.left.sh, LEG.right.sh, A.hip, B.hip].every(i => finite(lm[i]))) return null;
  const points = {
    shMid: mid(lm[LEG.left.sh], lm[LEG.right.sh]), hipMid: mid(lm[A.hip], lm[B.hip]),
    hip: lm[A.hip], knee: lm[A.knee], ankle: lm[A.ankle],
    tHip: lm[B.hip], tKnee: lm[B.knee], tAnkle: lm[B.ankle],
  };
  return {
    points,
    lines: [['shMid', 'hipMid'], ['hip', 'tHip'], ['hip', 'knee'], ['knee', 'ankle'], ['tHip', 'tKnee'], ['tKnee', 'tAnkle']],
    joints: ['hip', 'tHip', 'knee', 'ankle', 'tKnee', 'tAnkle'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [LEG.left.sh, LEG.right.sh, A.hip, B.hip, A.knee, A.ankle, B.knee, B.ankle],
  };
}
// The lateral lunge bar shows the rep counter's own 0–1 measure (how far the
// athlete has lowered and stepped out), handed in by the test screen, so the
// bar and the counter can never disagree. It turns green at the counter's
// gate. That measure is worked out in the lateral lunge analyzer, not here.
export const LATERAL_LUNGE_REP_GATE = 0.55;

// ── Rotation ─────────────────────────────────────────────────────────────────
// Front view only, arms crossed over the chest. What the test reads is how far
// the shoulders turn, whether the hips turn with them, and the base. So: the
// shoulder line, the trunk, the hip line and both legs. No arms, no head.
// As the athlete turns, the shoulder line closes up, which is the turn itself.
export function rotationFigure(lm) {
  if (!lm || lm.length < 33) return null;
  const l = LEG.left, r = LEG.right;
  if (![l.sh, r.sh, l.hip, r.hip].every(i => finite(lm[i]))) return null;
  const points = {
    lSh: lm[l.sh], rSh: lm[r.sh], shMid: mid(lm[l.sh], lm[r.sh]), hipMid: mid(lm[l.hip], lm[r.hip]),
    lHip: lm[l.hip], rHip: lm[r.hip],
    lKnee: lm[l.knee], lAnkle: lm[l.ankle], rKnee: lm[r.knee], rAnkle: lm[r.ankle],
  };
  return {
    points,
    lines: [['lSh', 'rSh'], ['shMid', 'hipMid'], ['lHip', 'rHip'], ['lHip', 'lKnee'], ['lKnee', 'lAnkle'], ['rHip', 'rKnee'], ['rKnee', 'rAnkle']],
    joints: ['lSh', 'rSh', 'lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle'],
    trunk: ['shMid', 'hipMid'], anchor: 'hipMid',
    shown: [l.sh, r.sh, l.hip, r.hip, l.knee, r.knee, l.ankle, r.ankle],
  };
}

// Turn for the bar: the analyzer's own measure of rotation range, shoulder
// width across the picture over trunk height. It is widest standing square to
// the camera and shrinks as the shoulders turn. A turn that stops above 0.60
// is scored as limited rotation, so the bar turns green at 0.60. (The rep is
// counted earlier, at about 35 degrees of turn, by a different measure; the
// bar is about turning far enough, not about the count.) The athlete's own
// square-on value is learned from the first frames, so the bar starts empty;
// green is always at the same mark, and the bar is full at 0.20. For the bar
// only: the turn is SCORED by the rotation analyzer.
export const ROTATION_RATIO_ENOUGH = 0.60;
export const ROTATION_RATIO_BAR_FULL = 0.20;
export const ROTATION_BAR_REACHED = 0.7;
export function shoulderTurnRatio(lm) {
  if (!lm || lm.length < 33) return null;
  const ls = lm[LEG.left.sh], rs = lm[LEG.right.sh], lh = lm[LEG.left.hip], rh = lm[LEG.right.hip];
  if (![ls, rs, lh, rh].every(p => finite(p) && conf(p) >= 0.5)) return null;
  const torso = Math.abs((ls.y + rs.y) / 2 - (lh.y + rh.y) / 2);
  if (torso < 0.04) return null;
  return Math.abs(ls.x - rs.x) / torso;
}
export function makeRotationMeter({ baselineFrames = 8 } = {}) {
  let buf = [], square = null;
  return {
    fraction(lm) {
      const r = shoulderTurnRatio(lm);
      if (r == null) return null;
      if (square === null) {
        buf.push(r);
        if (buf.length >= baselineFrames) {
          const sorted = buf.slice().sort((a, b) => a - b);
          square = Math.max(sorted[sorted.length >> 1], ROTATION_RATIO_ENOUGH + 0.1);
        }
        return 0;
      }
      if (r > ROTATION_RATIO_ENOUGH) return clamp01(ROTATION_BAR_REACHED * (square - r) / (square - ROTATION_RATIO_ENOUGH)) - 1e-9;
      return clamp01(ROTATION_BAR_REACHED + (1 - ROTATION_BAR_REACHED) * (ROTATION_RATIO_ENOUGH - r) / (ROTATION_RATIO_ENOUGH - ROTATION_RATIO_BAR_FULL));
    },
    reset() { buf = []; square = null; },
  };
}

// ── Ankle dorsiflexion (follow-up test) ──────────────────────────────────────
// Half kneeling, tested side to the camera, front foot flat. The measure is
// the shin's angle from vertical, read from the knee and ankle only. So only
// the tested leg is drawn: thigh, shin and the foot. No trunk, head, arms or
// kneeling leg.
//   · The knee and ankle are what is measured, so they are what has to be
//     found. The hip, heel and toe are drawn when found, left off when not.
//   · The front foot is planted for the whole test: ankle, heel and toe follow
//     slowly, so the foot does not flicker (Anthony, Nov 29 2026).
export function ankleDfFigure(lm, view, tested) {
  if (!lm || lm.length < 33) return null;
  const s = tested === 'right' ? 'right' : 'left';
  const G = LEG[s], heel = s === 'left' ? L.LEFT_HEEL : L.RIGHT_HEEL, toe = s === 'left' ? L.LEFT_FOOT_INDEX : L.RIGHT_FOOT_INDEX;
  const points = { hip: lm[G.hip], knee: lm[G.knee], ankle: lm[G.ankle], heel: lm[heel], toe: lm[toe] };
  return {
    points,
    lines: [['hip', 'knee'], ['knee', 'ankle'], ['ankle', 'heel'], ['heel', 'toe']],
    joints: ['knee', 'ankle'],
    lockOn: ['knee', 'ankle'],
    slow: ['ankle', 'heel', 'toe'],
    // The shin is the size ruler: it is what the test is about and it is
    // always in sight.
    trunk: ['knee', 'ankle'], anchor: 'ankle',
    shown: [G.hip, G.knee, G.ankle, heel, toe],
  };
}
// The ankle test has no pass mark, so its bar has no green line. It shows how
// far the shin has come forward from where it started, full at this many
// degrees, with the live shin angle written under it.
export const ANKLE_DF_BAR_FULL_DEG = 40;

// ── A planted foot (step down, forward lunge) ───────────────────────────────────────────────
// On a step down the stance foot does not move. Two things the camera gets
// wrong can be put right from that one fact (Anthony, Dec 5 2026, from his
// own side-view recording). Both are for the DRAWING only.
//
// 1. "the skeleton tracking [jumped] from leg to leg". From the side the legs
//    overlap and the tracker now and then swaps which leg it calls left and
//    which right. The stance leg is the one whose ankle is on the planted
//    spot, so when the two ankles are clearly apart and the leg labelled
//    "free" is the one on that spot, the two legs are swapped back.
// 2. "the ankle landmark kept sliding up the shin at the bottom". The stance
//    ankle is drawn where it has been lately (it follows slowly), not where
//    one frame puts it.
//
// The planted spot is learned from the first frames of the recording.
const LEG_PAIRS = [
  [L.LEFT_HIP, L.RIGHT_HIP], [L.LEFT_KNEE, L.RIGHT_KNEE], [L.LEFT_ANKLE, L.RIGHT_ANKLE],
  [L.LEFT_HEEL, L.RIGHT_HEEL], [L.LEFT_FOOT_INDEX, L.RIGHT_FOOT_INDEX],
];
export function swapLegs(lm) {
  const out = lm.slice();
  for (const [a, b] of LEG_PAIRS) { out[a] = lm[b]; out[b] = lm[a]; }
  return out;
}
export function makeStanceKeeper({ learnFrames = 8, apart = 0.03, follow = 0.02 } = {}) {
  let buf = [], spot = null;
  return {
    // Returns lm, or a copy with the legs swapped back. `stance`: 'left' | 'right'.
    apply(lm, stance) {
      if (!lm || lm.length < 33) return lm;
      const s = stance === 'right' ? 'right' : 'left', f = s === 'left' ? 'right' : 'left';
      const sa = lm[LEG[s].ankle], fa = lm[LEG[f].ankle];
      if (!finite(sa) || !finite(fa)) return lm;
      if (!spot) {
        if (conf(sa) >= 0.3) buf.push({ x: sa.x, y: sa.y });
        if (buf.length >= learnFrames) {
          const med = k => { const v = buf.map(p => p[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
          spot = { x: med('x'), y: med('y') };
        }
        return lm;
      }
      const ds = Math.hypot(sa.x - spot.x, sa.y - spot.y), df = Math.hypot(fa.x - spot.x, fa.y - spot.y);
      const swapped = conf(fa) >= 0.3 && Math.hypot(sa.x - fa.x, sa.y - fa.y) > apart && df + apart < ds;
      const out = swapped ? swapLegs(lm) : lm;
      // The spot creeps after the stance ankle, so a real shuffle of the foot
      // is followed within a second or two, and a bad frame hardly moves it.
      const now = out[LEG[s].ankle];
      if (conf(now) >= 0.3) { spot.x += follow * (now.x - spot.x); spot.y += follow * (now.y - spot.y); }
      return out;
    },
    get spot() { return spot ? { ...spot } : null; },
    reset() { buf = []; spot = null; },
  };
}

// The same two repairs over a whole recording, for the replay. Returns a new
// track; the stored one is not changed. `ankleWindowMs`: the stance ankle is
// drawn at the middle value of its positions this far either side.
export function plantStanceTrack(frames, stance, { unswap = true, steadyAnkle = true, ankleWindowMs = 700 } = {}) {
  if (!Array.isArray(frames) || !frames.length) return frames;
  const keeper = makeStanceKeeper();
  const out = frames.map(f => ({ ...f, lm: unswap ? keeper.apply(f.lm, stance) : f.lm }));
  if (!steadyAnkle) return out;
  const idx = LEG[stance === 'right' ? 'right' : 'left'].ankle;
  const med = v => { const a = v.slice().sort((x, y) => x - y); return a[a.length >> 1]; };
  let lo = 0, hi = 0;
  return out.map((f, i) => {
    while (out[lo].t < f.t - ankleWindowMs) lo++;
    while (hi + 1 < out.length && out[hi + 1].t <= f.t + ankleWindowMs) hi++;
    const near = [];
    for (let k = lo; k <= hi; k++) { const p = out[k].lm[idx]; if (finite(p) && conf(p) >= 0.3 && Math.abs(out[k].t - f.t) <= ankleWindowMs) near.push(p); }
    if (near.length < 3 || !finite(f.lm[idx])) return f;
    const lm = f.lm.slice();
    lm[idx] = { ...f.lm[idx], x: med(near.map(p => p.x)), y: med(near.map(p => p.y)) };
    return { ...f, lm };
  });
}

// Step down depth for the bar. The step down is not scored on depth, so the
// bar shows the one thing depth decides: whether the rep counts. It is the
// rep counter's own measure, how far the hips have come down from standing,
// as a share of leg length (hip to stance ankle), with standing learned from
// the first frames. The rep counter starts a rep at 8% of leg length; the bar
// is full at twice that and turns green at the 8% mark, half way up.
// For the bar only: reps are COUNTED by the step down analyzer.
export const STEP_DOWN_REP_DESCENT = 0.08;
export const STEP_DOWN_BAR_FULL = 0.16;
export function makeStepDownMeter({ baselineFrames = 8 } = {}) {
  let buf = [], base = null;
  return {
    fraction(lm, view, stance) {
      if (!lm || lm.length < 33) return null;
      const lh = lm[LEG.left.hip], rh = lm[LEG.right.hip];
      const ankle = lm[LEG[stance === 'right' ? 'right' : 'left'].ankle];
      if (![lh, rh, ankle].every(p => finite(p) && conf(p) >= 0.1)) return null;
      const hipY = (lh.y + rh.y) / 2, legLen = ankle.y - hipY;
      if (legLen < 0.1) return null;
      if (!base) {
        buf.push({ hipY, legLen });
        if (buf.length >= baselineFrames) {
          base = { hipY: buf.reduce((a, b) => a + b.hipY, 0) / buf.length, legLen: buf.reduce((a, b) => a + b.legLen, 0) / buf.length };
        }
        return 0;
      }
      return clamp01(((hipY - base.hipY) / base.legLen) / STEP_DOWN_BAR_FULL);
    },
    reset() { buf = []; base = null; },
  };
}

// ── T-spine rotation (follow-up test) ────────────────────────────────────────
// On all fours, filmed from the head end, hand on the temple. The measure is
// the tilt of the shoulder line, read from the two shoulders only (Anthony,
// Nov 16 2026: shoulders only, elbow and wrist taken out). So that is all
// that is drawn: the shoulder line with a dot on each shoulder, over a thin
// level line through its middle so the turn can be seen against something
// that does not move. No head, arms, trunk or legs.
//   · In this position the tracker is less sure of the shoulders than on a
//     standing athlete. The rep counter accepts them from 0.3 (its REP_VISIBILITY
//     in the T-spine analyzer), so the drawing does too: the light
//     must not say "Stay in frame" while reps are being counted.
export const TSPINE_FOUND_VISIBILITY = 0.3;
export function tspineFigure(lm, view, tested, aspect = 1) {
  if (!lm || lm.length < 33) return null;
  const s = tested === 'right' ? 'right' : 'left';
  const found = p => (finite(p) && conf(p) >= TSPINE_FOUND_VISIBILITY ? { ...p, visibility: 1 } : p);
  const sh = found(lm[ARM[s].sh]), other = found(lm[ARM[s === 'left' ? 'right' : 'left'].sh]);
  if (!finite(sh) || !finite(other)) return null;
  // Level guide: as long as the shoulder line, flat, through its middle.
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const half = Math.hypot(sh.x - other.x, (sh.y - other.y) / a) / 2;
  const cx = (sh.x + other.x) / 2, cy = (sh.y + other.y) / 2;
  const visibility = Math.min(conf(sh), conf(other)) >= 1 ? 1 : 0;
  const points = {
    sh, other,
    levelA: { x: cx - half, y: cy, visibility }, levelB: { x: cx + half, y: cy, visibility },
  };
  return {
    points,
    lines: [['sh', 'other']],
    guides: [['levelA', 'levelB']],
    joints: ['sh', 'other'],
    lockOn: ['sh', 'other'],
    // The shoulder line is the size ruler: the turn is about the line of
    // sight, so its length in the picture does not change with the turn.
    trunk: ['sh', 'other'], anchor: 'other',
    shown: [L.LEFT_SHOULDER, L.RIGHT_SHOULDER],
  };
}
// No pass mark on this test, so no green line. The bar shows how far the
// shoulders have turned from the start position, full at this many degrees,
// with the live rotation written under it.
export const TSPINE_BAR_FULL_DEG = 60;
const SHOULDER_JOINTS = { left: [L.LEFT_SHOULDER], right: [L.RIGHT_SHOULDER] };

// ── Hip rotation (follow-up test) ────────────────────────────────────────────
// Seated tall on a table facing the phone, lower legs hanging. The measure is
// the tested shin's angle from vertical as the foot swings in (external
// rotation) and out (internal rotation). So only that shin is drawn, knee to
// ankle, against a thin plumb line hanging from the knee. No trunk, arms,
// thighs or resting leg.
//   · The thigh stays on the table, so the knee (and the plumb line hanging
//     from it) follows slowly and the shin swings from a still point.
//   · As on the T-spine test, the knee and ankle count as found from the
//     level the rep counter accepts them (0.3), so the light does not say
//     "Stay in frame" while reps are being counted.
export const HIP_ROTATION_FOUND_VISIBILITY = 0.3;
export function hipRotationFigure(lm, view, tested, aspect = 1) {
  if (!lm || lm.length < 33) return null;
  const G = LEG[tested === 'right' ? 'right' : 'left'];
  const found = p => (finite(p) && conf(p) >= HIP_ROTATION_FOUND_VISIBILITY ? { ...p, visibility: 1 } : p);
  const knee = found(lm[G.knee]), ankle = found(lm[G.ankle]);
  if (!finite(knee) || !finite(ankle)) return null;
  // Plumb line: straight down from the knee, as long as the shin on screen.
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const shin = Math.hypot((ankle.x - knee.x) * a, ankle.y - knee.y);
  const visibility = Math.min(conf(knee), conf(ankle)) >= 1 ? 1 : 0;
  const points = { knee, ankle, plumb: { x: knee.x, y: knee.y + shin, visibility } };
  return {
    points,
    lines: [['knee', 'ankle']],
    guides: [['knee', 'plumb']],
    joints: ['knee', 'ankle'],
    lockOn: ['knee', 'ankle'],
    slow: ['knee', 'plumb'],
    // The shin is the size ruler: it swings across the picture, so its
    // length on screen does not change with the rotation.
    trunk: ['knee', 'ankle'], anchor: 'knee',
    shown: [G.knee, G.ankle],
  };
}
// No pass mark on this test, so no green line. The bar shows how far the
// shin has swung from the start position, either way, full at this many
// degrees, with the live angle written under it.
export const HIP_ROTATION_BAR_FULL_DEG = 45;

// ── Elbow bend & straighten (Tommy John app) ─────────────────────────────────
// Standing, tested side to the camera. The measure is the elbow angle, so
// only that arm is drawn, shoulder to elbow to wrist, with a thin line down
// the side of the trunk (shoulder to hip) to show the upper arm staying by
// the side. No head, legs or far arm.
//   · Joints count as found from the level the rep counter accepts them
//     (0.3), as on the T-spine and hip tests.
//   · The trunk line is the size ruler: from the side it does not
//     foreshorten as the arm moves.
export const ELBOW_FOUND_VISIBILITY = 0.3;
export function elbowFigure(lm, view, tested) {
  if (!lm || lm.length < 33) return null;
  const A = ARM[tested === 'right' ? 'right' : 'left'];
  const found = p => (finite(p) && conf(p) >= ELBOW_FOUND_VISIBILITY ? { ...p, visibility: 1 } : p);
  const sh = found(lm[A.sh]), elbow = found(lm[A.elbow]), wrist = found(lm[A.wrist]), hip = found(lm[A.hip]);
  if (![sh, elbow, wrist, hip].every(finite)) return null;
  return {
    points: { sh, elbow, wrist, hip },
    lines: [['sh', 'elbow'], ['elbow', 'wrist']],
    guides: [['sh', 'hip']],
    joints: ['elbow', 'wrist'],
    lockOn: ['sh', 'elbow', 'wrist', 'hip'],
    slow: ['hip'],
    trunk: ['sh', 'hip'], anchor: 'sh',
    shown: [A.sh, A.elbow, A.wrist],
    // Goniometer (Anthony, Dec 20, 2026, from the Training app): at the
    // elbow, from the upper arm's straight line on through the elbow to the
    // forearm, so 0° is straight and the wedge grows as the elbow bends.
    gonio: { at: 'elbow', ref: 'extend', from: 'sh', to: 'wrist' },
  };
}
// No pass mark, so no green line. The bar shows how far the elbow has bent
// from the start position, full at this many degrees, with the live angle
// written under it.
export const ELBOW_BAR_FULL_DEG = 150;

// ── What each test shows ─────────────────────────────────────────────────────
// figure(lm, view, side, aspect, nearSide)
//                             → the lines to draw (and what tracking is judged on).
//                               `side` is the leg being tested on a per-leg test,
//                               otherwise the side of the body facing the camera;
//                               `nearSide` is always the side facing the camera.
// fullSkeleton                → draw the original full skeleton, not the figure
// makeMeter()                 → { fraction(lm, view, nearSide, aspect), reset() } for the bar
// reached(view)               → where on the bar it turns green (null: no pass mark)
// label                       → the word under the bar
// nearJoints                  → which joints decide the side facing the camera
export const CONFIDENCE_VIEWS = {
  squat: {
    label: 'DEPTH',
    nearJoints: LEG_JOINTS,
    figure: measuredFigure,
    reached: () => DEPTH_REACHED,
    makeMeter: () => ({ fraction: (lm, view, near) => squatDepthFraction(lm, view, near), reset() {} }),
  },
  ankle_dorsiflexion: {
    plantedLeg: tested => tested,           // the front foot stays flat on the floor
    steadyPlantedAnkle: true,
    barFromRepMetric: true,                 // the bar is the analyzer's live shin angle
    barFromStart: ANKLE_DF_BAR_FULL_DEG,    // shown as degrees gained from the start position
    barReadout: v => `${Math.round(v)}°`,   // and written out under the bar
    label: 'SHIN',
    nearJoints: LEG_JOINTS,
    figure: ankleDfFigure,
    reached: () => null,                    // no pass mark on this test
    makeMeter: () => ({ fraction: () => null, reset() {} }),
  },
  hip_rotation: {
    barFromRepMetric: true,                 // the bar is the analyzer's live shin angle
    barFromStart: HIP_ROTATION_BAR_FULL_DEG, // shown as degrees swung from the start position
    // The analyzer's angle is signed (out + / in -); the rep badge already
    // says which block (Ext / Int) is being counted, so only the size is shown.
    barReadout: v => `${Math.round(Math.abs(v))}°`,
    label: 'HIP',
    nearJoints: LEG_JOINTS,
    figure: hipRotationFigure,
    reached: () => null,                    // no pass mark on this test
    makeMeter: () => ({ fraction: () => null, reset() {} }),
  },
  elbow_rom: {
    barFromRepMetric: true,                 // the bar is the analyzer's live elbow bend
    barFromStart: ELBOW_BAR_FULL_DEG,       // shown as degrees bent from the start position
    barReadout: v => `${Math.round(Math.max(0, v))}°`,
    label: 'BEND',
    nearJoints: ARM_JOINTS,
    figure: elbowFigure,
    reached: () => null,                    // no pass mark on this test
    makeMeter: () => ({ fraction: () => null, reset() {} }),
  },
  tspine_rotation: {
    barFromRepMetric: true,                 // the bar is the analyzer's live shoulder rotation
    barFromStart: TSPINE_BAR_FULL_DEG,      // shown as degrees gained from the start position
    barReadout: v => `${Math.round(v)}°`,   // and written out under the bar
    label: 'TURN',
    nearJoints: SHOULDER_JOINTS,
    figure: tspineFigure,
    reached: () => null,                    // no pass mark on this test
    makeMeter: () => ({ fraction: () => null, reset() {} }),
  },
  rotation: {
    label: 'TURN',
    nearJoints: LEG_JOINTS,
    figure: rotationFigure,
    reached: () => ROTATION_BAR_REACHED,
    makeMeter: makeRotationMeter,
  },
  lateral_lunge: {
    barFromRepMetric: true,                 // the bar is the rep counter's own measure
    label: 'DEPTH',
    nearJoints: LEG_JOINTS,
    figure: lateralLungeFigure,
    reached: () => LATERAL_LUNGE_REP_GATE,
    makeMeter: () => ({ fraction: () => null, reset() {} }),
  },
  forward_lunge: {
    // The trail foot stays where it is while the lead foot steps out and back.
    plantedLeg: lead => (lead === 'right' ? 'left' : 'right'),
    label: 'DEPTH',
    nearJoints: LEG_JOINTS,
    figure: forwardLungeFigure,
    reached: () => LUNGE_BAR_REACHED,
    makeMeter: makeLungeDepthMeter,
  },
  step_down: {
    plantedLeg: stance => stance,           // stance foot stays put: see makeStanceKeeper
    steadyPlantedAnkle: true,               // and its ankle is drawn where it has been
    label: 'DEPTH',
    nearJoints: LEG_JOINTS,
    figure: stepDownFigure,
    reached: () => STEP_DOWN_REP_DESCENT / STEP_DOWN_BAR_FULL,
    makeMeter: makeStepDownMeter,
  },
  hinge: {                                  // toe touch
    fullSkeleton: true,                     // draws the original skeleton, not the figure
    label: 'REACH',
    nearJoints: LEG_JOINTS,
    figure: toeTouchFigure,
    reached: () => 1 - TOE_GAP_CLEAN / TOE_GAP_STANDING,
    makeMeter: () => ({ fraction: (lm, view, near, aspect) => toeReachFraction(lm, aspect), reset() {} }),
  },
  overhead_reach: {
    label: 'REACH',
    nearJoints: ARM_JOINTS,
    figure: reachFigure,
    reached: view => (view === 'side' ? REACH_LIMIT_DEG / 180 : FRONT_REACH_REACHED),
    makeMeter: () => {
      const front = makeFrontReachMeter();
      return {
        fraction: (lm, view, near, aspect) => (view === 'side' ? sideReachFraction(lm, near, aspect) : front.fraction(lm, aspect)),
        reset: () => front.reset(),
      };
    },
  },
};
export const CONFIDENCE_VIEW_TESTS = new Set(Object.keys(CONFIDENCE_VIEWS));

// ── Steady lines ─────────────────────────────────────────────────────────────
// Each drawn point follows its joint with a short glide, and three things
// keep it from ever jumping:
//   · a joint that is not found this frame stays where it was;
//   · a single-frame leap (further than `leap` of the picture) is not
//     believed until the joint is still there on the next frame;
//   · small shimmer is averaged out, a real movement is followed quickly.
// `t` is in milliseconds. Points are {x, y} in 0–1 picture coordinates.
export function makeLineSteadier({ tauMs = 90, leap = 0.12, resetMs = 600, slowTauMs = 900 } = {}) {
  let prev = {}, pending = {}, prevT = 0;
  return {
    // `slow`: names of points that do not really move (a planted foot). They
    // glide with a long time constant and no speed-up, so a slide is damped.
    steady(points, t, slow = null) {
      if (t - prevT > resetMs) { prev = {}; pending = {}; }
      const dt = prevT ? Math.max(1, t - prevT) : 0;
      const out = {};
      for (const [name, p] of Object.entries(points)) {
        const q = prev[name];
        const found = finite(p) && conf(p) >= LOCK_VISIBILITY;
        if (!found) { if (q) out[name] = q; continue; }
        if (!q) { out[name] = { x: p.x, y: p.y }; continue; }
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d > leap) {
          const w = pending[name];
          if (!w || Math.hypot(p.x - w.x, p.y - w.y) > leap / 2) {
            pending[name] = { x: p.x, y: p.y };      // wait one frame
            out[name] = q; continue;
          }
        }
        delete pending[name];
        // Faster follow the further the joint has moved (no lag on a real
        // descent), slower when it has barely moved (no shimmer at rest).
        const isSlow = !!slow && slow.includes(name);
        const base = 1 - Math.exp(-dt / (isSlow ? slowTauMs : tauMs));
        const a = isSlow ? base : Math.min(1, base + (1 - base) * Math.min(1, d / 0.04));
        out[name] = { x: q.x + a * (p.x - q.x), y: q.y + a * (p.y - q.y) };
      }
      prev = out; prevT = t;
      return out;
    },
    reset() { prev = {}; pending = {}; prevT = 0; },
  };
}

// Time-based glide for one number (the depth bar).
export function makeValueGlide({ tauMs = 110 } = {}) {
  let v = null, prevT = 0;
  return {
    next(raw, t) {
      if (raw == null || !Number.isFinite(raw)) return v;
      if (v === null || t - prevT > 800) v = raw;
      else v += (1 - Math.exp(-Math.max(1, t - prevT) / tauMs)) * (raw - v);
      prevT = t;
      return v;
    },
    reset() { v = null; prevT = 0; },
  };
}

// ── Drawing ──────────────────────────────────────────────────────────────────
// White lines with a dark edge and brand-red joints, the same look as the
// full skeleton (pose/draw.js). `strength` 0–1 fades the whole figure: it
// drops while tracking is lost, so a held line never passes for a live one.
export function drawMeasuredLines(ctx, figure, pts, w, h, { strength = 1, reached = false, gonio = null } = {}) {
  if (!figure || strength <= 0.02) return;
  const u = Math.max(0.5, Math.min(w, h) / 390);
  const at = n => (pts[n] ? [pts[n].x * w, pts[n].y * h] : null);
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.globalAlpha = Math.min(1, strength);
  for (const [width, color] of [[8 * u, 'rgba(10,12,16,.55)'], [4 * u, reached ? '#4ade80' : '#ffffff']]) {
    ctx.lineWidth = width; ctx.strokeStyle = color;
    for (const [a, b] of figure.lines) {
      const pa = at(a), pb = at(b);
      if (!pa || !pb) continue;
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
    }
  }
  // Guides: thin reference lines that are not part of the body (the level
  // line on the T-spine test). Drawn under the joints, never coloured.
  if (figure.guides) {
    ctx.lineWidth = 2 * u; ctx.strokeStyle = 'rgba(255,255,255,.7)';
    for (const [a, b] of figure.guides) {
      const pa = at(a), pb = at(b);
      if (!pa || !pb) continue;
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
    }
  }
  if (gonio && figure.gonio) drawGonio(ctx, figure.gonio, at, u, w, h, gonio);
  for (const n of figure.joints) {
    const p = at(n);
    if (!p) continue;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(p[0], p[1], 6.5 * u, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.arc(p[0], p[1], 4 * u, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

// ── Goniometer ───────────────────────────────────────────────────────────────
// Mike, Dec 20, 2026, after trying Apple's new Health assessments: "almost
// like they had an on-screen goniometer". Ours, in Champion's own style (not
// a copy of Apple's: Anthony, Dec 20): a red wedge drawn AT the measured
// joint, from the reference line (trunk, plumb line or level) to the moving
// segment, with the live angle in large type beside it. Green once a test
// with a pass mark reaches it. Live screen only; drawing only.
//   spec: { at, to, ref, passAt? } — `at` and `to` are figure points; `ref`
//   is a figure point, 'up' (straight up), 'level' (flat, toward `to`) or
//   'extend' (the line from `from` carried on through `at`; TJ elbow test).
//   opts: { text?, mirrored? } — the readout to print (without it the drawn
//   angle is); mirrored when the canvas is shown flipped (front camera).
export function gonioAngle(spec, at) {
  const o = at(spec.at), p = at(spec.to);
  if (!o || !p) return null;
  let r;
  if (spec.ref === 'up') r = [o[0], o[1] - 1];
  else if (spec.ref === 'extend') { const f = at(spec.from); if (!f) return null; r = [2 * o[0] - f[0], 2 * o[1] - f[1]]; }
  else if (spec.ref === 'level') r = [o[0] + (p[0] >= o[0] ? 1 : -1), o[1]];
  else r = at(spec.ref);
  if (!r) return null;
  const a = Math.atan2(r[1] - o[1], r[0] - o[0]), b = Math.atan2(p[1] - o[1], p[0] - o[0]);
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return { o, a, d, deg: Math.abs(d) * 180 / Math.PI };
}
function drawGonio(ctx, spec, at, u, w, h, opts = {}) {
  const g = gonioAngle(spec, at);
  if (!g) return;
  const rad = 44 * u;
  const pass = Number.isFinite(spec.passAt) && g.deg >= spec.passAt;
  const tone = pass ? '74,222,128' : '220,38,38';
  ctx.save();
  ctx.setLineDash?.([]);
  // Wedge.
  ctx.beginPath(); ctx.moveTo(g.o[0], g.o[1]);
  ctx.arc(g.o[0], g.o[1], rad, g.a, g.a + g.d, g.d < 0); ctx.closePath();
  ctx.fillStyle = `rgba(${tone},.28)`; ctx.fill();
  // Rim, with a dark edge so it reads on any background.
  for (const [lw, col] of [[6 * u, 'rgba(10,12,16,.5)'], [3 * u, `rgb(${tone})`]]) {
    ctx.lineWidth = lw; ctx.strokeStyle = col; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(g.o[0], g.o[1], rad, g.a, g.a + g.d, g.d < 0); ctx.stroke();
  }
  // Readout, just outside the middle of the arc, kept on screen.
  const mid = g.a + g.d / 2;
  const text = opts.text || `${Math.round(g.deg)}°`;
  ctx.font = `800 ${Math.round(30 * u)}px -apple-system,BlinkMacSystemFont,sans-serif`;
  const tw = ctx.measureText(text).width, th = 30 * u;
  let tx = g.o[0] + Math.cos(mid) * (rad + 14 * u + tw / 2), ty = g.o[1] + Math.sin(mid) * (rad + 14 * u + th / 2);
  tx = Math.max(tw / 2 + 8 * u, Math.min(w - tw / 2 - 8 * u, tx));
  ty = Math.max(th / 2 + 8 * u, Math.min(h - th / 2 - 8 * u, ty));
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 6 * u; ctx.strokeStyle = 'rgba(10,12,16,.7)'; ctx.lineJoin = 'round';
  // The front-camera view is flipped on screen (CSS scaleX(-1)), which
  // turned the number backward (Anthony, Dec 21, 2026). Flip the text back
  // around its own centre so it reads normally; the wedge stays on the joint.
  if (opts.mirrored) { ctx.translate(tx, ty); ctx.scale(-1, 1); tx = 0; ty = 0; }
  ctx.strokeText(text, tx, ty);
  ctx.fillStyle = pass ? '#4ade80' : '#ffffff';
  ctx.fillText(text, tx, ty);
  ctx.restore();
}

// ── Replay ───────────────────────────────────────────────────────────────────
// The replay shows the same measured lines as the live view, not the full
// skeleton (Anthony, Dec 4, 2026: "precisely why we are moving away from the
// full body model"). Using the whole recording:
//   · the side facing the camera is chosen once;
//   · every frame is checked: joints found, and the figure on the body;
//   · frames that fail are left out and the path repaired across short gaps
//     (pose/track-clean.js);
//   · where tracking was lost for longer than `bridgeMs`, nothing is drawn.
// frames: [{ t, lm }]. Returns null for a test that is not in the trial.
export function prepareReplay(frames, testId, view, aspect = 1, { bridgeMs = 250, side = null } = {}) {
  const cfg = CONFIDENCE_VIEWS[testId];
  if (!cfg || !Array.isArray(frames) || !frames.length) return null;
  let l = 0, r = 0;
  for (const f of frames) {
    l += Math.min(...cfg.nearJoints.left.map(i => conf(f.lm[i])));
    r += Math.min(...cfg.nearJoints.right.map(i => conf(f.lm[i])));
  }
  // A per-leg test says which leg was tested; otherwise the side facing the
  // camera is judged from how well each was seen.
  const seenBest = l >= r ? 'left' : 'right';      // the side facing the camera
  const near = side === 'left' || side === 'right' ? side : seenBest;
  const figureOf = lm => cfg.figure(lm, view, near, aspect, seenBest);
  // Planted stance foot (step down): put swapped legs back (side view) and
  // steady the stance ankle, before anything is judged or repaired.
  if (cfg.plantedLeg && (side === 'left' || side === 'right')) {
    frames = plantStanceTrack(frames, cfg.plantedLeg(side), { unswap: view === 'side', steadyAnkle: !!cfg.steadyPlantedAnkle });
  }

  const figs = frames.map(f => figureOf(f.lm));
  const found = figs.map(figureLocked);
  const measures = figs.map((fig, i) => (found[i] ? figureMeasure(fig, aspect) : null));
  // The reference must come from a body, not from the lost frames. Take the
  // usual sizes, drop the frames that do not fit them, and take them again.
  let ref = figureReference(measures);
  if (ref) ref = figureReference(measures.filter(m => measureTrusted(m, ref, view))) || ref;
  const trusted = measures.map(m => !!m && !!ref && measureTrusted(m, ref, view));

  // Leave the untrusted frames out of the repair, so a lost frame is bridged
  // from its good neighbours instead of being averaged in.
  const masked = frames.map((f, i) => (trusted[i] ? f : { ...f, lm: f.lm.map(p => ({ ...p, visibility: 0 })) }));
  const cleaned = cleanTrackForDisplay(masked, { minFoundShare: 0.3 });

  // A frame is drawn if it is trusted, or sits in a short gap between two.
  const n = frames.length, since = new Array(n), until = new Array(n);
  let last = -Infinity;
  for (let i = 0; i < n; i++) { if (trusted[i]) last = frames[i].t; since[i] = frames[i].t - last; }
  let next = Infinity;
  for (let i = n - 1; i >= 0; i--) { if (trusted[i]) next = frames[i].t; until[i] = next - frames[i].t; }
  const drawable = trusted.map((ok, i) => ok || (since[i] <= bridgeMs && until[i] <= bridgeMs));

  return { near, trusted, drawable, frames: cleaned, figureOf, fullSkeleton: !!cfg.fullSkeleton };
}
