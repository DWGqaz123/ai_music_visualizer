import * as THREE from 'three/webgpu';
import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { EventTrack } from '../data/EventTrack.js';
import { lineOwners } from '../lyrics/wall.js';
import { computePiano } from '../sim/frameState.js';
import { buildRingLayout } from '../sim/layout.js';
import { ParticleSimGPU } from '../webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from '../webgpu/ParticleViewGPU.js';
import { SceneGPU } from '../webgpu/SceneGPU.js';
import { applyPianoUniforms, createUniforms } from '../webgpu/tslCommon.js';
import { Beams } from './Beams.js';
import { FallStreaks, RecordBase, SpectrumMountain, SummitBallView, VocalRing } from './GardenGPU.js';
import { GuitarRing } from './GuitarRing.js';
import { SaxHorn } from './SaxHorn.js';
import { LyricWall } from './LyricWall.js';
import { BEAM_PIECES, GARDEN, PRESENCE, Presence, barPos, recordFrame, vocal2Params, vocalFrame } from './gardenState.js';
import { SAX } from './saxState.js';
import { STRINGS, guitarFrame } from './guitarState.js';
import { gardenParams } from './params.js';
import { perceive } from './perceive.js';

// The scene and GPU simulation are reused across songs.
export async function createGarden(app, strings) {
  const scene = new SceneGPU(app, GARDEN.camera);
  await scene.init();
  const U = createUniforms(gardenParams);
  const mountain = new SpectrumMountain(BASS_SPECTRUM.bands);
  const record = new RecordBase();
  const ballView = new SummitBallView();
  const vocal = new VocalRing();
  // the second singer of a duet
  const vocal2Param = vocal2Params();
  const vocal2 = new VocalRing(vocal2Param);
  vocal2.setShow(0);
  const guitarRing = new GuitarRing(STRINGS, STRINGS.radii[strings] ?? STRINGS.radii.wide);
  const saxHorn = new SaxHorn();
  const beams = new Beams();
  const lyricWall = new LyricWall(GARDEN.camera);
  lyricWall.colors = { vocals: GARDEN.vocal.color, vocals2: vocal2Param.color };
  let lyricOwnersOf = null; // the duet the lines' singers were found for
  const streaks = new FallStreaks();
  const levels = new Float32Array(BASS_SPECTRUM.bands);
  // shown while their stem sounds (gardenState.js Presence); the summit ball and the record always
  const presence = { bass: new Presence(), piano: new Presence(), vocals: new Presence(), vocals2: new Presence(), guitar: new Presence(),
    // (the horn stays until its last notes have trailed away)
    saxophone: new Presence({ ...PRESENCE, hold: PRESENCE.hold + SAX.memory }) };

  // the piano rings are the only particles; the simulation is the same for every song (no rebuild, no
  // shader compile on a song change)
  const sim = new ParticleSimGPU(scene.renderer, buildRingLayout(gardenParams.texSize), gardenParams, U);
  const view = new ParticleViewGPU(sim, gardenParams);
  const updateSize = () => (sim.view.sizeK.value = scene.pointSizeK(gardenParams.pointSize));
  updateSize();
  scene.onResize = updateSize;

  // the pitch world above the record and the drum beams round and below it; streaks outside it
  const world = new THREE.Group();
  world.add(mountain.mesh, record.mesh, vocal.mesh, vocal2.mesh, ballView.mesh, view.sprites, beams.root, guitarRing.mesh, saxHorn.mesh);
  scene.scene.add(world, streaks.mesh, lyricWall.mesh);

  function setColours(c) {
    mountain.setColour(c.mountain);
    ballView.colour.value.fromArray(c.ball);
    sim.view.pianoColor.value.fromArray(c.piano);
    vocal.colour.value.fromArray(c.vocals);
    vocal2.colour.value.fromArray(c.vocals2);
    guitarRing.colour.value.fromArray(c.guitar);
    saxHorn.colour.value.fromArray(c.saxophone);
    for (const p of BEAM_PIECES) beams.setColour(p, c[p]);
    scene.setBackground(c.background);
    record.colour.value.fromArray(c.record);
    lyricWall.colour.value.fromArray(c.lyrics);
    lyricWall.colors = { vocals: c.vocals, vocals2: c.vocals2 }; // (a duet's line glows in its singer's colour)
  }

  const colourValues = () => ({
    mountain: mountain.color.toArray(), ball: ballView.colour.value.toArray(), piano: sim.view.pianoColor.value.toArray(),
    vocals: vocal.colour.value.toArray(), vocals2: vocal2.colour.value.toArray(), guitar: guitarRing.colour.value.toArray(), saxophone: saxHorn.colour.value.toArray(),
    ...Object.fromEntries(BEAM_PIECES.map((p) => [p, beams.pieces.find((x) => x.piece === p).colour.value.toArray()])),
    background: scene.renderer.getClearColor(new THREE.Color()).toArray(), record: record.colour.value.toArray(), lyrics: lyricWall.colour.value.toArray(),
  });

  let drumsShown = true;
  let guitarShown = true;
  let saxShown = true;
  const objects = { mountain: mountain.mesh, piano: view.sprites, vocals: vocal.mesh, record: record.mesh, ball: ballView.mesh };

  function syncDrums(song) {
    beams.root.visible = drumsShown;
    song.ball.kicks = drumsShown && song.player.audible('drums') ? song.kicks : null;
  }

  function toggleLayer(layer, song) {
    if (layer === 'drums') {
      drumsShown = !drumsShown;
      syncDrums(song);
    } else if (layer === 'guitar') {
      guitarShown = !guitarShown;
    } else if (layer === 'saxophone') {
      saxShown = !saxShown;
    } else if (objects[layer]) {
      const object = objects[layer];
      object.visible = !object.visible;
      if (layer === 'vocals') vocal2.mesh.visible = object.visible;
    }
  }

  let activeSong;
  const heard = (stem) => activeSong.player.audible(stem);
  const shown = {
    sample: (stem, name, t) => (heard(stem) ? activeSong.sampler.sample(stem, name, t) : 0),
  };
  const noNotes = new Float32Array(36);
  const noOnsets = new EventTrack([]);
  const guitarOut = guitarFrame(0, { sampler: { sample: () => 0 }, onsets: noOnsets });
  let lastFrameAt = null;
  const silentPiano = { recent: () => [], activation: () => noNotes };

  function update(song, t, { curve, falling }) {
    activeSong = song;
    // the brightness curve: every audio value that drives a brightness goes through it (the state functions)
    if (song.beamTrack.gamma !== curve) song.beamTrack.setCurve(curve);
    lyricWall.curve = curve;
    sim.view.curve.value = curve;
    const pf = computePiano(t, { sampler: shown, piano: heard('piano') ? song.piano : silentPiano, params: gardenParams, gamma: curve });
    applyPianoUniforms(U, pf);
    sim.view.pianoAct.array.splice(0, 36, ...pf.act);
    sim.view.pianoLevel.value = pf.glowLevel;
    for (let k = 0; k < BASS_SPECTRUM.bands; k++) levels[k] = shown.sample('bass', `spec_${k}`, t);
    mountain.update(levels, curve);
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, now - (lastFrameAt ?? now));
    // each element only while its stem sounds (Presence): silent or muted, it is not seen
    mountain.setShow(presence.bass.update(shown.sample('bass', 'level', t), t, dt));
    view.show.value = presence.piano.update(pf.level, t, dt);
    view.material.visible = view.show.value > 0.001;
    // drums: beams falling onto the plane below the record, ripples where they land
    beams.update(song.beamTrack, t, heard('drums'), scene.controls.getAzimuthalAngle());
    record.update(recordFrame(song.beats.beatPos(t), GARDEN.record, barPos(song.downbeats, t)), perceive(shown.sample('bass', 'env_slow', t), curve));
    const vf = vocalFrame(t, shown, song.vocalPitchMedian, GARDEN.vocal, 'vocals', curve);
    vocal.update(vf);
    vocal.setShow(presence.vocals.update(vf.level, t, dt));
    // the second singer (a duet): its own stem, the same reference pitch; only in a duet
    const vf2 = song.duet ? vocalFrame(t, shown, song.vocalPitchMedian, vocal2Param, 'vocals2', curve) : null;
    if (vf2) vocal2.update(vf2);
    vocal2.setShow(presence.vocals2.update(vf2 ? vf2.level : 0, t, dt));
    // guitar strings: features read 0 and no plucks while the guitar is not heard
    const g = song.guitar;
    const gf = g ? guitarFrame(t, { sampler: shown, onsets: heard('guitar') ? g.onsets : noOnsets, lead: g.lead, bounds: g.bounds }, STRINGS, guitarOut, curve) : null;
    presence.guitar.update(gf ? Math.max(...gf.level) : 0, t, dt);
    guitarRing.update(gf, pf.sectorOffset, t, !!g && guitarShown && presence.guitar.want, dt, curve);
    // the saxophone's horn: muted, the whole horn fades (its past notes were heard, so they are not read as 0)
    const sax = song.saxophone;
    presence.saxophone.update(sax ? sax.level(t) : 0, t, dt);
    saxHorn.update(sax, t, !!sax && saxShown && heard('saxophone') && presence.saxophone.want, dt, curve);
    // lyrics on the far wall, the word being sung driven by the voice (lineVoice: 0 while muted; a duet: each
    // line by its singer, found once per song); faded out while the island falls to the next song
    if (lyricWall.lyrics !== song.lyrics || lyricOwnersOf !== song.duet) {
      lyricWall.lyrics = song.lyrics;
      lyricOwnersOf = song.duet;
      lyricWall.owners = song.lyrics && song.duet ? lineOwners(song.lyrics.lines, (stem, x) => song.sampler.sample(stem, 'level', x)) : null;
    }
    lyricWall.update(t, { camera: scene.camera, target: scene.controls.target, want: !falling, now, voice: { sample: (stem, name, x) => song.sampler.sample(stem, name, x), heard, duet: !!song.duet }, drums: { track: song.beamTrack, heard: heard('drums') } });
    lastFrameAt = now;
    return pf;
  }

  function render(t) {
    U.time.value = t;
    sim.updateRenderData();
    scene.render();
  }

  return { scene, sim, view, mountain, record, ballView, vocal, vocal2, beams, guitarRing, saxHorn, lyricWall, world, streaks, setColours, colourValues, syncDrums, toggleLayer, update, render };
}
