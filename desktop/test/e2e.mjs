// End-to-end check of the desktop app with a built renderer or a SOUNDSCAPE_URL test server.
//   node test/e2e.mjs <outDir> <file.mp3> <file.m4a> ...
// The open-file dialog is replaced so the "Import audio files…" button imports the given files.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const [out = 'e2e-out', ...files] = process.argv.slice(2);
if (!files.length) throw new Error('usage: node test/e2e.mjs <outDir> <audio files...>');
const fixture = process.env.SOUNDSCAPE_E2E_FIXTURE === '1';
mkdirSync(out, { recursive: true });
const desktopDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-e2e-'));
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = env.SOUNDSCAPE_PACKAGED_APP;
if (executablePath) {
  delete env.SOUNDSCAPE_URL;
  env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
}
const bundled = !env.SOUNDSCAPE_URL;

const app = await electron.launch({ ...(executablePath ? { executablePath } : { args: [desktopDir] }), env });
const page = await app.firstWindow();
const errors = [];
const httpRequests = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
page.on('request', (req) => { if (/^https?:/.test(req.url())) httpRequests.push(req.url()); });
let failed = false;
const ok = (cond, msg) => {
  failed ||= !cond;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
};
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

const firstRunImport = page.locator('[data-start="import"]');
await firstRunImport.waitFor();
ok(await page.locator('[data-start="netease"]').isVisible(), 'first run offers a local import and NetEase login');
ok(await page.evaluate(() => !window.soundscape && !document.querySelector('#app canvas')), 'the guide waits for a song before starting the garden');
ok(await page.evaluate(() => !!window.soundscapeDesktop && typeof require === 'undefined' && typeof process === 'undefined'), 'desktop bridge present, no Node in the page');
if (bundled) {
  ok(await page.evaluate(() => location.href === 'soundscape://app/garden.html' && isSecureContext), 'the built renderer runs on its own secure local origin');
  await page.evaluate(() => window.soundscapeDesktop.player.save({ v: 1, current: 'stop-this-flame' }));
  await page.reload();
  await firstRunImport.waitFor();
  ok(await page.locator('[data-start="netease"]').isVisible(), 'a saved curated song returns to the first-song guide');
}
await page.click('[data-start="lang"]');
ok((await firstRunImport.textContent()).includes('导入'), 'the first-run guide supports Chinese');
await page.click('[data-start="lang"]');
await page.screenshot({ path: path.join(out, 'first-run.png') });

// import through the button, with the dialog answering our files
await app.evaluate(({ dialog }) => {
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
});
await firstRunImport.click();
ok(await firstRunImport.isVisible(), 'cancelling import keeps the guide open');
await app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
}, files.map((f) => path.resolve(f)));
await firstRunImport.click();
await settle();
const firstSong = (await state()).key;
ok(firstSong.startsWith('local:') && !await firstRunImport.isVisible(), 'the first import opens a local song and dismisses the guide');
await page.waitForFunction(() => window.soundscape.analysis === 'instant');
ok(true, 'the instant-analysis Worker loads and runs');
ok(await page.evaluate(async () => (await window.soundscapeDesktop.player.load())?.current) === firstSong, 'the first song is saved before the player is ready');
if (bundled) {
  await page.evaluate(async () => {
    const player = window.soundscapeDesktop.player;
    const state = await player.load();
    const items = [...state.queue.items, { key: 'stop-this-flame', title: 'Stop This Flame' }];
    await player.save({ ...state, queue: { ...state.queue, items } });
  });
}
await page.reload();
await settle();
ok((await state()).key === firstSong && !await firstRunImport.isVisible(), 'the next launch restores the song without the guide');
if (bundled) {
  const keys = await page.evaluate(() => window.soundscape.playback.queue.items.map((song) => song.key));
  ok(keys.length === files.length && keys.every((key) => key.startsWith('local:')), 'restoring a mixed queue keeps its local songs');
}
await openLibrary();
await page.click('.sw-tab[data-tab="local"]');
const listed = await page.evaluate(() => [...document.querySelectorAll('.lib-section')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()));
ok(listed.some((t) => t.startsWith('My files') && t.endsWith(String(files.length))), `My files lists ${files.length} songs (${listed.join(' / ')})`);
if (bundled) ok(!listed.some((t) => t.startsWith('Curated')), 'the desktop build library excludes curated songs');

for (const [i, f] of files.entries()) {
  if (i > 0) {
    await openLibrary();
    await page.click('.sw-tab[data-tab="local"]');
    await page.locator('.sw-item').nth(files.length - 1 - i).click(); // newest first
    await settle();
  }
  await page.evaluate(() => window.soundscape.player.play());
  await page.waitForFunction(() => window.soundscape.player.time() > 0.6);
  const s = await state();
  ok(s.key.startsWith('local:') && s.playing && s.t > 0.5 && s.finite && !s.stemStrip,
    `${path.basename(f)}: plays (t ${s.t} s of ${s.duration} s), finite picture, no stem strip`);
  if (fixture) {
    await page.waitForFunction(() => window.soundscape.lyricWall.lyrics?.lines.length === 2);
    ok(true, 'the imported lyric timeline reaches the garden');
  }
  await page.screenshot({ path: path.join(out, `imported-${i}.png`) });
  await page.evaluate(() => window.soundscape.player.pause());
  const pausedAt = await page.evaluate(async () => {
    const s = window.soundscape;
    const at = s.player.time();
    const frame = s.renderedFrame.number;
    await new Promise(requestAnimationFrame);
    return { at, frame };
  });
  await page.waitForFunction(({ at, frame }) => {
    const s = window.soundscape;
    return s.renderedFrame.number > frame && s.renderedFrame.time === at && !s.player.playing;
  }, pausedAt);
  ok(true, 'pausing holds the audio and render clocks');
}

if (!bundled) {
  await page.evaluate(() => window.soundscape.switchTo('love-never-felt-so-good'));
  await settle();
  const target = fixture ? 2.03 : 60;
  const frame = await page.evaluate(async (t) => {
    const s = window.soundscape;
    const before = s.renderedFrame.number;
    await s.player.seek(t);
    return before;
  }, target);
  await page.waitForFunction(({ target, frame }) => {
    const s = window.soundscape;
    return s.renderedFrame.number > frame && s.renderedFrame.time === target;
  }, { target, frame });
  const c = await state();
  ok(c.key === 'love-never-felt-so-good' && c.beams > 0 && c.stemStrip && c.finite, `back to a curated song: ${c.beams} beams at ${target}s, stem strip shown`);
  await page.screenshot({ path: path.join(out, 'curated.png') });
}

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

if (bundled) ok(!httpRequests.length, `local playback makes no renderer HTTP requests${httpRequests.length ? ': ' + httpRequests.join(' | ') : ''}`);
ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
rmSync(userData, { recursive: true, force: true });
if (failed) process.exitCode = 1;
