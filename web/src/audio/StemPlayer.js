// Plays every stem as AudioBufferSourceNode -> GainNode -> destination, all
// started with the same `when` so they stay sample-locked. AudioContext time
// is the master clock: every visual reads `time()`.
//
// Song time t = (ctx.currentTime - startCtxTime) + startOffset + excerptStart
//               - outputLatency
// Pause / seek stop all sources and rebuild them from the new offset.

const START_LEAD = 0.05; // schedule slightly ahead so all sources share one start time

export class StemPlayer {
  constructor({ ctx, buffers, excerptStart = 0 }) {
    this.ctx = ctx;
    this.buffers = buffers; // Map stemId -> AudioBuffer
    this.excerptStart = excerptStart;
    this.duration = Math.min(...[...buffers.values()].map((b) => b.duration));
    this.gains = new Map();
    for (const id of buffers.keys()) {
      const g = ctx.createGain();
      g.connect(ctx.destination);
      this.gains.set(id, g);
    }
    this.sources = [];
    this.playing = false;
    this.offset = 0; // excerpt-relative seconds, valid while paused
    this.startCtxTime = 0;
    this.listeners = new Set();
  }

  static async load(ctx, urls, opts = {}) {
    const entries = await Promise.all(
      Object.entries(urls).map(async ([id, url]) => {
        const data = await fetch(url).then((r) => {
          if (!r.ok) throw new Error(`${url}: ${r.status}`);
          return r.arrayBuffer();
        });
        return [id, await ctx.decodeAudioData(data)];
      }),
    );
    return new StemPlayer({ ctx, buffers: new Map(entries), ...opts });
  }

  get latency() {
    return this.ctx.outputLatency || this.ctx.baseLatency || 0;
  }

  // excerpt-relative playback position of what is currently audible
  position() {
    if (!this.playing) return this.offset;
    // before the first scheduled sample is audible, hold at the start offset
    const p = this.ctx.currentTime - this.startCtxTime + this.offset - this.latency;
    return Math.min(Math.max(p, this.offset), this.duration);
  }

  // absolute song time (feature/event timeline)
  time() {
    return this.excerptStart + this.position();
  }

  async play() {
    if (this.playing) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    if (this.offset >= this.duration - 0.01) this.offset = 0;
    const when = this.ctx.currentTime + START_LEAD;
    this.sources = [...this.buffers].map(([id, buf]) => {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gains.get(id));
      src.start(when, this.offset);
      return src;
    });
    this.sources[0].onended = () => {
      if (this.playing && this.position() >= this.duration - 0.05) {
        this.stopSources();
        this.playing = false;
        this.offset = this.duration;
        this.emit('ended');
      }
    };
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

  setGain(id, value, rampSec = 0.06) {
    const g = this.gains.get(id).gain;
    const now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(value, now + rampSec);
  }

  stopSources() {
    for (const s of this.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    this.sources = [];
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type) {
    for (const fn of this.listeners) fn(type, this);
  }
}
