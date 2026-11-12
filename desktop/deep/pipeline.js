// Deep layer jobs (main process): one song at a time, in order. For a song:
//   prepare   decode the audio to <work>/songs/<id>/original.flac (analysis/deep.py prepare)
//   MVSEP     the tier's jobs (config/default-song.json): upload -> queue -> separate -> download into
//             <work>/songs/<id>/stems/mvsep/<job>/. A job starts once its input exists, side by side
//             with the others (premium account assumed). Finished and started jobs are
//             kept, so a retry does not pay again. First the jobs every song needs (SW), then
//   detect    analysis/deep.py detect: which instruments the song has; the jobs marked `when` run only
//             for those (DrumSep with drums, Transkun with piano)
//   features  analysis/deep.py compute: ingest, finalize, features, events (+ export: web audio)
//   then      copy features/ (+ web/ when the stems are kept) to <data>/features/<source>-<id>/ and
//             delete the work folder: no audio of the song is left there.
// Progress goes to onProgress({ key, state, stage, parts: [{ job, stage, position, queue }], step,
// message, kind }); when done, features/deep.json gets `mvsep`: per-job queue / separate times, credits.
// A failure leaves the work folder (downloads kept for a retry); cancel deletes it.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MvsepError } from './mvsep.js';

// MVSEP lets a premium account hold at most 8 jobs at once (mvsep.com/queue). The app assumes premium;
// a free account answers a second job with "unprocessed file in queue" and the client waits and retries.
const MAX_PARALLEL = 8;
const sec = (ms) => Math.round(ms / 100) / 10;

// python runner: `uv run python deep.py <args>` in analysis/; resolves the last {"done": ...} line
export function runDeepPy(analysisDir, args, { onLine, signal } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn('uv', ['run', 'python', 'deep.py', ...args], { cwd: analysisDir, env });
    const kill = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', kill, { once: true });
    let done = null;
    let error = null;
    let buf = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue; // the pipeline's own logs
        try {
          const msg = JSON.parse(line);
          if (msg.done) done = msg;
          else if (msg.error) error = msg.error;
          else if (msg.stage) onLine?.(msg);
        } catch {
          // not ours
        }
      }
    });
    child.stderr.on('data', (c) => (stderr = (stderr + c).slice(-2000)));
    child.on('error', (err) => reject(new Error(err.code === 'ENOENT' ? 'The analysis needs `uv` (Python) on this computer' : err.message)));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', kill);
      if (signal?.aborted) reject(new MvsepError('cancelled', 'Cancelled'));
      else if (code === 0 && done) resolve(done);
      else reject(new Error(error ?? `analysis failed (${code}): ${stderr.split('\n').filter(Boolean).pop() ?? ''}`));
    });
  });
}

async function dirSize(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await stat(p)).size;
  }
  return total;
}

export class DeepPipeline {
  // dataDir: features cache root; workRoot: temporary folder; analysisDir: analysis/ (deep.py, uv env);
  // client(token) -> MvsepClient; runPy(args, opts) -> deep.py runner (replaced in tests)
  constructor({ dataDir, workRoot, analysisDir, settings, client, runPy = (args, o) => runDeepPy(analysisDir, args, o), onProgress = () => {} }) {
    Object.assign(this, { dataDir, workRoot, analysisDir, settings, client, runPy, onProgress });
    this.cacheDir = path.join(dataDir, 'features');
    this.tiers = JSON.parse(readFileSync(path.join(analysisDir, '..', 'config', 'default-song.json'), 'utf8')).deep.tiers;
    this.queue = []; // { key, ... } waiting
    this.current = null;
    this.state = new Map(); // key -> last progress
  }

  static key(source, id) {
    return `${source}-${id}`;
  }

  dir(source, id) {
    return path.join(this.cacheDir, DeepPipeline.key(source, id));
  }

  async ready(source, id) {
    try {
      return JSON.parse(await readFile(path.join(this.dir(source, id), 'features', 'deep.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  status(source, id) {
    return this.state.get(DeepPipeline.key(source, id)) ?? null;
  }

  progress(job, p) {
    const s = { key: job.key, source: job.source, id: job.id, ...p };
    this.state.set(job.key, s);
    this.onProgress(s);
  }

  // job: { source, id, title, artist, input (path of the audio), keepStems }
  enqueue(job) {
    job.key = DeepPipeline.key(job.source, job.id);
    if (this.current?.key === job.key || this.queue.some((j) => j.key === job.key)) return;
    this.queue.push(job);
    this.progress(job, { state: 'queued', stage: 'waiting' });
    this.next();
  }

  cancel(source, id) {
    const key = DeepPipeline.key(source, id);
    const i = this.queue.findIndex((j) => j.key === key);
    if (i >= 0) {
      const [job] = this.queue.splice(i, 1);
      this.progress(job, { state: 'cancelled' });
    }
    if (this.current?.key === key) this.current.abort.abort();
  }

  async next() {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift();
    job.abort = new AbortController();
    this.current = job;
    try {
      await this.run(job);
    } catch (err) {
      const kind = err.kind ?? 'failed';
      if (kind === 'cancelled') await rm(this.work(job), { recursive: true, force: true });
      this.progress(job, { state: kind === 'cancelled' ? 'cancelled' : 'error', kind, message: err.message });
    } finally {
      this.current = null;
      this.next();
    }
  }

  work(job) {
    return path.join(this.workRoot, job.key);
  }

  async run(job) {
    const { signal } = job.abort;
    const t0 = Date.now();
    const settings = await this.settings.public();
    const token = await this.settings.key();
    if (!token) throw new MvsepError('key', 'No MVSEP key: add yours in Settings');
    if (!settings.consented) throw new MvsepError('key', 'Confirm the MVSEP notice in Settings first');
    const tier = this.tiers[settings.tier];
    const work = this.work(job);
    const song = path.join(work, 'songs', job.id);
    const mvsep = path.join(song, 'stems', 'mvsep');
    const client = this.client(token);

    this.progress(job, { state: 'running', stage: 'prepare' });
    await this.runPy(['prepare', work, job.id, job.input], { signal });

    // jobs always run side by side (the app assumes a premium account); the credits before and after
    // give the cost
    const account = await client.user(signal);
    const parts = new Map(tier.jobs.map((j) => [j.name, { job: j.name, stage: 'waiting' }]));
    const ctx = { song, mvsep, client, signal, parallel: MAX_PARALLEL, parts, finished: new Set() };
    // 1. the jobs every song needs (SW; on hq also the dedicated models), side by side
    const mv = await this.runJobs(job, tier.jobs.filter((j) => !j.when), ctx);
    // 2. what the song really has (analysis/deep.py detect, local, a few seconds): DrumSep only with
    //    drums, Transkun only with piano
    this.progress(job, { state: 'running', stage: 'detect', parts: [...parts.values()].map((q) => ({ ...q })) });
    const plan = await this.runPy(['detect', work, job.id, '--tier', settings.tier], { signal });
    const later = tier.jobs.filter((j) => j.when && plan.jobs?.includes(j.name));
    for (const j of tier.jobs) if (j.when && !later.includes(j)) parts.get(j.name).stage = 'skipped';
    // 3. those, side by side
    mv.push(...(await this.runJobs(job, later, ctx)));

    this.progress(job, { state: 'running', stage: 'features' });
    const keep = job.keepStems && settings.keepStems;
    const done = await this.runPy(['compute', work, job.id, '--tier', settings.tier, '--title', job.title ?? '', '--artist', job.artist ?? '', ...(keep ? ['--export'] : [])], {
      signal,
      onLine: (m) => this.progress(job, { state: 'running', stage: 'features', step: m.stage }),
    });

    // keep only the analysis (and the web stems when allowed), drop the work folder
    const dest = this.dir(job.source, job.id);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await cp(path.join(song, 'features'), path.join(dest, 'features'), { recursive: true });
    if (keep) await cp(path.join(song, 'web'), path.join(dest, 'web'), { recursive: true });
    await rm(work, { recursive: true, force: true });

    // what it took (the deep layer's timing table): written next to the analysis
    const after = await client.user(signal).catch(() => null);
    const used = account.credits != null && after?.credits != null ? Math.round((account.credits - after.credits) * 100) / 100 : null;
    const report = { premium: account.premium, parallel: MAX_PARALLEL, totalSec: sec(Date.now() - t0), computeSec: done.totalSeconds ?? null, creditsUsed: used, jobs: mv, skipped: tier.jobs.filter((j) => j.when && !later.includes(j)).map((j) => j.name) };
    const summaryFile = path.join(dest, 'features', 'deep.json');
    const summary = JSON.parse(await readFile(summaryFile, 'utf8').catch(() => '{}'));
    await writeFile(summaryFile, JSON.stringify({ ...summary, mvsep: report }, null, 1));
    this.progress(job, { state: 'done', missing: done.missing, seconds: report.totalSec, credits: used, routing: plan.summary ?? null });
  }

  // MVSEP jobs: each starts once its input is there (the original, or a stem of an earlier job), up to
  // `parallel` at a time. A job that finished in an earlier try is skipped; one that was started is
  // waited for again (its hash is kept), so a retry does not pay twice. When one job fails the others
  // stop too (they stay resumable) and the error is reported. parts: job name -> its shown state;
  // finished: names of the jobs done so far (shared between the rounds).
  async runJobs(job, jobs, { song, mvsep, client, signal, parallel, parts, finished }) {
    const report = () => this.progress(job, { state: 'running', stage: 'mvsep', parts: [...parts.values()].map((p) => ({ ...p })) });
    const set = (name, p) => {
      Object.assign(parts.get(name), p);
      report();
    };
    const timing = {};
    for (const j of jobs) {
      const doneFile = await readFile(path.join(mvsep, j.name, 'mvsep.done'), 'utf8').catch(() => null);
      if (!doneFile) continue;
      finished.add(j.name);
      timing[j.name] = { ...JSON.parse(doneFile), earlierTry: true };
      parts.get(j.name).stage = 'done';
    }
    report();
    const stop = new AbortController();
    const abort = () => stop.abort();
    signal.addEventListener('abort', abort, { once: true });
    const running = new Map();
    let failure = null;
    try {
      for (;;) {
        for (const j of jobs) {
          if (failure || running.size >= parallel) break;
          const dep = j.input === 'original' ? null : j.input.split('/')[0];
          if (finished.has(j.name) || running.has(j.name) || (dep && !finished.has(dep))) continue;
          running.set(j.name, this.runJob(j, { song, mvsep, client, signal: stop.signal, set: (p) => set(j.name, p) })
            .then((t) => {
              finished.add(j.name);
              timing[j.name] = t;
              set(j.name, { stage: 'done' });
            }, (err) => {
              if (!failure) {
                failure = signal.aborted ? new MvsepError('cancelled', 'Cancelled') : err;
                stop.abort();
              }
            })
            .finally(() => running.delete(j.name)));
        }
        if (!running.size) break;
        await Promise.race(running.values());
      }
    } finally {
      signal.removeEventListener('abort', abort);
    }
    if (failure) throw failure;
    const left = jobs.filter((j) => !finished.has(j.name)).map((j) => j.name);
    if (left.length) throw new MvsepError('failed', `MVSEP jobs never started (their input is missing): ${left.join(', ')}`);
    return jobs.map((j) => ({ name: j.name, ...timing[j.name] }));
  }

  // one MVSEP job: upload -> queue -> separate -> download into mvsep/<job>/; returns its timing
  async runJob(j, { song, mvsep, client, signal, set }) {
    const out = path.join(mvsep, j.name);
    const hashFile = `${out}.hash`;
    const t0 = Date.now();
    let created = t0;
    let started = null;
    const onStatus = (s) => {
      if (s.status !== 'waiting' && started == null) started = Date.now();
      set({ stage: s.status === 'waiting' ? 'queue' : 'separate', position: s.position, queue: s.queue });
    };
    let hash = await readFile(hashFile, 'utf8').catch(() => null);
    let data = null;
    let resumed = false;
    if (hash) {
      // started in an earlier try: its result may still be there
      set({ stage: 'queue' });
      try {
        data = await client.wait(hash, { signal, onStatus });
        resumed = true;
      } catch (err) {
        if (['cancelled', 'network', 'timeout'].includes(err.kind)) throw err;
        hash = null; // gone or failed on MVSEP: start it again
      }
    }
    if (!data) {
      const input = j.input === 'original' ? path.join(song, 'original.flac') : await this.stemFile(mvsep, j.input);
      set({ stage: 'upload' });
      hash = await client.create(input, j.sepType, j.opts, { signal, onWait: () => set({ stage: 'busy' }) });
      created = Date.now();
      await mkdir(mvsep, { recursive: true });
      await writeFile(hashFile, hash);
      try {
        data = await client.wait(hash, { signal, onStatus });
      } catch (err) {
        // only a job still running on MVSEP is worth waiting for again
        if (!['cancelled', 'network', 'timeout'].includes(err.kind)) await rm(hashFile, { force: true });
        throw err;
      }
    }
    const separated = Date.now();
    set({ stage: 'download', position: null, queue: null });
    const tmp = `${out}.part`;
    await rm(tmp, { recursive: true, force: true });
    const files = await client.download(data, tmp, { signal });
    // the pipeline reads <job>/original.*: name the audio files after the uploaded original
    for (const f of files) {
      const name = path.basename(f);
      if (/\.(flac|wav)$/i.test(name) && !name.startsWith('original.')) await rename(f, path.join(tmp, `original._${j.name}_${name}`));
    }
    await rm(out, { recursive: true, force: true });
    await rename(tmp, out);
    const t = {
      sepType: j.sepType,
      uploadSec: sec(created - t0),
      queueSec: sec((started ?? separated) - created),
      separateSec: started == null ? null : sec(separated - started), // null: done before a poll saw it running
      downloadSec: sec(Date.now() - separated),
      ...(resumed ? { resumed: true } : {}),
    };
    await writeFile(path.join(out, 'mvsep.done'), JSON.stringify({ hash, ...t }));
    await rm(hashFile, { force: true });
    return t;
  }

  // the file of a job's stem, e.g. "sw/drums" -> mvsep/sw/original._..._drums.flac
  async stemFile(mvsep, ref) {
    const [jobName, stem] = ref.split('/');
    const files = await readdir(path.join(mvsep, jobName));
    const f = files.find((n) => /\.(flac|wav)$/i.test(n) && n.replace(/\.(flac|wav)$/i, '').toLowerCase().endsWith(`_${stem}`));
    if (!f) throw new MvsepError('failed', `MVSEP job ${jobName} gave no ${stem} stem`);
    return path.join(mvsep, jobName, f);
  }

  async cacheInfo() {
    const songs = (await readdir(this.cacheDir).catch(() => [])).length;
    return { bytes: (await dirSize(this.cacheDir)) + (await dirSize(this.workRoot)), songs };
  }

  async clearCache() {
    if (this.current) throw new Error('An analysis is running: cancel it first');
    await rm(this.cacheDir, { recursive: true, force: true });
    await rm(this.workRoot, { recursive: true, force: true });
    this.state.clear();
  }

  // one of a song's cached files, for the page (only these names)
  async file(source, id, rel) {
    if (!/^(features\/(manifest\.json|features\.f32|events\.json|piano_notes\.json|deep\.json)|web\/(audio\.json|[a-z]+\.m4a))$/.test(rel)) throw new Error(`not a deep-layer file: ${rel}`);
    return readFile(path.join(this.dir(source, id), rel));
  }
}
