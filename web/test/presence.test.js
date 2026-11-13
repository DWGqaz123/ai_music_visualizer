// An element is shown only while its stem sounds (garden/gardenState.js Presence).
import { describe, expect, it } from 'vitest';
import { PRESENCE, Presence } from '../src/garden/gardenState.js';

const run = (p, frames) => frames.map(([level, t, dt]) => +p.update(level, t, dt).toFixed(3));

describe('presence', () => {
  it('fades in when the stem sounds, stays through short gaps, fades out after the hold', () => {
    const p = new Presence();
    // sound at 0..1 s, 60 fps
    let t = 0;
    for (; t < 1; t += 1 / 60) p.update(0.5, t, 1 / 60);
    expect(p.value).toBe(1); // fully in (fadeIn 0.25 s)
    // silent: still shown within the hold (a gap between notes)
    for (; t < 1 + PRESENCE.hold - 0.05; t += 1 / 60) p.update(0, t, 1 / 60);
    expect(p.value).toBe(1);
    // past the hold: gone after fadeOut
    for (; t < 1 + PRESENCE.hold + PRESENCE.fadeOut + 0.1; t += 1 / 60) p.update(0, t, 1 / 60);
    expect(p.value).toBe(0);
  });

  it('a stem that never sounds (or is muted: it reads 0) is never seen', () => {
    const p = new Presence();
    expect(Math.max(...run(p, Array.from({ length: 120 }, (_, i) => [0, i / 60, 1 / 60])))).toBe(0);
  });

  it('a seek back forgets the later sound', () => {
    const p = new Presence();
    p.update(0.5, 100, 0.016);
    p.update(0, 10, 0.016); // sought back to 10 s, silence there
    expect(p.want).toBe(false);
  });
});
