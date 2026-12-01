import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSceneFile, registerScenes } from '../ipc/scenes.js';

test('scene file selection reads the required extension and a byte-capped UTF-8 file', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'soundscape-scene-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = (file) => path.join(root, file);
  await writeFile(name('valid.soundscape.json'), '{"name":"花园"}');
  await writeFile(name('oversized.soundscape.json'), '弦'.repeat(90_000));
  await writeFile(name('wrong.json'), '{}');
  await mkdir(name('folder.soundscape.json'));
  assert.equal(await readSceneFile(name('valid.soundscape.json')), '{"name":"花园"}');
  await assert.rejects(() => readSceneFile(name('oversized.soundscape.json')), /256 KB/);
  await assert.rejects(() => readSceneFile(name('wrong.json')), /\.soundscape\.json/);
  await assert.rejects(() => readSceneFile(name('folder.soundscape.json')), /\.soundscape\.json/);

  const handlers = new Map();
  const dialog = { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) };
  registerScenes((key, fn) => handlers.set(key, fn), { dialog, window: () => null });
  assert.equal(await handlers.get('scene:pick')(), null);
  assert.equal(await handlers.get('scene:save')('{}'), false);
  await assert.rejects(() => handlers.get('scene:save')('x'.repeat(256 * 1024 + 1)), /256 KB/);
});
