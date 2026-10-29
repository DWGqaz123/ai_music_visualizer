// Grab a burst of screenshots while playing from a given time (for eyeballing
// motion over time). Usage: node test/frames.mjs <start> <count> <outDir> [url] [nohud]

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [start = '29.8', count = '12', out = 'frames-out', url = 'http://localhost:5322/', hud = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
await page.goto(url);
await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });
if (hud === 'nohud') await page.keyboard.press('KeyH');
await page.evaluate((t) => window.soundscape.player.seek(t), Number(start));
await page.evaluate(() => window.soundscape.player.play());
for (let i = 0; i < Number(count); i++) {
  await page.screenshot({ path: `${out}/f${String(i).padStart(2, '0')}.png` });
}
await browser.close();
