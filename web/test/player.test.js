import { describe, expect, it } from 'vitest';
import { StemPlayer } from '../src/audio/StemPlayer.js';

// Minimal fake AudioContext with a manually advanced clock.
class FakeCtx {
  constructor(latency = 0.02) {
    this.currentTime = 0;
    this.outputLatency = latency;
    this.state = 'running';
    this.started = [];
  }
  createGain() {
    return { gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
  }
  createBufferSource() {
    const ctx = this;
    return {
      connect() {},
      disconnect() {},
      start(when, offset) {
        ctx.started.push({ when, offset });
      },
      stop() {},
    };
  }
  get destination() {
    return {};
  }
}

function makePlayer(latency) {
  const ctx = new FakeCtx(latency);
  const buffers = new Map([['a', { duration: 60 }], ['b', { duration: 60 }]]);
  return { ctx, player: new StemPlayer({ ctx, buffers, excerptStart: 10 }) };
}

describe('StemPlayer clock', () => {
  it('starts all stems at one shared time and offset', async () => {
    const { ctx, player } = makePlayer(0.02);
    await player.play();
    expect(ctx.started.length).toBe(2);
    expect(new Set(ctx.started.map((s) => s.when)).size).toBe(1);
    expect(ctx.started.every((s) => s.offset === 0)).toBe(true);
  });

  it('reports audible position (minus output latency) and song time', async () => {
    const { ctx, player } = makePlayer(0.02);
    await player.play(); // scheduled at 0.05
    ctx.currentTime = 0.06; // first sample not yet audible (0.05 + 0.02)
    expect(player.position()).toBe(0);
    ctx.currentTime = 1.07;
    expect(player.position()).toBeCloseTo(1.0);
    expect(player.time()).toBeCloseTo(11.0);
  });

  it('three pause/resume cycles keep position continuous', async () => {
    const { ctx, player } = makePlayer(0.02);
    let expected = 0;
    for (let i = 0; i < 3; i++) {
      await player.play();
      const start = ctx.currentTime + 0.05 + 0.02;
      ctx.currentTime = start + 2.5;
      expected += 2.5;
      expect(player.position()).toBeCloseTo(expected);
      player.pause();
      ctx.currentTime += 3; // time passes while paused
      expect(player.position()).toBeCloseTo(expected);
      expect(ctx.started.at(-1).offset).toBeCloseTo(expected - 2.5);
    }
  });

  it('three seeks restart all sources from the new offset', async () => {
    const { ctx, player } = makePlayer(0.02);
    await player.play();
    for (const target of [42, 7.5, 30]) {
      ctx.currentTime += 1;
      await player.seek(target);
      const last = ctx.started.slice(-2);
      expect(last.every((s) => s.offset === target)).toBe(true);
      expect(player.position()).toBe(target); // held until audible
      ctx.currentTime += 0.07 + 0.5;
      expect(player.position()).toBeCloseTo(target + 0.5);
    }
  });

  it('seek while paused does not start playback', async () => {
    const { ctx, player } = makePlayer();
    await player.seek(20);
    expect(player.playing).toBe(false);
    expect(ctx.started.length).toBe(0);
    expect(player.time()).toBe(30);
  });
});
