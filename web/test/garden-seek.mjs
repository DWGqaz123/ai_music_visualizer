// Drum disc after seeks: the same song time must give the same picture whatever the
// previous position was (all drum effects are pure functions of t; the ball re-simulates).
// Usage: node test/garden-seek.mjs [outDir]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const out = process.argv[2] ?? 'garden-seek-out';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
await page.goto('http://localhost:5322/garden.html');
await page.waitForFunction(() => window.soundscape, null, { timeout: 60000 });
await page.keyboard.press('KeyH');
// fixed camera: no auto-rotation, no damping drift
await page.evaluate(() => {
  const c = window.soundscape.scene.controls;
  c.autoRotate = false;
  c.enableDamping = false;
  window.soundscape.scene.resetView();
});

async function shotAt(target, from, path) {
  await page.evaluate((t) => window.soundscape.player.seek(t), from);
  await page.waitForTimeout(250);
  await page.evaluate((t) => window.soundscape.player.seek(t), target);
  await page.waitForTimeout(400);
  const state = await page.evaluate(() => {
    const s = window.soundscape;
    return { y: s.ball.y, beams: s.beams.pieces.map((p) => Array.from(p.info.array.slice(0, p.mesh.count * 3))), ripples: s.beams.ripples.count };
  });
  await page.screenshot({ path });
  return { state };
}

// mean pixel difference between two screenshots (0 = identical), via ffmpeg's PSNR filter
function psnr(a, b) {
  const r = spawnSync('ffmpeg', ['-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /average:(inf|[0-9.]+)/.exec(r.stderr);
  return m[1] === 'inf' ? Infinity : Number(m[1]);
}

let ok = true;
for (const [target, froms] of [[10.32, [3, 120]], [47.0, [20, 150]], [52.3, [51, 200]]]) {
  const pa = `${out}/t${target}-from${froms[0]}.png`;
  const pb = `${out}/t${target}-from${froms[1]}.png`;
  const a = await shotAt(target, froms[0], pa);
  const b = await shotAt(target, froms[1], pb);
  const same = JSON.stringify(a.state) === JSON.stringify(b.state);
  const p = psnr(pa, pb);
  const pass = same && p >= 50;
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  t=${target} from ${froms.join(' / ')}: state ${same ? 'equal' : 'differs'}, PSNR ${p === Infinity ? 'inf (identical)' : p.toFixed(1) + ' dB'}`);
  if (!same) console.log(a.state, b.state);
}
await browser.close();
process.exit(ok ? 0 : 1);
