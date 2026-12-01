// The Colours panel's changes in the app's settings (deep/settings.js): kept with the other settings, known
// items only, still there after a restart, a song's gone with the song.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Settings } from '../deep/settings.js';

const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() };

test('colours: kept in settings.json, cleaned, still there after a restart; a song\'s forgotten with it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'soundscape-colours-'));
  const s = new Settings(dir, safe);
  assert.deepEqual(await s.colours(), { global: {}, songs: {} });
  await s.setColours({ global: { kick: '#00FF00', nope: '#ffffff', piano: 'red' }, songs: { 'local:a': { lyrics: '#ff0000' }, 'netease:1': { snare: '#123456' }, 'local:empty': { x: '#000000' } } });
  // a restart: read from the file again
  const again = new Settings(dir, safe);
  assert.deepEqual(await again.colours(), { global: { kick: '#00ff00' }, songs: { 'local:a': { lyrics: '#ff0000' }, 'netease:1': { snare: '#123456' } } });
  assert.ok(JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8')).deep, 'the other settings are still there');
  await again.forgetSongColours('local:a');
  assert.deepEqual((await new Settings(dir, safe).colours()).songs, { 'netease:1': { snare: '#123456' } });
  await rm(dir, { recursive: true, force: true });
});
