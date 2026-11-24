// Prototype page of the sax / brass / strings elements, next to the garden's own objects (dev server only,
// not in the build): /wind-lab.html?clip=<name>&t=<s>. Data: analysis/experiments/wind/lab_features.py.
import * as THREE from 'three/webgpu';
import { GARDEN, recordFrame } from './garden/gardenState.js';
import { RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './garden/GardenGPU.js';
import { SaxHorn } from './garden/SaxHorn.js';
import { BrassCrown, StringVeil } from './garden/WindVoices.js';
import { sectorOffset } from './sim/frameState.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { SceneGPU } from './webgpu/SceneGPU.js';

const CLIPS = { 'sax-careless': ['萨克斯 · Careless Whisper', ['mix', 'sax']], 'sax-two-of-us': ['萨克斯 · Just the Two of Us', ['mix', 'sax']], 'orch-love-never': ['铜管 + 弦乐 · Love Never Felt So Good', ['mix', 'brass', 'strings']] };
const NAMES = { mix: '原曲', sax: '只听萨克斯', brass: '只听铜管', strings: '只听弦乐' };
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);

const scene = new SceneGPU($('app'), GARDEN.camera);
await scene.init();
const mountain = new SpectrumMountain(24);
const record = new RecordBase();
const ball = new SummitBallView();
const vocal = new VocalRing();
const sax = new SaxHorn();
const brass = new BrassCrown(sectorOffset(DEFAULT_PARAMS.frontPitchClass));
const veil = new StringVeil();
scene.scene.add(mountain.mesh, record.mesh, ball.mesh, vocal.mesh, sax.mesh, brass.mesh, veil.mesh);

const audio = new Audio();
let data;
const read = (arr, t) => {
  const x = t * data.fps;
  if (!arr || x < 0 || x >= arr.length - 1) return 0;
  const i = Math.floor(x);
  return arr[i] + (arr[i + 1] - arr[i]) * (x - i);
};
const part = (k) => ({ at: (n, t) => read(data[k][n], Math.max(0, t)), median: data.saxMedian, chroma: (p, t) => read(data[k].chroma[p], t), band: (i, t) => read(data[k].bands[i], t), onsets: data[k].onsets ?? [] });

const load = (tag) => {
  const at = audio.currentTime;
  const on = !audio.paused;
  audio.src = `songs/_windlab/${$('clip').value}-${tag}.m4a`;
  audio.currentTime = at;
  if (on) audio.play();
};
async function choose(clip) {
  data = await (await fetch(`songs/_windlab/${clip}.json`)).json();
  $('audio').replaceChildren(...CLIPS[clip][1].map((x) => new Option(NAMES[x], x)));
  load('mix');
}
$('clip').replaceChildren(...Object.entries(CLIPS).map(([k, v]) => new Option(v[0], k)));
$('clip').value = q.get('clip') ?? 'sax-careless';
await choose($('clip').value);
audio.currentTime = +(q.get('t') ?? 0);
$('clip').onchange = () => choose($('clip').value);
$('audio').onchange = () => load($('audio').value);
$('play').onclick = () => (audio.paused ? audio.play() : audio.pause());
$('seek').oninput = () => (audio.currentTime = +$('seek').value);
let fixed = q.has('t') ? +q.get('t') : null; // a still for screenshots, until Play
audio.onplay = () => (fixed = null);
$('seek').addEventListener('input', () => (fixed = null));
window.lab = { at: (t) => (fixed = t), scene, sax, brass, veil, times: [] };

const levels = new Float32Array(24);
scene.renderer.setAnimationLoop(() => {
  const t0 = performance.now();
  const t = fixed ?? audio.currentTime;
  for (let k = 0; k < 24; k++) levels[k] = read(data.bass.spec[k], t);
  const f = mountain.update(levels);
  ball.update(t, { y: 0.135 + Math.max(...f.height.slice(0)), air: 0 });
  record.update(recordFrame(t * 1.8), read(data.bass.level, t));
  const v = read(data.vocals.level, t);
  vocal.update({ level: v, glowLevel: v, glowEnv: v, lift: 0, amps: [1, 2, 3, 4, 5, 6].map((k) => (v * 0.5) / k), phase: t * 0.25, spin: (t * 2 * Math.PI) / 90, tumble: (t * 2 * Math.PI) / 45 });
  vocal.setShow(Math.min(1, v * 8));
  for (const [k, o] of [['sax', sax], ['brass', brass], ['strings', veil]]) {
    o.mesh.visible = !!data[k];
    if (!data[k]) continue;
    if (k === 'sax') {
      const p = part(k);
      sax.update({ pitch: (x) => p.at('pitch', x), level: (x) => p.at('level', x), bright: (x) => p.at('bright', x), median: p.median }, t, true, 1);
    } else o.update(part(k), t);
  }
  scene.render();
  $('seek').value = t;
  $('time').textContent = t.toFixed(1);
  $('play').textContent = audio.paused ? '播放' : '暂停';
  window.lab.times.push(performance.now() - t0);
  if (window.lab.times.length > 200) window.lab.times.shift();
});
