// IndexedDB-backed storage for per-pitch pose frame tracks.
// Frames are large (33 landmarks × hundreds of frames per pitch) and would
// quickly blow localStorage's ~5MB cap if kept inline in the assessment
// record. Same approach as video-store.js — assessment records hold only a
// `framesKey` string; the actual lm/wlm payload lives here.
//
// Schema: one object store ("frames") keyed by string id. Each value is a
// plain object: { replayFrames: [...], eventFrames: [...] | null }.

const DB_NAME = 'cta-frames-v1';
const STORE   = 'frames';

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

export async function saveFrames(key, value) {
  if (!key) throw new Error('saveFrames: missing key');
  const store = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = store.put(value, key);
    req.onsuccess = () => resolve(key);
    req.onerror   = () => reject(req.error);
  });
}

export async function getFrames(key) {
  if (!key) return null;
  const store = await tx('readonly');
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror   = () => reject(req.error);
  });
}

export async function deleteFrames(key) {
  if (!key) return;
  const store = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}
