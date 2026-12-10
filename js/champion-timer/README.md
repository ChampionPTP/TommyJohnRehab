# Champion timer — copied from champion-training-app

Taken from `main` at commit 187165b (Dec 10, 2026, after PR #369).
Folder layout matches the training app, so files drop into the same paths in the Tommy John app.

## What's here
- `js/components/exercise-timer.js` — timer card for timed exercises (3-2-1 get-ready, go ding, 3-2-1 warning, finish chime, switch sides at 10s, hard/easy intervals). Logic/timings in `js/programs/timed-reps.js`.
- `js/components/rest-bar.js` — rest timer bar (countdown, −15s / +15s / Skip, chime at the end).
- `js/components/timer-sound.js` — all the sounds; uses the app's own player on iPhone (heard on silent, over music) and Web Audio on the website. Sound on/off switch.
- `ios/App/App/SceneDelegate.swift` — the iPhone side: `TimerSoundPlugin` (sounds) and `RestActivityPlugin` (lock screen / Dynamic Island). Registered at lines 31–32. The file is the whole SceneDelegate — merge the two plugin classes into the TJ app's own SceneDelegate rather than replacing it if the TJ one has other changes.
- `ios/App/RestTimerWidget/` — the lock-screen widget target (needs the widget extension added in Xcode, same as the training app).
- `styles/timer.css` — the timer and rest-bar styles pulled out of `main.css` and `premium.css`. Uses the shared theme variables (--accent, --surface, etc.).
- `js/shared-helpers/` — `util.js` (el), `native.js` (haptic, isNative), `tips.js` (runTips, used once by the rest bar for the first-run tip). The TJ app likely already has these from the framework; only copy if missing.
- `test/` — the timer tests, so the TJ repo keeps the same guarantees (beeps on time, chime in background, etc.).

## How the training app uses it
- Timed exercise: `createExerciseTimer({ seconds, perSide, sets, setsDone, dose, interval, onRound, name })` → `{ el, stop() }` (see `js/views/athlete-exercise-log.js` line 130). Call `stop()` when leaving the page.
- Rest: `showRestBar(state)`, `hideRestBar()`, `endRest()`, `primeRestAudio()` (call on a tap before the first sound), `restTimerOn()/setRestTimerOn()`.

## Changes made in the Tommy John app
- `createExerciseTimer` takes `unit` (default "Set"), so a hold done N times reads "Hold 2 of 5".
- Bundled into index.html as `window.ChampTimer` by `tools/bundle-timer.py` (this app is one HTML file). Re-run it after changing these files.
- The Training app's tests import paths that don't exist here, so they aren't copied.
- `createExerciseTimer` takes `words` ({round, hard, easy}) to rename an interval's parts; holds run as an interval: 5 s hold, 2 s rest, all reps from one tap (Anthony, Dec 10).
