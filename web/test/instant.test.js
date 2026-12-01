// Instant-layer analysis on synthetic signals: where a sine lands in the spectrum, onset times of a pulse
// train, its tempo and beats, the chroma of a tone.
import { describe, expect, it } from 'vitest';
import { InstantPianoTrack } from '../src/data/InstantPianoTrack.js';
import { FFT, FRAME_RATE, SR, analyse, analyseMono, copyMono } from '../src/instant/analysis.js';

const secs = (s) => new Float32Array(Math.round(s * SR));
const sine = (x, hz, amp = 0.5, from = 0, to = x.length / SR) => {
  for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) x[i] += amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return x;
};
// deterministic noise
let seed = 1;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const channel = (r, stem, name) => r.channels.find((c) => c.stem === stem && c.name === name).data;
const argmaxBand = (r, m) => {
  let best = 0;
  for (let b = 1; b < 24; b++) if (channel(r, 'bass', `spec_${b}`)[m] > channel(r, 'bass', `spec_${best}`)[m]) best = b;
  return best;
};

describe('instant analysis', () => {
  it('chunked stereo downmix gives the same features, notes and events as whole-buffer input', () => {
    const left = sine(secs(2), 110, 0.5);
    const right = sine(secs(2), 220, 0.25);
    const mono = new Float32Array(left.length);
    for (let at = 0; at < left.length; at += 4093) {
      copyMono(mono, at, left.subarray(at, at + 4093), right.subarray(at, at + 4093));
    }
    const whole = analyse(left, right);
    const chunked = analyseMono(mono);
    expect(chunked).toEqual({ ...whole, ms: chunked.ms });
  });

  it('FFT: a bin-centred cosine puts its energy in that bin', () => {
    const n = 64;
    const f = new FFT(n);
    const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / n));
    const im = new Float64Array(n);
    f.transform(re, im);
    expect(re[5]).toBeCloseTo(n / 2, 6);
    expect(Math.abs(re[6])).toBeLessThan(1e-9);
  });

  it('a 110 Hz sine (A2, MIDI 45) lands in bass band 10 (MIDI 43.5-45.5), a sweep moves up the bands', () => {
    const r = analyse(sine(secs(3), 110));
    expect(r.frames).toBe(1 + Math.floor((3 * SR) / 512));
    expect(argmaxBand(r, Math.round(1.5 * FRAME_RATE))).toBe(10);
    // sweep 40 -> 400 Hz
    const x = secs(6);
    let ph = 0;
    for (let i = 0; i < x.length; i++) {
      const f = 40 * Math.pow(10, i / x.length);
      ph += (2 * Math.PI * f) / SR;
      x[i] = 0.5 * Math.sin(ph);
    }
    const s = analyse(x);
    const bands = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((t) => argmaxBand(s, Math.round(t * FRAME_RATE)));
    for (let i = 1; i < bands.length; i++) expect(bands[i]).toBeGreaterThan(bands[i - 1]);
  });

  it('a 120 BPM kick train: onsets within one frame, tempo 120, beats every 0.5 s, kicks are not hi-hats', () => {
    const x = secs(16);
    const hits = [];
    for (let t = 0.25; t < 15.8; t += 0.5) {
      hits.push(t);
      const i0 = Math.round(t * SR);
      for (let i = 0; i < 0.15 * SR; i++) x[i0 + i] += 0.8 * Math.exp(-i / (0.04 * SR)) * Math.sin((2 * Math.PI * 60 * i) / SR);
    }
    // a lower threshold than the default: the default is tuned on real songs (test/instant-eval.mjs),
    // where the strongest hits set the scale; here every hit is equally strong
    const low = { delta: 0.3, minInterval: 0.1 };
    const r = analyse(x, x, { onsets: { kick: low, snare: low, hh: low } });
    const kicks = r.events.onsets['drums/kick'];
    expect(kicks.length).toBeGreaterThanOrEqual(hits.length - 1);
    for (const h of hits.slice(1)) {
      const k = kicks.reduce((a, b) => (Math.abs(b.t - h) < Math.abs(a.t - h) ? b : a));
      expect(Math.abs(k.t - h)).toBeLessThan(1.5 / FRAME_RATE); // within ~17 ms
    }
    expect(r.events.onsets['drums/hh'].length).toBeLessThan(3);
    expect(r.events.beats.reliable).toBe(true);
    expect(r.events.beats.bpm).toBeGreaterThan(117);
    expect(r.events.beats.bpm).toBeLessThan(123);
    const b = r.events.beats.beats.filter((t) => t > 2 && t < 14);
    for (let i = 1; i < b.length; i++) expect(Math.abs(b[i] - b[i - 1] - 0.5)).toBeLessThan(0.03);
    // beats sit on the hits
    for (const t of b) expect(Math.min(...hits.map((h) => Math.abs(h - t)))).toBeLessThan(0.03);
    expect(r.events.beats.downbeats.length).toBeGreaterThan(5);
  });

  it('hi-hat-like noise bursts are hi-hat onsets, not kicks', () => {
    const x = secs(6);
    for (let t = 0.3; t < 5.7; t += 0.25) {
      const i0 = Math.round(t * SR);
      let prev = 0;
      for (let i = 0; i < 0.03 * SR; i++) {
        const n = noise();
        x[i0 + i] += 0.5 * Math.exp(-i / (0.008 * SR)) * (n - prev); // differentiated noise: mostly high frequencies
        prev = n;
      }
    }
    const r = analyse(x);
    expect(r.events.onsets['drums/hh'].length).toBeGreaterThan(15);
    expect(r.events.onsets['drums/kick'].length).toBeLessThan(3);
  });

  it('an A440 tone lights the A sector of the top ring; its start is a hammer pulse', () => {
    const x = sine(secs(4), 440, 0.4, 1, 4);
    const r = analyse(x);
    const p = new InstantPianoTrack(r.piano);
    const a = p.activation(2.5);
    const A = 2 * 12 + ((9 * 7) % 12); // ring 2 (MIDI 69 >= 68), fifths position of pitch class 9
    expect(a[A]).toBeGreaterThan(0.4); // the rings' gain is 0.5 (LEVELS.pianoGain)
    for (let i = 0; i < 36; i++) if (i !== A) expect(a[i]).toBeLessThan(a[A] * 0.5);
    const notes = p.recent(3, 4);
    expect(notes.some((n) => n.ring === 2 && n.fifths === A - 24 && Math.abs(n.start - 1) < 0.1)).toBe(true);
    // silence before the tone: nothing lit
    expect(Math.max(...p.activation(0.5))).toBeLessThan(0.05);
  });

  it('every channel is finite and the vocal f0 follows a sung-range tone', () => {
    const x = sine(sine(sine(secs(3), 220, 0.3), 440, 0.15), 660, 0.1); // 220 Hz with harmonics
    const r = analyse(x);
    for (const c of r.channels) for (const v of c.data) expect(Number.isFinite(v)).toBe(true);
    const pitch = channel(r, 'vocals', 'pitch_midi')[Math.round(1.5 * FRAME_RATE)];
    expect(Math.abs(pitch - 57)).toBeLessThan(0.6); // A3
  });
});
