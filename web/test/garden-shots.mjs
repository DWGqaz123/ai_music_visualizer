// Garden screenshots at fixed times with chosen layers hidden.
// Usage: node test/garden-shots.mjs <outDir> <t1,t2,...> [hiddenKeys e.g. "125"] [bloom 0/1] [query e.g. song=<id>]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [out = 'garden-out', times = '35', hide = '', bloom = '1', query = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text()));
await page.goto(`http://localhost:5322/garden.html${query ? `?${query}` : ''}`);
await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });
await page.keyboard.press('KeyH');
for (const k of hide) await page.keyboard.press(`Digit${k}`);
if (bloom === '0') await page.evaluate(() => (window.soundscape.scene.bloom.strength.value = 0));
await page.evaluate(() => (window.soundscape.scene.controls.autoRotate = false));
for (const t of times.split(',')) {
  await page.evaluate((t) => window.soundscape.player.seek(t), Number(t));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/t${t}.png` });
}
await browser.close();
