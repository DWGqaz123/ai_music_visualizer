// Song sources behind one interface, so the garden does not care where a song comes from:
//   source = { id, label, list({ query }) -> song[], songDetail(id) -> song, audio(id) -> ArrayBuffer | { url },
//              lyrics(id) -> string | null }
//   song   = { key, source, id, title, artist, version?, year?, bpm?, duration?, colors: [c1, c2],
//              analysis: 'curated' | 'none' }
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

// a source living in the desktop app's main process
function desktopSource(id, label) {
  const withMeta = (s) => ({ ...s, key: songKey(id, s.id), colors: colorsFor(s.id), analysis: 'none' });
  return {
    id,
    label,
    async list(opts = {}) {
      return (await desktop.sources.list(id, opts)).map(withMeta);
    },
    async songDetail(songId) {
      return withMeta(await desktop.sources.detail(id, songId));
    },
    async audio(songId) {
      const { data } = await desktop.sources.audio(id, songId);
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    },
    async lyrics(songId) {
      return desktop.sources.lyrics(id, songId);
    },
  };
}

// the sources available here, in tab order
export const SOURCES = [curated, ...(desktop ? [desktopSource('local', 'My files')] : [])];

export function sourceOf(key) {
  const { source } = parseKey(key);
  const s = SOURCES.find((x) => x.id === source);
  if (!s) throw new Error(`Song source "${source}" is not available here`);
  return s;
}
