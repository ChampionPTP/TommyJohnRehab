// Test intro screen (movement screen, posture, power tests): the set-up video
// front and centre with three cues under it — phone, stance, reps — and one
// way in. "Watch and start" opens the video in the in-app pop-up whose
// "Continue to test capture" button starts the camera; "skip to camera" is
// for athletes who have done the test before. With no video the primary
// button starts the camera directly. Replaces the old studio intro
// (chips, meta row, checklist, walkthrough) — Diwesh, Oct 22 2026.
//
//   renderTestIntro({ eyebrow, title, testId, videoUrl, cues, onStart, backHref, onCancel })
//   onStart() runs inside the user gesture (prime speech there).

import { el } from '../util.js';
import { openSetupVideoModal, extractYouTubeId } from './video-modal.js';
import { getIntroCues } from '../data/test-intro-cues.js';

const ICONS = {
  phone:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>',
  stance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="4" r="2"/><path d="M12 6v7M8 10h8M12 13l-3 8M12 13l3 8"/></svg>',
  reps:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/></svg>',
  play:   '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
};

// YouTube's portrait thumbnail for Shorts; falls back to the standard one.
function thumbUrls(videoUrl) {
  const id = extractYouTubeId(videoUrl);
  if (!id) return null;
  return [`https://i.ytimg.com/vi/${id}/oardefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`];
}

export function renderTestIntro({ eyebrow, title, testId, videoUrl = null, cues = null, onStart, backHref, onCancel, prev = null }) {
  const c = cues || getIntroCues(testId) || {};
  const hasVideo = !!extractYouTubeId(videoUrl);

  const openVideo = () => openSetupVideoModal({
    url: videoUrl, title: `${title} — set-up instructions`, onContinue: onStart,
  });

  let thumb = null;
  if (hasVideo) {
    const [primary, fallback] = thumbUrls(videoUrl);
    const img = el('img', { src: primary, alt: '', class: 'intro-video-img' });
    img.onerror = () => { if (img.src !== fallback) img.src = fallback; else img.style.display = 'none'; };
    thumb = el('button', { class: 'intro-video', type: 'button', 'aria-label': `Play the ${title} set-up video`, onClick: openVideo },
      img,
      el('span', { class: 'intro-video-play', html: ICONS.play }),
      el('span', { class: 'intro-video-caption' }, 'Watch the set-up'),
    );
  }

  const cue = (key, label) => c[key] && el('div', { class: 'intro-cue' },
    el('span', { class: 'intro-cue-icon', html: ICONS[key] }),
    el('span', { class: 'intro-cue-label' }, label),
    el('span', { class: 'intro-cue-text' }, c[key]),
  );

  return el('div', { class: 'intro' },
    // "All tests" is the old "Cancel": it goes to the same list, with a name
    // that says where it goes. `prev` adds a way back to redo the last test.
    prev && el('div', { class: 'intro-top intro-nav' },
      el('a', { class: 'intro-cancel intro-prev', href: prev.href }, `\u2039 Back to ${prev.label}`),
    ),
    el('div', { class: 'intro-top' },
      el('div', { class: 'studio-eyebrow' }, eyebrow),
      el('a', { class: 'intro-cancel', href: backHref, onClick: onCancel }, 'All tests'),
    ),
    el('h1', { class: 'intro-title' }, title),
    thumb,
    (c.phone || c.stance || c.reps) && el('div', { class: 'intro-cues' },
      cue('phone', 'Phone'), cue('stance', 'Stance'), cue('reps', c.repsLabel || 'Reps'),
    ),
    c.note && el('p', { class: 'intro-note' }, c.note),
    el('div', { class: 'intro-actions' },
      hasVideo
        ? el('button', { class: 'btn intro-start', type: 'button', onClick: openVideo },
            'Watch and start', el('span', { class: 'arrow' }, '→'))
        : el('button', { class: 'btn intro-start', type: 'button', onClick: onStart },
            'Start', el('span', { class: 'arrow' }, '→')),
      hasVideo && el('button', { class: 'intro-skip', type: 'button', onClick: onStart }, 'I know this one — skip to camera'),
    ),
  );
}
