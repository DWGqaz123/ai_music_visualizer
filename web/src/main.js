import * as THREE from 'three';
import './style.css';
import { StemPlayer } from './audio/StemPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { DrumDots, DrumDotTrack } from './render/DrumDots.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { Scene } from './render/Scene.js';
import { ParticleView } from './render/ParticleView.js';
import { computeFrame, computePiano } from './sim/frameState.js';
import { buildLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { ParticleSim } from './sim/ParticleSim.js';
import { Controls } from './ui/Controls.js';
import { Hud } from './ui/Hud.js';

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
  const scene = new Scene(app);
  const layout = buildLayout(config.stems, params.texSize);
  const shared = {
    uTime: { value: 0 },
    uEvT: { value: new Array(8).fill(-1e4) },
    uEvLow: { value: new Array(8).fill(0) },
    uAttack: { value: params.drumAttack },
    uTau: { value: params.drumTau },
    uCoreRadius: { value: params.coreRadius },
    uCoreScale: { value: 1 },
    uFlowAmp: { value: params.flowAmp },
    uFlowFreq: { value: params.flowFreq },
    uFlowSpeed: { value: params.flowSpeed },
    uCoreLift: { value: 0 },
    uDiscRadii: { value: params.discRadii },
    uDiscWidth: { value: params.discWidth },
    uDiscThickness: { value: params.discThickness },
    uDiscTilt: { value: params.discTilt },
    uDiscSpin: { value: params.discSpin },
    uSectorOffset: { value: 0 },
    uTonalAngle: { value: 0 },
    uTonalMag: { value: 0 },
    uPointerLift: { value: params.pointerLift },
    uPointerWidth: { value: params.pointerWidth },
    uNoteT: { value: new Array(params.maxNotes).fill(-1e4) },
    uNoteVel: { value: new Array(params.maxNotes).fill(0) },
    uNoteSector: { value: new Array(params.maxNotes).fill(0) },
    uNoteRing: { value: new Array(params.maxNotes).fill(0) },
    uPianoAttack: { value: params.pianoAttack },
    uPianoTau: { value: params.pianoTau },
    uHammerWidth: { value: params.hammerWidth },
  };
  const sim = new ParticleSim(scene.renderer, layout, params, shared);
  const view = new ParticleView(sim, config.stems, params, shared);
  ENABLED_STEMS.forEach((id) => view.setEnabled(id, true));
  scene.scene.add(view.points);

  // drum layer: dots per drum-piece onset (events.onsets["drums/kick"], ...)
  const pieceOnsets = Object.fromEntries(
    Object.keys(params.drumDots.pieces).map((name) => [name, events.onsets[`drums/${name}`] ?? []]),
  );
  const drumDots = new DrumDots(new DrumDotTrack(pieceOnsets, params.drumDots.pieces, params.drumDots), params.drumDots);
  scene.scene.add(drumDots.points);

  const hud = new Hud(app, { sampler, drumTrack });
  const controls = new Controls(app, player, {
    onToggleHud: () => hud.toggle(),
    onResetView: () => scene.resetView(),
    onToggleLayer: (i) => {
      const id = ENABLED_STEMS[i];
      if (id === 'drums') drumDots.points.visible = !drumDots.points.visible;
      else if (id) view.setEnabled(id, !view.isEnabled(id));
    },
  });

  let lastT = player.time();
  let needsReset = true;
  player.on((type) => {
    if (type === 'seek') needsReset = true;
  });

  function applyFrame(t) {
    const f = computeFrame(t, { sampler, beats, drumTrack, params, bassPitchMedian });
    shared.uCoreScale.value = f.coreScale;
    shared.uFlowAmp.value = f.flowAmp;
    shared.uCoreLift.value = f.coreLift;
    for (let i = 0; i < 8; i++) {
      shared.uEvT.value[i] = f.events.t[i];
      shared.uEvLow.value[i] = f.events.low[i];
    }
    view.uniforms.uCoreLevel.value = f.coreLevel;
    view.uniforms.uCoreEnv.value = f.coreEnv;
    view.uniforms.uCoreHue.value = f.coreHue;

    const pf = computePiano(t, { sampler, piano, params });
    shared.uSectorOffset.value = pf.sectorOffset;
    shared.uTonalAngle.value = pf.tonalAngle;
    shared.uTonalMag.value = pf.tonalMag;
    for (let i = 0; i < params.maxNotes; i++) {
      shared.uNoteT.value[i] = pf.notes.t[i];
      shared.uNoteVel.value[i] = pf.notes.vel[i];
      shared.uNoteSector.value[i] = pf.notes.sector[i];
      shared.uNoteRing.value[i] = pf.notes.ring[i];
    }
    view.uniforms.uPianoAct.value.set(pf.act);
    view.uniforms.uPianoLevel.value = pf.level;
    f.piano = pf;
    return f;
  }

  function frame() {
    const t = player.time();
    const dt = t - lastT;
    const f = applyFrame(t); // events up to t; the sim steps uTime over (lastT, t]
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
    }
    lastT = t;
    shared.uTime.value = t;
    view.uniforms.tOffset.value = sim.offsetTexture;
    drumDots.update(t);
    scene.render();
    controls.update();
    hud.draw({ t, state: player.playing ? 'playing' : 'paused', latency: player.latency, sync: f.sync, coreScale: f.coreScale, piano: f.piano });
    requestAnimationFrame(frame);
  }

  // exposed for automated checks
  window.soundscape = { backend: 'webgl2', scene, player, sampler, drumTrack, piano, sim, view, drumDots, computeFrame: (t) => computeFrame(t, { sampler, beats, drumTrack, params, bassPitchMedian }) };

  say('');
  status.remove();
  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
  document.getElementById('status').textContent = `error: ${err.message}`;
});
