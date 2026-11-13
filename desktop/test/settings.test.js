// The player's remembered state in settings.json (deep/settings.js), next to the deep layer's settings.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Settings } from '../deep/settings.js';

const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };

test('the player state is saved and read back, the other settings untouched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'soundscape-settings-'));
  const a = new Settings(dir, safe);
  assert.equal(await a.player(), null);
  await a.setDeep({ tier: 'hq' });
  const state = { v: 1, queue: { items: [{ key: 'local:abc', title: 'A song' }], index: 0, mode: 'shuffle', order: ['local:abc'], pos: 0 }, current: 'local:abc', position: 12.5, volume: 0.4, muted: false };
  await a.setPlayer(state);
  const b = new Settings(dir, safe); // a new run
  assert.deepEqual(await b.player(), state);
  assert.equal((await b.public()).tier, 'hq');
  assert.match(await readFile(path.join(dir, 'settings.json'), 'utf8'), /"player"/);
  await assert.rejects(a.setPlayer({ big: 'x'.repeat(5_000_001) }), /too large/);
  await rm(dir, { recursive: true, force: true });
});
