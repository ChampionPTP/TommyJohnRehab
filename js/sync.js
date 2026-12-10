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
    '#tjacc.on{display:flex}#tjacc .s{width:100%;max-width:440px;background:var(--card,#14181f);color:var(--ink,#f0f2f5);border:1px solid var(--line,rgba(255,255,255,.08));border-radius:20px 20px 0 0;padding:24px 16px calc(24px + env(safe-area-inset-bottom,0px));box-shadow:0 -10px 40px rgba(0,0,0,.5)}' +
    '@media(min-width:700px){#tjacc{align-items:center}#tjacc .s{border-radius:20px}}' +
    '#tjacc h2{font:700 22px/1.15 "Barlow Condensed",Inter,sans-serif;letter-spacing:.01em;margin:0 0 8px}#tjacc p{margin:0 0 16px;color:var(--mute,#9aa3b2);font-size:14px;line-height:1.45}#tjacc p b{color:var(--ink,#f0f2f5)}' +
    '#tjacc input{width:100%;box-sizing:border-box;min-height:48px;margin:0 0 12px;padding:12px;border-radius:12px;border:1px solid var(--line,rgba(255,255,255,.08));background:var(--surface-2,#1b2029);color:var(--ink,#f0f2f5);font-size:16px}' +
    '#tjacc button{width:100%;min-height:48px;padding:12px 16px;border:0;border-radius:12px;font:600 16px/1.2 var(--font,Inter,sans-serif);margin:0 0 8px;cursor:pointer}' +
    '#tjacc .p{background:var(--action,#dc2626);color:#fff}#tjacc .g{background:var(--surface-2,#1b2029);color:var(--ink,#f0f2f5)}#tjacc .l{background:none;color:var(--mute,#9aa3b2)}#tjacc .d{background:none;color:var(--danger,#f87171);margin-top:8px}' +
    '#tjacc .e{color:var(--danger,#f87171);font-size:14px;min-height:20px;margin:0 0 8px}' +
'#tjpill{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(88px + env(safe-area-inset-bottom,0px));z-index:60;display:none;padding:9px 16px;border-radius:999px;border:1px solid #2a303b;background:rgba(20,24,31,.92);color:#e8e9ec;font:600 12px Inter,-apple-system,sans-serif;cursor:pointer}';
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
  }
  // The pill shows on the profile/setup screen only, until the app has its own Account entry.
  function syncPill() {
    if (!pill) return;
    pill.textContent = user ? 'Account: ' + user.email : 'Sign in to save your progress';
    pill.style.display = (!window.TJ_ACCOUNT_IN_APP && location.hash === '#setup') ? 'block' : 'none';
  }
  function close() { el.classList.remove('on'); }
  function open() { render(); el.classList.add('on'); }

  function render(msg) {
    if (user) {
      el.innerHTML = '<div class="s"><h2>Your account</h2><p>Signed in as <b>' + esc(user.email) + '</b>. Your progress is saved to your Champion account and follows you to any phone.</p>' +
        '<div class="e">' + esc(msg || '') + '</div>' +
        '<button class="g" data-a="close">Done</button><button class="l" data-a="out">Sign out</button><button class="d" data-a="del">Delete my account</button></div>';
    } else {
      el.innerHTML = '<div class="s"><h2>Save your progress</h2><p>Create a free account so your rehab plan and check-ins are backed up and follow you to a new phone.</p>' +
        '<input id="tjem" type="email" autocomplete="email" placeholder="Email" inputmode="email">' +
        '<input id="tjpw" type="password" autocomplete="current-password" placeholder="Password (8+ characters)">' +
        '<div class="e">' + esc(msg || '') + '</div>' +
        '<button class="p" data-a="in">Sign in</button><button class="g" data-a="up">Create an account</button>' +
        '<button class="l" data-a="reset">Forgot password</button><button class="l" data-a="skip">Not now</button></div>';
    }
    el.querySelectorAll('[data-a]').forEach(function (b) { b.addEventListener('click', function () { act(b.getAttribute('data-a')); }); });
  }
  function creds() {
    return { email: (document.getElementById('tjem').value || '').trim(), password: document.getElementById('tjpw').value || '' };
  }
  function act(a) {
    var c;
    if (a === 'close') return close();
    if (a === 'skip') { localSet(SKIP, '1'); return close(); }
    if (a === 'in' || a === 'up') {
      c = creds();
      if (!c.email || c.password.length < 8) return render('Enter your email and a password of at least 8 characters.');
      var p = a === 'in' ? sb.auth.signInWithPassword(c) : sb.auth.signUp(c);
      return p.then(function (r) {
        if (r.error) return render(r.error.message);
        if (!r.data.session) return render('Check your email to confirm your account, then sign in.');
        close();
      });
    }
    if (a === 'reset') {
      c = creds();
      if (!c.email) return render('Enter your email first.');
      return sb.auth.resetPasswordForEmail(c.email).then(function (r) { render(r.error ? r.error.message : 'If that email has an account, a reset link is on its way.'); });
    }
    if (a === 'out') {
      return ask('Sign out?', 'Your progress is saved to your account. Sign in again to get it back on this phone.', 'Sign out', false, 'Sign out of your account? Your progress is saved to your account.').then(function (yes) {
        if (!yes) return;
        return push().then(function () { return sb.auth.signOut(); }).then(function () { wipeLocal(); location.reload(); });
      });
    }
    if (a === 'del') {
      return ask('Delete your account?', 'This deletes your account and all saved progress, on every device. It can\'t be undone.', 'Delete account', true, 'Delete your account and all saved progress? This cannot be undone.').then(function (yes) {
        if (!yes) return;
        return sb.rpc('delete_own_account').then(function (r) {
          if (r.error) { open(); return render('Could not delete: ' + r.error.message); }
          return sb.auth.signOut().then(function () { wipeLocal(); location.reload(); });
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
  function wipeLocal() { localStorage.removeItem(KEY); localStorage.removeItem(TS); localStorage.removeItem(SKIP); }

  window.tjAccount = { open: open, close: close, client: sb, user: function () { return user; } };

  function start() {
    mount();
    sb.auth.onAuthStateChange(function (event, session) {
      var was = user && user.id;
      user = session ? session.user : null;
      syncPill();
      if (user && user.id !== was) reconcile();
      try { window.dispatchEvent(new Event('tjauth')); } catch (e) {}
    });
    sb.auth.getSession().then(function (r) {
      if (!r.data.session && !localStorage.getItem(SKIP)) open();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
