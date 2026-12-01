// Instant layer on a real song: analysis time, and (when the song has an offline analysis) how its
// onsets and beats compare with the offline ones (DrumSep stems, beat_this).
//   node test/instant-eval.mjs <audio file> [events.json of the offline analysis]
// Audio is decoded with the system ffmpeg; nothing is written.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SR, analyse } from '../src/instant/analysis.js';

const [file, ref] = process.argv.slice(2);
const t0 = Date.now();
const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 });
const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const n = pcm.length / 2;
const left = new Float32Array(n);
const right = new Float32Array(n);
for (let i = 0; i < n; i++) {
  left[i] = pcm[2 * i];
  right[i] = pcm[2 * i + 1];
}
const decodeMs = Date.now() - t0;
const r = analyse(left, right);
console.log(`${file.split('/').pop()}: ${(n / SR).toFixed(1)} s audio, decode ${decodeMs} ms, analysis ${r.ms} ms`);
const ev = r.events;
console.log(`  tempo ${ev.beats.bpm} BPM (${ev.beats.reliable ? 'reliable' : 'unreliable'}), ${ev.beats.beats.length} beats; onsets kick ${ev.onsets['drums/kick'].length}, snare ${ev.onsets['drums/snare'].length}, hh ${ev.onsets['drums/hh'].length}; piano pulses ${r.piano.notes.length}`);

// greedy one-to-one matching within `tol` s: precision, recall, signed offsets (est - ref)
function match(est, refs, tol) {
  const used = new Set();
  const off = [];
  for (const e of est) {
    let best = -1;
    for (let j = 0; j < refs.length; j++) {
      if (used.has(j) || Math.abs(refs[j] - e) > tol) continue;
      if (best < 0 || Math.abs(refs[j] - e) < Math.abs(refs[best] - e)) best = j;
    }
    if (best >= 0) {
      used.add(best);
      off.push(e - refs[best]);
    }
  }
  const s = off.slice().sort((a, b) => a - b);
  const q = (p) => (s.length ? s[Math.floor(p * (s.length - 1))] : NaN);
  const absS = off.map(Math.abs).sort((a, b) => a - b);
  return { p: off.length / (est.length || 1), r: off.length / (refs.length || 1), median: q(0.5), p90abs: absS.length ? absS[Math.floor(0.9 * (absS.length - 1))] : NaN };
}
const fmt = (m) => `precision ${(100 * m.p).toFixed(0)}%  recall ${(100 * m.r).toFixed(0)}%  median offset ${(1000 * m.median).toFixed(0)} ms  90% within ${(1000 * m.p90abs).toFixed(0)} ms`;

if (ref) {
  const off = JSON.parse(readFileSync(ref, 'utf8'));
  const times = (k, min = 0) => (off.onsets[k] ?? []).filter((e) => e.strength >= min).map((e) => e.t);
  // reference thresholds = the garden's (only those hits become beams)
  for (const [piece, min] of [['kick', 0.3], ['snare', 0.3], ['hh', 0.3]]) {
    const est = ev.onsets[`drums/${piece}`].filter((e) => e.strength >= min).map((e) => e.t);
    console.log(`  ${piece.padEnd(5)} vs offline (+-50 ms): ${fmt(match(est, times(`drums/${piece}`, min), 0.05))}`);
  }
  const refBeats = off.beats.beats;
  const ibi = refBeats.slice(1).map((b, i) => b - refBeats[i]).sort((a, b) => a - b)[Math.floor(refBeats.length / 2)];
  console.log(`  tempo: offline ${(60 / ibi).toFixed(1)} BPM`);
  console.log(`  beats vs offline (+-70 ms): ${fmt(match(ev.beats.beats, refBeats, 0.07))}`);
  console.log(`  downbeats vs offline (+-70 ms): ${fmt(match(ev.beats.downbeats, off.beats.downbeats, 0.07))}`);
}
