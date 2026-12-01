// The native File menu and sandboxed preload against the built renderer.
// node desktop/test/scene-e2e.mjs <outDir> <audio.wav>
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { trioScene } from '../../web/src/garden/sceneConfig.js';

const [output, audioFile] = process.argv.slice(2);
if (!output || !audioFile) throw new Error('usage: scene-e2e.mjs <outDir> <audio.wav>');
const out = path.resolve(output);
mkdirSync(out, { recursive: true });
const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-scene-'));
const files = mkdtempSync(path.join(tmpdir(), 'soundscape-scene-files-'));
const desktop = path.resolve(import.meta.dirname, '..');
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData };
delete env.SOUNDSCAPE_URL;
delete env.ELECTRON_RUN_AS_NODE;

const name = '<img src=x onerror=alert(1)>';
const defaultScene = trioScene();
const defaultName = defaultScene.meta.name;
const definition = structuredClone(defaultScene);
definition.meta.name = name;
definition.meta.description = 'A local test scene';
definition.elements = definition.elements.filter((e) => e.part !== 'ball');
definition.elements[0].layout = { x: 0.4, y: -0.3, z: 0.7, scale: 1.45, rotation: 60, rotationX: -30, rotationY: 45, flipX: true };
definition.elements[0].layer = { name: 'Lead ring', locked: true };
definition.elements.find((item) => item.part === 'piano').layer = { hidden: true };
definition.elements[1].layout = { scale: 0.75, flipY: true };
definition.elements.find((element) => element.part === 'record').layout = { x: -0.8 };
definition.elements.push({ id: 'vocal-ribbon', type: 'ribbon', source: 'vocals.envFast', length: 3.6, width: 0.36, layout: { z: 0.3 } });
definition.elements.push({ ...definition.elements.at(-1), id: 'hidden-ribbon', layer: { name: 'Muted ribbon', hidden: true } });
const audioShapes = ['sparks', 'crystals', 'waves'];
for (const shape of audioShapes) definition.elements.push({ id: shape, type: 'audio-shape', shape, source: 'drums.envFast' });
definition.stage.exposure = 0.75;
const valid = path.join(files, 'valid.soundscape.json');
const invalid = path.join(files, 'invalid.soundscape.json');
const oversized = path.join(files, 'too-big.soundscape.json');
const other = path.join(files, 'other.soundscape.json');
const pulse = path.resolve(import.meta.dirname, '../../docs/scene-format/examples/pulse-halo.soundscape.json');
const exported = path.join(files, 'exported.soundscape.json');
writeFileSync(valid, JSON.stringify(definition));
writeFileSync(invalid, JSON.stringify({ ...definition, version: 42 }));
writeFileSync(oversized, 'x'.repeat(256 * 1024 + 1));
writeFileSync(other, JSON.stringify({ ...definition, elements: definition.elements.filter((e) => e.type === 'garden'),
  meta: { ...definition.meta, name: 'Second scene' } }));

let app;
try {
  app = await electron.launch({ args: [desktop], env });
  const page = await app.firstWindow();
  const choose = (filename) => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, filename);
  const menu = (id) => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
  const waitScene = (name) => page.waitForFunction((value) =>
    window.soundscape?.renderedFrame.number > 0 && window.soundscape.sceneName === value, name);

  await choose(path.resolve(audioFile));
  await page.locator('[data-start="import"]').click();
  await waitScene(defaultName);
  assert.ok(await page.evaluate(() => !!window.soundscape.vocal.sceneLight));
  await page.waitForFunction(() => window.soundscape.analysis === 'instant');
  const defaultObjects = await page.evaluate(() => window.soundscape.world.children.length);

  for (const [file, reason] of [[invalid, 'update the player'], [oversized, '256 KB']]) {
    await choose(file);
    await menu('importScene');
    await page.waitForFunction((reason) => document.querySelector('.toast.show')?.textContent.includes(reason), reason);
    assert.equal(await page.evaluate(() => window.soundscape.sceneName), defaultName);
  }
  await page.locator('.toast.show').waitFor({ state: 'hidden' });

  await choose(valid);
  await menu('importScene');
  const preview = page.locator('dialog.scene-preview');
  await preview.waitFor();
  assert.ok((await preview.textContent()).includes(name));
  assert.equal(await preview.locator('img').count(), 0);
  assert.ok((await preview.textContent()).includes('guitar-strings'));
  await page.screenshot({ path: path.join(out, 'scene-import-preview.png') });
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await preview.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.soundscape.sceneName), defaultName);

  await page.evaluate(() => window.soundscape.player.seek(3));
  await menu('importScene');
  await preview.getByRole('button', { name: 'Apply Scene' }).click();
  await waitScene(name);
  assert.equal(await page.evaluate(() => window.soundscape.player.position()), 3);
  assert.equal(await page.evaluate(() => window.soundscape.world.children.length), defaultObjects + audioShapes.length - 1);
  assert.ok(await page.evaluate(() => {
    const { world, view } = window.soundscape;
    return !world.getObjectByName('hidden-ribbon') && view.sprites.parent === null;
  }), 'hidden freeform and built-in layers are not drawn');
  assert.equal(await page.evaluate(() => window.soundscape.scene.exposure.value), 0.75);
  assert.ok(await page.evaluate(() => {
    const { vocal, beams, record } = window.soundscape;
    const ring = vocal.mesh;
    const scale = ring.parent.scale.toArray();
    const origin = ring.getWorldPosition(ring.position.clone());
    return scale.join(',') === '-1.45,1.45,1.45' && Math.abs(ring.parent.rotation.z + Math.PI / 3) < 1e-6 &&
      Math.abs(ring.parent.rotation.x + Math.PI / 6) < 1e-6 && Math.abs(ring.parent.rotation.y - Math.PI / 4) < 1e-6 &&
      Math.abs(origin.x - ring.position.x - 0.4) < 1e-6 && Math.abs(origin.y - ring.position.y + 0.3) < 1e-6 &&
      Math.abs(origin.z - ring.position.z - 0.7) < 1e-6 &&
      beams.root.parent.scale.y === -0.75 && Math.abs(record.mesh.parent.position.x + 0.8) < 1e-6;
  }), 'the rendered ring, beams and record have their imported layer transforms');
  const ribbonY = await page.evaluate(() => window.soundscape.world.getObjectByName('vocal-ribbon').geometry.attributes.position.array[1]);
  const shapeState = (shapes) => shapes.map((shape) => {
    const mesh = window.soundscape.world.getObjectByName(shape);
    return { count: mesh.count, pose: Array.from(mesh.instanceMatrix.array.slice(0, 16)) };
  });
  const shapesBefore = await page.evaluate(shapeState, audioShapes);
  await page.evaluate(() => window.soundscape.player.seek(4));
  await page.waitForFunction(() => window.soundscape.renderedFrame.time === 4);
  assert.notEqual(await page.evaluate(() => window.soundscape.world.getObjectByName('vocal-ribbon').geometry.attributes.position.array[1]), ribbonY);
  const shapesAfter = await page.evaluate(shapeState, audioShapes);
  for (const [i, shape] of audioShapes.entries()) {
    assert.ok(shapesBefore[i].count > 0, shape);
    assert.notDeepEqual(shapesAfter[i].pose, shapesBefore[i].pose, shape);
  }
  await page.evaluate(() => window.soundscape.setTune('sceneParam:vocalGain', 1.5));
  await page.evaluate(() => window.soundscape.setTune('exposure', 0.5));

  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, exported);
  await menu('exportScene');
  await page.waitForFunction(() => document.querySelector('.toast.show')?.textContent === 'Scene exported');
  assert.deepEqual(JSON.parse(readFileSync(exported, 'utf8')), definition);

  await choose(other);
  await menu('importScene');
  await preview.getByRole('button', { name: 'Apply Scene' }).click();
  await waitScene('Second scene');
  assert.ok(await page.evaluate(() => {
    const { vocal, vocal2, guitarRing, beams, colourValues } = window.soundscape;
    return !vocal && !vocal2 && !guitarRing && !beams && colourValues().vocals.length === 3;
  }), 'a scene can omit the vocal, guitar and beam components');
  await page.evaluate(() => {
    window.soundscape.sim.updateRenderData = () => { throw new Error('Injected scene renderer failure'); };
  });
  await waitScene(name);
  await page.waitForFunction(() => document.querySelector('.toast.show')?.textContent.includes('Previous scene restored'));
  await page.waitForFunction(() => Math.abs(window.soundscape.vocal.sceneGain.value - 1.5) < 1e-6);
  assert.equal(await page.evaluate(() => window.soundscape.scene.exposure.value), 0.5);

  await choose(pulse);
  await menu('importScene');
  await preview.getByText('Pulse Halo', { exact: true }).waitFor();
  await preview.getByRole('button', { name: 'Apply Scene' }).click();
  await waitScene('Pulse Halo');
  await page.waitForFunction(() => window.soundscape.analysis === 'instant');
  assert.equal(await page.evaluate(() => window.soundscape.world.children.length), 3);
  await menu('exportScene');
  await page.waitForFunction(() => document.querySelector('.toast.show')?.textContent === 'Scene exported');
  assert.deepEqual(JSON.parse(readFileSync(exported, 'utf8')), JSON.parse(readFileSync(pulse, 'utf8')));
  await menu('restoreScene');
  await waitScene(defaultName);
  await page.evaluate(() => {
    window.soundscape.sim.updateRenderData = () => { throw new Error('Default scene renderer failure'); };
  });
  await page.waitForFunction(() => document.querySelector('.toast.show')?.textContent.includes('Scene rendering stopped'));
  assert.equal(await page.evaluate(() => window.soundscape.sceneName), defaultName);
  console.log('PASS scene files: native dialogs, preview, cancel, import, export, Pulse Halo, preferences, rollback, reset');
} finally {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(files, { recursive: true, force: true });
}
