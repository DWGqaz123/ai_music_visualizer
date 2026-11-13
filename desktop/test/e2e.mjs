// End-to-end check of the desktop app (real Electron, real page). Needs the web dev server
// (cd web && npx vite) and some audio files of your own; nothing is written outside a temp folder.
//   node test/e2e.mjs <outDir> <file.mp3> <file.m4a> ...
// The open-file dialog is replaced so the "Import audio files…" button imports the given files.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const [out = 'e2e-out', ...files] = process.argv.slice(2);
if (!files.length) throw new Error('usage: node test/e2e.mjs <outDir> <audio files...>');
mkdirSync(out, { recursive: true });
const desktopDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-e2e-'));
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;

const app = await electron.launch({ args: [desktopDir], env });
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
const ok = (cond, msg) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
// the library drawer, unless it is already open (an import opens it; a click on the pill would close it)
const openLibrary = async () => (await page.$('.lib.unfolded')) || (await page.click('.sw-pill'), await page.waitForSelector('.lib.unfolded'));
const settle = () => page.waitForFunction(() => window.soundscape && !window.soundscape.falling, null, { timeout: 30000 });
const state = () => page.evaluate(() => {
  const s = window.soundscape;
  const m = s.mountain.mesh.instanceMatrix.array;
  let finite = Number.isFinite(s.ball.y) && Number.isFinite(s.scene.camera.position.y);
  for (let i = 0; i < m.length; i++) finite &&= Number.isFinite(m[i]);
  return { key: s.song.id, duration: +s.player.duration.toFixed(2), t: +s.player.time().toFixed(2), playing: s.player.playing, finite, beams: s.beams.pieces.reduce((a, p) => a + p.mesh.count, 0), stemStrip: !document.querySelector('.mixer').hidden };
});

await settle();
ok((await state()).key === 'stop-this-flame', 'starts on the curated song');
ok(await page.evaluate(() => !!window.soundscapeDesktop && typeof require === 'undefined' && typeof process === 'undefined'), 'desktop bridge present, no Node in the page');

// import through the button, with the dialog answering our files
await app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
}, files.map((f) => path.resolve(f)));
await openLibrary();
await page.click('.sw-tab[data-tab="local"]');
await page.click('.sw-import');
await page.waitForFunction(() => window.soundscape.song.id.startsWith('local:'), null, { timeout: 30000 });
await settle();
const listed = await page.evaluate(() => [...document.querySelectorAll('.lib-section')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()));
ok(listed.some((t) => t.startsWith('My files') && t.endsWith(String(files.length))), `My files lists ${files.length} songs (${listed.join(' / ')})`);

for (const [i, f] of files.entries()) {
  if (i > 0) {
    await openLibrary();
    await page.click('.sw-tab[data-tab="local"]');
    await page.locator('.sw-item').nth(files.length - 1 - i).click(); // newest first
    await page.waitForTimeout(300);
    await settle();
  }
  await page.evaluate(() => window.soundscape.player.play());
  await page.waitForTimeout(1200);
  const s = await state();
  ok(s.key.startsWith('local:') && s.playing && s.t > 0.5 && s.finite && !s.stemStrip,
    `${path.basename(f)}: plays (t ${s.t} s of ${s.duration} s), finite picture, no stem strip`);
  await page.screenshot({ path: path.join(out, `imported-${i}.png`) });
  await page.evaluate(() => window.soundscape.player.pause());
}

// the curated songs are unchanged
await page.evaluate(() => window.soundscape.switchTo('love-never-felt-so-good'));
await settle();
await page.evaluate(async () => { await window.soundscape.player.seek(60); });
await page.waitForTimeout(500);
const c = await state();
ok(c.key === 'love-never-felt-so-good' && c.beams > 0 && c.stemStrip && c.finite, `back to a curated song: ${c.beams} beams at 1:00, stem strip shown`);
await page.screenshot({ path: path.join(out, 'curated.png') });

// something that is not audio
const bad = path.join(userData, 'notes.txt');
writeFileSync(bad, 'not audio');
await app.evaluate(({ dialog }, p) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
}, bad);
await openLibrary();
await page.click('.sw-tab[data-tab="local"]');
await page.click('.sw-import');
await page.waitForSelector('.toast.show', { timeout: 5000 });
ok((await page.textContent('.toast')).includes('Not a supported audio file'), 'a non-audio file is refused with a message');

ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
rmSync(userData, { recursive: true, force: true });
