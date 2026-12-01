// node web/test/scene-preview.mjs [outDir] (with Vite running)
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { previewScene } from '../src/garden/sceneConfig.js';

const out = process.argv[2] ?? path.join(import.meta.dirname, '../e2e-out/pulse-halo');
const address = new URL(process.env.SOUNDSCAPE_URL ?? 'http://127.0.0.1:5322/garden.html');
address.searchParams.set('song', 'stop-this-flame');
address.searchParams.set('scene', 'pulse-halo');
const definition = previewScene('pulse-halo');
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(address.href);
  await page.waitForFunction((name) => window.soundscape?.renderedFrame.number > 0 && window.soundscape.sceneName === name,
    definition.meta.name, { timeout: 60000 });
  const time = await page.evaluate((minStrength) => {
    const { scene, song, world, vocal, beams } = window.soundscape;
    if (world.children.length !== 3 || vocal.mesh.parent !== world || beams.root.parent !== world) {
      throw new Error('Expected two rings and one set of kick flashes');
    }
    scene.controls.autoRotate = false;
    scene.controls.enableDamping = false;
    scene.resetView();
    const hit = song.onsets['drums/kick'].find(({ t, strength }) =>
      t > 2 && strength >= minStrength && song.sampler.sample('vocals', 'level', t) > 0.2);
    return hit.t + 0.04;
  }, definition.elements[2].pieces.kick.minStrength);
  await page.evaluate((t) => window.soundscape.player.seek(t), time);
  await page.waitForFunction((t) => window.soundscape.renderedFrame.time === t &&
    window.soundscape.beams.pieces[0].mesh.count > 0, time);
  const firstLight = await page.evaluate(async () => {
    const { player, vocal } = window.soundscape;
    const light = vocal.sceneLight.value;
    await player.setStem('bass', { mute: true });
    return light;
  });
  await page.waitForFunction((light) => window.soundscape.vocal.sceneLight.value < light, firstLight);
  await page.evaluate(() => window.soundscape.player.setStem('bass', { mute: false }));
  await page.waitForFunction((light) => window.soundscape.vocal.sceneLight.value === light, firstLight);
  await page.screenshot({ path: path.join(out, 'pulse-halo.png'), style: '#app > :not(:first-child), body > :not(#app) { visibility: hidden !important }' });
  assert.deepEqual(errors, [], 'no browser errors');
  console.log('PASS Pulse Halo: browser preset, three elements, kick render and bass response');
} finally {
  await browser.close();
}
