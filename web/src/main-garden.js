// Floating garden entry point (garden.html): spectrum mountain (bass), record
// base (beat), piano rings (particles, same as webgpu.html), vocal ring above the record; the
// drums are beams of light falling round the record onto a plane just below it, with ripples. Same data, audio, HUD and controls as the other entries.
//
// Songs change in the same page (no reload): the scene, renderer, materials and particle simulation
// are built once; everything that belongs to one song (data, player, ball physics, drum tracks) is
// made by loadSong() and let go with dispose(). The change itself is one continuous fall of the
// summit ball from the old island to the new one (garden/transition.js) while the next song loads.

import * as THREE from 'three/webgpu';
import './style.css';
import { SongPlayer } from './audio/SongPlayer.js';
import { BeatGrid } from './data/BeatGrid.js';
import { EventTrack } from './data/EventTrack.js';
import { FeatureSampler } from './data/FeatureSampler.js';
import { PianoTrack } from './data/PianoTrack.js';
import { BEAM_PIECES, Beams } from './garden/Beams.js';
import { FallStreaks, RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './garden/GardenGPU.js';
import {
  BeamTrack, GARDEN, SummitBall, bandAt, barPos, columnHeight, recordFrame, vocalFrame,
} from './garden/gardenState.js';
import { SongFall } from './garden/transition.js';
import { computePiano, drumSync } from './sim/frameState.js';
import { buildRingLayout } from './sim/layout.js';
import { DEFAULT_PARAMS } from './sim/params.js';
import { Controls } from './ui/Controls.js';
import { Hud } from './ui/Hud.js';
import { SongSwitcher } from './ui/SongSwitcher.js';
import { StemMixer } from './ui/StemMixer.js';
import { TunePanel } from './ui/TunePanel.js';
import { ParticleSimGPU } from './webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from './webgpu/ParticleViewGPU.js';
import { SceneGPU } from './webgpu/SceneGPU.js';
import { applyPianoUniforms, createUniforms } from './webgpu/tslCommon.js';

const DEFAULT_SONG = 'stop-this-flame';
const songFromUrl = () => new URLSearchParams(location.search).get('song') ?? DEFAULT_SONG;
const LAYERS = ['mountain', 'drums', 'piano', 'vocals', 'record', 'ball']; // keys 1..6
const SEEK_JUMP = 0.1;
const PIECE_LABEL = { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' };
// stem chips of the mute strip: name and the colour of the element that shows the stem
const STEM_UI = {
  bass: { label: 'Bass', color: '#ff6b29' },
  drums: { label: 'Drums', color: '#8cd9ff' },
  piano: { label: 'Piano', color: '#e6e6ff' },
  vocals: { label: 'Vocals', color: '#b894ff' },
  strings: { label: 'Strings', color: '#7fe0b0' },
  brass: { label: 'Brass', color: '#ffd25e' },
  other: { label: 'Other', color: '#9999e6' },
};
const MOUNTAIN_BANDS = 24; // bass spectrum bands (every song's config must match)
const params = { ...DEFAULT_PARAMS, ...GARDEN.piano };

function median(arr) {
  const s = Float32Array.from(arr).sort();
  return s[s.length >> 1];
}

// everything that belongs to one song; dispose() lets its audio go
async function loadSong(id, ctx, mountain) {
  const config = await fetch(`config/${id}.json`).then((r) => r.json());
  const base = `songs/${id}`;
  const [sampler, events] = await Promise.all([
    FeatureSampler.load(`${base}/features`),
    fetch(`${base}/features/events.json`).then((r) => r.json()),
  ]);
  const bands = config.stems.find((s) => s.id === 'bass').spectrum.bands;
  if (bands !== MOUNTAIN_BANDS) throw new Error(`${id}: ${bands} bass bands, the mountain has ${MOUNTAIN_BANDS}`);
  const pianoStem = config.stems.find((s) => s.id === 'piano');
  const piano = await PianoTrack.load(`${base}/features/piano_notes.json`, pianoStem.chroma.registersMidi);
  const player = await SongPlayer.load(ctx, `${base}/web`, { excerptStart: config.audio.excerpt.start });

  // summit ball: the ground under it is the highest of the central columns
  const summitCols = mountain.cols.filter((c) => Math.hypot(c.x, c.z) <= GARDEN.ball.footprint);
  const bandLv = new Float32Array(bands);
  // (bass not heard: the columns stand at their rest height, as the mountain shows them)
  const summitHeight = (t) => {
    const heard = player.audible('bass');
    let h = 0;
    for (const c of summitCols) {
      const i = Math.min(bands - 2, Math.floor(c.band));
      bandLv[i] = heard ? sampler.sample('bass', `spec_${i}`, t) : 0;
      bandLv[i + 1] = heard ? sampler.sample('bass', `spec_${i + 1}`, t) : 0;
      h = Math.max(h, columnHeight(c, bandAt(bandLv, c.band)));
    }
    return h;
  };
  // drum pieces: one onset track each (thresholds from the drum table)
  const pieceTrack = (name) => new EventTrack(events.onsets[`drums/${name}`] ?? [], { minStrength: params.drums[name].minStrength });
  const kicks = pieceTrack('kick');
  return {
    id,
    config,
    sampler,
    piano,
    player,
    kicks,
    drumTrack: new EventTrack(events.onsets.drums, { minStrength: params.drumMinStrength }),
    beats: new BeatGrid(events.beats.beats),
    downbeats: events.beats.downbeats,
    vocalPitchMedian: median(sampler.channel('vocals', 'pitch_midi')),
    beamTrack: new BeamTrack(Object.fromEntries(BEAM_PIECES.map((p) => [p, p === 'kick' ? kicks : pieceTrack(p)]))),
    ball: new SummitBall(summitHeight, GARDEN.ball, { kicks }),
    dispose: () => player.dispose(),
  };
}

async function main() {
  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const say = (msg) => (status.textContent = msg);
  const switcher = new SongSwitcher(document.body, songFromUrl(), { onSelect: (id) => switchTo(id) });
  status.style.zIndex = 25; // keep the loading message above the fade
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser (use Chrome, Edge or Safari 26+)');

  // --- scene (built once) ---
  say('starting WebGPU…');
  const scene = new SceneGPU(app, GARDEN.camera);
  await scene.init();
  const U = createUniforms(params);
  const mountain = new SpectrumMountain(MOUNTAIN_BANDS);
  const record = new RecordBase();
  const ballView = new SummitBallView();
  const vocal = new VocalRing();
  const beams = new Beams();
  const streaks = new FallStreaks();
  const levels = new Float32Array(MOUNTAIN_BANDS);

  say('loading song…');
  const ctx = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
  let S = await loadSong(songFromUrl(), ctx, mountain);

  // the piano rings are the only particles; the simulation is the same for every song (no rebuild, no
  // shader compile on a song change)
  const sim = new ParticleSimGPU(scene.renderer, buildRingLayout(params.texSize), params, U);
  const view = new ParticleViewGPU(sim, params);
  const updateSize = () => (sim.view.sizeK.value = scene.pointSizeK(params.pointSize));
  updateSize();
  scene.onResize = updateSize;

  // the pitch world above the record and the drum beams round and below it; streaks outside it
  const world = new THREE.Group();
  world.add(mountain.mesh, record.mesh, vocal.mesh, ballView.mesh, view.sprites, beams.root);
  scene.scene.add(world, streaks.mesh);

  // --- drums on / off (layer key 2) ---
  let drumsShown = true;
  const syncDrums = () => {
    beams.root.visible = drumsShown;
    S.ball.kicks = drumsShown && S.player.audible('drums') ? S.kicks : null; // hidden or muted drums do not throw the ball
  };

  // --- UI ---
  const objects = { mountain: mountain.mesh, piano: view.sprites, vocals: vocal.mesh, record: record.mesh, ball: ballView.mesh };
  const hud = new Hud(app, { sampler: S.sampler, drumTrack: S.drumTrack });
  const controls = new Controls(app, S.player, {
    onToggleHud: () => hud.toggle(),
    onResetView: () => scene.resetView(),
    onToggleLayer: (i) => {
      if (LAYERS[i] === 'drums') {
        drumsShown = !drumsShown;
        syncDrums();
        return;
      }
      const o = objects[LAYERS[i]];
      if (o) o.visible = !o.visible;
    },
  });
  const mixer = new StemMixer(app, STEM_UI);
  mixer.setPlayer(S.player);
  // a stem that is not heard (muted, or another one soloed) is shown as silent: its features read 0,
  // the piano plays no notes, the drums drop no beams. The elements keep their brightness and just
  // rest, as in a quiet passage of the song.
  const heard = (stem) => S.player.audible(stem);
  const shown = {
    sample: (stem, name, t) => (heard(stem) ? S.sampler.sample(stem, name, t) : 0),
    channel: (stem, name) => S.sampler.channel(stem, name),
  };
  const noNotes = new Float32Array(36);
  const silentPiano = { recent: () => [], activation: () => noNotes };
  // brightness tuning (T): the whole image, each element, each drum piece (default: its density factor);
  // remembered per song, so it is made again for each song
  let tune = null;
  const makeTune = () => {
    const open = tune?.open ?? false;
    tune?.dispose();
    const layer = (key, label, u, base = 1) => ({ key, label, min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (u.value = base * v) });
    tune = new TunePanel(app, {
      title: 'Brightness',
      storageKey: `garden-tune:${S.id}`,
      open,
      sliders: [
        { section: 'Overall' },
        layer('exposure', 'Exposure', scene.exposure),
        { key: 'bloom', label: 'Bloom', min: 0, max: 4, step: 0.05, value: 2.1, onInput: (v) => (scene.bloom.strength.value = v) },
        { section: 'Elements' },
        layer('mountain', 'Bass peaks', mountain.gain),
        layer('piano', 'Piano rings', view.exposure, params.exposure),
        layer('vocals', 'Vocal ring', vocal.gain),
        layer('record', 'Record', record.gain),
        layer('ball', 'Ball', ballView.gain),
        layer('gain', 'Drum beams', beams.gain, GARDEN.drums.beams.gain),
        { section: 'Drum pieces (auto: by hit density)' },
        ...BEAM_PIECES.map((p) => ({ key: p, label: PIECE_LABEL[p], min: 0, max: 1.5, step: 0.01, value: 1, auto: S.beamTrack.autoDim[p], onInput: (v) => S.beamTrack.setDim(p, v) })),
      ],
    });
  };
  makeTune();

  let lastT = S.player.time();
  let needsReset = true;
  const watchSeek = (player) => player.on((type) => {
    if (type === 'seek') needsReset = true;
    if (type === 'stems') syncDrums();
  });
  watchSeek(S.player);

  // --- song change: one continuous fall (transition.js) ---
  let fall = null; // { anim: SongFall, pending, camOffset, tx, tz, last, landedAt }
  const holdCamera = (hold) => {
    scene.controls.enabled = !hold;
    scene.controls.autoRotate = hold ? false : (GARDEN.camera.autoRotate ?? true);
  };
  function switchTo(id) {
    if (fall || id === S.id) return;
    const pending = { id, song: null, wasPlaying: S.player.playing };
    loadSong(id, ctx, mountain).then(
      (song) => (pending.song = song),
      (err) => {
        console.error(err);
        pending.song = S; // land back on the same song
      },
    );
    S.player.fadeTo(0, 0.7);
    const target = scene.controls.target;
    const camOffset = scene.camera.position.clone().sub(target);
    fall = {
      anim: new SongFall([0, ballView.mesh.position.y, 0], target.y),
      pending,
      camOffset,
      fwd: new THREE.Vector3(camOffset.x, 0, camOffset.z).normalize(), // towards the camera, level
      tx: target.x,
      tz: target.z,
      last: performance.now() / 1000,
      landedAt: null,
      spin0: ballView.ball.rotation.y, // the ball does not spin while falling
    };
    holdCamera(true);
    switcher.setBusy(true);
    mixer.setBusy(true);
  }
  window.addEventListener('popstate', () => switchTo(songFromUrl()));

  // the next song becomes current (the old island is out of view)
  function swapSong(next) {
    const old = S;
    old.player.pause();
    S = next;
    if (old !== next) old.dispose();
    else S.player.fadeTo(1, 0.3);
    hud.sampler = S.sampler;
    hud.drumTrack = S.drumTrack;
    controls.setPlayer(S.player);
    // halfway down: the song title and the stem chips turn to the new song (mutes / solo carry over,
    // the stems load during the rest of the fall); the address changes with the title
    mixer.setPlayer(S.player, { animate: true });
    mixer.setBusy(false);
    switcher.setCurrent(S.id, {
      animate: true,
      done: () => {
        if (songFromUrl() === S.id) return;
        const url = new URL(location.href);
        url.searchParams.set('song', S.id);
        history.pushState(null, '', url);
      },
    });
    watchSeek(S.player);
    syncDrums();
    makeTune();
    needsReset = true;
    lastT = S.player.time();
  }

  function stepFall(t) {
    const now = performance.now() / 1000;
    const dt = Math.min(now - fall.last, 1 / 30); // a stall slows the fall down instead of skipping it
    fall.last = now;
    const next = fall.pending.song;
    const p = fall.anim.step(dt, { ready: !!next, yLand: next ? next.ball.y : 0 });
    if (p.swap) swapSong(next);
    // forward (towards the camera) -> scene x / z
    const { fwd } = fall;
    world.position.set(fwd.x * p.worldF, p.worldY, fwd.z * p.worldF);
    const bf = p.ball[2] - p.worldF;
    ballView.mesh.position.set(fwd.x * bf, p.ball[1] - p.worldY, fwd.z * bf);
    if (fall.landedAt === null && !p.landed) ballView.ball.rotation.y = fall.spin0; // no spin until it lands
    ballView.air.value = p.air;
    const target = scene.controls.target.set(fall.tx + fwd.x * p.targetF, p.targetY, fall.tz + fwd.z * p.targetF);
    scene.camera.position.copy(target).addScaledVector(fall.camOffset, p.zoom);
    streaks.update(p.targetY, p.speed, p.streaks, target.x, target.z);
    if (p.landed) {
      fall.landedAt = fall.anim.tau;
      switcher.setBusy(false); // (another change waits until this one is done: switchTo checks `fall`)
      // spin again from the angle it fell with (the new song's time starts the spin)
      ballView.spinOffset = fall.spin0 - S.player.time() * GARDEN.ball.spin;
      ballView.ball.rotation.y = fall.spin0;
      if (fall.pending.wasPlaying) S.player.play();
    }
    if (fall.landedAt !== null) record.pulse.value = Math.max(record.pulse.value, Math.exp(-(fall.anim.tau - fall.landedAt) / 0.35));
    if (p.done) {
      // move the island (and the camera with it) back to the origin: nothing changes on screen
      const shift = world.position.clone();
      world.position.set(0, 0, 0);
      scene.camera.position.sub(shift);
      scene.controls.target.sub(shift);
      streaks.update(0, 0, 0);
      fall = null;
      holdCamera(false);
    }
  }

  // --- per frame ---
  function applyFrame(t) {
    const pf = computePiano(t, { sampler: shown, piano: heard('piano') ? S.piano : silentPiano, params });
    applyPianoUniforms(U, pf);
    sim.view.pianoAct.array.splice(0, 36, ...pf.act);
    sim.view.pianoLevel.value = pf.level;
    for (let k = 0; k < MOUNTAIN_BANDS; k++) levels[k] = shown.sample('bass', `spec_${k}`, t);
    mountain.update(levels);
    // drums: beams falling onto the plane below the record, ripples where they land
    beams.update(S.beamTrack, t, heard('drums'), scene.controls.getAzimuthalAngle());
    record.update(recordFrame(S.beats.beatPos(t), GARDEN.record, barPos(S.downbeats, t)), shown.sample('bass', 'env_slow', t));
    vocal.update(vocalFrame(t, shown, S.vocalPitchMedian));
    return pf;
  }

  function frame() {
    const t = S.player.time();
    const dt = t - lastT;
    const pf = applyFrame(t);
    if (needsReset || dt < 0 || dt > SEEK_JUMP) {
      sim.reset();
      S.ball.reset(t);
      needsReset = false;
    } else if (dt > 0) {
      sim.step(lastT, t);
      S.ball.step(t);
    }
    ballView.update(t, S.ball);
    if (fall) stepFall(t);
    lastT = t;
    U.time.value = t;
    sim.updateRenderData();
    scene.render();
    controls.update();
    hud.draw({ t, state: S.player.playing ? 'playing' : 'paused', latency: S.player.latency, sync: drumSync(t, S.drumTrack, params), piano: pf });
  }

  // exposed for automated checks (the song parts follow the current song)
  window.soundscape = {
    backend: 'webgpu-garden', scene, sim, view, mountain, record, vocal, beams, world, streaks, switchTo,
    get song() { return S; },
    get player() { return S.player; },
    get sampler() { return S.sampler; },
    get drumTrack() { return S.drumTrack; },
    get piano() { return S.piano; },
    get ball() { return S.ball; },
    get beamTrack() { return S.beamTrack; },
    get falling() { return !!fall; },
  };

  say('');
  status.remove();
  scene.renderer.setAnimationLoop(frame);
  switcher.reveal();
}

main().catch((err) => {
  console.error(err);
  document.getElementById('status').textContent = `error: ${err.message}`;
});
