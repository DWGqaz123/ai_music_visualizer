// NetEase Cloud Music as a song source (main process). Kept in this folder so it can become a separate
// plug-in later. Same interface as the other sources (list / songDetail / audio / lyrics), plus the
// account: login with the cookies of the user's own NetEase web login (web-login.js), status, logout, and what the
// account has: its playlists (created and collected), a playlist's songs, the daily recommendations.
//
// Boundaries (DESIGN.md): only the play URL NetEase gives the logged-in account is used. When there is
// none (VIP, purchase, no copyright) or only a preview, the song is not played and the reason is shown;
// no other source is tried and nothing is decrypted. The login cookie is encrypted with safeStorage
// (system keychain) in <data>/netease/account.json and never leaves the main process except to NetEase.
// The audio is held in memory for playing; nothing of it is written here (the deep layer writes it to its
// own work folder while analysing). The last song fetched stays in memory for KEEP_MS, so a deep analysis
// of the song being played does not ask NetEase for it again.
// NetEase's -460 response puts play requests on a brief cooldown across songs. A later play request
// may try again after the cooldown. <data>/netease/recent.json lists the songs opened here (titles and
// ids only), for the tab before anything is searched.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseLrc, parseYrc } from '../../../web/src/lyrics/parse.js';

const RECENT_MAX = 50;
// The bitrate-based endpoint accepts the web session for playback. Start at 320 kbps
// and try lower bitrates when the account has access to those instead.
const BITRATES = [320_000, 192_000, 128_000];
// attributes that come with a Set-Cookie and are not cookies themselves
const COOKIE_ATTRS = new Set(['max-age', 'expires', 'path', 'domain', 'httponly', 'secure', 'samesite']);

// the login cookie as "name=value; name=value" (NetEase sends it with its Set-Cookie attributes)
export function cleanCookie(raw) {
  const out = new Map();
  for (const part of String(raw ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && v && !COOKIE_ATTRS.has(k.toLowerCase())) out.set(k, v);
  }
  return [...out].map(([k, v]) => `${k}=${v}`).join('; ');
}
const MIME = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac' };
const RISK_COOLDOWN_MS = 60_000;
const AUDIO_TIMEOUT_MS = 120_000;
const KEEP_MS = 10 * 60 * 1000;
const hasSession = (cookie) => /(?:^|;\s*)MUSIC_U=[^;]+/.test(cookie);

export class NeteaseError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // login | risk | unavailable | network | failed
  }
}

// a NetEase song (search result / detail) -> what the page sees. loggedIn: the privileges are the
// account's own (without a login NetEase marks almost everything unavailable)
function song(s, privilege = s.privilege, loggedIn = true) {
  return {
    source: 'netease',
    id: String(s.id),
    title: s.name ?? '',
    artist: (s.ar ?? s.artists ?? []).map((a) => a.name).filter(Boolean).join(' / '),
    album: s.al?.name ?? s.album?.name ?? '',
    duration: (s.dt ?? s.duration) ? (s.dt ?? s.duration) / 1000 : null,
    cover: s.al?.picUrl ?? null,
    note: noteOf(s.fee, privilege, loggedIn),
    // NetEase's own Chinese title of a foreign song (shown with the title when the page is in Chinese)
    translated: s.tns?.[0] ?? s.transNames?.[0] ?? null,
  };
}

// a hint for the list before trying (the play URL decides)
function noteOf(fee, p, loggedIn) {
  if (fee === 1 && (!p || !p.pl)) return 'VIP';
  if (fee === 4 && (!p || !p.pl)) return 'purchase';
  if (loggedIn && p && p.st < 0) return 'unavailable';
  return null;
}

// why there is no full play URL for this account
function reason(u, loggedIn) {
  if (u?.freeTrialInfo) return 'Only a 30 s preview is available to this account (the full song needs VIP or a purchase)';
  if (u?.fee === 1) return loggedIn ? 'This song needs NetEase VIP' : 'This song needs NetEase VIP: log in first if your account has it';
  if (u?.fee === 4) return 'This song has to be bought on NetEase';
  if (!loggedIn) return 'NetEase gives no play URL without logging in: log in and try again';
  return 'NetEase gives this account no play URL for this song (usually copyright or region)';
}

export class NeteaseSource {
  // api: { call(name, params) -> body } (api.js); safe: Electron safeStorage (or a test stand-in);
  // fetchAudio(url) -> Buffer (the CDN download; replaced in tests)
  constructor(dataDir, { api, safe, fetchAudio = defaultFetch, now = Date.now }) {
    this.id = 'netease';
    this.label = 'NetEase';
    this.dir = path.join(dataDir, 'netease');
    this.api = api;
    this.safe = safe;
    this.fetchAudio = fetchAudio;
    this.now = now;
    this.account = null; // { cookie (encrypted, base64), nickname, userId }
    this.sessionExpired = false;
    this.recent = null;
    this.known = new Map(); // id -> song, from searches (for songDetail without another call)
    this.playbackBlockedUntil = 0;
    this.pendingAudio = new Map();
    this.lastAudio = null; // { id, at, audio } the last song fetched
  }

  file(name) {
    return path.join(this.dir, name);
  }

  async readJson(name, fallback) {
    try {
      return JSON.parse(await readFile(this.file(name), 'utf8'));
    } catch {
      return fallback;
    }
  }

  async writeJson(name, value) {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file(name)}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 1));
    await rename(tmp, this.file(name));
  }

  async loadAccount() {
    this.account ??= await this.readJson('account.json', {});
    return this.account;
  }

  async cookie() {
    const a = await this.loadAccount();
    if (!a.cookie || this.sessionExpired) return null;
    try {
      const cookie = cleanCookie(this.safe.decryptString(Buffer.from(a.cookie, 'base64')));
      return hasSession(cookie) ? cookie : null;
    } catch {
      return null; // another machine's keychain: log in again
    }
  }

  async call(name, params = {}) {
    const cookie = await this.cookie();
    return this.api.call(name, cookie ? { ...params, cookie } : params);
  }

  // ---- account (what the page may see: never the cookie) ----

  async status() {
    const a = await this.loadAccount();
    const loggedIn = !!(await this.cookie());
    return {
      loggedIn, nickname: loggedIn ? (a.nickname ?? null) : null, encryption: this.safe.isEncryptionAvailable(),
      ...(a.cookie && !loggedIn ? { expired: true } : {}),
    };
  }

  // the account behind a cookie: { profile } when NetEase confirms it, { loggedOut } when NetEase says
  // the cookie is not logged in, else { code } (a refusal such as -460 risk control: not an answer)
  async whoIs(cookie) {
    let code = null;
    for (const name of ['login_status', 'user_account']) {
      const r = await this.api.call(name, { cookie });
      const profile = r?.data?.profile ?? r?.profile ?? null;
      if (profile) return { profile };
      const c = Number(r?.data?.code ?? r?.code) || null;
      if (c === 200 || c === 301) return { loggedOut: true };
      code ??= `${c ?? 'no answer'}${r?.message ? ` ${r.message}` : ''}`;
      if (c === -460) break;
    }
    return { code };
  }

  // log in with the cookies of a NetEase web session (the user logged in on music.163.com in the app's
  // login window, web-login.js), stored encrypted. When NetEase refuses to say who it is (risk control),
  // the login is kept anyway (the web page logged in) and the account is asked for again later.
  async loginWithCookie(raw) {
    if (!this.safe.isEncryptionAvailable()) throw new NeteaseError('login', 'This system has no keychain encryption, so the login cannot be stored safely');
    const cookie = cleanCookie(raw);
    if (!hasSession(cookie)) throw new NeteaseError('login', 'NetEase says this session is not logged in: log in again');
    const who = await this.whoIs(cookie);
    if (who.loggedOut) throw new NeteaseError('login', 'NetEase says this session is not logged in: log in again');
    const account = { cookie: this.safe.encryptString(cookie).toString('base64'), nickname: who.profile?.nickname ?? null, userId: who.profile?.userId ?? null };
    await this.writeJson('account.json', account);
    this.setAccount(account);
    return { ...(await this.status()), warning: who.profile ? null : `NetEase did not confirm the account (${who.code})` };
  }

  async logout() {
    if (await this.cookie()) await this.call('logout').catch(() => {});
    await rm(this.file('account.json'), { force: true });
    this.setAccount({});
    return this.status();
  }

  setAccount(account) {
    this.account = account;
    this.sessionExpired = false;
    this.lastAudio = null;
    this.pendingAudio.clear();
  }

  expiredLogin(cookie, account = this.account) {
    if (cookie && this.account === account) this.sessionExpired = true;
    return new NeteaseError('login', cookie ? 'The NetEase login has expired: log in again' : 'Log in to NetEase first');
  }

  // ---- source interface ----

  // query: NetEase search (50 songs); no query: the songs opened here, newest first
  async list({ query = '' } = {}) {
    const q = query.trim();
    if (!q) {
      this.recent ??= await this.readJson('recent.json', []);
      return this.recent;
    }
    const loggedIn = !!(await this.cookie());
    const r = await this.call('cloudsearch', { keywords: q, type: 1, limit: 50, offset: 0 });
    if (r?.code && r.code !== 200) throw new NeteaseError('failed', `NetEase search failed (${r.code}${r.message ? `: ${r.message}` : ''})`);
    return this.rememberSongs((r?.result?.songs ?? []).map((s) => song(s, s.privilege, loggedIn)));
  }

  // ---- the account's music (logged in) ----

  async loggedInCall(name, params) {
    const cookie = await this.cookie();
    if (!cookie) throw new NeteaseError('login', 'Log in to NetEase first');
    const account = this.account;
    const r = await this.api.call(name, { ...params, cookie });
    if (Number(r?.code) === 301) throw this.expiredLogin(cookie, account);
    if (r?.code && r.code !== 200) throw new NeteaseError('failed', `NetEase: ${r.message ?? r.code}`);
    return r;
  }

  rememberSongs(songs) {
    for (const s of songs) this.known.set(s.id, s);
    return songs;
  }

  // the account's playlists: [{ id, name, count, cover, mine, liked }], "liked" first, then its own, then
  // the collected ones (NetEase's order)
  async playlists() {
    const a = await this.loadAccount();
    const cookie = await this.cookie();
    if (cookie && !a.userId) {
      // logged in while NetEase would not say who: ask again
      const who = await this.whoIs(cookie);
      if (who.loggedOut) throw this.expiredLogin(cookie, a);
      if (!who.profile) throw new NeteaseError('login', `NetEase did not confirm the account (${who.code ?? 'logged out'}): try again later, or log out and in`);
      Object.assign(a, { nickname: who.profile.nickname ?? null, userId: who.profile.userId ?? null });
      await this.writeJson('account.json', a);
    }
    const r = await this.loggedInCall('user_playlist', { uid: a.userId, limit: 1000 });
    return (r.playlist ?? []).map((p) => ({
      id: String(p.id),
      name: p.name ?? '',
      count: p.trackCount ?? 0,
      cover: p.coverImgUrl ?? null,
      mine: String(p.creator?.userId ?? p.userId) === String(a.userId),
      liked: p.specialType === 5,
    }));
  }

  // a playlist's songs (up to 1000)
  async playlist(id) {
    const r = await this.loggedInCall('playlist_track_all', { id: String(id), limit: 1000 });
    return this.rememberSongs((r.songs ?? []).map((s, i) => song(s, r.privileges?.[i] ?? s.privilege)));
  }

  // today's recommendations for the account
  async daily() {
    const r = await this.loggedInCall('recommend_songs', {});
    return this.rememberSongs((r.data?.dailySongs ?? []).map((s) => song(s, s.privilege)));
  }

  async songDetail(id) {
    id = String(id);
    if (this.known.has(id)) return this.known.get(id);
    this.recent ??= await this.readJson('recent.json', []);
    const r0 = this.recent.find((s) => s.id === id);
    if (r0) return r0;
    const r = await this.call('song_detail', { ids: id });
    const s = r?.songs?.[0];
    if (!s) throw new NeteaseError('failed', `No NetEase song ${id}`);
    const out = song(s, r.privileges?.[0]);
    this.known.set(id, out);
    return out;
  }

  // the song's bytes from the play URL NetEase gives this account (the first quality level with a full
  // URL); no URL: the reason, with what NetEase answered
  async audio(id) {
    id = String(id);
    if (this.lastAudio?.id === id && this.now() - this.lastAudio.at < KEEP_MS) return this.lastAudio.audio;
    this.checkPlaybackCooldown();
    const pending = this.pendingAudio.get(id);
    if (pending) return pending;
    const download = this.download(id).finally(() => {
      if (this.pendingAudio.get(id) === download) this.pendingAudio.delete(id);
    });
    this.pendingAudio.set(id, download);
    return download;
  }

  checkPlaybackCooldown() {
    const seconds = Math.ceil((this.playbackBlockedUntil - this.now()) / 1000);
    if (seconds > 0) throw new NeteaseError('risk', `NetEase temporarily blocked playback (-460). Try again in ${seconds} s, or check playback in NetEase.`);
  }

  async download(id) {
    const cookie = await this.cookie();
    const account = this.account;
    if (account?.cookie && !cookie) throw this.expiredLogin(true);
    let u = null;
    let last = null;
    let refused = null;
    const tried = [];
    for (const br of BITRATES) {
      this.checkPlaybackCooldown();
      const quality = `${br / 1000} kbps`;
      let r;
      try {
        r = await this.api.call('song_url', { id, br, ...(cookie ? { cookie } : {}) });
      } catch (err) {
        throw new NeteaseError('network', err.message);
      }
      const d = r?.data?.[0];
      if (Number(r?.code) === -460 || Number(d?.code) === -460) {
        this.playbackBlockedUntil = this.now() + RISK_COOLDOWN_MS;
        this.checkPlaybackCooldown();
      }
      if (Number(r?.code) === 301 || Number(d?.code) === 301) throw this.expiredLogin(cookie, account);
      if (!d) {
        refused = r;
        tried.push(`${quality}: ${r?.code ?? 'no answer'}`);
        break;
      }
      last = d;
      tried.push(`${quality}: ${d.url ? (d.freeTrialInfo ? 'preview' : 'ok') : `code ${d.code}`}`);
      if (d.url && !d.freeTrialInfo) {
        u = d;
        break;
      }
    }
    if (!u) {
      const why = !last && refused
        ? `NetEase refused the request (${refused.code}${refused.message ? `: ${refused.message}` : ''})${cookie ? '' : ': log in and try again'}`
        : reason(last, !!cookie);
      throw new NeteaseError('unavailable', `${why} [${last?.fee != null ? `fee ${last.fee}; ` : ''}${tried.join(', ')}]`);
    }
    let data;
    console.info(`[netease] audio ${id}: downloading`);
    try {
      data = await this.fetchAudio(u.url);
    } catch (err) {
      const reason = err.name === 'TimeoutError' ? 'The NetEase audio download timed out.' : `Could not download the song from NetEase (${err.message})`;
      console.warn(`[netease] audio ${id}: ${reason}`);
      throw new NeteaseError('network', reason);
    }
    console.info(`[netease] audio ${id}: received ${data.byteLength} bytes`);
    const type = String(u.type ?? 'mp3').toLowerCase();
    await this.remember(await this.songDetail(id).catch(() => ({ source: 'netease', id, title: id, artist: '', album: '', duration: null, note: null })));
    const audio = { data, mime: MIME[type] ?? 'audio/mpeg', ext: `.${type}` };
    if (this.account === account) this.lastAudio = { id, at: this.now(), audio };
    return audio;
  }

  // lyrics, parsed (web/src/lyrics/parse.js): word-timed (yrc) when NetEase has them, else line-timed (LRC);
  // with NetEase's translation when it has one (tlyric, LRC; ytlrc is the same timed to the yrc lines)
  async lyrics(id) {
    id = String(id);
    const r = await this.call('lyric_new', { id });
    const yrc = r.yrc?.lyric && parseYrc(r.yrc.lyric, { translation: r.ytlrc?.lyric || r.tlyric?.lyric || null });
    return yrc || (r.lrc?.lyric ? parseLrc(r.lrc.lyric, { translation: r.tlyric?.lyric || null }) : null);
  }

  async remember(s) {
    this.recent ??= await this.readJson('recent.json', []);
    this.recent = [{ ...s, note: null }, ...this.recent.filter((x) => x.id !== s.id)].slice(0, RECENT_MAX);
    await this.writeJson('recent.json', this.recent);
  }
}

async function defaultFetch(url) {
  const signal = AbortSignal.timeout(AUDIO_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  } catch (err) {
    signal.throwIfAborted();
    throw err;
  }
}
