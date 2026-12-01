import { LYRIC_WALL } from '../lyrics/wall.js';
import { parseKey } from '../sources/index.js';
import { TunePanel } from '../ui/TunePanel.js';
import { BLOOM, VOCAL_GLOW } from '../webgpu/SceneGPU.js';
import { BEAM_PIECES, GARDEN } from './gardenState.js';
import { gardenParams } from './params.js';
import { CURVE } from './perceive.js';

const PIECE_LABEL = { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' };

export function createGardenTuning(app, garden, song, { open, setCurve, sceneParams }) {
  const { scene, vocal, vocal2, guitarRing, beams, lyricWall, gainControls, stage } = garden;
  const isNetease = parseKey(song.id).source === 'netease';
  const beamTrack = garden.beamTrackFor(song);
  const sceneSliders = sceneParams?.params.map((param) => ({
    ...param, key: `sceneParam:${param.id}`, step: 'any', scope: `garden-scene-params:${sceneParams.key}:${song.id}`,
    onInput: (value) => (sceneParams.values[param.id] = Math.min(param.max, Math.max(param.min, value))),
  })) ?? [];
  const layer = (key, label, u, base = 1, value = 1, previousDefault) => ({
    key, label, min: 0, max: 2, step: 0.01, value, previousDefault, onInput: (v) => (u.value = base * v),
  });
  return new TunePanel(app, {
    title: 'Brightness',
    storageKey: `garden-tune:${song.id}`,
    open,
    sliders: [
      { section: 'Overall' },
      layer('exposure', 'Exposure', scene.exposure, 1, stage?.exposure ?? 0.5, stage ? 0.5 : undefined),
      // audio -> brightness through x^curve (1: as it was; larger: loud passages stand out, the picture darker)
      { key: 'curve', label: 'Brightness curve', min: CURVE.min, max: CURVE.max, step: CURVE.step, value: stage?.curve ?? CURVE.value, previousDefault: stage && CURVE.value, onInput: setCurve },
      { key: 'bloom', label: 'Bloom', min: 0, max: 4, step: 0.05, value: stage?.bloom?.strength ?? BLOOM.strength, previousDefault: stage && BLOOM.strength, onInput: (v) => (scene.bloom.strength.value = v) },
      // how far the glow spreads, and how bright a pixel must be to glow (low: a haze over everything)
      { key: 'bloomRadius', label: 'Bloom radius', min: 0, max: 1, step: 0.01, value: stage?.bloom?.radius ?? BLOOM.radius, previousDefault: stage && BLOOM.radius, onInput: (v) => (scene.bloom.radius.value = v) },
      { key: 'bloomThreshold', label: 'Bloom threshold', min: 0, max: 0.6, step: 0.01, value: stage?.bloom?.threshold ?? BLOOM.threshold, previousDefault: stage && BLOOM.threshold, onInput: (v) => (scene.bloom.threshold.value = v) },
      // the vocal rings' own glow, on top of the bloom above
      { key: 'vocalGlow', label: 'Vocal glow', min: 0, max: 4, step: 0.05, value: VOCAL_GLOW.strength, onInput: (v) => (scene.vocalBloom.strength.value = v) },
      { key: 'vocalGlowRadius', label: 'Vocal glow radius', min: 0, max: 1, step: 0.01, value: VOCAL_GLOW.radius, onInput: (v) => (scene.vocalBloom.radius.value = v) },
      { section: 'Elements' },
      layer('mountain', 'Bass peaks', gainControls.mountain),
      layer('piano', 'Piano rings', gainControls.piano, gardenParams.exposure),
      ...(vocal ? [layer('vocals', 'Vocal ring', vocal.gain)] : []),
      ...(vocal2 ? [layer('vocals2', 'Vocal ring 2', vocal2.gain)] : []),
      ...(guitarRing ? [layer('guitar', 'Guitar strings', guitarRing.gain)] : []),
      layer('saxophone', 'Saxophone horn', gainControls.saxophone),
      layer('record', 'Record', gainControls.record),
      layer('ball', 'Ball', gainControls.ball),
      ...(beams ? [layer('gain', 'Drum beams', beams.gain, GARDEN.drums.beams.gain)] : []),
      { section: 'Lyrics' },
      layer('lyrics', 'Lyrics', gainControls.lyrics),
      {
        key: 'translation', label: 'Translation', toggle: true, value: !isNetease,
        store: isNetease ? 'soundscape-lyrics-translation:netease' : 'soundscape-lyrics-translation',
        onInput: (v) => (lyricWall.translation = v),
      },
      { key: 'lyricVocal', label: 'Lyric vocal glow', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.vocalGlow = v) },
      { key: 'duetTint', label: 'Duet tint', min: 0, max: 1, step: 0.01, value: LYRIC_WALL.duet.tint, onInput: (v) => (lyricWall.duetTint = v) },
      // the drums on the lyrics: the current line's shake and the kick flash
      { key: 'lyricShake', label: 'Lyric shake', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.shake = v) },
      ...(beams ? [{ section: 'Drum pieces (auto: by hit density)' }, ...BEAM_PIECES
        .filter((p) => Object.hasOwn(beams.colours, p))
        .map((p) => ({ key: p, label: PIECE_LABEL[p], min: 0, max: 1.5, step: 0.01, value: 1, auto: beamTrack.autoDim[p], onInput: (v) => beamTrack.setDim(p, v) }))] : []),
      ...(sceneSliders.length ? [{ section: 'Scene Parameters' }, ...sceneSliders] : []),
    ],
  });
}
