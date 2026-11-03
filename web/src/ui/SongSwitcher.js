// Song switcher (top centre): a pill with the current song that opens a list of song cards, each with
// a small vinyl in the song's colours. Choosing a song calls onSelect(id) (the page changes the song
// in place and calls setCurrent once it has); without onSelect the page is reloaded with ?song=<id>.
// The full-screen fade only covers the first load (reveal). Songs come from config/songs.json.
// Keys: Esc closes the list.

function fmt(s) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s - m * 60)).padStart(2, '0')}`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

const OUT_MS = 420; // the old face's turn away (carousel-out, 0.45 s)

const vinyl = (song, spinning) =>
  `<span class="sw-vinyl${spinning ? ' spin' : ''}" style="--c1:${song.colors[0]};--c2:${song.colors[1]}"><span class="sw-label"></span></span>`;

export class SongSwitcher {
  constructor(container, current, { onSelect = null } = {}) {
    this.current = current;
    this.onSelect = onSelect;
    this.songs = null;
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

  async load() {
    try {
      this.songs = (await fetch('config/songs.json').then((r) => r.json())).songs;
    } catch {
      return; // no index: no switcher
    }
    this.render();
  }

  // animate: the new face comes up from below (after the old one has turned away, see setCurrent)
  render(animate = false) {
    const songs = this.songs;
    const cur = songs.find((s) => s.id === this.current) ?? { id: this.current, title: this.current, artist: '', colors: ['#888', '#444'] };
    const wasOpen = this.root.classList.contains('open');
    this.root.innerHTML = `
      <button class="sw-pill" aria-haspopup="listbox" aria-expanded="false">
        <span class="sw-face">${vinyl(cur, true)}
        <span class="sw-now"><span class="sw-title">${esc(cur.title)}</span><span class="sw-artist">${esc(cur.artist)}</span></span></span>
        <svg class="sw-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div class="sw-menu" role="listbox" aria-label="Choose a song">
        <div class="sw-head">Tracks · ${songs.length}</div>
        ${songs
          .map(
            (s, i) => `
          <button class="sw-item${s.id === this.current ? ' is-current' : ''}" role="option" aria-selected="${s.id === this.current}" data-id="${esc(s.id)}" style="--c1:${s.colors[0]};--c2:${s.colors[1]}">
            <span class="sw-num">${String(i + 1).padStart(2, '0')}</span>
            ${vinyl(s, s.id === this.current)}
            <span class="sw-info">
              <span class="sw-title">${esc(s.title)}</span>
              <span class="sw-meta">${esc(s.artist)}${s.version ? ` · ${esc(s.version)}` : ''}</span>
              <span class="sw-tags">${s.year ? `<span>${s.year}</span>` : ''}${s.bpm ? `<span>${s.bpm} BPM</span>` : ''}${s.duration ? `<span>${fmt(s.duration)}</span>` : ''}</span>
            </span>
            ${s.id === this.current ? '<span class="sw-eq" aria-label="Now playing"><i></i><i></i><i></i></span>' : ''}
          </button>`,
          )
          .join('')}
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
        const id = item.dataset.id;
        this.open(false);
        if (id !== this.current) this.select(id);
      });
    }
  }

  open(on) {
    this.root.classList.toggle('open', on);
    this.root.querySelector('.sw-pill')?.setAttribute('aria-expanded', String(on));
  }

  select(id) {
    if (this.onSelect) {
      this.onSelect(id);
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('song', id);
    location.assign(url);
  }

  // the page now plays `id`. animate: 3D carousel turn, in two steps so nothing of the new song shows
  // early: the old face turns up and away in place, then the new one is put in and comes up from below.
  // done() runs when the new song is shown.
  setCurrent(id, { animate = false, done = null } = {}) {
    const face = this.root.querySelector('.sw-face');
    if (!animate || !face || !this.songs) {
      this.current = id;
      if (this.songs) this.render();
      done?.();
      return;
    }
    face.classList.add('carousel-out');
    setTimeout(() => {
      this.current = id;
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
