# Champion movement test — Elbow Bend & Straighten (for Champion Tommy John)

The Champion Training app's movement-test screen, running one new test: elbow
flexion / extension. It is the same code the Training app uses for its tests
(intro card, phone set-up checks, start-position lock-on, recorded voice cues,
measured-lines view while recording, rep counting, "did you feel pain?",
results with the video replay). Only the analyzer is new.

Taken from champion-training-app `main` at 22301e0 (Dec 10, 2026).

## The test

- Standing, tested side to the camera, arm hanging by the side, thumb forward.
- Left arm first, then right (the same left-then-right flow as every Training app follow-up test).
- 3 reps per arm: bend all the way and pause, straighten all the way and pause.
- A rep counts only once the arm is back near straight and has settled, so the
  straightened position of every rep (including the last) is measured.
- Per arm: bend (flexion, degrees) and straighten (degrees short of straight;
  negative = past straight / hyperextension). Median of the measured reps.
- Results name the arms "Surgical arm" / "Other arm" and compare straightening
  with the 5° goal (bending: 10°), same wording as the app's current Measure page.
- Upper arm drifting off the side (>35° from vertical) is flagged on the rep, angle still shown.

## What's in this folder

| Path | What |
|---|---|
| `elbow-test.html` | The test page. The app opens it full screen and it returns when done. |
| `dist/movement.js` | The bundled test runner (built from `src/`). Committed: the app build needs nothing extra. |
| `tj-bridge.js` | 3 functions for `index.html`: open the test, take its result, turn it into `S.rom` entries. |
| `src/js/` | Training app source (68 files, same paths) + the elbow test. Stand-ins for the parts of the Training app that are not here: `storage.js`, `router.js`, `views/feedback.js`, `feedback/feedback.js`, `views/assessment-flow.js`, `views/assessment-edit.js`, plus `host/host.js` and `tj-entry.js`. |
| `src/js/analyzers/elbow-rom.js`, `src/js/movement/elbow-rom-measurement.js` | The new elbow test. |
| `styles/`, `assets/fonts/` | The Training app's styles and fonts, so the screen looks the same. |
| `assets/voice/` | The Training app's recorded voice (Kokoro, af_sarah) plus 6 new clips for the elbow cues. In the iPhone app a cue with no clip is silent, so these must ship. |
| `test/elbow-rom-analyzer.test.js` | Analyzer tests: `node --test js/champion-movement/test/*.test.js` |
| `build.mjs` | Rebuilds `dist/` after a change in `src/`. |

Changes made to Training app files (all for the new test): `data/secondary-assessments.js`
(elbow test settings + spoken cues), `views/test-runner.js` (analyzer, set-up text,
results card), `pose/confidence-view.js` (shoulder–elbow–wrist lines and a BEND bar),
`pose/draw.js` (near arm only on the side view), `data/test-intro-cues.js`, `movement/pain.js`.

## Hooking it into the app (index.html)

`tj-index.patch` (next to this folder in the zip) does all of this against TJ `main` at 7d8eb5b:

1. Load the bridge before the app's scripts:
   `<script src="js/champion-movement/tj-bridge.js"></script>`
2. On the Measure page, one button opens the test:
   `ChampMovement.openElbowTest({ surgerySide: surgSide(), returnTo: '#measure' })`
3. When the Measure page renders, take the result and save it like the old measure did:
   ```js
   function romTakeTest(){const r=window.ChampMovement&&ChampMovement.takeElbowResult();if(!r)return;
    const recs=ChampMovement.toRomRecords(r,{date:today()}).filter(x=>x.arm==='op'||x.arm==='oth');if(!recs.length)return;
    S.rom=S.rom||[];recs.forEach(rec=>{S.rom=S.rom.filter(x=>!(x.d===rec.d&&x.arm===rec.arm));S.rom.push(rec)});S.rom=S.rom.slice(-120);save()}
   ```
   Records keep the app's shape: `{ d, arm: 'op'|'oth', side: 'L'|'R', flex, ext, reps, src: 'champion-test' }`.
   The trend chart and "Latest" card work unchanged.

The patch leaves the old in-page camera measure code (`startMeasure`, `tp*`) in place but
no longer linked; delete it once the new test is confirmed on TestFlight.

`tools/build-www.mjs` already copies `js/`, so this folder ships with no build change.

## Try on TestFlight (Safari is not proof)

- Measure page → Start elbow test → the voice says "Stand with your left side to the camera…".
- Left arm, 3 reps → "Now switch. Right side to the camera." → right arm, 3 reps.
- Pain question → results: surgery arm first, bend and straighten for each arm, replay plays your video.
- Done → back on Measure with today's numbers in "Latest".
- Every cue should be heard (headphones in and out).

## Updating from the Training app later

Copy the changed files from champion-training-app `js/` into `src/js/` (same paths; never over
the stand-in files listed above), re-apply the elbow changes if a copied file had them, then
`cd js/champion-movement && npm i --no-save esbuild@0.24 && node build.mjs`.
