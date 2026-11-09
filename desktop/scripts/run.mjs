// Start the desktop app: makes sure the web garden is being served (starts `vite` in ../web unless it
// already answers), then launches Electron on it.
//   npm run dev    (same as npm start for now; packaging comes later)
// ELECTRON_RUN_AS_NODE is removed from the environment: terminals inside VS Code (itself Electron) set
// it, and it turns Electron into plain Node.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.join(here, '..');
const webDir = path.join(desktopDir, '..', 'web');
const url = process.env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html';

const answers = async () => {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
};

let vite = null;
if (!(await answers())) {
  vite = spawn('npx', ['vite', '--port', new URL(url).port || '5322', '--strictPort'], { cwd: webDir, stdio: 'inherit' });
  for (let i = 0; i < 100 && !(await answers()); i++) await new Promise((r) => setTimeout(r, 200));
}

const env = { ...process.env, SOUNDSCAPE_URL: url };
delete env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)('electron'); // path of the Electron binary
const app = spawn(electron, [desktopDir], { env, stdio: 'inherit' });
app.on('exit', (code) => {
  vite?.kill();
  process.exit(code ?? 0);
});
