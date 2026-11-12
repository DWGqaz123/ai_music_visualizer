// Song library: a drawer on the left (opened from the song pill at the top), in two modes:
//   Local    imported files (with the import button) and the curated songs
//   NetEase  the account, search, daily picks, the account's playlists and a playlist's songs
//            (NeteaseView.js; desktop app only)
// Choosing a song calls onSelect(key). The drawer closes after a choice unless it is pinned; the mode and
// the pin are remembered in this browser (best effort). Esc or a click outside closes it (unpinned).
// find(key) gives any song the drawer has listed (for the pill's title).

import { NeteaseView } from './NeteaseView.js';
import { songRows } from './songList.js';

const STORE = 'soundscape-library';
function load() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
}

export class Library {
  // sources: sources/index.js SOURCES; current(): the playing song's key; onSelect(key); onImport()
  constructor(container, { sources, current, onSelect, onImport, toast }) {
    this.src = Object.fromEntries(sources.map((s) => [s.id, s]));
    this.current = current;
    this.onSelect = onSelect;
    this.onImport = onImport;
    this.known = new Map(); // key -> song, everything listed so far
    this.lists = { curated: [], local: [] };
    const saved = load();
    this.netease = this.src.netease ? new NeteaseView(this.src.netease, { toast, redraw: () => this.render(), remember: (songs) => this.remember(songs) }) : null;
    this.mode = saved.mode === 'netease' && this.netease ? 'netease' : 'local';
    this.pinned = !!saved.pinned;
    this.root = document.createElement('aside');
    this.root.className = 'lib';
    this.root.setAttribute('aria-label', 'Song library');
    container.appendChild(this.root);
    this.root.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => !this.pinned && this.open(false));
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && !this.pinned) this.open(false);
    });
    this.open(this.pinned);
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

  open(on) {
    this.root.classList.toggle('open', on);
    if (on) this.render();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  showMode(mode) {
    this.mode = mode === 'netease' && this.netease ? 'netease' : 'local';
    this.save();
    this.render();
  }

  localHtml(current) {
    const files = this.lists.local;
    return `
      ${this.src.local ? `<div class="lib-section">My files <span>${files.length}</span></div>
        ${this.onImport ? '<button class="sw-import">Import audio files…</button><div class="sw-hint">or drop mp3 / m4a / flac / wav files onto the window</div>' : ''}
        ${files.length ? songRows(files, current) : '<div class="sw-empty">No imported songs yet.</div>'}` : ''}
      <div class="lib-section">Curated <span>${this.lists.curated.length}</span></div>
      ${songRows(this.lists.curated, current)}`;
  }

  render() {
    if (!this.isOpen) return;
    const current = this.current();
    const scroll = this.root.querySelector('.lib-body')?.scrollTop ?? 0;
    const modes = this.netease
      ? `<div class="sw-tabs" role="tablist">${[['local', 'Local'], ['netease', 'NetEase']].map(([id, label]) => `<button class="sw-tab${id === this.mode ? ' is-on' : ''}" role="tab" aria-selected="${id === this.mode}" data-tab="${id}">${label}</button>`).join('')}</div>`
      : '<div class="lib-title">Songs</div>';
    this.root.innerHTML = `
      <div class="lib-head">${modes}
        <button class="lib-btn lib-pin${this.pinned ? ' is-on' : ''}" title="${this.pinned ? 'Unpin' : 'Keep open'}" aria-pressed="${this.pinned}">📌</button>
        <button class="lib-btn lib-close" title="Close (Esc)">×</button>
      </div>
      <div class="lib-body">${this.mode === 'netease' ? this.netease.html(current) : this.localHtml(current)}</div>`;
    const body = this.root.querySelector('.lib-body');
    if (this.lastMode === this.mode) body.scrollTop = scroll;
    this.lastMode = this.mode;
    for (const tab of this.root.querySelectorAll('.sw-tab')) tab.addEventListener('click', () => this.showMode(tab.dataset.tab));
    this.root.querySelector('.lib-pin').addEventListener('click', () => {
      this.pinned = !this.pinned;
      this.save();
      this.render();
    });
    this.root.querySelector('.lib-close').addEventListener('click', () => this.open(false));
    this.root.querySelector('.sw-import')?.addEventListener('click', () => this.onImport());
    for (const item of this.root.querySelectorAll('.sw-item')) {
      item.addEventListener('click', () => {
        if (item.dataset.key === current) return;
        if (!this.pinned) this.open(false);
        this.onSelect(item.dataset.key);
      });
    }
    if (this.mode === 'netease') this.netease.bind(body);
  }
}
