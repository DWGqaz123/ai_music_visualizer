// The player at the bottom (replaces the old transport bar), in three parts:
//   left    the song's cover (NetEase: the album cover; others: the small vinyl in the song's colours),
//           title and artist (cut short, the whole on hover); a click opens the library (as the pill does)
//   centre  play mode (list loop / repeat one / shuffle), previous, play / pause, next; below, the energy
//           bar (the song's loudness, player/energy.js: played part bright; hover shows the time there,
//           click or drag to seek) between the time and the length
//   right   volume (the speaker mutes / unmutes), lyrics, stems strip, deep analysis state, queue, full
//           screen, and a chevron that hides the player (with the stem strip) until the small "Player"
//           tab at the bottom brings it back (remembered in this browser). Narrower than 900 px: volume,
//           queue and the chevron only, the others in a "More" menu.
// Keyboard (as before): space play / pause, left / right -/+5 s, H HUD, R reset view, L lyrics, 1..9
// layers; and Cmd/Ctrl + left / right previous / next, Cmd/Ctrl + up / down volume (the desktop app's
// Playback menu has these too).
// Icons are inline SVG (24 x 24 viewBox, currentColor).

import { energyProfile, channelsOf } from '../player/energy.js';
import { esc, vinyl } from './songList.js';

const BINS = 600; // energy columns computed per song (drawn at the bar's width)
const COL_PX = 3; // one column every 3 css px (2 px bar, 1 px gap)

const path = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const ICON = {
  play: path('M8 5.5v13l11-6.5z'),
  pause: path('M7 5h3.5v14H7zM13.5 5H17v14h-3.5z'),
  prev: path('M6 5h2v14H6zM19 5.5v13L9.5 12z'),
  next: path('M16 5h2v14h-2zM5 5.5v13l9.5-6.5z'),
  loop: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 11V9a3 3 0 0 1 3-3h12m-3-3 3 3-3 3M20 13v2a3 3 0 0 1-3 3H5m3 3-3-3 3-3"/></svg>',
  one: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 11V9a3 3 0 0 1 3-3h12m-3-3 3 3-3 3M20 13v2a3 3 0 0 1-3 3H5m3 3-3-3 3-3"/><path d="M11 10.5l1.5-1v5" /></svg>',
  shuffle: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M3 7h3.5c3 0 4 10 7 10H20m-3-3 3 3-3 3M3 17h3.5c1.3 0 2.2-1.6 3-3.4M20 7h-6.5c-1.3 0-2.2 1.6-3 3.4M17 4l3 3-3 3"/></svg>',
  volume: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 10v4h3.5L12 18V6L7.5 10zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  muted: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 10v4h3.5L12 18V6L7.5 10zM16 9.5l5 5m0-5-5 5"/></svg>',
  lyrics: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 7h11M4 12h16M4 17h8"/></svg>',
  stems: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="14" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="18" cy="15" r="2"/></svg>',
  deep: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M12 3 3 8l9 5 9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5"/></svg>',
  queue: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 6h12M4 11h12M4 16h7M15 14.5v6l5-3z"/></svg>',
  full: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M6 9l6 6 6-6"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true" class="line"><path d="M6 15l6-6 6 6"/></svg>',
  more: path('M5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z'),
};
const MODE_LABEL = { loop: 'List loop', one: 'Repeat one', shuffle: 'Shuffle' };

export const fmt = (s) => {
  const t = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

export class PlayerBar {
  // on: { library, previous, next, mode, volume(v), mute, lyrics, stems, deep, queue, fullscreen }
  // keys: { toggleHud, resetView, toggleLayer(i), toggleLyrics }
  constructor(container, { on, keys }) {
    this.on = on;
    this.player = null;
    this.dragging = null; // the time being dragged to on the bar
    this.hover = null; // the time under the pointer
    this.root = document.createElement('div');
    this.root.className = 'player';
    this.root.innerHTML = `
      <div class="pb-left">
        <button class="pb-song" title="Open the library"><span class="pb-cover"></span><span class="pb-text"><span class="pb-title"></span><span class="pb-artist"></span></span></button>
      </div>
      <div class="pb-centre">
        <div class="pb-buttons">
          <button class="pb-btn pb-mode" data-act="mode"></button>
          <button class="pb-btn" data-act="previous" title="Previous (${mod}←)" aria-label="Previous">${ICON.prev}</button>
          <button class="pb-btn pb-play" data-act="play" aria-label="Play">${ICON.play}</button>
          <button class="pb-btn" data-act="next" title="Next (${mod}→)" aria-label="Next">${ICON.next}</button>
          <span class="pb-btn-spacer"></span>
        </div>
        <div class="pb-progress">
          <span class="pb-time">0:00</span>
          <div class="pb-energy" role="slider" aria-label="Seek" tabindex="0"><canvas></canvas><span class="pb-tip" hidden></span></div>
          <span class="pb-dur">0:00</span>
        </div>
      </div>
      <div class="pb-right">
        <div class="pb-volume"><button class="pb-btn" data-act="mute" aria-label="Mute">${ICON.volume}</button><input class="pb-vol" type="range" min="0" max="1" step="0.01" aria-label="Volume"></div>
        <button class="pb-btn pb-opt" data-act="lyrics" title="Lyrics (L)" aria-label="Lyrics">${ICON.lyrics}</button>
        <button class="pb-btn pb-opt" data-act="stems" title="Stems" aria-label="Stems">${ICON.stems}</button>
        <button class="pb-btn pb-opt pb-deep" data-act="deep" aria-label="Deep analysis">${ICON.deep}<i></i></button>
        <button class="pb-btn" data-act="queue" title="Queue" aria-label="Queue">${ICON.queue}</button>
        <button class="pb-btn pb-opt" data-act="fullscreen" title="Full screen" aria-label="Full screen">${ICON.full}</button>
        <button class="pb-btn pb-more" data-act="more" title="More" aria-label="More" aria-haspopup="menu">${ICON.more}</button>
        <div class="pb-menu" role="menu" hidden></div>
        <button class="pb-btn" data-act="collapse" title="Hide the player" aria-label="Hide the player">${ICON.down}</button>
      </div>`;
    container.appendChild(this.root);
    // the tab that brings a hidden player back
    this.handle = document.createElement('button');
    this.handle.className = 'pb-handle';
    this.handle.title = 'Show the player';
    this.handle.innerHTML = `${ICON.up}<span>Player</span>`;
    this.handle.addEventListener('click', (e) => {
      e.stopPropagation();
      this.collapse(false);
    });
    container.appendChild(this.handle);
    const q = (sel) => this.root.querySelector(sel);
    this.el = { song: q('.pb-song'), cover: q('.pb-cover'), title: q('.pb-title'), artist: q('.pb-artist'), mode: q('.pb-mode'), play: q('.pb-play'), time: q('.pb-time'), dur: q('.pb-dur'), energy: q('.pb-energy'), canvas: q('.pb-energy canvas'), tip: q('.pb-tip'), vol: q('.pb-vol'), mute: q('[data-act="mute"]'), deep: q('.pb-deep'), menu: q('.pb-menu') };
    this.ctx2d = this.el.canvas.getContext('2d');
    this.el.song.addEventListener('click', (e) => {
      e.stopPropagation();
      on.library();
    });
    for (const b of this.root.querySelectorAll('[data-act]')) {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.act(b.dataset.act);
      });
    }
    this.el.vol.addEventListener('input', () => on.volume(Number(this.el.vol.value)));
    this.el.vol.addEventListener('keydown', (e) => e.stopPropagation()); // arrows move the slider here
    document.addEventListener('click', () => this.menu(false));
    this.seekBar();
    this.keys(keys);
    this.state = { lyrics: true, stems: true, mode: 'loop' };
    this.setMode('loop');
    this.collapse(load(COLLAPSED), false);
    this.resize = new ResizeObserver(() => this.layoutCanvas());
    this.resize.observe(this.el.energy);
  }

  // hide the player and the stem strip (on) or bring them back
  collapse(on, remember = true) {
    document.body.classList.toggle('player-collapsed', on);
    this.collapsed = on;
    if (remember) store(COLLAPSED, on);
  }

  act(what) {
    if (what === 'play') this.toggle();
    else if (what === 'collapse') this.collapse(true);
    else if (what === 'more') this.menu(this.el.menu.hidden);
    else this.on[what]?.();
    if (what !== 'more') this.menu(false);
  }

  // the "More" menu (narrow windows): the right part's other buttons, with their names
  menu(open) {
    this.el.menu.hidden = !open;
    if (!open) return;
    const items = [['lyrics', 'Lyrics', this.state.lyrics], ['stems', 'Stems', this.state.stems], ['deep', this.el.deep.title || 'Deep analysis'], ['fullscreen', 'Full screen']];
    this.el.menu.innerHTML = items.map(([act, label, on]) => `<button role="menuitem" data-m="${act}">${ICON[act === 'fullscreen' ? 'full' : act]}<span>${esc(label)}${on === undefined ? '' : on ? ' · on' : ' · off'}</span></button>`).join('');
    for (const b of this.el.menu.querySelectorAll('[data-m]')) {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.on[b.dataset.m]?.();
        this.menu(false);
      });
    }
  }

  keys({ toggleHud, resetView, toggleLayer, toggleLyrics }) {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
      const cmd = e.metaKey || e.ctrlKey;
      if (cmd && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault();
        this.on[e.code === 'ArrowLeft' ? 'previous' : 'next']();
      } else if (cmd && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
        e.preventDefault();
        this.on.volumeBy(e.code === 'ArrowUp' ? 0.1 : -0.1);
      } else if (cmd || e.altKey) {
        // other shortcuts with a modifier belong to the app / system
      } else if (e.code === 'Space') {
        e.preventDefault();
        this.toggle();
      } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        e.preventDefault();
        this.player.seek(this.player.position() + (e.code === 'ArrowRight' ? 5 : -5));
      } else if (e.code === 'KeyH') toggleHud();
      else if (e.code === 'KeyR') resetView();
      else if (e.code === 'KeyL') toggleLyrics();
      else if (/^Digit[1-9]$/.test(e.code)) toggleLayer(Number(e.code.slice(5)) - 1);
    });
  }

  // ---- the song ----

  // drive another player (song change in the same page)
  setPlayer(player) {
    this.unlisten?.();
    this.player = player;
    this.unlisten = player.on(() => this.sync());
    // the song's loudness for the bar (once per player: the decoded mix is already there)
    this.energy = energyProfile(channelsOf(player.tracks.get('mix').buffer), BINS);
    this.el.dur.textContent = fmt(player.duration);
    this.drawn = null;
    this.sync();
    this.update();
  }

  // song: { title, artist, album, cover, colors }
  setSong(song) {
    this.el.cover.innerHTML = song.cover ? `<img src="${esc(song.cover)}?param=96y96" alt="">` : vinyl(song, true);
    this.el.title.textContent = song.title;
    this.el.artist.textContent = song.artist ?? '';
    this.el.song.title = [song.title, song.artist, song.album].filter(Boolean).join(' — ');
  }

  setMode(mode) {
    this.state.mode = mode;
    this.el.mode.innerHTML = ICON[mode];
    this.el.mode.title = `${MODE_LABEL[mode]} (click to change)`;
    this.el.mode.setAttribute('aria-label', `Play mode: ${MODE_LABEL[mode]}`);
    this.el.mode.classList.toggle('is-on', mode !== 'loop');
  }

  setVolume(v, muted) {
    if (document.activeElement !== this.el.vol) this.el.vol.value = String(v);
    this.el.vol.style.setProperty('--v', muted ? 0 : v);
    this.el.mute.innerHTML = muted || v === 0 ? ICON.muted : ICON.volume;
    this.el.mute.title = muted ? 'Unmute' : 'Mute';
  }

  setToggle(what, on, available = true) {
    this.state[what] = on;
    const b = this.root.querySelector(`[data-act="${what}"]`);
    b.classList.toggle('is-on', on);
    b.disabled = !available;
    b.setAttribute('aria-pressed', String(on));
  }

  // deep analysis: state 'none' | 'running' | 'ready' | 'error' (the dot's colour), text: the tooltip
  setDeep(state, text) {
    this.el.deep.dataset.state = state;
    this.el.deep.title = text;
  }

  toggle() {
    if (this.player.playing) this.player.pause();
    else this.player.play();
  }

  sync() {
    const playing = this.player.playing;
    this.el.play.innerHTML = playing ? ICON.pause : ICON.play;
    this.el.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.el.play.title = `${playing ? 'Pause' : 'Play'} (Space)`;
  }

  // ---- progress ----

  seekBar() {
    const bar = this.el.energy;
    const at = (e) => {
      const r = bar.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * this.player.duration;
    };
    bar.addEventListener('pointerdown', (e) => {
      bar.setPointerCapture(e.pointerId);
      this.dragging = at(e);
      this.hover = this.dragging;
    });
    bar.addEventListener('pointermove', (e) => {
      this.hover = at(e);
      if (this.dragging !== null) this.dragging = this.hover;
    });
    bar.addEventListener('pointerleave', () => (this.hover = null));
    const end = async (e) => {
      if (this.dragging === null) return;
      const t = at(e);
      this.dragging = null;
      await this.player.seek(t);
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', () => (this.dragging = null));
    bar.addEventListener('keydown', (e) => {
      if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') return;
      e.stopPropagation();
      e.preventDefault();
      this.player.seek(this.player.position() + (e.code === 'ArrowRight' ? 5 : -5));
    });
  }

  layoutCanvas() {
    const r = this.el.energy.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.el.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.el.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.cw = r.width;
    this.ch = r.height;
    this.ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawn = null;
  }

  // every frame: the time and the bar (redrawn only when what it shows has changed)
  update() {
    const d = this.player.duration;
    const showing = this.dragging ?? this.player.position();
    this.el.time.textContent = fmt(showing);
    const key = `${Math.round((showing / d) * (this.cw ?? 0))}|${this.hover === null ? '' : Math.round((this.hover / d) * this.cw)}|${this.cw}`;
    if (key === this.drawn) return;
    this.drawn = key;
    this.draw(showing / d, this.hover === null ? null : this.hover / d);
    this.el.energy.setAttribute('aria-valuenow', String(Math.round(showing)));
    this.el.energy.setAttribute('aria-valuemax', String(Math.round(d)));
  }

  draw(played, hover) {
    const { ctx2d: c, cw: w, ch: h } = this;
    if (!w) return;
    c.clearRect(0, 0, w, h);
    const cols = Math.max(1, Math.floor(w / COL_PX));
    const e = this.energy;
    for (let i = 0; i < cols; i++) {
      const v = e[Math.min(e.length - 1, Math.floor(((i + 0.5) / cols) * e.length))];
      const bh = Math.max(2, (0.18 + 0.82 * v) * h);
      const x = i * COL_PX;
      const done = (i + 0.5) / cols <= played;
      c.fillStyle = done ? 'rgba(236, 236, 248, 0.92)' : hover !== null && (i + 0.5) / cols <= hover ? 'rgba(236, 236, 248, 0.42)' : 'rgba(236, 236, 248, 0.2)';
      c.fillRect(x, (h - bh) / 2, COL_PX - 1, bh);
    }
    const tip = this.el.tip;
    if (hover === null) tip.hidden = true;
    else {
      tip.hidden = false;
      tip.textContent = fmt(hover * this.player.duration);
      tip.style.left = `${Math.min(w - 18, Math.max(18, hover * w))}px`;
    }
  }
}

const COLLAPSED = 'soundscape-player-collapsed';
function load(key) {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function store(key, on) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // storage blocked: not remembered
  }
}

const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
