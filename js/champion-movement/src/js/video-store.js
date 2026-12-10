// IndexedDB-backed Blob storage for captured video clips (movement-screen
// replays; originally pitching videos).
// Kept separate from `storage.js` because Blobs don't fit in localStorage —
// a single 720p clip easily blows the 5MB JSON quota.
//
// Schema: one object store ("videos") keyed by string id. Each value is a
// raw Blob. We don't keep extra metadata here — the assessment record
// already stores the videoKey, mimeType, and capture-time context.

const DB_NAME = 'cta-video-v1';
const STORE   = 'videos';

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error || new Error('IndexedDB open failed'));
  });
  return _dbPromise;
}

function tx(mode) {
  return openDB().then(db => db.transaction(STORE, mode).objectStore(STORE));
}

export async function saveVideoBlob(key, blob) {
  if (!key || !blob) throw new Error('saveVideoBlob: missing key or blob');
  const store = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = store.put(blob, key);
    req.onsuccess = () => resolve(key);
    req.onerror   = () => reject(req.error);
  });
}

export async function getVideoBlob(key) {
  if (!key) return null;
  const store = await tx('readonly');
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror   = () => reject(req.error);
  });
}

/** All stored keys, optionally filtered to a string prefix. */
export async function listVideoKeys(prefix = '') {
  const store = await tx('readonly');
  return new Promise((resolve, reject) => {
    const req = store.getAllKeys();
    req.onsuccess = () => resolve((req.result || []).filter(k => typeof k === 'string' && k.startsWith(prefix)));
    req.onerror   = () => reject(req.error);
  });
}

/**
 * Retention: drop every clip under `prefix` except those matching a `keep`
 * entry (exact key or key prefix).
 * Movement-screen clips are keyed `mvmt:<athleteId>:<assessmentId>:…`, so
 * pruning `mvmt:<athleteId>:` while keeping the current assessment's keys
 * leaves one screen's worth of video per athlete on the device.
 */
export async function pruneVideos(prefix, keep = []) {
  let removed = 0;
  try {
    for (const k of await listVideoKeys(prefix)) {
      if (keep.some(kp => k === kp || k.startsWith(kp))) continue;
      await deleteVideoBlob(k);
      removed++;
    }
  } catch (err) {
    console.warn('[video-store] prune failed:', err?.message || err);
  }
  return removed;
}

export async function deleteVideoBlob(key) {
  if (!key) return;
  const store = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// Used to free object URLs created by callers — kept here so the API
// surface for video lifecycle stays in one place.
export function makeVideoURL(blob) {
  if (!blob) return null;
  return URL.createObjectURL(blob);
}

export function revokeVideoURL(url) {
  if (url) URL.revokeObjectURL(url);
}

// Pick the best supported MediaRecorder MIME for live capture. Returns null
// if the browser doesn't support MediaRecorder or any of these types — the
// caller should skip recording rather than fail the assessment.
export function pickRecorderMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'video/mp4;codecs=h264',          // iOS Safari ≥ 14.5
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const m of candidates) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return null;
}

export async function estimateUsage() {
  if (!navigator.storage?.estimate) return null;
  try { return await navigator.storage.estimate(); } catch { return null; }
}
