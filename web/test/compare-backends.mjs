// Render index.html (WebGL2) and webgpu.html (WebGPU) at the same song times,
// paused right after a seek (offsets cleared, so the picture is home(t) only),
// camera auto-rotation off and HUD hidden; writes the screenshots side by side.
// Usage: node test/compare-backends.mjs <outDir> <t1> [t2 ...]   (BLOOM=<strength> overrides bloom on both, BLOOM_GPU on WebGPU only)
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [out = 'compare-out', ...times] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
for (const [name, path] of [['webgl2', ''], ['webgpu', 'webgpu.html']]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://localhost:5322/${path}`);
  await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });
  await page.evaluate(() => {
    const s = window.soundscape.scene;
    s.controls.autoRotate = false;
    s.resetView();
  });
  const bloomOverride = name === 'webgpu' && process.env.BLOOM_GPU !== undefined ? process.env.BLOOM_GPU : process.env.BLOOM;
  if (bloomOverride !== undefined) {
    await page.evaluate((v) => {
      const b = window.soundscape.scene.bloom;
      if (b.strength?.isNode || b.strength?.value !== undefined) b.strength.value = v;
      else b.strength = v;
    }, Number(bloomOverride));
  }
  if (name === 'webgpu' && process.env.BLOOM_RADIUS_GPU !== undefined) {
    await page.evaluate((v) => (window.soundscape.scene.bloom.radius.value = v), Number(process.env.BLOOM_RADIUS_GPU));
  }
  await page.keyboard.press('KeyH');
  for (const t of times) {
    await page.evaluate((t) => window.soundscape.player.seek(Number(t)), t);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${name}-${t}.png` });
  }
  console.log(name, errors.length ? `errors: ${errors.join(' | ')}` : 'ok');
  await page.close();
}
await browser.close();
