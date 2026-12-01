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
// cookies as they may come in (Set-Cookie strings with their attributes, as some clients pass them on)
const RAW_COOKIE = 'MUSIC_U=secret-session; Max-Age=1296000; Expires=Wed, 26 Nov 2036 00:00:00 GMT; Path=/;;__csrf=abc; Max-Age=1296010; Path=/;';
const SONGS = {
  1: { id: 1, name: 'Free Song', tns: ['自由之歌'], ar: [{ name: 'A' }, { name: 'B' }], al: { name: 'Alb' }, dt: 200000, fee: 8, privilege: { st: 0, pl: 320000 } }, // (a made-up Chinese title)
  2: { id: 2, name: 'VIP Song', ar: [{ name: 'C' }], al: { name: 'X' }, dt: 180000, fee: 1, privilege: { st: 0, pl: 0 } },
  3: { id: 3, name: 'Gone', ar: [], al: {}, dt: 100000, fee: 0, privilege: { st: -200, pl: 0 } },
  4: { id: 4, name: 'Preview', ar: [], al: {}, dt: 100000, fee: 1, privilege: { st: 0, pl: 0 } },
  5: { id: 5, name: 'Low Tune', ar: [], al: {}, dt: 100000, fee: 8, privilege: { st: 0, pl: 128000 } }, // free at 128k only
  6: { id: 6, name: 'Risky', ar: [], al: {}, dt: 100000, fee: 0, privilege: { st: 0, pl: 320000 } },
  7: { id: 7, name: 'Sometimes', ar: [], al: {}, dt: 100000, fee: 0, privilege: { st: 0, pl: 320000 } },
};

let expired = false;
let risky = false;
let refusals = 0; // song 7: refused this many times, then given
function fakeApi() {
  const calls = [];
  return {
    calls,
    async call(name, params = {}) {
      calls.push({ name, params });
      switch (name) {
        case 'login_status': return risky ? { code: -460, message: '检测到您的网络环境存在风险' } : { data: { code: 200, profile: params.cookie === COOKIE ? { nickname: 'Listener', userId: 9 } : null } };
        case 'user_account': return risky ? { code: -460 } : { code: 200, profile: params.cookie === COOKIE ? { nickname: 'Listener', userId: 9 } : null };
        case 'logout': return { code: 200 };
        case 'cloudsearch': return { code: 200, result: { songs: Object.values(SONGS).filter((s) => s.name.toLowerCase().includes(params.keywords.toLowerCase())) } };
        case 'song_detail': return { songs: [SONGS[params.ids]], privileges: [SONGS[params.ids].privilege] };
        case 'song_url': {
          if (expired) return { code: 301, message: 'need login' };
          const id = Number(params.id);
          if (id === 1) return { data: [{ id, url: 'https://m.example/1.mp3', type: 'mp3', fee: 8, code: 200, freeTrialInfo: null }] };
          if (id === 4) return { data: [{ id, url: 'https://m.example/4.mp3', type: 'mp3', fee: 1, code: 200, freeTrialInfo: { start: 0, end: 30 } }] };
          if (id === 5) return { data: [params.br === 128_000 ? { id, url: 'https://m.example/5.mp3', type: 'mp3', fee: 8, code: 200, freeTrialInfo: null } : { id, url: null, fee: 8, code: 404 }] };
          if (id === 6) return { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' };
          if (id === 7) return refusals-- > 0 ? { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' } : { data: [{ id, url: 'https://m.example/7.mp3', type: 'mp3', fee: 0, code: 200, freeTrialInfo: null }] };
          return { data: [{ id, url: null, fee: SONGS[id].fee, code: 404 }] };
        }
        // made-up lyrics: song 1 word-timed, song 5 line-timed only, others none
        case 'lyric_new': return Number(params.id) === 1
          ? { code: 200, yrc: { lyric: '{"t":0,"c":[{"tx":"作词: 某人"}]}\n[1000,1000](1000,400,0)星(1400,600,0)光' }, lrc: { lyric: '[00:01.00]星光' } }
          : Number(params.id) === 5 ? { code: 200, lrc: { lyric: '[00:02.00]Low and slow\n[00:04.00]second line' }, tlyric: { lyric: '[00:02.05]低而慢\n[00:07.00]对不上的一行' } } : { code: 200 };
        case 'user_playlist': return params.uid === 9 ? { code: 200, playlist: [
          { id: 11, name: 'Listener喜欢的音乐', trackCount: 2, coverImgUrl: 'https://p.example/11.jpg', specialType: 5, creator: { userId: 9 } },
          { id: 12, name: 'Mine', trackCount: 1, coverImgUrl: null, specialType: 0, creator: { userId: 9 } },
          { id: 13, name: 'Collected', trackCount: 40, specialType: 0, creator: { userId: 77 } },
        ] } : { code: 400 };
        case 'playlist_track_all': return expired ? { code: 301, message: 'need login' } : { code: 200, songs: [SONGS[1], SONGS[2]], privileges: [SONGS[1].privilege, SONGS[2].privilege] };
        case 'recommend_songs': return { code: 200, data: { dailySongs: [{ ...SONGS[5], al: { name: 'D', picUrl: 'https://p.example/5.jpg' } }] } };
        default: throw new Error(name);
      }
    },
  };
}

async function setup(opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'soundscape-netease-test-'));
  const api = fakeApi();
  const fetched = [];
  let time = 0;
  const src = new NeteaseSource(dir, { api, safe: safe(opts.encryption ?? true), fetchAudio: async (url) => (fetched.push(url), Buffer.from('ID3 audio bytes')), now: () => time });
  return { dir, api, src, fetched, advance: (ms) => { time += ms; }, done: () => rm(dir, { recursive: true, force: true }) };
}

test('search without logging in: songs with their artists, album, length and a hint', async () => {
  const { api, src, done } = await setup();
  const songs = await src.list({ query: 'song' });
  assert.deepEqual(songs.map((s) => [s.id, s.title, s.artist, s.duration, s.note]), [['1', 'Free Song', 'A / B', 200, null], ['2', 'VIP Song', 'C', 180, 'VIP']]);
  assert.equal(api.calls.at(-1).params.cookie, undefined);
  assert.deepEqual(songs.map((s) => s.translated), ['自由之歌', null]); // NetEase's own Chinese title, when it has one
  assert.equal((await src.list({ query: 'gone' }))[0].note, null); // without a login NetEase marks most songs unavailable: no hint
  assert.deepEqual(await src.list(), []); // nothing opened yet
  await done();
});

test('login with the web session cookies: checked with NetEase, stored encrypted, used after', async () => {
  const { dir, api, src, done } = await setup();
  assert.deepEqual(await src.status(), { loggedIn: false, nickname: null, encryption: true });
  await assert.rejects(src.loginWithCookie('MUSIC_U=wrong'), /not logged in/);
  assert.equal((await src.status()).loggedIn, false);
  const ok = await src.loginWithCookie(RAW_COOKIE);
  assert.deepEqual(ok, { loggedIn: true, nickname: 'Listener', encryption: true, warning: null });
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
  await assert.rejects(src.loginWithCookie(COOKIE), /keychain/);
  await done();
});

test('plays only the URL NetEase gives the account; otherwise the reason, nothing else is tried', async () => {
  const { api, src, fetched, done } = await setup();
  await src.list({ query: 'o' }); // the songs are known from a search
  const a = await src.audio('1');
  assert.equal(a.data.toString(), 'ID3 audio bytes');
  assert.equal(a.mime, 'audio/mpeg');
  assert.deepEqual(fetched, ['https://m.example/1.mp3']);
  await assert.rejects(src.audio('2'), /needs NetEase VIP: log in first if your account has it \[fee 1; /);
  await assert.rejects(src.audio('3'), /without logging in/);
  await assert.rejects(src.audio('4'), /Only a 30 s preview/); // a preview URL is not played
  assert.deepEqual(fetched, ['https://m.example/1.mp3'], 'no other download was tried');
  // Free only at the standard bitrate.
  await src.audio('5');
  assert.equal(fetched.at(-1), 'https://m.example/5.mp3');
  assert.deepEqual(api.calls.filter((c) => c.name === 'song_url' && c.params.id === '5').map((c) => c.params.br), [320_000, 192_000, 128_000]);
  // NetEase's own refusal is shown as it is
  await assert.rejects(src.audio('6'), { kind: 'risk', message: /NetEase temporarily blocked playback \(-460\)/ });
  // what was played is listed for the tab (titles and ids only)
  assert.deepEqual((await src.list()).map((s) => [s.id, s.title]), [['5', 'Low Tune'], ['1', 'Free Song']]);
  await done();
});

test('logged in: a song with no URL is reported as needing VIP or without copyright', async () => {
  const { src, done } = await setup();
  await src.loginWithCookie(COOKIE);
  await assert.rejects(src.audio('2'), /This song needs NetEase VIP \[fee 1; 320 kbps: code 404, 192 kbps: code 404, 128 kbps: code 404\]$/);
  await assert.rejects(src.audio('3'), /no play URL for this song \(usually copyright or region\) \[fee 0; 320 kbps: code 404, 192 kbps: code 404, 128 kbps: code 404\]/);
  assert.equal((await src.list({ query: 'gone' }))[0].note, 'unavailable'); // the account's own privileges
  // detail of a song not searched for comes from NetEase
  assert.equal((await src.songDetail('2')).title, 'VIP Song');
  await done();
});

test("the account's playlists, a playlist's songs and the daily picks (logged in only)", async () => {
  const { src, done } = await setup();
  await assert.rejects(src.playlists(), /Log in to NetEase first/);
  await src.loginWithCookie(COOKIE);
  const lists = await src.playlists();
  assert.deepEqual(lists.map((l) => [l.id, l.count, l.mine, l.liked]), [['11', 2, true, true], ['12', 1, true, false], ['13', 40, false, false]]);
  const songs = await src.playlist('11');
  assert.deepEqual(songs.map((x) => [x.id, x.title, x.note]), [['1', 'Free Song', null], ['2', 'VIP Song', 'VIP']]);
  assert.equal((await src.songDetail('2')).title, 'VIP Song', 'known from the playlist');
  const daily = await src.daily();
  assert.deepEqual(daily.map((x) => [x.id, x.cover]), [['5', 'https://p.example/5.jpg']]);
  expired = true;
  await assert.rejects(src.playlist('11'), /login has expired/);
  expired = false;
  await done();
});

test('a web login NetEase will not confirm (risk control) is kept, and the account is asked for later', async () => {
  const { src, done } = await setup();
  risky = true;
  const r = await src.loginWithCookie(COOKIE);
  assert.equal(r.loggedIn, true);
  assert.match(r.warning, /did not confirm the account \(-460 检测到您的网络环境存在风险\)/);
  await assert.rejects(src.playlists(), /did not confirm the account/);
  risky = false;
  assert.equal((await src.playlists()).length, 3, 'asked again: the account is known now');
  assert.equal((await src.status()).nickname, 'Listener');
  await done();
});

test('risk control pauses URL requests for every song and permits a later explicit attempt', async () => {
  const { api, src, fetched, advance, done } = await setup();
  await src.loginWithCookie(COOKIE);
  const urls = () => api.calls.filter((c) => c.name === 'song_url').map((c) => `${c.params.id}/${c.params.br}`);
  refusals = 1;
  await assert.rejects(src.audio('7'), { kind: 'risk', message: /Try again in 60 s/ });
  await assert.rejects(src.audio('1'), { kind: 'risk' });
  advance(40_000);
  await assert.rejects(src.audio('7'), { kind: 'risk', message: /Try again in 20 s/ });
  assert.deepEqual(urls(), ['7/320000']);
  assert.deepEqual(fetched, []);
  advance(20_000);
  const [a, b] = await Promise.all([src.audio('7'), src.audio('7')]);
  assert.equal(a, b, 'concurrent opens share the same request and download');
  assert.equal(a.data.toString(), 'ID3 audio bytes');
  assert.deepEqual(urls(), ['7/320000', '7/320000']);
  // the same song again (a deep analysis of what is playing): from memory, nothing asked
  await src.audio('7');
  assert.deepEqual(urls(), ['7/320000', '7/320000']);
  assert.equal(fetched.length, 1);
  await done();
});

test('a new song reports whether its play request or audio download timed out', async (t) => {
  const { api, src, done } = await setup();
  t.after(done);
  const call = api.call.bind(api);
  api.call = async (name, params) => {
    if (name === 'song_url') throw new Error('The NetEase request timed out.');
    return call(name, params);
  };
  await assert.rejects(src.audio('1'), { kind: 'network', message: 'The NetEase request timed out.' });

  api.call = call;
  src.fetchAudio = async () => { throw new DOMException('Aborted', 'TimeoutError'); };
  await assert.rejects(src.audio('1'), { kind: 'network', message: 'The NetEase audio download timed out.' });
  src.fetchAudio = async () => Buffer.from('audio');
  assert.equal((await src.audio('1')).data.toString(), 'audio');
});

test('an expired or unreadable stored login asks for a fresh session', async () => {
  const { dir, api, src, done } = await setup();
  await src.loginWithCookie(COOKIE);
  const unreadable = new NeteaseSource(dir, { api, safe: { ...safe(), decryptString() { throw new Error('Unavailable keychain'); } } });
  assert.deepEqual(await unreadable.status(), { loggedIn: false, nickname: null, encryption: true, expired: true });
  await assert.rejects(unreadable.audio('1'), { kind: 'login', message: /login has expired/ });
  expired = true;
  try {
    await assert.rejects(src.audio('1'), { kind: 'login', message: /login has expired/ });
    await assert.rejects(src.audio('2'), { kind: 'login' });
    assert.equal((await src.status()).expired, true);
    assert.deepEqual(api.calls.filter((c) => c.name === 'song_url').map((c) => c.params.cookie), [COOKIE]);
  } finally {
    expired = false;
  }
  await src.loginWithCookie(COOKIE);
  assert.equal((await src.status()).loggedIn, true);
  await src.audio('1');
  await done();
});

test('lyrics, parsed: word-timed when NetEase has them, else line-timed, else none', async () => {
  const { src, done } = await setup();
  const word = await src.lyrics('1');
  assert.equal(word.timing, 'word');
  assert.deepEqual(word.lines.map((l) => [l.start, l.end, l.text]), [[1, 2, '星光']]); // the credit line dropped
  assert.deepEqual(word.lines[0].words, [{ text: '星', start: 1, end: 1.4 }, { text: '光', start: 1.4, end: 2 }]);
  const line = await src.lyrics('5'); // the last line: 5 s
  assert.equal(line.timing, 'line');
  assert.deepEqual(line.lines.map((l) => [l.start, l.end, l.words.length]), [[2, 4, 3], [4, 9, 2]]);
  assert.deepEqual(line.lines.map((l) => l.translation), ['低而慢', null]); // its translation by time; the line matching none dropped
  assert.equal(await src.lyrics('3'), null);
  await done();
});

test('lyrics are kept on this computer: asked for once per song, "none" too', async () => {
  const { cachedLyrics } = await import('../sources/lyrics-cache.js');
  const dir = await mkdtemp(path.join(tmpdir(), 'soundscape-lyrics-test-'));
  let asked = 0;
  const get = (id, value) => cachedLyrics(dir, 'netease', id, async () => (asked++, value));
  const lyrics = { lines: [{ start: 1, end: 2, text: 'a', words: [] }], timing: 'line' };
  assert.deepEqual(await get('1', lyrics), lyrics);
  assert.deepEqual(await get('1', 'not asked'), lyrics);
  assert.equal(await get('2', null), null);
  assert.equal(await get('2', 'not asked'), null);
  assert.equal(asked, 2);
  // a failure is not kept
  await assert.rejects(cachedLyrics(dir, 'netease', '3', async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await get('3', null), null);
  assert.equal(asked, 3);
  // a copy of another structure version is not used: asked for again, kept in the new one
  assert.deepEqual(await cachedLyrics(dir, 'netease', '1', async () => (asked++, 'new'), 99), 'new');
  assert.equal(asked, 4);
  assert.deepEqual(await cachedLyrics(dir, 'netease', '1', async () => (asked++, 'again'), 99), 'new');
  await rm(dir, { recursive: true, force: true });
});

test('only the NetEase calls this app uses are let through (lyric_new among them)', async () => {
  const { FUNCTIONS } = await import('../sources/netease/api.js');
  assert.ok(FUNCTIONS.includes('lyric_new'));
});
