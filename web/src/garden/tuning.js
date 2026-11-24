import { LYRIC_WALL } from '../lyrics/wall.js';
import { TunePanel } from '../ui/TunePanel.js';
import { BLOOM, VOCAL_GLOW } from '../webgpu/SceneGPU.js';
import { BEAM_PIECES, GARDEN } from './gardenState.js';
import { gardenParams } from './params.js';
import { CURVE } from './perceive.js';

const PIECE_LABEL = { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' };

export function createGardenTuning(app, garden, song, { open, setCurve }) {
  const { scene, mountain, view, vocal, vocal2, guitarRing, saxHorn, record, ballView, beams, lyricWall } = garden;
  const layer = (key, label, u, base = 1, value = 1) => ({ key, label, min: 0, max: 2, step: 0.01, value, onInput: (v) => (u.value = base * v) });
  return new TunePanel(app, {
    title: 'Brightness',
    storageKey: `garden-tune:${song.id}`,
    open,
    sliders: [
      { section: 'Overall' },
      layer('exposure', 'Exposure', scene.exposure, 1, 0.5), // (default 0.5 since 2026-11-12: 1 was too bright)
      // audio -> brightness through x^curve (1: as it was; larger: loud passages stand out, the picture darker)
      { key: 'curve', label: 'Brightness curve', min: CURVE.min, max: CURVE.max, step: CURVE.step, value: CURVE.value, onInput: setCurve },
      { key: 'bloom', label: 'Bloom', min: 0, max: 4, step: 0.05, value: BLOOM.strength, onInput: (v) => (scene.bloom.strength.value = v) },
      // how far the glow spreads, and how bright a pixel must be to glow (low: a haze over everything)
      { key: 'bloomRadius', label: 'Bloom radius', min: 0, max: 1, step: 0.01, value: BLOOM.radius, onInput: (v) => (scene.bloom.radius.value = v) },
      { key: 'bloomThreshold', label: 'Bloom threshold', min: 0, max: 0.6, step: 0.01, value: BLOOM.threshold, onInput: (v) => (scene.bloom.threshold.value = v) },
      // the vocal rings' own glow, on top of the bloom above
      { key: 'vocalGlow', label: 'Vocal glow', min: 0, max: 4, step: 0.05, value: VOCAL_GLOW.strength, onInput: (v) => (scene.vocalBloom.strength.value = v) },
      { key: 'vocalGlowRadius', label: 'Vocal glow radius', min: 0, max: 1, step: 0.01, value: VOCAL_GLOW.radius, onInput: (v) => (scene.vocalBloom.radius.value = v) },
      { section: 'Elements' },
      layer('mountain', 'Bass peaks', mountain.gain),
      layer('piano', 'Piano rings', view.exposure, gardenParams.exposure),
      layer('vocals', 'Vocal ring', vocal.gain),
      layer('vocals2', 'Vocal ring 2', vocal2.gain),
      layer('guitar', 'Guitar strings', guitarRing.gain),
      layer('saxophone', 'Saxophone horn', saxHorn.gain),
      layer('record', 'Record', record.gain),
      layer('ball', 'Ball', ballView.gain),
      layer('gain', 'Drum beams', beams.gain, GARDEN.drums.beams.gain),
      { section: 'Lyrics' },
      { key: 'lyrics', label: 'Lyrics', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.gain = v) },
      // (on or off for every song: kept apart from this song's values)
      { key: 'translation', label: 'Translation', toggle: true, value: true, store: 'soundscape-lyrics-translation', onInput: (v) => (lyricWall.translation = v) },
      { key: 'lyricVocal', label: 'Lyric vocal glow', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.vocalGlow = v) },
      { key: 'duetTint', label: 'Duet tint', min: 0, max: 1, step: 0.01, value: LYRIC_WALL.duet.tint, onInput: (v) => (lyricWall.duetTint = v) },
      // the drums on the lyrics: the current line's shake and the kick flash
      { key: 'lyricShake', label: 'Lyric shake', min: 0, max: 2, step: 0.01, value: 1, onInput: (v) => (lyricWall.shake = v) },
      { section: 'Drum pieces (auto: by hit density)' },
      ...BEAM_PIECES.map((p) => ({ key: p, label: PIECE_LABEL[p], min: 0, max: 1.5, step: 0.01, value: 1, auto: song.beamTrack.autoDim[p], onInput: (v) => song.beamTrack.setDim(p, v) })),
    ],
  });
}
