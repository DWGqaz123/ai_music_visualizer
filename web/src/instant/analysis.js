// Instant layer: a whole-song analysis of the mix, fast enough to run in a Web Worker as soon as an
// imported song is decoded. It produces the same data as the offline pipeline (feature channels for
// FeatureSampler, events.json-style onsets and beats, a piano track with the PianoTrack interface), so
// the garden draws it unchanged. Each module gets an approximation from the mix (DESIGN.md):
//   spectrum mountain  log-frequency band energies of the low end (MIDI 24 up, 2 semitones a band, 24 bands)
//   beams              spectral-flux onsets in a low / mid / high band -> kick / snare / hi-hat
//   record             tempo by autocorrelation of the onset envelope, beats by dynamic programming
//   piano rings        chroma of the mix in three registers, its onsets as hammer pulses
//   vocal ring         mid-band level, octave-band energies, a rough f0 (harmonic product spectrum)
// Course material used: STFT (Hann window, hop), dB and its mapping to 0..1, one-pole attack / release
// envelopes, onset detection by spectral flux with peak picking, autocorrelation.
//
// Frames: frame m is centred at t = m * 512 / 44100 s, as in the offline features (86.13 frames / s).

import { BASS_SPECTRUM } from '../data/bassSpectrum.js';

export const SR = 44100;
export const HOP_44K = 512;
export const FRAME_RATE = SR / HOP_44K;
// onset picking per drum piece (tuned on the two curated songs against their offline DrumSep onsets,
// test/instant-eval.mjs)
// mapping of the spectrum bands and the piano rings to 0..1, calibrated on the two curated songs so
// the song-average levels match their offline analysis (mountain mean 0.32 / 0.35 vs 0.31 / 0.39,
// strongest piano sector 0.35 / 0.38 vs 0.30 / 0.39): the mix is fuller than a bass or piano stem
// kick removal for the mountain: bands 0..kickBands take the valleyQ quantile over valleySec (tuned on
// Love Never Felt So Good, a four-on-the-floor song: the mountain's correlation with the offline bass
// stem went from 0.06 to 0.56, with the kick from 0.93 to 0.10)
export const LEVELS = { specCeil: 0.98, specSpan: 28, pianoGain: 0.5, kickBands: 17, valleySec: 0.5, valleyQ: 0.2 };

export const ONSETS = {
  kick: { delta: 0.8, minInterval: 0.1 },
  snare: { delta: 0.6, minInterval: 0.08 },
  hh: { delta: 0.1, minInterval: 0.08 },
};
const FIFTHS = Array.from({ length: 12 }, (_, p) => (7 * p) % 12); // pitch class -> circle-of-fifths position
export const RINGS_MIDI = [36, 52, 68, 97]; // piano rings: [36, 52) [52, 68) [68, 97)

// ---------------- signal tools ----------------

// in-place radix-2 complex FFT (precomputed twiddles and bit reversal)
export class FFT {
  constructor(n) {
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  transform(re, im) {
    const { n, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = start + k;
          const b = a + half;
          const tr = re[b] * this.cos[w] - im[b] * this.sin[w];
          const ti = re[b] * this.sin[w] + im[b] * this.cos[w];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

// decimate by `factor` with a zero-phase windowed-sinc low-pass (only the kept samples are computed)
export function decimate(x, factor, taps = 63) {
  const m = (taps - 1) / 2;
  const fc = 0.45 / factor; // cutoff, cycles per input sample
  const h = new Float64Array(taps);
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const d = k - m;
    const sinc = d === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d);
    h[k] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * k) / (taps - 1)));
    sum += h[k];
  }
  for (let k = 0; k < taps; k++) h[k] /= sum;
  const n = Math.floor(x.length / factor);
  const y = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const c = j * factor - m;
    let acc = 0;
    const k0 = Math.max(0, -c);
    const k1 = Math.min(taps, x.length - c);
    for (let k = k0; k < k1; k++) acc += h[k] * x[c + k];
    y[j] = acc;
  }
  return y;
}

// STFT power spectra of a real signal, frames centred at m * hop (zero padding at the ends), Hann
// window. Two real frames go through one complex FFT. onFrame(m, power) gets n/2 + 1 bins (amplitude
// scale: a full-scale sine gives |X| = n / 4, so power / (n/4)^2 ~ amplitude^2).
export function stft(x, n, hop, frames, onFrame) {
  const fft = new FFT(n);
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const p1 = new Float64Array(n / 2 + 1);
  const p2 = new Float64Array(n / 2 + 1);
  const scale = 1 / ((n / 4) * (n / 4));
  const fill = (buf, m) => {
    const start = m * hop - n / 2;
    for (let i = 0; i < n; i++) {
      const j = start + i;
      buf[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0;
    }
  };
  for (let m = 0; m < frames; m += 2) {
    fill(re, m);
    if (m + 1 < frames) fill(im, m + 1);
    else im.fill(0);
    fft.transform(re, im);
    for (let k = 0; k <= n / 2; k++) {
      const kk = (n - k) % n;
      const ar = (re[k] + re[kk]) / 2;
      const ai = (im[k] - im[kk]) / 2;
      const br = (im[k] + im[kk]) / 2;
      const bi = -(re[k] - re[kk]) / 2;
      p1[k] = (ar * ar + ai * ai) * scale;
      p2[k] = (br * br + bi * bi) * scale;
    }
    onFrame(m, p1);
    if (m + 1 < frames) onFrame(m + 1, p2);
  }
}

const toDb = (p) => 10 * Math.log10(p + 1e-12);

export function percentile(a, q) {
  const s = Float32Array.from(a).sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))] : 0;
}

// dB -> 0..1 over the song's own range (as analysis/common.py auto_db_range): ceiling at the 98th
// percentile of the frames above the gate, floor at the 10th, at most `span` dB below
export function dbMapAuto(db, gate = -80, span = 48) {
  const active = db.filter((v) => v > gate);
  const out = new Float32Array(db.length);
  if (!active.length) return out;
  const ceil = percentile(active, 0.98);
  const floor = Math.max(percentile(active, 0.1), ceil - span);
  for (let i = 0; i < db.length; i++) out[i] = db[i] < gate ? 0 : Math.min(1, Math.max(0, (db[i] - floor) / (ceil - floor || 1)));
  return out;
}

// one-pole envelope follower: fast attack, slower release (time constants in s)
export function onePole(u, attack, release, dt = 1 / FRAME_RATE) {
  const aa = 1 - Math.exp(-dt / attack);
  const ar = 1 - Math.exp(-dt / release);
  const y = new Float32Array(u.length);
  let v = 0;
  for (let i = 0; i < u.length; i++) {
    v += (u[i] - v) * (u[i] > v ? aa : ar);
    y[i] = v;
  }
  return y;
}

// moving average over +- w frames (prefix sums)
function movingMean(x, w) {
  const c = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) c[i + 1] = c[i] + x[i];
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(x.length, i + w + 1);
    out[i] = (c[b] - c[a]) / (b - a);
  }
  return out;
}

// onset detection: peaks of the (normalised) novelty curve above its local mean + delta, local maxima
// within +-3 frames, at least minInterval apart. Returns [{ t, strength }] (strength ~ 1 for a typical hit).
// `floor`: the novelty scale never goes below it; `levelDb` + `gateDb`: the band must be louder than
// the gate at the onset (a band that is nearly silent gives no onsets).
export function pickOnsets(novelty, { delta = 0.1, minInterval = 0.08, meanWindow = 0.25, floor = 0.02, levelDb = null, gateDb = -55 } = {}) {
  const peaks = novelty.filter((v) => v > 0);
  const norm = Math.max(floor, percentile(peaks, 0.95));
  const e = Float32Array.from(novelty, (v) => v / norm);
  const mean = movingMean(e, Math.round(meanWindow * FRAME_RATE));
  const out = [];
  let last = -Infinity;
  for (let i = 1; i < e.length - 1; i++) {
    const v = e[i];
    if (v <= mean[i] + delta) continue;
    if (levelDb && Math.max(levelDb[i], levelDb[Math.min(e.length - 1, i + 2)]) < gateDb) continue;
    let isMax = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(e.length - 1, i + 3); j++) if (e[j] > v) isMax = false;
    if (!isMax) continue;
    const t = i / FRAME_RATE;
    if (t - last < minInterval) continue;
    out.push({ t: +t.toFixed(4), strength: +Math.min(2, v).toFixed(3) });
    last = t;
  }
  return out;
}

// tempo (beats per minute) from the autocorrelation of the onset envelope, weighted towards 120 BPM
// (log-normal prior, one octave wide); reliability = normalised autocorrelation at the chosen lag
export function estimateTempo(env, { minBpm = 60, maxBpm = 200 } = {}) {
  const x = Float32Array.from(env);
  const mean = x.reduce((a, b) => a + b, 0) / (x.length || 1);
  for (let i = 0; i < x.length; i++) x[i] -= mean;
  let ac0 = 0;
  for (let i = 0; i < x.length; i++) ac0 += x[i] * x[i];
  let best = { score: -Infinity, lag: Math.round((60 / 120) * FRAME_RATE), r: 0 };
  for (let lag = Math.floor((60 / maxBpm) * FRAME_RATE); lag <= Math.ceil((60 / minBpm) * FRAME_RATE); lag++) {
    let ac = 0;
    for (let i = lag; i < x.length; i++) ac += x[i] * x[i - lag];
    const r = ac / (ac0 || 1);
    const bpm = (60 * FRAME_RATE) / lag;
    const score = r * Math.exp(-0.5 * Math.log2(bpm / 120) ** 2);
    if (score > best.score) best = { score, lag, r };
  }
  return { bpm: (60 * FRAME_RATE) / best.lag, period: best.lag, reliability: best.r };
}

// beat times by dynamic programming (Ellis 2007): each beat adds the onset envelope and pays for
// deviating from the tempo period (log ratio squared, tightness alpha)
export function trackBeats(env, period, alpha = 100) {
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let tau = Math.max(0, t - hi); tau <= t - lo; tau++) {
      const s = score[tau] - alpha * Math.log((t - tau) / period) ** 2;
      if (s > best) {
        best = s;
        arg = tau;
      }
    }
    score[t] = env[t] + best;
    back[t] = arg;
  }
  // last beat: the best score within the final period
  let end = n - 1;
  for (let t = Math.max(0, n - period); t < n; t++) if (score[t] > score[end]) end = t;
  const beats = [];
  for (let t = end; t >= 0; t = back[t]) beats.push(t);
  return beats.reverse().map((m) => +(m / FRAME_RATE).toFixed(4));
}

// q-quantile of a[lo..hi) (quickselect on a scratch copy; q = 0.5: the median)
function quantile(a, lo, hi, tmp, q) {
  const n = hi - lo;
  for (let i = 0; i < n; i++) tmp[i] = a[lo + i];
  let l = 0;
  let r = n - 1;
  const k = Math.floor(q * (n - 1));
  while (l < r) {
    const pivot = tmp[(l + r) >> 1];
    let i = l;
    let j = r;
    while (i <= j) {
      while (tmp[i] < pivot) i++;
      while (tmp[j] > pivot) j--;
      if (i <= j) {
        const t = tmp[i];
        tmp[i] = tmp[j];
        tmp[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) r = j;
    else if (k >= i) l = i;
    else break;
  }
  return tmp[k];
}

// harmonic part of a spectrogram (frames x bins, row-major): per bin, the median over +- half a window
// in time (median-filter HPSS, Fitzgerald 2010). Hits shorter than half the window (a kick: ~0.1 s)
// drop out, sustained notes (a bass line) stay, and note changes stay sharp (a median keeps steps).
// Read one whole frequency bin before replacing it. Other bins keep their original power.
function harmonicPartInPlace(spec, frames, bins, windowSec, q, upToBin) {
  const w = Math.max(1, Math.round((windowSec * FRAME_RATE) / 2));
  const col = new Float32Array(frames);
  const tmp = new Float32Array(2 * w + 1);
  for (let k = 0; k < upToBin; k++) {
    for (let m = 0; m < frames; m++) col[m] = spec[m * bins + k];
    for (let m = 0; m < frames; m++) {
      spec[m * bins + k] = quantile(col, Math.max(0, m - w), Math.min(frames, m + w + 1), tmp, q);
    }
  }
}

// ---------------- the analysis ----------------

const band = (df, f0, f1, nBins) => [Math.max(1, Math.ceil(f0 / df)), Math.min(nBins - 1, Math.floor(f1 / df))];
const midiOf = (f) => 69 + 12 * Math.log2(f / 440);

export function copyMono(out, offset, left, right = left) {
  if (left === right) {
    out.set(left, offset);
  } else {
    for (let i = 0; i < left.length; i++) out[offset + i] = 0.5 * (left[i] + right[i]);
  }
}

// Whole-buffer entry point for offline callers. The worker assembles mono audio in chunks.
export function analyse(left, right = left, options) {
  const t0 = Date.now();
  const mono = left === right ? left : new Float32Array(left.length);
  if (left !== right) copyMono(mono, 0, left, right);
  const result = analyseMono(mono, options);
  result.ms = Date.now() - t0;
  return result;
}

// Mono (Float32Array, 44.1 kHz) -> feature channels, drum/beat events and piano activation.
export function analyseMono(mono, { sampleRate = SR, onsets = ONSETS, levels = LEVELS } = {}) {
  if (sampleRate !== SR) throw new Error(`instant analysis expects ${SR} Hz audio, got ${sampleRate}`);
  const t0 = Date.now();
  const frames = 1 + Math.floor(mono.length / HOP_44K);

  // two rates: 22.05 kHz for onsets / levels, 5.5 kHz for pitch (2.7 Hz bins at n = 2048)
  const x22 = decimate(mono, 2);
  const x5 = decimate(x22, 4);
  const N22 = 1024; // 46 ms: onsets need time resolution
  const N = 2048; // at 5.5 kHz: 2.7 Hz bins for pitch
  const df22 = 22050 / N22;
  const df5 = 5512.5 / N;
  const nBins22 = N22 / 2 + 1;
  const nBins = N / 2 + 1;
  const F = (n = 1) => Array.from({ length: n }, () => new Float32Array(frames));

  // --- 22 kHz STFT (1024): drum-band flux, levels, octave bands ---
  const kickB = band(df22, 30, 150, nBins22);
  const snareB = band(df22, 1500, 5000, nBins22);
  const hhB = band(df22, 6000, 10500, nBins22);
  const allB = band(df22, 30, 10500, nBins22);
  const midB = band(df22, 300, 3000, nBins22);
  const bassB = band(df22, 30, 250, nBins22);
  const octEdges = [150, 300, 600, 1200, 2400, 4800, 9600];
  const octB = octEdges.slice(0, -1).map((f, i) => band(df22, f, octEdges[i + 1], nBins22));
  const [fKick, fSnare, fHh, fAll, midDb, bassDb, kickDb, snareDb, hhDb] = F(9);
  const octDb = F(6);
  const prev = new Float64Array(nBins22);
  const logMag = new Float64Array(nBins22);
  const sumP = (p, [a, b]) => {
    let s = 0;
    for (let k = a; k <= b; k++) s += p[k];
    return s;
  };
  const flux = ([a, b]) => {
    let s = 0;
    for (let k = a; k <= b; k++) s += Math.max(0, logMag[k] - prev[k]);
    return s / (b - a + 1);
  };
  stft(x22, N22, HOP_44K / 2, frames, (m, p) => {
    for (let k = 0; k < nBins22; k++) logMag[k] = Math.log1p(100 * Math.sqrt(p[k])); // log-compressed magnitude
    if (m > 0) {
      fKick[m] = flux(kickB);
      fSnare[m] = flux(snareB);
      fHh[m] = flux(hhB);
      fAll[m] = flux(allB);
    }
    prev.set(logMag);
    midDb[m] = toDb(sumP(p, midB));
    kickDb[m] = toDb(sumP(p, kickB));
    snareDb[m] = toDb(sumP(p, snareB));
    hhDb[m] = toDb(sumP(p, hhB));
    bassDb[m] = toDb(sumP(p, bassB));
    octB.forEach((b, i) => (octDb[i][m] = toDb(sumP(p, b))));
  });

  // --- 5.5 kHz STFT: bass spectrum bands, chroma by register, f0 ---
  const { bands, midiLo, bandSemis } = BASS_SPECTRUM;
  const specDb = F(bands);
  const chroma = F(36); // ring * 12 + pitch class, linear power
  const f0 = new Float32Array(frames);
  const conf = new Float32Array(frames);
  const bandOf = new Int16Array(nBins).fill(-1);
  const chromaOf = new Int16Array(nBins).fill(-1);
  const chromaW = new Float32Array(nBins);
  for (let k = 1; k < nBins; k++) {
    const midi = midiOf(k * df5);
    const b = Math.floor((midi - midiLo + 0.5) / bandSemis);
    if (b >= 0 && b < bands) bandOf[k] = b;
    const r = Math.round(midi);
    const ring = RINGS_MIDI.findIndex((lo, i) => i < 3 && r >= lo && r < RINGS_MIDI[i + 1]);
    if (ring >= 0) {
      chromaOf[k] = ring * 12 + (((r % 12) + 12) % 12);
      chromaW[k] = Math.max(0, 1 - 2 * Math.abs(midi - r)); // triangular: bins between semitones count less
    }
  }
  const [h0, h1] = band(df5, 80, 700, nBins);
  const hps = new Float64Array(h1 + 1);
  // the bins of the 24 bass bands, kept for the harmonic / percussive split below
  let lowBins = 0;
  for (let k = 1; k < nBins; k++) if (bandOf[k] >= 0) lowBins = k + 1;
  const low = new Float32Array(frames * lowBins);
  stft(x5, N, HOP_44K / 8, frames, (m, p) => {
    for (let k = 1; k < nBins; k++) if (chromaOf[k] >= 0) chroma[chromaOf[k]][m] += p[k] * chromaW[k];
    low.set(p.subarray(0, lowBins), m * lowBins);
    // harmonic product spectrum (log): f0 = the bin whose 1st..3rd harmonics are strongest together
    let best = -Infinity;
    let arg = h0;
    let mean = 0;
    for (let k = h0; k <= h1; k++) {
      hps[k] = Math.log(p[k] + 1e-12) + Math.log(p[2 * k] + 1e-12) + Math.log(p[3 * k] + 1e-12);
      mean += hps[k];
      if (hps[k] > best) {
        best = hps[k];
        arg = k;
      }
    }
    mean /= h1 - h0 + 1;
    f0[m] = arg * df5;
    conf[m] = Math.min(1, Math.max(0, (best - mean) / 40));
  });

  // bass bands without the kick drum: in a mix the kick owns 50-100 Hz and the mountain would follow the
  // drums. The low bins (bands 0..kickBands) take a low quantile of their level over a short window
  // (`harmonicPartInPlace`): the level between the kicks, i.e. the bass line. Cost: a bass note shows ~0.15 s
  // late and ends ~0.15 s early. (Replacing only the frames right after detected kicks was worse: missed
  // kicks stay, and the switching itself pulses with the beat.)
  let kickBins = 0;
  for (let k = 1; k < lowBins; k++) if (bandOf[k] >= 0 && bandOf[k] <= levels.kickBands) kickBins = k + 1;
  harmonicPartInPlace(low, frames, lowBins, levels.valleySec, levels.valleyQ, kickBins);
  const bandP = new Float64Array(bands);
  for (let m = 0; m < frames; m++) {
    bandP.fill(0);
    for (let k = 1; k < lowBins; k++) if (bandOf[k] >= 0) bandP[bandOf[k]] += low[m * lowBins + k];
    for (let b = 0; b < bands; b++) specDb[b][m] = toDb(bandP[b]);
  }

  // --- channels (the names the garden reads) ---
  const out = [];
  const add = (stem, name, data) => out.push({ stem, name, data });
  // bass: spectrum bands on one shared dB range (36 dB below the 98th percentile), one-pole envelope
  const allSpec = new Float32Array(bands * frames);
  specDb.forEach((d, b) => allSpec.set(d, b * frames));
  const ceil = percentile(allSpec.filter((v) => v > -100), levels.specCeil);
  const span = levels.specSpan;
  specDb.forEach((d, b) => {
    const mapped = Float32Array.from(d, (v) => Math.min(1, Math.max(0, (v - (ceil - span)) / span)));
    add('bass', `spec_${b}`, onePole(mapped, 0.015, 0.15));
  });
  const bassLevel = dbMapAuto(bassDb);
  add('bass', 'level', bassLevel);
  add('bass', 'env_fast', onePole(bassLevel, 0.01, 0.08));
  add('bass', 'env_slow', onePole(bassLevel, 0.15, 0.6));
  // drums: the onset novelty of the whole band as the "drum" level (HUD only)
  const allNorm = percentile(fAll.filter((v) => v > 0), 0.95) || 1;
  const drumLevel = Float32Array.from(fAll, (v) => Math.min(1, v / allNorm));
  add('drums', 'level', drumLevel);
  add('drums', 'env_fast', onePole(drumLevel, 0.005, 0.06));
  // vocals: mid-band level, octave bands for the ring's contour, f0 held while unsure
  const vLevel = dbMapAuto(midDb);
  add('vocals', 'level', vLevel);
  add('vocals', 'env_fast', onePole(vLevel, 0.01, 0.1));
  const pitch = new Float32Array(frames);
  let held = 60;
  for (let m = 0; m < frames; m++) {
    if (conf[m] > 0.3 && vLevel[m] > 0.2) held = midiOf(f0[m]);
    pitch[m] = held;
  }
  add('vocals', 'pitch_midi', pitch);
  add('vocals', 'pitch_conf', conf);
  octDb.forEach((d, i) => add('vocals', `as_a${i + 1}`, dbMapAuto(d)));

  // piano: chroma by register -> sector activation, onsets of it -> hammer pulses, tonal direction
  const piano = pianoFromChroma(chroma, frames, levels.pianoGain);
  const total = new Float32Array(frames);
  const pc = Array.from({ length: 12 }, () => new Float32Array(frames));
  for (let m = 0; m < frames; m++) {
    for (let r = 0; r < 3; r++) for (let p = 0; p < 12; p++) {
      pc[p][m] += chroma[r * 12 + p][m];
      total[m] += chroma[r * 12 + p][m];
    }
  }
  const activity = Float32Array.from(total, (v) => v);
  const actNorm = percentile(activity.filter((v) => v > 0), 0.95) || 1;
  for (let m = 0; m < frames; m++) activity[m] = Math.min(1, activity[m] / actNorm);
  const smooth = pc.map((c) => onePole(Float32Array.from(c, (v, m) => v / (total[m] || 1)), 0.5, 0.5));
  const re = new Float32Array(frames);
  const im = new Float32Array(frames);
  const mag = new Float32Array(frames);
  for (let m = 0; m < frames; m++) {
    for (let p = 0; p < 12; p++) {
      const a = (2 * Math.PI * FIFTHS[p]) / 12;
      re[m] += smooth[p][m] * Math.cos(a);
      im[m] += smooth[p][m] * Math.sin(a);
    }
    mag[m] = Math.hypot(re[m], im[m]) * activity[m];
  }
  add('piano', 'midi_tonal_re', re);
  add('piano', 'midi_tonal_im', im);
  add('piano', 'midi_tonal_mag', mag);
  add('piano', 'midi_register_all', activity);

  // --- events: drum onsets by band, beats ---
  const kick = pickOnsets(fKick, { ...onsets.kick, levelDb: kickDb });
  const snare = pickOnsets(fSnare, { ...onsets.snare, levelDb: snareDb });
  const hh = pickOnsets(fHh, { ...onsets.hh, levelDb: hhDb });
  // all drum events (HUD and sync box): kick = low, hi-hat = high, merged within 30 ms
  const drums = [];
  for (const [list, field] of [[kick, 'low'], [snare, 'snare'], [hh, 'high']]) {
    for (const e of list) {
      const near = drums.find((d) => Math.abs(d.t - e.t) < 0.03);
      const d = near ?? { t: e.t, strength: 0, low: 0, high: 0 };
      d[field] = e.strength;
      d.strength = Math.max(d.strength, e.strength);
      if (!near) drums.push(d);
    }
  }
  drums.sort((a, b) => a.t - b.t);
  const envNorm = Float32Array.from(fAll, (v) => v / allNorm);
  const tempo = estimateTempo(envNorm);
  const reliable = tempo.reliability > 0.1;
  let beats;
  let downbeats;
  if (reliable) {
    beats = trackBeats(envNorm, tempo.period);
    const phase = downbeatPhase(beats, pc, fKick, fSnare);
    downbeats = beats.filter((_, i) => i % 4 === phase);
  } else {
    // no clear pulse: a slow fixed grid (the record turns slowly)
    const dur = mono.length / SR;
    beats = Array.from({ length: Math.ceil(dur / (60 / 90)) + 1 }, (_, i) => +(i * (60 / 90)).toFixed(4));
    downbeats = beats.filter((_, i) => i % 4 === 0);
  }

  return {
    frames,
    channels: out,
    events: {
      onsets: { drums, 'drums/kick': kick, 'drums/snare': snare, 'drums/hh': hh },
      beats: { source: 'instant', bpm: +tempo.bpm.toFixed(1), reliable, beats, downbeats },
    },
    piano,
    ms: Date.now() - t0,
  };
}

// which of the four beat phases is the downbeat (4/4 assumed): harmony tends to change on it (cosine
// distance between the chroma of consecutive beats), the kick tends to be on it and the snare off it
function downbeatPhase(beats, pc, fKick, fSnare) {
  const frames = pc[0].length;
  const at = (t) => Math.min(frames - 1, Math.round(t * FRAME_RATE));
  const seg = beats.map((b, i) => {
    const v = new Float64Array(12);
    const end = at(beats[i + 1] ?? b + 0.5);
    for (let m = at(b); m < end; m++) for (let p = 0; p < 12; p++) v[p] += pc[p][m];
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  });
  const change = seg.map((v, i) => (i ? 1 - v.reduce((a, x, p) => a + x * seg[i - 1][p], 0) : 0));
  const kNorm = percentile(fKick, 0.95) || 1;
  const sNorm = percentile(fSnare, 0.95) || 1;
  const score = [0, 0, 0, 0];
  const count = [0, 0, 0, 0];
  beats.forEach((b, i) => {
    const m = at(b);
    score[i % 4] += change[i] + 0.3 * (fKick[m] / kNorm - fSnare[m] / sNorm);
    count[i % 4]++;
  });
  let best = 0;
  for (let ph = 1; ph < 4; ph++) if (score[ph] / count[ph] > score[best] / count[best]) best = ph;
  return best;
}

// piano rings from chroma: per ring, the pitch-class distribution sharpened (strongest class = the ring's
// activity) and smoothed like a struck note; rises of it are the hammer pulses (notes)
export function pianoFromChroma(chroma, frames, gain) {
  const act = new Float32Array(frames * 36);
  const notes = [];
  for (let r = 0; r < 3; r++) {
    const ringE = new Float32Array(frames);
    for (let p = 0; p < 12; p++) for (let m = 0; m < frames; m++) ringE[m] += chroma[r * 12 + p][m];
    const norm = percentile(ringE.filter((v) => v > 0), 0.95) || 1;
    const sharp = Array.from({ length: 12 }, () => new Float32Array(frames));
    for (let m = 0; m < frames; m++) {
      let mx = 0;
      for (let p = 0; p < 12; p++) mx = Math.max(mx, chroma[r * 12 + p][m]);
      const a = gain * Math.min(1, ringE[m] / norm);
      for (let p = 0; p < 12; p++) sharp[p][m] = mx > 0 ? a * (chroma[r * 12 + p][m] / mx) ** 2 : 0;
    }
    for (let p = 0; p < 12; p++) {
      const env = onePole(sharp[p], 0.01, 0.3);
      for (let m = 0; m < frames; m++) act[m * 36 + r * 12 + FIFTHS[p]] = env[m];
      let last = -Infinity;
      for (let m = 2; m < frames - 2; m++) {
        const rise = env[m] - env[m - 2];
        // thresholds scale with the gain: the same rises count whatever the brightness
        if (rise > 0.12 * gain && env[m] > 0.35 * gain && rise >= env[m + 1] - env[m - 1] && m / FRAME_RATE - last > 0.15) {
          notes.push({ start: +(m / FRAME_RATE).toFixed(4), velocity: Math.round(127 * Math.min(1, env[m + 2] / gain)), ring: r, fifths: FIFTHS[p] });
          last = m / FRAME_RATE;
        }
      }
    }
  }
  notes.sort((a, b) => a.start - b.start);
  return { act, notes };
}
