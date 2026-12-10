// 10-point movement scoring helpers.
//
// A movement-screen entry scored on the proposed criteria model carries
// `scale: 10`, a 0–10 `score`, and a `criteria[]` breakdown
// ({ id, label, max, points, metrics, severity, persist, reps }). Legacy
// entries carry the 0–3 rubric and no `scale`. Everything that displays a
// movement score should go through these helpers so both shapes coexist.
//
// See docs/movement-scoring-10pt-proposal.md and
// docs/example-assessment-profile-10pt.md.

export const TEN_POINT_SCALE = 10;

export function isTenPoint(entry) {
  return entry?.scale === TEN_POINT_SCALE && Number.isFinite(entry?.score);
}

/**
 * Legacy 0–3 rubric → 0–10. Mirrors the conversion table in the proposal:
 *   3 → 10 · 2 → 7 minus one per compensation beyond the first (floor 4)
 *   1 → 2  · 0 / pain → 0
 */
export function legacyToTenPoint(entry) {
  if (!entry || entry.score == null) return null;
  if (entry.painReported || entry.score === 0) return 0;
  if (entry.score === 1) return 2;
  if (entry.score === 2) {
    const n = Array.isArray(entry.compensations) ? entry.compensations.length : 0;
    return Math.max(4, 7 - Math.max(0, n - 1));
  }
  return 10;
}

/** 0–10 score for any entry (native or converted), or null. */
export function tenPointScore(entry) {
  if (isTenPoint(entry)) return entry.score;
  return legacyToTenPoint(entry);
}

export function tenPointTone(score) {
  if (score == null) return 'empty';
  if (score >= 8) return 'success';
  if (score >= 5) return 'warn';
  return 'danger';
}

export function tenPointBand(score) {
  if (score == null) return 'Not scored';
  if (score >= 9.5) return 'Clean';
  if (score >= 8) return 'Strong';
  if (score >= 5) return 'Findings';
  if (score >= 1) return 'Priority';
  return 'Pain';
}

/** Criteria that lost points, worst first. */
export function criteriaShortfalls(entry) {
  if (!isTenPoint(entry) || !Array.isArray(entry.criteria)) return [];
  return entry.criteria
    .filter(c => Number.isFinite(c.points) && Number.isFinite(c.max) && c.points < c.max)
    .map(c => ({ ...c, lost: Math.round((c.max - c.points) * 10) / 10 }))
    .sort((a, b) => b.lost - a.lost);
}

/** Compact "7.5" / "10" formatting. */
export function fmtTen(score) {
  if (score == null) return '–';
  return Number.isInteger(score) ? String(score) : score.toFixed(1);
}
