import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packager } from '@electron/packager';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Build this package on an Apple Silicon Mac.');

const desktop = path.join(import.meta.dirname, '..');
const root = path.dirname(desktop);
const out = path.join(desktop, 'out');
const release = path.join(out, 'macos');
const source = path.join(out, 'ffmpeg-mac-arm64');
const buildFfmpeg = path.join(import.meta.dirname, 'build-ffmpeg-mac.sh');
const pkg = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const require = createRequire(import.meta.url);
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

function copy(from, to) {
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
}

function standalone(file) {
  const dylibs = execFileSync('/usr/bin/otool', ['-L', file], { encoding: 'utf8' }).split('\n').slice(1).filter(Boolean);
  if (dylibs.some((line) => !/^\s+(\/usr\/lib\/|\/System\/Library\/)/.test(line))) {
    throw new Error(`${path.basename(file)} links to non-system libraries.`);
  }
  if (!execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(' ').includes('arm64')) {
    throw new Error(`${path.basename(file)} does not support arm64.`);
  }
}

const uv = realpathSync(execFileSync('/usr/bin/which', ['uv'], { encoding: 'utf8' }).trim());
standalone(uv);
run('/bin/bash', [buildFfmpeg, source], desktop);
run('npm', ['run', 'build'], desktop);

const stage = mkdtempSync(path.join(tmpdir(), 'soundscape-pack-'));
try {
  const app = path.join(stage, 'app');
  const resources = path.join(stage, 'resources');
  mkdirSync(app);
  const { scripts, devDependencies, ...runtimePackage } = pkg;
  // npm ci needs the original dependency lock. Reuse it before relocating the entry point.
  copy(path.join(desktop, 'package.json'), path.join(app, 'package.json'));
  copy(path.join(desktop, 'package-lock.json'), path.join(app, 'package-lock.json'));
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], app);
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...runtimePackage, main: 'desktop/main.js', productName: 'Soundscape' }));
  rmSync(path.join(app, 'package-lock.json'));

  for (const entry of ['main.js', 'preload.cjs', 'renderer.js', 'menu.js', 'ipc', 'deep', 'sources']) {
    copy(path.join(desktop, entry), path.join(app, 'desktop', entry));
  }
  // Settings, analysis validation, and lyrics use these pure modules in the main process.
  for (const entry of ['colours.js', 'data/analysisFormat.js', 'data/bassSpectrum.js', 'data/EventTrack.js',
    'garden/gardenState.js', 'garden/guitarState.js', 'garden/perceive.js', 'garden/saxState.js',
    'lyrics/parse.js', 'sim/params.js']) {
    copy(path.join(root, 'web', 'src', entry), path.join(app, 'web', 'src', entry));
  }
  // Load the staged settings module to catch missing transitive imports before signing.
  await import(pathToFileURL(path.join(app, 'desktop/deep/settings.js')).href);
  copy(path.join(out, 'renderer'), path.join(resources, 'renderer'));
  for (const entry of ['chunks.py', 'common.py', 'deep.py', 'events.py', 'export.py', 'features.py', 'finalize.py',
    'format_version.py', 'ingest_mvsep.py', 'routing.py', 'separation_io.py', 'transcription.py', 'pyproject.toml', 'uv.lock',
    'local/local_sep.py', 'local/mega53_model.py', 'local/orchestral.py', 'local/pyproject.toml', 'local/uv.lock']) {
    copy(path.join(root, 'analysis', entry), path.join(resources, 'analysis', entry));
  }
  copy(path.join(root, 'config', 'default-song.json'), path.join(resources, 'config', 'default-song.json'));
  copy(uv, path.join(resources, 'bin', 'uv'));
  for (const entry of ['ffmpeg', 'ffprobe']) {
    const binary = path.join(source, entry);
    standalone(binary);
    copy(binary, path.join(resources, 'bin', entry));
  }
  for (const entry of ['COPYING.LGPLv2.1', ...readdirSync(source).filter((file) => file.endsWith('.tar.xz'))]) {
    copy(path.join(source, entry), path.join(resources, 'licenses', 'ffmpeg', entry));
  }
  copy(buildFfmpeg, path.join(resources, 'licenses', 'ffmpeg', path.basename(buildFfmpeg)));
  for (const entry of ['LICENSE-APACHE', 'LICENSE-MIT']) {
    copy(path.resolve(uv, '..', '..', entry), path.join(resources, 'licenses', 'uv', entry));
  }

  const [product] = await packager({
    dir: app, out: release, name: 'Soundscape', appBundleId: 'org.soundscape.desktop',
    arch: 'arm64', platform: 'darwin', asar: true, prune: false, overwrite: true,
    electronVersion: require('electron/package.json').version,
    extraResource: readdirSync(resources).map((entry) => path.join(resources, entry)),
    // Ad-hoc signatures have no Team ID for hardened runtime library validation.
    osxSign: {
      identity: '-', identityValidation: false, continueOnError: false,
      optionsForFile: () => ({ hardenedRuntime: false }),
    },
  });
  const bundle = path.join(product, 'Soundscape.app');
  const zip = path.join(release, `Soundscape-${pkg.version}-mac-arm64.zip`);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], desktop);
  rmSync(zip, { force: true });
  run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, zip], desktop);
  console.log(zip);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
