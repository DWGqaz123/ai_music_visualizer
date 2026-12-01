// Saxophone horn (garden/saxState.js): the bell follows the note now, the tube keeps the past, rests, seeking.
import { describe, expect, it } from 'vitest';
import { SAX, saxPoint, saxTube } from '../src/garden/saxState.js';

// silent until 1 s, then a note at the median; from 4 s an octave higher; silent again from 8 s
const src = { median: 60, level: (t) => (t >= 1 && t < 8 ? 0.8 : 0), pitch: (t) => (t < 4 ? 60 : 72), bright: () => 0.5 };
const at = (t, a = 0, g = 1) => {
  const [x, y, z, radius, light] = saxPoint(src, t, a, SAX, g);
  return { x, y, z, radius, light };
};

describe('saxophone horn', () => {
  it('a higher note lifts the bell', () => {
    expect(at(6).y - at(3).y).toBeCloseTo(12 * SAX.perSemi, 5);
  });

  it('the tube keeps the past: the lower note is still behind the higher one', () => {
    const now = at(5);
    const before = at(5, 2);
    expect(before.y - 2 * SAX.rise).toBeLessThan(now.y - 6 * SAX.perSemi);
    expect(before.light).toBeGreaterThan(0);
  });

  it('the bell is the widest part and closes in a rest; the tail trails away', () => {
    expect(at(6).radius).toBeGreaterThan(2 * at(6, 1).radius);
    expect(at(8.5).radius).toBe(0);
    expect(at(8.5, 2).light).toBeGreaterThan(0);
    expect(Math.max(...saxTube(src, 8 + SAX.memory + 0.2).map((p) => p[4]))).toBe(0);
  });

  it('nothing before the song starts; no values that are not numbers', () => {
    expect(at(0.5, 2)).toMatchObject({ radius: 0, light: 0 });
    for (const t of [0, 0.01, 3, 100]) expect(saxTube(src, t).flat().every(Number.isFinite)).toBe(true);
  });

  it('the same picture at the same time, whatever came before', () => {
    const a = saxTube(src, 5);
    saxTube(src, 7);
    expect(saxTube(src, 5)).toEqual(a);
  });

  it('the brightness curve darkens the light only', () => {
    expect(at(6, 1, 2).light).toBeLessThan(at(6, 1).light);
    expect({ ...at(6, 1, 2), light: 0 }).toEqual({ ...at(6, 1), light: 0 });
  });
});
