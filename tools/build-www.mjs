#!/usr/bin/env node
// Assemble the bundle the iOS app ships (www/).
// Both the website (Netlify runs this as its build) and the iOS app ship www/.
// index.html is copied untouched, then the accounts/sync scripts are added to its
// <head> so the app's own file never has to change for them.
//
//   node tools/build-www.mjs   -> www/
//   npm run cap:sync           -> build + copy into ios/

import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
const INCLUDE = ['index.html', 'privacy.html', 'terms.html', 'style-guide.html', 'yt.html', 'assets', 'js', 'videos'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const entry of INCLUDE) {
  const src = join(root, entry);
  if (!existsSync(src)) continue;
  cpSync(src, join(out, entry), { recursive: true, filter: (p) => !/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(p) });
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const run = Number(process.env.GITHUB_RUN_NUMBER);
const stamp = Number.isFinite(run) && run > 0 ? `${pkg.version} (${100 + run})` : pkg.version;
const file = join(out, 'index.html');
let html = readFileSync(file, 'utf8');
const inject = [
  `<script>window.__TJ_VERSION__=${JSON.stringify(stamp)};</script>`,
  '<script src="js/config.js"></script>',
  '<script src="assets/vendor/supabase.js"></script>',
  '<script src="js/sync.js"></script>',
].join('\n');
if (!html.includes('</head>')) throw new Error('[build-www] no </head> in index.html');
html = html.replace('</head>', `${inject}\n</head>`);
writeFileSync(file, html);
console.log(`[build-www] www/ ready (v${stamp})`);
