// Floating garden entry point (garden.html): spectrum mountain (bass), record
// base (beat), piano rings (particles, same as webgpu.html), vocal ring above the record; the
// drums are beams of light falling round the record onto a plane just below it, with ripples. Same data, audio, HUD and controls as the other entries.

import * as THREE from 'three/webgpu';
import './style.css';
import { StemPlayer } from './audio/StemPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { BEAM_PIECES, Beams } from './garden/Beams.js';
import { RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './garden/GardenGPU.js';
import {
  BeamTrack, GARDEN, SummitBall, bandAt, barPos, cameraBob, columnHeight, recordFrame, vocalFrame,
} from './garden/gardenState.js';
import { computeFrame, computePiano } from './sim/frameState.js';
import { buildLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { Controls } from './ui/Controls.js';
import { Hud } from './ui/Hud.js';
import { TunePanel } from './ui/TunePanel.js';
import { ParticleSimGPU } from './webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from './webgpu/ParticleViewGPU.js';
import { SceneGPU } from './webgpu/SceneGPU.js';
import { applyFrameUniforms, createUniforms } from './webgpu/tslCommon.js';

const SONG = new URLSearchParams(location.search).get('song') ?? 'stop-this-flame';
const LAYERS = ['mountain', 'drums', 'piano', 'vocals', 'record', 'ball']; // keys 1..6
const SEEK_JUMP = 0.1;
const CAMERA_BOB = new URLSearchParams(location.search).get('cam') === 'bob'; // alternative camera: ?cam=bob
const PIECE_KEYS = { KeyZ: 'kick', KeyX: 'snare', KeyC: 'hh', KeyV: 'ride', KeyB: 'crash', KeyN: 'toms' }; // debug: one drum piece each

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
  // drum pieces: one onset track each (thresholds from the drum table); key 2 = all, Z..N = one piece
  const pieceTrack = (name) => new EventTrack(events.onsets[`drums/${name}`] ?? [], { minStrength: params.drumDots.pieces[name].minStrength });
  const downbeats = events.beats.downbeats;
  const kicks = pieceTrack('kick');
  const beamTrack = new BeamTrack(Object.fromEntries(BEAM_PIECES.map((p) => [p, p === 'kick' ? kicks : pieceTrack(p)])));
  const drumOn = { all: true, kick: true, snare: true, hh: true, ride: true, crash: true, toms: true };
  const on = (piece) => drumOn.all && drumOn[piece];
  const ball = new SummitBall(summitHeight, GARDEN.ball, { kicks });
  const ballView = new SummitBallView();
  const vocal = new VocalRing();
  const beams = new Beams();
  // the pitch world above the record and the drum beams round and below it
  const world = new THREE.Group();
  world.add(mountain.mesh, record.mesh, vocal.mesh, ballView.mesh, view.sprites, beams.root);
  scene.scene.add(world);
  const syncDrums = () => {
    beams.root.visible = drumOn.all;
    ball.kicks = on('kick') ? kicks : null;
  };
  window.addEventListener('keydown', (e) => {
    const p = PIECE_KEYS[e.code];
    if (!p) return;
    drumOn[p] = !drumOn[p];
    syncDrums();
    console.log(`drum ${p}: ${drumOn[p] ? 'on' : 'off'}`);
  });

  const objects = { mountain: mountain.mesh, piano: view.sprites, vocals: vocal.mesh, record: record.mesh, ball: ballView.mesh };
  const hud = new Hud(app, { sampler, drumTrack });
  const controls = new Controls(app, player, {
    onToggleHud: () => hud.toggle(),
    onResetView: () => scene.resetView(),
    onToggleLayer: (i) => {
      if (LAYERS[i] === 'drums') {
        drumOn.all = !drumOn.all;
        syncDrums();
        return;
      }
      const o = objects[LAYERS[i]];
      if (o) o.visible = !o.visible;
    },
  });

  // brightness tuning (T): the whole image, each element, each drum piece (default: its density factor)
  const PIECE_LABEL = { kick: 'kick 红', snare: 'snare 黄', toms: 'toms 绿', hh: 'hh 青', ride: 'ride 紫', crash: 'crash 粉' };
  const layer = (key, label, u, base = 1) => ({ key, label, min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (u.value = base * v) });
  new TunePanel(app, {
    title: '亮度调节',
    storageKey: `garden-tune:${SONG}`,
    sliders: [
      { section: '整体' },
      layer('exposure', '整体亮度', scene.exposure),
      { key: 'bloom', label: '泛光 bloom', min: 0, max: 4, step: 0.05, value: 2.1, onInput: (v) => (scene.bloom.strength.value = v) },
      { section: '各元素' },
      layer('mountain', '贝斯山峰', mountain.gain),
      layer('piano', '钢琴粒子', view.exposure, params.exposure),
      layer('vocals', '人声圆环', vocal.gain),
      layer('record', '唱片底座', record.gain),
      layer('ball', '小球', ballView.gain),
      layer('gain', '鼓光柱', beams.gain, GARDEN.drums.beams.gain),
      { section: '鼓件（默认按鼓点密度自动）' },
      ...BEAM_PIECES.map((p) => ({ key: p, label: PIECE_LABEL[p], min: 0, max: 1.5, step: 0.01, value: 1, auto: beamTrack.autoDim[p], onInput: (v) => beamTrack.setDim(p, v) })),
    ],
  });

  let bob = { cam: 0, target: 0 };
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
    // drums: beams falling onto the plane below the record, ripples where they land
    beams.update(beamTrack, t, on, scene.controls.getAzimuthalAngle());
    record.update(recordFrame(beats.beatPos(t), GARDEN.record, barPos(downbeats, t)), sampler.sample('bass', 'env_slow', t));
    if (CAMERA_BOB) {
      // alternative camera: height drifts between the garden and the drums, locked to the beat
      const b = cameraBob(beats.beatPos(t));
      scene.camera.position.y += b.cam - bob.cam;
      scene.controls.target.y += b.target - bob.target;
      bob = b;
    }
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
    scene.render();
    controls.update();
    hud.draw({ t, state: player.playing ? 'playing' : 'paused', latency: player.latency, sync: f.sync, coreScale: f.coreScale, piano: f.piano });
  }

  // exposed for automated checks
  window.soundscape = {
    backend: 'webgpu-garden', scene, player, sampler, drumTrack, piano, sim, view, mountain, record, vocal, ball, beams, beamTrack, drumOn, world,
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
