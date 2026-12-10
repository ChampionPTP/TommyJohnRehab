// Resolves where the app's backend lives, based on where the app is running.
//
//   Local dev        → http://localhost:3002 (the standalone Node proxy via
//                      "Start Champion Training App.command")
//   Netlify site     → same-origin Netlify Functions (netlify.toml redirects)
//   iOS/Android app  → the live Netlify site. The shell serves the bundle from
//                      its own "localhost" origin, so a relative path or the
//                      local-dev rule would point at the phone itself.
//
// SITE_URL is the one place to change when the app moves to a custom domain.

import { isNative } from './native.js';

export const SITE_URL = 'https://elaborate-hotteok-71a29b.netlify.app';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '']);

function isLocal() {
  if (typeof window === 'undefined') return true;
  if (isNative()) return false;
  return LOCAL_HOSTS.has(window.location.hostname);
}

/** Base for API calls — "" means same origin. */
export function apiBase() {
  if (isNative()) return SITE_URL;
  return isLocal() ? 'http://localhost:3002' : '';
}

export function proxyUrl(path) {
  // path should start with "/" — e.g. "/health", "/personalize-program", "/parse-template"
  return `${apiBase()}${path}`;
}

/**
 * Large static files (the 3D lifter models, ~70 MB) are not shipped inside
 * the app binary; the shell fetches them from the live site on demand.
 * Everywhere else this returns the path unchanged.
 */
export function siteAsset(path) {
  return isNative() ? `${SITE_URL}${path}` : path;
}
