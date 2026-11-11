// Imported local audio files (main process). A song's id is the start of the SHA-256 of the file's
// contents, so the same file imported twice, renamed or moved and re-imported, is one song. The library
// keeps the file's path and tags (no copy of the audio) in <dataDir>/library.json.
//
// Source interface (shared by every source): list({ query }), songDetail(id), audio(id), lyrics(id).

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';

export const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.flac', '.wav'];
const MIME = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.wav': 'audio/wav' };
const ID_HEX = 16;

export async function hashFile(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex').slice(0, ID_HEX);
}

// tags, with the file name as the title when the file has none
async function readTags(file) {
  const fallback = path.basename(file, path.extname(file));
  try {
    const { common, format } = await parseFile(file, { duration: true, skipCovers: true });
    return {
      title: common.title?.trim() || fallback,
      artist: common.artist?.trim() || common.albumartist?.trim() || '',
      album: common.album?.trim() || '',
      duration: Number.isFinite(format.duration) ? format.duration : null,
    };
  } catch {
    return { title: fallback, artist: '', album: '', duration: null };
  }
}

export class LocalLibrary {
  constructor(dataDir) {
    this.id = 'local';
    this.label = 'My files';
    this.file = path.join(dataDir, 'library.json');
    this.songs = null; // id -> entry, loaded on first use
  }

  async load() {
    if (this.songs) return;
    try {
      this.songs = JSON.parse(await readFile(this.file, 'utf8')).songs ?? {};
    } catch {
      this.songs = {};
    }
  }

  async save() {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, songs: this.songs }, null, 1));
    await rename(tmp, this.file); // whole file or nothing
  }

  // songs, newest first; query filters on title / artist / album
  async list({ query = '' } = {}) {
    await this.load();
    const q = query.trim().toLowerCase();
    return Object.values(this.songs)
      .filter((s) => !q || `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(q))
      .sort((a, b) => b.addedAt - a.addedAt)
      .map(publicSong);
  }

  async songDetail(id) {
    await this.load();
    const s = this.songs[id];
    if (!s) throw new Error(`No imported song ${id}`);
    return publicSong(s);
  }

  // the file's bytes and type; a file that was moved or deleted gives a clear error
  async audio(id) {
    await this.load();
    const s = this.songs[id];
    if (!s) throw new Error(`No imported song ${id}`);
    try {
      return { data: await readFile(s.path), mime: MIME[s.ext] ?? 'application/octet-stream' };
    } catch {
      throw new Error(`The file was moved or deleted: ${s.path}. Import it again.`);
    }
  }

  // the file of a song (main process only: the deep layer reads it; the page never gets paths)
  async filePath(id) {
    await this.load();
    const s = this.songs[id];
    if (!s) throw new Error(`No imported song ${id}`);
    return s.path;
  }

  async lyrics() {
    return null; // imported files have no lyrics source
  }

  // import files: { added: [song], skipped: [{ path, reason }] }. Re-importing a known file updates its path.
  async import(paths) {
    await this.load();
    const added = [];
    const skipped = [];
    for (const p of paths) {
      const ext = path.extname(p).toLowerCase();
      if (!AUDIO_EXTENSIONS.includes(ext)) {
        skipped.push({ path: p, reason: `Not a supported audio file (${AUDIO_EXTENSIONS.join(', ')})` });
        continue;
      }
      try {
        const st = await stat(p);
        if (!st.isFile()) throw new Error('not a file');
        const id = await hashFile(p);
        const known = this.songs[id];
        this.songs[id] = known
          ? { ...known, path: p, ext }
          : { id, path: p, ext, size: st.size, addedAt: Date.now(), ...(await readTags(p)) };
        added.push(publicSong(this.songs[id]));
      } catch (err) {
        skipped.push({ path: p, reason: `Cannot read the file (${err.message})` });
      }
    }
    if (added.length) await this.save();
    return { added, skipped };
  }
}

// what the page sees (no file system path)
function publicSong(s) {
  return { source: 'local', id: s.id, title: s.title, artist: s.artist, album: s.album, duration: s.duration, format: s.ext.slice(1) };
}
