// Uplift-style metric overlays for live recording and peak-frame snapshots.

import { L, angleDeg, crossProduct2D, tiltFromVertical, midpoint, visible } from './geometry.js';
import { drawPose } from './draw.js';

console.log('[overlay.js] module loaded ✓');

// Tracks the "normal flexion" cross product sign per joint+view.
// Populated when the joint is clearly in mid-range flexion (< 160°).
// Flipping this sign near straight indicates hyperextension.
const _crossRef = {};

// EMA smoothers — reduce per-frame jitter on both values and card positions.
const _smoothed = {};       // angle values (float)
const _smoothedAnchor = {}; // landmark positions {x, y}
const SMOOTH_ALPHA = 0.07;

// ── Rounded-rect helper (avoids ctx.roundRect browser compat issues) ─────────

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// ── Single metric card ────────────────────────────────────────────────────────
// Draws a dark frosted card with a red left accent bar, label, and value.

function drawCard(ctx, label, value, unit, x, y, w, h, accentColor = '#dc2626') {
  ctx.save();

  ctx.shadowColor  = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur   = 10;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = 'rgba(13,15,18,0.82)';
  rr(ctx, x, y, w, h, 6);
  ctx.fill();

  // Turn off shadow for detail elements
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur  = 0;
  ctx.shadowOffsetY = 0;

  // Accent bar — red normally, amber when hyperextension detected
  ctx.fillStyle = accentColor;
  rr(ctx, x, y, 3, h, 3);
  ctx.fill();

  const labelPx = Math.max(8, Math.min(10, w * 0.13));
  const valuePx = Math.max(15, Math.min(22, w * 0.29));

  ctx.font = `700 ${labelPx}px -apple-system,BlinkMacSystemFont,sans-serif`;
  ctx.fillStyle = 'rgba(145,153,168,1)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(label, x + 9, y + 7);

  ctx.font = `800 ${valuePx}px -apple-system,BlinkMacSystemFont,sans-serif`;
  ctx.fillStyle = '#f0f2f5';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${value}${unit}`, x + 9, y + h - 6);

  ctx.restore();
}

// ── Per-view metric extraction ────────────────────────────────────────────────
// Returns an array of { label, value, unit, anchor:{x,y} }
// anchor is in normalised [0-1] canvas coordinates — used to place the card
// directly adjacent to the joint it describes.

export function getViewMetrics(lm, view) {
  if (!lm) return [];
  const out = [];
  // Best-effort: require landmark to exist but skip visibility threshold so
  // partially-visible joints still render a useful angle near the frame edge.
  const v = p => !!p;

  const add = (label, idxA, idxB, idxC) => {
    const a = lm[idxA], b = lm[idxB], c = lm[idxC];
    if (!v(a) || !v(b) || !v(c)) return;

    const angle = angleDeg(a, b, c);
    if (!Number.isFinite(angle)) return;

    const cross = crossProduct2D(a, b, c);
    const key   = `${view}:${label}`;

    // Anchor the reference cross-product sign when clearly in mid-range flexion.
    if (angle < 160 && Math.abs(cross) > 1e-4) {
      _crossRef[key] = Math.sign(cross);
    }

    // Near-straight: if the cross sign is opposite the reference, the joint
    // has passed through 180° into hyperextension.
    // Display as a negative value: e.g. -10° means 10° past straight.
    let val = angle;
    let hyperext = false;
    const ref = _crossRef[key];
    if (ref !== undefined && angle >= 160 && Math.abs(cross) > 1e-4 && Math.sign(cross) !== ref) {
      val = angle - 180;
      hyperext = true;
    }

    // Smooth the angle value (float EMA, round only for display).
    const prevVal = _smoothed[key];
    _smoothed[key] = prevVal !== undefined ? SMOOTH_ALPHA * val + (1 - SMOOTH_ALPHA) * prevVal : val;

    // Smooth the card anchor position to stop it bouncing with landmark noise.
    const prevA = _smoothedAnchor[key];
    _smoothedAnchor[key] = prevA
      ? { x: SMOOTH_ALPHA * b.x + (1 - SMOOTH_ALPHA) * prevA.x,
          y: SMOOTH_ALPHA * b.y + (1 - SMOOTH_ALPHA) * prevA.y }
      : { x: b.x, y: b.y };

    out.push({ label, value: Math.round(_smoothed[key]), unit: '°', anchor: _smoothedAnchor[key], hyperext });
  };

  // Upper body
  add('L SHLDR', L.LEFT_ELBOW,     L.LEFT_SHOULDER,  L.LEFT_HIP);
  add('R SHLDR', L.RIGHT_ELBOW,    L.RIGHT_SHOULDER, L.RIGHT_HIP);
  add('L ELBOW', L.LEFT_SHOULDER,  L.LEFT_ELBOW,     L.LEFT_WRIST);
  add('R ELBOW', L.RIGHT_SHOULDER, L.RIGHT_ELBOW,    L.RIGHT_WRIST);

  // Lower body
  add('L HIP',   L.LEFT_SHOULDER,  L.LEFT_HIP,   L.LEFT_KNEE);
  add('R HIP',   L.RIGHT_SHOULDER, L.RIGHT_HIP,  L.RIGHT_KNEE);
  add('L KNEE',  L.LEFT_HIP,       L.LEFT_KNEE,  L.LEFT_ANKLE);
  add('R KNEE',  L.RIGHT_HIP,      L.RIGHT_KNEE, L.RIGHT_ANKLE);
  add('L ANKLE', L.LEFT_KNEE,      L.LEFT_ANKLE, L.LEFT_FOOT_INDEX);
  add('R ANKLE', L.RIGHT_KNEE,     L.RIGHT_ANKLE,L.RIGHT_FOOT_INDEX);

  // Trunk tilt — useful in every view
  const ls = lm[L.LEFT_SHOULDER], rs = lm[L.RIGHT_SHOULDER];
  const lh = lm[L.LEFT_HIP],      rh = lm[L.RIGHT_HIP];
  if (v(ls) && v(rs) && v(lh) && v(rh)) {
    const rawTilt = Math.abs(tiltFromVertical(midpoint(lh, rh), midpoint(ls, rs)));
    if (Number.isFinite(rawTilt)) {
      const tKey = `${view}:TRUNK`;
      const prevT = _smoothed[tKey];
      _smoothed[tKey] = prevT !== undefined ? SMOOTH_ALPHA * rawTilt + (1 - SMOOTH_ALPHA) * prevT : rawTilt;
      const rawTAnchor = midpoint(ls, rs);
      const prevTA = _smoothedAnchor[tKey];
      _smoothedAnchor[tKey] = prevTA
        ? { x: SMOOTH_ALPHA * rawTAnchor.x + (1 - SMOOTH_ALPHA) * prevTA.x,
            y: SMOOTH_ALPHA * rawTAnchor.y + (1 - SMOOTH_ALPHA) * prevTA.y }
        : rawTAnchor;
      out.push({ label: 'TRUNK', value: Math.round(_smoothed[tKey]), unit: '°', anchor: _smoothedAnchor[tKey] });
    }
  }

  return out;
}

// ── Live recording overlay ────────────────────────────────────────────────────
// Call after drawPose() inside the RAF loop when phase === 'recording'.
// Pass mirrored=true when the canvas element has CSS scaleX(-1) (the live
// camera view). This flips the drawing context into visual-coordinate space so
// card positions and text both appear correct in the CSS-mirrored display.
// renderPeakFrameImage uses an off-screen canvas with no CSS, so it passes the
// default mirrored=false.

export function drawLiveMetrics(ctx, lm, w, h, view, mirrored = false) {
  if (!lm) return;
  const metrics = getViewMetrics(lm, view);
  if (!metrics.length) return;

  const cardW = Math.min(w * 0.155, 64);
  const cardH = Math.min(h * 0.075, 40);
  const pad   = 5;

  if (mirrored) {
    ctx.save();
    // Inverse of CSS scaleX(-1): translate-flip-translate so subsequent draws
    // use visual (display) x coordinates. Text renders readable and card
    // placement logic works in the same space the user actually sees.
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }

  for (const m of metrics) {
    // In mirrored mode, convert raw landmark x → visual x (CSS flip inverts x).
    const jx = mirrored ? (1 - m.anchor.x) * w : m.anchor.x * w;
    const jy = m.anchor.y * h;

    const x = jx < w / 2
      ? Math.max(pad, jx - cardW - pad)
      : Math.min(w - cardW - pad, jx + pad);
    const y = Math.max(pad, Math.min(h - cardH - pad, jy - cardH / 2));

    drawCard(ctx, m.label, m.value, m.unit, x, y, cardW, cardH, m.hyperext ? '#f59e0b' : '#dc2626');
  }

  if (mirrored) ctx.restore();
}

// ── Peak-frame snapshot ───────────────────────────────────────────────────────
// Renders the skeleton + metric cards onto an off-screen canvas and returns
// a data-URL suitable for use in an <img> src.

export function renderPeakFrameImage(lm, view) {
  const W = 360, H = 640;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Gradient background — matches app dark theme
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#141720');
  grad.addColorStop(1, '#0d0f12');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  if (lm) {
    drawPose(ctx, lm, W, H);
    drawLiveMetrics(ctx, lm, W, H, view);
  }

  // View badge (top-right red pill)
  const badge = ({ front: 'FRONT', side: 'SIDE', back: 'BACK' })[view] ?? view.toUpperCase();
  ctx.save();
  ctx.font = '700 10px -apple-system,sans-serif';
  const bw = ctx.measureText(badge).width + 18;
  const bh = 22;
  const bx = W - bw - 8, by = 8;
  ctx.fillStyle = 'rgba(220,38,38,0.90)';
  rr(ctx, bx, by, bw, bh, 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge, bx + bw / 2, by + bh / 2);
  ctx.restore();

  return canvas.toDataURL('image/jpeg', 0.88);
}
