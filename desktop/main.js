// Soundscape desktop: Electron main process. The window shows the web garden (web/garden.html); the
// page talks to the main process only through the few IPC calls exposed by preload.cjs.
//
// Sources: the two hand-tuned songs are served with the page (HTTP, as in the browser); the other
// sources live here, behind the same interface (list / songDetail / audio / lyrics):
//   local  - imported audio files (sources/local.js)
//
// Page URL: SOUNDSCAPE_URL (scripts/run.mjs starts the web dev server and sets it).

import { BrowserWindow, Menu, app, dialog, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIO_EXTENSIONS, LocalLibrary } from './sources/local.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_URL = process.env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html';
const PAGE_ORIGIN = new URL(PAGE_URL).origin;
// tests point the app at a throwaway data folder
if (process.env.SOUNDSCAPE_USER_DATA) app.setPath('userData', process.env.SOUNDSCAPE_USER_DATA);

let win = null;
let sources = null;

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

function buildMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Import Audio Files…', accelerator: 'CmdOrCtrl+O', click: () => pickAndImport() },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  sources = { local: new LocalLibrary(app.getPath('userData')) };
  handle('source:list', (sourceId, opts) => source(sourceId).list(opts));
  handle('source:detail', (sourceId, id) => source(sourceId).songDetail(id));
  handle('source:audio', async (sourceId, id) => {
    const { data, mime } = await source(sourceId).audio(id);
    return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mime };
  });
  handle('source:lyrics', (sourceId, id) => source(sourceId).lyrics(id));
  handle('library:pick', () => pickAndImport());
  handle('library:import', (paths) => importPaths(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []));
  buildMenu();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
