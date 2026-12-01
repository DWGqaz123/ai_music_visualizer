import { RIBBON_COLOR } from '../scene/ribbon.js';
import { AUDIO_SHAPES } from '../scene/audioShapes.js';
import { templateScene } from '../scene/templates.js';

export const lightFor = (signal) => ({ op: 'add', args: [0.15, { op: 'perceive', args: [{ signal }] }] });
const garden = templateScene('garden-trio').elements;
const part = (id) => garden.find((element) => element.part === id);
const kick = templateScene('pulse-halo').elements.find((element) => element.type === 'event-beams');

export const elementPalette = [
  { label: 'Block mountain', detail: 'Bass spectrum', element: part('mountain') },
  { label: 'Ribbon', detail: 'A strip driven by an audio signal', element: {
    id: 'ribbon', type: 'ribbon', source: 'vocals.envFast', color: RIBBON_COLOR, length: 3.6, width: 0.36,
  } },
  { label: 'Harmonic ring', detail: 'A glowing ring driven by an audio signal', element: {
    id: 'ring', type: 'harmonic-ring', color: '#b6a4ff', radius: 1.5, tube: 0.028, light: lightFor('bass.envFast'),
    transform: { position: [0, 1.15, 0] },
  } },
  ...Object.entries(AUDIO_SHAPES).map(([shape, { id, label, detail, source, color }]) => ({
    label, detail, element: { id, type: 'audio-shape', shape, source, color },
  })),
  { label: 'Piano rings', detail: 'Particles follow piano notes', element: part('piano') },
  { label: 'Guitar string rings', detail: 'Six strings with deep analysis', element: garden.find(({ type }) => type === 'string-ring') },
  { label: 'Kick flash', detail: 'A flash on each kick', element: { ...kick, id: 'kick-flash' } },
  { label: 'Drum beams', detail: 'One color for each drum part', element: garden.find(({ type }) => type === 'event-beams') },
  { label: 'Summit ball', detail: 'Bounces on the block mountain', element: part('ball') },
  { label: 'Record', detail: 'A vinyl disc that follows the beat', element: part('record') },
  { label: 'Saxophone horn', detail: 'A light trail with deep analysis', element: part('saxophone') },
  { label: 'Lyrics', detail: 'Text from tracks with lyrics', element: part('lyrics') },
];

export const gardenLabels = new Map(elementPalette.filter(({ element }) => element.part).map(({ element, label }) => [element.part, label]));

const hasPart = (elements, id) => elements.some(({ part }) => part === id);
const needsMountain = (elements, element) => element.part === 'ball' && !hasPart(elements, 'mountain');
export const MAX_LAYERS = 64;

export function canAddElement(elements, element) {
  const count = needsMountain(elements, element) ? 2 : 1;
  return elements.length + count <= MAX_LAYERS && (!element.part || !hasPart(elements, element.part));
}

function uniqueId(elements, base) {
  let number = 1;
  while (true) {
    const suffix = `-${number++}`;
    const id = base.slice(0, 32 - suffix.length) + suffix;
    if (!elements.some((element) => element.id === id)) return id;
  }
}

export function addElement(elements, element) {
  if (!canAddElement(elements, element)) return null;
  const append = (preset) => {
    const next = { ...structuredClone(preset), id: uniqueId(elements, preset.id) };
    elements.push(next);
    return next;
  };
  if (needsMountain(elements, element)) append(part('mountain'));
  return append(element);
}

export function duplicateElement(elements, element, name) {
  const index = elements.indexOf(element);
  if (element.part || index === -1 || elements.length >= MAX_LAYERS) return null;
  const copy = structuredClone(element);
  copy.id = uniqueId(elements, element.id);
  copy.layer = { ...copy.layer, name: `${Array.from(name).slice(0, 75).join('')} copy` };
  delete copy.layer.locked;
  elements.splice(index + 1, 0, copy);
  return copy;
}
