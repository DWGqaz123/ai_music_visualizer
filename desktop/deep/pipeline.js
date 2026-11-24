// Deep layer jobs (main process): one song at a time, in order. For a song:
//   prepare   decode the audio to <work>/songs/<id>/original.flac (analysis/deep.py prepare)
//   MVSEP     the tier's jobs (config/default-song.json): upload -> queue -> separate -> download into
//             <work>/songs/<id>/stems/mvsep/<job>/. A job starts once its input exists, side by side
//             with the others (premium account assumed). A job with `parts` (SW, DrumSep: the slow ones)
//             is split into overlapping parts sent side by side and joined back (analysis/chunks.py). Finished and started jobs are
//             kept, so a retry does not pay again. First the jobs every song needs (SW), then
//   detect    analysis/deep.py detect: which instruments the song has; the jobs marked `when` run only
//             for those (DrumSep with drums, Transkun with piano)
//   features  analysis/deep.py compute: ingest, finalize, features, events (+ export: web audio)
//   then      copy features/ to <data>/features/<source>-<id>/ and, when the stems are kept, web/ to
//             the song's stem store (imported files: next to the features; a source with its own store,
//             NetEase: <store>/<id>/web, kept apart so access can be managed later), and delete the work
//             folder: no other audio of the song is left there.
// A job's audio is a file (job.input) or fetched when the job starts (job.fetchInput(work) -> its path,
// written inside the work folder, so it goes with it).
// Progress goes to onProgress({ key, state, stage, parts: [{ job, stage, position, queue }], step,
// message, kind }); when done, features/deep.json gets `mvsep`: per-job queue / separate times, credits.
// A failure leaves the work folder (downloads kept for a retry); cancel deletes it.
// A job of kind 'gender' (the Deep panel's "Split two singers") works on an analysed song instead: from its
// kept web stems, only the gender split runs, and its result is applied to the cached analysis
// (analysis/deep.py duet-prep / duet-apply).
// Local models (DESIGN.md 本机模型; local.js): once installed, each job they can run (config deep.local.jobs)
// runs here instead (plan.js), one at a time, side by side with the MVSEP ones, its results in the same
// mvsep/<job>/ folder under the same names; mvsep.done says runner 'local'. Without an MVSEP key only the
// jobs needing MVSEP are a problem: the duet split is left out, anything else asks for the key. A local job
// that fails is not sent to MVSEP by itself (it costs credits): the error names it, and "Use MVSEP for this
// song" (retryWithMvsep) runs the song again with that job on MVSEP, the finished jobs kept.

import { spawn } from 'node:child_process';
import { runJsonLines } from './jsonlines.js';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MvsepError } from './mvsep.js';
import { planRunners, preview } from './plan.js';

// MVSEP lets a premium account hold at most 8 jobs at once (mvsep.com/queue). The app assumes premium;
// a free account answers a second job with "unprocessed file in queue" and the client waits and retries.
const MAX_PARALLEL = 8;
const sec = (ms) => Math.round(ms / 100) / 10;

// python runner: `uv run python deep.py <args>` in analysis/; resolves the last {"done": ...} line
export function runDeepPy(analysisDir, args, opts = {}) {
  return runJsonLines('uv', ['run', 'python', 'deep.py', ...args], { ...opts, cwd: analysisDir, missing: 'The analysis needs `uv` (Python) on this computer' });
}

// a 16-bit FLAC copy of a WAV (ffmpeg), for an upload: a float WAV of a whole song can be over MVSEP's
// size limit ("File is too large")
export function wavToFlac(src, dest, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-i', src, '-c:a', 'flac', '-sample_fmt', 's16', dest]);
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    let err = '';
    child.stderr.on('data', (c) => (err = (err + c).slice(-500)));
    child.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'The analysis needs `ffmpeg` on this computer' : e.message)));
    child.on('close', (code) => (code === 0 ? resolve(dest) : reject(new Error(`ffmpeg could not convert ${path.basename(src)}: ${err.trim()}`))));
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

// the account's parallel jobs: take() waits for a free one (or rejects when the signal aborts)
export class Slots {
  constructor(n) {
    this.free = n;
    this.waiting = [];
  }

  take(signal) {
    if (signal?.aborted) return Promise.reject(new MvsepError('cancelled', 'Cancelled'));
    if (this.free > 0) {
      this.free--;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      this.waiting.push(w);
      signal?.addEventListener('abort', () => {
        const i = this.waiting.indexOf(w);
        if (i >= 0) {
          this.waiting.splice(i, 1);
          reject(new MvsepError('cancelled', 'Cancelled'));
        }
      }, { once: true });
    });
  }

  give() {
    const w = this.waiting.shift();
    if (w) w.resolve();
    else this.free++;
  }
}

export class DeepPipeline {
  // dataDir: features cache root; workRoot: temporary folder; analysisDir: analysis/ (deep.py, uv env);
  // client(token) -> MvsepClient; runPy(args, opts) -> deep.py runner (replaced in tests)
  // stemStores: source -> folder of its kept stems (default: inside the features cache)
  // local: the local models (local.js), or null
  constructor({ dataDir, workRoot, analysisDir, settings, client, runPy = (args, o) => runDeepPy(analysisDir, args, o), onProgress = () => {}, stemStores = {}, toFlac = wavToFlac, local = null }) {
    Object.assign(this, { dataDir, workRoot, analysisDir, settings, client, runPy, onProgress, stemStores, toFlac, local });
    this.cacheDir = path.join(dataDir, 'features');
    const deep = JSON.parse(readFileSync(path.join(analysisDir, '..', 'config', 'default-song.json'), 'utf8')).deep;
    this.tiers = deep.tiers;
    this.localConfig = deep.local ?? {};
    this.localJobs = this.localConfig.jobs ?? {};
    this.lastJob = new Map(); // key -> the job as enqueued (retryWithMvsep runs it again)
    this.localSlot = new Slots(1); // the local models: one job at a time (one model in memory)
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

  // where a song's web stems are kept
  webDir(source, id) {
    return this.stemStores[source] ? path.join(this.stemStores[source], String(id), 'web') : path.join(this.dir(source, id), 'web');
  }

  // the song's analysis summary, when it has one in the current format (with its routing)
  async ready(source, id) {
    const d = JSON.parse(await readFile(path.join(this.dir(source, id), 'features', 'deep.json'), 'utf8').catch(() => 'null'));
    return d?.routing ? d : null;
  }

  // every song with a deep analysis in the current format, newest first:
  // [{ source, id, at (ms), tier, summary (instruments), stems (kept) }]
  async list() {
    const out = [];
    for (const key of await readdir(this.cacheDir).catch(() => [])) {
      const i = key.indexOf('-');
      if (i < 0) continue;
      const source = key.slice(0, i);
      const id = key.slice(i + 1);
      const d = await this.ready(source, id);
      if (!d) continue;
      const at = (await stat(path.join(this.dir(source, id), 'features', 'deep.json'))).mtimeMs;
      const stems = await stat(path.join(this.webDir(source, id), 'audio.json')).then(() => true, () => false);
      out.push({ source, id, at, tier: d.tier ?? null, summary: d.routing.summary ?? null, stems });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  status(source, id) {
    return this.state.get(DeepPipeline.key(source, id)) ?? null;
  }

  // what an analysis would run where with the current settings (the Deep panel): { tier, installed, local,
  // mvsep, skipped, credits (for `minutes` of audio), needsKey }
  async preview({ minutes = 4, duet = false } = {}) {
    const s = await this.settings.public();
    const installed = !!(await this.local?.installed());
    return { tier: s.tier, installed, ...preview(this.tiers[s.tier].jobs, { localJobs: this.localJobs, installed, hasKey: s.hasKey && s.consented }, { minutes, duet }) };
  }

  progress(job, p) {
    const s = { key: job.key, source: job.source, id: job.id, ...p };
    this.state.set(job.key, s);
    this.onProgress(s);
  }

  // job: { source, id, title, artist, input (path of the audio) | fetchInput(work),
  //        keepSetting (the setting that keeps its stems: keepStems / keepNeteaseStems), kind ('gender':
  //        split an analysed song's two singers) }
  enqueue(job) {
    job.key = DeepPipeline.key(job.source, job.id);
    if (job.kind !== 'gender') this.lastJob.set(job.key, job);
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
      this.progress(job, { state: kind === 'cancelled' ? 'cancelled' : 'error', kind, message: err.message, ...(err.job ? { failedJob: err.job } : {}) });
    } finally {
      this.current = null;
      this.next();
    }
  }

  work(job) {
    return path.join(this.workRoot, job.key);
  }

  // "Use MVSEP for this song": the song again, its failed local job on MVSEP (the finished ones kept)
  retryWithMvsep(source, id) {
    const key = DeepPipeline.key(source, id);
    const last = this.lastJob.get(key);
    const failed = this.state.get(key)?.failedJob;
    if (!last || !failed) throw new MvsepError('failed', 'Nothing to run on MVSEP for this song');
    const { abort, ...job } = last;
    this.enqueue({ ...job, forceMvsep: [...new Set([...(last.forceMvsep ?? []), failed])] });
  }

  async account() {
    const settings = await this.settings.public();
    const token = await this.settings.key();
    if (!token) throw new MvsepError('key', 'No MVSEP key: add yours in Settings');
    if (!settings.consented) throw new MvsepError('key', 'Confirm the MVSEP notice in Settings first');
    return { settings, client: this.client(token) };
  }

  async run(job) {
    if (job.kind === 'gender') return this.runGender(job);
    const { signal } = job.abort;
    const t0 = Date.now();
    const settings = await this.settings.public();
    const token = await this.settings.key();
    const tier = this.tiers[settings.tier];
    // where each job runs: the local models when installed, MVSEP for the rest (plan.js)
    const installed = !!(await this.local?.installed());
    const { runners, needsKey, missingKey } = planRunners(tier.jobs, { localJobs: this.localJobs, installed, hasKey: !!token && settings.consented, forceMvsep: job.forceMvsep ?? [] });
    if (needsKey) {
      if (token && !settings.consented) throw new MvsepError('key', 'Confirm the MVSEP notice in Settings first');
      throw new MvsepError('key', installed ? `${settings.tier === 'hq' ? 'High quality' : 'This analysis'} needs an MVSEP key (for ${missingKey.join(', ')}): add yours in Settings` : 'No MVSEP key: add yours in Settings');
    }
    const client = token && settings.consented ? this.client(token) : null;
    const work = this.work(job);
    const song = path.join(work, 'songs', job.id);
    const mvsep = path.join(song, 'stems', 'mvsep');

    this.progress(job, { state: 'running', stage: 'prepare' });
    if (job.fetchInput) {
      await mkdir(work, { recursive: true });
      job.input = await job.fetchInput(work);
    }
    await this.runPy(['prepare', work, job.id, job.input], { signal });

    // jobs always run side by side (the app assumes a premium account); the credits before and after
    // give the cost (no key: every job runs here, nothing to pay)
    const account = client ? await client.user(signal) : null;
    const parts = new Map(tier.jobs.map((j) => [j.name, { job: j.name, stage: 'waiting', runner: runners[j.name] }]));
    const ctx = { song, mvsep, client, signal, slots: new Slots(MAX_PARALLEL), parts, finished: new Set(), runners };
    // 1. the jobs every song needs (SW; on hq also the dedicated models), side by side
    const mv = await this.runJobs(job, tier.jobs.filter((j) => !j.when), ctx);
    // 2. what the song really has (analysis/deep.py detect, local, a few seconds): DrumSep only with
    //    drums, Transkun only with piano, the gender split only with vocals and two singers in the song info
    this.progress(job, { state: 'running', stage: 'detect', parts: [...parts.values()].map((q) => ({ ...q })) });
    const plan = await this.runPy(['detect', work, job.id, '--tier', settings.tier, '--title', job.title ?? '', '--artist', job.artist ?? ''], { signal });
    const asked = tier.jobs.filter((j) => j.when && plan.jobs?.includes(j.name));
    const later = asked.filter((j) => runners[j.name] !== 'skip');
    for (const j of tier.jobs) if (j.when && !later.includes(j)) parts.get(j.name).stage = asked.includes(j) ? 'needsKey' : 'skipped';
    // 3. those, side by side
    mv.push(...(await this.runJobs(job, later, ctx)));

    this.progress(job, { state: 'running', stage: 'features' });
    const keep = !!settings[job.keepSetting];
    const done = await this.runPy(['compute', work, job.id, '--tier', settings.tier, '--title', job.title ?? '', '--artist', job.artist ?? '', ...(keep ? ['--export'] : [])], {
      signal,
      onLine: (m) => this.progress(job, { state: 'running', stage: 'features', step: m.stage }),
    });

    // keep only the analysis (and the web stems when allowed), drop the work folder
    const dest = this.dir(job.source, job.id);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await cp(path.join(song, 'features'), path.join(dest, 'features'), { recursive: true });
    const web = this.webDir(job.source, job.id);
    // (stems of an earlier analysis; in a store the song's whole folder)
    await rm(this.stemStores[job.source] ? path.dirname(web) : web, { recursive: true, force: true });
    if (keep) await cp(path.join(song, 'web'), web, { recursive: true });
    await rm(work, { recursive: true, force: true });

    // what it took (the deep layer's timing table): written next to the analysis
    const after = client ? await client.user(signal).catch(() => null) : null;
    const used = !client ? 0 : account.credits != null && after?.credits != null ? Math.round((account.credits - after.credits) * 100) / 100 : null;
    const report = { premium: account?.premium ?? null, parallel: MAX_PARALLEL, totalSec: sec(Date.now() - t0), computeSec: done.totalSeconds ?? null, creditsUsed: used, jobs: mv, skipped: tier.jobs.filter((j) => j.when && !later.includes(j)).map((j) => j.name), ...(asked.some((j) => runners[j.name] === 'skip') ? { needsKey: asked.filter((j) => runners[j.name] === 'skip').map((j) => j.name) } : {}) };
    const summaryFile = path.join(dest, 'features', 'deep.json');
    const summary = JSON.parse(await readFile(summaryFile, 'utf8').catch(() => '{}'));
    await writeFile(summaryFile, JSON.stringify({ ...summary, mvsep: report }, null, 1));
    this.progress(job, { state: 'done', missing: done.missing, seconds: report.totalSec, credits: used, routing: plan.summary ?? null });
  }

  // "Split two singers" on an analysed song: the gender split of its kept vocals stem, applied to the cache
  async runGender(job) {
    const { signal } = job.abort;
    const t0 = Date.now();
    const d = await this.ready(job.source, job.id);
    if (!d) throw new MvsepError('failed', 'Analyse the song first');
    if (!d.routing.roles.vocals) throw new MvsepError('failed', 'This song has no vocals to split');
    if (d.routing.duet?.duet) throw new MvsepError('failed', 'The two singers are split already');
    const web = this.webDir(job.source, job.id);
    const has = (f) => stat(path.join(web, f)).then(() => true, () => false);
    if (!(await has('vocals.m4a')) || !(await has('mix.m4a'))) throw new MvsepError('failed', 'Splitting the singers needs the stems this song kept: switch on keeping stems and analyse it again');
    if (!(await this.settings.key())) throw new MvsepError('key', 'Splitting two singers runs on MVSEP: add your MVSEP key in Settings');
    const { settings, client } = await this.account();
    const gender = this.tiers[settings.tier].jobs.find((j) => j.name === 'gender');
    const work = this.work(job);
    const song = path.join(work, 'songs', job.id);
    const mvsep = path.join(song, 'stems', 'mvsep');
    const cache = this.dir(job.source, job.id);
    this.progress(job, { state: 'running', stage: 'prepare' });
    await this.runPy(['duet-prep', work, job.id, '--cache', cache, '--mix', path.join(web, 'mix.m4a'), '--vocals', path.join(web, 'vocals.m4a')], { signal });
    const account = await client.user(signal);
    const parts = new Map([['gender', { job: 'gender', stage: 'waiting' }]]);
    // (its input, given/vocals, is ready: duet-prep made it)
    const ctx = { song, mvsep, client, signal, slots: new Slots(MAX_PARALLEL), parts, finished: new Set(['given']) };
    const mv = await this.runJobs(job, [{ ...gender, input: 'given/vocals' }], ctx);
    this.progress(job, { state: 'running', stage: 'features' });
    const done = await this.runPy(['duet-apply', work, job.id, '--cache', cache, '--web', web], {
      signal,
      onLine: (m) => this.progress(job, { state: 'running', stage: 'features', step: m.stage }),
    });
    await rm(work, { recursive: true, force: true });
    const after = await client.user(signal).catch(() => null);
    const used = account.credits != null && after?.credits != null ? Math.round((account.credits - after.credits) * 100) / 100 : null;
    const summaryFile = path.join(cache, 'features', 'deep.json');
    const summary = JSON.parse(await readFile(summaryFile, 'utf8'));
    await writeFile(summaryFile, JSON.stringify({ ...summary, gender: { totalSec: sec(Date.now() - t0), creditsUsed: used, jobs: mv, duet: done.duet, reason: done.reason } }, null, 1));
    this.progress(job, { state: 'done', missing: summary.missing, seconds: sec(Date.now() - t0), credits: used, routing: done.summary ?? null, duet: done.duet, reason: done.reason });
  }

  // MVSEP jobs: each starts once its input is there (the original, or a stem of an earlier job). Every
  // separation (a whole job, or one part of a job sent in parts) holds one of the account's `slots`
  // (MAX_PARALLEL) from its upload to the end of its separation. A job that finished in an earlier try
  // is skipped; one that was started is waited for again (its hash is kept), so a retry does not pay
  // twice. When one job fails the others stop too (they stay resumable) and the error is reported.
  // parts: job name -> its shown state; finished: names of the jobs done so far (shared between rounds).
  async runJobs(job, jobs, { song, mvsep, client, signal, slots, parts, finished, runners = {} }) {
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
          if (failure) break;
          const dep = j.input === 'original' ? null : j.input.split('/')[0];
          if (finished.has(j.name) || running.has(j.name) || (dep && !finished.has(dep))) continue;
          const opts = { song, mvsep, client, signal: stop.signal, slots, set: (p) => set(j.name, p) };
          running.set(j.name, (runners[j.name] === 'local' ? this.runLocal(j, opts) : this.runJob(j, opts))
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
    // a job whose input never came would otherwise pass unnoticed
    const left = jobs.filter((j) => !finished.has(j.name)).map((j) => j.name);
    if (left.length) throw new MvsepError('failed', `MVSEP jobs never started (their input is missing): ${left.join(', ')}`);
    return jobs.map((j) => ({ name: j.name, ...timing[j.name] }));
  }

  // one job of the tier into mvsep/<job>/ (files named original._<job>_..., as the pipeline reads them),
  // whole or in parts; writes mvsep.done and returns its timing
  async runJob(j, { song, mvsep, client, signal, slots, set }) {
    const out = path.join(mvsep, j.name);
    let t;
    try {
      let input = j.input === 'original' ? path.join(song, 'original.flac') : await this.stemFile(mvsep, j.input);
      if (j.parts) t = await this.runParts(j, input, { mvsep, client, signal, slots, set });
      else {
        // uploaded whole: never a WAV (an earlier run's joined stems were float WAVs, too large)
        if (/\.wav$/i.test(input)) input = await this.toFlac(input, path.join(mvsep, `${j.name}.upload.flac`), { signal });
        t = await this.separate({ input, out, tag: j.name, sepType: j.sepType, opts: j.opts }, { client, signal, slots, onStage: set });
      }
    } catch (err) {
      if (err.kind !== 'cancelled' && !err.message.startsWith(`${j.name}: `)) err.message = `${j.name}: ${err.message}`; // which job
      throw err;
    }
    await writeFile(path.join(out, 'mvsep.done'), JSON.stringify({ sepType: j.sepType, runner: 'mvsep', ...t }));
    return { sepType: j.sepType, runner: 'mvsep', ...t };
  }

  // one job on the local models into mvsep/<job>/ (the same files as MVSEP's), one at a time; writes
  // mvsep.done (runner 'local', device, time, parts) and returns it
  async runLocal(j, { song, mvsep, signal, set }) {
    const out = path.join(mvsep, j.name);
    set({ stage: 'localWait' });
    let d;
    try {
      const input = j.input === 'original' ? path.join(song, 'original.flac') : await this.stemFile(mvsep, j.input);
      await this.localSlot.take(signal);
      try {
        set({ stage: 'local' });
        d = await this.local.run(this.localJobs[j.name], input, out, {
          signal,
          onLine: (m) => (m.parts ? set({ stage: 'local', partsDone: m.part - 1, partsTotal: m.parts }) : null),
        });
      } finally {
        this.localSlot.give();
      }
    } catch (err) {
      if (err.kind !== 'cancelled') {
        err.kind = 'local';
        err.job = j.name;
        err.message = `${j.name} (on this computer): ${err.message}`;
      }
      throw err;
    }
    const t = { sepType: j.sepType, runner: 'local', device: d.device, wallSec: d.seconds, parts: d.parts, partSeconds: d.partSeconds ?? null, peakMB: d.peakMB ?? null };
    await writeFile(path.join(out, 'mvsep.done'), JSON.stringify(t));
    return t;
  }

  // a job sent as overlapping parts side by side (analysis/chunks.py): split -> separate each part ->
  // join the parts' stems back into one file per stem. Parts done in an earlier try are kept.
  async runParts(j, input, { mvsep, client, signal, slots, set }) {
    const t0 = Date.now();
    const dir = path.join(mvsep, `${j.name}.parts`);
    const inDir = path.join(dir, 'in');
    const planFile = path.join(inDir, 'plan.json');
    let plan = JSON.parse(await readFile(planFile, 'utf8').catch(() => 'null'));
    if (!plan) {
      set({ stage: 'split' });
      await rm(dir, { recursive: true, force: true });
      const { targetSec = 30, maxParts = 7, overlapSec = 3 } = j.parts;
      await this.runPy(['split', input, inDir, '--target', String(targetSec), '--max-parts', String(maxParts), '--overlap', String(overlapSec)], { signal });
      plan = JSON.parse(await readFile(planFile, 'utf8'));
    }
    const n = plan.parts.length;
    const stages = plan.parts.map(() => ({ stage: 'waiting' }));
    const ORDER = ['waiting', 'busy', 'upload', 'queue', 'separate', 'download', 'done'];
    const show = () => {
      const done = stages.filter((q) => q.stage === 'done').length;
      const active = stages.filter((q) => q.stage !== 'done');
      // the least advanced part that is still going
      const stage = active.length ? active.reduce((a, q) => (ORDER.indexOf(q.stage) < ORDER.indexOf(a.stage) ? q : a)).stage : 'download';
      const queued = active.filter((q) => q.position != null);
      set({ stage, partsDone: done, partsTotal: n, position: queued.length ? Math.min(...queued.map((q) => q.position)) : null, queue: queued[0]?.queue ?? null });
    };
    const stop = new AbortController();
    const abort = () => stop.abort();
    signal.addEventListener('abort', abort, { once: true });
    const times = [];
    try {
      const runs = plan.parts.map(async (p, i) => {
        const out = path.join(dir, String(i));
        const done = await readFile(path.join(out, 'part.done'), 'utf8').catch(() => null);
        if (done) {
          stages[i].stage = 'done';
          times[i] = JSON.parse(done);
          return;
        }
        const t = await this.separate({ input: path.join(inDir, p.file), out, tag: `${j.name}-${i}`, sepType: j.sepType, opts: j.opts }, {
          client,
          signal: stop.signal,
          slots,
          onStage: (st) => {
            Object.assign(stages[i], st);
            show();
          },
        });
        await writeFile(path.join(out, 'part.done'), JSON.stringify(t));
        stages[i].stage = 'done';
        times[i] = t;
        show();
      });
      let first = null; // the failure itself, not the parts stopped because of it
      const settled = await Promise.allSettled(runs.map((r) => r.catch((err) => {
        first ??= err;
        stop.abort(); // one part failed: stop the others (they stay resumable)
        throw err;
      })));
      if (settled.some((r) => r.status === 'rejected')) throw signal.aborted ? new MvsepError('cancelled', 'Cancelled') : first;
    } finally {
      signal.removeEventListener('abort', abort);
    }
    set({ stage: 'join', partsDone: n, partsTotal: n, position: null, queue: null });
    const out = path.join(mvsep, j.name);
    const tmp = `${out}.part`;
    await rm(tmp, { recursive: true, force: true });
    const joined = await this.runPy(['join', planFile, dir, tmp, '--tag', j.name, '--ref', (j.parts.ref ?? []).join(',')], { signal });
    await rm(out, { recursive: true, force: true });
    await rename(tmp, out);
    const max = (k) => Math.max(0, ...times.map((x) => x?.[k] ?? 0));
    return {
      parts: n,
      wallSec: sec(Date.now() - t0),
      uploadSec: max('uploadSec'),
      slotSec: max('slotSec'),
      queueSec: max('queueSec'),
      separateSec: max('separateSec'),
      downloadSec: max('downloadSec'),
      joinSec: joined.seconds ?? null,
      maxLag: joined.maxLag ?? null,
      gains: (joined.checks ?? []).map((c) => c.gainRel),
      resumedParts: times.filter((x) => x?.resumed).length,
    };
  }

  // one MVSEP separation of `input` into `out` (audio files named original._<tag>_...): upload -> queue
  // -> separate -> download. Resumable through `${out}.hash`. Holds one of `slots` while MVSEP has it.
  async separate({ input, out, tag, sepType, opts }, { client, signal, slots, onStage }) {
    const hashFile = `${out}.hash`;
    const tSlot = Date.now();
    await slots.take(signal);
    const t0 = Date.now();
    let created = t0;
    let started = null;
    let data = null;
    let resumed = false;
    let hash = null;
    try {
      const onStatus = (s) => {
        if (s.status !== 'waiting' && started == null) started = Date.now();
        onStage({ stage: s.status === 'waiting' ? 'queue' : 'separate', position: s.position, queue: s.queue });
      };
      hash = await readFile(hashFile, 'utf8').catch(() => null);
      if (hash) {
        // started in an earlier try: its result may still be there
        onStage({ stage: 'queue' });
        try {
          data = await client.wait(hash, { signal, onStatus });
          resumed = true;
        } catch (err) {
          if (['cancelled', 'network', 'timeout'].includes(err.kind)) throw err;
          hash = null; // gone or failed on MVSEP: start it again
        }
      }
      if (!data) {
        onStage({ stage: 'upload' });
        hash = await client.create(input, sepType, opts, { signal, onWait: () => onStage({ stage: 'busy' }) });
        created = Date.now();
        await mkdir(path.dirname(out), { recursive: true });
        await writeFile(hashFile, hash);
        try {
          data = await client.wait(hash, { signal, onStatus });
        } catch (err) {
          // only a job still running on MVSEP is worth waiting for again
          if (!['cancelled', 'network', 'timeout'].includes(err.kind)) await rm(hashFile, { force: true });
          throw err;
        }
      }
    } finally {
      slots.give();
    }
    const separated = Date.now();
    onStage({ stage: 'download', position: null, queue: null });
    const tmp = `${out}.part`;
    await rm(tmp, { recursive: true, force: true });
    const files = await client.download(data, tmp, { signal });
    // the pipeline reads <job>/original.*: name the audio files after the uploaded original
    for (const f of files) {
      const name = path.basename(f);
      if (/\.(flac|wav)$/i.test(name) && !name.startsWith('original.')) await rename(f, path.join(tmp, `original._${tag}_${name}`));
    }
    await rm(out, { recursive: true, force: true });
    await rename(tmp, out);
    await rm(hashFile, { force: true });
    return {
      hash,
      slotSec: sec(t0 - tSlot),
      uploadSec: sec(created - t0),
      queueSec: sec((started ?? separated) - created),
      separateSec: started == null ? null : sec(separated - started), // null: done before a poll saw it running
      downloadSec: sec(Date.now() - separated),
      ...(resumed ? { resumed: true } : {}),
    };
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
    const stores = {};
    for (const [source, dir] of Object.entries(this.stemStores)) stores[source] = { bytes: await dirSize(dir), songs: (await readdir(dir).catch(() => [])).length };
    return { bytes: (await dirSize(this.cacheDir)) + (await dirSize(this.workRoot)), songs, stores };
  }

  // delete one source's stem store (the features stay; those songs then play from the source again)
  async clearStore(source) {
    if (!this.stemStores[source]) throw new Error(`no stem store for ${source}`);
    if (this.current?.source === source) throw new Error('An analysis is running: cancel it first');
    await rm(this.stemStores[source], { recursive: true, force: true });
  }

  async clearCache() {
    if (this.current) throw new Error('An analysis is running: cancel it first');
    await rm(this.cacheDir, { recursive: true, force: true });
    await rm(this.workRoot, { recursive: true, force: true });
    this.state.clear();
  }

  // one of a song's cached files, for the page (only these names)
  async file(source, id, rel) {
    if (!/^(features\/(manifest\.json|features\.f32|events\.json|piano_notes\.json|deep\.json)|web\/(audio\.json|(?:[a-z]+|vocals2)\.m4a))$/.test(rel)) throw new Error(`not a deep-layer file: ${rel}`);
    if (rel.startsWith('web/')) return readFile(path.join(this.webDir(source, id), rel.slice(4)));
    return readFile(path.join(this.dir(source, id), rel));
  }
}
