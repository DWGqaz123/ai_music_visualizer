// Compare the song-driven render state after forward and backward seeks.
// Usage: node test/garden-seek.mjs [outDir] (with Vite running)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const out = process.argv[2] ?? 'garden-seek-out';
const url = process.env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html';
const fixture = process.env.SOUNDSCAPE_E2E_FIXTURE === '1';
const first = 'stop-this-flame';
const second = 'love-never-felt-so-good';
mkdirSync(out, { recursive: true });

async function seekRendered(page, time) {
  const number = await page.evaluate(async (t) => {
    const s = window.soundscape;
    const before = s.renderedFrame.number;
    await s.player.seek(t);
    return before;
  }, time);
  await page.waitForFunction(({ time, number }) => {
    const s = window.soundscape;
    const frame = s.renderedFrame;
    return frame.number > number && frame.time === time && frame.song === s.song.id;
  }, { time, number });
}

async function capture(page, target, from, file) {
  await seekRendered(page, from);
  await seekRendered(page, target);
  if (fixture) await page.waitForFunction(() => {
    const { mountain, vocal, view } = window.soundscape;
    return mountain.show.value === 1 && vocal.show.value === 1 && view.show.value === 1;
  });
  const state = await page.evaluate(() => {
    const { ball, beams, mountain, sim } = window.soundscape;
    return {
      y: ball.y,
      beams: beams.pieces.map((p) => Array.from(p.info.array.slice(0, p.mesh.count * 3))),
      ripples: beams.ripples.count,
      columns: Array.from(mountain.mesh.instanceMatrix.array),
      piano: Array.from(sim.view.pianoAct.array),
    };
  });
  await page.screenshot({ path: file, style: '#app > :not(:first-child), body > :not(#app) { visibility: hidden !important }' });
  return state;
}

function compareScreenshots(a, b) {
  const r = spawnSync('ffmpeg', ['-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  return /average:(inf|[0-9.]+)/.exec(r.stderr ?? '')?.[1] ?? 'unavailable';
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const scenes = fixture
    ? [[first, [[2.03, [1, 9]], [7.04, [5, 11]]]], [second, [[3.03, [1, 9]], [8.04, [5, 11]]]]]
    : [[first, [[10.32, [3, 120]], [47, [20, 150]], [52.3, [51, 200]]]],
      [second, [[12, [4, 145]], [47, [20, 160]]]]];

  for (const [song, moments] of scenes) {
    const address = new URL(url);
    address.searchParams.set('song', song);
    await page.goto(address.href);
    await page.waitForFunction(() => window.soundscape?.renderedFrame.number > 0, null, { timeout: 60000 });
    await page.evaluate(() => {
      const { scene } = window.soundscape;
      scene.controls.autoRotate = false;
      scene.controls.enableDamping = false;
      scene.resetView();
    });
    for (const [target, froms] of moments) {
      const pngs = froms.map((from) => path.join(out, `${song}-t${target}-from${from}.png`));
      const a = await capture(page, target, froms[0], pngs[0]);
      const b = await capture(page, target, froms[1], pngs[1]);
      assert.deepEqual(a, b, `${song} at ${target}s: song-driven frame after either seek`);
      assert.ok(Number.isFinite(a.y) && a.columns.every(Number.isFinite), 'finite summit and mountain');
      if (fixture) assert.ok(a.beams[0].length > 0, 'known synthetic kick rendered');
      // Easing based on wall-clock time and GPU rasterization can vary between captures.
      console.log(`PASS  ${song} at ${target}s: state equal (screenshot PSNR ${compareScreenshots(...pngs)})`);
    }
  }

  if (fixture) {
    const recovered = page.evaluate(async () => {
      const s = window.soundscape;
      const original = s.player;
      await original.play();
      const opened = await new Promise((resolve) => {
        if (!s.switchTo('unavailable:fixture', { done: resolve })) throw new Error('song switch refused');
      });
      if (opened || s.player !== original || !s.player.playing || s.falling) throw new Error('original song did not resume');
    });
    await Promise.all([recovered, page.getByText(/Could not play that song/).waitFor()]);
    console.log('PASS  failed open returns to the original playing song');
  }
  assert.deepEqual(errors, [], 'no browser errors');
} finally {
  await browser.close();
}
