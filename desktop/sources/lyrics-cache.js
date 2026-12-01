// Lyrics kept on this computer (<userData>/lyrics/<source>-<id>.json), parsed, so a song's lyrics are asked
// for once (a song without lyrics too). Never in the repository. Each copy carries the structure's version
// (LYRICS_FORMAT): one of another version is asked for again.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LYRICS_FORMAT } from '../../web/src/lyrics/parse.js';

export async function cachedLyrics(dir, sourceId, id, fetch, format = LYRICS_FORMAT) {
  const file = path.join(dir, `${sourceId}-${String(id).replace(/[^\w.-]/g, '_')}.json`);
  try {
    const kept = JSON.parse(await readFile(file, 'utf8'));
    if (kept.v === format) return kept.lyrics;
  } catch {
    // not asked for yet
  }
  const lyrics = await fetch(); // (a failure is not kept: asked again next time)
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ v: format, at: Date.now(), lyrics }));
  return lyrics;
}
