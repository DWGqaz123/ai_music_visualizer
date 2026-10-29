// Stress test for the MPM sandbox: maximum impulse settings, repeated hits, check for divergence.
// Usage: node test/mpm-stress.mjs [outDir] [url]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const out = process.argv[2] ?? 'mpm-out';
const url = process.argv[3] ?? 'http://localhost:5322/sandbox/mpm.html';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1512, height: 945 }, deviceScaleFactor: 2 });
await page.goto(url);
await page.waitForFunction(() => window.mpm, null, { timeout: 60000 });

for (const [count, substeps] of [[65536, 1], [131072, 1], [131072, 2], [262144, 2]]) {
  const r = await page.evaluate(async ({ count, substeps }) => {
    const m = window.mpm;
    const u = m.uniforms;
    m.setCount(count);
    m.params.substeps = substeps;
    m.resetToHome();
    Object.assign(m.params, { kickStrength: 40, snareStrength: 40, impulseTau: 0.6, maxSpeed: 6 });
    u.kickStrength.value = 40;
    u.snareStrength.value = 40;
    u.impulseTau.value = 0.6;
    u.maxSpeed.value = 6;
    u.spin.value = 20;
    let worst = { maxSpeed: 0, maxDeviation: 0, nan: 0 };
    // 6 s of hits: kick every 0.25 s, snare every 0.125 s, spin held, frame-by-frame with a 1/60 s step
    for (let block = 0; block < 6; block++) {
      const r = await m.bench({ count, substeps, frames: 60 });
      for (let i = 0; i < 4; i++) m.snare();
      worst = { maxSpeed: Math.max(worst.maxSpeed, r.maxSpeed), maxDeviation: Math.max(worst.maxDeviation, r.maxDeviation), nan: worst.nan + r.nan };
    }
    u.spin.value = 0;
    // release: let it settle for 3 s and measure how far it is from home
    m.uniforms.kickT.value = -100;
    m.uniforms.snareT.value = -100;
    const settled = [];
    for (let i = 0; i < 5; i++) settled.push((await m.bench({ count, substeps, frames: 60, kickEvery: 0 })).maxDeviation);
    const settle = { maxDeviation: settled[settled.length - 1], curve: settled };
    return { worst, settledDeviation: settle.maxDeviation, curve: settle.curve, resets: m.stats.resets };
  }, { count, substeps });
  console.log(`${count} particles, ${substeps} substep(s): worst maxSpeed ${r.worst.maxSpeed.toFixed(2)}, worst |x-home| ${r.worst.maxDeviation.toFixed(3)}, NaN ${r.worst.nan}, |x-home| 1..5 s after release: ${r.curve.map((v) => v.toFixed(3)).join(' ')}`);
}
await page.screenshot({ path: `${out}/after-stress.png` });
await browser.close();
