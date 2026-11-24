import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const desktopDir = path.resolve(import.meta.dirname, '..');
const webDir = path.join(desktopDir, '..', 'web');
const electron = createRequire(import.meta.url)('electron');
const env = { ...process.env };
// Some Electron-based terminals set this, which would turn the child into plain Node.
delete env.ELECTRON_RUN_AS_NODE;

async function answers(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

let vite;
try {
  if (process.argv.includes('--dev')) {
    const url = new URL(env.SOUNDSCAPE_URL ?? 'http://localhost:5322/garden.html');
    env.SOUNDSCAPE_URL = url.href;
    if (!await answers(url)) {
      const port = url.port || '5322';
      vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', port, '--strictPort'], { cwd: webDir, stdio: 'inherit' });
      let ready = false;
      for (let attempt = 0; attempt < 100 && vite.exitCode === null && !vite.signalCode; attempt++) {
        if (await answers(url)) {
          ready = true;
          break;
        }
        await delay(200);
      }
      if (!ready) throw new Error(`Vite did not start at ${url.href}. Install the web dependencies and check port ${port}.`);
    }
  } else {
    delete env.SOUNDSCAPE_URL;
  }
  const app = spawn(electron, [desktopDir], { env, stdio: 'inherit' });
  const [code, signal] = await once(app, 'exit');
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
} finally {
  vite?.kill();
}
