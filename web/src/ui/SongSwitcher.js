// Song pill (top centre): the current song with a small vinyl in its colours. Hovering it brings out the
// playing song's card and the library below it (Library.js); a click keeps them open. Choosing a song calls onSelect(key) (the
// page changes the song in place and calls setCurrent once it has); without onSelect the page is reloaded
// with ?song=<key>. A song change turns the pill's face (3D carousel). The full-screen fade only covers
// the first load (reveal).

import { Library } from './Library.js';
import { t } from '../i18n.js';
import { esc, ownMark, vinyl } from './songList.js';

const OUT_MS = 420; // the old face's turn away (carousel-out, 0.45 s)
const UNKNOWN = { title: '', artist: '', colors: ['#888', '#444'] };

export class SongSwitcher {
  // analysis(): the playing song's layer (curated / deep / instant / live), shown on its card
  // onQueue(action, song): a library row's "play next" / "add to queue"
  constructor(container, current, { sources, onSelect = null, onImport = null, toast = () => {}, analysis = () => null, analysed = null, onQueue = null }) {
    this.current = current;
    this.sources = sources;
    this.onSelect = onSelect;
    // full-screen fade: starts black and clears once the scene is up (reveal)
    this.fade = document.createElement('div');
    this.fade.className = 'sw-fade';
    document.body.appendChild(this.fade);
    this.root = document.createElement('div');
    this.root.className = 'sw';
    container.appendChild(this.root);
    this.library = new Library(document.body, {
      sources,
      current: () => this.current,
      analysis,
      analysed,
      anchor: () => this.root.querySelector('.sw-pill')?.getBoundingClientRect(),
      onSelect: (key, list) => this.select(key, list),
      onImport,
      toast,
      onQueue,
    });
    if (this.library.netease) this.library.netease.actions = !!onQueue;
    this.render();
    this.ready = this.refresh(); // (the lists and the current song's details)
  }

  // read the lists again (after an import) and redraw
  async refresh() {
    await this.library.refresh();
    await this.lookup(this.current);
    this.render();
  }

  find(key) {
    return this.library.find(key);
  }

  // a song the library has not listed (e.g. opened from the address): its details from its source
  async lookup(key) {
    if (this.find(key)) return;
    const i = key.indexOf(':');
    const src = i < 0 ? null : this.sources.find((s) => s.id === key.slice(0, i));
    try {
      if (src) this.library.remember([await src.songDetail(key.slice(i + 1))]);
    } catch {
      // gone from the source: the pill stays empty
    }
  }

  showSource(id) {
    this.library.showMode(id);
    this.library.open(true, { sticky: true });
  }

  // animate: the new face comes up from below (after the old one has turned away, see setCurrent)
  render(animate = false) {
    const cur = this.find(this.current) ?? UNKNOWN;
    this.root.innerHTML = `
      <button class="sw-pill" aria-haspopup="dialog" aria-label="${t('Songs')}">
        <span class="sw-face">${vinyl(cur, true)}
        <span class="sw-now"><span class="sw-title">${esc(cur.title)}${ownMark(this.current)}</span><span class="sw-artist">${esc(cur.artist)}</span></span></span>
        <svg class="sw-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>`;
    if (animate) {
      const face = this.root.querySelector('.sw-face');
      face.classList.add('carousel-in');
      setTimeout(() => face.classList.remove('carousel-in'), 600);
    }
    const pill = this.root.querySelector('.sw-pill');
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(this.hoverTimer);
      this.library.toggle();
    });
    // hovering: out after a short pause (not when the pointer only passes by)
    pill.addEventListener('pointerenter', () => {
      this.library.pointer('pill', true);
      this.hoverTimer = setTimeout(() => this.library.open(true), 120);
    });
    pill.addEventListener('pointerleave', () => {
      clearTimeout(this.hoverTimer);
      this.library.pointer('pill', false);
    });
  }

  select(key, list = null) {
    if (this.onSelect) {
      this.onSelect(key, list);
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('song', key);
    location.assign(url);
  }

  // the page now plays `key`. animate: 3D carousel turn, in two steps so nothing of the new song shows
  // early: the old face turns up and away in place, then the new one is put in and comes up from below.
  // done() runs when the new song is shown.
  setCurrent(key, { animate = false, done = null } = {}) {
    const show = async () => {
      this.current = key;
      await this.lookup(key);
      this.render(animate);
      this.library.render();
      done?.();
    };
    const face = this.root.querySelector('.sw-face');
    if (!animate || !face) return show();
    face.classList.add('carousel-out');
    setTimeout(show, OUT_MS);
  }

  // while a song change runs the switcher does not take another one
  setBusy(on) {
    this.root.classList.toggle('busy', on);
    this.library.root.classList.toggle('busy', on);
  }

  reveal() {
    this.fade.classList.add('clear');
  }
}
