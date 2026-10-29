// WebGPU entry point (webgpu.html). Same data, audio, frameState, HUD and
// controls as the WebGL2 entry (main.js); only the renderer / simulation layer
// is the TSL port in src/webgpu/.

import './style.css';
import { StemPlayer } from './audio/StemPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { DrumDotTrack } from './render/DrumDots.js';
import { computeFrame, computePiano } from './sim/frameState.js';
import { buildLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { Controls } from './ui/Controls.js';
import { Hud } from './ui/Hud.js';
import { DrumDotsGPU } from './webgpu/DrumDotsGPU.js';
import { ParticleSimGPU } from './webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from './webgpu/ParticleViewGPU.js';
import { SceneGPU } from './webgpu/SceneGPU.js';
import { applyFrameUniforms, createUniforms } from './webgpu/tslCommon.js';

const SONG = new URLSearchParams(location.search).get('song') ?? 'stop-this-flame';
const ENABLED_STEMS = ['bass', 'drums', 'piano'];
const SEEK_JUMP = 0.1; // a forward step larger than this is treated as a seek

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
  const params = { ...DEFAULT_PARAMS };
  const pianoStem = config.stems.find((s) => s.id === 'piano');
  const piano = await PianoTrack.load(`${songBase}/features/piano_notes.json`, pianoStem.chroma.registersMidi);
  const drumTrack = new EventTrack(events.onsets.drums, { minStrength: params.drumMinStrength });
  const beats = new BeatGrid(events.beats.beats);
  const bassPitchMedian = median(sampler.channel('bass', 'pitch_midi'));

  say('decoding audio…');
  const ctx = new AudioContext({ sampleRate: config.audio.sampleRate, latencyHint: 'interactive' });
  const stemIds = [...config.stems.map((s) => s.id), ...config.hiddenStems];
  const urls = Object.fromEntries(stemIds.map((id) => [id, `${songBase}/web/${id}.wav`]));
  const player = await StemPlayer.load(ctx, urls, { excerptStart: config.audio.excerpt.start });

  // --- scene ---
  say('starting WebGPU…');
  const scene = new SceneGPU(app);
  await scene.init();
  const U = createUniforms(params);
  const sim = new ParticleSimGPU(scene.renderer, buildLayout(config.stems, params.texSize), params, U, config.stems);
  const view = new ParticleViewGPU(sim, params);
  ENABLED_STEMS.forEach((id) => sim.setEnabled(id, true));
  scene.scene.add(view.sprites);
  const updateSize = () => (sim.view.sizeK.value = scene.pointSizeK(params.pointSize));
  updateSize();
  scene.onResize = updateSize;

  const pieceOnsets = Object.fromEntries(
    Object.keys(params.drumDots.pieces).map((name) => [name, events.onsets[`drums/${name}`] ?? []]),
  );
  const drumDots = new DrumDotsGPU(new DrumDotTrack(pieceOnsets, params.drumDots.pieces, params.drumDots), params.drumDots);
  scene.scene.add(drumDots.mesh);

  const hud = new Hud(app, { sampler, drumTrack });
  const controls = new Controls(app, player, {
    onToggleHud: () => hud.toggle(),
    onResetView: () => scene.resetView(),
    onToggleLayer: (i) => {
      const id = ENABLED_STEMS[i];
      if (id === 'drums') drumDots.visible = !drumDots.visible;
      else if (id) sim.setEnabled(id, !sim.isEnabled(id));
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
    sim.view.coreLevel.value = f.coreLevel;
    sim.view.coreEnv.value = f.coreEnv;
    sim.view.coreHue.value = f.coreHue;
    sim.view.pianoAct.array.splice(0, 36, ...pf.act);
    sim.view.pianoLevel.value = pf.level;
    f.piano = pf;
    return f;
  }

  function frame() {
    const t = player.time();
    const dt = t - lastT;
    const f = applyFrame(t); // events up to t; the sim steps time over (lastT, t]
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
    }
    lastT = t;
    U.time.value = t;
    sim.updateRenderData();
    drumDots.update(t);
    scene.render();
    controls.update();
    hud.draw({ t, state: player.playing ? 'playing' : 'paused', latency: player.latency, sync: f.sync, coreScale: f.coreScale, piano: f.piano });
  }

  // exposed for automated checks
  window.soundscape = {
    backend: 'webgpu', scene, player, sampler, drumTrack, piano, sim, view, drumDots,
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
