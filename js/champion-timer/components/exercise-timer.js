// Timer card for time-based exercises ("2 × 20s"). Logic and timings are in
// programs/timed-reps.js; this file is the card and the sounds.
//
// Sound. Every beep for the whole run is set up at the moment Start is
// tapped, so the beeps stay on time even if the page is busy or the athlete
// has walked away from the phone. The sounds themselves, and how they are
// heard on silent and over music in the app, are in timer-sound.js:
//   count  — short low beep (the 3, 2, 1)
//   go     — one higher, ringing ding: the timer has started
//   switch — two quick beeps: change sides
//   finish — rising three-note chime: done (lowers the music for a moment)

import { el } from '../util.js';
import { haptic } from '../native.js';
import { timerPlan, timerAt, intervalPlan, intervalRoundsDone } from '../programs/timed-reps.js';
import { primeTimerSound, playTimerSounds, timerSoundOn, showIntervalOnLockScreen, clearRestOnLockScreen } from './timer-sound.js';

const fmt = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : String(s));
// A length in words, the way the program writes it: "30s", "75s", "2 min".
const dur = (s) => (s >= 120 && s % 60 === 0 ? `${s / 60} min` : `${s}s`);

/**
 * createExerciseTimer({ seconds, perSide, low, sets, setsDone, dose, interval, onRound })
 * → { el, stop() }. Call stop() when the page is left.
 *
 * interval { work, easy }: a hard / easy block ("8 × 30s hard / 60s easy").
 * One tap on Start runs every round that is left, hard then easy, back and
 * forth (Mike, Dec 4 2026). onRound(n) is called as each round's hard effort
 * finishes, so the page can check that set off; stopping part-way keeps the
 * rounds already done.
 */
// TJ app change: `unit` names what each run is ("Set" by default; "Hold" for a 5-second hold done 5 times).
// TJ app change: `words` renames an interval's parts, so 5 × 5-second holds read "Rep 2 of 5 · Hold" / "Rest".
export function createExerciseTimer({ seconds, perSide = false, low = null, sets = 1, setsDone = 0, dose = '', interval = null, onRound = null, name = '', unit = 'Set', words = null }) {
  const W = { round: 'Round', hard: 'Hard', easy: 'Easy', ...(words || {}) };
  let plan = interval ? null : timerPlan({ seconds, perSide });
  let startedAt = 0, tick = null, playing = null, wakeLock = null, lastPhase = null;
  let round = Math.min(sets, Math.max(1, setsDone + 1));   // which set the next run is
  if (interval && setsDone >= sets) round = sets + 1;       // every round already done
  let runFirst = round, counted = 0;                        // interval run: its first round, rounds reported so far

  const kicker = el('div', { class: 'ex-timer-kicker' });
  const clock = el('div', { class: 'ex-timer-clock', role: 'timer', 'aria-live': 'off' });
  const fill = el('div', { class: 'ex-timer-fill' });
  const hint = el('div', { class: 'ex-timer-hint' });
  const btn = el('button', { type: 'button', class: 'btn primary ex-timer-btn' });
  const card = el('div', { class: 'wt-card ex-timer' },
    el('div', { class: 'wt-head' },
      el('div', {}, el('div', { class: 'section-label', style: 'padding:0;' }, 'Timer'), el('div', { class: 'wt-sub' }, dose))),
    el('div', { class: 'ex-timer-face' }, kicker, clock),
    el('div', { class: 'ex-timer-track' }, fill),
    btn, hint);

  const silence = () => { playing?.stop(); playing = null; };
  const release = () => { try { wakeLock?.release(); } catch {} wakeLock = null; };
  const running = () => tick != null;

  function idle(finished) {
    clearInterval(tick); tick = null; lastPhase = null;
    release();
    card.dataset.state = finished ? 'done' : 'idle';
    kicker.textContent = interval ? (round > sets ? 'Done' : `${W.round} ${round} of ${sets}`)
      : finished ? 'Done' : `${unit} ${round} of ${sets}`;
    clock.textContent = fmt(seconds);
    fill.style.width = finished ? '100%' : '0%';
    btn.textContent = interval ? (round > sets ? 'Go again' : round > 1 ? `Start from ${W.round.toLowerCase()} ${round}` : 'Start timer')
      : finished ? (round <= sets ? `Start ${unit.toLowerCase()} ${round}` : 'Go again') : 'Start timer';
    btn.className = 'btn primary ex-timer-btn';
    hint.textContent = interval ? [
      words ? `${sets} × ${dur(interval.work)} ${W.hard.toLowerCase()}, ${dur(interval.easy)} ${W.easy.toLowerCase()} between. One tap runs them all.` : `${dur(interval.work)} hard, ${dur(interval.easy)} easy. One tap runs every round.`,
      timerSoundOn() ? null : 'Sound is off.',
    ].filter(Boolean).join(' ') : [
      `3 second countdown, then ${fmt(seconds)}${seconds >= 60 ? '' : ' seconds'}${perSide ? ' each side' : ''}.`,
      low ? `Prescribed ${fmt(low)} to ${fmt(seconds)}: stop any time after ${fmt(low)}.` : null,
      timerSoundOn() ? null : 'Sound is off.',
    ].filter(Boolean).join(' ');
  }

  // Interval run: tell the page about each round as its hard effort finishes.
  function reportRounds(elapsed) {
    const doneNow = intervalRoundsDone(plan, elapsed);
    while (counted < doneNow) {
      counted += 1;
      round = runFirst + counted;
      try { onRound?.(round - 1); } catch (err) { console.warn('interval round not saved', err); }
    }
  }

  function paint() {
    const elapsed = (Date.now() - startedAt) / 1000;
    const now = timerAt(plan, elapsed);
    if (interval) reportRounds(elapsed);
    if (now.done) {
      haptic('success');
      try { navigator.vibrate?.([200, 100, 200]); } catch {}
      if (!interval) round = round >= sets ? sets + 1 : round + 1;
      idle(true);
      return;
    }
    const p = now.phase;
    if (p !== lastPhase) {
      if (lastPhase && (p.kind === 'work' || p.kind === 'easy')) haptic('medium');
      lastPhase = p;
      card.dataset.state = p.kind;
      kicker.textContent = p.kind === 'ready' ? 'Get ready'
        : p.kind === 'switch' ? 'Switch sides'
        : interval ? `${W.round} ${p.round} of ${sets} · ${p.kind === 'easy' ? W.easy : W.hard}`
        : p.side ? `Go · side ${p.side} of 2` : 'Go';
    }
    clock.textContent = fmt(now.shown);
    fill.style.width = `${p.kind === 'work' || p.kind === 'easy' ? Math.min(100, now.fraction * 100) : 0}%`;
  }

  function start() {
    primeTimerSound();
    silence();
    if (interval) {
      if (round > sets) round = 1;   // "Go again"
      runFirst = round; counted = 0;
      plan = intervalPlan({ work: interval.work, easy: interval.easy, rounds: sets - round + 1, firstRound: round, quiet: !!interval.quiet });
    }
    // The finishing chime lowers the music; the beeps play over it.
    playing = playTimerSounds(plan.tones.map(t => ({ kind: t.kind, at: t.at, duck: t.kind === 'finish' })));
    startedAt = Date.now() + 50;
    // An interval block also counts down on the lock screen and in the
    // Dynamic Island, hard and easy in turn (Anthony, Dec 5 2026).
    if (interval) {
      showIntervalOnLockScreen(plan.phases.map(p => ({
        startsAt: startedAt + p.start * 1000, endsAt: startedAt + p.end * 1000, next: name || dose,
        title: p.kind === 'ready' ? 'GET READY' : `${(p.kind === 'easy' ? W.easy : W.hard).toUpperCase()} · ${W.round.toUpperCase()} ${p.round} OF ${sets}`,
        short: p.kind === 'ready' ? 'Ready' : p.kind === 'easy' ? W.easy : W.hard,
      })));
    }
    haptic('light');
    try { navigator.wakeLock?.request('screen').then(w => { if (running()) wakeLock = w; else w.release(); }).catch(() => {}); } catch {}
    btn.textContent = 'Stop';
    btn.className = 'btn secondary ex-timer-btn';
    if (!interval && round > sets) round = sets;
    clearInterval(tick);
    tick = setInterval(paint, 100);
    paint();
  }

  function stop() {
    silence();
    if (interval) clearRestOnLockScreen();
    if (running()) idle(false);
    else release();
  }

  btn.addEventListener('click', () => (running() ? stop() : start()));
  idle(false);
  return { el: card, stop };
}
