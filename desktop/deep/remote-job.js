import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MvsepError } from './mvsep.js';

const sec = (ms) => Math.round(ms / 100) / 10;

export async function runRemoteJob(j, input, { mvsep, client, signal, slots, set, runPy, toFlac }) {
  if (j.parts) return runParts(j, input, { mvsep, client, signal, slots, set, runPy });

  // Earlier runs may have joined stems as float WAVs that are too large to upload whole.
  if (/\.wav$/i.test(input)) input = await toFlac(input, path.join(mvsep, `${j.name}.upload.flac`), { signal });
  const out = path.join(mvsep, j.name);
  return separate({ input, out, tag: j.name, sepType: j.sepType, opts: j.opts }, { client, signal, slots, onStage: set });
}

// a job sent as overlapping parts side by side (analysis/chunks.py): split -> separate each part ->
// join the parts' stems back into one file per stem. Parts done in an earlier try are kept.
async function runParts(j, input, { mvsep, client, signal, slots, set, runPy }) {
  const t0 = Date.now();
  const dir = path.join(mvsep, `${j.name}.parts`);
  const inDir = path.join(dir, 'in');
  const planFile = path.join(inDir, 'plan.json');
  let plan = JSON.parse(await readFile(planFile, 'utf8').catch(() => 'null'));
  if (!plan) {
    set({ stage: 'split' });
    await rm(dir, { recursive: true, force: true });
    const { targetSec = 30, maxParts = 7, overlapSec = 3 } = j.parts;
    await runPy(['split', input, inDir, '--target', String(targetSec), '--max-parts', String(maxParts), '--overlap', String(overlapSec)], { signal });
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
      const t = await separate({ input: path.join(inDir, p.file), out, tag: `${j.name}-${i}`, sepType: j.sepType, opts: j.opts }, {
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
  const joined = await runPy(['join', planFile, dir, tmp, '--tag', j.name, '--ref', (j.parts.ref ?? []).join(',')], { signal });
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
async function separate({ input, out, tag, sepType, opts }, { client, signal, slots, onStage }) {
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
