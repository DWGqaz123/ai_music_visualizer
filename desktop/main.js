// Soundscape desktop: Electron main process. The window shows the web garden (web/garden.html); the
// page talks to the main process only through the few IPC calls exposed by preload.cjs.
//
// Sources: the two hand-tuned songs are served with the page (HTTP, as in the browser); the other
// sources live here, behind the same interface (list / songDetail / audio / lyrics):
//   local    - imported audio files (sources/local.js)
//   netease  - NetEase Cloud Music (sources/netease/: the user's own login on NetEase's web page, search, the
//              play URL NetEase gives that account; the login cookie stays in the keychain and here)
// Deep layer (deep/): the user's own MVSEP key (keychain-encrypted, never sent to the page), one song
// analysed at a time, features cached in <userData>/features/<source>-<id>/. Kept stems: imported files
// next to their features; NetEase songs in their own store <userData>/restricted/netease/<id>/ (course
// project phase only, so access can be managed apart later).
//
// Page URL: SOUNDSCAPE_URL (scripts/run.mjs starts the web dev server and sets it).

import { BrowserWindow, Menu, app, dialog, ipcMain, safeStorage } from 'electron';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MvsepClient } from './deep/mvsep.js';
import { LocalModels } from './deep/local.js';
import { DeepPipeline } from './deep/pipeline.js';
import { Settings } from './deep/settings.js';
import { AUDIO_EXTENSIONS, LocalLibrary } from './sources/local.js';
import { cachedLyrics } from './sources/lyrics-cache.js';
import { httpApi, libraryApi } from './sources/netease/api.js';
import { NeteaseSource } from './sources/netease/index.js';
import { clearWebLogin, webLogin } from './sources/netease/web-login.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_URL = process.env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html';
const PAGE_ORIGIN = new URL(PAGE_URL).origin;
// tests point the app at a throwaway data folder and a mock MVSEP server
if (process.env.SOUNDSCAPE_USER_DATA) app.setPath('userData', process.env.SOUNDSCAPE_USER_DATA);
const MVSEP_TEST = process.env.SOUNDSCAPE_MVSEP_API ? { base: process.env.SOUNDSCAPE_MVSEP_API, pollMs: 200, busyRetryMs: 200 } : {};
// and at a mock NetEase server (no account)
const neteaseApi = () => (process.env.SOUNDSCAPE_NETEASE_API ? httpApi(process.env.SOUNDSCAPE_NETEASE_API) : libraryApi(path.join(app.getPath('userData'), 'netease')));

let win = null;
let sources = null;
let settings = null;
let deep = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: 'Soundscape',
    backgroundColor: '#16162a',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // the garden keeps time with the audio clock
    },
  });
  // the window only ever shows the garden: no navigation away, no new windows (a dropped file would
  // otherwise replace the page)
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== PAGE_ORIGIN) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadURL(PAGE_URL);
  win.on('closed', () => (win = null));
}

// IPC: only from our own page
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!win || e.sender !== win.webContents || new URL(e.senderFrame.url).origin !== PAGE_ORIGIN) {
      throw new Error('IPC from an unknown page');
    }
    return fn(...args);
  });
}

function source(id) {
  const s = sources[id];
  if (!s) throw new Error(`Unknown source ${id}`);
  return s;
}

async function importPaths(paths) {
  const result = await sources.local.import(paths);
  win?.webContents.send('library:changed', { added: result.added, skipped: result.skipped });
  return result;
}

async function pickAndImport() {
  if (!win) return { added: [], skipped: [] };
  const r = await dialog.showOpenDialog(win, {
    title: 'Import audio files',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXTENSIONS.map((e) => e.slice(1)) }],
  });
  return r.canceled ? { added: [], skipped: [] } : importPaths(r.filePaths);
}

const command = (action) => win?.webContents.send('player:command', action);

// the menu's own items in the page's language (the page tells it: app:lang); the system's menus (app, Edit,
// View, Window) follow the system's language
const MENU_ZH = {
  File: '文件', 'Import Audio Files…': '导入音频文件…', Playback: '播放', 'Play / Pause        Space': '播放 / 暂停        空格',
  Previous: '上一首', Next: '下一首', 'Volume Up': '音量加', 'Volume Down': '音量减', 'Repeat Mode': '循环模式',
};

function buildMenu(lang = 'en') {
  const mac = process.platform === 'darwin';
  const L = (s) => (lang === 'zh' ? MENU_ZH[s] ?? s : s);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: L('File'),
      submenu: [
        { label: L('Import Audio Files…'), accelerator: 'CmdOrCtrl+O', click: () => pickAndImport() },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    // Playback: the page acts (as for its own keys). Space is shown in the label only: as a menu shortcut it
    // would take the space key from text fields (the NetEase search).
    {
      label: L('Playback'),
      submenu: [
        { label: L('Play / Pause        Space'), click: () => command('playPause') },
        { type: 'separator' },
        { label: L('Previous'), accelerator: 'CmdOrCtrl+Left', click: () => command('previous') },
        { label: L('Next'), accelerator: 'CmdOrCtrl+Right', click: () => command('next') },
        { type: 'separator' },
        { label: L('Volume Up'), accelerator: 'CmdOrCtrl+Up', click: () => command('volumeUp') },
        { label: L('Volume Down'), accelerator: 'CmdOrCtrl+Down', click: () => command('volumeDown') },
        { type: 'separator' },
        { label: L('Repeat Mode'), click: () => command('mode') },
      ],
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  sources = {
    local: new LocalLibrary(app.getPath('userData')),
    netease: new NeteaseSource(app.getPath('userData'), { api: neteaseApi(), safe: safeStorage }),
  };
  handle('source:list', (sourceId, opts) => source(sourceId).list(opts));
  handle('source:detail', (sourceId, id) => source(sourceId).songDetail(id));
  handle('source:audio', async (sourceId, id) => {
    const { data, mime } = await source(sourceId).audio(id);
    return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mime };
  });
  // lyrics, parsed (never the raw text): NetEase's kept on this computer, an imported file's read each time
  handle('source:lyrics', (sourceId, id) => (sourceId === 'netease'
    ? cachedLyrics(path.join(app.getPath('userData'), 'lyrics'), sourceId, id, () => sources.netease.lyrics(id))
    : source(sourceId).lyrics(id)));
  handle('library:pick', () => pickAndImport());
  // NetEase account: the page sees the state and the QR image, never the cookie
  handle('netease:status', () => sources.netease.status());
  handle('netease:login', async () => {
    const r = await sources.netease.loginWithCookie(await webLogin(win));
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

  // deep layer
  settings = new Settings(app.getPath('userData'), safeStorage);
  // optional local models (Deep panel "Local models"): in the app's data folder; SOUNDSCAPE_LOCAL_WEIGHTS (a
  // folder holding the weights already, for development) is linked instead of downloading them
  const local = new LocalModels({
    dir: path.join(app.getPath('userData'), 'local-models'),
    analysisDir: path.join(here, '..', 'analysis'),
    weightsFrom: process.env.SOUNDSCAPE_LOCAL_WEIGHTS ?? null,
    onProgress: (p) => win?.webContents.send('deep:localProgress', p),
  });
  deep = new DeepPipeline({
    local,
    dataDir: app.getPath('userData'),
    workRoot: path.join(tmpdir(), 'soundscape-deep'),
    analysisDir: path.join(here, '..', 'analysis'),
    settings,
    client: (token) => new MvsepClient({ token, ...MVSEP_TEST }),
    onProgress: (p) => win?.webContents.send('deep:progress', p),
    stemStores: { netease: path.join(app.getPath('userData'), 'restricted', 'netease') },
  });
  handle('deep:settings', () => settings.public());
  handle('deep:setSettings', (s) => settings.setDeep(s ?? {}));
  // a key is checked with MVSEP before it is stored
  handle('deep:setKey', async (key) => {
    if (typeof key !== 'string' || !key.trim()) throw new Error('Enter a key');
    const account = await new MvsepClient({ token: key.trim(), ...MVSEP_TEST }).user();
    await settings.setKey(key.trim());
    return account;
  });
  handle('deep:clearKey', () => settings.clearKey());
  // local models: status, install (progress as deep:localProgress), cancel, uninstall; the plan with them
  // (with what the panel shows before installing: sources and licences, the download for this platform)
  handle('deep:local', async () => ({ ...(await local.status()), sources: deep.localConfig.sources ?? [], downloadMB: deep.localConfig.downloadMB?.[process.platform] ?? null }));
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
  handle('deep:preview', (opts) => deep.preview(opts ?? {}));
  // a local job failed: the song again with that job on MVSEP (the user's choice: it costs credits)
  handle('deep:useMvsep', (sourceId, id) => deep.retryWithMvsep(sourceId, id));
  // the player's remembered state (the page checks what it reads back)
  handle('player:load', () => settings.player());
  handle('player:save', (state) => settings.setPlayer(state));
  // the Colours panel's changes (all songs, and per song)
  handle('colours:load', () => settings.colours());
  handle('colours:save', (store) => settings.setColours(store));
  // the page's language: the menu follows
  handle('app:lang', (lang) => buildMenu(lang === 'zh' ? 'zh' : 'en'));
  handle('deep:status', async (sourceId, id) => ({ ready: await deep.ready(sourceId, id), progress: deep.status(sourceId, id) }));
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
    const song = await source(sourceId).songDetail(id);
    deep.enqueue({ source: sourceId, id, title: song.title, artist: song.artist, kind: 'gender' });
  });
  handle('deep:cache', () => deep.cacheInfo());
  handle('deep:list', () => deep.list());
  handle('deep:clearCache', () => deep.clearCache());
  handle('deep:clearStore', (sourceId) => deep.clearStore(String(sourceId)));
  handle('deep:file', async (sourceId, id, rel) => {
    const b = await deep.file(sourceId, id, rel);
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  });
  handle('library:import', (paths) => importPaths(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []));
  buildMenu();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
