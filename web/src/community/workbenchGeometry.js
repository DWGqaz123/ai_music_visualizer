import { GARDEN, RECORD_BOTTOM } from '../garden/gardenState.js';
import { STRINGS } from '../garden/guitarState.js';
import { AUDIO_SHAPES } from '../scene/audioShapes.js';
import { RIBBON_HEIGHT } from '../scene/ribbon.js';

export const canTransform = (element) => !!element && !element.layer?.hidden && !element.layer?.locked;

export function layerAnchor(element, evaluate) {
  if (element.type === 'harmonic-ring') return (element.transform?.position ?? GARDEN.vocal.center).map(evaluate);
  if (element.type === 'audio-shape') return [0, AUDIO_SHAPES[element.shape].y, 0];
  if (element.type === 'ribbon') return [0, RIBBON_HEIGHT, 0];
  if (element.type === 'event-beams') return [0, RECORD_BOTTOM - (element.drop ?? GARDEN.drums.beams.drop), 0];
  if (element.type === 'string-ring') return [0, element.y ?? STRINGS.y, 0];
  const y = { ball: 0.95, lyrics: 2.9, saxophone: 0.6, record: -GARDEN.record.thickness / 2 }[element.part] ?? 0;
  return [0, y, 0];
}
