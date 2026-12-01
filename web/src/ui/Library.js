// Song library: hovering the song pill at the top (or clicking it) brings out a card for the playing song
// that flies from the pill to the left side, then unfolds downwards into the library:
//   card     cover (or a vinyl in the song's colours), title, artist · album, length, source, analysis,
//            and where it was chosen from
//   library  opened at the list the song was chosen from (its row marked), in three modes:
//              Local     imported files (with the import button) and the curated songs
//              NetEase   the account, search, daily picks, the account's playlists and a playlist's songs
//                        (NeteaseView.js; desktop app only)
//              Analysed  every song with a deep analysis, imported or NetEase, newest first (desktop app)
// Opened by hovering, it folds back (and flies into the pill) once the pointer has left the pill and the
// card for a moment; opened by a click it stays until a click outside or Esc; pinned (📌) it stays. Choosing
// a song calls onSelect(key, list) (list: the songs of the list it was chosen in: the player's queue becomes
// that list); a row's "play next" / "add to queue" call onQueue(action, song). The mode and the pin are remembered in this browser (best effort). find(key)
// gives any song the library has listed (for the pill's title).

import { t } from '../i18n.js';
import { NeteaseView } from './NeteaseView.js';
import { esc, songRows, vinyl } from './songList.js';

const STORE = 'soundscape-library';
const FLY_MS = 1000; // the card's flight from the pill (2026-11-12: 320 ms, then 700 ms, were too quick)
const FLY_BACK_MS = 450; // and back into it (quicker)
const UNFOLD_MS = 450; // the library unfolding below it (keep in step with .lib-panel's transition)
const UNFOLD_AT = 0.5; // it starts unfolding this far into the card's flight
const PILL_END = 0.4; // at the pill the card is this much of the pill's size, round its centre (sinks into it)
const PILL_RAISE = 0.35; // and that point raised by this much of the pill's height
const SOURCE = { curated: 'Curated', local: 'My files', netease: 'NetEase' };
const ANALYSIS = { curated: 'Curated analysis', deep: 'Deep analysis', instant: 'Instant layer', live: 'Listening…' };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
}

export class Library {
  // sources: sources/index.js SOURCES; current(): the playing song's key; analysis(): its layer (curated /
  // deep / instant / live); anchor(): the pill's DOMRect (the card flies from there); onSelect(key); onImport();
  // analysed(): the songs with a deep analysis (desktop app; null in the browser)
  constructor(container, { sources, current, analysis = () => null, anchor, onSelect, onImport, toast, analysed = null, onQueue = null }) {
    Object.assign(this, { current, analysis, anchor, onSelect, onImport, analysed, onQueue });
    this.analysedList = null; // loaded when the mode is shown
    this.src = Object.fromEntries(sources.map((s) => [s.id, s]));
    this.known = new Map(); // key -> song, everything listed so far
    this.lists = { curated: [], local: [] };
    this.contexts = new Map(); // song key -> where it was chosen: { mode, label, list? (NetEase) }
    const saved = load();
    this.netease = this.src.netease ? new NeteaseView(this.src.netease, { toast, redraw: () => this.render(), remember: (songs) => this.remember(songs) }) : null;
    this.mode = this.modes().some(([id]) => id === saved.mode) ? saved.mode : 'local';
    this.pinned = !!saved.pinned;
    this.sticky = false; // opened by a click (not by hovering)
    this.root = document.createElement('aside');
    this.root.className = 'lib';
    this.root.setAttribute('aria-label', t('Song library'));
    container.appendChild(this.root);
    this.root.addEventListener('click', (e) => e.stopPropagation());
    this.over = { pill: false, lib: false }; // where the pointer is
    this.root.addEventListener('pointerenter', () => this.pointer('lib', true));
    this.root.addEventListener('pointerleave', () => this.pointer('lib', false));
    document.addEventListener('click', () => this.close());
    window.addEventListener('keydown', (e) => e.code === 'Escape' && this.close());
    if (this.pinned) this.open(true, { sticky: true, animate: false });
  }

  save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ mode: this.mode, pinned: this.pinned }));
    } catch {
      // storage blocked: not remembered
    }
  }

  remember(songs) {
    for (const s of songs) this.known.set(s.key, s);
    return songs;
  }

  find(key) {
    return this.known.get(key) ?? null;
  }

  // read the local lists again (after an import) and redraw
  async refresh() {
    await Promise.all(['curated', 'local'].filter((id) => this.src[id]).map(async (id) => {
      try {
        this.lists[id] = this.remember(await this.src[id].list());
      } catch (err) {
        console.error(err);
      }
    }));
    await this.netease?.refresh();
    this.render();
  }

  get isOpen() {
    return this.root.classList.contains('open');
  }

  // ---- opening and closing ----

  // the pointer over the pill or the library keeps it open; once it is over neither, a library opened by
  // hovering folds after a moment (checked again when the opening has finished: not mid-flight)
  pointer(where, on) {
    this.over[where] = on;
    if (on) clearTimeout(this.leaveTimer);
    else this.release();
  }

  release() {
    clearTimeout(this.leaveTimer);
    if (this.sticky || this.pinned || this.opening || this.over.pill || this.over.lib || !this.isOpen) return;
    this.leaveTimer = setTimeout(() => this.close(), 350);
  }

  close() {
    if (this.pinned || !this.isOpen) return;
    this.open(false);
  }

  // on: open (at the playing song's list) or fold back into the pill
  open(on, { sticky = false, animate = true } = {}) {
    clearTimeout(this.leaveTimer);
    if (on) {
      this.sticky = this.sticky || sticky;
      if (this.isOpen && (this.opening || this.root.classList.contains('unfolded'))) return; // (open or opening)
    }
    clearTimeout(this.stepTimer);
    if (!on) {
      this.sticky = false;
      this.opening = false;
      this.root.classList.remove('unfolded');
      this.stepTimer = setTimeout(() => {
        this.fly(false);
        this.stepTimer = setTimeout(() => {
          this.root.classList.remove('open', 'flying');
          this.root.querySelector('.lib-card')?.removeAttribute('style'); // (back in the pill: nothing kept)
        }, FLY_BACK_MS);
      }, animate ? UNFOLD_MS * 0.6 : 0);
      return;
    }
    this.opening = true;
    this.goToContext();
    if (this.mode === 'deep') this.loadAnalysed();
    this.root.classList.add('open');
    this.render();
    if (!animate) {
      this.opening = false;
      this.root.classList.add('unfolded');
      return;
    }
    this.fly(true);
    this.stepTimer = setTimeout(() => {
      this.opening = false;
      this.root.classList.add('unfolded');
      this.root.querySelector('.sw-item.is-current')?.scrollIntoView({ block: 'center' });
      this.release(); // the pointer may have left during the flight
    }, FLY_MS * UNFOLD_AT);
  }

  toggle() {
    if (this.isOpen && this.sticky) this.open(false);
    else this.open(true, { sticky: true });
  }

  // the card from the pill to its place (out) or back (in). At the pill it is the pill's box shrunk to
  // PILL_END round its centre, with round ends (the corner radii make up for the uneven scale). Going back it fades early (from 15 % to 60 %
  // of the flight), so the squeeze into the pill's proportions is not seen; coming out it fades in over the
  // first quarter.
  fly(out) {
    const card = this.root.querySelector('.lib-card');
    const from = this.anchor?.();
    if (!card || !from) return;
    this.root.classList.add('flying');
    // its place without any earlier flight on it (a transform moves the measured box too)
    card.style.transition = 'none';
    card.style.transform = 'none';
    card.style.borderRadius = '';
    const to = card.getBoundingClientRect();
    const w = from.width * PILL_END;
    const h = from.height * PILL_END;
    const sx = w / to.width;
    const sy = h / to.height;
    const left = from.left + (from.width - w) / 2;
    const top = from.top + (from.height - h) / 2 - from.height * PILL_RAISE;
    const at = `translate(${left - to.left}px, ${top - to.top}px) scale(${sx}, ${sy})`;
    const r = h / 2; // round ends
    const pillRound = `${r / sx}px / ${r / sy}px`;
    const radius = getComputedStyle(card).borderRadius;
    card.style.transform = out ? at : 'none';
    card.style.borderRadius = out ? pillRound : radius;
    card.style.opacity = out ? '0' : '1';
    card.getBoundingClientRect(); // (start from there)
    const ms = out ? FLY_MS : FLY_BACK_MS;
    const ease = `${ms}ms cubic-bezier(0.22, 1, 0.36, 1)`;
    const fade = out ? `opacity ${ms * 0.25}ms ease` : `opacity ${ms * 0.45}ms ease ${ms * 0.15}ms`;
    card.style.transition = `transform ${ease}, border-radius ${ease}, ${fade}`;
    card.style.transform = out ? 'none' : at;
    card.style.borderRadius = out ? radius : pillRound;
    card.style.opacity = out ? '1' : '0';
    if (out) setTimeout(() => this.root.classList.remove('flying'), FLY_MS);
  }

  // the list the playing song was chosen from
  goToContext() {
    const ctx = this.contexts.get(this.current());
    if (!ctx) return;
    this.mode = ctx.mode;
    if (ctx.list) this.netease.list = { ...ctx.list };
  }

  // the modes there are here: [id, label]
  modes() {
    return [['local', t('Local')], ...(this.netease ? [['netease', t('NetEase')]] : []), ...(this.analysed ? [['deep', t('Analysed')]] : [])];
  }

  showMode(mode) {
    this.mode = this.modes().some(([id]) => id === mode) ? mode : 'local';
    this.save();
    if (this.mode === 'deep') this.loadAnalysed();
    this.render();
  }

  // the analysed songs again (shown each time: an analysis may have finished meanwhile)
  async loadAnalysed() {
    try {
      this.analysedList = this.remember(await this.analysed());
    } catch (err) {
      console.error(err);
      this.analysedList = [];
    }
    if (this.mode === 'deep') this.render();
  }

  // ---- drawing ----

  cardHtml(current) {
    const s = this.find(current);
    const ctx = this.contexts.get(current);
    const source = current.includes(':') ? current.slice(0, current.indexOf(':')) : 'curated';
    const tags = [s?.duration ? fmt(s.duration) : null, t(SOURCE[source]), t(ANALYSIS[this.analysis()] ?? ''), s?.note && t(s.note)].filter(Boolean);
    return `<div class="lib-card">
        ${s?.cover ? `<img class="lib-cover" src="${esc(s.cover)}?param=240y240" alt="">` : `<span class="lib-cover">${s ? vinyl(s, true) : ''}</span>`}
        <div class="lib-now">
          <div class="lib-now-title">${esc(s?.title ?? '')}</div>
          <div class="sw-meta">${esc([s?.artist, s?.album || s?.version].filter(Boolean).join(' · '))}</div>
          <div class="sw-tags">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
          ${ctx ? `<div class="lib-from">${t('From {list}', { list: esc(t(ctx.label)) })}</div>` : ''}
        </div>
        <div class="lib-card-btns">
          <button class="lib-btn lib-pin${this.pinned ? ' is-on' : ''}" title="${this.pinned ? t('Unpin') : t('Keep open')}" aria-pressed="${this.pinned}">📌</button>
          <button class="lib-btn lib-close" title="${t('Close (Esc)')}">×</button>
        </div>
      </div>`;
  }

  analysedHtml(current) {
    const list = this.analysedList;
    if (!list) return `<div class="sw-empty">${t('Loading…')}</div>`;
    return `<div class="lib-section">${t('Deep analysis')} <span>${list.length}</span></div>
      ${list.length ? songRows(list, current, this.rowOpts) : `<div class="sw-empty">${t('No song has a deep analysis yet: open a song and run the deep analysis.')}</div>`}`;
  }

  localHtml(current) {
    const files = this.lists.local;
    return `
      ${this.src.local ? `<div class="lib-section">${t('My files')} <span>${files.length}</span></div>
        ${this.onImport ? `<button class="sw-import">${t('Import audio files…')}</button><div class="sw-hint">${t('or drop mp3 / m4a / flac / wav files onto the window')}</div>` : ''}
        ${files.length ? songRows(files, current, this.rowOpts) : `<div class="sw-empty">${t('No imported songs yet.')}</div>`}` : ''}
      ${this.src.curated ? `<div class="lib-section">${t('Curated')} <span>${this.lists.curated.length}</span></div>
        ${songRows(this.lists.curated, current, this.rowOpts)}` : ''}`;
  }

  render() {
    if (!this.isOpen) return;
    const current = this.current();
    const scroll = this.root.querySelector('.lib-body')?.scrollTop ?? 0;
    const card = this.root.querySelector('.lib-card');
    // a redraw during a flight keeps the card where it is in the flight
    const keep = card && this.root.classList.contains('flying') && { transform: card.style.transform, opacity: card.style.opacity, transition: card.style.transition, borderRadius: card.style.borderRadius };
    const modes = this.modes().length > 1
      ? `<div class="sw-tabs" role="tablist">${this.modes().map(([id, label]) => `<button class="sw-tab${id === this.mode ? ' is-on' : ''}" role="tab" aria-selected="${id === this.mode}" data-tab="${id}">${label}</button>`).join('')}</div>`
      : `<div class="lib-title">${t('Songs')}</div>`;
    this.root.innerHTML = `${this.cardHtml(current)}
      <div class="lib-panel">
        <div class="lib-head">${modes}</div>
        <div class="lib-body">${this.mode === 'netease' ? this.netease.html(current) : this.mode === 'deep' ? this.analysedHtml(current) : this.localHtml(current)}</div>
      </div>`;
    if (keep) Object.assign(this.root.querySelector('.lib-card').style, keep); // (a redraw mid-flight)
    const body = this.root.querySelector('.lib-body');
    if (this.lastMode === this.mode) body.scrollTop = scroll;
    this.lastMode = this.mode;
    for (const tab of this.root.querySelectorAll('.sw-tab')) tab.addEventListener('click', () => this.showMode(tab.dataset.tab));
    this.root.querySelector('.lib-pin').addEventListener('click', () => {
      this.pinned = !this.pinned;
      this.sticky = this.sticky || this.pinned;
      this.save();
      this.render();
    });
    this.root.querySelector('.lib-close').addEventListener('click', () => {
      this.pinned = false;
      this.save();
      this.open(false);
    });
    this.root.querySelector('.sw-import')?.addEventListener('click', () => this.onImport());
    for (const item of this.root.querySelectorAll('.sw-item')) {
      item.addEventListener('click', () => {
        const key = item.dataset.key;
        if (key === current) return;
        this.contexts.set(key, this.contextOf(key));
        const list = this.listOf(key);
        if (!this.pinned) this.open(false);
        this.onSelect(key, list);
      });
    }
    for (const b of this.root.querySelectorAll('.sw-act')) {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onQueue(b.dataset.act, this.find(b.dataset.key));
      });
    }
    if (this.mode === 'netease') this.netease.bind(body);
  }

  get rowOpts() {
    return { actions: !!this.onQueue };
  }

  // the list a song is being chosen in (it becomes the queue)
  listOf(key) {
    if (this.mode === 'deep') return this.analysedList ?? [];
    if (this.mode === 'local') return this.lists.local.some((s) => s.key === key) ? this.lists.local : this.lists.curated;
    return this.netease.list.songs;
  }

  // where a song is being chosen from (shown on its card, opened next time)
  contextOf(key) {
    if (this.mode === 'deep') return { mode: 'deep', label: 'Analysed' };
    if (this.mode === 'local') return { mode: 'local', label: this.lists.local.some((s) => s.key === key) ? 'My files' : 'Curated' };
    const list = this.netease.list;
    return list ? { mode: 'netease', label: list.title, list: { ...list } } : { mode: 'netease', label: 'NetEase' };
  }
}
