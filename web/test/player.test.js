// The player's rules (player/queue.js, persist.js, volume.js, energy.js) and the volume's place in the
// audio graph (audio/SongPlayer.js). Made-up songs only.
import { describe, expect, it } from 'vitest';
import { SongPlayer, outputOf, setVolume } from '../src/audio/SongPlayer.js';
import { energyProfile } from '../src/player/energy.js';
import { fromSaved, toSaved } from '../src/player/persist.js';
import * as Q from '../src/player/queue.js';
import { MIN_DB, gainToSlider, sliderToGain } from '../src/player/volume.js';

const songs = ['a', 'b', 'c', 'd', 'e'].map((k) => ({ key: k, title: k.toUpperCase() }));
const keys = (s) => s.items.map((x) => x.key);
// a seeded rng (mulberry32)
function rng(seed = 1) {
  let t = seed;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

describe('queue: next and previous in the three modes', () => {
  it('list loop: on to the end, then the first again; previous goes back, the first wraps to the last', () => {
    let s = Q.fromList(Q.empty(), songs, 'd');
    expect(s.index).toBe(3);
    const seen = [];
    for (let k = 0; k < 4; k++) {
      const r = Q.next(s);
      s = r.state;
      seen.push(r.key);
    }
    expect(seen).toEqual(['e', 'a', 'b', 'c']);
    expect(Q.previous(Q.fromList(Q.empty(), songs, 'a'), 0).key).toBe('e');
  });

  it('repeat one: the song again when it ends; the Next button still moves on', () => {
    const s = Q.setMode(Q.fromList(Q.empty(), songs, 'b'), 'one');
    expect(Q.next(s, { auto: true }).key).toBe('b');
    expect(Q.next(s).key).toBe('c');
  });

  it('shuffle: every song once a round; previous walks back along that order', () => {
    let s = Q.setMode(Q.fromList(Q.empty(), songs, 'c'), 'shuffle', rng(7));
    const r1 = [Q.current(s).key];
    for (let k = 0; k < 4; k++) {
      const r = Q.next(s, {}, rng(k + 2));
      s = r.state;
      r1.push(r.key);
    }
    expect(new Set(r1).size).toBe(5); // one round: no song twice
    expect(r1[0]).toBe('c');
    // previous: the round's order backwards
    let p = s;
    const back = [];
    for (let k = 0; k < 4; k++) {
      const r = Q.previous(p, 0);
      p = r.state;
      back.push(r.key);
    }
    expect(back).toEqual(r1.slice(0, 4).reverse());
    expect(Q.previous(p, 0).restart).toBe(true); // the round's first song: back to its start
    // the next round: all five again, the last one not first
    const r2 = [];
    for (let k = 0; k < 5; k++) {
      const r = Q.next(s, {}, rng(k + 20));
      s = r.state;
      r2.push(r.key);
    }
    expect(new Set(r2).size).toBe(5);
    expect(r2[0]).not.toBe(r1[4]);
  });

  it('previous: more than 3 s into the song restarts it', () => {
    const s = Q.fromList(Q.empty(), songs, 'c');
    expect(Q.previous(s, 3.5)).toMatchObject({ key: 'c', restart: true });
    expect(Q.previous(s, 2.9)).toMatchObject({ key: 'b', restart: false });
  });
});

describe('queue: edits', () => {
  const s0 = Q.fromList(Q.empty(), songs, 'b');
  it('remove (not the playing song), move, play next, add', () => {
    expect(keys(Q.remove(s0, 3))).toEqual(['a', 'b', 'c', 'e']);
    expect(Q.remove(s0, 0).index).toBe(0); // b moves up
    expect(Q.remove(s0, 1)).toBe(s0); // the playing song stays
    const m = Q.move(s0, 4, 0);
    expect(keys(m)).toEqual(['e', 'a', 'b', 'c', 'd']);
    expect(Q.current(m).key).toBe('b');
    const n = Q.playNext(s0, { key: 'e' });
    expect(keys(n)).toEqual(['a', 'b', 'e', 'c', 'd']);
    expect(Q.next(n).key).toBe('e');
    const x = Q.playNext(s0, { key: 'z' });
    expect(keys(x)).toEqual(['a', 'b', 'z', 'c', 'd', 'e']);
    expect(keys(Q.add(s0, { key: 'z' }))).toEqual(['a', 'b', 'c', 'd', 'e', 'z']);
    expect(Q.add(s0, { key: 'c' })).toBe(s0); // already queued
  });

  it('shuffle: play next is next in the round too', () => {
    const s = Q.setMode(s0, 'shuffle', rng(3));
    const n = Q.playNext(s, { key: 'z' });
    expect(Q.next(n, {}, rng(4)).key).toBe('z');
  });

  it('a list with a song twice keeps one; a chosen song elsewhere joins after the current one', () => {
    expect(keys(Q.fromList(Q.empty(), [...songs, songs[0]], 'a'))).toEqual(['a', 'b', 'c', 'd', 'e']);
    const p = Q.playing(s0, { key: 'z' });
    expect(keys(p)).toEqual(['a', 'b', 'z', 'c', 'd', 'e']);
    expect(Q.current(p).key).toBe('z');
  });

  it('three songs in a row that cannot be played: stop', () => {
    let s = s0;
    const stops = [];
    for (let k = 0; k < 3; k++) {
      const f = Q.failed(s);
      s = f.state;
      stops.push(f.stop);
    }
    expect(stops).toEqual([false, false, true]);
    expect(Q.ok(s).fails).toBe(0);
  });
});

describe('remembered between runs', () => {
  it('saved and restored: the same queue, song, position, volume and mode', () => {
    const queue = Q.setMode(Q.fromList(Q.empty(), songs.map((x) => ({ ...x, colors: ['#111', '#222'], extra: 'not kept' })), 'c'), 'shuffle', rng(5));
    const saved = JSON.parse(JSON.stringify(toSaved({ queue, current: 'c', position: 42.5, volume: 0.6, muted: true })));
    const r = fromSaved(saved);
    expect(keys(r.queue)).toEqual(keys(queue));
    expect(r.queue.items[0]).toEqual({ key: 'a', title: 'A', colors: ['#111', '#222'] });
    expect(r.queue).toMatchObject({ index: queue.index, mode: 'shuffle', order: queue.order, pos: queue.pos });
    expect(r).toMatchObject({ current: 'c', position: 42.5, volume: 0.6, muted: true });
  });

  it('a damaged or missing file gives the defaults', () => {
    expect(fromSaved(null)).toMatchObject({ current: null, position: 0, volume: 0.8 });
    const r = fromSaved({ v: 1, queue: { items: [{ key: 'a' }, { nope: 1 }], index: 9, mode: 'weird' }, volume: 7, position: -3 });
    expect(r.queue).toMatchObject({ index: 0, mode: 'loop', order: [] });
    expect(keys(r.queue)).toEqual(['a']);
    expect(r).toMatchObject({ volume: 1, position: 0 });
  });
});

describe('volume', () => {
  it('a dB slider: 0 silent, 1 full, the middle -25 dB', () => {
    expect(sliderToGain(0)).toBe(0);
    expect(sliderToGain(1)).toBe(1);
    expect(20 * Math.log10(sliderToGain(0.5))).toBeCloseTo(MIN_DB / 2, 9);
    expect(20 * Math.log10(sliderToGain(0.01))).toBeCloseTo(MIN_DB * 0.99, 9);
    for (const v of [0.1, 0.37, 0.8]) expect(gainToSlider(sliderToGain(v))).toBeCloseTo(v, 9);
  });

  // a stand-in AudioContext: nodes record their connections and gain values
  function fakeCtx() {
    const node = (kind) => ({ kind, out: [], gain: { value: 1, cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime(v) { this.value = v; } }, connect(n) { this.out.push(n); }, disconnect() {} });
    return { currentTime: 0, destination: node('destination'), createGain: () => node('gain') };
  }

  it('refreshes the mixer after a new analysis while old stem loads are pending', async () => {
    const ctx = fakeCtx();
    ctx.decodeAudioData = async (b) => ({ duration: 10, label: b });
    let release;
    const first = new Promise((resolve) => { release = resolve; });
    const mix = { duration: 10 };
    const p = new SongPlayer(ctx, { mix, stems: { other: 'old' }, bytes: () => first });
    const oldSolo = p.setStem('other', { solo: true });

    p.enableStems({ stems: { other: 'residual', saxophone: 'sax' }, bytes: async (file) => file }, { replace: true });
    await p.setStem('saxophone', { solo: true });
    release('old');
    await oldSolo;
    expect(p.stemIds).toEqual(['other', 'saxophone']);
    expect(p.isLoaded('other')).toBe(false);
    expect(p.audible('saxophone')).toBe(true);
    expect(p.audible('other')).toBe(false);
    expect(p.tracks.get('mix').buffer).toBe(mix);
  });

  it('after everything the garden listens to: at 0 the song still plays into master as at full volume', () => {
    const ctx = fakeCtx();
    const player = new SongPlayer(ctx, { mix: { duration: 10 }, stems: {} });
    const out = outputOf(ctx);
    expect(player.master.out).toEqual([out]); // master -> volume -> speakers
    expect(out.out).toEqual([ctx.destination]);
    const before = player.master.gain.value;
    setVolume(ctx, 0);
    expect(out.gain.value).toBe(0);
    expect(player.master.gain.value).toBe(before); // what the live analysis taps (master) is unchanged
    const second = new SongPlayer(ctx, { mix: { duration: 5 }, stems: {} });
    expect(second.master.out).toEqual([out]); // kept across songs: one per context
  });
});

describe('the end of a song', () => {
  it('is noticed with a long output latency too (0.17 s, e.g. Bluetooth): "ended" when the buffer has played out', async () => {
    const sources = [];
    const gain = () => ({ gain: { value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} });
    const ctx = {
      currentTime: 0, outputLatency: 0.17, state: 'running', destination: {},
      createGain: gain,
      createBufferSource: () => {
        const src = { connect() {}, disconnect() {}, start() {}, stop() {} };
        sources.push(src);
        return src;
      },
    };
    const player = new SongPlayer(ctx, { mix: { duration: 10 }, stems: {} });
    const events = [];
    player.on((type) => events.push(type));
    await player.play();
    ctx.currentTime = player.startCtxTime + 10; // the buffer has played out (0.17 s of it still on its way out)
    sources.at(-1).onended();
    expect(events).toEqual(['play', 'ended']);
    expect(player.playing).toBe(false);
  });
});

describe('stems', () => {
  it('a stem that fails to load: the change is taken back, and the next try loads it again', async () => {
    const gain = () => ({ gain: { value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} });
    let fail = true; // the bass stem fails the first time (a network or cache hiccup)
    const ctx = {
      currentTime: 0, outputLatency: 0, state: 'running', destination: {}, createGain: gain,
      decodeAudioData: async (b) => {
        if (b.name === 'b.m4a' && fail) {
          fail = false;
          throw new Error('decode failed');
        }
        return { duration: 10, name: b.name };
      },
    };
    const bytes = async (url) => ({ name: url });
    const player = new SongPlayer(ctx, { mix: { duration: 10 }, stems: { vocals: 'v.m4a', bass: 'b.m4a' }, bytes });
    await expect(player.setStems({ vocals: { mute: true } })).rejects.toThrow('decode failed');
    expect(player.state.vocals.mute).toBe(false); // taken back: still the mix
    expect(player.audible('vocals')).toBe(true);
    await player.setStems({ vocals: { mute: true } }); // tried again: loads now
    expect(player.state.vocals.mute).toBe(true);
    expect(player.audible('vocals')).toBe(false);
    expect(player.audible('bass')).toBe(true);
  });
});

describe('energy bar', () => {
  it('loud parts tall, quiet parts low, silence at the bottom', () => {
    const n = 48000;
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) ch[i] = (i < n / 3 ? 0.5 : i < (2 * n) / 3 ? 0.05 : 0) * Math.sin(i * 0.1);
    const e = energyProfile([ch], 3, { stride: 1 });
    expect(e[0]).toBeCloseTo(1, 1);
    expect(e[1]).toBeGreaterThan(0.2); // 20 dB down of a 30 dB range
    expect(e[1]).toBeLessThan(0.5);
    expect(e[2]).toBe(0);
  });
});
