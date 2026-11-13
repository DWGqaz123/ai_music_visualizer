// Lyrics kept on this computer (<userData>/lyrics/<source>-<id>.json), parsed, so a song's lyrics are asked
// for once (a song without lyrics too). Never in the repository.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function cachedLyrics(dir, sourceId, id, fetch) {
  const file = path.join(dir, `${sourceId}-${String(id).replace(/[^\w.-]/g, '_')}.json`);
  try {
    return JSON.parse(await readFile(file, 'utf8')).lyrics;
  } catch {
    // not asked for yet
  }
  const lyrics = await fetch(); // (a failure is not kept: asked again next time)
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ at: Date.now(), lyrics }));
  return lyrics;
}
