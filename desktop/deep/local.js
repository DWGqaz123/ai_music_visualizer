// Optional local models (DESIGN.md 本机模型): installed into the app's data folder on request, never shipped
// with the app.
//   <dir>/env/       a uv project (analysis/local/pyproject.toml and uv.lock): PyTorch, audio-separator,
//                    transkun (its piano weights come with it)
//   <dir>/models/    the SW and DrumSep weights, from where they are published (local_sep.py download); in
//                    development `weightsFrom` (a folder holding them already) is linked instead
//   <dir>/installed.json   { device, selftest, bytes, at }: written last, so an interrupted install is not
//                    taken for an installed one
// install(): env -> weights -> a test run on a few seconds of synthetic audio (does it work, how fast);
// progress to onProgress({ stage: 'runtime' | 'env' | 'weights' | 'test' | 'done' | 'error' | 'cancelled', message }).
// run(): one job (the pipeline runs one at a time).

import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runJsonLines } from './jsonlines.js';
import { MEGA53, OrchestralWeights } from './orchestral.js';

async function dirSize(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else total += (await stat(p).catch(() => ({ size: 0 }))).size; // (a linked weight: its target's size)
  }
  return total;
}

export class LocalModels {
  // dir: <userData>/local-models; analysisDir: analysis/; spawn: the JSON-lines runner (tests replace it)
  constructor({ dir, analysisDir, runtime = null, weightsFrom = null, spawn = runJsonLines, onProgress = () => {} }) {
    Object.assign(this, { dir, analysisDir, runtime, weightsFrom, spawn, onProgress });
    this.env = path.join(dir, 'env');
    this.models = path.join(dir, 'models');
    this.script = path.join(analysisDir, 'local', 'local_sep.py');
    this.orchestral = new OrchestralWeights(path.join(dir, '..', 'orchestral-model'),
      path.join(analysisDir, '..', 'songs', '.mega53-v1', MEGA53.name), onProgress);
    this.installing = null; // { stage, abort } while installing
  }

  // the install record, or null
  async installed() {
    if (this.installing) return null;
    return JSON.parse(await readFile(path.join(this.dir, 'installed.json'), 'utf8').catch(() => 'null'));
  }

  async status() {
    const rec = await this.installed();
    return { installed: !!rec, ...(rec ?? {}), installing: this.installing ? { stage: this.installing.stage } : null, platform: process.platform };
  }

  py(args, opts) {
    const offline = this.runtime ? ['--offline', '--no-sync', '--managed-python'] : [];
    return this.spawn(this.runtime?.uv ?? 'uv', ['run', ...offline, '--project', this.env, 'python', this.script, ...args], {
      ...opts, env: this.runtime?.env, missing: 'The local models need `uv` (Python) on this computer',
    });
  }

  async install() {
    if (this.installing) return;
    const abort = new AbortController();
    this.installing = { stage: 'env', abort };
    const say = (stage, message = '') => {
      this.installing.stage = stage;
      this.onProgress({ stage, message });
    };
    const { signal } = abort;
    try {
      await rm(path.join(this.dir, 'installed.json'), { force: true });
      if (this.runtime) {
        say('runtime', 'Installing the analysis runtime and beat model');
        await this.runtime.prepare(signal);
      }
      say('env', 'Installing PyTorch, audio-separator and Transkun');
      await mkdir(this.env, { recursive: true });
      for (const f of ['pyproject.toml', 'uv.lock']) await cp(path.join(this.analysisDir, 'local', f), path.join(this.env, f));
      const interpreter = this.runtime ? ['--managed-python', '--python', '3.12'] : [];
      await this.spawn(this.runtime?.uv ?? 'uv', ['sync', '--project', this.env, '--frozen', ...interpreter], {
        signal, plain: true, env: this.runtime?.env, missing: 'The local models need `uv` (Python) on this computer',
      });
      say('weights', 'Downloading the SW and DrumSep weights');
      await mkdir(this.models, { recursive: true });
      if (this.weightsFrom) {
        for (const f of await readdir(this.weightsFrom)) await symlink(path.join(this.weightsFrom, f), path.join(this.models, f)).catch(() => {});
      } else await this.py(['download', '--models', this.models], { signal });
      say('test', 'Trying them on a few seconds of audio');
      const test = await this.py(['selftest', '--models', this.models], { signal });
      const rec = { device: test.done.device, selftest: test.done.secondsPerSecond, peakMB: test.done.peakMB, bytes: await dirSize(this.dir), at: Date.now() };
      await writeFile(path.join(this.dir, 'installed.json'), JSON.stringify(rec, null, 1));
      this.installing = null;
      this.onProgress({ stage: 'done', ...rec });
    } catch (err) {
      const cancelled = err.kind === 'cancelled';
      this.installing = null;
      if (cancelled) await rm(this.dir, { recursive: true, force: true });
      this.onProgress({ stage: cancelled ? 'cancelled' : 'error', message: err.message });
    }
  }

  cancel() {
    this.installing?.abort.abort();
  }

  async uninstall() {
    this.cancel();
    await rm(this.dir, { recursive: true, force: true });
  }

  // one job (local_sep.py run): resolves with its done record
  async run(job, input, out, { signal, onLine } = {}) {
    return (await this.py(['run', job, input, out, '--models', this.models], { signal, onLine })).done;
  }

  async runOrchestral(input, other, out, opts) {
    return (await this.py(['orchestral', input, other, out, '--ckpt', this.orchestral.file], opts)).done;
  }
}

