// Champion Tommy John: optional accounts + cloud sync (Supabase).
//
// Sits beside the app without changing it. The app keeps its whole state in
// localStorage under 'tjrehab.v1'; this file mirrors that key to the
// tj_state table for the signed-in person, and pulls it back on a new phone.
//
// If js/config.js has no Supabase URL/key, this does nothing at all.
// Must load in <head>, before the app's own script (tools/build-www.mjs does that).
(function () {
  'use strict';
  var cfg = window.TJ_SUPABASE || {};
  if (!cfg.url || !cfg.anonKey || !window.supabase) return;

  var KEY = 'tjrehab.v1';          // the app's own state key
  var TS = 'tjrehab.v1.updated';   // when this phone last changed it (ms)
  var SKIP = 'tjrehab.account.skipped';
  var sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'tjrehab.auth' }
  });
  var user = null, pushT = null;

  // ---- mirror every app save -------------------------------------------------
  var rawSet = Storage.prototype.setItem;
  var localSet = function (k, v) { rawSet.call(localStorage, k, v); };
  // Patch the prototype: assigning localStorage.setItem directly would store a key named "setItem".
  Storage.prototype.setItem = function (k, v) {
    rawSet.call(this, k, v);
    if (this === window.localStorage && k === KEY) { rawSet.call(this, TS, String(Date.now())); schedulePush(); }
  };

  function localTs() { return Number(localStorage.getItem(TS) || 0); }
  function schedulePush() { if (!user) return; clearTimeout(pushT); pushT = setTimeout(push, 800); }
  function push() {
    if (!user) return Promise.resolve();
    var raw = localStorage.getItem(KEY);
    if (!raw) return Promise.resolve();
    var state; try { state = JSON.parse(raw); } catch (e) { return Promise.resolve(); }
    return sb.from('tj_state').upsert({ user_id: user.id, state: state, client_updated_at: localTs() || Date.now() })
      .then(function (r) { if (r.error) console.warn('[tj-sync] save failed', r.error.message); });
  }

  // On sign-in or app start: newer copy wins. Pulling a newer copy reloads the app once.
  function reconcile() {
    return sb.from('tj_state').select('state, client_updated_at').eq('user_id', user.id).maybeSingle().then(function (r) {
      if (r.error) { console.warn('[tj-sync] load failed', r.error.message); return; }
      var remote = r.data, hasLocal = !!localStorage.getItem(KEY);
      if (remote && (!hasLocal || Number(remote.client_updated_at) > localTs())) {
        localSet(KEY, JSON.stringify(remote.state));
        localSet(TS, String(remote.client_updated_at));
        if (!sessionStorage.getItem('tjrehab.pulled')) { sessionStorage.setItem('tjrehab.pulled', '1'); location.reload(); }
      } else if (hasLocal && (!remote || localTs() > Number(remote.client_updated_at))) {
        push();
      }
    });
  }

  // ---- account sheet -----------------------------------------------------------
  // Uses the app's design tokens (index.html :root) with fallbacks, so the sheet matches the style guide.
  var css = '#tjacc{position:fixed;inset:0;z-index:9999;display:none;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.72);font-family:var(--font,Inter,-apple-system,sans-serif)}' +
    '#tjacc.on{display:flex}#tjacc .s{width:100%;max-width:440px;max-height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;background:var(--card,#14181f);color:var(--ink,#f0f2f5);border:1px solid var(--line,rgba(255,255,255,.08));border-radius:20px 20px 0 0;padding:24px 16px calc(24px + env(safe-area-inset-bottom,0px));box-shadow:0 -10px 40px rgba(0,0,0,.5)}' +
    '@media(min-width:700px){#tjacc{align-items:center}#tjacc .s{border-radius:20px}}' +
    '#tjacc h2{font:700 22px/1.15 "Barlow Condensed",Inter,sans-serif;letter-spacing:.01em;margin:0 0 8px}#tjacc p{margin:0 0 16px;color:var(--mute,#9aa3b2);font-size:14px;line-height:1.45}#tjacc p b{color:var(--ink,#f0f2f5)}' +
    '#tjacc input{width:100%;box-sizing:border-box;min-height:48px;margin:0 0 12px;padding:12px;border-radius:12px;border:1px solid var(--line,rgba(255,255,255,.08));background:var(--surface-2,#1b2029);color:var(--ink,#f0f2f5);font-size:16px}' +
    '#tjacc button{width:100%;min-height:48px;padding:12px 16px;border:0;border-radius:12px;font:600 16px/1.2 var(--font,Inter,sans-serif);margin:0 0 8px;cursor:pointer}' +
    '#tjacc .p{background:var(--action,#dc2626);color:#fff}#tjacc .g{background:var(--surface-2,#1b2029);color:var(--ink,#f0f2f5)}#tjacc .l{background:none;color:var(--mute,#9aa3b2)}#tjacc .d{background:none;color:var(--danger,#f87171);margin-top:8px}' +
    '#tjacc .pw{position:relative}#tjacc .pw input{padding-right:56px}#tjacc button.eye{position:absolute;right:4px;top:4px;width:44px;min-height:40px;height:40px;margin:0;padding:0;background:none;color:var(--mute,#9aa3b2);display:flex;align-items:center;justify-content:center}#tjacc button.eye svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}#tjacc .hint{margin:-6px 0 12px;color:var(--mute,#9aa3b2);font-size:13px}' +
    '#tjacc .ap{background:#fff;color:#000;display:flex;align-items:center;justify-content:center;gap:8px}#tjacc .go{background:var(--surface-2,#1b2029);color:var(--ink,#f0f2f5);display:flex;align-items:center;justify-content:center;gap:10px}#tjacc .ap svg,#tjacc .go svg{width:20px;height:20px}#tjacc .or{display:flex;align-items:center;gap:10px;margin:8px 0 14px;color:var(--mute,#9aa3b2);font-size:13px}#tjacc .or:before,#tjacc .or:after{content:"";flex:1;height:1px;background:var(--line,rgba(255,255,255,.08))}' +
    '#tjacc .e{color:var(--danger,#f87171);font-size:14px;min-height:20px;margin:0 0 8px}#tjacc .e.ok{color:var(--mute,#9aa3b2)}#tjacc button:disabled{opacity:.55;cursor:default}' +
'#tjpill{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(88px + env(safe-area-inset-bottom,0px));z-index:60;display:none;padding:9px 16px;border-radius:999px;border:1px solid #2a303b;background:rgba(20,24,31,.92);color:#e8e9ec;font:600 12px Inter,-apple-system,sans-serif;cursor:pointer}';
  var EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  var APPLE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.7-1-2.7-4.1zM13.9 5c.7-.9 1.2-2.1 1.1-3.3-1 0-2.3.7-3 1.6-.7.8-1.3 2-1.1 3.2 1.1.1 2.3-.6 3-1.5z"/></svg>';
  var GOOGLE = '<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.9l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8z"/></svg>';
  // Native "Continue with Apple / Google" (iPhone app only). Supabase checks the ID token.
  var GOOGLE_IOS = '117244049977-9ipji1g80rqvg19jaee9a1p2qg312noh.apps.googleusercontent.com';
  var GOOGLE_WEB = '117244049977-k47eojlonnla78bss6587etupsjhsd9k.apps.googleusercontent.com';
  function socialPlugin() {
    var C = window.Capacitor;
    return C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.SocialLogin || null;
  }
  var socialReady = null;
  function socialInit(SL) {
    if (!socialReady) socialReady = SL.initialize({ apple: {}, google: { iOSClientId: GOOGLE_IOS, iOSServerClientId: GOOGLE_WEB, mode: 'online' } });
    return socialReady;
  }
  function sha256hex(t) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    });
  }
  function rawNonce() { var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  function socialSignIn(provider) {
    var SL = socialPlugin(); if (!SL) return Promise.reject(new Error('Only in the app'));
    var raw = rawNonce(), name = '';
    return socialInit(SL).then(function () {
      if (provider === 'apple') return sha256hex(raw).then(function (h) { return SL.login({ provider: 'apple', options: { scopes: ['email', 'name'], nonce: h } }); });
      return SL.login({ provider: 'google', options: { scopes: ['email', 'profile'] } });
    }).then(function (r) {
      var res = r && r.result || {}, pr = res.profile || {};
      if (!res.idToken) throw new Error('cancel');
      name = [pr.givenName, pr.familyName].filter(Boolean).join(' ');
      var q = { provider: provider, token: res.idToken };
      if (provider === 'apple') q.nonce = raw;
      return sb.auth.signInWithIdToken(q);
    }).then(function (r) {
      // Apple only sends the name the first time, so keep it on the account.
      if (!r.error && name && r.data && r.data.user && !(r.data.user.user_metadata || {}).full_name) sb.auth.updateUser({ data: { full_name: name } });
      return r;
    });
  }
  var el, pill;
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function mount() {
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    el = document.createElement('div'); el.id = 'tjacc'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.addEventListener('click', function (e) { if (e.target === el) close(); });
    document.body.appendChild(el);
    pill = document.createElement('button'); pill.id = 'tjpill'; pill.type = 'button';
    pill.addEventListener('click', open);
    document.body.appendChild(pill);
    window.addEventListener('hashchange', syncPill); syncPill();
    // iOS keyboard: lift the sheet so the buttons stay above it instead of jumping under it.
    var vv = window.visualViewport;
    if (vv) {
      var lift = function () {
        var kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        el.style.paddingBottom = kb + 'px';
        el.style.top = vv.offsetTop + 'px';
      };
      vv.addEventListener('resize', lift); vv.addEventListener('scroll', lift);
    }
  }
  // The pill shows on the profile/setup screen only, until the app has its own Account entry.
  function syncPill() {
    if (!pill) return;
    pill.textContent = user ? 'Account: ' + user.email : 'Sign in to save your progress';
    pill.style.display = (!window.TJ_ACCOUNT_IN_APP && location.hash === '#setup') ? 'block' : 'none';
  }
  var busy = false;
  var after = null; // called once when the person finishes (account made, signed in, or Not now)
  function close() { el.classList.remove('on'); busy = false; }
  function done() { close(); var f = after; after = null; if (f) f(); }
  // mode 'up' = create an account (default for new people), 'in' = sign in.
  var mode = 'up';
  function open(m, then) { busy = false; mode = m === 'in' ? 'in' : 'up'; after = typeof then === 'function' ? then : null; render(); el.classList.add('on'); }
  // Show a message without rebuilding the form, so the typed email and password stay.
  function say(msg, ok) {
    var e = el.querySelector('.e');
    if (!e) return render(msg);
    e.textContent = msg || ''; e.classList.toggle('ok', !!ok);
  }
  function setBusy(on, b, label) {
    busy = on;
    el.querySelectorAll('button').forEach(function (x) { x.disabled = on; });
    if (b) { if (on) { b.setAttribute('data-t', b.textContent); b.textContent = label; } else if (b.getAttribute('data-t')) b.textContent = b.getAttribute('data-t'); }
  }
  // Plain-English versions of Supabase's auth errors.
  function friendly(m) {
    m = String(m || '');
    if (/already registered|already been registered|already exists/i.test(m)) return 'That email already has an account. Tap "I already have an account" to sign in.';
    if (/invalid login credentials/i.test(m)) return 'That email and password don\'t match. Check them, or tap "New here? Create an account".';
    if (/rate limit|too many/i.test(m)) return 'Too many tries. Wait a minute, then try again.';
    if (/invalid.*email|email.*invalid|unable to validate email/i.test(m)) return 'Check your email address and try again.';
    if (/failed to fetch|network|load failed/i.test(m)) return 'No connection. Check your internet and try again.';
    return m || 'Something went wrong. Try again.';
  }

  function render(msg) {
    if (user) {
      el.innerHTML = '<div class="s"><h2>Your account</h2><p>Signed in as <b>' + esc(user.email) + '</b>. Your progress is saved to your Champion account and follows you to any phone.</p>' +
        '<div class="e">' + esc(msg || '') + '</div>' +
        '<button class="g" data-a="close">Done</button><button class="l" data-a="out">Sign out</button><button class="d" data-a="del">Delete my account</button></div>';
    } else {
      var up = mode === 'up';
      var soc = socialPlugin() ? '<button class="ap" data-a="apple">' + APPLE + 'Continue with Apple</button><button class="go" data-a="google">' + GOOGLE + 'Continue with Google</button><div class="or">or use email</div>' : '';
      el.innerHTML = '<div class="s"><h2>' + (up ? 'Create your account' : 'Sign in') + '</h2>' + (up ? '' : '<p>Welcome back.</p>') + soc +
        '<input id="tjem" type="email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Email" inputmode="email">' +
        '<div class="pw"><input id="tjpw" type="password" autocomplete="' + (up ? 'new-password' : 'current-password') + '" placeholder="' + (up ? 'Choose a password' : 'Password') + '"><button type="button" class="eye" data-a="eye" aria-label="Show password" aria-pressed="false">' + EYE + '</button></div>' +
        (up ? '<div class="hint">At least 8 characters</div>' : '') +
        '<div class="e">' + esc(msg || '') + '</div>' +
        (up ? '<button class="p" data-a="up">Create account</button><button class="g" data-a="to-in">I already have an account</button>'
            : '<button class="p" data-a="in">Sign in</button><button class="g" data-a="to-up">New here? Create an account</button><button class="l" data-a="reset">Forgot password</button>') +
        '<button class="l" data-a="skip">Not now</button></div>';
    }
    el.querySelectorAll('[data-a]').forEach(function (b) { b.addEventListener('click', function () { if (!busy) act(b.getAttribute('data-a'), b); }); });
  }
  function creds() {
    return { email: (document.getElementById('tjem').value || '').trim(), password: document.getElementById('tjpw').value || '' };
  }
  function act(a, btn) {
    var c;
    if (a === 'close') return close();
    if (a === 'eye') {
      var pw = document.getElementById('tjpw'), show = pw.type === 'password';
      pw.type = show ? 'text' : 'password'; btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); btn.innerHTML = show ? EYE_OFF : EYE; return;
    }
    if (a === 'to-in' || a === 'to-up') {
      var keep = creds(); mode = a === 'to-in' ? 'in' : 'up'; render();
      document.getElementById('tjem').value = keep.email; return;
    }
    if (a === 'skip') { localSet(SKIP, '1'); return done(); }
    if (a === 'apple' || a === 'google') {
      say(''); setBusy(true, btn, 'Signing in…');
      return socialSignIn(a).then(function (r) {
        setBusy(false, btn);
        if (r.error) return say(friendly(r.error.message));
        var em = r.data && r.data.user && r.data.user.email;
        el.innerHTML = '<div class="s"><h2>You\'re signed in</h2><p>Your progress is saved to your Champion account' + (em ? ' (<b>' + esc(em) + '</b>)' : '') + ' and follows you to any phone.</p></div>';
        setTimeout(done, 1400);
      }, function (err) {
        setBusy(false, btn);
        var m = String(err && (err.message || err.code) || '');
        if (/cancel|1001|12501/i.test(m)) return say('');
        say(friendly(m));
      });
    }
    if (a === 'in' || a === 'up') {
      c = creds();
      if (!c.email) return say('Enter your email.');
      if (a === 'up' && c.password.length < 8) return say('Use a password of at least 8 characters.');
      if (!c.password) return say('Enter your password.');
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      say(''); setBusy(true, btn, a === 'in' ? 'Signing in…' : 'Creating your account…');
      var p = a === 'in' ? sb.auth.signInWithPassword(c) : sb.auth.signUp(c);
      return p.then(function (r) {
        setBusy(false, btn);
        if (r.error) return say(friendly(r.error.message));
        if (!r.data.session) {
          // Supabase answers an already-used email with a user that has no identities and no session.
          if (a === 'up' && r.data.user && r.data.user.identities && !r.data.user.identities.length) return say(friendly('already registered'));
          return say('Check your email to confirm your account, then sign in.', true);
        }
        el.innerHTML = '<div class="s"><h2>' + (a === 'in' ? 'You\'re signed in' : 'Account created') + '</h2><p>Your progress is saved to <b>' + esc(c.email) + '</b> and follows you to any phone.</p></div>';
        setTimeout(done, 1400);
      }, function (err) { setBusy(false, btn); say(friendly(err && err.message)); });
    }
    if (a === 'reset') {
      c = creds();
      if (!c.email) return say('Enter your email first.');
      setBusy(true, btn, 'Sending…');
      return sb.auth.resetPasswordForEmail(c.email).then(function (r) { setBusy(false, btn); if (r.error) say(friendly(r.error.message)); else say('If that email has an account, a reset link is on its way.', true); },
        function (err) { setBusy(false, btn); say(friendly(err && err.message)); });
    }
    if (a === 'out') {
      return ask('Sign out?', 'Your progress is saved to your account. Sign in again to get it back on this phone.', 'Sign out', false, 'Sign out of your account? Your progress is saved to your account.').then(function (yes) {
        if (!yes) return;
        return push().then(function () { return signOutHere(); }).then(function () { wipeLocal(); location.reload(); });
      });
    }
    if (a === 'del') {
      return ask('Delete your account?', 'This deletes your account and all saved progress, on every device. It can\'t be undone.', 'Delete account', true, 'Delete your account and all saved progress? This cannot be undone.').then(function (yes) {
        if (!yes) return;
        return sb.rpc('delete_own_account').then(function (r) {
          if (r.error) { open(); return render('Could not delete: ' + r.error.message); }
          // The account is already gone on the server, so only clear this phone's sign-in.
          // A normal (global) sign-out asks the server first, and when that fails the
          // saved sign-in stays and the app still shows "Signed in as" after the reload.
          return sb.auth.signOut({ scope: 'local' }).then(forget, forget).then(function () { wipeLocal(); location.reload(); });
        });
      });
    }
  }
  // "Are you sure?" in the app's own dialog when it's there (index.html window.tjAsk), else the system one.
  // Cancel brings the account sheet back.
  function ask(title, body, ok, danger, fallback) {
    close();
    var p = window.tjAsk ? window.tjAsk({ title: title, body: body, ok: ok, danger: danger }) : Promise.resolve(confirm(fallback));
    return p.then(function (yes) { if (!yes) open(); return yes; });
  }
  // Sign out everywhere; if the server can't be reached or refuses, still sign this phone out.
  function signOutHere() {
    return sb.auth.signOut().then(function (r) {
      if (r && r.error) return sb.auth.signOut({ scope: 'local' }).then(forget, forget);
    }, function () { return sb.auth.signOut({ scope: 'local' }).then(forget, forget); });
  }
  // Belt and braces: drop the saved sign-in by hand too.
  function forget() { try { localStorage.removeItem('tjrehab.auth'); localStorage.removeItem('tjrehab.auth-code-verifier'); } catch (e) {} user = null; }
  function wipeLocal() { localStorage.removeItem(KEY); localStorage.removeItem(TS); localStorage.removeItem(SKIP); }

  window.tjAccount = { open: open, close: close, client: sb, user: function () { return user; } };

  function start() {
    mount();
    sb.auth.onAuthStateChange(function (event, session) {
      var was = user && user.id;
      user = session ? session.user : null;
      window.TJ_ACCT_NAME = user && user.user_metadata && (user.user_metadata.full_name || user.user_metadata.name) || '';
      syncPill();
      if (user && user.id !== was) reconcile();
      try { window.dispatchEvent(new Event('tjauth')); } catch (e) {}
    });
    sb.auth.getSession().then(function (r) {
      // A saved sign-in is trusted without asking the server. Check it once, and if the
      // account no longer exists (deleted, or removed by an admin), sign this phone out.
      if (r.data.session) {
        sb.auth.getUser().then(function (g) {
          var st = g && g.error && g.error.status;
          if (st === 401 || st === 403 || st === 404) {
            sb.auth.signOut({ scope: 'local' }).then(forget, forget).then(function () { syncPill(); try { window.dispatchEvent(new Event('tjauth')); } catch (e) {} });
          }
        });
      }
      // The welcome screen has its own Create account button, so don't stack the sheet on top of it.
      var welcome = document.querySelector('#v-setup.onb');
      if (!r.data.session && !localStorage.getItem(SKIP) && !welcome) open();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
