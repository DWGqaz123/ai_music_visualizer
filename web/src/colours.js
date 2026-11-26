// The colours the user can change (pure; DESIGN.md 颜色：每个组件的颜色开放给用户). Each item: id, label, group
// and its default, read from the constants the garden already uses (the constants stay as they are, so the
// default picture is unchanged). Colours are linear RGB arrays (as the shaders use them); the colour picker
// shows sRGB hex.
//   resolve(global, song)       the colours in use: this song's → all songs' → the default, per item
//   setItem(layer, id, hex, …)  a layer's changes with one item changed; only what differs from the layer under
//                               it is kept (null: back to inheriting)
//   closeTo(resolved)           per item, the items of its group it is too close to (OKLab)
//   limit(id, rgb)              a glowing colour kept within the brightest default; the background kept dark
//   parseImport(text)           a colours file: { colours } (known ids only) or { error }
//   forgetSong(store, key)      the stored colours without that song's

import { GARDEN } from './garden/gardenState.js';
import { STRINGS } from './garden/guitarState.js';
import { SAX } from './garden/saxState.js';
import { DEFAULT_PARAMS } from './sim/params.js';

// the scene's background (SceneGPU.js setClearColor: 2/255, 2/255, 6/255 as linear)
export const BACKGROUND = [2 / 255, 2 / 255, 6 / 255];
const WHITE = [1, 1, 1];

export const COLOURS = [
  { id: 'mountain', label: 'Bass peaks', group: 'Instruments', value: GARDEN.mountain.color },
  { id: 'ball', label: 'Ball', group: 'Instruments', value: GARDEN.ball.color },
  { id: 'piano', label: 'Piano rings', group: 'Instruments', value: DEFAULT_PARAMS.pianoColor },
  { id: 'vocals', label: 'Vocal ring', group: 'Instruments', value: GARDEN.vocal.color },
  { id: 'vocals2', label: 'Vocal ring 2', group: 'Instruments', value: GARDEN.vocal2Color },
  { id: 'guitar', label: 'Guitar strings', group: 'Instruments', value: STRINGS.color },
  { id: 'saxophone', label: 'Saxophone horn', group: 'Instruments', value: SAX.color },
  ...['kick', 'snare', 'toms', 'hh', 'ride', 'crash'].map((p) => ({ id: p, label: { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' }[p], group: 'Drums', value: DEFAULT_PARAMS.drums[p].color })),
  { id: 'background', label: 'Background', group: 'Scene', value: BACKGROUND },
  { id: 'record', label: 'Record', group: 'Scene', value: GARDEN.mountain.color }, // (its label and ticks)
  { id: 'lyrics', label: 'Lyrics', group: 'Scene', value: WHITE },
];
export const GROUPS = ['Instruments', 'Drums', 'Scene'];
const BY_ID = Object.fromEntries(COLOURS.map((c) => [c.id, c]));

// ---- colour spaces ----
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLin(v / 255));
}

export function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.round(clamp01(toSrgb(clamp01(v))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

// OKLab (Björn Ottosson) of a linear RGB colour
export function oklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const dist = (a, b) => Math.hypot(...oklab(a).map((x, i) => x - oklab(b)[i]));

// ---- limits ----
export const CLOSE = 0.08; // OKLab distance under which two instruments (or two drum pieces) look alike
export const BACKGROUND_MAX_L = 0.25; // the background stays dark (OKLab L; the default's is 0.21: OKLab puts dark colours fairly high)
const GLOWING = COLOURS.filter((c) => !['background', 'lyrics'].includes(c.id));
export const GLOW_MAX_L = Math.max(...GLOWING.map((c) => oklab(c.value)[0])); // the brightest default

// a colour scaled down (linear RGB, so its hue stays) until its OKLab lightness is at most maxL
function capL(rgb, maxL) {
  const L = oklab(rgb)[0];
  return L > maxL ? rgb.map((v) => v * (maxL / L) ** 3) : rgb; // (L goes with the cube root of a uniform scale)
}

// a chosen colour as it is used: in range; glowing elements no lighter than the brightest default (the bloom
// does not blow out); the background dark; the lyrics as chosen
export function limit(id, rgb) {
  const c = rgb.map(clamp01);
  if (id === 'background') return capL(c, BACKGROUND_MAX_L);
  if (id === 'lyrics') return c;
  return capL(c, GLOW_MAX_L);
}

// ---- layers ----
// global, song: { id: '#rrggbb' } (the user's changes). Scene defaults and the resolved colours use linear RGB.
export function resolve(global = {}, song = {}, defaults = {}) {
  return Object.fromEntries(COLOURS.map((c) => {
    const hex = song?.[c.id] ?? global?.[c.id];
    const rgb = hex ? hexToRgb(hex) : null;
    return [c.id, rgb ? limit(c.id, rgb) : (defaults[c.id] ?? c.value)];
  }));
}

// a layer's changes with item id set to hex (null: back to inheriting). under: the hex the layer below gives
// (all songs' for a song, the default's for all songs): a value equal to it is not kept.
export function setItem(layer, id, hex, under) {
  const out = { ...layer };
  if (hex == null || hex.toLowerCase() === under?.toLowerCase()) delete out[id];
  else out[id] = hex.toLowerCase();
  return out;
}

// the hex a layer inherits for an item: for a song, all songs' (or the default); for all songs, the default
export const defaultHex = (id, defaults = {}) => rgbToHex(defaults[id] ?? BY_ID[id].value);
export const inheritedHex = (id, global, layer, defaults) => (layer === 'song' ? global?.[id] ?? defaultHex(id, defaults) : defaultHex(id, defaults));

// per item, the labels of the items of its group it is too close to (instruments among themselves, drum pieces
// among themselves): { id: [label…] }
export function closeTo(resolved, threshold = CLOSE) {
  const out = {};
  for (const g of ['Instruments', 'Drums']) {
    const items = COLOURS.filter((c) => c.group === g);
    for (const a of items) {
      const near = items.filter((b) => b !== a && dist(resolved[a.id], resolved[b.id]) < threshold).map((b) => b.label);
      if (near.length) out[a.id] = near;
    }
  }
  return out;
}

// a colours file (Export: { soundscapeColours: 1, colours: { id: '#rrggbb' } }): the known ids with a valid
// colour; anything else left out. { colours } or { error }
export function parseImport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: 'Not a colours file (not JSON)' };
  }
  const src = data?.colours ?? data;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return { error: 'Not a colours file' };
  const colours = {};
  for (const c of COLOURS) if (typeof src[c.id] === 'string' && hexToRgb(src[c.id])) colours[c.id] = src[c.id].toLowerCase().replace(/^([^#])/, '#$1');
  if (!Object.keys(colours).length) return { error: 'No colours in this file' };
  return { colours };
}

// what Export writes: every colour in use
export function exportFile(resolved) {
  return JSON.stringify({ soundscapeColours: 1, colours: Object.fromEntries(COLOURS.map((c) => [c.id, rgbToHex(resolved[c.id])])) }, null, 1);
}

// the stored colours ({ global, songs: { key: changes } }) without one song's (an imported file deleted)
export function forgetSong(store, key) {
  const songs = { ...(store?.songs ?? {}) };
  delete songs[key];
  return { global: store?.global ?? {}, songs };
}

// the store with one layer's changes replaced (an empty song layer is dropped)
export function withLayer(store, layer, key, changes) {
  const s = { global: store?.global ?? {}, songs: { ...(store?.songs ?? {}) } };
  if (layer === 'global') s.global = changes;
  else if (Object.keys(changes).length) s.songs[key] = changes;
  else delete s.songs[key];
  return s;
}

// a colour between two (linear RGB), t 0..1 (the change of song)
export const mixColours = (a, b, t) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k].map((v, i) => a[k][i] + (v - a[k][i]) * t)]));
