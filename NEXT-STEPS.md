# Remaining steps (the account work)

Everything in this folder is ready. These steps need Champion's accounts, so they're yours.
Roughly an afternoon, most of it waiting on Apple.

## 1. GitHub (10 min)
1. On GitHub, create a new **private** repo under ChampionPTP, e.g. `tj-rehab`. Don't add a README or .gitignore (this folder has them).
2. In Terminal, in this folder (it's already a git repo with one commit on `main`):
   ```
   git remote add origin https://github.com/ChampionPTP/tj-rehab.git
   git push -u origin main
   ```
3. If the repo name or owner differs, update `REPO` at the top of `tools/ios/signing.py`.

## 2. Supabase: the new project (15 min)
1. supabase.com, New project in Champion's organization. Name `champion-tj-rehab`, region East US, save the database password.
2. SQL Editor, New query, paste all of `supabase/schema.sql`, Run. Expect "Success. No rows returned."
3. Authentication, Sign In / Providers, Email: enabled, and turn **Confirm email off** (same as Champion Training). Leave it on only if you set up custom SMTP, otherwise new patients can't finish sign-up.
4. Authentication, URL Configuration: set Site URL to the Netlify address from step 3.
5. Project Settings, API: copy the **Project URL** and the **anon / publishable** key into `js/config.js`. Never the service_role / secret key.
6. Commit and push. Patients now get a "Save your progress" sign-in sheet; anyone with an @champ.pt email is a coach and can read patient progress.
7. Before inviting real patients, have Champion confirm that storing patient rehab data in Supabase fits its privacy and HIPAA policy (Supabase signs a BAA only on paid plans).

## 3. Netlify (5 min)
1. Add new site, Import an existing project, GitHub, pick `tj-rehab`.
2. Netlify reads `netlify.toml`, so leave the build settings as they come (build `node tools/build-www.mjs`, publish `www`). Deploy.
3. Optional: Domain settings, add a custom domain such as `tj.champ.pt`.

## 4. App Store Connect (10 min)
1. developer.apple.com, Identifiers, add App ID `pt.champ.tjrehab` (no extra capabilities). If you'd like a different bundle ID, change it in `capacitor.config.json`, `ios/App/App.xcodeproj` (Xcode, Signing & Capabilities), and the workflow + `signing.py`.
2. App Store Connect, My Apps, +, New App: iOS, name "Champion Tommy John" (the home screen shows "Champion TJ"), bundle ID `pt.champ.tjrehab`, SKU `tj-rehab`.
3. App Privacy: "Data not collected" is true while `js/config.js` is blank. Once Supabase is on, declare email address and health/fitness data, linked to the user, not used for tracking.
4. Privacy policy URL: `https://<your-netlify-site>/privacy.html` (have Champion review the draft first).

## 5. Build and upload. Pick one.

**A. From a Mac with Xcode 26**
1. `npm install`, then `npm run cap:ios` (opens Xcode).
2. Signing & Capabilities: Team = Champion. Set the version under General if needed.
3. Device: Any iOS Device (arm64). Product, Archive, then Distribute App, App Store Connect, Upload.

**B. From GitHub, no Mac** (how Champion Training ships)
1. Repo Settings, Secrets and variables, Actions: add `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64` (an App Store Connect API key with App Manager role), and `IOS_DIST_KEY_PEM_BASE64`.
2. Easiest is to reuse Champion Training's signing key and API key: ask whoever set up that repo's secrets (the setup docs name Diwesh) to copy them over. Making a new key works too, but Apple allows only a few distribution certificates per team.
3. Actions, iOS TestFlight, Run workflow on `main`. The build lands in TestFlight 10 to 20 minutes later.

## 6. TestFlight
1. App Store Connect, your app, TestFlight. Wait for the build to finish processing. Export compliance is already answered in the app ("no non-exempt encryption").
2. Internal testers (Champion staff on the App Store Connect team) get it right away.
3. External testers (patients, by email or public link) need a short Beta App Review first, usually about a day. Fill in Test Information (what to test, a contact email) and the privacy policy URL.

## Notes
- The icon is the Champion arcs with baseball stitching along the inner red arc (TJ version of the Champion Training icon). To change it, swap `resources/icon.png` (1024x1024, no transparency) and run `npm run assets` if you want the TJ app to look different on the home screen.
- The Profile screen has an Account card (sign in, sign out, delete account). It appears once `js/config.js` is filled in. The sign-in sheet also opens on first launch.
- `index.html` is never edited by the build. To update the app, replace that file only.

## 7. Ask an expert + Community (one-time, 2 min)
1. Supabase, SQL Editor, New query, paste all of `supabase/social.sql`, Run. Expect "Success. No rows returned."
2. That's it. Coach replies come from any @champ.pt account: sign in to the app with it and open Ask an expert to see the inbox.
3. Moderation: a post or comment reported by 3 people hides itself; coaches can hide, show or delete anything.
4. App Store privacy: also declare "User content (photos, videos, other)" and "Messages".
