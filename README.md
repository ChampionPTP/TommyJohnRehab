# Champion Tommy John

Patient guide for rehab after UCL (Tommy John) surgery: reconstruction, internal brace, or hybrid.
Built the same way as the Champion Training app: a static web app on Netlify, wrapped as an
iPhone app with Capacitor 8, with optional accounts + sync on Supabase.

## What's where

| Path | What it is |
|---|---|
| `index.html` | The whole app (single file). Replace it with a newer version any time. |
| `js/config.js` | Supabase URL + anon key. Blank = phone-only saving, no sign-in. |
| `js/sync.js` | Sign-in sheet and cloud sync. Mirrors the app's saved state to Supabase. |
| `assets/vendor/supabase.js` | Supabase client (v2), bundled so the iPhone app works offline. |
| `supabase/schema.sql` | Tables + security rules. Run once in the Supabase SQL editor. |
| `privacy.html` | Draft privacy policy (needed for TestFlight external testers / App Store). |
| `tools/build-www.mjs` | Builds `www/` (what Netlify and the iPhone app ship) and adds the sync scripts. |
| `netlify.toml` | Netlify settings: build `node tools/build-www.mjs`, publish `www`. |
| `ios/` | The Xcode project (bundle ID `pt.champ.tjrehab`). |
| `resources/` | Icon + splash source images. `npm run assets` regenerates the iOS sizes. |
| `.github/workflows/ios-testflight.yml` + `tools/ios/signing.py` | Optional: build and upload to TestFlight from GitHub, no Mac needed. |

## Everyday commands

```
npm install          # once
npm run build:www    # build www/ and open www/index.html to check it
npm run cap:sync     # copy the latest web files into the iOS project
npm run cap:ios      # ...and open Xcode
```

Updating the app: drop the new `index.html` in, commit, push. Netlify updates the website
on its own; run `npm run cap:sync` (or the GitHub TestFlight workflow) for a new iPhone build.
Bump `version` in package.json before each TestFlight upload.

See NEXT-STEPS.md for first-time setup.
