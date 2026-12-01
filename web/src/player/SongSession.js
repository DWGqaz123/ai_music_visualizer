import { blendSampler, loadDeep, withFallback } from '../sources/deep.js';
import { parseKey } from '../sources/index.js';

// Owns the audio and analysis of the current and incoming songs. The scene drives
// commit, landing and completion at the corresponding points of its transition.
export class SongSession {
  constructor(current, { load, readDeep = loadDeep, onPlayer, onAnalysis, onLoadError, onAnalysisError }) {
    Object.assign(this, { current, load, readDeep, onPlayer, onAnalysis, onLoadError, onAnalysisError });
    this.pending = null;
    this.deepSwitch = null;
    this.blend = null;
  }

  start() {
    this.listen();
    this.watchAnalysis(this.current);
  }

  listen() {
    const song = this.current;
    this.unlisten = song.player.on((type) => {
      if (song === this.current) this.onPlayer(type, song.player);
    });
  }

  begin(key, { play = null, done = null } = {}) {
    if (this.pending || key === this.current.id) return false;
    const from = this.current;
    const wasPlaying = from.player.playing;
    const pending = { from, next: null, play: play ?? wasPlaying, wasPlaying, done };
    this.pending = pending;
    from.player.fadeTo(0, 0.7);
    this.load(key).then(
      (song) => {
        pending.next = song;
        this.watchAnalysis(song);
      },
      (err) => {
        pending.next = from;
        pending.error = err;
        this.onLoadError(err);
      },
    );
    return true;
  }

  commit() {
    const { from, next } = this.pending;
    from.player.pause();
    if (from === next) {
      from.player.fadeTo(1, 0.3);
      return false;
    }
    this.unlisten();
    this.current = next;
    this.deepSwitch = null;
    this.blend = null;
    from.dispose();
    this.listen();
    return true;
  }

  land() {
    const { from, next, play, wasPlaying, done } = this.pending;
    const changed = from !== next;
    if (changed ? play : wasPlaying) this.current.player.play();
    if (changed) done?.(true);
  }

  finish() {
    const { from, next, done, error } = this.pending;
    this.pending = null;
    // The queue can try another song once the fallback animation has cleared.
    if (from === next) done?.(false, error);
  }

  watchAnalysis(song) {
    const active = () => song === this.current || song === this.pending?.next;
    song.later?.then(
      (data) => {
        if (!active() || song.analysis !== 'live') return;
        song.setAnalysis(data);
        song.analysis = 'instant';
        song.stopLive();
        if (song === this.current) this.onAnalysis('instant', data);
      },
      (err) => {
        if (song === this.current) this.onAnalysisError('instant', err);
      },
    );
  }

  async useDeep(song) {
    if (song !== this.current) return;
    try {
      const { source, id } = parseKey(song.id);
      const deep = await this.readDeep(source, id);
      if (song !== this.current) return;
      const data = deep.missing.length && song.later ? withFallback(deep, await song.later) : deep;
      if (song !== this.current) return;
      this.deepSwitch = null;
      this.blend = null;
      if (!song.player.playing || song.analysis === 'live') {
        this.applyDeep(song, data);
        return;
      }
      const t = song.player.time();
      const t0 = song.downbeats.find((x) => x > t + 0.3) ?? t + 0.5;
      const t1 = song.downbeats.find((x) => x > t0 + 0.3) ?? t0 + 2;
      this.deepSwitch = { data, t0, t1 };
    } catch (err) {
      if (song === this.current) this.onAnalysisError('deep', err);
    }
  }

  applyDeep(song, data, sampler = data.sampler) {
    const replace = song.analysis === 'deep';
    song.setAnalysis({ ...data, sampler });
    song.analysis = 'deep';
    song.stopLive();
    if (replace) song.player.enableStems(data.audio, { replace: true });
    else if (data.audio) song.player.enableStems(data.audio);
    this.onAnalysis('deep', data);
  }

  update(t) {
    const song = this.current;
    song.live?.update();
    if (this.deepSwitch && t >= this.deepSwitch.t0) {
      const { data, t0, t1 } = this.deepSwitch;
      this.deepSwitch = null;
      this.applyDeep(song, data, blendSampler(song.sampler, data.sampler, t0, t1));
      this.blend = { sampler: data.sampler, until: t1 };
    }
    if (this.blend && t >= this.blend.until) {
      song.sampler = this.blend.sampler;
      this.blend = null;
      this.onAnalysis('blend-ended');
    }
  }
}
