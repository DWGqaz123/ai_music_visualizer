// Sandbox check + benchmark for web/sandbox/mpm.html in real Chrome (WebGPU / Metal).
// Usage: node test/mpm-bench.mjs [outDir] [url]
// Prints console errors, takes screenshots, and measures GPU throughput
// (ms per simulated + rendered frame) for particle counts x substeps.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const out = process.argv[2] ?? 'mpm-out';
const url = process.argv[3] ?? 'http://localhost:5322/sandbox/mpm.html';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist'],
});
// Retina full screen of a 14" MacBook Pro
const page = await browser.newPage({ viewport: { width: 1512, height: 945 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(`${m.type()}: ${m.text()}`));
const logs = [];
page.on('console', (m) => logs.push(`${m.type()}: ${m.text().slice(0, 300)}`));
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
await page.goto(url);
try {
  await page.waitForFunction(() => window.mpm || document.getElementById('error'), null, { timeout: 45000 });
} catch {
  console.log('TIMEOUT waiting for the sandbox; console:\n' + logs.slice(0, 40).join('\n'));
  await page.screenshot({ path: `${out}/timeout.png` });
  process.exit(1);
}
if (!(await page.evaluate(() => !!window.mpm))) {
  console.log('FAILED to start:', await page.textContent('#error'), errors.slice(0, 5));
  process.exit(1);
}
console.log('rest density (default count):', await page.evaluate(() => window.mpm.params.restDensity));
await page.waitForTimeout(2500);
await page.screenshot({ path: `${out}/settled-default.png` });
await page.evaluate(() => window.mpm.kick());
await page.waitForTimeout(120);
await page.screenshot({ path: `${out}/kick-default.png` });

const rows = [];
for (const count of [32768, 65536, 131072, 262144]) {
  for (const substeps of [1, 2, 4]) {
    const r = await page.evaluate((a) => window.mpm.bench(a), { count, substeps, frames: 120 });
    rows.push(r);
    console.log(`${String(count).padStart(6)} particles  ${substeps} substep(s): ${r.msPerFrame.toFixed(2)} ms/frame = ${r.fps.toFixed(0)} fps   maxSpeed ${r.maxSpeed.toFixed(2)} maxDev ${r.maxDeviation.toFixed(3)} NaN ${r.nan}`);
  }
}
await page.evaluate(() => window.mpm.setCount(131072));
await page.waitForTimeout(2000);
await page.screenshot({ path: `${out}/settled-131k.png` });
console.log(errors.length ? `console: ${errors.slice(0, 8).join(' | ')}` : 'no console errors');
await browser.close();
