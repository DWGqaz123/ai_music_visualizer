import { describe, expect, it, vi } from 'vitest';
import { SongSession } from '../src/player/SongSession.js';

const flush = async () => { await Promise.resolve(); };

function song(id, { later, playing = false } = {}) {
  const listeners = new Set();
  const player = {
    playing,
    time: () => 1,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(type) { for (const fn of listeners) fn(type); },
    pause: vi.fn(() => { player.playing = false; }),
    play: vi.fn(() => { player.playing = true; }),
    fadeTo: vi.fn(),
    enableStems: vi.fn(),
  };
  const s = {
    id, player, later, analysis: later ? 'live' : 'instant', downbeats: [0, 2, 4],
    sampler: sampler(0.2), dispose: vi.fn(), stopLive: vi.fn(),
    setAnalysis: vi.fn((data) => { s.sampler = data.sampler; }),
  };
  return s;
}

function sampler(value) {
  return { has: () => true, sample: () => value, channel: () => [value] };
}

function sessionFor(current, opts) {
  const callbacks = Object.fromEntries(['onPlayer', 'onAnalysis', 'onLoadError', 'onAnalysisError'].map((name) => [name, vi.fn()]));
  const session = new SongSession(current, { ...opts, ...callbacks });
  session.start();
  return { session, ...callbacks };
}

describe('SongSession', () => {
  it('prepares the incoming analysis and ignores a late result from the disposed song', async () => {
    const oldAnalysis = Promise.withResolvers();
    const a = song('local:a', { later: oldAnalysis.promise });
    const b = song('local:b', { later: Promise.resolve({ sampler: sampler(0.4) }) });
    const { session, onAnalysis, onPlayer } = sessionFor(a, { load: async () => b });
    expect(session.begin(b.id)).toBe(true);
    expect(session.begin('local:c')).toBe(false);
    await flush();
    expect(b.analysis).toBe('instant');
    expect(onAnalysis).not.toHaveBeenCalled();
    expect(session.commit()).toBe(true);
    session.land();
    session.finish();
    expect(a.dispose).toHaveBeenCalledOnce();
    oldAnalysis.resolve({ sampler: sampler(0.9) });
    await flush();
    expect(a.setAnalysis).not.toHaveBeenCalled();
    a.player.emit('seek');
    b.player.emit('seek');
    expect(onPlayer).toHaveBeenCalledExactlyOnceWith('seek', b.player);
  });

  it('discards a late deep response and an already queued deep switch when the song changes', async () => {
    const delayed = Promise.withResolvers();
    const deep = { missing: [], sampler: sampler(0.8), audio: { stems: { bass: 'web/bass.m4a' } } };
    const readDeep = vi.fn().mockResolvedValueOnce(deep).mockReturnValueOnce(delayed.promise);
    const a = song('local:a', { playing: true });
    const b = song('local:b');
    const { session, onAnalysis } = sessionFor(a, { load: async () => b, readDeep });
    await session.useDeep(a);
    const secondRead = session.useDeep(a);
    session.begin(b.id);
    await flush();
    session.commit();
    session.update(2.5);
    delayed.resolve(deep);
    await secondRead;
    session.update(4);
    expect(onAnalysis).not.toHaveBeenCalled();
    expect(a.setAnalysis).not.toHaveBeenCalled();
    expect(b.setAnalysis).not.toHaveBeenCalled();
    expect(a.player.enableStems).not.toHaveBeenCalled();
    expect(b.player.enableStems).not.toHaveBeenCalled();
  });

  it('crossfades at the next downbeat and releases the old sampler after one bar', async () => {
    const a = song('local:a', { playing: true });
    const deep = { missing: [], sampler: sampler(0.8), audio: { stems: { bass: 'web/bass.m4a' } } };
    const { session, onAnalysis } = sessionFor(a, { readDeep: async () => deep });
    await session.useDeep(a);
    session.update(1.9);
    expect(a.analysis).toBe('instant');
    expect(a.player.enableStems).not.toHaveBeenCalled();
    session.update(2);
    expect(a.analysis).toBe('deep');
    expect(a.player.enableStems).toHaveBeenCalledExactlyOnceWith(deep.audio);
    expect(a.sampler.sample('bass', 'level', 3)).toBeCloseTo(0.5);
    session.update(4);
    expect(a.sampler).toBe(deep.sampler);
    expect(onAnalysis.mock.calls).toEqual([['deep', deep], ['blend-ended']]);
  });

  it('restores playback on a failed open and allows a retry without adding a listener', async () => {
    const a = song('local:a', { playing: true });
    const error = new Error('Cannot open');
    const { session, onPlayer, onLoadError } = sessionFor(a, {
      load: async () => { throw error; },
    });
    const done = vi.fn(() => expect(session.pending).toBeNull());
    session.begin('local:missing', { play: false, done });
    await flush();
    expect(session.commit()).toBe(false);
    session.land();
    expect(done).not.toHaveBeenCalled();
    session.finish();
    expect(session.current).toBe(a);
    expect(a.player.playing).toBe(true);
    expect(a.player.fadeTo).toHaveBeenLastCalledWith(1, 0.3);
    expect(a.dispose).not.toHaveBeenCalled();
    expect(onLoadError).toHaveBeenCalledExactlyOnceWith(error);
    expect(done).toHaveBeenCalledExactlyOnceWith(false, error);
    a.player.emit('stems');
    expect(onPlayer).toHaveBeenCalledExactlyOnceWith('stems', a.player);
  });
});
