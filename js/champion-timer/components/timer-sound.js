// Timer sounds: the rest timer's chime and the exercise timer's beeps.
//
// Anthony, Dec 3, 2026: "I used the timer this morning with headphones in and
// couldn't hear the timer. I shouldn't have to do anything different, the
// timer should automatically have sound." Sound is the natural state, with a
// switch to turn it off.
//
// Why it could not be heard:
//   - the chime was two soft tones, a third of a second in all, at the same
//     level as the music;
//   - it played in the web 'ambient' audio session, which is silent whenever
//     the ringer switch is on silent. The web has no session that is both
//     heard on silent and leaves the music playing ('playback' pauses it:
//     "whenever I check off a set my music cuts out", Nov 19);
//   - a locked phone pauses the page, so nothing played at all.
//
// So, in the iPhone app the sounds are played by the app itself
// (TimerSoundPlugin in ios/App/App/SceneDelegate.swift): heard on silent,
// over music, in headphones, and the music keeps playing. The end-of-rest
// chime lowers the music for a moment. When the app is not on screen, a
// notification with a sound is set for the moment the rest ends
// (scheduleRestAlert). On the website the sounds still use Web Audio.

import { isNative } from '../native.js';

// ── On / off ──────────────────────────────────────────────────────────────
// Per device, default on. Off silences the sounds; the timers still run and
// still buzz.
const PREF_KEY = 'champ.timerSound.v1';
export function timerSoundOn() { try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch { return true; } }
export function setTimerSoundOn(on) { try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch {} }

// ── The sounds ────────────────────────────────────────────────────────────
// Each is a list of notes: f (Hz), at (seconds from the sound's start), len
// (seconds), vol (0–1). One definition for both the app and the website.
const n = (f, at, len, vol) => ({ f, at, len, vol });
export const TIMER_SOUNDS = {
  // Exercise timer.
  count:  [n(660, 0, 0.16, 0.7)],                                            // the 3, 2, 1
  go:     [n(1320, 0, 0.9, 0.8), n(2640, 0, 0.5, 0.2)],                      // started
  switch: [n(880, 0, 0.16, 0.7), n(880, 0.2, 0.16, 0.7)],                    // change sides
  // TJ app holds (Anthony, Dec 11 2026, build 116: "too noisy"): a different, lower two-note ding when a hold ends.
  stop:   [n(784, 0, 0.22, 0.75), n(523, 0.16, 0.55, 0.75)],
  finish: [1047, 1319, 1568].flatMap((f, i) => [n(f, i * 0.2, 0.9, 0.7), n(f * 2, i * 0.2, 0.4, 0.18)]),
  // Rest timer: a tick on each of the last three seconds, then a rising
  // three-note chime played twice (it was two short tones).
  restTick: [n(660, 0, 0.12, 0.55)],
  restDone: [0, 0.75].flatMap(d => [880, 1175, 1568].flatMap((f, i) => [n(f, d + i * 0.16, 0.5, 0.85), n(f * 2, d + i * 0.16, 0.25, 0.2)])),
};
const lengthOf = notes => Math.max(...notes.map(x => x.at + x.len));
/** Seconds a sound lasts. */
export function timerSoundLength(kind) { return lengthOf(TIMER_SOUNDS[kind] || [n(0, 0, 0, 0)]); }

// ── Playing them ──────────────────────────────────────────────────────────
let batch = 0;
// True once the app has taken a run of sounds to play itself (app builds from
// Dec 5 2026 on). The end-of-rest notification then stays silent: the app's
// own chime plays, and the two would sound together.
let scheduledByApp = false;
/** True when the app plays the timer sounds itself, on screen or not. */
export function appPlaysTimerSounds() { return scheduledByApp; }
function cap() { return (typeof window !== 'undefined' && window.Capacitor) || null; }
let nativePlugin;
/** The app's own sound player, or null on the website (and in an older build without it). */
function nativePlayer() {
  if (nativePlugin !== undefined) return nativePlugin;
  nativePlugin = null;
  try {
    const c = cap();
    if (isNative() && c && (c.isPluginAvailable?.('TimerSound') ?? !!c.Plugins?.TimerSound)) {
      nativePlugin = c.Plugins?.TimerSound || c.registerPlugin?.('TimerSound') || null;
    }
  } catch { nativePlugin = null; }
  return nativePlugin;
}
/** Test seam. */
export function _resetTimerSound() { nativePlugin = undefined; audio = null; scheduledByApp = false; }

let audio = null;
/** Call from a tap, so the website is allowed to play the sounds later. Mixes with music (see top). */
export function primeTimerSound() {
  if (nativePlayer()) return;
  webPrime();
}
function webPrime() {
  try { const s = navigator.audioSession; if (s && s.type !== 'ambient') s.type = 'ambient'; } catch {}
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { audio = null; }
}

/**
 * Play cues: [{ kind, at, duck }] with `at` in seconds from now (default 0).
 * `duck` lowers the athlete's music while the sound plays (app only); set it
 * for all the cues in the options, or on one cue.
 * Returns { stop() } to cut it short. Does nothing when sounds are off.
 */
export function playTimerSounds(cues, { duck = false } = {}) {
  const list = (cues || []).filter(c => TIMER_SOUNDS[c.kind]);
  if (!timerSoundOn() || !list.length) return { stop() {} };
  const player = nativePlayer();
  if (player) {
    // The whole run goes to the app at once, so it plays on time even when
    // another app is in front or the phone is locked (Anthony, Dec 5 2026:
    // "if im in another app, answering a text for example, having the audio
    // cue may bring me back to the workout immediately"). Each cue is still a
    // short sound of its own, so the music is not held down for a whole timer.
    const id = `t${++batch}`;
    let timers = [], stopped = false;
    // An app build from before Dec 5 has no schedule(): one call per cue, at
    // its moment, from the page (only while the app is on screen).
    // If the app's player refuses a sound, the page plays it instead: quieter
    // and silent on silent, but never nothing.
    const perCue = () => list.map(c => setTimeout(() => {
      const viaPage = () => { nativePlugin = null; playTimerSounds([{ kind: c.kind }]); };
      try { Promise.resolve(player.play({ notes: TIMER_SOUNDS[c.kind], duck: c.duck ?? duck })).catch(viaPage); } catch { viaPage(); }
    }, Math.max(0, (c.at || 0) * 1000)));
    if (typeof player.schedule === 'function') {
      Promise.resolve(player.schedule({ id, cues: list.map(c => ({ at: c.at || 0, notes: TIMER_SOUNDS[c.kind], duck: c.duck ?? duck })) }))
        .then(() => { scheduledByApp = true; })
        // A refusal comes back within milliseconds, so the cues are still on time.
        .catch(() => { if (!stopped) timers = perCue(); });
    } else timers = perCue();
    return { stop() {
      stopped = true;
      timers.forEach(clearTimeout);
      try { Promise.resolve(player.cancel?.({ id })).catch(() => {}); } catch {}
      try { Promise.resolve(player.stop()).catch(() => {}); } catch {}
    } };
  }
  webPrime();
  if (!audio) return { stop() {} };
  let master = null;
  try {
    master = audio.createGain();
    master.connect(audio.destination);
    const t0 = audio.currentTime + 0.05;
    for (const c of list) {
      for (const note of TIMER_SOUNDS[c.kind]) {
        const at = t0 + (c.at || 0) + note.at;
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = 'sine'; o.frequency.value = note.f;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(note.vol, at + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, at + note.len);
        o.connect(g).connect(master);
        o.start(at); o.stop(at + note.len + 0.03);
      }
    }
  } catch { master = null; }
  return { stop() { try { master?.gain?.cancelScheduledValues?.(0); master?.disconnect(); } catch {} master = null; } };
}

// ── When the app is not on screen: a notification at the end of the rest ───
// The page is paused once the phone is locked or another app is in front, so
// it cannot chime. A notification set for the moment the rest ends can. It is
// not shown while the app is on screen (`foreground: false`): the chime above
// covers that. iPhone rule: a notification makes no sound with the ringer on
// silent or in a Focus; it buzzes and shows on the lock screen.
const REST_ALERT_ID = 7301;
let restAlertFor = 0, askedPermission = false;
function notifications() { try { return isNative() ? (cap()?.Plugins?.LocalNotifications || null) : null; } catch { return null; } }

/** What is sent to the notifications plugin for a rest ending at `until` (epoch ms). */
export function restAlert(until, nextLabel = '', soundOn = timerSoundOn() && !scheduledByApp) {
  return {
    id: REST_ALERT_ID,
    title: 'Rest is up',
    body: nextLabel ? `Next: ${nextLabel}` : 'Time for your next set.',
    schedule: { at: new Date(until), allowWhileIdle: true },
    foreground: false,
    ...(soundOn ? { sound: 'default' } : {}),
  };
}

/** Set (or move) the end-of-rest notification. Safe to call on every repaint. */
export async function scheduleRestAlert(until, nextLabel = '') {
  const plugin = notifications();
  if (!plugin || !(until > Date.now() + 1500) || restAlertFor === until) return false;
  restAlertFor = until;
  try {
    let perm = await plugin.checkPermissions();
    if (perm?.display !== 'granted' && !askedPermission && perm?.display !== 'denied') {
      askedPermission = true;
      perm = await plugin.requestPermissions();
    }
    if (perm?.display !== 'granted') return false;
    if (restAlertFor !== until) return false;   // moved or cancelled while asking
    await plugin.cancel({ notifications: [{ id: REST_ALERT_ID }] }).catch(() => {});
    await plugin.schedule({ notifications: [restAlert(until, nextLabel)] });
    return true;
  } catch { return false; }
}

/** Take the end-of-rest notification away (rest skipped, finished on screen, or the bar closed). */
export async function cancelRestAlert() {
  const plugin = notifications();
  if (!restAlertFor && !plugin) return;
  restAlertFor = 0;
  try { await plugin?.cancel({ notifications: [{ id: REST_ALERT_ID }] }); } catch {}
}

// ── The rest timer on the lock screen (a Live Activity) ───────────────────
// A beta tester (Dec 2, 2026): "Would be cool if I could see the rest timer
// in between sets on my lock screen so I don't need the phone unlocked."
// The app shows a countdown on the lock screen and in the Dynamic Island
// (RestActivityPlugin + the RestTimerWidget extension). The system draws the
// countdown itself, so it keeps counting with the phone locked and turns to
// "Rest is up" at the end. Needs iOS 16.2; does nothing elsewhere.
let lockScreenFor = 0;
function restActivity() {
  try {
    const c = cap();
    if (!isNative() || !c) return null;
    if (c.isPluginAvailable && !c.isPluginAvailable('RestActivity')) return null;
    return c.Plugins?.RestActivity || c.registerPlugin?.('RestActivity') || null;
  } catch { return null; }
}

/** Show (or move) the lock screen countdown for a rest ending at `until` (epoch ms). Safe on every repaint. */
export async function showRestOnLockScreen(until, totalSeconds = 0, nextLabel = '') {
  const plugin = restActivity();
  if (!plugin || !(until > Date.now() + 1500) || lockScreenFor === until) return false;
  lockScreenFor = until;
  try { return !!(await plugin.start({ endsAt: until, total: Math.max(0, Number(totalSeconds) || 0), next: nextLabel || '' }))?.started; }
  catch { return false; }
}

/**
 * An interval timer on the lock screen and in the Dynamic Island (Anthony,
 * Dec 5 2026). phases: [{ startsAt, endsAt, title, short, next }] in epoch ms.
 * The app swaps each phase in at its start time, phone locked or not, and
 * takes it off a little after the last one. Needs an app build from Dec 5 on.
 */
export async function showIntervalOnLockScreen(phases, { doneTitle = 'DONE', doneShort = 'Done', endAfter = 20 } = {}) {
  const plugin = restActivity();
  if (!plugin || typeof plugin.schedule !== 'function' || !phases?.length) return false;
  lockScreenFor = phases[phases.length - 1].endsAt;
  try { return !!(await plugin.schedule({ phases, doneTitle, doneShort, endAfter }))?.started; }
  catch { return false; }
}

/** Take the countdown off the lock screen (rest skipped, over, or the session finished). */
export async function clearRestOnLockScreen() {
  if (!lockScreenFor) return;
  lockScreenFor = 0;
  try { await restActivity()?.end(); } catch {}
}

