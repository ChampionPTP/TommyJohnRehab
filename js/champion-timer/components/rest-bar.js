// Rest timer bar for the workout day (mockup: "Rest Timer Mockup" canvas).
// Fixed above the bottom nav in the start-bar's slot (the start bar hides
// inside a workout). Three faces:
//   now     — "Now · Set 2 of 3" + exercise + [Set done]
//   resting — countdown, draining bar, −15s / +15s / Skip rest
//   finished— all sets logged → [Finish & log weights]
// A finished rest turns the "now" face green ("Rest's up — go"), chimes,
// and vibrates where the browser allows (not iPhone Safari). The last three
// seconds tick. The sounds, and the notification that covers a locked phone,
// are in timer-sound.js.
//
// The countdown lives on the workout record (rest.until, epoch ms) so it
// survives re-renders, navigating away and back, and a locked screen.
// The screen is kept awake while the bar is up (Wake Lock, where supported).

import { el } from '../util.js';
import { haptic } from '../native.js';
import { runTips } from './tips.js';
import { primeTimerSound, playTimerSounds, scheduleRestAlert, cancelRestAlert, showRestOnLockScreen, clearRestOnLockScreen } from './timer-sound.js';

// The rest is over, skipped, or switched off: no notification, nothing on the lock screen.
function restOver() { cancelRestAlert(); clearRestOnLockScreen(); }
// Skipped or moved: the sounds still to come are dropped.
function dropRestSounds() { restSounds?.stop(); restSounds = null; soundsFor = 0; }

// The rest's sounds, all set when the rest starts (Dec 5 2026): the app plays
// them at their moment even with another app in front or the phone locked.
let restSounds = null, soundsFor = 0;
function scheduleRestSounds(state) {
  if (soundsFor === state.until) return;
  dropRestSounds();
  const left = (state.until - Date.now()) / 1000;
  if (!(left > 0.5)) return;
  soundsFor = state.until;
  const cues = [];
  // A tick on each of the last three seconds (not on a rest too short to need it).
  if (state.total >= 10) for (let k = 3; k >= 1; k--) if (left - k > 0.3) cues.push({ kind: 'restTick', at: left - k });
  cues.push({ kind: 'restDone', at: left, duck: true });
  restSounds = playTimerSounds(cues);
}

let barEl = null;
// Motion (Dec 5, 2026): the bar slides up when it appears and down when it
// goes; a change of face (now → resting → go) dissolves; the clock's digits
// roll. `faceUp` is the face on show, `leaving` the copy sliding away.
let faceUp = null;
let leaving = null;
function settle(bar, face) {
  try {
    // Hidden and shown again in the same breath (moving between the workout
    // and an exercise page): the bar never left, so it does not slide back in.
    const stayed = Boolean(leaving);
    if (leaving) { leaving.node.remove(); faceUp = leaving.face; leaving = null; }
    const card = bar.firstChild;
    if (card?.classList) {
      if (faceUp == null && !stayed) card.classList.add('enter');
      else if (faceUp !== face) card.classList.add('swap');
    }
  } catch { /* the bar is drawn either way */ }
  faceUp = face;
}
// The clock as one box per character, so a digit that changes can roll in.
function paintClock(clock, text) {
  if (clock._text === text) return;
  const old = clock._text || '';
  clock._text = text;
  if (!clock._cells || old.length !== text.length) {
    clock.innerHTML = '';
    clock._cells = [...text].map(ch => el('span', { class: 'rest-digit' }, ch));
    clock.append(...clock._cells);
    return;
  }
  [...text].forEach((ch, i) => {
    if (old[i] === ch) return;
    const cell = clock._cells[i];
    cell.textContent = ch;
    try { cell.animate?.([{ transform: 'translateY(-38%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.32,.72,0,1)' }); } catch { /* noop */ }
  });
}
let tick = null;
let wakeLock = null;
let lastUntil = 0;

// Rest timer on/off: a per-device choice the athlete makes on the workout
// screen (some people find a countdown overwhelming). Default on. Read by the
// workout screen and the exercise page, so both follow the same switch.
const REST_PREF_KEY = 'champ.restTimer.v1';
export function restTimerOn() { try { return localStorage.getItem(REST_PREF_KEY) !== 'off'; } catch { return true; } }
export function setRestTimerOn(on) { try { localStorage.setItem(REST_PREF_KEY, on ? 'on' : 'off'); } catch {} if (!on) { dropRestSounds(); restOver(); } }

const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function ensureEl() {
  if (barEl && document.body.contains(barEl)) return barEl;
  barEl = el('div', { id: 'rest-bar', class: 'rest-bar', role: 'region', 'aria-label': 'Rest timer' });
  document.body.appendChild(barEl);
  return barEl;
}

/** Call from a user gesture (a tap) so the browser lets us play the chime later. */
export function primeRestAudio() { primeTimerSound(); }

// The end-of-rest chime is set with the rest (scheduleRestSounds, above): in
// the app it is heard on silent and over music, and lowers the music for the
// moment it plays (timer-sound.js). At the end the phone also buzzes.
function buzz() {
  try { navigator.vibrate?.([200, 100, 200]); } catch {}
}

async function keepAwake() {
  try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener?.('release', () => { wakeLock = null; }); } } catch { wakeLock = null; }
}
function onVisible() { if (document.visibilityState === 'visible' && barEl && !barEl.hidden) keepAwake(); }

/**
 * state = {
 *   mode: 'now' | 'resting' | 'finished',
 *   kicker, title, sub,           // now
 *   restDone,                     // now: green "rest's up" face
 *   until, total, nextLabel,      // resting
 *   onSetDone, onAdjust(sec), onSkip, onRestEnd, onFinish,
 * }
 */
export function showRestBar(state) {
  const bar = ensureEl();
  clearInterval(tick); tick = null;
  bar.hidden = false;
  bar.innerHTML = '';
  document.body.classList.add('has-rest-bar');
  keepAwake();
  document.removeEventListener('visibilitychange', onVisible);
  document.addEventListener('visibilitychange', onVisible);

  if (state.mode === 'resting') {
    const clock = el('div', { class: 'rest-bar-clock', 'aria-live': 'off' }, '0:00');
    const fill = el('div', { class: 'rest-bar-fill' });
    const btn = (label, cls, onclick) => el('button', { type: 'button', class: `rest-bar-btn ${cls}`, onclick }, label);
    bar.append(el('div', { class: 'rest-bar-card' },
      el('div', { class: 'rest-bar-top' },
        el('div', { class: 'rest-bar-text' },
          el('div', { class: 'rest-bar-kicker rest' }, 'Rest'),
          el('div', { class: 'rest-bar-sub' }, 'Up next'),
          el('div', { class: 'rest-bar-next' }, state.nextLabel || ''),
        ),
        clock,
      ),
      el('div', { class: 'rest-bar-track' }, fill),
      el('div', { class: 'rest-bar-actions' },
        btn('−15s', 'ghost', () => state.onAdjust(-15)),
        btn('+15s', 'ghost', () => state.onAdjust(15)),
        // Skipped: the chime set for the end of this rest must not play
        // (Anthony, Dec 7 2026, build 178: "Timer chimed even when I hit skip").
        btn('Skip rest', 'light', () => { dropRestSounds(); restOver(); state.onSkip(); }),
      ),
    ));
    runTips('rest');
    const paint = () => {
      const left = Math.max(0, Math.ceil((state.until - Date.now()) / 1000));
      paintClock(clock, fmt(left));
      fill.style.width = `${state.total ? Math.min(100, (left / state.total) * 100) : 0}%`;
      if (left <= 0) {
        clearInterval(tick); tick = null;
        // The chime was set when the rest started and plays on its own; here
        // only the buzz. Coming back long after the rest ended: no buzz either.
        const justEnded = Date.now() - state.until < 4000;
        if (lastUntil !== state.until) { lastUntil = state.until; if (justEnded) { buzz(); haptic('success'); } }
        soundsFor = 0; restSounds = null;   // played (or playing): nothing to cancel
        restOver();
        state.onRestEnd();
      }
    };
    // Phone locked or another app in front when the rest ends: the app still
    // chimes, and a notification says so.
    if (Date.now() < state.until) {
      scheduleRestSounds(state);
      scheduleRestAlert(state.until, state.nextLabel || '');
      showRestOnLockScreen(state.until, state.total, state.nextLabel || '');   // and a countdown on the lock screen
    }
    paint();
    settle(bar, 'resting');
    if (Date.now() < state.until) tick = setInterval(paint, 250);
    return;
  }

  // Not resting any more (skipped, done, or the session is finished).
  dropRestSounds();
  restOver();

  if (state.mode === 'finished') {
    bar.append(el('div', { class: 'rest-bar-card done' },
      el('div', { class: 'rest-bar-text' },
        el('div', { class: 'rest-bar-title' }, 'All sets done'),
        el('div', { class: 'rest-bar-sub' }, 'Log the weights you used to finish the session.'),
      ),
      el('button', { type: 'button', class: 'rest-bar-btn primary', onclick: () => state.onFinish() }, 'Finish & log weights'),
    ));
    settle(bar, 'finished');
    return;
  }

  bar.append(el('div', { class: `rest-bar-card${state.restDone ? ' go' : ''}` },
    el('div', { class: 'rest-bar-text' },
      el('div', { class: `rest-bar-kicker${state.restDone ? ' go' : state.partner ? ' partner' : ''}` }, state.kicker || ''),
      el('div', { class: 'rest-bar-title' }, state.title || ''),
      el('div', { class: 'rest-bar-sub' }, state.sub || ''),
    ),
    el('button', { type: 'button', class: 'rest-bar-btn primary', onclick: () => state.onSetDone() }, 'Set done'),
  ));
  settle(bar, state.restDone ? 'go' : 'now');
}

/**
 * The rest on the workout record is gone (skipped, a set un-ticked, the timer
 * switched off, the session finished): take the bar away AND drop the chime
 * that was set for its end. hideRestBar alone leaves the chime in place,
 * because it is also what a page calls when the athlete moves between the
 * workout and an exercise while the rest keeps counting.
 * A chime whose moment has already come is left to finish.
 */
export function endRest() {
  if (soundsFor > Date.now()) dropRestSounds();
  else { soundsFor = 0; restSounds = null; }
  restOver();
  hideRestBar();
}

export function hideRestBar() {
  clearInterval(tick); tick = null;
  // The bar itself goes at once (nothing waits on it); a still copy of it
  // slides away. If the bar is shown again straight away, the copy is dropped
  // and it looks as if it never left.
  try {
    if (leaving) { leaving.node.remove(); leaving = null; }
    const card = barEl && !barEl.hidden ? barEl.firstChild : null;
    if (card && typeof card.cloneNode === 'function' && faceUp != null) {
      const node = el('div', { class: 'rest-bar leaving', 'aria-hidden': 'true' });
      node.append(card.cloneNode(true));
      document.body.appendChild(node);
      const mine = { node, face: faceUp };
      leaving = mine;
      setTimeout(() => { node.remove(); if (leaving === mine) leaving = null; }, 260);
    }
  } catch { leaving = null; }
  faceUp = null;
  if (barEl) { barEl.hidden = true; barEl.innerHTML = ''; }
  document.body.classList.remove('has-rest-bar');
  document.removeEventListener('visibilitychange', onVisible);
  try { wakeLock?.release(); } catch {}
  wakeLock = null;
}
