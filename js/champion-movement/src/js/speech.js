// Shared text-to-speech helper.
//
// iOS Safari (and some Android WebViews) silently block speechSynthesis until
// the API is first invoked inside a user gesture. We expose primeSpeech() —
// call it from a tap handler before the first auto-spoken instruction. After
// that, speak() works from timers, async callbacks, anywhere.
//
// Voice: pre-recorded clips of one natural voice ("Sarah", Kokoro — see
// js/voice-lines.js and tools/voice/) played through Web Audio. Any line
// without clips falls back to the phone's text-to-speech, where selection
// prefers natural/neural voices from a hand-picked list per platform.

import { clipKeysForLine } from './voice-lines.js';

let _enabled = true;
let _voice   = null;
let _primed  = false;

const PREFERRED_NAMES = [
  // Apple — Siri-quality
  'Samantha (Enhanced)', 'Samantha',
  'Ava (Enhanced)', 'Ava (Premium)', 'Ava',
  'Allison (Enhanced)', 'Allison',
  'Evan (Enhanced)', 'Evan',
  'Tom (Enhanced)', 'Tom',
  'Daniel (Enhanced)', 'Daniel',
  // Google — Chrome / Android
  'Google US English', 'Google UK English Female', 'Google UK English Male',
  // Microsoft — Windows / Edge
  'Microsoft Aria Online (Natural) - English (United States)',
  'Microsoft Jenny Online (Natural) - English (United States)',
  'Microsoft Guy Online (Natural) - English (United States)',
];

function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  if (!voices.length) return null;
  const en = voices.filter(v => /^en/i.test(v.lang));
  if (!en.length) return null;
  for (const name of PREFERRED_NAMES) {
    const hit = en.find(v => v.name === name);
    if (hit) return hit;
  }
  const rich = en.find(v => /enhanced|neural|natural|premium/i.test(v.name));
  if (rich) return rich;
  return en.find(v => v.lang === 'en-US') ?? en[0];
}

if (typeof window !== 'undefined' && window.speechSynthesis) {
  window.speechSynthesis.addEventListener('voiceschanged', () => { _voice = pickVoice(); });
  // Best-effort initial pick — some browsers have voices ready immediately.
  _voice = pickVoice();
}

// Call from a user-gesture handler (button click, tap) BEFORE any auto-spoken
// instruction. Speaks a near-silent utterance to unlock the synthesizer on
// iOS Safari. Subsequent speak() calls work from timers and async paths.
export function primeSpeech() {
  primeClips();
  if (!phoneVoiceAllowed()) return;
  if (_primed || typeof window === 'undefined' || !window.speechSynthesis) return;
  try {
    // An empty utterance gets ignored on some browsers, so use a single space
    // at near-zero volume — guaranteed to register as a "user-initiated" call.
    const utt = new SpeechSynthesisUtterance(' ');
    utt.volume = 0;
    utt.rate   = 1;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utt);
    _primed = true;
    if (!_voice) _voice = pickVoice();
  } catch { /* ignore */ }
}

export function isAudioEnabled() { return _enabled; }
export function setAudioEnabled(on) {
  _enabled = !!on;
  if (!_enabled) { dropWaiting(); stopClips(); cancelPhoneVoice(); }
  else wakeAudio();
}
/**
 * Call when a test's camera screen opens: every test starts with the cues on.
 * The on/off switch used to be remembered for the whole app session, so one
 * tap on Audio, or the camera watchdog switching cues off during a stalled
 * capture, silenced every later test until the app was restarted.
 */
export function beginTestAudio() {
  _enabled = true;
  primeClips();
}
export function toggleAudio() { setAudioEnabled(!_enabled); return _enabled; }

// iOS Safari can report speechSynthesis.speaking forever once the camera is on
// (WebKit 218815), which held the elbow test on "Listen to instructions…"
// (Dec 11, 2026). Trust it only for about as long as the line takes to say.
let _phoneUntil = 0;
function phoneVoiceSpeaking() {
  return phoneVoiceAllowed() && !!window.speechSynthesis?.speaking && Date.now() < _phoneUntil;
}
export function speak(text, interrupt = false, options = {}) {
  if (typeof window === 'undefined' || !text) return;
  if (!_enabled) { note('off', text); return; }
  if (playFiles(String(text), interrupt, options)) { note('play file', text); return; }
  if (playClips(String(text), interrupt, options)) { note('play', text); return; }
  // Dec 11, 2026 (TJ build 109, "two people talking over each other"):
  // the phone's own voice (a different speaker) could say a cue while the
  // recorded clips were still loading, and the next cue then played as a
  // clip on top of it. Every elbow-test line is recorded, so a cue now waits
  // for its clip; the phone voice is only for a line that has no recording.
  const unrecorded = !!_manifest?.clips && clipKeysForLine(String(text)).some(k => !_manifest.clips[k]);
  if (!phoneVoiceAllowed() || !unrecorded || clipsPlaying()) { playClipsWhenReady(String(text), interrupt, options); return; }
  if (!window.speechSynthesis) { options.onEnd?.(); return; }
  _stats.phoneVoice++;
  if (interrupt) { stopClips(); window.speechSynthesis.cancel(); }
  if (!_voice) _voice = pickVoice();
  const utt = new SpeechSynthesisUtterance(String(text));
  utt.rate   = Number.isFinite(options.rate) ? options.rate : 0.82;
  utt.pitch  = 1.0;
  utt.volume = 1.0;
  if (_voice) utt.voice = _voice;
  _phoneUntil = Math.max(interrupt ? 0 : _phoneUntil, Date.now()) + 2500 + String(text).split(/\s+/).length * 450;
  if (typeof options.onEnd === 'function') {
    let ended = false;
    const end = () => { if (ended) return; ended = true; clearTimeout(guard); options.onEnd(); };
    const guard = setTimeout(end, _phoneUntil - Date.now());
    utt.onend = end;
    utt.onerror = end;
  }
  window.speechSynthesis.speak(utt);
}

export function cancelSpeech() {
  dropWaiting();
  stopClips();
  cancelPhoneVoice();
}

// Returns true while the synthesizer is actively speaking.
// Use this to gate movement recording until instructions finish.
export function isSpeaking() {
  return clipsPlaying() || !!_waiting || phoneVoiceSpeaking();
}

// ── The phone's own voice (text-to-speech) ─────────────────────────────────
// Never used inside the iOS/Android app. On iOS, speechSynthesis.speak()
// pauses every <video> on the page and can mute camera streams (WebKit bug
// 218815) — during a movement test that is the camera picture stopping on one
// frame. Before Nov 13, 2026 the app fell back to the phone voice whenever a
// recorded clip was not ready yet (the first cue of the first test, usually
// the posture test) or the audio engine had been interrupted. In the app a
// cue now waits briefly for its clip instead, and is skipped if the clip
// cannot play; the same words are always on screen.
function inNativeShell() {
  // The elbow test is its own page inside the TJ app: also trust the app's
  // own address (capacitor://) in case the bridge is not there yet.
  try {
    if (window.Capacitor?.isNativePlatform?.()) return true;
    return /^(capacitor|ionic):$/.test(location.protocol) || !!window.webkit?.messageHandlers?.bridge;
  } catch { return false; }
}
export function phoneVoiceAllowedFor(nativeShell) { return !nativeShell; }
function phoneVoiceAllowed() { return phoneVoiceAllowedFor(inNativeShell()); }
function cancelPhoneVoice() {
  if (!phoneVoiceAllowed()) return;
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}

// Counters for the capture diagnostics readout.
const _stats = { files: 0, clips: 0, phoneVoice: 0, waited: 0, skipped: 0, wakes: 0, rebuilds: 0, camResumes: 0, camRestarts: 0, autoMutes: 0 };
export function noteCameraEvent(kind) {
  if (kind === 'resume') _stats.camResumes++;
  else if (kind === 'restart') _stats.camRestarts++;
  else if (kind === 'automute') _stats.autoMutes++;
}
/** How many cues the phone's own voice has spoken (never any inside the app). */
export function phoneVoiceCount() { return _stats.phoneVoice; }
// What happened to the last cues, for the Account screen's audio check: each
// entry is the time, what became of the cue, and the audio engine's state at
// that moment. Kept in memory only; never saved or sent anywhere.
const _log = [];
function note(what, text) {
  let t = '';
  try { t = new Date().toTimeString().slice(0, 8); } catch { /* ignore */ }
  _log.push(`${t} ${what} ctx=${_ctx ? _ctx.state : 'none'} "${String(text || '').slice(0, 30)}"`);
  if (_log.length > 16) _log.shift();
}
// Why voice files failed to load, for the audio check. A cue with no clip is
// silent in the app, so the reason has to be readable on a phone.
const _loadFailures = { count: 0, last: '' };
function noteLoadFailure(file, err) {
  _loadFailures.count++;
  _loadFailures.last = `${String(file || '?').slice(0, 40)}: ${String(err?.message || err || 'unknown').slice(0, 80)}`;
}
/** Everything the audio check shows: build, switch, engine, session, last cues. */
export function audioReport() {
  let session = 'n/a';
  try { const a = navigator.audioSession; if (a) session = `${a.type}/${a.state ?? '?'}`; } catch { session = 'err'; }
  const head = [
    `build ${(typeof window !== 'undefined' && window.__CTA_VERSION__) || 'web'} · ${inNativeShell() ? 'app' : 'browser'}`,
    `cues ${_enabled ? 'on' : 'OFF'} · engine ${_ctx ? _ctx.state : 'none'} · session ${session}`,
    `clips loaded ${_buffers.size}/${_manifest?.clips ? Object.keys(_manifest.clips).length : '?'}`
      + (_loadFailures.count ? ` · load failures ${_loadFailures.count}` : ''),
    ...(_loadFailures.last ? [`last load failure: ${_loadFailures.last}`] : []),
    `clock ${_ctx ? Number(_ctx.currentTime).toFixed(2) + ' s' : '—'} · ${_ctx?.sampleRate || '?'} Hz · out latency ${_ctx && Number.isFinite(_ctx.outputLatency) ? Math.round(_ctx.outputLatency * 1000) + ' ms' : '?'}`,
    `as files ${_stats.files}${_fileRefused ? ' (refused: ' + _fileRefused + ')' : ''} · through engine ${_stats.clips - _stats.files}`,
    `played ${_stats.clips} · waited ${_stats.waited} · skipped ${_stats.skipped} · phone voice ${_stats.phoneVoice}`,
    `wakes ${_stats.wakes} · rebuilds ${_stats.rebuilds} · cam restarts ${_stats.camRestarts} · auto-mutes ${_stats.autoMutes}`,
  ];
  return head.concat(_log.length ? ['— last cues —', ..._log] : ['— no cues yet —']).join('\n');
}
// ── Team-only sound lab (Account → Audio check) ────────────────────────────
// Nov 25, 2026: in the app the cues load and the engine reports "running",
// yet nothing is heard once the camera has run. These let a teammate try, on
// a phone with the camera on, which way of making sound still comes out.
/** Throw the audio engine away and build a new one, then play the test cue. */
export function labResetEngine() {
  stopClips();
  const old = _ctx;
  _ctx = null;
  try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch { /* ignore */ }
  try { old?.close?.().catch?.(() => {}); } catch { /* ignore */ }
  applyAudioSessionType();
  audioCtx();
  wakeAudio();
  _stats.rebuilds++;
  note('lab reset', '');
}
/** Play the test cue as a plain audio file, not through the audio engine. */
export function labPlayFile() {
  const file = _manifest?.clips?.['face the camera'];
  if (!file || typeof Audio === 'undefined') { note('lab file: no clip', ''); return; }
  try {
    const a = new Audio(VOICE_BASE + file);
    a.play().then(() => note('lab file: playing', ''), e => note('lab file: ' + String(e?.name || e).slice(0, 30), ''));
  } catch (e) { note('lab file: ' + String(e?.name || e).slice(0, 30), ''); }
}
/** Ask the phone for a different kind of audio session. */
export function labSetSession(type) {
  try { navigator.audioSession.type = type; note('lab session ' + type, ''); }
  catch (e) { note('lab session ' + type + ' refused', ''); }
}

/** One line for the diagnostics readout: what the audio side is doing. */
export function audioDiagLine() {
  let session = '';
  try { session = navigator.audioSession?.type || 'n/a'; } catch { session = 'err'; }
  return `snd ctx=${_ctx ? _ctx.state : 'none'} sess=${session} clips=${_buffers.size} played=${_stats.clips} tts=${_stats.phoneVoice} wait=${_stats.waited} skip=${_stats.skipped} wake=${_stats.wakes}`
    + ` | cam resume=${_stats.camResumes} restart=${_stats.camRestarts} automute=${_stats.autoMutes}`;
}

// ── Recorded voice clips ───────────────────────────────────────────────────
const VOICE_BASE = new URL('../assets/voice/', import.meta.url).href;
const SENTENCE_GAP = 0.14;   // s between sentences
const PIECE_GAP    = 0.02;   // s between number/unit pieces of one sentence
let _ctx = null;
let _manifest = null;
let _loading = null;
const _buffers = new Map();
let _queue = [];             // [{ sources, end, onEnd }]

function audioCtx() {
  if (_ctx) return _ctx;
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!AC) return null;
  try { _ctx = new AC(); } catch { _ctx = null; }
  // iOS parks the engine ("interrupted"/"suspended") when the audio session
  // is taken away — a camera start, a call, the app going to the background.
  // Ask for it back as soon as that happens instead of staying silent.
  try { _ctx?.addEventListener?.('statechange', () => { if (_ctx && _ctx.state !== 'running' && _ctx.state !== 'closed') wakeAudio(); }); } catch { /* ignore */ }
  return _ctx;
}

/** Get the audio engine running again. Safe to call any time. */
function wakeAudio() {
  const ctx = _ctx;
  if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return Promise.resolve();
  _stats.wakes++;
  try { return Promise.resolve(ctx.resume()).catch(() => {}); } catch { return Promise.resolve(); }
}

// Loading is retried: a manifest or clip that failed to download (a network
// blip when the app opened) used to stay missing for the whole session, and
// in the app that meant silent tests until the app was restarted.
let _manifestLoading = null;
const _clipLoads = new Map();   // key -> in-flight promise

function loadManifest() {
  if (_manifest?.clips) return Promise.resolve(_manifest);
  if (_manifestLoading) return _manifestLoading;
  if (typeof fetch !== 'function') return Promise.resolve(null);
  _manifestLoading = fetch(VOICE_BASE + 'manifest.json')
    .then(r => (r.ok ? r.json() : null))
    .then((m) => { if (m?.clips) _manifest = m; return _manifest; })
    .catch(() => null)
    .finally(() => { _manifestLoading = null; });
  return _manifestLoading;
}

function loadClip(key) {
  if (_buffers.has(key)) return Promise.resolve(true);
  if (_clipLoads.has(key)) return _clipLoads.get(key);
  const file = _manifest?.clips?.[key];
  const ctx = audioCtx();
  if (!file || !ctx) return Promise.resolve(false);
  const p = fetch(VOICE_BASE + file)
    .then((r) => {
      // Inside the iPhone app the shell hands over bundled audio files with
      // no HTTP status at all (status 0, so "ok" is false) even though the
      // file is there. Treating that as a failure threw away all 224 clips
      // and every test ran silent in the app (Nov 23-25, 2026; Safari was
      // fine because the website answers 200). Only a real error status
      // (404, 500…) is a failed download.
      if (!r.ok && r.status) throw new Error('download status ' + r.status);
      return r.arrayBuffer();
    })
    .then((buf) => {
      if (!buf || !buf.byteLength) throw new Error('empty file');
      return new Promise((res, rej) => ctx.decodeAudioData(buf, res, e => rej(new Error('decode: ' + (e?.message || e || 'failed')))));
    })
    .then((decoded) => { _buffers.set(key, decoded); return true; })
    .catch((err) => { noteLoadFailure(file, err); return false; })
    .finally(() => { _clipLoads.delete(key); });
  _clipLoads.set(key, p);
  return p;
}

/** Loads every clip that is not loaded yet. Safe to call again and again. */
function loadClips() {
  if (_loading) return _loading;
  _loading = loadManifest()
    .then(async (m) => {
      if (!m?.clips || !audioCtx()) return m;
      const keys = Object.keys(m.clips).filter(k => !_buffers.has(k));
      let i = 0;
      const worker = async () => { while (i < keys.length) await loadClip(keys[i++]); };
      await Promise.all([worker(), worker(), worker(), worker()]);
      return m;
    })
    .catch(() => null)
    .finally(() => { _loading = null; });   // the next call picks up anything that failed
  return _loading;
}

/** Fetch the clips one cue needs straight away, ahead of the full load. */
function loadClipsFor(text) {
  return loadManifest().then((m) => {
    if (!m?.clips) return;
    return Promise.all(clipKeysForLine(text).map(loadClip));
  }).catch(() => {});
}

// Which audio session the cues play in: 'playback' everywhere, so cues come
// out of the loudspeaker and are heard with the ringer switch on silent.
//
// Nov 12, 2026 the app was switched to 'play-and-record' on the theory that
// 'playback' froze the camera (#59). It did not stop the freeze, and it is the
// phone-call session: cues came out at call volume through the earpiece, which
// from across a room is no sound at all (Nov 13 beta report: "audio cues
// completely stopped"). The freeze is handled where it comes from — see the
// phone-voice note above and js/camera-watchdog.js.
export function audioSessionTypeFor(_nativeShell) {
  return 'playback';
}
function applyAudioSessionType() {
  try { if (navigator.audioSession) navigator.audioSession.type = audioSessionTypeFor(inNativeShell()); } catch {}
}

// ── Chimes (elbow test, Anthony Dec 11 2026: "chimes and dings instead of
// loud awkward 'holds' and 'straightens'") ─────────────────────────────────
// Short sounds that play at once, beside the voice, from their own <audio>
// elements. Unlocked in the Start tap so a browser lets them play later.
const CHIMES = ['hold', 'go', 'retry'];
const _chimeEls = new Map();
function chimeEl(name) {
  let a = _chimeEls.get(name);
  if (!a && typeof Audio !== 'undefined') {
    a = new Audio(VOICE_BASE + 'chimes/' + name + '.mp3');
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    _chimeEls.set(name, a);
  }
  return a || null;
}
function unlockChimes() {
  for (const name of CHIMES) {
    const a = chimeEl(name);
    if (!a || a.dataset.unlocked) continue;
    try {
      a.muted = true;
      Promise.resolve(a.play()).then(() => { a.pause(); a.currentTime = 0; a.muted = false; a.dataset.unlocked = '1'; },
        () => { a.muted = false; });
    } catch { a.muted = false; }
  }
}
/** Plays a chime ('hold' | 'go' | 'retry') right away. */
export function playChime(name) {
  if (!_enabled || !CHIMES.includes(name)) return;
  const a = chimeEl(name);
  if (!a) return;
  note('chime', name);
  try { a.muted = false; a.currentTime = 0; } catch { /* not loaded yet */ }
  try { Promise.resolve(a.play()).catch(() => {}); } catch { /* ignore */ }
}

// Unlock Web Audio inside a tap (iOS).
function primeClips() {
  unlockSharedAudio();
  unlockChimes();
  applyAudioSessionType();
  audioCtx();
  wakeAudio();
  loadClips();
}

// In the app a cue whose clip is not playable yet (still downloading, or the
// audio engine is waking up) waits up to WAIT_MS for it, then is skipped.
// 1.5 s was too short on a real phone: a cue that missed that window was
// dropped without a sound ("no audio on this test"). While it waits, the cue's
// own clips are fetched first and the audio engine is woken repeatedly, and
// rebuilt once if it will not wake.
const WAIT_MS = 5000;
const REBUILD_AFTER_MS = 1500;
const REBUILD_GAP_MS = 10000;
let _lastRebuildAt = 0;
// An engine that stays parked after the camera took the audio session can
// refuse resume() for good. A fresh one starts clean; decoded clips carry over.
function rebuildAudioEngine() {
  const old = _ctx;
  if (!old || old.state === 'running') return;
  if (Date.now() - _lastRebuildAt < REBUILD_GAP_MS) return;
  _lastRebuildAt = Date.now();
  _stats.rebuilds++;
  note('rebuild', '');
  stopClips();
  _ctx = null;
  try { old.close?.().catch?.(() => {}); } catch { /* ignore */ }
  applyAudioSessionType();
  audioCtx();
  wakeAudio();
}
let _waiting = null;
// A waiting cue that is replaced or cancelled still reports that it ended,
// the same way an interrupted clip does — callers time things off onEnd.
function dropWaiting() {
  const w = _waiting;
  _waiting = null;
  if (w) { try { w.onEnd?.(); } catch { /* ignore */ } }
}
function playClipsWhenReady(text, interrupt, options) {
  dropWaiting();
  if (interrupt) stopClips();
  // A line that was never recorded cannot become playable: skip it now.
  if (_manifest?.clips && clipKeysForLine(text).some(k => !_manifest.clips[k])) {
    _stats.skipped++;
    note('no-recording', text);
    try { options.onEnd?.(); } catch { /* ignore */ }
    return;
  }
  const ticket = { text, onEnd: options.onEnd };
  _waiting = ticket;
  _stats.waited++;
  note('wait', text);
  const startedAt = Date.now();
  wakeAudio();
  loadClipsFor(text).then(() => loadClips());
  const attempt = () => {
    if (_waiting !== ticket) return;                 // a newer cue or a cancel took over
    if (playFiles(text, interrupt, options) || playClips(text, interrupt, options)) { _waiting = null; note('play-late', text); return; }
    const waited = Date.now() - startedAt;
    if (_ctx && _ctx.state !== 'running') {
      if (waited >= REBUILD_AFTER_MS) rebuildAudioEngine();
      wakeAudio();
    }
    if (clipKeysForLine(text).some(k => !_buffers.has(k))) loadClipsFor(text);
    if (waited >= WAIT_MS) {
      _waiting = null;
      _stats.skipped++;
      note(`skip clips=${clipKeysForLine(text).every(k => _buffers.has(k)) ? 'ok' : 'missing'}`, text);
      try { options.onEnd?.(); } catch { /* ignore */ }
      return;
    }
    setTimeout(attempt, 120);
  };
  setTimeout(attempt, 120);
}

function clipsPlaying() {
  // Dec 11, 2026 (TJ elbow test stuck on "Listen to instructions…"): when iOS
  // parks the audio engine after the camera starts, its clock stops, so a
  // queued cue's end never arrives and nothing is heard. A cue now also ends
  // by the wall clock: its length plus 1.5 s after it was queued.
  const now = Date.now();
  for (const q of _queue.filter(q => q.wallEnd && now > q.wallEnd)) {
    _queue = _queue.filter(x => x !== q);
    for (const src of q.sources) { try { src.onended = null; src.stop(); } catch {} }
    if (!q.done) { q.done = true; note('engine stalled', ''); try { q.onEnd?.(); } catch {} }
  }
  return _fileQueue.length > 0 || (!!_ctx && _queue.some(q => q.end > _ctx.currentTime));
}

function stopClips() {
  stopFiles();
  const pending = _queue;
  _queue = [];
  for (const q of pending) {
    for (const src of q.sources) { try { src.onended = null; src.stop(); } catch {} }
    if (!q.done) { q.done = true; try { q.onEnd?.(); } catch {} }
  }
}

// ── In the app: play the recorded files directly ───────────────────────────
// Nov 25, 2026, on Anthony's phone (builds 137 and 139): the audio engine
// (Web Audio) sometimes goes silent inside the app while still reporting
// "running", so a cue is counted as played and nothing is heard, and it can
// stay that way until the app is restarted. A plain audio file was heard
// every time, including straight after the engine went silent. So inside the
// app each cue is played as its recorded file(s), one after another. The
// engine stays as the fallback if the phone refuses a file, and stays the
// only path in a browser.
let _fileQueue = [];             // [{ text, steps, onEnd, done, el, timer }]
let _fileRunning = false;
let _fileRefused = '';           // why the phone refused to play a file, if it did
const _fileEls = new Map();      // url -> <audio>
function filePlaybackWanted() {
  if (typeof Audio === 'undefined' || _fileRefused) return false;
  return inNativeShell() || !!_sharedEl;
}
// In a browser (Safari), only an <audio> that first played inside a tap may
// play later from a timer, and the camera starting can park the audio engine.
// So the Start tap unlocks one shared <audio> (unlockSharedAudio) and every
// cue's file plays through it. Dec 11, 2026.
let _sharedEl = null;
const SILENT_WAV = 'data:audio/wav;base64,UklGRmQGAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUAGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
function unlockSharedAudio() {
  if (inNativeShell() || _sharedEl || typeof Audio === 'undefined') return;
  try {
    const a = new Audio();
    a.setAttribute('playsinline', '');
    a.src = SILENT_WAV;
    const p = a.play();
    _sharedEl = a;
    Promise.resolve(p).then(() => note('browser audio unlocked', ''), () => { if (_sharedEl === a) _sharedEl = null; note('browser audio locked', ''); });
  } catch { _sharedEl = null; }
}
function fileEl(url) {
  if (_sharedEl && !inNativeShell()) {
    if (_sharedEl.src !== url) { _sharedEl.src = url; try { _sharedEl.load(); } catch { /* ignore */ } }
    return _sharedEl;
  }
  let a = _fileEls.get(url);
  if (!a) { a = new Audio(url); a.preload = 'auto'; _fileEls.set(url, a); }
  return a;
}
function stopFiles() {
  const pending = _fileQueue;
  _fileQueue = [];
  _fileRunning = false;
  for (const item of pending) {
    clearTimeout(item.timer);
    const a = item.el;
    if (a) { a.onended = null; a.onerror = null; try { a.pause(); } catch { /* ignore */ } }
    if (!item.done) { item.done = true; try { item.onEnd?.(); } catch { /* ignore */ } }
  }
}
function runFiles() {
  const item = _fileQueue[0];
  if (!item) { _fileRunning = false; return; }
  _fileRunning = true;
  let i = 0;
  const finish = () => {
    clearTimeout(item.timer);
    _fileQueue = _fileQueue.filter(q => q !== item);
    if (!item.done) { item.done = true; try { item.onEnd?.(); } catch { /* ignore */ } }
    if (_fileQueue.length) item.timer = setTimeout(runFiles, SENTENCE_GAP * 1000); else _fileRunning = false;
  };
  const next = () => {
    clearTimeout(item.timer);
    if (item.done || _fileQueue[0] !== item) return;
    if (i >= item.steps.length) { finish(); return; }
    const step = item.steps[i++];
    const a = fileEl(step.url);
    item.el = a;
    // Each file moves the cue on exactly once: when it ends, errors, or (if
    // the phone never reports the end) when its stall timer runs out. Build
    // 141 left the stall timer running after a normal end, so every cue was
    // logged "file stalled" and a two-part cue could be moved on twice.
    let moved = false;
    let stallTimer = null;
    const after = () => {
      if (moved) return;
      moved = true;
      clearTimeout(stallTimer);
      a.onended = null; a.onerror = null;
      item.timer = setTimeout(next, (item.steps[i]?.gap || 0) * 1000);
    };
    a.onended = after;
    a.onerror = () => { if (!moved) note('file error', item.text); after(); };
    // A file that never reports its end must not hold the test on
    // "Listen to instructions…" forever.
    stallTimer = setTimeout(() => {
      if (moved || item.done || _fileQueue[0] !== item) return;
      note('file stalled', item.text);
      after();
    }, (Number.isFinite(a.duration) && a.duration > 0 ? a.duration * 1000 : 6000) + 2500);
    for (const other of _fileEls.values()) {
      if (other !== a && !other.paused) { try { other.pause(); } catch { /* ignore */ } }
    }
    try { a.currentTime = 0; } catch { /* not loaded yet */ }
    let started;
    try { started = a.play(); } catch (e) { started = Promise.reject(e); }
    Promise.resolve(started).catch((e) => {
      if (item.done || _fileQueue[0] !== item) return;      // stopped on purpose
      // iOS can reject play() (AbortError) for a file that then plays anyway.
      // Replaying that cue through the engine made two voices at once.
      if (!a.paused || e?.name === 'AbortError') { note('file play warning ' + (e?.name || ''), item.text); return; }
      try { a.pause(); } catch { /* ignore */ }
      // The phone refused. Hand this cue, and every later one, to the engine.
      _fileRefused = String(e?.name || e || 'refused').slice(0, 40);
      note('file refused ' + _fileRefused, item.text);
      clearTimeout(item.timer);
      a.onended = null; a.onerror = null;
      const rest = _fileQueue;
      _fileQueue = []; _fileRunning = false;
      for (const q of rest) {
        if (q.done) continue;
        q.done = true;
        if (!playClips(q.text, false, { onEnd: q.onEnd })) playClipsWhenReady(q.text, false, { onEnd: q.onEnd });
      }
    });
  };
  next();
}
/** In the app, plays `text` as its recorded files. False when it cannot. */
function playFiles(text, interrupt, options) {
  if (!filePlaybackWanted() || !_manifest?.clips) return false;
  const sentences = text.split(/(?<=[.!?])\s+/).map(t => t.trim()).filter(Boolean);
  const steps = [];
  for (let si = 0; si < sentences.length; si++) {
    const keys = clipKeysForLine(sentences[si]);
    if (!keys.length) return false;
    for (let pi = 0; pi < keys.length; pi++) {
      const file = _manifest.clips[keys[pi]];
      if (!file) return false;
      steps.push({ url: VOICE_BASE + file, gap: pi > 0 ? PIECE_GAP : (si > 0 ? SENTENCE_GAP : 0) });
    }
  }
  if (!steps.length) return false;
  if (interrupt) { stopClips(); cancelPhoneVoice(); }
  else if (phoneVoiceSpeaking()) return false;
  _stats.clips++;
  _stats.files++;
  _fileQueue.push({ text, steps, onEnd: options.onEnd, done: false, el: null, timer: null });
  if (!_fileRunning) runFiles();
  return true;
}

/** Plays `text` from recorded clips. Returns false when any piece is missing. */
function playClips(text, interrupt, options) {
  const ctx = _ctx;
  if (!ctx || ctx.state !== 'running' || !_buffers.size) return false;
  const sentences = text.split(/(?<=[.!?])\s+/).map(t => t.trim()).filter(Boolean);
  const plan = sentences.map(s => clipKeysForLine(s).map(k => _buffers.get(k)));
  if (!plan.length || plan.some(p => !p.length || p.some(b => !b))) {
    if (_manifest) console.debug('[speech] no recorded clip for:', text);
    return false;
  }
  if (interrupt) { stopClips(); cancelPhoneVoice(); }
  else if (phoneVoiceSpeaking() || _fileQueue.length) return false;   // one voice at a time, in order
  _stats.clips++;
  const now = ctx.currentTime + 0.02;
  const queuedEnd = _queue.reduce((m, q) => Math.max(m, q.end), 0);
  let t = Math.max(now, interrupt ? now : queuedEnd + SENTENCE_GAP);
  const item = { sources: [], end: t, onEnd: options.onEnd, done: false };
  plan.forEach((pieces, si) => {
    if (si > 0) t += SENTENCE_GAP;
    pieces.forEach((buf, pi) => {
      if (pi > 0) t += PIECE_GAP;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(t);
      item.sources.push(src);
      t += buf.duration;
    });
  });
  item.end = t;
  item.wallEnd = Date.now() + (t - ctx.currentTime) * 1000 + 1500;
  const last = item.sources[item.sources.length - 1];
  last.onended = () => {
    _queue = _queue.filter(q => q !== item);
    if (!item.done) { item.done = true; try { item.onEnd?.(); } catch {} }
  };
  _queue.push(item);
  return true;
}

// Start fetching and decoding right away so the first cue after the tap is ready.
if (typeof window !== 'undefined') { try { loadClips(); } catch {} }
