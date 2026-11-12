// NetEase source (sources/netease/) against a fake API: no account, no network.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NeteaseSource } from '../sources/netease/index.js';

// keychain stand-in: "encrypts" by reversing, so the stored text is not the cookie
const safe = (ok = true) => ({
  isEncryptionAvailable: () => ok,
  encryptString: (s) => Buffer.from([...s].reverse().join('')),
  decryptString: (b) => [...b.toString()].reverse().join(''),
});

const COOKIE = 'MUSIC_U=secret-session; __csrf=abc';
// what NetEase really sends after a QR login: Set-Cookie strings with their attributes
const RAW_COOKIE = 'MUSIC_U=secret-session; Max-Age=1296000; Expires=Wed, 26 Nov 2036 00:00:00 GMT; Path=/;;__csrf=abc; Max-Age=1296010; Path=/;';
const SONGS = {
  1: { id: 1, name: 'Free Song', ar: [{ name: 'A' }, { name: 'B' }], al: { name: 'Alb' }, dt: 200000, fee: 8, privilege: { st: 0, pl: 320000 } },
  2: { id: 2, name: 'VIP Song', ar: [{ name: 'C' }], al: { name: 'X' }, dt: 180000, fee: 1, privilege: { st: 0, pl: 0 } },
  3: { id: 3, name: 'Gone', ar: [], al: {}, dt: 100000, fee: 0, privilege: { st: -200, pl: 0 } },
  4: { id: 4, name: 'Preview', ar: [], al: {}, dt: 100000, fee: 1, privilege: { st: 0, pl: 0 } },
  5: { id: 5, name: 'Low Tune', ar: [], al: {}, dt: 100000, fee: 8, privilege: { st: 0, pl: 128000 } }, // free at 128k only
  6: { id: 6, name: 'Risky', ar: [], al: {}, dt: 100000, fee: 0, privilege: { st: 0, pl: 320000 } },
};

function fakeApi() {
  const calls = [];
  let checks = 0;
  return {
    calls,
    async call(name, params = {}) {
      calls.push({ name, params });
      switch (name) {
        case 'login_qr_key': return { code: 200, data: { code: 200, unikey: 'k1' } };
        case 'login_qr_create': return { code: 200, data: { qrurl: 'https://music.163.com/login?codekey=k1', qrimg: 'data:image/png;base64,QR' } };
        case 'login_qr_check': return [{ code: 801 }, { code: 802 }, { code: 803, cookie: RAW_COOKIE }][Math.min(2, checks++)];
        case 'login_status': return { data: { profile: params.cookie === COOKIE ? { nickname: 'Listener', userId: 9 } : null } };
        case 'logout': return { code: 200 };
        case 'cloudsearch': return { code: 200, result: { songs: Object.values(SONGS).filter((s) => s.name.toLowerCase().includes(params.keywords.toLowerCase())) } };
        case 'song_detail': return { songs: [SONGS[params.ids]], privileges: [SONGS[params.ids].privilege] };
        case 'song_url_v1': {
          const id = Number(params.id);
          if (id === 1) return { data: [{ id, url: 'https://m.example/1.mp3', type: 'mp3', fee: 8, code: 200, freeTrialInfo: null }] };
          if (id === 4) return { data: [{ id, url: 'https://m.example/4.mp3', type: 'mp3', fee: 1, code: 200, freeTrialInfo: { start: 0, end: 30 } }] };
          if (id === 5) return { data: [params.level === 'standard' ? { id, url: 'https://m.example/5.mp3', type: 'mp3', fee: 8, code: 200, freeTrialInfo: null } : { id, url: null, fee: 8, code: 404 }] };
          if (id === 6) return { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' };
          return { data: [{ id, url: null, fee: SONGS[id].fee, code: 404 }] };
        }
        case 'lyric': return { lrc: { lyric: '[00:01.00]la' } };
        default: throw new Error(name);
      }
    },
  };
}

async function setup(opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'soundscape-netease-test-'));
  const api = fakeApi();
  const fetched = [];
  const src = new NeteaseSource(dir, { api, safe: safe(opts.encryption ?? true), fetchAudio: async (url) => (fetched.push(url), Buffer.from('ID3 audio bytes')) });
  return { dir, api, src, fetched, done: () => rm(dir, { recursive: true, force: true }) };
}

test('search without logging in: songs with their artists, album, length and a hint', async () => {
  const { api, src, done } = await setup();
  const songs = await src.list({ query: 'song' });
  assert.deepEqual(songs.map((s) => [s.id, s.title, s.artist, s.duration, s.note]), [['1', 'Free Song', 'A / B', 200, null], ['2', 'VIP Song', 'C', 180, 'VIP']]);
  assert.equal(api.calls.at(-1).params.cookie, undefined);
  assert.equal((await src.list({ query: 'gone' }))[0].note, null); // without a login NetEase marks most songs unavailable: no hint
  assert.deepEqual(await src.list(), []); // nothing opened yet
  await done();
});

test('QR login: waiting, scanned, then logged in; the cookie is stored encrypted and used after', async () => {
  const { dir, api, src, done } = await setup();
  assert.deepEqual(await src.status(), { loggedIn: false, nickname: null, encryption: true });
  const qr = await src.qrStart();
  assert.deepEqual(qr, { key: 'k1', image: 'data:image/png;base64,QR' });
  assert.equal((await src.qrCheck('k1')).state, 'waiting');
  assert.equal((await src.qrCheck('k1')).state, 'scanned');
  const ok = await src.qrCheck('k1');
  assert.deepEqual(ok, { state: 'ok', loggedIn: true, nickname: 'Listener', encryption: true });
  assert.equal(await src.cookie(), COOKIE, 'stored without the Set-Cookie attributes');
  const stored = await readFile(path.join(dir, 'netease', 'account.json'), 'utf8');
  assert.ok(!stored.includes('secret-session'), 'the cookie is not stored in clear text');
  assert.ok(!JSON.stringify(await src.status()).includes('secret'), 'the page never sees the cookie');
  // a fresh source (app restart) reads it back and sends it with the calls
  const again = new NeteaseSource(dir, { api, safe: safe(), fetchAudio: async () => Buffer.alloc(1) });
  await again.list({ query: 'free' });
  assert.equal(api.calls.at(-1).params.cookie, COOKIE);
  // log out: NetEase is told, the session file is gone
  assert.equal((await again.logout()).loggedIn, false);
  assert.ok(api.calls.some((c) => c.name === 'logout' && c.params.cookie === COOKIE));
  await assert.rejects(readFile(path.join(dir, 'netease', 'account.json')));
  await done();
});

test('no keychain encryption: no login', async () => {
  const { src, done } = await setup({ encryption: false });
  await assert.rejects(src.qrStart(), /keychain/);
  await done();
});

test('plays only the URL NetEase gives the account; otherwise the reason, nothing else is tried', async () => {
  const { src, fetched, done } = await setup();
  await src.list({ query: 'o' }); // the songs are known from a search
  const a = await src.audio('1');
  assert.equal(a.data.toString(), 'ID3 audio bytes');
  assert.equal(a.mime, 'audio/mpeg');
  assert.deepEqual(fetched, ['https://m.example/1.mp3']);
  await assert.rejects(src.audio('2'), /needs NetEase VIP: log in first if your account has it \[fee 1; /);
  await assert.rejects(src.audio('3'), /without logging in/);
  await assert.rejects(src.audio('4'), /Only a 30 s preview/); // a preview URL is not played
  assert.deepEqual(fetched, ['https://m.example/1.mp3'], 'no other download was tried');
  // free only at the standard level: the levels are tried in turn
  await src.audio('5');
  assert.equal(fetched.at(-1), 'https://m.example/5.mp3');
  // NetEase's own refusal is shown as it is
  await assert.rejects(src.audio('6'), /NetEase refused the request \(-460: 检测到您的网络环境存在风险/);
  // what was played is listed for the tab (titles and ids only)
  assert.deepEqual((await src.list()).map((s) => [s.id, s.title]), [['5', 'Low Tune'], ['1', 'Free Song']]);
  assert.equal(await src.lyrics('1'), '[00:01.00]la');
  await done();
});

test('logged in: a song with no URL is reported as needing VIP or without copyright', async () => {
  const { src, done } = await setup();
  await src.qrStart();
  for (let i = 0; i < 3; i++) await src.qrCheck('k1');
  await assert.rejects(src.audio('2'), /This song needs NetEase VIP \[fee 1; exhigh: code 404, higher: code 404, standard: code 404\]$/);
  await assert.rejects(src.audio('3'), /no play URL for this song \(usually copyright or region\) \[fee 0; exhigh: code 404, higher: code 404, standard: code 404\]/);
  assert.equal((await src.list({ query: 'gone' }))[0].note, 'unavailable'); // the account's own privileges
  // detail of a song not searched for comes from NetEase
  assert.equal((await src.songDetail('2')).title, 'VIP Song');
  await done();
});
