// Soundscape desktop: Electron main process. The window shows the web garden (web/garden.html); the
// page talks to the main process only through the few IPC calls exposed by preload.cjs.
//
// Sources behind the same interface (list / songDetail / audio / lyrics):
//   local    - imported audio files (sources/local.js)
//   netease  - NetEase Cloud Music (sources/netease/: the user's own login on NetEase's web page, search, the
//              play URL NetEase gives that account; the login cookie stays in the keychain and here)
// Deep layer (deep/): the user's own MVSEP key (keychain-encrypted, never sent to the page), one song
// analysed at a time, features cached in <userData>/features/<source>-<id>/. Kept stems: imported files
// next to their features; NetEase songs in their own store <userData>/restricted/netease/<id>/ (course
// project phase only, so access can be managed apart later).
//
// The production page uses the bundled renderer. SOUNDSCAPE_URL selects a development or test server.

import { BrowserWindow, app, dialog, ipcMain, safeStorage } from 'electron';
import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MvsepClient } from './deep/mvsep.js';
import { LocalModels } from './deep/local.js';
import { DeepPipeline, wavToFlac } from './deep/pipeline.js';
import { packagedAnalysis } from './deep/runtime.js';
import { Settings } from './deep/settings.js';
import { installMenu } from './menu.js';
import { LocalLibrary } from './sources/local.js';
import { httpApi, libraryApi } from './sources/netease/api.js';
import { NeteaseSource } from './sources/netease/index.js';
import { registerAnalysis } from './ipc/analysis.js';
import { registerPreferences } from './ipc/preferences.js';
import { registerScenes } from './ipc/scenes.js';
import { registerSources } from './ipc/sources.js';
import { RENDERER_PAGE, RENDERER_URL, serveRenderer } from './renderer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const devUrl = !app.isPackaged && process.env.SOUNDSCAPE_URL;
const pageUrl = new URL(devUrl || RENDERER_URL);
const rendererDir = app.isPackaged ? path.join(process.resourcesPath, 'renderer') : path.join(here, 'out', 'renderer');
// tests point the app at a throwaway data folder and a mock MVSEP server
if (process.env.SOUNDSCAPE_USER_DATA) app.setPath('userData', process.env.SOUNDSCAPE_USER_DATA);
const MVSEP_TEST = process.env.SOUNDSCAPE_MVSEP_API ? { base: process.env.SOUNDSCAPE_MVSEP_API, pollMs: 200, busyRetryMs: 200 } : {};
// and at a mock NetEase server (no account)
const neteaseApi = () => (process.env.SOUNDSCAPE_NETEASE_API ? httpApi(process.env.SOUNDSCAPE_NETEASE_API) : libraryApi());

let win = null;

function isPlayerUrl(url) {
  if (!URL.canParse(url)) return false;
  const { protocol, host, pathname } = new URL(url);
  return protocol === pageUrl.protocol && host === pageUrl.host && (Boolean(devUrl) || pathname === pageUrl.pathname);
}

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
  const guard = (e, url) => { if (!isPlayerUrl(url)) e.preventDefault(); };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadURL(pageUrl.href).catch((err) => {
    if (win) dialog.showErrorBox('Soundscape could not open', err.message);
  });
  win.on('closed', () => (win = null));
}

// IPC: only from our own page
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || !isPlayerUrl(e.senderFrame?.url)) {
      throw new Error('IPC from an unknown page');
    }
    return fn(...args);
  });
}

const send = (channel, payload) => win?.webContents.send(channel, payload);

app.whenReady().then(async () => {
  if (!devUrl) {
    try {
      await access(path.join(rendererDir, RENDERER_PAGE));
    } catch {
      dialog.showErrorBox('Soundscape could not open', app.isPackaged
        ? 'The application is missing its renderer files. Reinstall Soundscape.'
        : 'Build the desktop renderer first with npm run build in desktop/.');
      app.exit(1);
      return;
    }
    serveRenderer(rendererDir);
  }
  const dataDir = app.getPath('userData');
  const runtime = app.isPackaged ? packagedAnalysis(process.resourcesPath, dataDir) : null;
  const analysisDir = runtime?.analysisDir ?? path.join(here, '..', 'analysis');
  const sources = {
    local: new LocalLibrary(dataDir),
    netease: new NeteaseSource(dataDir, { api: neteaseApi(), safe: safeStorage }),
  };
  const client = (token) => new MvsepClient({ token, ...MVSEP_TEST });
  const settings = new Settings(dataDir, safeStorage);
  // optional local models (Deep panel "Local models"): in the app's data folder; SOUNDSCAPE_LOCAL_WEIGHTS (a
  // folder holding the weights already, for development) is linked instead of downloading them
  const local = new LocalModels({
    dir: path.join(dataDir, 'local-models'),
    analysisDir,
    runtime,
    weightsFrom: process.env.SOUNDSCAPE_LOCAL_WEIGHTS ?? null,
    onProgress: (p) => send('deep:localProgress', p),
  });
  const deep = new DeepPipeline({
    local,
    dataDir: dataDir,
    workRoot: process.env.SOUNDSCAPE_ISOLATE_WORK === '1'
      ? path.join(dataDir, 'work')
      : path.join(tmpdir(), 'soundscape-deep'),
    analysisDir,
    runPy: runtime?.runPy,
    toFlac: runtime ? (src, dest, opts) => wavToFlac(src, dest, { ...opts, ffmpeg: runtime.ffmpeg }) : undefined,
    settings,
    client,
    onProgress: (p) => send('deep:progress', p),
    stemStores: { netease: path.join(dataDir, 'restricted', 'netease') },
  });

  const importAudio = registerSources(handle, { sources, dataDir, window: () => win, send });
  const menuActions = { importAudio, command: (action) => send('player:command', action) };
  registerPreferences(handle, { settings, setLang: (lang) => installMenu(lang, menuActions) });
  registerScenes(handle, { dialog, window: () => win });
  registerAnalysis(handle, { deep, settings, local, sources, client });
  installMenu('en', menuActions);
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
