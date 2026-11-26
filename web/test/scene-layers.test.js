import { expect, it } from 'vitest';
import { Group, MeshBasicMaterial, Vector3 } from 'three/webgpu';
import { EventTrack } from '../src/data/EventTrack.js';
import { beamConfig, bindSceneGuitar, previewScene, sceneBeamTrack, stringConfig, trioScene } from '../src/garden/sceneConfig.js';
import { BEAM_PIECES, BeamTrack, beamsAt } from '../src/garden/gardenState.js';
import { STRINGS, guitarFrame } from '../src/garden/guitarState.js';
import { attachLayer } from '../src/garden/layerLayout.js';
import { sceneSelection } from '../src/scene/selection.js';
import { createAudioShapeModel } from '../src/scene/audioShapeModel.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';
import { unavailableElements } from '../src/ui/SceneControls.js';

const scene = trioScene();
const [vocal, beams, guitar] = scene.elements;

it.each(['sparks', 'crystals', 'waves'])('samples %s deterministically from song time and audio', (shape) => {
  const { mesh, update } = createAudioShapeModel(shape, new MeshBasicMaterial());
  update(1, 2.5, 0.2);
  const first = mesh.instanceMatrix.array.slice();
  const light = mesh.instanceColor.array.slice();
  update(1, 2.5, 0.9);
  expect(mesh.instanceMatrix.array).not.toEqual(first);
  update(2.5, 6, 0.5);
  expect(mesh.instanceColor.array).not.toEqual(light);
  update(1, 2.5, 0.2);
  expect(mesh.instanceMatrix.array).toEqual(first);
  expect(mesh.instanceColor.array).toEqual(light);
});

it('moves, rotates and flips around an animated origin while keeping the layer animation', () => {
  const parent = new Group();
  const unplaced = new Group();
  expect(attachLayer(parent, unplaced)).toBeNull();
  expect(unplaced.parent).toBe(parent);

  const layer = new Group();
  const sync = attachLayer(parent, layer, { x: 1, y: -2, rotation: 90, scale: 2, flipX: true });
  for (const coords of [[3, 4, 5], [-2, 2, 7]]) {
    layer.position.set(...coords);
    sync();
    const [x, y, z] = coords;
    const origin = layer.getWorldPosition(new Vector3());
    expect(origin.distanceTo(new Vector3(x + 1, y - 2, z))).toBeLessThan(1e-10);
    const shifted = layer.localToWorld(new Vector3(1, 0, 0));
    expect(shifted.x).toBeCloseTo(x + 1);
    expect(shifted.y).toBeCloseTo(y);
    expect(layer.position.toArray()).toEqual(coords);
  }
});

it('loads the second template by its browser preview ID', () => {
  expect(previewScene('pulse-halo').meta.name).toBe('Pulse Halo');
  expect(previewScene(null)).toEqual(scene);
  expect(previewScene('https://example.com/template.json')).toEqual(scene);
});

it('uses fixed beam seeds and preserves the legacy hits, width, ripples and particles', () => {
  const tracks = {};
  const onsets = {};
  for (const [i, key] of BEAM_PIECES.entries()) {
    const events = Array.from({ length: 18 }, (_, j) => ({ t: j * 0.17 + i * 0.49, strength: (j % 7) / 4 }));
    onsets[`drums/${key}`] = events;
    tracks[key] = new EventTrack(events, { minStrength: DEFAULT_PARAMS.drums[key].minStrength });
  }
  const legacy = new BeamTrack(tracks, undefined, 1.8);
  const altered = { ...beams, pieces: Object.fromEntries(Object.entries(beams.pieces).reverse()) };
  const current = sceneBeamTrack(onsets, beamConfig(altered), 1.8);
  for (let i = 0; i < 100; i++) expect(beamsAt(current, i / 23)).toEqual(beamsAt(legacy, i / 23));
  expect(sceneBeamTrack({}, beamConfig(beams))).toBeNull();
  const muted = beamsAt(current, 2, undefined, () => false);
  expect(muted).toEqual({ beams: [], ripples: [], glows: [] });
});

it('reads the same six-string and lead state as the legacy component across different curves', () => {
  const sampler = {
    has: (stem) => stem === 'guitar',
    sample: (_, key, time) => ({ pitch_midi: 64, pitch_conf: 0.9, distortion: 0.5 }[key] ?? ((Math.sin(time * 4 + key.length) + 1) / 2)),
  };
  const onsets = new EventTrack(Array.from({ length: 16 }, (_, i) => ({ t: i / 3, dir: i % 2 ? -1 : 1, strength: 0.8 })));
  const source = { sampler, onsets, lead: true, bounds: [40, 46, 52, 58, 64, 72, 88] };
  for (const curve of [1, 1.8]) for (let i = 0; i < 128; i++) {
    const time = i / 21;
    const result = guitarFrame(time, { ...source, sampler: bindSceneGuitar(sampler, () => true) }, stringConfig(guitar), null, curve);
    expect(result.lead).toEqual({ string: 4, pc: 4, amount: 0.9 });
    expect(result).toEqual(guitarFrame(time, source, STRINGS, null, curve));
  }
  expect(bindSceneGuitar({ has: () => false }, () => true)).toBeNull();
  expect(bindSceneGuitar(sampler, () => false).sample('guitar', 'str_0', 1)).toBe(0);
});

it('previews missing elements and rolls back to the previous scene after a runtime failure', () => {
  const missing = unavailableElements(scene, { sampler: { has: () => false }, onsets: {}, vocalPitchMedian: 60 });
  expect(missing).toContain(vocal.id);
  expect(missing).toContain(beams.id);
  expect(missing).toContain(guitar.id);
  expect(missing).not.toContain('record');
  const keys = new Map();
  const storage = { getItem: (key) => keys.get(key), setItem: (key, value) => keys.set(key, value), removeItem: (key) => keys.delete(key) };
  const load = () => sceneSelection({ storage, builtIn: scene });
  const next = { ...scene, meta: { ...scene.meta, name: 'New scene' } };
  const other = { ...scene, meta: { ...scene.meta, name: 'A second scene' } };
  load().select(next);
  load().select(other);
  expect(load().definition).toEqual(other);
  expect(load().rollback()).toBe(true);
  expect(load().definition).toEqual(next);
  load().restore();
  expect(load().definition).toEqual(scene);
  expect(load().rollback()).toBe(false);
  load().select(next);
  expect(load().rollback()).toBe(true);
  expect(load().definition).toEqual(scene);
  expect(load().rollback()).toBe(false);
});
