// Floating garden entry point (garden.html): spectrum mountain (bass), record
// base (beat), piano rings (particles, same as webgpu.html), 3D drum orbs,
// offset vocal ring. Same data, audio, HUD and controls as the other entries.

import './style.css';
import { StemPlayer } from './audio/StemPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { DrumOrbs, RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './garden/GardenGPU.js';
import { GARDEN, SummitBall, bandAt, columnHeight, orbPieces, recordFrame, vocalFrame } from './garden/gardenState.js';
import { DrumDotTrack } from './render/DrumDots.js';
import { computeFrame, computePiano } from './sim/frameState.js';
import { buildLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { Controls } from './ui/Controls.js';
import { Hud } from './ui/Hud.js';
import { ParticleSimGPU } from './webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from './webgpu/ParticleViewGPU.js';
import { SceneGPU } from './webgpu/SceneGPU.js';
import { applyFrameUniforms, createUniforms } from './webgpu/tslCommon.js';

const SONG = new URLSearchParams(location.search).get('song') ?? 'stop-this-flame';
const LAYERS = ['mountain', 'drums', 'piano', 'vocals', 'record', 'ball']; // keys 1..6
const SEEK_JUMP = 0.1;

function median(arr) {
  const s = Float32Array.from(arr).sort();
  return s[s.length >> 1];
}

async function main() {
  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const say = (msg) => (status.textContent = msg);
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser (use Chrome, Edge or Safari 26+)');

  say('loading config & features…');
  const config = await fetch(`config/${SONG}.json`).then((r) => r.json());
  const songBase = `songs/${SONG}`;
  const [sampler, events] = await Promise.all([
    FeatureSampler.load(`${songBase}/features`),
    fetch(`${songBase}/features/events.json`).then((r) => r.json()),
  ]);
  const params = { ...DEFAULT_PARAMS, ...GARDEN.piano };
  const pianoStem = config.stems.find((s) => s.id === 'piano');
  const piano = await PianoTrack.load(`${songBase}/features/piano_notes.json`, pianoStem.chroma.registersMidi);
  const drumTrack = new EventTrack(events.onsets.drums, { minStrength: params.drumMinStrength });
  const beats = new BeatGrid(events.beats.beats);
  const bassPitchMedian = median(sampler.channel('bass', 'pitch_midi'));
  const vocalPitchMedian = median(sampler.channel('vocals', 'pitch_midi'));
  const bands = config.stems.find((s) => s.id === 'bass').spectrum.bands;
  const levels = new Float32Array(bands);

  say('decoding audio…');
  const ctx = new AudioContext({ sampleRate: config.audio.sampleRate, latencyHint: 'interactive' });
  const stemIds = [...config.stems.map((s) => s.id), ...config.hiddenStems];
  const urls = Object.fromEntries(stemIds.map((id) => [id, `${songBase}/web/${id}.wav`]));
  const player = await StemPlayer.load(ctx, urls, { excerptStart: config.audio.excerpt.start });

  // --- scene ---
  say('starting WebGPU…');
  const scene = new SceneGPU(app, GARDEN.camera);
  await scene.init();
  const U = createUniforms(params);
  // only the piano disc is made of particles here
  const stems = config.stems.map((s) => (s.id === 'piano' ? s : { ...s, share: 0 }));
  const sim = new ParticleSimGPU(scene.renderer, buildLayout(stems, params.texSize), params, U, stems);
  const view = new ParticleViewGPU(sim, params);
  sim.setEnabled('piano', true);
  scene.scene.add(view.sprites);
  const updateSize = () => (sim.view.sizeK.value = scene.pointSizeK(params.pointSize));
  updateSize();
  scene.onResize = updateSize;

  const mountain = new SpectrumMountain(bands);
  const record = new RecordBase();

  // summit ball: the ground under it is the highest of the central columns
  const summitCols = mountain.cols.filter((c) => Math.hypot(c.x, c.z) <= GARDEN.ball.footprint);
  const bandLv = new Float32Array(bands);
  const summitHeight = (t) => {
    let h = 0;
    for (const c of summitCols) {
      const i = Math.min(bands - 2, Math.floor(c.band));
      bandLv[i] = sampler.sample('bass', `spec_${i}`, t);
      bandLv[i + 1] = sampler.sample('bass', `spec_${i + 1}`, t);
      h = Math.max(h, columnHeight(c, bandAt(bandLv, c.band)));
    }
    return h;
  };
  const ball = new SummitBall(summitHeight);
  const ballView = new SummitBallView();
  const vocal = new VocalRing();
  const pieces = orbPieces(params.drumDots);
  const pieceOnsets = Object.fromEntries(Object.keys(pieces).map((name) => [name, events.onsets[`drums/${name}`] ?? []]));
  const orbs = new DrumOrbs(new DrumDotTrack(pieceOnsets, pieces, params.drumDots), params.drumDots);
  scene.scene.add(mountain.mesh, record.mesh, vocal.mesh, orbs.mesh, ballView.mesh);

  const objects = { mountain: mountain.mesh, drums: orbs.mesh, piano: view.sprites, vocals: vocal.mesh, record: record.mesh, ball: ballView.mesh };
  const hud = new Hud(app, { sampler, drumTrack });
  const controls = new Controls(app, player, {
    onToggleHud: () => hud.toggle(),
    onResetView: () => scene.resetView(),
    onToggleLayer: (i) => {
      const o = objects[LAYERS[i]];
      if (o) o.visible = !o.visible;
    },
  });

  let lastT = player.time();
  let needsReset = true;
  player.on((type) => {
    if (type === 'seek') needsReset = true;
  });

  function applyFrame(t) {
    const f = computeFrame(t, { sampler, beats, drumTrack, params, bassPitchMedian });
    const pf = computePiano(t, { sampler, piano, params });
    applyFrameUniforms(U, f, pf);
    sim.view.pianoAct.array.splice(0, 36, ...pf.act);
    sim.view.pianoLevel.value = pf.level;
    for (let k = 0; k < bands; k++) levels[k] = sampler.sample('bass', `spec_${k}`, t);
    mountain.update(levels);
    record.update(recordFrame(beats.beatPos(t)), sampler.sample('bass', 'env_slow', t));
    vocal.update(vocalFrame(t, sampler, vocalPitchMedian));
    f.piano = pf;
    return f;
  }

  function frame() {
    const t = player.time();
    const dt = t - lastT;
    const f = applyFrame(t);
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      ball.reset(t);
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
      ball.step(t);
    }
    ballView.update(t, ball);
    lastT = t;
    U.time.value = t;
    sim.updateRenderData();
    orbs.update(t);
    scene.render();
    controls.update();
    hud.draw({ t, state: player.playing ? 'playing' : 'paused', latency: player.latency, sync: f.sync, coreScale: f.coreScale, piano: f.piano });
  }

  // exposed for automated checks
  window.soundscape = {
    backend: 'webgpu-garden', scene, player, sampler, drumTrack, piano, sim, view, mountain, record, vocal, orbs, ball,
    drumDots: orbs,
    computeFrame: (t) => computeFrame(t, { sampler, beats, drumTrack, params, bassPitchMedian }),
  };

  say('');
  status.remove();
  scene.renderer.setAnimationLoop(frame);
}

main().catch((err) => {
  console.error(err);
  document.getElementById('status').textContent = `error: ${err.message}`;
});
