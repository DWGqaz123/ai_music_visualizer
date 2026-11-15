// NetEase Cloud Music calls, in one place (the interface changes now and then; everything that knows its
// shapes is here and in index.js). Two implementations of call(name, params) -> response body:
//   libraryApi()   the NeteaseCloudMusicApi package (MIT) used as a function library: no local HTTP
//                  server, requests go to music.163.com / interface.music.163.com only
//   httpApi(base)  a mock server for tests: POST <base>/<name> with the params as JSON
// Only these functions are used: login status / account, logout, search, song
// detail, song URL, lyrics (line and word timed), the account's playlists, a playlist's songs, the daily recommendations. Nothing here looks for a song anywhere else, changes where the request seems
// to come from, or decrypts anything.
// (Without a login NetEase's risk control may refuse some calls, e.g. the play URL: "-460 检测到您的网络
// 环境存在风险". The package's own anonymous-device registration is answered with code 400 at present
// (2026-11-11), so it is not used; a login is what the play URL needs anyway.)

// The play URL request carries a device id. The package has one only after its anonymous-device registration
// (not used), so without ours it sent the text "undefined", which no real client does: NetEase's risk
// control refused the play URL (-460) on every network (2026-11-14). This app makes one id per installation
// (52 hex characters, the form the package itself makes), keeps it in <dir>/device.json and sends it with
// every call, unless the login's own cookies already have one.

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const DEVICE_ID = /^[0-9A-F]{52}$/;

// this installation's device id: the stored one, or a new one stored now
export async function deviceId(dir) {
  const file = path.join(dir, 'device.json');
  try {
    const id = JSON.parse(await readFile(file, 'utf8')).deviceId;
    if (DEVICE_ID.test(id)) return id;
  } catch { /* none yet */ }
  const id = randomBytes(26).toString('hex').toUpperCase();
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ deviceId: id }));
  return id;
}

// the cookie ("name=value; …", or none) with the device id, unless it has one
export function withDevice(cookie, id) {
  if (/(^|;\s*)deviceId=[^;]+/.test(cookie ?? '')) return cookie;
  return cookie ? `${cookie}; deviceId=${id}` : `deviceId=${id}`;
}

export const FUNCTIONS = ['login_status', 'user_account', 'logout', 'cloudsearch', 'song_detail', 'song_url_v1', 'lyric_new', 'user_playlist', 'playlist_track_all', 'recommend_songs'];

// dir: where the device id is kept (<data>/netease)
export function libraryApi(dir) {
  let device = null;
  let lib = null; // loaded on first use (it writes an empty anonymous_token file to the temp folder)
  return {
    async call(name, params = {}) {
      if (!FUNCTIONS.includes(name)) throw new Error(`not a NetEase call used here: ${name}`);
      lib ??= createRequire(import.meta.url)('NeteaseCloudMusicApi');
      let body;
      try {
        device ??= await deviceId(dir);
        body = (await lib[name]({ ...params, cookie: withDevice(params.cookie, device), timestamp: Date.now() })).body;
      } catch (err) {
        // the library rejects with the response ({ status, body }) on an API error
        if (!err?.body) throw new Error(`NetEase is not reachable (${err?.message ?? err})`);
        body = err.body;
      }
      // which call NetEase refused (the library's own "[ERR]" log does not say; never the cookie)
      if (body?.code && body.code !== 200) console.log(`[netease] ${name}${params.id ? ` ${params.id}` : ''}${params.level ? ` (${params.level})` : ''}: ${body.code}${body.message ? ` ${body.message}` : ''}`);
      return body;
    },
  };
}

export function httpApi(base) {
  return {
    async call(name, params = {}) {
      if (!FUNCTIONS.includes(name)) throw new Error(`not a NetEase call used here: ${name}`);
      const r = await fetch(`${base}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
      return r.json();
    },
  };
}
