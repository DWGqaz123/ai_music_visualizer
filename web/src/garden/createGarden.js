import * as THREE from 'three/webgpu';
import { resolve } from '../colours.js';
import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { lineOwners } from '../lyrics/wall.js';
import { computePiano } from '../sim/frameState.js';
import { buildRingLayout } from '../sim/layout.js';
import { ParticleSimGPU } from '../webgpu/ParticleSimGPU.js';
import { ParticleViewGPU } from '../webgpu/ParticleViewGPU.js';
import { SceneGPU } from '../webgpu/SceneGPU.js';
import { applyPianoUniforms, createUniforms } from '../webgpu/tslCommon.js';
import { FallStreaks, RecordBase, SpectrumMountain, SummitBallView } from './GardenGPU.js';
import { SaxHorn } from './SaxHorn.js';
import { LyricWall } from './LyricWall.js';
import { attachLayer } from './layerLayout.js';
import { BEAM_PIECES, GARDEN, PRESENCE, Presence, barPos, recordFrame } from './gardenState.js';
import { SAX } from './saxState.js';
import { STRINGS } from './guitarState.js';
import { gardenParams } from './params.js';
import { perceive } from './perceive.js';
import { expandDrives } from '../scene/drive.js';

// The scene and GPU simulation are reused across songs.
export async function createGarden(app, strings, file, params) {
  const definition = expandDrives(file); // music connections -> the properties they drive (scene/drive.js)
  let activeSong;
  const heard = (stem) => activeSong.player.audible(stem);
  const guitarRadii = Object.hasOwn(STRINGS.radii, strings) ? STRINGS.radii[strings] : null;
  const layers = (await import('./sceneLayers.js')).createSceneLayers(definition, { heard, params, guitarRadii });
  const { pieces, parts, colours: sceneColours } = layers;
  const stage = definition.stage;
  const camera = stage?.camera ? { ...GARDEN.camera, ...stage.camera } : GARDEN.camera;
  const scene = new SceneGPU(app, camera);
  await scene.init();
  const U = createUniforms(gardenParams);
  const mountain = new SpectrumMountain(BASS_SPECTRUM.bands);
  const record = new RecordBase();
  const ballView = new SummitBallView();
  const vocal = pieces.vocals[0]?.view;
  const vocal2 = pieces.vocals2[0]?.view;
  const guitarRing = pieces.guitar[0]?.view;
  const saxHorn = new SaxHorn();
  const beams = pieces.beams[0]?.view;
  const lyricWall = new LyricWall(camera);
  let lyricOwnersOf = null; // the duet the lines' singers were found for
  const streaks = new FallStreaks();
  const levels = new Float32Array(BASS_SPECTRUM.bands);
  // shown while their stem sounds (gardenState.js Presence); the summit ball and the record always
  const presence = { bass: new Presence(), piano: new Presence(),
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
  const syncLayouts = [];
  const attach = (object, layout, parent = world) => {
    const sync = attachLayer(parent, object, layout);
    if (sync) syncLayouts.push(sync);
  };
  const attachPart = (part, object, parent) => {
    if (parts.has(part)) attach(object, parts.get(part).layout, parent);
  };
  attachPart('mountain', mountain.mesh);
  attachPart('record', record.mesh);
  for (const layer of [...pieces.vocals, ...pieces.vocals2]) attach(layer.view.mesh, layer.layout);
  attachPart('ball', ballView.mesh);
  attachPart('piano', view.sprites);
  for (const layer of pieces.beams) attach(layer.view.root, layer.layout);
  for (const layer of pieces.guitar) attach(layer.view.mesh, layer.layout);
  for (const layer of pieces.reactive) attach(layer.view.mesh, layer.layout);
  attachPart('saxophone', saxHorn.mesh);
  scene.scene.add(world, streaks.mesh);
  attachPart('lyrics', lyricWall.mesh, scene.scene);

  const targets = { mountain: mountain.gain, ball: ballView.gain, record: record.gain, piano: view.exposure, saxophone: saxHorn.gain,
    lyrics: { get value() { return lyricWall.gain; }, set value(v) { lyricWall.gain = v; } } };
  const gainControls = { ...targets };
  const partGains = [];
  for (const [part, { gain }] of parts) if (gain) {
    const target = targets[part];
    gainControls[part] = { value: target.value };
    partGains.push({ target, gain, tune: gainControls[part] });
  }

  function setLayerColours(group, rgb, key) {
    const base = sceneColours[key];
    const usesDefault = base && rgb.every((v, i) => v === base[i]);
    for (const layer of group) layer.view.colour.value.fromArray(usesDefault && layer.color ? layer.color : rgb);
  }

  let colours = resolve({}, {}, sceneColours);
  function setColours(c) {
    colours = c;
    mountain.setColour(c.mountain);
    ballView.colour.value.fromArray(c.ball);
    sim.view.pianoColor.value.fromArray(c.piano);
    saxHorn.colour.value.fromArray(c.saxophone);
    setLayerColours(pieces.vocals, c.vocals, 'vocals');
    setLayerColours(pieces.vocals2, c.vocals2, 'vocals2');
    setLayerColours(pieces.guitar, c.guitar, 'guitar');
    for (const { view } of pieces.beams) for (const p of BEAM_PIECES) {
      const base = sceneColours[p];
      view.setColour(p, base && c[p].every((v, i) => v === base[i]) ? view.b.colours[p] : c[p]);
    }
    scene.setBackground(c.background);
    record.colour.value.fromArray(c.record);
    lyricWall.colour.value.fromArray(c.lyrics);
    lyricWall.colors = { vocals: c.vocals, vocals2: c.vocals2 }; // (a duet's line glows in its singer's colour)
  }

  const colourValues = () => ({
    mountain: mountain.color.toArray(), ball: ballView.colour.value.toArray(), piano: sim.view.pianoColor.value.toArray(),
    vocals: vocal?.colour.value.toArray() ?? [...colours.vocals],
    vocals2: vocal2?.colour.value.toArray() ?? [...colours.vocals2],
    guitar: guitarRing?.colour.value.toArray() ?? [...colours.guitar], saxophone: saxHorn.colour.value.toArray(),
    ...Object.fromEntries(BEAM_PIECES.map((p) => [p, [...(beams?.colours[p] ?? colours[p])]])),
    background: scene.renderer.getClearColor(new THREE.Color()).toArray(), record: record.colour.value.toArray(), lyrics: lyricWall.colour.value.toArray(),
  });

  let drumsShown = true;
  let vocalsShown = true;
  let guitarShown = true;
  let saxShown = true;
  const objects = { mountain: mountain.mesh, piano: view.sprites, record: record.mesh, ball: ballView.mesh };

  function syncDrums(song) {
    for (const { view } of pieces.beams) view.root.visible = drumsShown;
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
    } else if (layer === 'vocals') {
      vocalsShown = !vocalsShown;
    } else if (objects[layer]) {
      const object = objects[layer];
      object.visible = !object.visible;
    }
  }

  const shown = {
    sample: (stem, name, t) => (heard(stem) ? activeSong.sampler.sample(stem, name, t) : 0),
  };
  const noNotes = new Float32Array(36);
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
    const azimuth = scene.controls.getAzimuthalAngle();
    record.update(recordFrame(song.beats.beatPos(t), GARDEN.record, barPos(song.downbeats, t)), perceive(shown.sample('bass', 'env_slow', t), curve));
    layers.sample(song, curve);
    layers.frame.onMute = 'zero';
    for (const entry of partGains) entry.target.value = entry.tune.value * entry.gain(layers.frame, t);
    for (const layer of pieces.vocals) layer.update(t, dt, vocalsShown);
    for (const layer of pieces.vocals2) layer.update(t, dt, vocalsShown);
    for (const layer of pieces.beams) layer.update(t, dt, drumsShown, azimuth);
    for (const layer of pieces.guitar) layer.update(t, dt, guitarShown, pf.sectorOffset);
    for (const layer of pieces.reactive) layer.update(t);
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
    for (const sync of syncLayouts) sync();
    U.time.value = t;
    sim.updateRenderData();
    scene.render();
  }

  function beamTrackFor(song) {
    layers.sample(song, song.beamTrack.gamma);
    return pieces.beams[0]?.track ?? song.beamTrack;
  }

  return { scene, sim, view, mountain, record, ballView, vocal, vocal2, beams, guitarRing, saxHorn, lyricWall, world, streaks, setColours, stage, sceneColours, gainControls, colourValues, syncDrums, toggleLayer, beamTrackFor, update, render };
}
