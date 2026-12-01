import { open, stat, writeFile } from 'node:fs/promises';

const SUFFIX = '.soundscape.json';
const LIMIT = 256 * 1024;
const checkName = (file) => {
  if (!file.toLowerCase().endsWith(SUFFIX)) throw new Error('Choose a .soundscape.json file');
};

export async function readSceneFile(file) {
  checkName(file);
  if (!(await stat(file)).isFile()) throw new Error('Choose a .soundscape.json file');
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (info.size > LIMIT) throw new Error('Scene file exceeds 256 KB');
    const buffer = Buffer.alloc(LIMIT + 1);
    let length = 0;
    while (length <= LIMIT) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > LIMIT) throw new Error('Scene file exceeds 256 KB');
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

export function registerScenes(handle, { dialog, window }) {
  const filters = [{ name: 'Soundscape scene', extensions: ['json'] }];
  handle('scene:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window(), { properties: ['openFile'], filters });
    return canceled || !filePaths.length ? null : readSceneFile(filePaths[0]);
  });
  handle('scene:save', async (text) => {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > LIMIT) throw new Error('Scene file exceeds 256 KB');
    const { canceled, filePath } = await dialog.showSaveDialog(window(), { defaultPath: `scene${SUFFIX}`, filters });
    if (canceled || !filePath) return false;
    checkName(filePath);
    await writeFile(filePath, text, 'utf8');
    return true;
  });
}
