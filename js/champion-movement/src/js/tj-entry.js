// Champion Tommy John: runs the Training app's movement test runner, as is,
// for one test (elbow_rom), and hands the result back to the host page.
//
//   mountMovementTest(root, { testId, surgerySide, doneLabel, onResult, onExit })
//
// surgerySide: 'left' | 'right' (names the arms "Surgical arm" / "Other arm").
// onResult(result): every time the runner saves (results screen, after redo).
//   result = { testId, savedAt, status, left: { flexionDeg, extensionDeg,
//              repFlexionDeg, repExtensionDeg } | null, right: …, painReported,
//              record }  (record = the Training app's full stored record)
// onExit('done' | 'cancel'): the athlete finished or backed out.
import { renderTestRunner } from './views/test-runner.js';
import { host } from './host/host.js';
import { secondaryAssessmentTest } from './data/secondary-assessments.js';
import { warmPoseLandmarker } from './pose/loader.js';

export function compactElbowResult(record) {
  const side = s => {
    const m = record?.viewAnalysis?.[s]?.side?.measurement || record?.[s]?.measurement || null;
    if (!m || !Number.isFinite(m.flexionDeg) || !Number.isFinite(m.extensionDeg)) return null;
    return {
      flexionDeg: m.flexionDeg, extensionDeg: m.extensionDeg,
      repFlexionDeg: m.repFlexionDeg || [], repExtensionDeg: m.repExtensionDeg || [],
      flexionSpreadDeg: m.flexionSpreadDeg ?? null,
    };
  };
  return {
    testId: 'elbow_rom',
    savedAt: new Date().toISOString(),
    status: record?.status || null,
    left: side('left'),
    right: side('right'),
    painReported: record?.painReported === true,
    pain: record?.pain || null,
    record,
  };
}

export function mountMovementTest(root, opts = {}) {
  const testId = opts.testId || 'elbow_rom';
  const test = secondaryAssessmentTest(testId);
  if (!test) throw new Error(`Unknown test: ${testId}`);
  globalThis.__CHAMP_MOVEMENT_CONTEXT__ = {
    surgerySide: opts.surgerySide === 'left' || opts.surgerySide === 'right' ? opts.surgerySide : null,
    // Only the surgical arm (after the first measure); otherArm = the other
    // arm's last reading { flexionDeg, extensionDeg } to compare with.
    onlySurgical: opts.onlySurgical === true && (opts.surgerySide === 'left' || opts.surgerySide === 'right'),
    otherArm: opts.otherArm || null,
    doneLabel: opts.doneLabel || 'Done',
  };
  host.athlete = { id: 'tj-patient', name: opts.name || '', sport: opts.sport || 'baseball' };
  host.assessment = { id: 'tj-assessment', athleteId: 'tj-patient', date: new Date().toISOString(), movementScreen: {}, secondaryAssessments: {} };
  let ended = false;
  let cleanup = null;
  const end = (reason) => {
    if (ended) return; ended = true;
    window.removeEventListener('hashchange', onHash);
    try { cleanup?.(); } catch { /* ignore */ }
    opts.onExit?.(reason);
  };
  host.onSave = (assessment) => {
    const record = assessment?.secondaryAssessments?.[test.resultKey];
    if (record) opts.onResult?.(compactElbowResult(record));
  };
  host.onExit = (reason) => end(reason === 'done' ? 'done' : 'cancel');
  // The runner's Back / Cancel links point at the Training app's
  // "#/assessments" page: here they end the test.
  const onHash = () => { if (/^#\/(assessments|athletes)/.test(location.hash)) end(host.assessment?.secondaryAssessments?.[test.resultKey] ? 'done' : 'cancel'); };
  window.addEventListener('hashchange', onHash);
  cleanup = renderTestRunner(root, 'tj-patient', 'tj-assessment', testId);
  // Start the pose model now, not when the camera opens (build 109: slow pick-up).
  setTimeout(() => { try { warmPoseLandmarker()?.catch?.(() => {}); } catch { /* the camera step loads it */ } }, 300);
  return () => end('cancel');
}
