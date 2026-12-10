import { openExternal, isNative } from '../native.js';
import { SITE_URL } from '../proxy-config.js';
// Small in-app YouTube player. A centered 16:9 card over a dimmed backdrop
// (bottom-anchored on phones), with the exercise name above the video.
// Backdrop tap, the ✕ button and Escape all close it. One player at a time.
//
//   openVideoModal({ url, title, footer, portrait })   → returns { close }
//       portrait: true gives a 9:16 player sized to the viewport height
//       (the set-up instruction videos are portrait, like the capture screen)
//   openSetupVideoModal({ url, title, onContinue })
//       → same player with a "Continue to test capture" button under the
//         video; onContinue runs after the modal closes (user gesture).
//   extractYouTubeId(url)            → 11-char id or null

import { el } from '../util.js';

let active = null;

export function extractYouTubeId(url) {
  if (!url || typeof url !== 'string') return null;
  if (url.toLowerCase() === 'watch') return null;
  const patterns = [
    /(?:youtube\.com\/watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m) return m[1];
  }
  return null;
}

// Where the player frame points. In a browser it is YouTube's own embed. In
// the store app the bundle is served from capacitor://localhost, which sends
// YouTube no referrer, and YouTube answers with "Error 153" instead of the
// video. There the frame loads a small wrapper page on the live site
// (/yt.html), and YouTube sees that page's https address.
//
// Demos start muted (Dec 9, 2026, tester feedback: "When I play an exercise
// demo clip, my podcast turns off"). A video that starts with sound takes the
// phone's audio away from whatever was playing; a muted one plays alongside
// it. No demo opens with someone talking (Anthony), and the player's own
// speaker button turns the sound on. yt.html carries the same setting.
export function playerSrc(id, native = isNative()) {
  return native
    ? `${SITE_URL}/yt.html?v=${id}`
    : `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&rel=0&modestbranding=1&playsinline=1`;
}

export function closeVideoModal() { active?.close(); }

export function openVideoModal({ url, title = '', footer = null, portrait = false } = {}) {
  const id = extractYouTubeId(url);
  if (!id) { openExternal(url); return null; }
  closeVideoModal();

  const overlay = el('div', {
    style: 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.72);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;',
    role: 'dialog', 'aria-modal': 'true', 'aria-label': title ? `Video: ${title}` : 'Exercise video',
  });
  // Portrait: the card is as tall as the screen allows and the player keeps
  // 9:16 inside it (header + footer take ~170px), so on a phone the demo is
  // nearly full-screen like the capture view it mirrors.
  const cardWidth = portrait ? 'min(100%, calc((100dvh - 32px - 170px) * 9 / 16))' : 'min(640px,100%)';
  const card = el('div', {
    style: `width:${cardWidth};background:#0f1115;border:1px solid rgba(255,255,255,.1);border-radius:16px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.6);`,
  });
  const header = el('div', { style: 'display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;' },
    el('div', { style: 'flex:1;min-width:0;font-size:15px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, title || 'Exercise video'),
    el('a', { href: `https://www.youtube.com/watch?v=${id}`, target: '_blank', rel: 'noopener', title: 'Open on YouTube',
      style: 'font-size:11px;color:rgba(255,255,255,.6);text-decoration:none;padding:4px 8px;border:1px solid rgba(255,255,255,.14);border-radius:999px;' }, 'YouTube ↗'),
    el('button', { type: 'button', 'aria-label': 'Close video', onclick: () => close(),
      style: 'width:32px;height:32px;border-radius:50%;border:0;background:rgba(255,255,255,.1);color:#fff;font-size:15px;cursor:pointer;' }, '✕'),
  );
  const frameWrap = el('div', { style: `position:relative;width:100%;aspect-ratio:${portrait ? '9/16' : '16/9'};background:#000;` },
    el('iframe', {
      src: playerSrc(id),
      referrerpolicy: 'strict-origin-when-cross-origin',
      style: 'position:absolute;inset:0;width:100%;height:100%;border:0;',
      allow: 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen',
      allowfullscreen: 'true', title: title || 'Exercise video',
    }),
  );
  card.append(header, frameWrap);
  if (footer) card.append(footer);
  overlay.append(card);

  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    if (active?.overlay !== overlay) return;
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    active = null;
  };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  card.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  active = { overlay, close };
  return { close };
}

// Set-up instruction video with a "Continue to test capture" action beneath
// the player. Used by the test instruction screens so an athlete can watch
// the set-up, then go straight into capture without leaving the app.
export function openSetupVideoModal({ url, title = 'Set-up instructions', onContinue } = {}) {
  let handle = null;
  const continueBtn = el('button', {
    type: 'button', class: 'btn',
    style: 'width:100%;justify-content:center;',
    onclick: () => { handle?.close(); onContinue?.(); },
  }, 'Continue to test capture', el('span', { class: 'arrow', style: 'margin-left:8px;' }, '\u2192'));
  const footer = el('div', { style: 'padding:12px 14px 14px;border-top:1px solid rgba(255,255,255,.08);background:#0f1115;' },
    el('div', { style: 'font-size:13px;color:rgba(255,255,255,.6);margin-bottom:10px;text-align:center;' },
      'Set up your phone and space as shown, then continue.'),
    continueBtn,
  );
  handle = openVideoModal({ url, title, footer, portrait: true });
  return handle;
}
