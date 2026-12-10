import { L, visible } from './geometry.js';

// ── Display-only landmark smoother ───────────────────────────────────────────
// EMA over landmark positions to kill the frame-to-frame jitter that makes the
// live overlay look shaky. FOR RENDERING ONLY — the raw landmarks must still
// be stored and analyzed, otherwise smoothing would blunt real compensations
// (and the analyzers already run their own EMA on derived metrics).
// alpha: higher = more responsive, lower = smoother. resetMs: if the gap since
// the previous frame exceeds this (tracking dropout, view change), the
// smoother snaps to the new pose instead of gliding across the screen.
//
// adaptiveDist (optional): makes the smoothing depend on how far a joint moved
// since the last drawn frame, as a fraction of the picture. A joint that moved
// this far or more is drawn where it was detected (no lag on a real movement);
// a joint that barely moved is held close to its last position, which is what
// removes the shimmer. In between it scales. Without it, alpha is fixed.
export function makeDisplaySmoother({ alpha = 0.55, resetMs = 400, adaptiveDist = 0 } = {}) {
  let prev = null, prevT = 0;
  return {
    smooth(lm, t = performance.now()) {
      if (!lm || lm.length < 33) { prev = null; return lm; }
      if (!prev || prev.length !== lm.length || (t - prevT) > resetMs) {
        prev = lm.map(p => ({ ...p }));
        prevT = t;
        return prev;
      }
      const out = new Array(lm.length);
      for (let i = 0; i < lm.length; i++) {
        const p = lm[i], q = prev[i];
        let a = alpha;
        if (adaptiveDist > 0) {
          const moved = Math.hypot(p.x - q.x, p.y - q.y) / adaptiveDist;
          a = Math.min(1, alpha + (1 - alpha) * moved);
        }
        out[i] = {
          ...p,
          x: a * p.x + (1 - a) * q.x,
          y: a * p.y + (1 - a) * q.y,
          z: p.z != null && q.z != null ? a * p.z + (1 - a) * q.z : p.z,
        };
      }
      prev = out;
      prevT = t;
      return out;
    },
    reset() { prev = null; prevT = 0; },
  };
}

// ── Live tracking overlay — "Champion" style ─────────────────────────────────
// Crisp white limbs with a dark edge (reads on bright and dark backgrounds),
// a lightly shaded torso, a head outline, and white-ringed red joints in the
// app's brand red. Plain canvas strokes — no shadowBlur, which is slow on iOS
// at camera frame rate.
//
// Confidence-based alpha is kept: a joint at 0.5 visibility renders faint,
// one at 0.95 solid, so the athlete sees at a glance which parts the tracker
// trusts — a fading ankle says "fix your framing" better than any prompt.
const I = {
  nose: L.NOSE, lEar: L.LEFT_EAR, rEar: L.RIGHT_EAR,
  lSh: L.LEFT_SHOULDER, rSh: L.RIGHT_SHOULDER, lEl: L.LEFT_ELBOW, rEl: L.RIGHT_ELBOW,
  lWr: L.LEFT_WRIST, rWr: L.RIGHT_WRIST, lHip: L.LEFT_HIP, rHip: L.RIGHT_HIP,
  lKn: L.LEFT_KNEE, rKn: L.RIGHT_KNEE, lAn: L.LEFT_ANKLE, rAn: L.RIGHT_ANKLE,
  lFt: L.LEFT_FOOT_INDEX, rFt: L.RIGHT_FOOT_INDEX,
  lHeel: L.LEFT_HEEL, rHeel: L.RIGHT_HEEL,
};
const LIMB_CHAINS = [
  [I.lSh, I.lEl, I.lWr], [I.rSh, I.rEl, I.rWr],
  [I.lHip, I.lKn, I.lAn, I.lFt], [I.rHip, I.rKn, I.rAn, I.rFt],
];
const JOINTS = [I.lSh, I.rSh, I.lEl, I.rEl, I.lWr, I.rWr, I.lHip, I.rHip, I.lKn, I.rKn, I.lAn, I.rAn];
const TORSO = [I.lSh, I.rSh, I.rHip, I.lHip];
const BRAND_RED = '#dc2626';

// ── Half-kneeling legs (ankle dorsiflexion test) ─────────────────────────────
// The standard figure draws each foot as one line from the ankle to the toe
// point. In half kneeling that reads wrong on both legs (Anthony, Nov 29,
// 2026, from his own recording):
//   · Tested (front) leg: the foot is flat on the floor, but a single
//     ankle-to-toe line has no heel, so the foot looks tipped onto its toes.
//     It is drawn as ankle → heel → toe instead: the back of the foot, then
//     the sole along the floor.
//   · Kneeling (back) leg: the toes are tucked under and out of sight, and
//     the toe point lands below the floor, so the line shot down through the
//     floorboards. That leg stops at the ankle.
// Drawing only: nothing here is measured or scored.
//
// The heel and toe points are the model's least reliable, so the foot shape
// is only used when it looks like a foot: the heel close to the ankle and the
// sole a sensible length against the shin. Otherwise the tested foot falls
// back to the standard ankle-to-toe line.
// opts.noArms leaves the arm lines (and elbow/wrist dots) off the drawing.
// Used on the floor tests where arms are not part of the test (ankle, hip
// rotation, hamstring 90/90; Diwesh, Dec 1 2026). Drawing only: the camera
// still tracks every point and nothing that is measured changes.
const ARM_POINTS = new Set([I.lEl, I.rEl, I.lWr, I.rWr]);
export const NO_ARMS_TEST_IDS = new Set(['ankle_dorsiflexion', 'hip_rotation', 'hamstring_90_90']);
// opts.hideFoldedTrunk: on a front view, folding forward drops the shoulders
// to hip height in the picture. The trunk box, head circle and arms then pile
// into a knot on top of the hips (Diwesh's toe touch recording, Dec 1 2026).
// While the trunk is folded that far, draw only the hip line and the legs.
// Standing tall, everything draws as usual. Drawing only.
// Side view too (Anthony, Dec 5 2026: "bring back the original model but
// allow the upper body segments disappear on the way down"). Pass the view
// as the option's value ('front' | 'side'); plain `true` means front.
export const FOLDED_TRUNK_VIEWS = Object.freeze({ hinge: ['front', 'side'] });
const SHOULDER_POINTS = new Set([I.lSh, I.rSh]);
export function trunkIsFolded(landmarks, w, h, view = 'front') {
  const p = [I.lSh, I.rSh, I.lHip, I.rHip].map(i => landmarks[i]);
  if (view === 'side') {
    // From the side the body has no width to compare with. Folded = the
    // shoulders have come down to within a tenth of a trunk length of hip
    // height, or below it. One shoulder and one hip in sight are enough.
    const sh = [p[0], p[1]].filter(q => visible(q)), hip = [p[2], p[3]].filter(q => visible(q));
    if (!sh.length || !hip.length) return false;
    const avg = (qs, k) => qs.reduce((a, q) => a + q[k], 0) / qs.length;
    const dx = (avg(sh, 'x') - avg(hip, 'x')) * w, dy = (avg(hip, 'y') - avg(sh, 'y')) * h;
    const len = Math.hypot(dx, dy);
    return len > 0 && dy < 0.1 * len;
  }
  if (!p.every(q => visible(q))) return false;
  const [ls, rs, lh, rh] = p;
  const width = Math.max(Math.abs(ls.x - rs.x), Math.abs(lh.x - rh.x)) * w;
  const trunkHeight = ((lh.y + rh.y) / 2 - (ls.y + rs.y) / 2) * h;
  return width > 0 && trunkHeight < width;
}
const withoutArms = chains => chains.filter(ch => !ch.some(i => ARM_POINTS.has(i)));

export function limbChainsFor(landmarks, w, h, opts = {}) {
  const chains = baseLimbChainsFor(landmarks, w, h, opts);
  return opts.noArms ? withoutArms(chains) : chains;
}

function baseLimbChainsFor(landmarks, w, h, opts = {}) {
  const tested = opts.halfKneel?.testedSide;
  if (tested !== 'left' && tested !== 'right') return LIMB_CHAINS;
  const leg = s => (s === 'left'
    ? { hip: I.lHip, knee: I.lKn, ankle: I.lAn, heel: I.lHeel, toe: I.lFt }
    : { hip: I.rHip, knee: I.rKn, ankle: I.rAn, heel: I.rHeel, toe: I.rFt });
  const t = leg(tested), k = leg(tested === 'left' ? 'right' : 'left');
  // makeHalfKneelFoot (below) decides once and holds it, so the foot does
  // not switch shape from frame to frame. Without it, judge this frame.
  const steady = opts.halfKneel.footSteady;
  const footOk = typeof steady === 'boolean' ? steady : footLooksLikeAFoot(landmarks, t, w, h);
  return [
    LIMB_CHAINS[0], LIMB_CHAINS[1],
    footOk ? [t.hip, t.knee, t.ankle, t.heel, t.toe] : [t.hip, t.knee, t.ankle, t.toe],
    [k.hip, k.knee, k.ankle],
  ];
}

function footLooksLikeAFoot(landmarks, t, w, h) {
  const d = (a, b) => Math.hypot((landmarks[a].x - landmarks[b].x) * w, (landmarks[a].y - landmarks[b].y) * h);
  const shin = d(t.knee, t.ankle);
  return [t.knee, t.ankle, t.heel, t.toe].every(i => visible(landmarks[i]) && Number.isFinite(landmarks[i].x) && Number.isFinite(landmarks[i].y))
    && shin > 0
    && d(t.ankle, t.heel) <= 0.4 * shin
    && d(t.heel, t.toe) >= 0.3 * shin && d(t.heel, t.toe) <= 0.9 * shin;
}

// ── Steady front foot (ankle dorsiflexion test) ──────────────────────────────
// The first version judged the heel and toe points frame by frame, and the
// front foot flickered: the shape switched whenever a point crossed a limit,
// and the points themselves jump (Anthony, Nov 29, 2026, second recording).
//
// The foot is planted for the whole test, so where the heel and toe sit
// relative to the ankle barely changes. This keeps a slow running average of
// those two offsets, taken only from frames where they look like a foot, and
// draws the heel and toe at ankle + average. A frame with a bad heel or toe
// point changes nothing; the foot is drawn from what has been learned so far.
// Until the first good frame, the foot is the plain ankle-to-toe line.
//
//   const foot = makeHalfKneelFoot();
//   const { landmarks, opts } = foot.apply(lm, w, h, testedSide);
//   drawPose(ctx, landmarks, w, h, opts);
//
// Drawing only. The landmarks passed in are not changed.
export function makeHalfKneelFoot({ follow = 0.08 } = {}) {
  let side = null, heel = null, toe = null;   // offsets from the ankle, in pixels
  return {
    apply(landmarks, w, h, testedSide) {
      if (!landmarks || landmarks.length < 33 || (testedSide !== 'left' && testedSide !== 'right')) {
        return { landmarks, opts: {} };
      }
      if (testedSide !== side) { side = testedSide; heel = null; toe = null; }
      const t = testedSide === 'left'
        ? { knee: I.lKn, ankle: I.lAn, heel: I.lHeel, toe: I.lFt }
        : { knee: I.rKn, ankle: I.rAn, heel: I.rHeel, toe: I.rFt };
      const a = landmarks[t.ankle];
      if (footLooksLikeAFoot(landmarks, t, w, h)) {
        const off = i => [(landmarks[i].x - a.x) * w, (landmarks[i].y - a.y) * h];
        const mix = (prev, now) => (prev ? [prev[0] + follow * (now[0] - prev[0]), prev[1] + follow * (now[1] - prev[1])] : now);
        heel = mix(heel, off(t.heel));
        toe = mix(toe, off(t.toe));
      }
      if (!heel || !toe || !a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) {
        return { landmarks, opts: { halfKneel: { testedSide, footSteady: false } } };
      }
      const out = landmarks.slice();
      const at = (o, src) => ({ ...src, x: a.x + o[0] / w, y: a.y + o[1] / h, visibility: a.visibility, v: a.v });
      out[t.heel] = at(heel, landmarks[t.heel]);
      out[t.toe] = at(toe, landmarks[t.toe]);
      return { landmarks: out, opts: { halfKneel: { testedSide, footSteady: true } } };
    },
    reset() { side = null; heel = null; toe = null; },
  };
}

// opts.onlySide ('left' | 'right'): side views where only the side of the
// body facing the camera is drawn (Anthony, Dec 3 and Dec 5 2026: the far arm
// and leg are hidden behind the body, guessed by the tracker, and are where
// the skeleton jumps). The trunk is then one line, shoulder to hip, in place
// of the box; the head is drawn as usual. Drawing only.
export const NEAR_SIDE_ONLY_VIEWS = Object.freeze({ hinge: ['side'], elbow_rom: ['side'] });
const SIDE_POINTS = {
  left:  new Set([I.lSh, I.lEl, I.lWr, I.lHip, I.lKn, I.lAn, I.lHeel, I.lFt]),
  right: new Set([I.rSh, I.rEl, I.rWr, I.rHip, I.rKn, I.rAn, I.rHeel, I.rFt]),
};

export function drawPose(ctx, landmarks, w, h, opts = {}) {
  if (!landmarks || landmarks.length < 33) return;
  const conf = (p) => p?.visibility ?? p?.v ?? 1;
  const alphaFor = (c) => Math.min(1, Math.max(0.25, (c - 0.4) / 0.5));
  const px = (i) => [landmarks[i].x * w, landmarks[i].y * h];
  // Sizes are tuned on a 390-pt-wide phone: scale with the canvas's short side.
  const u = Math.max(0.5, Math.min(w, h) / 390);

  // Segments to stroke, each with its own confidence alpha.
  const segs = [];
  const folded = !!opts.hideFoldedTrunk && trunkIsFolded(landmarks, w, h, opts.hideFoldedTrunk === 'side' ? 'side' : 'front');
  const only = opts.onlySide === 'left' || opts.onlySide === 'right' ? opts.onlySide : null;
  const hidden = only ? SIDE_POINTS[only === 'left' ? 'right' : 'left'] : null;   // the far side
  const torsoOk = !only && !folded && TORSO.every(i => visible(landmarks[i]));
  if (torsoOk) for (let k = 0; k < 4; k++) segs.push([TORSO[k], TORSO[(k + 1) % 4]]);
  if (folded && !only) segs.push([I.lHip, I.rHip]);
  if (only && !folded) {
    const sh = only === 'left' ? I.lSh : I.rSh, hip = only === 'left' ? I.lHip : I.rHip;
    if (visible(landmarks[sh]) && visible(landmarks[hip])) segs.push([sh, hip]);
  }
  for (const ch of limbChainsFor(landmarks, w, h, folded ? { ...opts, noArms: true } : opts)) {
    if (hidden && ch.some(i => hidden.has(i))) continue;
    for (let k = 0; k < ch.length - 1; k++) {
      if (visible(landmarks[ch[k]]) && visible(landmarks[ch[k + 1]])) segs.push([ch[k], ch[k + 1]]);
    }
  }
  let head = null;
  const nose = landmarks[I.nose], le = landmarks[I.lEar], re = landmarks[I.rEar];
  if (!folded && visible(nose) && (visible(le) || visible(re))) {
    const a = px(I.nose);
    const ears = [le, re].filter(p => visible(p)).map(p => [p.x * w, p.y * h]);
    const earMid = ears.length === 2 ? [(ears[0][0] + ears[1][0]) / 2, (ears[0][1] + ears[1][1]) / 2] : ears[0];
    const earSpan = ears.length === 2 ? Math.hypot(ears[0][0] - ears[1][0], ears[0][1] - ears[1][1]) : 0;
    const r = Math.max(earSpan * 0.75, Math.hypot(a[0] - earMid[0], a[1] - earMid[1]) * 1.3, 12 * u);
    head = { c: [(a[0] + earMid[0]) / 2, (a[1] + earMid[1]) / 2], r,
             alpha: alphaFor(Math.min(conf(nose), ...[le, re].filter(p => visible(p)).map(conf))) };
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (torsoOk) {
    ctx.globalAlpha = alphaFor(Math.min(...TORSO.map(i => conf(landmarks[i]))));
    ctx.fillStyle = 'rgba(255,255,255,.10)';
    ctx.beginPath();
    TORSO.forEach((i, k) => { const [x, y] = px(i); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.closePath();
    ctx.fill();
  }

  // Dark edge first, white core on top.
  for (const [width, color] of [[7 * u, 'rgba(10,12,16,.55)'], [3.2 * u, '#ffffff']]) {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    for (const [a, b] of segs) {
      ctx.globalAlpha = alphaFor(Math.min(conf(landmarks[a]), conf(landmarks[b])));
      const pa = px(a), pb = px(b);
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
    }
    if (head) {
      ctx.globalAlpha = head.alpha;
      ctx.beginPath(); ctx.arc(head.c[0], head.c[1], head.r, 0, Math.PI * 2); ctx.stroke();
    }
  }

  for (const i of JOINTS) {
    const p = landmarks[i];
    if (!visible(p) || ((opts.noArms || folded) && ARM_POINTS.has(i)) || (folded && SHOULDER_POINTS.has(i)) || (hidden && hidden.has(i))) continue;
    ctx.globalAlpha = alphaFor(conf(p));
    const [x, y] = px(i);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(x, y, 5.5 * u, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = BRAND_RED;
    ctx.beginPath(); ctx.arc(x, y, 3.4 * u, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}
