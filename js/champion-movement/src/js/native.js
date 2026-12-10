// Native shell glue (Capacitor). Every export is safe to call on the plain
// website: when the app is not running inside the iOS/Android shell these
// are no-ops and the site behaves exactly as before.
//
// No bundler: Capacitor's native layer injects `window.Capacitor` and exposes
// every installed plugin on `Capacitor.Plugins`, so nothing here imports a
// bare package name.

function cap() { return (typeof window !== 'undefined' && window.Capacitor) || null; }
function plugin(name) { return cap()?.Plugins?.[name] || null; }

/** True inside the App Store / Google Play build. */
export function isNative() {
  try { return !!cap()?.isNativePlatform?.(); } catch { return false; }
}

/** 'ios' | 'android' | 'web' */
export function platform() {
  try { return cap()?.getPlatform?.() || 'web'; } catch { return 'web'; }
}

/**
 * Open a link outside the app. On the site this is a normal new tab; in the
 * shell it uses the in-app browser sheet so the athlete lands back in the app
 * when they close it (window.open from a WebView is unreliable).
 */
export async function openExternal(url) {
  const Browser = plugin('Browser');
  if (isNative() && Browser?.open) {
    try { await Browser.open({ url }); return; } catch (err) { console.warn('[native] Browser.open', err); }
  }
  window.open(url, '_blank', 'noopener');
}

/** Hide the launch splash once the first screen has rendered. */
export async function hideSplash() {
  const Splash = plugin('SplashScreen');
  if (isNative() && Splash?.hide) { try { await Splash.hide(); } catch {} }
}

/** Match the status bar to the dark app chrome. */
export async function styleStatusBar() {
  const StatusBar = plugin('StatusBar');
  if (!isNative() || !StatusBar) return;
  try { await StatusBar.setStyle({ style: 'DARK' }); } catch {}
  if (platform() === 'android') {
    try { await StatusBar.setBackgroundColor({ color: '#111318' }); } catch {}
    try { await StatusBar.setOverlaysWebView({ overlay: false }); } catch {}
  }
}

/**
 * Wire the shell's events to the app:
 *  - Android hardware back → the router's own back (same as the top-left
 *    arrow); on the root screen it backgrounds the app instead of killing it.
 *  - Links that open the app (sign-in email, shared links) → `onUrl(url)`.
 *  - Returning from background → `onResume()` so sync can catch up.
 */
export async function initNative({ onBack, onUrl, onResume } = {}) {
  if (!isNative()) return;
  const App = plugin('App');
  if (!App?.addListener) return;
  try {
    App.addListener('backButton', ({ canGoBack }) => {
      if (onBack && onBack(canGoBack) !== false) return;
      if (canGoBack) { window.history.back(); return; }
      try { App.minimizeApp?.(); } catch {}
    });
    App.addListener('appUrlOpen', ({ url }) => { if (url && onUrl) onUrl(url); });
    App.addListener('resume', () => { if (onResume) onResume(); });
    // A link that launched the app from cold.
    const launch = await App.getLaunchUrl?.().catch(() => null);
    if (launch?.url && onUrl) onUrl(launch.url);
  } catch (err) { console.warn('[native] init', err); }
  document.documentElement.classList.add('native', `native-${platform()}`);
}

/**
 * A short tap of the Taptic Engine in the store app; nothing on the website.
 * kind: 'light' (a tap landed), 'medium' (a set logged), 'success' (rest over,
 * session finished). Never throws, never awaits.
 */
export function haptic(kind = 'light') {
  const H = plugin('Haptics');
  if (!isNative() || !H) return;
  try {
    if (kind === 'success' || kind === 'warning') H.notification?.({ type: kind.toUpperCase() });
    else H.impact?.({ style: kind === 'medium' ? 'MEDIUM' : kind === 'heavy' ? 'HEAVY' : 'LIGHT' });
  } catch {}
}
