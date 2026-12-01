import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export function registerAnalysis(handle, { deep, settings, local, sources, client }) {
  handle('deep:settings', () => settings.public());
  handle('deep:setSettings', (s) => settings.setDeep(s ?? {}));
  // a key is checked with MVSEP before it is stored
  handle('deep:setKey', async (key) => {
    if (typeof key !== 'string' || !key.trim()) throw new Error('Enter a key');
    const account = await client(key.trim()).user();
    await settings.setKey(key.trim());
    return account;
  });
  handle('deep:clearKey', () => settings.clearKey());
  // local models: status, install (progress as deep:localProgress), cancel, uninstall; the plan with them
  // (with what the panel shows before installing: sources and licences, the download for this platform)
  handle('deep:local', async () => ({ ...(await local.status()), orchestral: await local.orchestral.status(),
    sources: deep.localConfig.sources ?? [], downloadMB: deep.localConfig.downloadMB?.[process.platform] ?? null }));
  handle('deep:localInstall', () => {
    local.install(); // (runs on: its progress is sent)
    return local.status();
  });
  handle('deep:localCancel', () => local.cancel());
  handle('deep:localUninstall', async () => {
    if (deep.current) throw new Error('An analysis is running: wait for it or cancel it first');
    await local.uninstall();
    return local.status();
  });
  handle('deep:orchestralInstall', async () => {
    if (!(await local.installed())) throw new Error('Install the local models first');
    local.orchestral.install();
  });
  handle('deep:orchestralCancel', () => local.orchestral.cancel());
  handle('deep:orchestralUninstall', async () => {
    if (deep.current) throw new Error('An analysis is running: wait for it or cancel it first');
    await local.orchestral.uninstall();
    await settings.setDeep({ orchestral: false });
  });
  handle('deep:preview', (opts) => deep.preview(opts ?? {}));
  // a local job failed: the song again with that job on MVSEP (the user's choice: it costs credits)
  handle('deep:useMvsep', (sourceId, id) => deep.retryWithMvsep(sourceId, id));
  handle('deep:status', async (sourceId, id) => ({ ready: await deep.cache.ready(sourceId, id), progress: deep.status(sourceId, id) }));
  handle('deep:analyse', async (sourceId, id) => {
    if (sourceId === 'local') {
      const song = await sources.local.songDetail(id);
      deep.enqueue({ source: 'local', id, title: song.title, artist: song.artist, input: await sources.local.filePath(id), keepSetting: 'keepStems' });
    } else if (sourceId === 'netease') {
      const song = await sources.netease.songDetail(id);
      // the audio is fetched (same play URL rules) when the job starts, into its work folder
      const fetchInput = async (work) => {
        const { data, ext } = await sources.netease.audio(id);
        const file = path.join(work, `input${ext}`);
        await writeFile(file, data);
        return file;
      };
      deep.enqueue({ source: 'netease', id, title: song.title, artist: song.artist, fetchInput, keepSetting: 'keepNeteaseStems' });
    } else throw new Error(`Deep analysis is not available for ${sourceId} songs`);
  });
  handle('deep:cancel', (sourceId, id) => deep.cancel(sourceId, id));
  // the Deep panel's "Split two singers" on an analysed song
  handle('deep:splitSingers', async (sourceId, id) => {
    if (!Object.hasOwn(sources, sourceId)) throw new Error(`Unknown source ${sourceId}`);
    const song = await sources[sourceId].songDetail(id);
    deep.enqueue({ source: sourceId, id, title: song.title, artist: song.artist, kind: 'gender' });
  });
  handle('deep:cache', () => deep.cache.info());
  handle('deep:list', () => deep.cache.list());
  handle('deep:clearCache', () => deep.clearCache());
  handle('deep:clearStore', (sourceId) => deep.clearStore(String(sourceId)));
  handle('deep:file', async (sourceId, id, rel) => {
    const b = await deep.cache.file(sourceId, id, rel);
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  });
}
