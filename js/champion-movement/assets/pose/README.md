# Pose tracker, bundled with the app

So the elbow test does not download ~19 MB every time it opens (Anthony, Dec 21, 2026).

| File | From |
|---|---|
| `vision_bundle.js` | `@mediapipe/tasks-vision@0.10.14` `vision_bundle.mjs` (npm), source-map line removed, renamed `.js` so every web server and the iOS app serve it as JavaScript |
| `wasm/vision_wasm_internal.js`, `.wasm` | same package, `wasm/` (SIMD build; phones without WASM SIMD fall back to the CDN) |
| `pose_landmarker_full.task` | storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest |

MediaPipe is Apache-2.0. To update: keep `TASKS_VERSION` in `src/js/pose/loader.js` the same as these files.
