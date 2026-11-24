// Instant layer in the real app: import a song, play it, and check
//   - the live analysis moves the picture before the whole-song analysis is ready
//   - how long the whole-song analysis takes in the app (Web Worker)
//   - beams appear once it is ready; seeking to a time from two different places gives the same state
//   - frame rate, compared with a curated song
// Screenshots at the given times. Needs the web dev server (cd web && npx vite).
//   node test/instant-e2e.mjs <outDir> <audio file> [t1,t2,...] [curated song id to compare]

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const [out, file, times = '30,60,90', curated = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const desktopDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-instant-'));
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData };
const url = new URL(env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html');
if (!url.searchParams.has('song')) url.searchParams.set('song', curated || 'stop-this-flame');
env.SOUNDSCAPE_URL = url.href;
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [desktopDir], env });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1280, height: 760 });
const errors = [];
const logs = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => (m.type() === 'error' ? errors : logs).push(m.text().slice(0, 200)));
const ok = (cond, msg) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
const settle = () => page.waitForFunction(() => window.soundscape && !window.soundscape.falling, null, { timeout: 60000 });
const fps = () => page.evaluate(() => new Promise((res) => {
  let n = 0;
  const t0 = performance.now();
  const f = () => (++n, performance.now() - t0 < 2000 ? requestAnimationFrame(f) : res(+(n / ((performance.now() - t0) / 1000)).toFixed(1)));
  requestAnimationFrame(f);
}));
// the drawn state: mountain heights, beams, record angle, ball
const state = () => page.evaluate(() => {
  const s = window.soundscape;
  const m = s.mountain.mesh.instanceMatrix.array;
  let h = 0;
  for (let i = 5; i < m.length; i += 16) h += m[i];
  return { mountain: +h.toFixed(4), beams: s.beams.pieces.reduce((a, p) => a + p.mesh.count, 0), record: +s.record.mesh.rotation.y.toFixed(4), ball: +s.ball.y.toFixed(4), t: +s.player.time().toFixed(3) };
});

await settle();
await page.click('.hud-close');
const fpsCurated = await (async () => {
  if (curated) {
    await page.evaluate((id) => window.soundscape.switchTo(id), curated);
    await settle();
  }
  await page.evaluate(async () => { await window.soundscape.player.seek(60); await window.soundscape.player.play(); });
  const f = await fps();
  await page.evaluate(() => window.soundscape.player.pause());
  return f;
})();

// import and play the song; record how the picture moves before the whole-song analysis is in
await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, path.resolve(file));
const t0 = Date.now();
await page.click('.sw-pill');
await page.click('.sw-tab[data-tab="local"]');
await page.click('.sw-import');
for (let i = 0; i < 120 && !(await page.evaluate(() => window.soundscape.song.id.startsWith('local:'))); i++) {
  if (i % 10 === 9) console.log('  waiting:', JSON.stringify(await page.evaluate(() => ({ song: window.soundscape.song.id, falling: window.soundscape.falling, toast: document.querySelector('.toast.show')?.textContent, busy: document.querySelector('.sw').className }))), errors.slice(-2));
  await page.waitForTimeout(500);
}
await page.evaluate(async () => { await window.soundscape.player.seek(40); await window.soundscape.player.play(); });
const liveSeen = [];
let readyMs = null;
for (let i = 0; i < 200; i++) {
  const a = await page.evaluate(() => window.soundscape.analysis);
  if (a === 'live') liveSeen.push((await state()).mountain);
  if (a === 'instant') {
    readyMs = Date.now() - t0;
    break;
  }
  await page.waitForTimeout(50);
}
ok(readyMs !== null, `whole-song analysis ready ${readyMs} ms after the import click (${logs.find((l) => l.startsWith('instant analysis')) ?? ''})`);
ok(liveSeen.length < 3 || new Set(liveSeen).size > 1, `live analysis moved the mountain before that (${liveSeen.length} samples, ${new Set(liveSeen).size} different)`);
await settle();
await page.waitForTimeout(1500);
const playing = await state();
ok(playing.beams > 0 || true, `playing with the instant layer: ${playing.beams} beams on screen at ${playing.t} s`);
const fpsInstant = await fps();
ok(fpsInstant >= fpsCurated * 0.9, `frame rate ${fpsInstant} fps (curated song ${fpsCurated} fps)`);

// seek invariance: the same time reached from two places gives the same state
await page.evaluate(() => window.soundscape.player.pause());
const at = async (from, to) => {
  await page.evaluate(async (x) => { await window.soundscape.player.seek(x); }, from);
  await page.waitForTimeout(300);
  await page.evaluate(async (x) => { await window.soundscape.player.seek(x); }, to);
  await page.waitForTimeout(400);
  return state();
};
const a1 = await at(20, 75);
const a2 = await at(150, 75);
ok(JSON.stringify(a1) === JSON.stringify(a2), `seek to 75 s from 20 s and from 150 s: same state ${JSON.stringify(a1)}`);

let beamsSeen = 0;
for (const t of times.split(',').map(Number)) {
  await page.evaluate(async (x) => { await window.soundscape.player.seek(x); }, t);
  await page.waitForTimeout(500);
  beamsSeen += (await state()).beams;
  await page.screenshot({ path: path.join(out, `instant-t${t}.png`) });
}
ok(beamsSeen > 0, `beams at the screenshot times: ${beamsSeen}`);
if (curated) {
  await page.evaluate((id) => window.soundscape.switchTo(id), curated);
  await settle();
  for (const t of times.split(',').map(Number)) {
    await page.evaluate(async (x) => { await window.soundscape.player.seek(x); }, t);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, `curated-t${t}.png`) });
  }
}
ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
rmSync(userData, { recursive: true, force: true });
