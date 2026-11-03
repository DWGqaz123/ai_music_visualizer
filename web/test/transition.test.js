import { describe, expect, it } from 'vitest';
import { SongFall, TRANSITION } from '../src/garden/transition.js';

// run a song change at 60 fps; the next song is ready `readyAt` s after the click
function run({ readyAt = 0.3, yLand = 0.42, y0 = 0.5, target0 = 0.4, maxT = 30 } = {}) {
  const fall = new SongFall([0, y0, 0], target0);
  const frames = [];
  for (let t = 0; t < maxT; t += 1 / 60) {
    const p = fall.step(1 / 60, { ready: t >= readyAt, yLand });
    frames.push({ t, ...p, ball: [...p.ball] });
    if (p.done) break;
  }
  return frames;
}

describe('song change: one continuous fall', () => {
  it('jumps up and forward first, then falls; the camera holds while the ball is above the view', () => {
    const f = run();
    expect(f[0].ball[1]).toBeGreaterThan(0.5);
    const peak = f.reduce((m, x) => Math.max(m, x.ball[1]), -Infinity);
    expect(peak).toBeGreaterThan(1.3);
    // straight forward (towards the camera), never back
    for (let i = 1; i < f.length; i++) expect(f[i].ball[2]).toBeGreaterThanOrEqual(f[i - 1].ball[2]);
    expect(f[1].ball[2]).toBeGreaterThan(0);
    const rising = f.filter((x) => x.t < 0.3);
    for (const x of rising) expect(x.targetY).toBeCloseTo(0.4, 6);
  });

  it('swaps once, while the old island is far above the view, and lands on the summit centre', () => {
    const f = run();
    const swaps = f.filter((x) => x.swap);
    expect(swaps).toHaveLength(1);
    const s = swaps[0];
    expect(s.targetY).toBeLessThan(-TRANSITION.voidDepth + 2); // old island (y ~ 0..2.5) out of the frame
    // new summit placed `drop` below the ball, also out of view
    expect(s.ball[1] - (s.worldY + 0.42)).toBeCloseTo(TRANSITION.drop, 6);
    const land = f.find((x) => x.landed);
    // the next island is a step forward and far down; the ball lands on its centre
    expect(s.worldF).toBeCloseTo(TRANSITION.step, 9);
    expect(land.ball[0]).toBe(0);
    expect(land.ball[2]).toBeCloseTo(land.worldF, 9);
    expect(land.ball[1]).toBeCloseTo(land.worldY + 0.42, 9);
    // never below the summit after the swap
    for (const x of f.filter((x) => x.t >= s.t)) expect(x.ball[1]).toBeGreaterThanOrEqual(x.worldY + 0.42 - 1e-9);
  });

  it('the camera moves in close while falling and pulls back to the usual distance as the ball lands', () => {
    const f = run();
    expect(f[0].zoom).toBeCloseTo(1, 3);
    const s = f.find((x) => x.swap);
    expect(s.zoom).toBeCloseTo(TRANSITION.close, 6);
    const land = f.find((x) => x.landed);
    // close until the landing, then pulling back over `pullBack` s (the new song starts at the landing)
    expect(land.zoom).toBeCloseTo(TRANSITION.close, 6);
    const half = f.find((x) => x.t >= land.t + TRANSITION.pullBack / 2);
    expect(half.zoom).toBeCloseTo((TRANSITION.close + 1) / 2, 1);
    expect(f.find((x) => x.t >= land.t + TRANSITION.pullBack - 0.05).zoom).toBeLessThan(1);
    expect(f.at(-1).zoom).toBe(1);
    expect(f.at(-1).t).toBeGreaterThanOrEqual(land.t + TRANSITION.pullBack - 1e-9);
    for (let i = 1; i < f.length; i++) expect(Math.abs(f[i].zoom - f[i - 1].zoom)).toBeLessThan(0.05);
  });

  it('ends at the usual view of the new island, ball at rest, streaks gone, in a few seconds', () => {
    const f = run();
    const end = f.at(-1);
    expect(end.done).toBe(true);
    expect(end.targetY - end.worldY).toBeCloseTo(0.4, 6);
    expect(end.targetF).toBeCloseTo(end.worldF, 9);
    expect(end.ball[1] - end.worldY).toBeCloseTo(0.42, 9);
    expect(end.streaks).toBe(0);
    expect(end.t).toBeLessThan(4.5);
    // camera height moves smoothly (no jumps)
    for (let i = 1; i < f.length; i++) expect(Math.abs(f[i].targetY - f[i - 1].targetY)).toBeLessThan(0.3);
  });

  it('the ball moves smoothly on screen across the island swap (camera never stops for a frame)', () => {
    for (const readyAt of [0.3, 5]) {
      const f = run({ readyAt });
      const land = f.findIndex((x) => x.landed);
      const k = f.findIndex((x) => x.swap);
      // ball height relative to the camera target: its frame-to-frame motion changes smoothly (a camera
      // that stops for one frame makes a kick here)
      const screen = f.map((x) => x.ball[1] - x.targetY);
      for (let i = 2; i < land; i++) {
        const kick = Math.abs(screen[i] - 2 * screen[i - 1] + screen[i - 2]);
        expect(kick, `frame ${i} (swap at ${k})`).toBeLessThan(0.02);
      }
      // the camera keeps moving through the swap frame
      expect(f[k].targetY).toBeLessThan(f[k - 1].targetY - 0.05);
    }
  });

  it('a slow load just means a longer fall at capped speed', () => {
    const f = run({ readyAt: 5 });
    for (const x of f) expect(x.speed).toBeGreaterThanOrEqual(-TRANSITION.terminal - 1e-9);
    const s = f.find((x) => x.swap);
    expect(s.t).toBeGreaterThanOrEqual(5);
    // while waiting the camera keeps up with the ball: it stays in the frame
    for (const x of f.filter((x) => x.t > 2 && x.t < 5)) expect(Math.abs(x.ball[1] - x.targetY)).toBeLessThan(1);
    expect(f.at(-1).done).toBe(true);
  });
});
