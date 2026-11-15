// Song rows shared by the library drawer's modes and the song pill: a small vinyl in the song's colours
// (or a NetEase song's album cover), title, artist, tags; the playing song marked. In Chinese, a foreign
// NetEase song also shows NetEase's own Chinese title (`translated`). With `actions`, each row
// also has "play next" and "add to queue" (the player's queue) on hover.

import { getLang, t } from '../i18n.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// the songs with colours of their own (the Colours panel): a small mark by their title
export const ownColours = new Set();
export const ownMark = (key) => (ownColours.has(key) ? `<i class="sw-own" title="${t('Has its own colours')}"></i>` : '');

export const vinyl = (song, spinning) =>
  `<span class="sw-vinyl${spinning ? ' spin' : ''}" style="--c1:${song.colors[0]};--c2:${song.colors[1]}"><span class="sw-label"></span></span>`;

// one row per song (the current one marked); a NetEase song shows its album cover
export function songRows(songs, current, { actions = false } = {}) {
  return `<div class="sw-list">${songs.map((s, i) => `
    <div class="sw-row">
    <button class="sw-item${s.key === current ? ' is-current' : ''}" data-key="${esc(s.key)}" style="--c1:${s.colors[0]};--c2:${s.colors[1]}">
      <span class="sw-num">${String(i + 1).padStart(2, '0')}</span>
      ${s.cover ? `<img class="sw-cover" src="${esc(s.cover)}?param=88y88" alt="" loading="lazy">` : vinyl(s, s.key === current)}
      <span class="sw-info">
        <span class="sw-title">${esc(s.title)}${ownMark(s.key)}${s.translated && getLang() === 'zh' ? `<span class="sw-trans">${esc(s.translated)}</span>` : ''}</span>
        <span class="sw-meta">${esc(s.artist || (s.format ? t('{format} file', { format: s.format.toUpperCase() }) : ''))}${s.version ? ` · ${esc(s.version)}` : ''}</span>
        ${s.detail ? `<span class="sw-detail">${esc(s.detail)}</span>` : ''}
        <span class="sw-tags">${s.year ? `<span>${s.year}</span>` : ''}${s.bpm ? `<span>${s.bpm} BPM</span>` : ''}${s.duration ? `<span>${fmt(s.duration)}</span>` : ''}${(s.badges ?? []).map((b) => `<span>${esc(t(b))}</span>`).join('')}${s.note ? `<span class="sw-note">${esc(t(s.note))}</span>` : ''}</span>
      </span>
      ${s.key === current ? `<span class="sw-eq" aria-label="${t('Now playing')}"><i></i><i></i><i></i></span>` : ''}
    </button>
    ${actions && s.key !== current ? `<span class="sw-acts"><button class="sw-act" data-act="next" data-key="${esc(s.key)}" title="${t('Play next')}">⤒</button><button class="sw-act" data-act="add" data-key="${esc(s.key)}" title="${t('Add to queue')}">+</button></span>` : ''}
    </div>`).join('')}</div>`;
}
