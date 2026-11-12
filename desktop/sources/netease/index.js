// NetEase Cloud Music as a song source (main process). Kept in this folder so it can become a separate
// plug-in later. Same interface as the other sources (list / songDetail / audio / lyrics), plus the
// account: QR login (the user scans the code with their own phone), status, logout.
//
// Boundaries (DESIGN.md): only the play URL NetEase gives the logged-in account is used. When there is
// none (VIP, purchase, no copyright) or only a preview, the song is not played and the reason is shown;
// no other source is tried and nothing is decrypted. The login cookie is encrypted with safeStorage
// (system keychain) in <data>/netease/account.json and never leaves the main process except to NetEase.
// The audio is held in memory for playing; nothing of it is written here (the deep layer writes it to its
// own work folder while analysing). <data>/netease/recent.json lists the songs opened here (titles and
// ids only), for the tab before anything is searched.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RECENT_MAX = 50;
// quality levels tried in turn, the first full URL wins: 320k is plenty for the garden and the analysis.
// Many songs are free only at the standard level (fee 8): an account without VIP gets no 320k URL for them.
const LEVELS = ['exhigh', 'higher', 'standard'];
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

export class NeteaseError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // login | unavailable | network | failed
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
    note: noteOf(s.fee, privilege, loggedIn),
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
  constructor(dataDir, { api, safe, fetchAudio = defaultFetch }) {
    this.id = 'netease';
    this.label = 'NetEase';
    this.dir = path.join(dataDir, 'netease');
    this.api = api;
    this.safe = safe;
    this.fetchAudio = fetchAudio;
    this.account = null; // { cookie (encrypted, base64), nickname, userId }
    this.recent = null;
    this.known = new Map(); // id -> song, from searches (for songDetail without another call)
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
    if (!a.cookie) return null;
    try {
      return cleanCookie(this.safe.decryptString(Buffer.from(a.cookie, 'base64'))) || null; // (a login stored before the clean-up)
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
    return { loggedIn: !!a.cookie, nickname: a.nickname ?? null, encryption: this.safe.isEncryptionAvailable() };
  }

  // a new QR code: { key, image (data URL) }
  async qrStart() {
    if (!this.safe.isEncryptionAvailable()) throw new NeteaseError('login', 'This system has no keychain encryption, so the login cannot be stored safely');
    const k = await this.api.call('login_qr_key');
    const key = k?.data?.unikey;
    if (!key) throw new NeteaseError('network', 'NetEase did not give a login code: try again');
    const c = await this.api.call('login_qr_create', { key, qrimg: true });
    return { key, image: c?.data?.qrimg ?? '' };
  }

  // the code's state: waiting | scanned | expired | ok (then logged in)
  async qrCheck(key) {
    const r = await this.api.call('login_qr_check', { key });
    switch (r?.code) {
      case 801: return { state: 'waiting' };
      case 802: return { state: 'scanned' };
      case 800: return { state: 'expired' };
      case 803: {
        if (!r.cookie) throw new NeteaseError('login', 'NetEase confirmed the login but sent no session');
        const clean = cleanCookie(r.cookie);
        const s = await this.api.call('login_status', { cookie: clean });
        const profile = s?.data?.profile ?? s?.profile ?? null;
        this.account = { cookie: this.safe.encryptString(clean).toString('base64'), nickname: profile?.nickname ?? null, userId: profile?.userId ?? null };
        await this.writeJson('account.json', this.account);
        return { state: 'ok', ...(await this.status()) };
      }
      default: throw new NeteaseError('failed', r?.message ?? `NetEase login check failed (${r?.code})`);
    }
  }

  async logout() {
    if (await this.cookie()) await this.call('logout').catch(() => {});
    this.account = {};
    await rm(this.file('account.json'), { force: true });
    return this.status();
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
    const songs = (r?.result?.songs ?? []).map((s) => song(s, s.privilege, loggedIn));
    for (const s of songs) this.known.set(s.id, s);
    return songs;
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
    const cookie = await this.cookie();
    let u = null;
    let last = null;
    let refused = null;
    const tried = [];
    for (const level of LEVELS) {
      const r = await this.call('song_url_v1', { id, level });
      const d = r?.data?.[0];
      if (!d) {
        refused = r; // an API error (e.g. -460 risk control, 301 not logged in)
        tried.push(`${level}: ${r?.code ?? 'no answer'}`);
        continue;
      }
      last = d;
      tried.push(`${level}: ${d.url ? (d.freeTrialInfo ? 'preview' : 'ok') : `code ${d.code}`}`);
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
    try {
      data = await this.fetchAudio(u.url);
    } catch (err) {
      throw new NeteaseError('network', `Could not download the song from NetEase (${err.message})`);
    }
    const type = String(u.type ?? 'mp3').toLowerCase();
    await this.remember(await this.songDetail(id).catch(() => ({ source: 'netease', id, title: id, artist: '', album: '', duration: null, note: null })));
    return { data, mime: MIME[type] ?? 'audio/mpeg', ext: `.${type}` };
  }

  async lyrics(id) {
    const r = await this.call('lyric', { id: String(id) });
    return r?.lrc?.lyric ?? null;
  }

  async remember(s) {
    this.recent ??= await this.readJson('recent.json', []);
    this.recent = [{ ...s, note: null }, ...this.recent.filter((x) => x.id !== s.id)].slice(0, RECENT_MAX);
    await this.writeJson('recent.json', this.recent);
  }
}

async function defaultFetch(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
