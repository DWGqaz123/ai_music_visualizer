// NetEase end to end in the real app, with a mock NetEase server (no account, no cookie of anyone's) and
// the mock MVSEP: QR login, search, a VIP song refused with its reason, a free song played with the
// instant layer, its deep analysis with the stems kept in their own store, reopening from that store,
// deleting the store, logging out.
//   node test/netease-e2e.mjs <outDir> <song audio> <stems dir of that song (as for deep-e2e.mjs)>
// Needs the web dev server (cd web && npx vite) and uv.

import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { startMockMvsep } from './mock-mvsep.mjs';

const [out, songFile, stemsDir] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const desktopDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ok = (cond, msg) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);

// --- mock NetEase: the library's functions as POST /<name> (sources/netease/api.js httpApi) ---
const COOKIE = 'MUSIC_U=mock-session-value; __csrf=mock';
const SONGS = [
  { id: 101, name: 'Flame (free)', ar: [{ name: 'Test Band' }], al: { name: 'Mock Album' }, dt: 209000, fee: 8, privilege: { st: 0, pl: 320000 } },
  { id: 102, name: 'Flame (VIP)', ar: [{ name: 'Test Band' }], al: { name: 'Mock Album' }, dt: 200000, fee: 1, privilege: { st: 0, pl: 0 } },
  { id: 103, name: 'Flame (gone)', ar: [{ name: 'Other' }], al: { name: '' }, dt: 100000, fee: 0, privilege: { st: -200, pl: 0 } },
];
const calls = [];
let checks = 0;
const ne = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/audio/101') {
    res.writeHead(200, { 'content-type': 'audio/flac' });
    return createReadStream(songFile).pipe(res);
  }
  const name = url.pathname.slice(1);
  const p = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString() || '{}');
  calls.push({ name, cookie: p.cookie ?? null, id: p.id ?? null });
  const json = (b) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(b)));
  const self = `http://127.0.0.1:${ne.address().port}`;
  switch (name) {
    case 'login_qr_key': return json({ code: 200, data: { code: 200, unikey: 'mock-key' } });
    case 'login_qr_create': return json({ code: 200, data: { qrurl: 'https://music.163.com/login?codekey=mock-key', qrimg: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>').toString('base64') } });
    case 'login_qr_check': checks++; return json(checks < 2 ? { code: 801 } : checks < 3 ? { code: 802 } : { code: 803, cookie: COOKIE });
    case 'login_status': return json({ data: { profile: p.cookie === COOKIE ? { nickname: 'Mock Listener', userId: 1 } : null } });
    case 'logout': return json({ code: 200 });
    case 'cloudsearch': return json({ code: 200, result: { songs: SONGS.filter((s) => s.name.toLowerCase().includes(String(p.keywords).toLowerCase())) } });
    case 'song_detail': { const s = SONGS.find((x) => String(x.id) === String(p.ids)); return json({ songs: [s], privileges: [s.privilege] }); }
    case 'song_url_v1': {
      const id = Number(p.id);
      if (id === 101) return json({ data: [{ id, url: `${self}/audio/101`, type: 'flac', fee: 8, code: 200, freeTrialInfo: null }] });
      return json({ data: [{ id, url: null, fee: SONGS.find((s) => s.id === id).fee, code: 404 }] });
    }
    case 'lyric': return json({ lrc: { lyric: '' } });
    default: res.writeHead(404).end();
  }
});
await new Promise((r) => ne.listen(0, '127.0.0.1', r));
const mvsep = await startMockMvsep(stemsDir);

const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-netease-e2e-'));
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData, SOUNDSCAPE_MVSEP_API: mvsep.base, SOUNDSCAPE_NETEASE_API: `http://127.0.0.1:${ne.address().port}` };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [desktopDir], env });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1280, height: 760 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && console.log('      page console:', m.text()));
const settle = () => page.waitForFunction(() => window.soundscape && !window.soundscape.falling, null, { timeout: 60000 });
const toastHas = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.toast.show')?.textContent ?? ''), re.source, { timeout: 20000 });
const toast = () => page.evaluate(() => document.querySelector('.toast.show')?.textContent ?? '');
await settle();
await page.click('.hud-close');

// the NetEase tab, logged out
await page.click('.sw-pill');
await page.click('.sw-tab[data-tab="netease"]');
await page.waitForSelector('.ne-account');
ok(/Not logged in/.test(await page.textContent('.ne-account')), `logged out: "${(await page.textContent('.ne-account')).trim()}"`);
await page.screenshot({ path: path.join(out, 'netease-tab.png') });

// QR login (the mock confirms on the third check, 2 s apart)
await page.click('[data-ne="login"]');
await page.waitForSelector('.ne-qr img');
ok(true, `QR code shown: "${await page.textContent('.ne-qr-text')}"`);
await page.screenshot({ path: path.join(out, 'netease-qr.png') });
await toastHas(/Logged in to NetEase as Mock Listener/);
await page.waitForSelector('.ne-account');
ok(/Mock Listener/.test(await page.textContent('.ne-account')), 'logged in: the account name in the tab');
ok(!(await page.evaluate(() => document.documentElement.outerHTML.includes('mock-session-value'))), 'the cookie is not in the page');

// search
await page.fill('.ne-query', 'flame');
await page.click('.ne-search button');
await page.waitForFunction(() => document.querySelectorAll('.sw-item').length === 3, null, { timeout: 10000 });
const items = await page.$$eval('.sw-item', (els) => els.map((e) => e.querySelector('.sw-title').textContent + ' | ' + e.querySelector('.sw-tags').textContent));
ok(items.length === 3 && /VIP/.test(items[1]) && /unavailable/.test(items[2]), `search results: ${items.join(' ; ')}`);
ok(calls.filter((c) => c.name === 'cloudsearch').every((c) => c.cookie === COOKIE), 'search sent with the session');
await page.screenshot({ path: path.join(out, 'netease-results.png') });

// a VIP song: not played, the reason shown, the old song stays
const before = await page.evaluate(() => window.soundscape.song.id);
await page.click('.sw-item[data-key="netease:102"]');
await toastHas(/needs NetEase VIP/);
await settle();
ok((await page.evaluate(() => window.soundscape.song.id)) === before, `VIP song refused: "${await toast()}"`);

// the free song: played with the instant layer
await page.click('.sw-pill');
await page.click('.sw-item[data-key="netease:101"]');
await page.waitForFunction(() => window.soundscape.song.id === 'netease:101' && window.soundscape.analysis === 'instant', null, { timeout: 60000 });
await settle();
const urlCalls = calls.filter((c) => c.name === 'song_url_v1');
ok(urlCalls.map((c) => c.id).join() === '102,102,102,101' && urlCalls.every((c) => c.cookie === COOKIE), `play URLs asked with the session, the VIP song at each quality level (${urlCalls.map((c) => c.id).join(', ')}), nothing else tried`);
await page.evaluate(async () => { await window.soundscape.player.seek(30); await window.soundscape.player.play(); });
await page.waitForTimeout(1500);
ok(await page.evaluate(() => window.soundscape.player.playing && window.soundscape.player.time() > 30), 'the NetEase song plays, instant layer');
ok(!existsSync(path.join(userData, 'restricted')), 'nothing of the audio stored while only playing');

// deep analysis: key + notice, analyse
await page.click('.deep-toggle');
await page.fill('.deep-key', 'test-key');
await page.click('[data-act="saveKey"]');
await page.click('[data-act="noticeYes"]');
await toastHas(/key saved/);
await page.click('[data-act="analyse"]');
for (let i = 0; i < 1200 && (await page.evaluate(() => window.soundscape.analysis)) !== 'deep'; i++) await page.waitForTimeout(250);
ok((await page.evaluate(() => window.soundscape.analysis)) === 'deep', `deep layer in use (MVSEP jobs ${mvsep.jobs.map((j) => j.sep).join(', ')})`);
const store = path.join(userData, 'restricted', 'netease', '101', 'web');
const cache = path.join(userData, 'features', 'netease-101');
ok(existsSync(path.join(store, 'mix.m4a')) && existsSync(path.join(store, 'audio.json')), `stems kept in their own store: ${readdirSync(store).join(' ')}`);
ok(readdirSync(cache).join() === 'features', 'the features cache holds only the analysis');
const work = path.join(tmpdir(), 'soundscape-deep');
ok(!existsSync(work) || readdirSync(work).length === 0, 'work folder (with the fetched audio) empty afterwards');
const panel = await page.textContent('.tune.deep');
ok(/NetEase stems: [\d.]+ MB · 1 song/.test(panel) && /Keep stems of NetEase songs/.test(panel), 'the Deep panel shows the NetEase stems and their switch');

// reopen: from the stored stems (stem mute works), no new play URL needed
const urlsBefore = calls.filter((c) => c.name === 'song_url_v1').length;
await page.evaluate(() => window.soundscape.switchTo('stop-this-flame'));
await settle();
await page.evaluate(() => window.soundscape.switchTo('netease:101'));
await settle();
const re = await page.evaluate(() => ({ analysis: window.soundscape.analysis, stems: window.soundscape.player.stemIds }));
ok(re.analysis === 'deep' && re.stems.includes('vocals'), `reopened: ${re.analysis}, stems ${re.stems.join(' ')}`);
ok(calls.filter((c) => c.name === 'song_url_v1').length === urlsBefore, 'played from the stored stems');
await page.click('.mixer-chip[data-id="vocals"]');
await page.waitForTimeout(1500);
ok(await page.evaluate(() => !window.soundscape.player.audible('vocals')), 'vocals muted through the stem strip');
await page.screenshot({ path: path.join(out, 'netease-deep.png') });

// delete the store: the features stay, the song plays from NetEase again
await page.evaluate(() => document.querySelectorAll('.tune').forEach((b) => (b.hidden = true)));
await page.click('.deep-toggle');
await page.waitForSelector('[data-act="clearStore"]');
await page.click('[data-act="clearStore"]');
await toastHas(/NetEase stems deleted/);
ok(!existsSync(path.join(userData, 'restricted', 'netease')) && existsSync(path.join(cache, 'features', 'deep.json')), 'store deleted, analysis kept');
await page.evaluate(() => window.soundscape.switchTo('stop-this-flame'));
await settle();
await page.evaluate(() => window.soundscape.switchTo('netease:101'));
await settle();
const re2 = await page.evaluate(() => ({ analysis: window.soundscape.analysis, stems: window.soundscape.player.stemIds.length }));
ok(re2.analysis === 'deep' && re2.stems === 0 && calls.filter((c) => c.name === 'song_url_v1').length === urlsBefore + 1, 'without stems: the deep analysis on the NetEase audio, no stem strip');

// log out
await page.click('.sw-pill');
await page.click('.sw-tab[data-tab="netease"]');
await page.click('[data-ne="logout"]');
await toastHas(/Logged out/);
ok(!existsSync(path.join(userData, 'netease', 'account.json')) && calls.some((c) => c.name === 'logout' && c.cookie === COOKIE), 'logged out: NetEase told, the session file gone');
const recent = await page.$$eval('.sw-item .sw-title', (els) => els.map((e) => e.textContent));
ok(recent.length === 3 || recent.includes('Flame (free)'), `list after logout: ${recent.join(', ')}`);

ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
ne.close();
mvsep.close();
rmSync(userData, { recursive: true, force: true });
