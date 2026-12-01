import { dialog } from 'electron';
import path from 'node:path';
import { AUDIO_EXTENSIONS } from '../sources/local.js';
import { cachedLyrics } from '../sources/lyrics-cache.js';
import { NeteaseError } from '../sources/netease/index.js';
import { clearWebLogin, webLogin } from '../sources/netease/web-login.js';

export function registerSources(handle, { sources, dataDir, window, send }) {
  function source(id) {
    const s = Object.hasOwn(sources, id) ? sources[id] : null;
    if (!s) throw new Error(`Unknown source ${id}`);
    return s;
  }

  async function importPaths(paths) {
    const result = await sources.local.import(paths);
    send('library:changed', { added: result.added, skipped: result.skipped });
    return result;
  }

  async function pickAndImport() {
    const win = window();
    if (!win) return { added: [], skipped: [] };
    const r = await dialog.showOpenDialog(win, {
      title: 'Import audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO_EXTENSIONS.map((e) => e.slice(1)) }],
    });
    return r.canceled ? { added: [], skipped: [] } : importPaths(r.filePaths);
  }

  handle('source:list', (sourceId, opts) => source(sourceId).list(opts));
  handle('source:detail', (sourceId, id) => source(sourceId).songDetail(id));
  handle('source:audio', async (sourceId, id) => {
    try {
      const { data, mime } = await source(sourceId).audio(id);
      return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mime };
    } catch (err) {
      if (!(err instanceof NeteaseError)) throw err;
      return { error: { kind: err.kind, message: err.message } };
    }
  });
  // lyrics, parsed (never the raw text): NetEase's kept on this computer, an imported file's read each time
  handle('source:lyrics', (sourceId, id) => (sourceId === 'netease'
    ? cachedLyrics(path.join(dataDir, 'lyrics'), sourceId, id, () => sources.netease.lyrics(id))
    : source(sourceId).lyrics(id)));
  handle('library:pick', () => pickAndImport());
  // NetEase account: the player receives only the public state.
  handle('netease:status', () => sources.netease.status());
  handle('netease:login', async (fresh) => {
    if (fresh === true || (await sources.netease.status()).expired) await clearWebLogin();
    const r = await sources.netease.loginWithCookie(await webLogin(window()));
    console.log(`[netease] login stored${r.warning ? `: ${r.warning}` : ` (${r.nickname ?? 'account known'})`}`);
    return r;
  });
  handle('netease:logout', async () => {
    const status = await sources.netease.logout();
    await clearWebLogin();
    return status;
  });
  handle('netease:playlists', () => sources.netease.playlists());
  handle('netease:playlist', (id) => sources.netease.playlist(String(id)));
  handle('netease:daily', () => sources.netease.daily());
  handle('library:import', (paths) => importPaths(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []));
  return pickAndImport;
}
