// The Colours panel's rules (src/colours.js): the defaults, three layers, only differences kept, close
// colours, the glow and background limits, import / export.
import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_MAX_L, CLOSE, COLOURS, GLOW_MAX_L, closeTo, defaultHex, exportFile, forgetSong, hexToRgb, inheritedHex,
  limit, oklab, parseImport, resolve, rgbToHex, setItem, withLayer,
} from '../src/colours.js';
import { GARDEN } from '../src/garden/gardenState.js';
import { STRINGS } from '../src/garden/guitarState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

const byId = Object.fromEntries(COLOURS.map((c) => [c.id, c]));

describe('the colour table', () => {
  it('16 items in three groups; the defaults are the constants the garden uses, untouched', () => {
    expect(COLOURS).toHaveLength(16);
    expect(COLOURS.filter((c) => c.group === 'Instruments')).toHaveLength(7);
    expect(COLOURS.filter((c) => c.group === 'Drums')).toHaveLength(6);
    expect(COLOURS.filter((c) => c.group === 'Scene').map((c) => c.id)).toEqual(['background', 'record', 'lyrics']);
    const r = resolve();
    expect(r.mountain).toBe(GARDEN.mountain.color); // (the very same arrays: the default picture is unchanged)
    expect(r.piano).toBe(DEFAULT_PARAMS.pianoColor);
    expect(r.guitar).toBe(STRINGS.color);
    expect(r.kick).toBe(DEFAULT_PARAMS.drums.kick.color);
    expect(r.vocals2).toBe(GARDEN.vocal2Color);
    expect(r.lyrics).toEqual([1, 1, 1]);
  });

  it('hex <-> linear RGB (sRGB in the picker)', () => {
    expect(hexToRgb('#ffffff')).toEqual([1, 1, 1]);
    expect(hexToRgb('#000000')).toEqual([0, 0, 0]);
    expect(rgbToHex(hexToRgb('#3a7fc2'))).toBe('#3a7fc2');
    expect(hexToRgb('red')).toBeNull();
  });
});

describe('three layers', () => {
  it('per item: this song\'s, else all songs\', else the default', () => {
    const global = { kick: '#00ff00', piano: '#ff0000' };
    const song = { kick: '#0000ff' };
    const r = resolve(global, song);
    expect(rgbToHex(r.kick)).toBe('#0000ff');
    expect(rgbToHex(r.piano)).toBe('#ff0000');
    expect(r.snare).toBe(byId.snare.value);
  });

  it('only what differs from the layer below is kept; "back" (null) inherits again', () => {
    // all songs: a colour equal to the default is not kept
    expect(setItem({}, 'kick', defaultHex('kick').toUpperCase(), inheritedHex('kick', {}, 'global'))).toEqual({});
    const global = setItem({}, 'kick', '#00FF00', inheritedHex('kick', {}, 'global'));
    expect(global).toEqual({ kick: '#00ff00' });
    // this song: equal to all songs' is not kept, different is
    expect(setItem({}, 'kick', '#00ff00', inheritedHex('kick', global, 'song'))).toEqual({});
    const song = setItem({}, 'kick', '#123456', inheritedHex('kick', global, 'song'));
    expect(song).toEqual({ kick: '#123456' });
    expect(setItem(song, 'kick', null)).toEqual({}); // back to all songs'
    expect(rgbToHex(resolve(global, setItem(song, 'kick', null)).kick)).toBe('#00ff00');
    // the store: an empty song layer is dropped
    const store = withLayer({ global, songs: {} }, 'song', 'local:abc', song);
    expect(store.songs).toEqual({ 'local:abc': { kick: '#123456' } });
    expect(withLayer(store, 'song', 'local:abc', {}).songs).toEqual({});
  });

  it('a song gone: its colours go with it, the others stay', () => {
    const store = { global: { kick: '#00ff00' }, songs: { 'local:a': { kick: '#111111' }, 'netease:1': { piano: '#222222' } } };
    expect(forgetSong(store, 'local:a')).toEqual({ global: { kick: '#00ff00' }, songs: { 'netease:1': { piano: '#222222' } } });
  });
});

describe('close colours', () => {
  it('two instruments or two drum pieces closer than 0.08 in OKLab are named; across groups they are not', () => {
    // the defaults: the bass peaks' red-orange and the guitar's orange are close already (0.042)
    expect(closeTo(resolve())).toEqual({ mountain: ['Guitar strings'], guitar: ['Bass peaks'] });
    const r = resolve({ snare: rgbToHex(byId.kick.value), piano: '#7f5aff' });
    expect(closeTo(r).kick).toEqual(['Snare']);
    expect(closeTo(r).snare).toEqual(['Kick']);
    // the bass peaks and the record share a colour, but the record is not an instrument
    expect(closeTo(resolve()).record).toBeUndefined();
    // just under / over the threshold
    const d = (a, b) => Math.hypot(...oklab(a).map((x, i) => x - oklab(b)[i]));
    expect(d(r.kick, r.snare)).toBeLessThan(CLOSE);
  });
});

describe('limits', () => {
  it('a glowing element no lighter than the brightest default (its hue kept); the background dark; the lyrics as chosen', () => {
    expect(GLOW_MAX_L).toBeGreaterThan(0.9);
    const white = limit('kick', [1, 1, 1]);
    expect(oklab(white)[0]).toBeCloseTo(GLOW_MAX_L, 6);
    expect(white[0]).toBeCloseTo(white[2], 9); // (scaled, still grey)
    const red = [1, 0, 0];
    expect(limit('kick', red)).toEqual(red); // (under the cap: as chosen)
    const bg = limit('background', [0.5, 0.5, 0.6]);
    expect(oklab(bg)[0]).toBeCloseTo(BACKGROUND_MAX_L, 6);
    expect(limit('background', [0.002, 0.002, 0.005])).toEqual([0.002, 0.002, 0.005]);
    expect(limit('lyrics', [1, 1, 1])).toEqual([1, 1, 1]);
    // the defaults pass through unchanged
    for (const c of COLOURS) expect(limit(c.id, c.value)).toEqual(c.value);
    // through resolve too
    expect(oklab(resolve({ background: '#ffffff' }).background)[0]).toBeCloseTo(BACKGROUND_MAX_L, 6);
  });
});

describe('import and export', () => {
  it('only the known items, valid colours; anything else left out; a wrong file is told', () => {
    const r = parseImport(JSON.stringify({ soundscapeColours: 1, colours: { kick: '#00FF00', piano: 'blue', nope: '#ffffff', lyrics: 'ff0000' }, extra: 1 }));
    expect(r).toEqual({ colours: { kick: '#00ff00', lyrics: '#ff0000' } });
    expect(parseImport('{nope')).toEqual({ error: 'Not a colours file (not JSON)' });
    expect(parseImport('[1, 2]')).toEqual({ error: 'Not a colours file' });
    expect(parseImport('{"colours": {"x": "#ffffff"}}')).toEqual({ error: 'No colours in this file' });
  });

  it('export: every colour in use; imported again, the same colours', () => {
    const used = resolve({ kick: '#00ff00' }, { piano: '#ff8800' });
    const file = JSON.parse(exportFile(used));
    expect(Object.keys(file.colours)).toHaveLength(16);
    const back = resolve(parseImport(JSON.stringify(file)).colours);
    for (const c of COLOURS) expect(rgbToHex(back[c.id])).toBe(rgbToHex(used[c.id]));
  });
});
