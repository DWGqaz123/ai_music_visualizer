// Song sources behind one interface, so the garden does not care where a song comes from:
//   source = { id, label, list({ query }) -> song[], songDetail(id) -> song, audio(id) -> ArrayBuffer | { url },
//              lyrics(id) -> parsed lyrics (lyrics/parse.js) | null }
//   song   = { key, source, id, title, artist, version?, year?, bpm?, duration?, colors: [c1, c2],
//              analysis: 'curated' | 'none', note? (NetEase: 'VIP' / 'purchase' / 'no copyright') }
// NetEase (desktop app): list() without a query gives the songs opened here, with a query a search; its
// `account` is the login (status / login / logout), handled in the main process; playlists(),
// playlist(id), daily(): the account's playlists, a playlist's songs, the daily picks.
// `key` names a song across sources (the ?song= value): a curated song's own id, else `<source>:<id>`.
// Curated songs (config/songs.json + their offline features) work in the browser; the others go through
// the desktop app's bridge (window.soundscapeDesktop, see desktop/preload.cjs).

export const desktop = typeof window !== 'undefined' ? window.soundscapeDesktop ?? null : null;

export function songKey(source, id) {
  return source === 'curated' ? id : `${source}:${id}`;
}

export function parseKey(key) {
  const i = key.indexOf(':');
  return i < 0 ? { source: 'curated', id: key } : { source: key.slice(0, i), id: key.slice(i + 1) };
}

// two vinyl colours from a song id (stable per song)
function colorsFor(id) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return [`hsl(${hue} 85% 64%)`, `hsl(${(hue + 140) % 360} 80% 62%)`];
}

const curated = {
  id: 'curated',
  label: 'Curated',
  index: null,
  async list({ query = '' } = {}) {
    this.index ??= fetch('config/songs.json').then((r) => r.json()).then((j) => j.songs);
    const q = query.trim().toLowerCase();
    return (await this.index)
      .filter((s) => !q || `${s.title} ${s.artist}`.toLowerCase().includes(q))
      .map((s) => ({ ...s, key: s.id, source: 'curated', analysis: 'curated' }));
  },
  async songDetail(id) {
    const s = (await this.list()).find((x) => x.id === id);
    if (!s) throw new Error(`No curated song ${id}`);
    return s;
  },
  async audio(id) {
    return { url: `songs/${id}/web/mix.m4a` };
  },
  async lyrics() {
    return null;
  },
};

// a main-process error without Electron's "Error invoking remote method ..." prefix
const plain = (promise) => promise.catch((err) => {
  throw new Error(String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, ''));
});

// a source living in the desktop app's main process
function desktopSource(id, label) {
  const withMeta = (s) => ({ ...s, key: songKey(id, s.id), colors: colorsFor(s.id), analysis: 'none' });
  return {
    id,
    label,
    withMeta,
    async list(opts = {}) {
      return (await plain(desktop.sources.list(id, opts))).map(withMeta);
    },
    async songDetail(songId) {
      return withMeta(await plain(desktop.sources.detail(id, songId)));
    },
    async audio(songId) {
      const ahead = takePrefetched(songKey(id, songId));
      const { data, error } = await (ahead ?? plain(desktop.sources.audio(id, songId)));
      if (error) throw Object.assign(new Error(error.message), { kind: error.kind });
      if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) return data.buffer;
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    },
    async lyrics(songId) {
      return plain(desktop.sources.lyrics(id, songId));
    },
  };
}

function neteaseSource() {
  const base = desktopSource('netease', 'NetEase');
  const songs = async (p) => (await plain(p)).map(base.withMeta);
  return {
    ...base,
    account: desktop.netease,
    playlists: () => plain(desktop.netease.playlists()),
    playlist: (id) => songs(desktop.netease.playlist(id)),
    daily: () => songs(desktop.netease.daily()),
  };
}

// Preload a local file for the queue. NetEase audio is requested when the song is opened.
let prefetched = null; // { key, promise }
export function prefetchAudio(key) {
  const { source, id } = parseKey(key);
  if (!desktop || source !== 'local' || prefetched?.key === key) return;
  const promise = plain(desktop.sources.audio(source, id));
  promise.catch(() => {}); // (reported when the song is opened)
  prefetched = { key, promise };
}
function takePrefetched(key) {
  if (prefetched?.key !== key) return null;
  const p = prefetched.promise;
  prefetched = null;
  return p;
}

// the sources available here, in tab order
export const SOURCES = [
  ...(import.meta.env.MODE === 'desktop' ? [] : [curated]),
  ...(desktop ? [desktopSource('local', 'My files')] : []),
  ...(desktop ? [neteaseSource()] : []),
];

export function sourceOf(key) {
  const { source } = parseKey(key);
  const s = SOURCES.find((x) => x.id === source);
  if (!s) throw new Error(`Song source "${source}" is not available here`);
  return s;
}

// the songs with a deep analysis (desktop app), newest first: each source's own details (title, artist),
// tagged with its source, tier, kept stems, and the instruments the analysis found
const SOURCE_LABEL = { local: 'My files', netease: 'NetEase' };
export async function analysedSongs() {
  if (!desktop) return [];
  return Promise.all((await desktop.deep.list()).map(async (e) => {
    const src = SOURCES.find((x) => x.id === e.source);
    let song;
    try {
      song = await src.songDetail(e.id);
    } catch {
      song = src.withMeta({ source: e.source, id: e.id, title: e.id, artist: '' }); // (gone from its source)
    }
    return { ...song, note: null, badges: [SOURCE_LABEL[e.source] ?? e.source, e.tier === 'hq' ? 'HQ' : 'Lite', ...(e.stems ? ['stems'] : [])], detail: e.summary };
  }));
}
