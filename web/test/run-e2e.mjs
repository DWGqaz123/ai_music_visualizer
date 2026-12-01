import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, 'web/e2e-out/regression'));
const fixture = await mkdtemp(path.join(tmpdir(), 'soundscape-regression-'));
const kinds = { '.json': 'application/json', '.wav': 'audio/wav', '.f32': 'application/octet-stream' };
const assets = {
  name: 'soundscape-regression-fixtures',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://localhost').pathname;
      if (!/^\/(config|songs)\//.test(url)) return next();
      const ext = path.extname(url);
      if (!kinds[ext]) {
        res.writeHead(404).end();
        return;
      }
      try {
        const data = await readFile(path.join(fixture, url));
        res.writeHead(200, { 'Content-Type': kinds[ext] }).end(data);
      } catch (err) {
        if (err.code !== 'ENOENT') return next(err);
        res.writeHead(404).end();
      }
    });
  },
};

function run(cmd, args, cwd, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${args[0]} failed (${signal ?? code})`));
    });
  });
}

let server;
try {
  await run('uv', ['run', '--locked', 'python', '../web/test/fixtures.py', fixture], path.join(root, 'analysis'));
  server = await createServer({
    root: path.join(root, 'web'),
    publicDir: false,
    plugins: [assets],
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
  });
  await server.listen();
  const url = new URL('garden.html', server.resolvedUrls.local[0]).href;
  const env = { ...process.env, SOUNDSCAPE_URL: url, SOUNDSCAPE_COMMUNITY_URL: server.resolvedUrls.local[0], SOUNDSCAPE_E2E_FIXTURE: '1' };
  const tracks = ['Synthetic A.wav', 'Synthetic B.wav'].map((file) => path.join(fixture, file));
  const scenarios = [
    ['web', 'test/garden-seek.mjs', [path.join(out, 'garden')]],
    ['web', 'test/scene-preview.mjs', [path.join(out, 'scene-preview')]],
    ['web', 'test/community.mjs', [path.join(out, 'community')]],
    ['desktop', 'test/e2e.mjs', [path.join(out, 'player'), ...tracks]],
    ['desktop', 'test/deep-e2e.mjs', [path.join(out, 'deep'), path.join(fixture, 'Synthetic A.wav'), path.join(fixture, 'model-output')]],
    ['desktop', 'test/netease-e2e.mjs', [path.join(out, 'netease'), tracks[0], path.join(fixture, 'model-output')]],
  ];
  for (const [pkg, script, args] of scenarios) await run(process.execPath, [script, ...args], path.join(root, pkg), env);
  const instrumental = path.join(fixture, 'instrumental');
  await mkdir(instrumental);
  await run('uv', ['run', '--locked', 'python', '../web/test/fixtures.py', instrumental, 'instrumental'], path.join(root, 'analysis'));
  await run(process.execPath, ['test/deep-e2e.mjs', path.join(out, 'guitar-lead'), path.join(instrumental, 'Synthetic A.wav'),
    path.join(instrumental, 'model-output'), 'instrumental'], path.join(root, 'desktop'), env);
  await server.close();
  server = null;
  const desktopDir = path.join(root, 'desktop');
  delete env.SOUNDSCAPE_URL;
  await run('npm', ['run', 'build'], desktopDir);
  await run(process.execPath, ['test/e2e.mjs', path.join(out, 'desktop-build'), ...tracks], desktopDir, env);
  await run(process.execPath, ['test/scene-e2e.mjs', path.join(out, 'scene-files'), tracks[0]], desktopDir, env);
  console.log(`Regression screenshots: ${out}`);
} finally {
  await server?.close();
  await rm(fixture, { recursive: true, force: true });
}
