// Consumer presentation for deterministic Movement Screen findings.
// Analyzer strings remain stable internal keys; this layer describes only the
// image-plane movement that produced each key and may withhold an unsupported
// conclusion without changing analyzer thresholds or stored legacy records.

const SIDE_RE = / \((Left|Right)\)$/;

function sideOf(key, explicitSide) {
  // A side encoded in the analyzer key is anatomical evidence. The explicit
  // side is the movement/stance direction and is only a fallback.
  return key.match(SIDE_RE)?.[1]?.toLowerCase() || explicitSide || null;
}

function sideWord(side) {
  return side ? `${side[0].toUpperCase()}${side.slice(1)} ` : '';
}

function genericLabel(key, side, view) {
  const s = sideWord(side);
  if (key.startsWith('Lateral Shift/Lean/')) return `${s}pelvis or trunk shifted laterally during the movement.`;
  if (key.startsWith('Hip Hike')) return `${s}side of the pelvis was higher in the captured position.`;
  if (key.startsWith('Hip Drop') || key.startsWith('Hips Do Not Remain Level')) return `${s}side of the pelvis moved lower in the captured position.`;
  if (key.includes('Knee Comes Inward') || key.includes('Stride Knee Comes Inward')) return `${s}knee moved medially relative to the hip in the captured view.`;
  if (key.startsWith('Excessive Knee Flexion')) return `${s}knee remained bent in the captured position.`;
  if (key.startsWith('Lateral Trunk Lean')) return `Trunk leaned toward the ${side || 'working'} side during the movement.`;
  if (key.startsWith('Foot Turns Outward')) return view === 'front' || view === 'back'
    ? `${s}forefoot appeared turned outward in the captured image.` : null;
  if (key.startsWith('Heel Lifts Off Floor')) return view === 'side'
    ? `${s}heel lifted relative to the forefoot in the side view.` : null;
  if (key === 'Head Does Not Maintain Neutral') return 'Head tilted or shifted during the movement.';
  return null;
}

const LABELS = {
  overhead_reach: (key, side, view) => ({
    'Shoulder Shrug': `${sideWord(side)}shoulder moved closer to the ear during the reach.`,
    'Limited Overhead Reach': `${sideWord(side)}wrist remained below ear height at the top of the reach.`,
    'Limited Shoulder Flexion': 'Arms stopped short of fully overhead at the top of the reach.',
    'Elbow Flexes': `${sideWord(side)}elbow remained bent at the top of the reach.`,
    'Arms Widen': `${sideWord(side)}arm moved wider during the overhead reach.`,
    'Excessive Lumbar Extension/Anterior Tilt/Rib Flare': view === 'side'
      ? 'Trunk leaned away from vertical during the overhead reach.'
      : 'Trunk leaned laterally during the overhead reach.',
  })[key.replace(SIDE_RE, '')],
  hinge: (key, side) => ({
    'Torso Rotates/Leans Sideways': 'Trunk leaned laterally during the toe touch.',
    'Excessive Knee Flexion': `${sideWord(side)}knee remained bent at the deepest toe-touch position.`,
    'Hips Do Not Shift Posteriorly': 'Limited posterior hip movement was visible from the side.',
    'Limited Reach (Cannot Touch Toes)': 'Hands stopped short of the toes at the bottom of the toe touch.',
  })[key.replace(SIDE_RE, '')],
  squat: (key, _side, view) => ({
    'Torso Rotates/Leans Sideways': 'Trunk leaned laterally at the deepest captured squat position.',
    'Does Not Reach Parallel Depth': view === 'side'
      ? 'Thighs stayed above parallel at the bottom of the squat.'
      : null,
    'Forward Trunk Lean': 'Trunk leaned forward at the deepest captured squat position.',
  })[key],
  step_down: (key, side) => ({
    'Lateral Trunk Lean': `Trunk leaned toward the ${side || 'working'} side during the step down.`,
    'Knee Comes Inward/Outward/Wobble': `${sideWord(side)}knee caved inward at the bottom of the step down.`,
  })[key.replace(SIDE_RE, '')],
  forward_lunge: (key, side, view) => ({
    'Poor Lunge Depth': 'The captured lunge remained above the analyzer’s approximate depth marker.',
    'Hip Dominant Movement Pattern': view === 'front'
      ? 'Trunk leaned laterally during the lunge.'
      : 'Trunk leaned away from vertical during the lunge.',
    'Rear Hip Does Not Get To Neutral Extension': view === 'side'
      ? `${sideWord(side)}rear hip stayed flexed at the bottom of the lunge — the back thigh did not reach a straight line with the trunk.`
      : null,
  })[key.replace(SIDE_RE, '')],
  lateral_lunge: (key, side) => ({
    'Trail Leg Does Not Stay Straight': `${sideWord(side)}trail knee remained bent during the lateral lunge.`,
    'Unable to Load Center of Mass over Stance Leg': `Trunk did not stack over the ${side || 'stance'} foot at the bottom of the lateral lunge — weight stayed between the feet.`,
    'Trunk Leans Forward': 'Trunk position moved away from vertical during the lateral lunge.',
    'Excessive Lumbar Flexion/Extension': 'Trunk position moved away from vertical during the lateral lunge.',
  })[key.replace(SIDE_RE, '')],
  rotation: (key, side) => ({
    'Lateral Shift/Lean/Bend': `Lateral trunk or pelvis movement was visible during ${side || 'the'} rotation.`,
    'Limited Trunk Rotation': 'The shoulder line showed limited visible turn in the captured view.',
    'Limited Trunk/Hip Rotation Less than 1:1 Ratio': `Hips turned less than the shoulders during ${side || 'the'} rotation — the test asks for both to turn together.`,
  })[key.replace(SIDE_RE, '')],
  push: (key, side) => ({
    'Elbows Flare Inward/Outward': `${sideWord(side)}elbow moved wider than the shoulder line during the push.`,
    'Elbow Does Not Extend': `${sideWord(side)}elbow remained bent at the end of the push.`,
    'Hips Sag / Low Back Drops': 'Hips moved below the shoulder-to-ankle line during the push-up.',
    'Hips Pike Upward': 'Hips moved above the shoulder-to-ankle line during the push-up.',
    'Excessive Lumbar Extension/Anterior Tilt': 'Trunk leaned away from vertical in the side view.',
    'Unable to Maintain Neutral Spine': 'Trunk position moved outside the analyzer’s captured alignment range.',
  })[key.replace(SIDE_RE, '')],
  pull: (key, side) => ({
    'Elbow Flares': `${sideWord(side)}elbow moved wider than the shoulder line during the pull.`,
    'Shoulder Elevates/Shrugs': `${sideWord(side)}shoulder moved closer to the ear during the pull.`,
    'Low Back Hyperextension at End Range': 'Trunk leaned away from vertical at the end of the pull.',
    'Unable To Maintain Neutral Spine': 'Trunk position moved outside the analyzer’s captured alignment range.',
  })[key.replace(SIDE_RE, '')],
};

const LIMITED_KEYS = new Set([
  'Foot Turns Outward', 'Does Not Reach Parallel Depth', 'Poor Lunge Depth',
  'Limited Trunk Rotation', 'Limited Trunk/Hip Rotation Less than 1:1 Ratio',
  'Lateral Shift/Lean/Bend', 'Hips Do Not Shift Posteriorly',
]);

export function presentMovementFinding(testId, key, context = {}) {
  if (!key || context.evidenceQuality?.status === 'insufficient_evidence') return null;
  const side = sideOf(key, context.side);
  const baseKey = key.replace(SIDE_RE, '');
  const label = LABELS[testId]?.(key, side, context.view)
    || genericLabel(key, side, context.view);
  if (!label) return null;
  return {
    key,
    label,
    view: context.view || null,
    side,
    confidence: LIMITED_KEYS.has(baseKey) ? 'observation_with_limitation' : 'supported_observation',
    evidenceQuality: context.evidenceQuality || null,
    metrics: context.metrics || null,
  };
}

export function buildMovementFindings(testId, viewAnalysis, hasSides = false) {
  const out = [];
  const seen = new Set();
  const addView = (view, result, side = null) => {
    if (!result || result.evidenceQuality?.status === 'insufficient_evidence') return;
    for (const key of result.compensations || []) {
      const finding = presentMovementFinding(testId, key, {
        view, side, evidenceQuality: result.evidenceQuality, metrics: result.metrics || null,
      });
      if (!finding) continue;
      const identity = `${finding.key}|${finding.view}|${finding.side || ''}`;
      if (!seen.has(identity)) { seen.add(identity); out.push(finding); }
    }
  };
  if (hasSides) {
    for (const [side, views] of Object.entries(viewAnalysis || {})) {
      for (const [view, result] of Object.entries(views || {})) addView(view, result, side);
    }
  } else {
    for (const [view, result] of Object.entries(viewAnalysis || {})) addView(view, result);
  }
  return out;
}

export function dedupePresentedFindings(findings) {
  return [...new Map((findings || []).filter(Boolean).map(finding => [finding.label, finding])).values()];
}

export function synthesizeMovementSummary(testId, findings) {
  const list = dedupePresentedFindings(findings);
  if (testId !== 'overhead_reach' || list.length === 0) {
    return { primary: list[0] || null, supporting: list.slice(1) };
  }
  const limited = list.filter(finding => finding.key?.startsWith('Limited Overhead Reach'));
  const shortFlexion = list.filter(finding => finding.key === 'Limited Shoulder Flexion');
  const primary = limited[0] || shortFlexion[0] || list[0];
  const side = primary?.side;
  const primaryLabel = primary?.key?.startsWith('Limited Overhead Reach')
    ? `Limited ${side ? `${side} ` : ''}overhead reach was observed.`
    : primary.label;
  return {
    primary: primary ? { ...primary, label: primaryLabel } : null,
    supporting: list.filter(finding => finding !== primary),
  };
}

export function movementFindingLabels(testId, record) {
  if (record?.evidenceQuality?.status === 'insufficient_evidence') return [];
  if (Array.isArray(record?.findings)) {
    return [...new Set(record.findings.map(f => typeof f === 'string' ? f : f.label).filter(Boolean))];
  }
  const fromViews = buildMovementFindings(testId, record?.viewAnalysis, Boolean(record?.hasSides));
  if (fromViews.length) return [...new Set(fromViews.map(f => f.label))];
  return [...new Set((record?.compensations || [])
    .map(key => presentMovementFinding(testId, key, {})?.label)
    .filter(Boolean))];
}

// Flags seen on some reps of a view, but on too few to count as that view's
// finding (a finding needs 2 of the reps; analyzers/shared.js). They are
// already called out on the replay and already cost points in the score, so
// the results screen must not say "no compensation" as if they did not
// happen (Anthony, Dec 5 2026: a lean on one step down rep). Returns
// [{ key, count, total }]. What counts as a finding is not changed here.
export function oneOffRepFlags(viewResult) {
  const reps = (Array.isArray(viewResult?.repResults) ? viewResult.repResults : []).filter(Boolean);
  const total = reps.length, needed = Math.min(2, total);
  if (viewResult?.evidenceQuality?.status !== 'assessable' || total < 2) return [];
  const counts = new Map();
  for (const rep of reps) for (const key of new Set(rep.compensations || [])) counts.set(key, (counts.get(key) || 0) + 1);
  return [...counts].filter(([, n]) => n < needed).map(([key, count]) => ({ key, count, total }));
}

export const NO_FINDING_MESSAGE = 'No clear compensation was detected in the captured reps.';
