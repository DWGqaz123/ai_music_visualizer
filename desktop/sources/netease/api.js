// NetEase Cloud Music calls, in one place (the interface changes now and then; everything that knows its
// shapes is here and in index.js). Two implementations of call(name, params) -> response body:
//   libraryApi()   the NeteaseCloudMusicApi package (MIT) used as a function library: no local HTTP
//                  server, requests go to music.163.com / interface.music.163.com only
//   httpApi(base)  a mock server for tests: POST <base>/<name> with the params as JSON
// Only these functions are used: login status / account, logout, search, song
// detail, song URL, lyrics (line and word timed), the account's playlists, a playlist's songs, the daily recommendations. Nothing here looks for a song anywhere else, changes where the request seems
// to come from, or decrypts anything.
import { Worker } from 'node:worker_threads';

export const FUNCTIONS = ['login_status', 'user_account', 'logout', 'cloudsearch', 'song_detail', 'song_url', 'lyric_new', 'user_playlist', 'playlist_track_all', 'recommend_songs'];

// The dependency prints whole error objects, including Set-Cookie headers. Keep its console in the
// worker and expose only the response body. The caller logs a short status line.
function libraryRequests() {
  let worker;
  let sequence = 0;
  const pending = new Map();

  function start() {
    const thread = new Worker(new URL('./library-worker.js', import.meta.url), { stdout: true, stderr: true });
    thread.stdout.resume();
    thread.stderr.resume();
    thread.on('message', ({ request, body, failed, timedOut }) => {
      const call = pending.get(request);
      if (!call) return;
      pending.delete(request);
      if (timedOut) call.reject(new Error('The NetEase request timed out.'));
      else if (failed) call.reject(new Error('NetEase is not reachable'));
      else call.resolve(body);
      if (!pending.size) thread.unref();
    });
    const stopped = () => {
      if (worker !== thread) return;
      worker = null;
      for (const call of pending.values()) call.reject(new Error('NetEase request service stopped'));
      pending.clear();
    };
    thread.on('error', stopped);
    thread.on('exit', stopped);
    return thread;
  }

  return (name, params) => new Promise((resolve, reject) => {
    worker ??= start();
    const request = ++sequence;
    pending.set(request, { resolve, reject });
    worker.ref();
    try {
      worker.postMessage({ request, name, params });
    } catch {
      pending.delete(request);
      if (!pending.size) worker.unref();
      reject(new Error('NetEase request service stopped'));
    }
  });
}

export function libraryApi() {
  const request = libraryRequests();
  return {
    async call(name, params = {}) {
      if (!FUNCTIONS.includes(name)) throw new Error(`not a NetEase call used here: ${name}`);
      const trace = name === 'song_url' || name === 'login_status' || name === 'user_account';
      const label = `${name}${params.id ? ` ${params.id}` : ''}${params.br ? ` (${params.br / 1000} kbps)` : ''}`;
      const session = `session ${params.cookie ? 'present' : 'absent'}`;
      if (trace) console.info(`[netease] ${label}: requesting (${session})`);
      let body;
      try {
        body = await request(name, { ...params, timestamp: Date.now() });
      } catch (err) {
        if (trace) console.warn(`[netease] ${label}: ${err.message}`);
        throw err;
      }
      const item = name === 'song_url' ? body?.data?.[0] : null;
      const replyCode = Number(body?.code ?? body?.data?.code) || null;
      const code = replyCode && replyCode !== 200 ? replyCode : Number(item?.code) || replyCode;
      if (trace || (code && code !== 200)) {
        const outcome = name === 'song_url' ? `, ${item?.url ? (item.freeTrialInfo ? 'preview URL' : 'play URL received') : 'no play URL'}` : '';
        console.info(`[netease] ${label}: ${code ?? 'no status'} (${session}${outcome})`);
      }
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
