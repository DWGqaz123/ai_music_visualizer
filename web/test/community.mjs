// node web/test/community.mjs [outDir] (with a community build or dev server running)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PerspectiveCamera, Vector3 } from 'three';
import { templateScene } from '../src/scene/templates.js';
import { parseScene } from '../src/scene/validate.js';

const url = process.env.SOUNDSCAPE_COMMUNITY_URL ?? 'http://127.0.0.1:5322/';
const out = process.argv[2] ?? path.join(import.meta.dirname, '../e2e-out/community');
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});

async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  assert.match(file.suggestedFilename(), /\.soundscape\.json$/);
  return parseScene(await readFile(await file.path(), 'utf8'));
}

async function drag(page, x, y, toX, toY) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 6 });
  await page.mouse.up();
}

async function setNumber(page, name, value) {
  const input = page.getByLabel(name, { exact: true });
  await input.fill(String(value));
  await input.press('Tab');
}

async function addLayer(page, name) {
  await page.getByRole('button', { name: '+ Add element', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add element' }).getByText(name, { exact: true }).click();
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const errors = [];
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  const gallery = await context.newPage();
  await gallery.goto(url);
  await gallery.getByRole('heading', { name: 'Garden trio' }).waitFor();
  await gallery.getByRole('heading', { name: 'Pulse Halo' }).waitFor();
  assert.equal(await gallery.locator('.template-card').count(), 2);
  await gallery.screenshot({ path: path.join(out, 'gallery.png'), fullPage: true });

  const search = gallery.getByRole('searchbox');
  await search.fill('bass peaks');
  await gallery.getByRole('heading', { name: 'Pulse Halo' }).waitFor({ state: 'hidden' });
  await search.fill('nonexistent scene');
  await gallery.getByText('No templates match').waitFor();
  await search.clear();

  await gallery.getByRole('link', { name: 'Preview Garden trio' }).click();
  await gallery.getByRole('button', { name: 'Play demo' }).waitFor({ timeout: 60000 });
  await gallery.goto(url);
  const pulse = gallery.locator('.template-card').filter({ hasText: 'Pulse Halo' });
  assert.deepEqual(await download(gallery, pulse.getByRole('button', { name: 'Download' })), templateScene('pulse-halo'));
  await pulse.getByRole('link', { name: 'Preview Pulse Halo' }).click();
  await gallery.getByRole('button', { name: 'Play demo' }).waitFor({ timeout: 60000 });
  await gallery.getByRole('button', { name: 'Play demo' }).click();
  await gallery.getByRole('button', { name: 'Pause demo' }).waitFor();
  await gallery.waitForFunction(() => document.querySelector('#preview-time').valueAsNumber > 2.2);
  await gallery.getByRole('button', { name: 'Pause demo' }).click();
  await gallery.screenshot({ path: path.join(out, 'pulse-preview.png') });

  await gallery.goto(url);
  await gallery.locator('.template-card').filter({ hasText: 'Pulse Halo' }).getByRole('link', { name: 'Edit template' }).click();
  await gallery.getByRole('button', { name: 'Bass halo', exact: true }).waitFor();
  assert.equal(await gallery.getByLabel('Scene name').inputValue(), 'Pulse Halo');
  await gallery.screenshot({ path: path.join(out, 'workbench.png') });
  await gallery.getByRole('navigation').getByRole('link', { name: 'Explore' }).click();
  await gallery.getByRole('link', { name: 'Create scene' }).click();
  await gallery.getByText('Add a layer to start').waitFor();
  await gallery.getByRole('button', { name: '+ Add element', exact: true }).click();
  const palette = gallery.getByRole('dialog', { name: 'Add element' });
  assert.equal(await palette.locator('.palette-option').count(), 14);
  await gallery.screenshot({ path: path.join(out, 'element-palette.png') });
  await palette.getByText('Harmonic ring', { exact: true }).click();
  const { x, y, width, height } = await gallery.locator('#stage').boundingBox();
  const scale = Math.min(width / 9, height / 6);
  const center = { x: x + width / 2, y: y + height * 0.65 - 1.15 * scale };
  const moved = { x: center.x + scale, y: center.y - 0.5 * scale };
  const undo = gallery.getByRole('button', { name: 'Undo', exact: true });
  const redo = gallery.getByRole('button', { name: 'Redo', exact: true });
  const lockRing = gallery.getByRole('button', { name: 'Lock Ring 1', exact: true });
  await lockRing.click();
  await drag(gallery, center.x, center.y, moved.x, moved.y);
  assert.equal(await gallery.getByLabel('X offset', { exact: true }).inputValue(), '0');
  await undo.click();
  assert.equal(await lockRing.getAttribute('aria-pressed'), 'false', 'dragging a locked layer adds no history');
  await gallery.getByRole('button', { name: 'Hide Ring 1', exact: true }).click();
  await gallery.getByText('All layers are hidden.').waitFor();
  await undo.click();
  await gallery.getByText('All layers are hidden.').waitFor({ state: 'hidden' });

  await drag(gallery, center.x, center.y, moved.x, moved.y);
  await gallery.keyboard.press('Control+z');
  assert.equal(await gallery.getByLabel('X offset', { exact: true }).inputValue(), '0');
  assert.equal(await gallery.getByLabel('Y offset', { exact: true }).inputValue(), '0');
  await gallery.keyboard.press('Control+Shift+z');
  assert.ok(Math.abs(Number(await gallery.getByLabel('X offset', { exact: true }).inputValue()) - 1) < 0.02);
  const ringHalfW = 1.5 * scale + 7;
  const ringHalfH = 1.5 * (0.68 + 0.18) * scale + 7;
  const rotationHandle = ringHalfH + 22;
  await drag(gallery, moved.x, moved.y - rotationHandle, moved.x + rotationHandle, moved.y);
  const rotationInput = gallery.getByLabel('Rotation (°)', { exact: true });
  const rotation = Number(await rotationInput.inputValue());
  assert.ok(Math.abs(rotation - 90) < 1, 'the rotation handle turns the layer');
  await undo.click();
  assert.equal(await rotationInput.inputValue(), '0');
  await redo.click();
  assert.equal(Number(await rotationInput.inputValue()), rotation);
  await rotationInput.fill('90');
  await rotationInput.press('Tab');
  await drag(gallery, moved.x - ringHalfH, moved.y + ringHalfW, moved.x - 1.5 * ringHalfH, moved.y + 1.5 * ringHalfW);
  const scaleInput = gallery.getByLabel('Scale', { exact: true });
  assert.ok(Math.abs(Number(await scaleInput.inputValue()) - 1.5) < 0.02, 'the scale handle resizes the layer');
  const scaled = await scaleInput.inputValue();
  await undo.click();
  assert.equal(await scaleInput.inputValue(), '1');
  await redo.click();
  assert.equal(await scaleInput.inputValue(), scaled);
  await gallery.getByRole('button', { name: 'Flip horizontally' }).click();

  await gallery.getByRole('button', { name: '3D', exact: true }).click();
  const editor3D = gallery.getByLabel('3D scene editor', { exact: true });
  await editor3D.waitFor();
  const viewport = await editor3D.boundingBox();
  const camera = new PerspectiveCamera(40, viewport.width / viewport.height, 0.1, 80);
  camera.position.set(5.5, 4, 8);
  camera.lookAt(0, 0.9, 0);
  camera.updateMatrixWorld();
  const project = (position) => {
    const point = position.clone().project(camera);
    return [viewport.x + viewport.width * (1 + point.x) / 2,
      viewport.y + viewport.height * (1 - point.y) / 2];
  };
  await drag(gallery, ...project(new Vector3(1, 1.65, 0.49)), ...project(new Vector3(1, 1.65, 1.14)));
  const depthInput = gallery.getByLabel('Z offset', { exact: true });
  const depth = await depthInput.inputValue();
  assert.ok(Math.abs(Number(depth) - 0.65) < 0.08,
    'the blue axis handle moves the layer in depth');
  await undo.click();
  assert.equal(await depthInput.inputValue(), '0');
  await redo.click();
  assert.equal(await depthInput.inputValue(), depth);
  await setNumber(gallery, 'Z offset', 1.25);
  await gallery.getByRole('button', { name: 'Rotate', exact: true }).click();
  assert.equal(await gallery.getByRole('button', { name: 'Rotate', exact: true }).getAttribute('aria-pressed'), 'true');
  const pivot = new Vector3(1, 1.65, 1.25);
  const eye = camera.position.clone().sub(pivot);
  const radius = eye.length() * 1.9 * Math.tan(Math.PI / 9) * 0.76 / 8;
  const arc = (angle) => project(pivot.clone().add(new Vector3(radius * Math.sin(angle), 0, radius * Math.cos(angle))));
  const bearing = Math.atan2(eye.x, eye.z) + 0.58;
  await drag(gallery, ...arc(bearing), ...arc(bearing + 0.5));
  const yawInput = gallery.getByLabel('Y rotation (°)', { exact: true });
  const yaw = await yawInput.inputValue();
  assert.ok(Math.abs(Number(yaw)) > 8,
    'the green rotation ring turns the layer around Y');
  await undo.click();
  assert.equal(await yawInput.inputValue(), '0');
  await redo.click();
  assert.equal(await yawInput.inputValue(), yaw);
  await setNumber(gallery, 'X rotation (°)', -25);
  await setNumber(gallery, 'Y rotation (°)', 32);
  await setNumber(gallery, 'Z rotation (°)', 90);
  await gallery.screenshot({ path: path.join(out, 'workbench-3d.png') });
  await gallery.getByRole('button', { name: '2D', exact: true }).click();

  await gallery.getByLabel('Scene name').fill('Community test');
  await gallery.getByLabel('Audio input').selectOption('vocals.envFast');
  await addLayer(gallery, 'Kick flash');
  await gallery.getByRole('button', { name: 'Flip vertically' }).click();
  await gallery.getByLabel('Rotation (°)', { exact: true }).fill('-35');
  await gallery.getByLabel('Rotation (°)', { exact: true }).press('Tab');
  await addLayer(gallery, 'Summit ball');
  await gallery.getByRole('button', { name: 'Block mountain', exact: true }).waitFor();
  await addLayer(gallery, 'Ribbon');
  await setNumber(gallery, 'Width', 0.48);
  await gallery.getByLabel('Audio input').selectOption('drums.envFast');
  await gallery.getByRole('button', { name: '3D', exact: true }).click();
  await gallery.getByLabel('3D scene editor', { exact: true }).waitFor();
  await setNumber(gallery, 'Z offset', -0.65);
  await addLayer(gallery, 'Piano rings');
  await gallery.screenshot({ path: path.join(out, 'workbench-elements.png') });
  for (const label of ['Guitar string rings', 'Drum beams', 'Record', 'Saxophone horn', 'Lyrics']) {
    await addLayer(gallery, label);
  }
  await gallery.getByRole('button', { name: '2D', exact: true }).click();
  const edited = await download(gallery, gallery.getByRole('button', { name: 'Export scene' }));
  assert.equal(edited.meta.name, 'Community test');
  assert.equal(edited.elements.length, 11);
  assert.equal(edited.elements.filter((e) => e.part === 'mountain').length, 1);
  const ribbon = edited.elements.find((e) => e.type === 'ribbon');
  assert.deepEqual({ source: ribbon.source, width: ribbon.width, z: ribbon.layout.z },
    { source: 'drums.envFast', width: 0.48, z: -0.65 });
  assert.equal(edited.elements[0].light.args[1].args[0].signal, 'vocals.envFast');
  const ring = edited.elements[0];
  assert.deepEqual(ring.transform.position, [0, 1.15, 0], 'the authored position is retained');
  assert.ok(Math.abs(ring.layout.x - 1) < 0.02 && Math.abs(ring.layout.y - 0.5) < 0.02, 'drag updates the exported offset');
  assert.equal(ring.layout.rotation, 90);
  assert.equal(ring.layout.z, 1.25);
  assert.equal(ring.layout.rotationX, -25);
  assert.equal(ring.layout.rotationY, 32);
  assert.ok(Math.abs(ring.layout.scale - 1.5) < 0.02);
  assert.equal(ring.layout.flipX, true);
  assert.deepEqual(edited.elements[1].layout, { flipY: true, rotation: -35 });
  await gallery.reload();
  await gallery.getByRole('button', { name: 'Ring 1', exact: true }).waitFor();
  assert.equal(await gallery.getByLabel('Scene name').inputValue(), 'Community test');
  assert.equal(await gallery.getByRole('button', { name: 'Flip horizontally' }).getAttribute('aria-pressed'), 'true');
  await gallery.screenshot({ path: path.join(out, 'workbench-transforms.png') });

  const [draft] = await Promise.all([
    gallery.waitForEvent('popup'),
    gallery.getByRole('link', { name: 'Preview' }).click(),
  ]);
  await draft.getByRole('heading', { name: 'Community test' }).waitFor();
  await draft.getByRole('button', { name: 'Play demo' }).waitFor({ timeout: 60000 });
  await draft.screenshot({ path: path.join(out, 'element-preview.png') });
  await draft.close();

  await gallery.getByRole('button', { name: 'Ring 1', exact: true }).click();
  const layerName = gallery.getByLabel('Layer name', { exact: true });
  await layerName.fill('Lead halo');
  await gallery.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const copyButton = gallery.getByRole('button', { name: 'Lead halo copy', exact: true });
  await copyButton.waitFor();
  assert.equal(await copyButton.getAttribute('aria-pressed'), 'true');
  await undo.click();
  assert.equal(await copyButton.count(), 0);
  assert.equal(await layerName.inputValue(), 'Lead halo');
  await undo.click();
  assert.equal(await layerName.inputValue(), 'Ring 1');
  await redo.click();
  await redo.click();
  assert.equal(await layerName.inputValue(), 'Lead halo copy');
  const source = gallery.getByLabel('Audio input');
  await source.selectOption('bass.envFast');
  await undo.click();
  assert.equal(await source.inputValue(), 'vocals.envFast');
  await redo.click();
  assert.equal(await source.inputValue(), 'bass.envFast');
  const color = gallery.getByLabel('Color', { exact: true });
  await color.fill('#ffaabb');
  await undo.click();
  assert.equal(await color.inputValue(), '#b6a4ff');
  await redo.click();
  assert.equal(await color.inputValue(), '#ffaabb');
  const hideCopy = gallery.getByRole('button', { name: 'Hide Lead halo copy', exact: true });
  const lockCopy = gallery.getByRole('button', { name: 'Lock Lead halo copy', exact: true });
  await hideCopy.click();
  await lockCopy.click();
  assert.equal(await layerName.isDisabled(), true);
  assert.equal(await gallery.getByRole('button', { name: 'Remove layer' }).isDisabled(), true);
  await undo.click();
  assert.equal(await layerName.isDisabled(), false);
  await undo.click();
  assert.equal(await hideCopy.getAttribute('aria-pressed'), 'false');
  await redo.click();
  await redo.click();
  const managed = await download(gallery, gallery.getByRole('button', { name: 'Export scene' }));
  assert.deepEqual(managed.elements[1].layer, { name: 'Lead halo copy', hidden: true, locked: true });
  assert.notEqual(managed.elements[1].id, managed.elements[0].id);
  assert.equal(managed.elements[0].color, '#b6a4ff');
  await gallery.screenshot({ path: path.join(out, 'layer-management.png') });
  await lockCopy.click();
  await gallery.getByRole('button', { name: 'Remove layer' }).click();
  assert.equal(await copyButton.count(), 0);
  await undo.click();
  assert.equal(await hideCopy.getAttribute('aria-pressed'), 'true');
  await redo.click();
  assert.equal(await copyButton.count(), 0);
  await undo.click();
  await layerName.fill('Secondary halo');
  await layerName.press('Tab');
  assert.equal(await redo.isDisabled(), true, 'a new edit clears the redo branch');
  await gallery.reload();
  await gallery.getByRole('button', { name: 'Secondary halo', exact: true }).waitFor();
  assert.equal(await gallery.getByRole('button', { name: 'Hide Secondary halo' }).getAttribute('aria-pressed'), 'true');

  await gallery.goto(new URL('workbench.html?scene=pulse-halo&view=3d', url).href);
  await gallery.getByLabel('3D scene editor', { exact: true }).waitFor();
  await addLayer(gallery, 'Orbiting sparks');
  await gallery.getByLabel('Audio input').selectOption('vocals.envFast');
  await addLayer(gallery, 'Crystal fan');
  await setNumber(gallery, 'X offset', -1.65);
  await setNumber(gallery, 'Z offset', -1.1);
  await setNumber(gallery, 'Scale', 0.75);
  await addLayer(gallery, 'Pulse waves');
  await setNumber(gallery, 'Y offset', -0.4);
  await setNumber(gallery, 'Z offset', -0.5);
  await gallery.screenshot({ path: path.join(out, 'new-elements-workbench.png') });

  const expanded = await download(gallery, gallery.getByRole('button', { name: 'Export scene' }));
  assert.deepEqual(expanded.elements.filter((e) => e.type === 'audio-shape').map((e) => [e.shape, e.source]), [
    ['sparks', 'vocals.envFast'], ['crystals', 'bass.envFast'], ['waves', 'drums.envFast'],
  ]);
  const [expandedPreview] = await Promise.all([
    gallery.waitForEvent('popup'),
    gallery.getByRole('link', { name: 'Preview' }).click(),
  ]);
  await expandedPreview.getByRole('button', { name: 'Play demo' }).waitFor({ timeout: 60000 });
  await expandedPreview.getByRole('button', { name: 'Play demo' }).click();
  await expandedPreview.waitForFunction(() => document.querySelector('#preview-time').valueAsNumber > 2.75);
  await expandedPreview.getByRole('button', { name: 'Pause demo' }).click();
  await expandedPreview.screenshot({ path: path.join(out, 'new-elements-preview.png') });
  await expandedPreview.close();

  // music connections: a ring's brightness on the kick, its thickness on the beat (scene format v1)
  await gallery.evaluate(() => localStorage.removeItem('soundscape-workbench:v0:new'));
  await gallery.goto(new URL('workbench.html?scene=new', url).href);
  await addLayer(gallery, 'Harmonic ring');
  const rows = gallery.locator('.connection-row');
  assert.deepEqual(await rows.allInnerTexts(), ['Bass · loudness, fast\n→\nBrightness']);
  await gallery.getByLabel('Audio input').selectOption('events:drums.kick.onsets');
  await gallery.getByLabel('Add connection').selectOption('thickness');
  await gallery.getByLabel('Audio input').selectOption('phase:beat');
  await setNumber(gallery, 'Output to', 0.05);
  const outputTo = gallery.getByLabel('Output to', { exact: true });
  await undo.click();
  assert.equal(await outputTo.inputValue(), '0.026');
  await redo.click();
  assert.equal(await outputTo.inputValue(), '0.05');
  assert.equal(await gallery.getByLabel('Add connection').selectOption('ripple').then(() => rows.count()), 3);
  await gallery.getByRole('button', { name: 'Remove Ripple connection' }).click();
  await gallery.screenshot({ path: path.join(out, 'connections-workbench.png') });
  const connected = await download(gallery, gallery.getByRole('button', { name: 'Export scene' }));
  assert.equal(connected.version, 1);
  assert.equal(connected.elements[0].light, 1);
  assert.deepEqual(connected.elements[0].drive.map((d) => [d.target, d.source, d.out]), [
    ['brightness', { events: 'drums.kick.onsets', attack: 0.01, decay: 0.3 }, [0.15, 1.15]],
    ['thickness', { phase: 'beat' }, [0.008, 0.05]],
  ]);
  await gallery.reload();
  await rows.first().waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['Kick hits\n→\nBrightness', 'Beat\n→\nThickness']);
  const [connectedPreview] = await Promise.all([
    gallery.waitForEvent('popup'),
    gallery.getByRole('link', { name: 'Preview' }).click(),
  ]);
  await connectedPreview.getByRole('button', { name: 'Play demo' }).waitFor({ timeout: 60000 });
  await connectedPreview.screenshot({ path: path.join(out, 'connections-preview.png') });
  await connectedPreview.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS community gallery, WebGPU demo, 2D and 3D workbench, edit history, layer management and export');
} finally {
  await browser.close();
}
