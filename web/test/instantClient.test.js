import { afterEach, expect, it, vi } from 'vitest';
import { InstantCache } from '../src/instant/cache.js';
import { analyseSong } from '../src/instant/client.js';

const result = (n) => ({ sampler: { data: new Float32Array(n) }, piano: { act: new Float32Array(0), starts: new Float64Array(0) } });

it('evicts the least recently used results by bytes and by song count', () => {
  const cache = new InstantCache(12, 2);
  const a = result(1);
  cache.store('a', a);
  cache.store('b', result(1));
  expect(cache.get('a')).toBe(a);
  cache.store('c', result(1)); // song cap: b is oldest
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('a')).toBe(a);
  cache.store('d', result(2)); // byte cap: c is oldest
  expect(cache.get('c')).toBeUndefined();
  cache.store('oversized', result(4));
  expect(cache.get('oversized')).toBeUndefined();
  expect(cache.get('a')).toBe(a);
  expect(cache.bytes).toBe(12);
});

afterEach(() => vi.unstubAllGlobals());

it('transfers bounded stereo chunks, terminates an abandoned worker, and retries the same key', async () => {
  const workers = [];
  vi.stubGlobal('Worker', class {
    constructor() { workers.push(this); }
    postMessage = vi.fn();
    terminate = vi.fn();
    send(data) { this.onmessage({ data }); }
  });
  const length = 300_000;
  const buffer = {
    length, sampleRate: 44_100, numberOfChannels: 2,
    copyFromChannel: vi.fn((out, channel, offset) => out.fill(channel + offset)),
  };
  const run = new AbortController();
  const pending = analyseSong('local:retry', buffer, { signal: run.signal });
  expect(analyseSong('local:retry', buffer, { signal: run.signal })).toBe(pending);
  const first = workers[0];
  expect(first.postMessage).toHaveBeenCalledExactlyOnceWith({ length, sampleRate: 44_100 });
  first.send({ next: 0 });
  const [{ left, right }, transfers] = first.postMessage.mock.lastCall;
  expect(left.byteLength).toBe(1024 * 1024);
  expect(right.byteLength).toBe(left.byteLength);
  expect(transfers).toEqual([left.buffer, right.buffer]);
  first.send({ next: left.length });
  expect(first.postMessage.mock.lastCall[0].left.length).toBe(length - left.length);

  run.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(first.terminate).toHaveBeenCalledOnce();
  const retry = analyseSong('local:retry', buffer);
  expect(workers).toHaveLength(2);
  workers[1].send({
    ok: true, frames: 1, names: [['bass', 'level']], data: Float32Array.of(1),
    events: {}, act: new Float32Array(36), notes: [], ms: 1,
  });
  const analysis = await retry;
  expect(analysis.sampler.sample('bass', 'level', 0)).toBe(1);
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  expect(await analyseSong('local:retry', buffer)).toBe(analysis);
  expect(workers).toHaveLength(2);
});
