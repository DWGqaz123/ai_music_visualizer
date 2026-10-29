// End-to-end check in real Chrome (WebGL2 + Web Audio):
//   - page loads without console errors
//   - 3 pause/resume cycles: position frozen while paused, continuous after resume
//   - 3 seeks: sim offset/velocity cleared on seek (no leftover shockwave), clock lands on target
//   - screenshots at a few musical moments
// Usage: node test/e2e.mjs [url] [outDir]

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5322/';
const out = process.argv[3] ?? 'e2e-out';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

await page.goto(url);
await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
};
const wait = (ms) => page.waitForTimeout(ms);
const pos = () => page.evaluate(() => window.soundscape.player.position());
// max |offset| and |velocity| across all particles, read back from the GPU
const simMax = () =>
  page.evaluate(() => {
    const { sim } = window.soundscape;
    const r = sim.renderer;
    const n = sim.size;
    const buf = new Float32Array(n * n * 4);
    const res = {};
    for (const [k, v] of [['offset', sim.offVar], ['velocity', sim.velVar]]) {
      r.readRenderTargetPixels(sim.gpu.getCurrentRenderTarget(v), 0, 0, n, n, buf);
      let m = 0;
      for (let i = 0; i < buf.length; i += 4) m = Math.max(m, Math.hypot(buf[i], buf[i + 1], buf[i + 2]));
      res[k] = m;
    }
    return res;
  });

const gl = await page.evaluate(() => {
  const g = window.soundscape.sim.renderer.getContext();
  const ext = g.getExtension('WEBGL_debug_renderer_info');
  return ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
});
console.log('GPU:', gl);
await page.screenshot({ path: `${out}/00-loaded.png` });

// --- 3 pause/resume cycles, starting inside the drum section ---
await page.evaluate(() => window.soundscape.player.seek(26));
await page.evaluate(() => window.soundscape.player.play());
for (let i = 0; i < 3; i++) {
  await wait(1200);
  await page.evaluate(() => window.soundscape.player.pause());
  const p0 = await pos();
  await wait(700);
  const p1 = await pos();
  check(`pause ${i + 1}: frozen while paused`, Math.abs(p1 - p0) < 1e-9, `p=${p0.toFixed(3)}`);
  await page.evaluate(() => window.soundscape.player.play());
  await wait(400);
  const p2 = await pos();
  check(`resume ${i + 1}: continues from paused position`, p2 >= p0 && p2 - p0 < 0.5, `+${(p2 - p0).toFixed(3)} s after 0.4 s`);
}
await page.screenshot({ path: `${out}/01-drums-playing.png` });
const live = await simMax();
check('sim is excited during drums', live.offset > 1e-3, `max|offset|=${live.offset.toFixed(4)}`);

// --- 3 seeks (paused, so the cleared state can be read back) ---
for (const target of [50.0, 12.0, 33.3]) {
  await page.evaluate(() => window.soundscape.player.pause());
  await page.evaluate((t) => window.soundscape.player.seek(t), target);
  await wait(150); // a few frames: reset happens on the first frame after seek
  const s = await simMax();
  const p = await pos();
  check(`seek ${target}: clock at target`, Math.abs(p - target) < 1e-6, `p=${p.toFixed(3)}`);
  check(`seek ${target}: no leftover offset/velocity`, s.offset === 0 && s.velocity === 0, JSON.stringify(s));
  await page.screenshot({ path: `${out}/02-seek-${target}.png` });
  await page.evaluate(() => window.soundscape.player.play());
  await wait(900);
  const p2 = await pos();
  check(`seek ${target}: plays on from target`, p2 > target && p2 - target < 1.2, `p=${p2.toFixed(3)}`);
}

// chorus moment
await page.evaluate(() => window.soundscape.player.seek(52));
await wait(1500);
await page.screenshot({ path: `${out}/03-chorus.png` });
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0;
  const t0 = performance.now();
  const f = () => (++n < 120 ? requestAnimationFrame(f) : res((n * 1000) / (performance.now() - t0)));
  requestAnimationFrame(f);
}));
console.log(`fps (headless): ${fps.toFixed(1)}`);

check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
