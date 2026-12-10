import { el } from '../util.js';

export function movementResultActions({ onRedo, onNext, nextLabel = 'Next' }) {
  return el('div', { class: 'reveal-actions movement-result-actions' },
    el('button', { class: 'btn secondary', type: 'button', onClick: onRedo }, 'Redo Test'),
    el('button', { class: 'btn', type: 'button', onClick: onNext }, nextLabel),
  );
}
