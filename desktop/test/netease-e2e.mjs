// NetEase end to end in the real app, with a mock NetEase server (no account, no cookie of anyone's) and
// the mock MVSEP: login on a mock NetEase login page in its own window, search, a VIP song refused with its reason, a free song played with the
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
const ok = (cond, msg) => {
  if (!cond) process.exitCode = 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
};

// --- mock NetEase: the library's functions as POST /<name> (sources/netease/api.js httpApi) ---
// a call carries the session (the web login hands over all the page's cookies, in any order)
const session = (c) => /(^|;\s*)MUSIC_U=mock-session-value(;|$)/.test(c ?? '');
const SONGS = [
  { id: 101, name: 'Flame (free)', ar: [{ name: 'Test Band' }], al: { name: 'Mock Album' }, dt: 209000, fee: 8, privilege: { st: 0, pl: 320000 } },
  { id: 102, name: 'Flame (VIP)', ar: [{ name: 'Test Band' }], al: { name: 'Mock Album' }, dt: 200000, fee: 1, privilege: { st: 0, pl: 0 } },
  { id: 103, name: 'Flame (gone)', ar: [{ name: 'Other' }], al: { name: '' }, dt: 100000, fee: 0, privilege: { st: -200, pl: 0 } },
];
const calls = [];
let blockPlayback = false;
let loginPageMissing = true;
const ne = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/login') {
    if (loginPageMissing) {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<title>404</title><p>The login page is unavailable.</p>');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end('<!doctype html><title>NetEase login (mock)</title><p>Logging in…</p><script>setTimeout(() => { document.cookie = "MUSIC_U=mock-session-value; path=/"; document.cookie = "__csrf=mock; path=/"; }, 1500);</script>');
  }
  if (url.pathname === '/audio/101') {
    res.writeHead(200, { 'content-type': 'audio/flac' });
    return createReadStream(songFile).pipe(res);
  }
  const name = url.pathname.slice(1);
  const p = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString() || '{}');
  calls.push({ name, cookie: p.cookie ?? null, id: p.id ?? null, br: p.br ?? null });
  const json = (b) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(b)));
  const self = `http://127.0.0.1:${ne.address().port}`;
  switch (name) {
    case 'login_status': return json({ data: { profile: session(p.cookie) ? { nickname: 'Mock Listener', userId: 1 } : null } });
    case 'logout': return json({ code: 200 });
    case 'cloudsearch': return json({ code: 200, result: { songs: SONGS.filter((s) => s.name.toLowerCase().includes(String(p.keywords).toLowerCase())) } });
    case 'song_detail': { const s = SONGS.find((x) => String(x.id) === String(p.ids)); return json({ songs: [s], privileges: [s.privilege] }); }
    case 'song_url': {
      const id = Number(p.id);
      if (id === 102 && blockPlayback) return json({ code: -460, message: '检测到您的网络环境存在风险，请稍后再试' });
      if (id === 101) return json({ data: [{ id, url: `${self}/audio/101`, type: 'flac', fee: 8, code: 200, freeTrialInfo: null }] });
      return json({ data: [{ id, url: null, fee: SONGS.find((s) => s.id === id).fee, code: 404 }] });
    }
    case 'lyric_new': return json({ lrc: { lyric: '' } });
    case 'user_playlist': return json(session(p.cookie) ? { code: 200, playlist: [
      { id: 501, name: 'Mock Listener喜欢的音乐', trackCount: 2, specialType: 5, creator: { userId: 1 } },
      { id: 502, name: 'Road trip', trackCount: 1, specialType: 0, creator: { userId: 1 } },
      { id: 503, name: 'Someone else’s mix', trackCount: 3, specialType: 0, creator: { userId: 2 } },
    ] } : { code: 301 });
    case 'playlist_track_all': return json(session(p.cookie) ? { code: 200, songs: [SONGS[0], SONGS[1]], privileges: [SONGS[0].privilege, SONGS[1].privilege] } : { code: 301 });
    case 'recommend_songs': return json(session(p.cookie) ? { code: 200, data: { dailySongs: [SONGS[0]] } } : { code: 301 });
    default: res.writeHead(404).end();
  }
});
await new Promise((r) => ne.listen(0, '127.0.0.1', r));
const userData = mkdtempSync(path.join(tmpdir(), 'soundscape-netease-e2e-'));
const work = path.join(userData, 'work');
const mvsep = await startMockMvsep(stemsDir, { workRoot: work });
const env = { ...process.env, SOUNDSCAPE_USER_DATA: userData, SOUNDSCAPE_ISOLATE_WORK: '1', SOUNDSCAPE_MVSEP_API: mvsep.base, SOUNDSCAPE_NETEASE_API: `http://127.0.0.1:${ne.address().port}`, SOUNDSCAPE_NETEASE_LOGIN_URL: `http://127.0.0.1:${ne.address().port}/login` };
env.SOUNDSCAPE_URL ??= 'http://localhost:5322/garden.html';
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [desktopDir], env });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1280, height: 760 });
const errors = [];
page.on('pageerror', (e) => (errors.push(e.message), console.log('      page error:', e.message)));
page.on('console', (m) => m.type() === 'error' && console.log('      page console:', m.text()));
const settle = () => page.waitForFunction(() => window.soundscape && !window.soundscape.falling, null, { timeout: 60000 });
const toastHas = (re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('.toast.show')?.textContent ?? ''), re.source, { timeout: 20000 });
const toast = () => page.evaluate(() => document.querySelector('.toast.show')?.textContent ?? '');
// An upstream 404 reports the page failure and leaves sign-in available for a later attempt.
await page.waitForSelector('[data-start="netease"]');
await page.click('[data-start="netease"]');
await toastHas(/NetEase login page returned HTTP 404/);
ok(app.windows().length === 1 && await page.locator('[data-ne="login"]').isEnabled(), 'a login HTTP 404 reports the status, closes the failed window, and allows retry');

// The mock page is available again and sets a session 1.5 s after opening.
loginPageMissing = false;
const opened = app.waitForEvent('window');
await page.click('[data-ne="login"]');
const loginWin = await opened;
await loginWin.waitForURL('**/login');
ok(/NetEase window/.test(await page.textContent('.ne-account')), 'first run opens the NetEase login window and waits for it');
await page.screenshot({ path: path.join(out, 'netease-login-wait.png') });
await toastHas(/Logged in to NetEase as Mock Listener/);
await page.waitForTimeout(300);
ok(app.windows().length === 1, 'the login window closed itself after the login');
await page.waitForSelector('.ne-account');
ok(/Mock Listener/.test(await page.textContent('.ne-account')), 'logged in: the account name in the tab');
ok(!(await page.evaluate(() => document.documentElement.outerHTML.includes('mock-session-value'))), 'the cookie is not in the page');

const reopened = app.waitForEvent('window');
await page.click('[data-ne="relogin"]');
const reloginWin = await reopened;
await reloginWin.waitForURL('**/login');
await page.waitForFunction(() => document.querySelector('.ne-account')?.textContent.includes('Mock Listener'));
ok(true, 'logging in again opens a fresh official login window');

// the account's music: playlists (liked first, own, collected), a playlist's songs, daily picks
await page.waitForSelector('.ne-pl[data-pl="501"]');
const home = await page.$$eval('.lib-section, .ne-pl .sw-title', (els) => els.map((e) => e.textContent.trim()));
ok(home.join(' | ') === 'Daily picks | Opened here | My playlists 2 | Liked songs | Road trip | Collected 1 | Someone else’s mix', `home: ${home.join(' | ')}`);
await page.click('.ne-pl[data-pl="501"]');
await page.waitForFunction(() => document.querySelectorAll('.sw-item').length === 2, null, { timeout: 10000 });
ok(/Liked songs/.test(await page.textContent('.ne-list-head')), `playlist opened: ${(await page.textContent('.ne-list-head')).replace(/\s+/g, ' ').trim()}`);
await page.screenshot({ path: path.join(out, 'netease-playlist.png') });
await page.click('[data-ne="back"]');
await page.click('[data-ne="daily"]');
await page.waitForFunction(() => /Daily picks/.test(document.querySelector('.ne-list-head')?.textContent ?? '') && document.querySelectorAll('.sw-item').length === 1, null, { timeout: 10000 });
ok(true, 'daily picks listed');
await page.click('[data-ne="back"]');

// search
await page.fill('.ne-query', 'flame');
await page.click('.ne-search button');
await page.waitForFunction(() => document.querySelectorAll('.sw-item').length === 3, null, { timeout: 10000 });
const items = await page.$$eval('.sw-item', (els) => els.map((e) => e.querySelector('.sw-title').textContent + ' | ' + e.querySelector('.sw-tags').textContent));
ok(items.length === 3 && /VIP/.test(items[1]) && /unavailable/.test(items[2]), `search results: ${items.join(' ; ')}`);
ok(calls.filter((c) => c.name === 'cloudsearch').every((c) => session(c.cookie)), 'search sent with the session');
await page.screenshot({ path: path.join(out, 'netease-results.png') });

// Refusing a VIP song leaves the guide open so another song can be selected.
await page.click('.sw-item[data-key="netease:102"]');
await page.waitForFunction(() => /needs NetEase VIP/.test(document.querySelector('.first-run-status')?.textContent));
ok(await page.isVisible('.first-run'), 'the guide stays open after a VIP song is refused');
const vipCalls = calls.filter((c) => c.name === 'song_url');
ok(vipCalls.map((c) => c.br).join() === '320000,192000,128000' && vipCalls.every((c) => c.id === '102' && session(c.cookie)), 'VIP play URLs requested at each bitrate with the session');

// the free song: played with the instant layer
await page.click('.sw-item[data-key="netease:101"]');
await page.waitForFunction(() => window.soundscape?.song.id === 'netease:101' && window.soundscape.analysis === 'instant', null, { timeout: 60000 });
await settle();
await page.click('.hud-close');
ok(calls.some((c) => c.name === 'song_url' && c.id === '101' && c.br === 320_000 && session(c.cookie)), 'the first NetEase song opened using the logged-in session');
await page.evaluate(async () => { await window.soundscape.player.seek(3); await window.soundscape.player.play(); });
await page.waitForTimeout(1500);
ok(await page.evaluate(() => window.soundscape.player.playing && window.soundscape.player.time() > 3), 'the NetEase song plays, instant layer');
ok(!existsSync(path.join(userData, 'restricted')), 'nothing of the audio stored while only playing');

blockPlayback = true;
const playRequests = calls.filter((c) => c.name === 'song_url').length;
await page.evaluate(() => window.soundscape.playback.next());
await toastHas(/temporarily blocked playback \(-460\)/);
await settle();
const kept = await page.evaluate(() => ({ song: window.soundscape.song.id, queue: window.soundscape.playback.queue.index }));
ok(kept.song === 'netease:101' && kept.queue === 0, 'a playback refusal leaves the current song and queue position in place');
ok(calls.filter((c) => c.name === 'song_url').slice(playRequests).map((c) => c.id).join() === '102', 'a -460 triggers one play request, then stops the queue');

// hovering the pill: the song's card flies out to the left and the library unfolds below it, at the list
// the song was chosen from (the search results), its row marked; leaving folds it back
await page.mouse.move(900, 500);
await page.waitForFunction(() => !document.querySelector('.lib').classList.contains('open'), null, { timeout: 5000 });
const pill = await page.$('.sw-pill');
const box = await pill.boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.waitForTimeout(260);
await page.screenshot({ path: path.join(out, 'netease-card-flying.png') });
// (a screenshot here makes the page think the pointer left: put it back on the pill)
await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
await page.waitForSelector('.lib.unfolded', { timeout: 5000 });
await page.waitForTimeout(350);
const card = await page.evaluate(() => ({
  title: document.querySelector('.lib-now-title')?.textContent,
  from: document.querySelector('.lib-from')?.textContent,
  tags: document.querySelector('.lib-card .sw-tags')?.textContent,
  list: document.querySelector('.ne-list-head .sw-title')?.textContent,
  current: document.querySelector('.sw-item.is-current')?.dataset.key,
}));
ok(card.title === 'Flame (free)' && /From Results for “flame”/.test(card.from) && /NetEase/.test(card.tags) && /Results for/.test(card.list) && card.current === 'netease:101', `hover: card ${card.title} (${card.tags}; ${card.from}), library at ${card.list}, current row marked`);
await page.screenshot({ path: path.join(out, 'netease-card.png') });
await page.mouse.move(900, 500);
await page.waitForFunction(() => !document.querySelector('.lib').classList.contains('open'), null, { timeout: 5000 });
ok(true, 'leaving the pill and the card folds it back');
// every time, not only the first: mid-flight the card is still well to the right of its place
const flight = [];
for (let i = 0; i < 2; i++) {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 }); // (a real move, in steps)
  await page.waitForFunction(() => document.querySelector('.lib').classList.contains('flying'), null, { timeout: 10000 });
  await page.waitForTimeout(120);
  const mid = await page.evaluate(() => document.querySelector('.lib-card').getBoundingClientRect().left);
  await page.waitForSelector('.lib.unfolded', { timeout: 5000 });
  await page.waitForTimeout(300);
  const end = await page.evaluate(() => document.querySelector('.lib-card').getBoundingClientRect().left);
  flight.push(Math.round(mid - end));
  await page.mouse.move(900, 500);
  await page.waitForFunction(() => !document.querySelector('.lib').classList.contains('open'), null, { timeout: 5000 });
}
ok(flight.every((d) => d > 50), `the card flies out every time (mid-flight ${flight.join(' / ')} px right of its place)`);

// deep analysis: key + notice, analyse
await page.click('[data-act="deep"]'); // (the player's deep analysis button)
await page.fill('.deep-key', 'test-key');
await page.click('[data-act="saveKey"]');
await page.click('[data-act="noticeYes"]');
await toastHas(/key saved/);
const pausedAt = await page.evaluate(() => {
  const { player } = window.soundscape;
  player.pause();
  return player.position();
});
await page.click('[data-act="analyse"]');
for (let i = 0; i < 1200 && (await page.evaluate(() => window.soundscape.analysis)) !== 'deep'; i++) {
  await (await page.$('.notice-act'))?.click(); // done: the note's "Switch now"
  await page.waitForTimeout(250);
}
ok((await page.evaluate(() => window.soundscape.analysis)) === 'deep', `deep layer in use (MVSEP jobs ${mvsep.jobs.map((j) => j.sep).join(', ')})`);
ok(await page.locator('.mixer-chip[data-id="vocals"]').isVisible(), 'Switch now shows the cached NetEase stems while paused');
ok(await page.evaluate((t) => !window.soundscape.player.playing && window.soundscape.player.position() === t, pausedAt), 'the switch preserves pause and position');
const store = path.join(userData, 'restricted', 'netease', '101', 'web');
const cache = path.join(userData, 'features', 'netease-101');
ok(existsSync(path.join(store, 'mix.m4a')) && existsSync(path.join(store, 'audio.json')), `stems kept in their own store: ${readdirSync(store).join(' ')}`);
ok(readdirSync(cache).join() === 'features', 'the features cache holds only the analysis');
ok(!existsSync(path.join(work, 'netease-101')), 'work folder of this song (with the fetched audio) gone afterwards');
// (the panel redraws after the analysis: wait for it)
const panelOk = await page.waitForFunction(() => /NetEase stems: [\d.]+ MB · 1 song/.test(document.querySelector('.tune.deep')?.textContent ?? '') && /Keep stems of NetEase songs/.test(document.querySelector('.tune.deep').textContent), null, { timeout: 10000 }).then(() => true, () => false);
ok(panelOk, 'the Deep panel shows the NetEase stems and their switch');

// reopen: from the stored stems (stem mute works), no new play URL needed
const urlsBefore = calls.filter((c) => c.name === 'song_url').length;
await page.evaluate(() => window.soundscape.switchTo('stop-this-flame'));
await settle();
await page.evaluate(() => window.soundscape.switchTo('netease:101'));
await settle();
const re = await page.evaluate(() => ({ analysis: window.soundscape.analysis, stems: window.soundscape.player.stemIds }));
ok(re.analysis === 'deep' && re.stems.includes('vocals'), `reopened: ${re.analysis}, stems ${re.stems.join(' ')}`);
ok(calls.filter((c) => c.name === 'song_url').length === urlsBefore, 'played from the stored stems');
await page.click('.mixer-chip[data-id="vocals"]');
await page.waitForTimeout(1500);
ok(await page.evaluate(() => !window.soundscape.player.audible('vocals')), 'vocals muted through the stem strip');
await page.screenshot({ path: path.join(out, 'netease-deep.png') });

// delete the store: the features stay, the song plays from NetEase again
await page.evaluate(() => document.querySelectorAll('.tune').forEach((b) => (b.hidden = true)));
await page.click('[data-act="deep"]'); // (the player's deep analysis button)
await page.waitForSelector('[data-act="clearStore"]');
await page.click('[data-act="clearStore"]');
await toastHas(/NetEase stems deleted/);
ok(!existsSync(path.join(userData, 'restricted', 'netease')) && existsSync(path.join(cache, 'features', 'deep.json')), 'store deleted, analysis kept');
await page.evaluate(() => window.soundscape.switchTo('stop-this-flame'));
await settle();
await page.evaluate(() => window.soundscape.switchTo('netease:101'));
await settle();
const re2 = await page.evaluate(() => ({ analysis: window.soundscape.analysis, stems: window.soundscape.player.stemIds.length }));
ok(re2.analysis === 'deep' && re2.stems === 0, 'after deleting the stems, the cached analysis plays on the NetEase mix');

// log out
await page.click('.sw-pill');
await page.click('.sw-tab[data-tab="netease"]');
await page.click('[data-ne="logout"]');
await toastHas(/Logged out/);
ok(!existsSync(path.join(userData, 'netease', 'account.json')) && calls.some((c) => c.name === 'logout' && session(c.cookie)), 'logged out: NetEase told, the session file gone');
ok(/Log in to see your playlists/.test(await page.textContent('.lib-body')) && !(await page.$('.ne-pl[data-pl]')), 'after logout: no playlists, a hint to log in');
await page.click('[data-ne="recent"]');
await page.waitForFunction(() => /Opened here/.test(document.querySelector('.ne-list-head')?.textContent ?? ''), null, { timeout: 10000 });
const recent = await page.$$eval('.sw-item .sw-title', (els) => els.map((e) => e.textContent));
ok(recent.includes('Flame (free)'), `opened here (kept after logout, titles only): ${recent.join(', ')}`);

ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await app.close();
ne.close();
mvsep.close();
rmSync(userData, { recursive: true, force: true });
