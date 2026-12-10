// Champion Tommy John: stand-in for the Training app's storage.js.
// The test runner only reads one athlete and one assessment and writes the
// test's result back into that assessment. Here both live in memory, and
// every saved result is handed to the host page (host/host.js).
import { host } from './host/host.js';

export const store = {
  getAthlete(id) { return host.athlete && (!id || id === host.athlete.id) ? host.athlete : null; },
  getAssessment(id) { return host.assessment && (!id || id === host.assessment.id) ? host.assessment : null; },
  updateAssessment(id, patch) {
    if (!host.assessment || id !== host.assessment.id) return null;
    host.assessment = { ...host.assessment, ...patch, updatedAt: new Date().toISOString() };
    try { host.onSave?.(host.assessment); } catch (err) { console.warn('[champion-movement] onSave failed:', err); }
    return host.assessment;
  },
};

export function isQuotaError(err) {
  return !!err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014);
}
