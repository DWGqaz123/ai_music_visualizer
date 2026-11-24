// The player's behaviour around the garden: the queue (queue.js) and what happens on it.
//   a song chosen in a library list    the queue becomes that list, from that song
//   a song ends                        the next one (repeat one: the same again), with the usual song change
//   previous                           more than 3 s in: back to the start; else the song before
//   a song that cannot be played       a note, then the next; after 3 in a row it stops
//   the next song's audio              fetched as soon as a song is current (sources/index.js prefetchAudio)
//   volume                             the shared output after every song (SongPlayer.js setVolume)
//   remembered                         queue, current song, position, volume, mode (persist.js), saved when
//                                      they change and every few seconds while playing
// The garden does the song changes: change(key, { play, done(ok, error) }) returns false while one is running.

import { setVolume } from '../audio/SongPlayer.js';
import { t } from '../i18n.js';
import { prefetchAudio } from '../sources/index.js';
import * as Q from './queue.js';
import { fromSaved, toSaved } from './persist.js';
import { sliderToGain } from './volume.js';

const STORE = 'soundscape-player';
const SAVE_EVERY = 5000; // ms, the position while playing

// where the state is kept: the desktop app's settings (main process), else this browser's storage
export async function loadSaved(desktop) {
  try {
    return fromSaved(desktop ? await desktop.player.load() : JSON.parse(localStorage.getItem(STORE)));
  } catch {
    return fromSaved(null);
  }
}

export class Playback {
  // ctx: the AudioContext; garden: { song() (the current song: id, player), change(key, opts), find(key)
  // (a song's details: title, artist, colors…, a stand-in while unknown), toast(msg) }; saved: loadSaved()'s; onChange(): the queue / mode / volume changed
  constructor(ctx, desktop, garden, saved, onChange = () => {}) {
    Object.assign(this, { ctx, desktop, garden, onChange });
    this.queue = saved.queue;
    this.volume = saved.volume;
    this.muted = saved.muted;
    setVolume(this.ctx, this.muted ? 0 : sliderToGain(this.volume)); // (the starting volume: nothing to tell yet)
    this.timer = setInterval(() => this.garden.song()?.player.playing && this.save(), SAVE_EVERY);
  }

  get mode() {
    return this.queue.mode;
  }

  set(queue) {
    this.queue = queue;
    this.onChange();
    this.save();
  }

  // the song now playing (after a change, or the first one): its place in the queue, the next one's audio
  arrived(key) {
    const song = this.garden.find(key);
    if (Q.current(this.queue)?.key !== key) this.set(Q.playing(this.queue, song));
    else this.save();
    const peek = Q.next(this.queue, { auto: true }).key;
    if (peek && peek !== key) prefetchAudio(peek);
  }

  // ---- choosing ----

  // a song chosen in a library list (songs: that list)
  chooseFromList(key, songs) {
    this.go(Q.fromList(this.queue, songs, key), key);
  }

  playNext(song) {
    this.set(Q.playNext(this.queue, song));
    this.garden.toast(t('Plays next: {title}', { title: song.title }));
  }

  add(song) {
    this.set(Q.add(this.queue, song));
    this.garden.toast(t('Added to the queue: {title}', { title: song.title }));
  }

  next({ auto = false } = {}) {
    const { state, key } = Q.next(this.queue, { auto });
    if (key) this.go(state, key, { play: auto || this.garden.song().player.playing });
  }

  previous() {
    const player = this.garden.song().player;
    const { state, key, restart } = Q.previous(this.queue, player.position());
    if (restart || !key) {
      player.seek(0);
      return;
    }
    this.go(state, key, { play: player.playing });
  }

  // the drawer
  playAt(i) {
    const key = this.queue.items[i]?.key;
    if (key) this.go(Q.playAt(this.queue, i), key, { play: true });
  }

  remove(i) {
    this.set(Q.remove(this.queue, i));
  }

  move(from, to) {
    this.set(Q.move(this.queue, from, to));
  }

  setMode(mode) {
    this.set(Q.setMode(this.queue, mode));
  }

  cycleMode() {
    this.setMode(Q.nextMode(this.queue.mode));
  }

  // go to `key` with the queue `state` once the garden takes the change
  go(state, key, { play } = {}) {
    const cur = this.garden.song();
    if (key === cur.id) {
      // the same song again (repeat one, a queue of one)
      this.set(Q.ok(state));
      cur.player.seek(0).then(() => (play ? cur.player.play() : null));
      return;
    }
    const previousQueue = this.queue;
    const taken = this.garden.change(key, {
      play,
      done: (ok, error) => {
        if (ok) {
          this.set(Q.ok(this.queue));
          return;
        }
        if (error?.kind === 'risk' || error?.kind === 'login' || error?.kind === 'network') {
          if (this.queue === state) this.set(previousQueue);
          return;
        }
        const f = Q.failed(this.queue);
        this.set(f.state);
        if (f.stop) this.garden.toast(t('Stopped: {n} songs in a row could not be played', { n: Q.MAX_FAILS }), 6000);
        else this.next({ auto: true });
      },
    });
    if (taken) this.set(state);
  }

  // a song ended by itself
  ended() {
    this.next({ auto: true });
  }

  // ---- volume ----

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    this.muted = false;
    this.applyVolume();
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolume();
  }

  applyVolume() {
    setVolume(this.ctx, this.muted ? 0 : sliderToGain(this.volume));
    this.onChange();
    this.save();
  }

  // ---- remembered ----

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  async saveNow() {
    clearTimeout(this.saveTimer);
    const cur = this.garden.song();
    if (!cur) return;
    const data = toSaved({ queue: this.queue, current: cur.id, position: cur.player.position(), volume: this.volume, muted: this.muted });
    if (this.desktop) await this.desktop.player.save(data).catch((err) => console.warn('player state:', err.message));
    else {
      try {
        localStorage.setItem(STORE, JSON.stringify(data));
      } catch {
        // storage blocked: not remembered
      }
    }
  }
}
