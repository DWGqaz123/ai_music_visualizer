// A small card above the player, bottom right (the deep analysis finished): a title, a line of text, an
// optional button and a close button. One at a time (a new one replaces it). With a button it stays until it
// is used or closed; without one it closes itself after `ms`.

import { esc } from './songList.js';

let el = null;
let timer = null;

// { title, text, action: { label, run() } | null, ms }
export function notice({ title, text, action = null, ms = 8000 }) {
  closeNotice();
  el = document.createElement('div');
  el.className = 'notice';
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="notice-text"><b>${esc(title)}</b><span>${esc(text)}</span></div>
    ${action ? `<button class="notice-act">${esc(action.label)}</button>` : ''}
    <button class="notice-close" title="Close" aria-label="Close">×</button>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => e.stopPropagation());
  el.querySelector('.notice-close').addEventListener('click', closeNotice);
  el.querySelector('.notice-act')?.addEventListener('click', () => {
    closeNotice();
    action.run();
  });
  requestAnimationFrame(() => el?.classList.add('show'));
  if (!action) timer = setTimeout(closeNotice, ms);
}

export function closeNotice() {
  clearTimeout(timer);
  el?.remove();
  el = null;
}
