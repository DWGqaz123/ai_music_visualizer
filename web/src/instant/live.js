// Live stand-in for the instant layer while the whole-song analysis is still running (a few seconds):
// an AnalyserNode on the player's output, read once per animation frame, gives the same channel names
// as the analysis (bass spectrum bands and levels, vocal mid-band level and octave bands). It has no
// onsets or beats (beams fall before the hit, which needs the future), so the garden shows the mountain,
// the summit ball and the vocal ring moving, and no beams yet. sample() ignores t: it is the present.

import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { onePoleStep } from './step.js';

const FFT_SIZE = 8192; // 5.4 Hz bins at 44.1 kHz
const DB_FLOOR = -85; // AnalyserNode dB (full scale = 0) -> 0..1 over [floor, floor + span]
const DB_SPAN = 50;

export class LiveSampler {
  constructor(ctx, source) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0;
    source.connect(this.analyser);
    this.source = source;
    this.db = new Float32Array(FFT_SIZE / 2);
    this.df = ctx.sampleRate / FFT_SIZE;
    this.values = new Map(); // `${stem}/${name}` -> value
    this.last = performance.now();
    // bins per bass band (MIDI 24 + 2b, 2 semitones) and per octave band (150 Hz .. 9.6 kHz)
    const bin = (f) => Math.round(f / this.df);
    const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
    const { bands, midiLo, bandSemis } = BASS_SPECTRUM;
    this.specBins = Array.from({ length: bands }, (_, b) => {
      const midi = midiLo + bandSemis * b - 0.5;
      const lo = bin(hz(midi));
      return [lo, Math.max(lo, bin(hz(midi + bandSemis)) - 1)];
    });
    const oct = [150, 300, 600, 1200, 2400, 4800, 9600];
    this.octBins = oct.slice(0, -1).map((f, i) => [bin(f), bin(oct[i + 1])]);
    this.bassBins = [bin(30), bin(250)];
    this.midBins = [bin(300), bin(3000)];
  }

  // read the analyser (once per frame)
  update() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.analyser.getFloatFrequencyData(this.db);
    // power-average the bins of a band, as dB -> 0..1
    const level = ([a, b]) => {
      let p = 0;
      for (let k = a; k <= b; k++) p += 10 ** (this.db[k] / 10);
      const d = 10 * Math.log10(p / (b - a + 1) + 1e-12);
      return Math.min(1, Math.max(0, (d - DB_FLOOR) / DB_SPAN));
    };
    const set = (key, target, attack, release) => this.values.set(key, onePoleStep(this.values.get(key) ?? 0, target, dt, attack, release));
    this.specBins.forEach((r, b) => set(`bass/spec_${b}`, level(r), 0.015, 0.15));
    const bass = level(this.bassBins);
    set('bass/level', bass, 0.01, 0.01);
    set('bass/env_fast', bass, 0.01, 0.08);
    set('bass/env_slow', bass, 0.15, 0.6);
    const mid = level(this.midBins);
    set('vocals/level', mid, 0.01, 0.01);
    set('vocals/env_fast', mid, 0.01, 0.1);
    this.octBins.forEach((r, i) => set(`vocals/as_a${i + 1}`, level(r), 0.01, 0.01));
  }

  has(stem, name) {
    return this.values.has(`${stem}/${name}`);
  }

  sample(stem, name) {
    return this.values.get(`${stem}/${name}`) ?? 0;
  }

  bindChannel(stem, name) {
    const key = `${stem}/${name}`;
    return () => this.values.get(key) ?? 0;
  }

  channel() {
    return Float32Array.of(60); // only read for the vocal pitch median
  }

  dispose() {
    try {
      this.source.disconnect(this.analyser);
    } catch {
      // already disconnected with the player
    }
  }
}
