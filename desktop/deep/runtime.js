import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runJsonLines } from './jsonlines.js';

// Packaged Python dependencies and checkpoints live outside the signed bundle.
export function packagedAnalysis(resources, dataDir) {
  const analysisDir = path.join(resources, 'analysis');
  const bin = path.join(resources, 'bin');
  const uv = path.join(bin, 'uv');
  const ffmpeg = path.join(bin, 'ffmpeg');
  const data = path.join(dataDir, 'analysis-runtime');
  const env = {
    PATH: [bin, process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'].join(path.delimiter),
    PYTHONDONTWRITEBYTECODE: '1',
    UV_CACHE_DIR: path.join(data, 'cache'),
    UV_PYTHON_INSTALL_DIR: path.join(data, 'python'),
    TORCH_HOME: path.join(data, 'torch'),
  };
  const version = createHash('sha256')
    .update(readFileSync(path.join(analysisDir, 'uv.lock'))).digest('hex').slice(0, 16);
  const pythonEnv = path.join(data, `env-${version}`);
  const featureEnv = { ...env, UV_PROJECT_ENVIRONMENT: pythonEnv };
  const ready = path.join(pythonEnv, '.soundscape-ready');
  const checkpoint = path.join(env.TORCH_HOME, 'hub', 'checkpoints', 'beat_this-final0.ckpt');
  const project = ['--project', analysisDir, '--managed-python'];
  const python = ['run', ...project, '--offline', '--no-sync', 'python'];
  let pending;

  async function setup(signal) {
    if (await Promise.all([ready, checkpoint, path.join(pythonEnv, 'bin', 'python')].map((file) => access(file))).then(() => true, () => false)) return;
    const options = { env: featureEnv, signal, plain: true };
    await runJsonLines(uv, ['sync', ...project, '--locked', '--no-dev', '--python', '3.12'], options);
    // Loading the checkpoint during setup also verifies it can be read by the installed runtime.
    await runJsonLines(uv, [...python, '-c', 'from beat_this.inference import load_checkpoint; load_checkpoint("final0")'], options);
    await writeFile(ready, '');
  }

  function prepare(signal) {
    pending ??= setup(signal).finally(() => { pending = null; });
    return pending;
  }

  return {
    analysisDir, uv, ffmpeg, env, prepare,
    async runPy(args, options = {}) {
      await prepare(options.signal);
      return runJsonLines(uv, [...python, path.join(analysisDir, 'deep.py'), ...args], { ...options, env: featureEnv });
    },
  };
}
