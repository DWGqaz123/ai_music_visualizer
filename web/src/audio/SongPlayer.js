// Plays one song from its compressed mix; single stems are loaded only when needed (solo / mute).
//
// Tracks: 'mix' plus one per stem, each AudioBufferSourceNode -> GainNode -> master -> output -> destination.
// `output` is one GainNode per AudioContext, shared by every song: the player's volume (setVolume), kept
// across song changes. It comes after master, which is all the garden ever listens to (the instant layer's
// live analysis taps master), so the volume never changes the picture.
// While no stem is soloed or muted only the mix plays. Changing a stem loads the stems that must be
// heard (solo: just those; mute: all the others), then at one scheduled audio-clock time starts
// them and fades the mix out (and back the other way), 30 ms crossfade. The stems sum to the mix
// (export.py checks it, and that every compressed file has 0 lag), so nothing jumps.
// AudioContext time is the master clock:
//   song time t = (ctx.currentTime - startCtxTime) + offset + excerptStart - outputLatency
// Interface: time, position, play, pause, seek, on, duration, latency, playing; master volume (fadeTo),
// stems (setStem / setStems / audible) and dispose(). An imported file (fromBytes) has a mix and no stems.

// the shared volume node of a context
const outputs = new WeakMap();
export function outputOf(ctx) {
  let g = outputs.get(ctx);
  if (!g) {
    g = ctx.createGain();
    g.connect(ctx.destination);
    outputs.set(ctx, g);
  }
  return g;
}

// the player's volume (gain, 0..1: player/volume.js maps the slider), a short ramp so it does not click
export function setVolume(ctx, gain) {
  const g = outputOf(ctx).gain;
  const now = ctx.currentTime;
  g.cancelScheduledValues(now);
  g.setValueAtTime(g.value, now);
  g.linearRampToValueAtTime(gain, now + 0.03);
}

const START_LEAD = 0.05; // schedule slightly ahead so all sources share one start time
const XFADE = 0.03;

// files over HTTP (curated songs); the deep layer passes its own reader (the desktop app's cache)
const httpBytes = async (url, signal) => {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
};

async function decode(ctx, url, signal, bytes = httpBytes) {
  return ctx.decodeAudioData(await bytes(url, signal));
}

export function parseAudioManifest(base, data) {
  const { mix, stems } = JSON.parse(new TextDecoder().decode(data)).compressed;
  return {
    mix: `${base}/${mix}`,
    stems: Object.fromEntries(Object.entries(stems).map(([id, file]) => [id, `${base}/${file}`])),
  };
}

export class SongPlayer {
  // base: songs/<id>/web/ (with audio.json from analysis/export.py)
  // bytes(path, signal) -> ArrayBuffer reads the files (default: fetch)
  static async load(ctx, base, { excerptStart = 0, signal, bytes = httpBytes } = {}) {
    const files = parseAudioManifest(base, await bytes(`${base}/audio.json`, signal));
    return SongPlayer.fromFiles(ctx, { ...files, bytes }, { excerptStart, signal });
  }

  static async fromFiles(ctx, files, { excerptStart = 0, signal } = {}) {
    const mix = await decode(ctx, files.mix, signal, files.bytes);
    return new SongPlayer(ctx, { ...files, mix, excerptStart });
  }

  // a whole song from its encoded bytes (an imported file): the mix only, no stems
  static async fromBytes(ctx, bytes) {
    let mix;
    try {
      mix = await ctx.decodeAudioData(bytes);
    } catch {
      throw new Error('This audio file could not be decoded');
    }
    return new SongPlayer(ctx, { mix, stems: {} });
  }

  constructor(ctx, { mix, stems, excerptStart = 0, bytes = httpBytes, labels }) {
    this.ctx = ctx;
    this.excerptStart = excerptStart;
    this.master = ctx.createGain();
    this.master.connect(outputOf(ctx));
    this.setStemFiles({ stems, bytes, labels });
    this.tracks = new Map(); // name -> { buffer, gain, src, on }
    this.addTrack('mix', mix);
    this.duration = mix.duration;
    this.loading = new Map(); // stem id -> promise of its buffer
    this.abort = new AbortController();
    this.playing = false;
    this.offset = 0; // excerpt-relative seconds, valid while paused
    this.startCtxTime = 0;
    this.listeners = new Set();
    this.wanted = this.wantedGains();
  }

  addTrack(name, buffer) {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.master);
    this.tracks.set(name, { buffer, gain, src: null });
  }

  get latency() {
    return this.ctx.outputLatency || this.ctx.baseLatency || 0;
  }

  // excerpt-relative playback position of what is currently audible
  position() {
    if (!this.playing) return this.offset;
    const p = this.ctx.currentTime - this.startCtxTime + this.offset - this.latency;
    return Math.min(Math.max(p, this.offset), this.duration);
  }

  // absolute song time (feature/event timeline)
  time() {
    return this.excerptStart + this.position();
  }

  // ---- stems ----

  setStemFiles({ stems, bytes, labels }) {
    this.stemIds = Object.keys(stems);
    this.stemUrls = stems;
    this.bytes = bytes;
    this.stemLabels = labels;
    this.state = Object.fromEntries(this.stemIds.map((id) => [id, { mute: false, solo: false }]));
  }

  // The current mix keeps playing. Load the new stems only when the listener uses the mixer.
  enableStems(files, { replace = false } = {}) {
    if (this.disposed || (!replace && (this.stemIds.length || !Object.keys(files?.stems ?? {}).length))) return;
    if (replace) {
      const old = [...this.tracks].filter(([name]) => name !== 'mix')
        .map(([name, track]) => ({ name, gain: track.gain, source: track.src }));
      this.abort.abort();
      this.abort = new AbortController();
      this.loading.clear();
      this.wanted = { mix: 1 };
      this.apply();
      for (const { name, gain, source } of old) {
        this.tracks.delete(name);
        if (source) source.onended = () => gain.disconnect();
        else gain.disconnect();
      }
    }
    this.setStemFiles(files ?? { stems: {} });
    this.emit('stem-list');
  }

  // which tracks should be heard: the mix while nothing is changed, else the chosen stems
  wantedGains() {
    const ids = this.stemIds;
    const solo = ids.filter((id) => this.state[id].solo);
    const changed = solo.length > 0 || ids.some((id) => this.state[id].mute);
    const g = {};
    if (!changed) {
      g.mix = 1;
      return g;
    }
    for (const id of ids) g[id] = (solo.length ? this.state[id].solo : true) && !this.state[id].mute ? 1 : 0;
    return g;
  }

  loadStem(id) {
    if (this.tracks.has(id)) return Promise.resolve();
    if (!this.loading.has(id)) {
      const { signal } = this.abort;
      const p = decode(this.ctx, this.stemUrls[id], signal, this.bytes).then((b) => {
        if (!signal.aborted && !this.tracks.has(id)) this.addTrack(id, b);
      });
      p.catch(() => { if (this.loading.get(id) === p) this.loading.delete(id); });
      this.loading.set(id, p);
    }
    return this.loading.get(id);
  }

  // change one stem: { mute?, solo? }. Resolves once the change is audible (stems loaded).
  setStem(id, change) {
    return this.setStems({ [id]: change });
  }

  // change several stems at once: { id: { mute?, solo? } } (one load, one crossfade). A stem that cannot be
  // loaded: the change is taken back (what is heard stays as it was) and the error is thrown.
  async setStems(changes) {
    const { signal } = this.abort;
    const before = {};
    for (const [id, change] of Object.entries(changes)) {
      if (!this.state[id]) continue;
      before[id] = { ...this.state[id] };
      Object.assign(this.state[id], change);
    }
    const wanted = this.wantedGains();
    try {
      await Promise.all(Object.entries(wanted).filter(([, g]) => g > 0).map(([name]) => (name === 'mix' ? null : this.loadStem(name))));
    } catch (err) {
      if (signal.aborted) return;
      for (const [id, s] of Object.entries(before)) Object.assign(this.state[id], s);
      throw err;
    }
    if (signal.aborted) return;
    this.wanted = this.wantedGains(); // the state may have changed again while loading
    this.apply();
    this.emit('stems');
  }

  // whether the stem is heard right now (follows the applied state, not one still loading)
  audible(id) {
    return this.wanted.mix > 0 || (this.wanted[id] ?? 0) > 0;
  }

  isLoaded(id) {
    return this.tracks.has(id);
  }

  // bring the playing sources in line with `wanted`, at one scheduled time
  apply() {
    if (!this.playing) {
      for (const [name, tr] of this.tracks) tr.gain.gain.value = this.wanted[name] ?? 0;
      return;
    }
    const when = this.ctx.currentTime + START_LEAD;
    const bufOff = when - this.startCtxTime + this.offset; // buffer position heard at `when` (before latency)
    for (const [name, tr] of this.tracks) {
      const want = (this.wanted[name] ?? 0) > 0;
      const g = tr.gain.gain;
      if (want && !tr.src) {
        tr.src = this.startSource(tr, when, bufOff);
        g.cancelScheduledValues(0);
        g.setValueAtTime(0, when);
        g.linearRampToValueAtTime(1, when + XFADE);
      } else if (!want && tr.src) {
        const src = tr.src;
        tr.src = null;
        g.cancelScheduledValues(0);
        g.setValueAtTime(1, when);
        g.linearRampToValueAtTime(0, when + XFADE);
        src.onended = null;
        src.stop(when + XFADE);
      }
    }
  }

  startSource(tr, when, bufOff) {
    const src = this.ctx.createBufferSource();
    src.buffer = tr.buffer;
    src.connect(tr.gain);
    src.start(when, Math.min(bufOff, tr.buffer.duration));
    src.onended = () => {
      // the buffer has played out (judged by the buffer, not by what is heard: position() takes the output
      // latency off, and with 0.17 s of it, e.g. Bluetooth, it never reached duration - 0.05 here)
      if (src === tr.src && this.playing && this.ctx.currentTime - this.startCtxTime + this.offset >= this.duration - 0.05) {
        this.stopSources();
        this.playing = false;
        this.offset = this.duration;
        this.emit('ended');
      }
    };
    return src;
  }

  // ---- transport ----

  async play() {
    if (this.playing || this.disposed) return;
    if (this.ctx.state !== 'running') {
      await this.ctx.resume();
      if (this.playing || this.disposed) return;
    }
    if (this.offset >= this.duration - 0.01) this.offset = 0;
    const when = this.ctx.currentTime + START_LEAD;
    for (const [name, tr] of this.tracks) {
      const want = (this.wanted[name] ?? 0) > 0;
      tr.gain.gain.cancelScheduledValues(0);
      tr.gain.gain.value = want ? 1 : 0;
      if (want) tr.src = this.startSource(tr, when, this.offset);
    }
    this.startCtxTime = when;
    this.playing = true;
    this.emit('play');
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position();
    this.stopSources();
    this.playing = false;
    this.emit('pause');
  }

  async seek(pos) {
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.stopSources();
      this.playing = false;
    }
    this.offset = Math.min(Math.max(pos, 0), this.duration);
    this.emit('seek');
    if (wasPlaying) await this.play();
  }

  stopSources() {
    for (const tr of this.tracks.values()) {
      if (!tr.src) continue;
      tr.src.onended = null;
      try {
        tr.src.stop();
      } catch {
        /* already stopped */
      }
      tr.src.disconnect();
      tr.src = null;
    }
  }

  // master volume ramp (song change fades)
  fadeTo(value, sec) {
    const g = this.master.gain;
    const now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(value, now + sec);
  }

  // stop, cancel stem downloads and let go of every buffer and node
  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.stopSources();
    this.playing = false;
    for (const tr of this.tracks.values()) tr.gain.disconnect();
    this.tracks.clear();
    this.loading.clear();
    this.master.disconnect();
    this.listeners.clear();
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type) {
    for (const fn of this.listeners) fn(type, this);
  }
}
