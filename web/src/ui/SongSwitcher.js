// Song switcher (top centre): a pill with the current song that opens a list of song cards, each with
// a small vinyl in the song's colours, one tab per song source (sources/index.js: Curated, and in the
// desktop app My files with an import button, NetEase with its own header: heads[sourceId] = { html(),
// bind(menu, switcher), list() }, ui/NeteaseTab.js). Choosing a song calls onSelect(key) (the page changes the
// song in place and calls setCurrent once it has); without onSelect the page is reloaded with ?song=<key>.
// The full-screen fade only covers the first load (reveal). Keys: Esc closes the list.

function fmt(s) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s - m * 60)).padStart(2, '0')}`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

const OUT_MS = 420; // the old face's turn away (carousel-out, 0.45 s)

const UNKNOWN = { title: 'Unknown song', artist: '', colors: ['#888', '#444'] };

const vinyl = (song, spinning) =>
  `<span class="sw-vinyl${spinning ? ' spin' : ''}" style="--c1:${song.colors[0]};--c2:${song.colors[1]}"><span class="sw-label"></span></span>`;

export class SongSwitcher {
  constructor(container, current, { sources, onSelect = null, onImport = null, heads = {} }) {
    this.current = current;
    this.sources = sources;
    this.heads = heads;
    this.onSelect = onSelect;
    this.onImport = onImport;
    this.lists = null; // source id -> songs
    this.tab = null; // source id shown in the list
    // full-screen fade: starts black and clears once the scene is up (reveal)
    this.fade = document.createElement('div');
    this.fade.className = 'sw-fade';
    document.body.appendChild(this.fade);
    this.root = document.createElement('div');
    this.root.className = 'sw';
    container.appendChild(this.root);
    document.addEventListener('click', (e) => {
      if (!this.root.contains(e.target)) this.open(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') this.open(false);
    });
    this.load();
  }

  load() {
    return this.refresh();
  }

  // read every source's list again (after an import) and redraw
  async refresh() {
    const lists = {};
    await Promise.all(this.sources.map(async (src) => {
      try {
        lists[src.id] = await (this.heads[src.id]?.list() ?? src.list());
      } catch (err) {
        console.error(err);
        lists[src.id] = [];
      }
    }));
    this.lists = lists;
    this.tab ??= this.find(this.current)?.source ?? this.sources[0].id;
    this.render();
  }

  // read one source's list again (a NetEase search) and redraw
  async refreshSource(id) {
    const src = this.sources.find((x) => x.id === id);
    if (!src || !this.lists) return;
    try {
      this.lists[id] = await (this.heads[id]?.list() ?? src.list());
    } catch (err) {
      console.error(err);
    }
    this.render();
  }

  find(key) {
    for (const songs of Object.values(this.lists ?? {})) {
      const s = songs.find((x) => x.key === key);
      if (s) return s;
    }
    return null;
  }

  showSource(id) {
    this.tab = id;
    if (this.lists) this.render();
  }

  // animate: the new face comes up from below (after the old one has turned away, see setCurrent)
  render(animate = false) {
    const songs = this.lists[this.tab] ?? [];
    const cur = this.find(this.current) ?? UNKNOWN;
    const wasOpen = this.root.classList.contains('open');
    const tabs = this.sources.length > 1
      ? `<div class="sw-tabs" role="tablist">${this.sources.map((src) => `<button class="sw-tab${src.id === this.tab ? ' is-on' : ''}" role="tab" aria-selected="${src.id === this.tab}" data-tab="${src.id}">${esc(src.label)}<span>${(this.lists[src.id] ?? []).length}</span></button>`).join('')}</div>`
      : `<div class="sw-head">Tracks · ${songs.length}</div>`;
    const importRow = this.tab === 'local' && this.onImport
      ? `<button class="sw-import">Import audio files…</button><div class="sw-hint">or drop mp3 / m4a / flac / wav files onto the window</div>`
      : '';
    const head = this.heads[this.tab]?.html() ?? '';
    const emptyText = { local: 'No imported songs yet.', netease: 'Search for a song above.' }[this.tab] ?? 'No songs.';
    const empty = !songs.length ? `<div class="sw-empty">${emptyText}</div>` : '';
    this.root.innerHTML = `
      <button class="sw-pill" aria-haspopup="listbox" aria-expanded="false">
        <span class="sw-face">${vinyl(cur, true)}
        <span class="sw-now"><span class="sw-title">${esc(cur.title)}</span><span class="sw-artist">${esc(cur.artist)}</span></span></span>
        <svg class="sw-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div class="sw-menu" role="listbox" aria-label="Choose a song">
        ${tabs}${importRow}${head}${empty}
        <div class="sw-list">${songs
          .map(
            (s, i) => `
          <button class="sw-item${s.key === this.current ? ' is-current' : ''}" role="option" aria-selected="${s.key === this.current}" data-key="${esc(s.key)}" style="--c1:${s.colors[0]};--c2:${s.colors[1]}">
            <span class="sw-num">${String(i + 1).padStart(2, '0')}</span>
            ${vinyl(s, s.key === this.current)}
            <span class="sw-info">
              <span class="sw-title">${esc(s.title)}</span>
              <span class="sw-meta">${esc(s.artist || (s.format ? s.format.toUpperCase() + ' file' : ''))}${s.version ? ` · ${esc(s.version)}` : ''}</span>
              <span class="sw-tags">${s.year ? `<span>${s.year}</span>` : ''}${s.bpm ? `<span>${s.bpm} BPM</span>` : ''}${s.duration ? `<span>${fmt(s.duration)}</span>` : ''}${s.note ? `<span class="sw-note">${esc(s.note)}</span>` : ''}${s.analysis === 'none' && !s.note ? '<span>not analysed</span>' : ''}</span>
            </span>
            ${s.key === this.current ? '<span class="sw-eq" aria-label="Now playing"><i></i><i></i><i></i></span>' : ''}
          </button>`,
          )
          .join('')}</div>
      </div>`;
    this.open(wasOpen);
    if (animate) {
      const face = this.root.querySelector('.sw-face');
      face.classList.add('carousel-in');
      setTimeout(() => face.classList.remove('carousel-in'), 600);
    }
    this.root.querySelector('.sw-pill').addEventListener('click', (e) => {
      e.stopPropagation();
      this.open(!this.root.classList.contains('open'));
    });
    for (const item of this.root.querySelectorAll('.sw-item')) {
      item.addEventListener('click', () => {
        const key = item.dataset.key;
        this.open(false);
        if (key !== this.current) this.select(key);
      });
    }
    for (const tab of this.root.querySelectorAll('.sw-tab')) {
      tab.addEventListener('click', (e) => {
        e.stopPropagation();
        this.showSource(tab.dataset.tab);
      });
    }
    this.heads[this.tab]?.bind(this.root.querySelector('.sw-menu'), this);
    this.root.querySelector('.sw-import')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.open(false);
      this.onImport();
    });
  }

  open(on) {
    this.root.classList.toggle('open', on);
    this.root.querySelector('.sw-pill')?.setAttribute('aria-expanded', String(on));
  }

  select(key) {
    if (this.onSelect) {
      this.onSelect(key);
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('song', key);
    location.assign(url);
  }

  // the page now plays `id`. animate: 3D carousel turn, in two steps so nothing of the new song shows
  // early: the old face turns up and away in place, then the new one is put in and comes up from below.
  // done() runs when the new song is shown.
  setCurrent(key, { animate = false, done = null } = {}) {
    const face = this.root.querySelector('.sw-face');
    if (!animate || !face || !this.lists) {
      this.current = key;
      if (this.lists) this.render();
      done?.();
      return;
    }
    face.classList.add('carousel-out');
    setTimeout(() => {
      this.current = key;
      this.render(true);
      done?.();
    }, OUT_MS);
  }

  // while a song change runs the switcher does not take another one
  setBusy(on) {
    this.root.classList.toggle('busy', on);
  }

  reveal() {
    this.fade.classList.add('clear');
  }
}
