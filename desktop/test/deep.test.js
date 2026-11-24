// Deep layer (deep/mvsep.js, deep/settings.js, deep/pipeline.js) against a mock MVSEP server and a fake
// analysis step: no real account, key or network.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { MvsepClient } from '../deep/mvsep.js';
import { DeepPipeline } from '../deep/pipeline.js';
import { Settings } from '../deep/settings.js';
import { ANALYSIS_SCHEMA_VERSION } from '../../web/src/data/analysisFormat.js';

const analysisDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'analysis');

// --- mock MVSEP: jobs finish after two polls; scripted failures through `mock` ---
const mock = { creates: [], uploads: [], busyOnce: false, badToken: false, credits: false, failJob: null, failFile: null, failAt: 1, neverDone: false, polls: new Map(), premium: false, balance: 42, active: 0, maxActive: 0, slow: 3 };
const STEMS = { 63: ['vocals', 'bass', 'drums', 'guitar', 'piano', 'other'], 37: ['kick', 'snare', 'toms', 'hh', 'ride', 'crash', 'drums'], 113: ['midi'], 57: ['male', 'female'] };
let server;
let base;
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/app/user') {
      return url.searchParams.get('api_token') === 'good' ? json(res, 200, { success: true, data: { premium_enabled: mock.premium ? 1 : 0, credits: mock.balance, email: 'x@y' } }) : json(res, 200, { success: false, data: { message: 'Invalid api token' } });
    }
    if (url.pathname === '/api/separation/create') {
      const body = Buffer.concat(await Array.fromAsync(req)).toString('latin1');
      const field = (n) => body.match(new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`))?.[1];
      const file = body.match(/name="audiofile"; filename="([^"]+)"/)?.[1];
      if (mock.badToken || field('api_token') !== 'good') return json(res, 200, { success: false, data: { message: 'Invalid api token' } });
      if (mock.credits) return json(res, 200, { success: false, data: { message: 'Not enough credits on your balance' } });
      if (mock.busyOnce) {
        mock.busyOnce = false;
        return json(res, 200, { success: false, data: { message: 'You have unprocessed file in queue' } });
      }
      const hash = `h${mock.creates.length}`;
      mock.balance -= 4;
      mock.active++;
      mock.maxActive = Math.max(mock.maxActive, mock.active);
      mock.creates.push({ hash, sepType: Number(field('sep_type')), opts: { add_opt1: field('add_opt1'), add_opt2: field('add_opt2') }, file });
      return json(res, 200, { success: true, data: { hash } });
    }
    if (url.pathname === '/api/separation/get') {
      const hash = url.searchParams.get('hash');
      const job = mock.creates.find((c) => c.hash === hash);
      const n = (mock.polls.get(hash) ?? 0) + 1;
      mock.polls.set(hash, n);
      if (n >= mock.failAt && (mock.failJob === job.sepType || (mock.failFile && mock.failFile === `${job.sepType}/${job.file}`))) {
        if (!job.over) mock.active--;
        job.over = true;
        return json(res, 200, { success: true, status: 'failed', data: { message: 'Separation error' } });
      }
      if (mock.neverDone || n < mock.slow) return json(res, 200, { success: true, status: n === 1 ? 'waiting' : 'processing', data: { current_order: 3 - n, queue_count: 5 } });
      if (!job.over) mock.active--;
      job.over = true;
      const files = STEMS[job.sepType].map((s) => (s === 'midi' ? { url: `${base}/files/${hash}/piano_Transkun.midi`, download: 'piano_Transkun.midi' } : { url: `${base}/files/${hash}/${s}`, download: `${job.file.replace(/\.flac$/, '')}_m_mt_0_${s}.flac` }));
      return json(res, 200, { success: true, status: 'done', data: { files } });
    }
    if (url.pathname.startsWith('/files/')) {
      res.writeHead(200);
      return res.end(`audio ${url.pathname}`);
    }
    json(res, 404, {});
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// keychain stand-in: reversible, but not plain text
const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from([...s].reverse().join('')), decryptString: (b) => [...b.toString()].reverse().join('') };

// fake deep.py: prepare writes the original, split / join the parts of a job, compute writes the analysis
const pyCalls = [];
const pyArgs = []; // every call's arguments
const splits = []; // the files split into parts
let plan = null; // what fake detect finds: the further jobs to run
let otherPresent = false;
let nParts = 1; // parts per split job
let joinExt = 'flac'; // what the fake join writes (an older run: wav)
async function writeAnalysis(features, version = ANALYSIS_SCHEMA_VERSION) {
  const stamp = version ? { schemaVersion: version } : {};
  await mkdir(features, { recursive: true });
  await writeFile(path.join(features, 'manifest.json'), JSON.stringify({
    ...stamp, sampleRate: 44100, hop: 512, frames: 1, channels: [{ stem: 'vocals', name: 'level', index: 0 }],
  }));
  await writeFile(path.join(features, 'deep.json'), JSON.stringify({
    ...stamp, missing: [], routing: { roles: { vocals: { instrument: 'vocals' } } },
  }));
  await writeFile(path.join(features, 'events.json'), JSON.stringify({ onsets: {}, beats: { beats: [], downbeats: [] } }));
  await writeFile(path.join(features, 'piano_notes.json'), '{"notes":[]}');
  await writeFile(path.join(features, 'features.f32'), Buffer.alloc(4));
}

const fakePy = async (args) => {
  pyCalls.push(args[0]);
  pyArgs.push(args);
  if (args[0] === 'split') {
    const [, input, out] = args;
    splits.push(path.basename(input));
    await mkdir(out, { recursive: true });
    const parts = Array.from({ length: nParts }, (_, i) => ({ index: i, file: `part-${String(i).padStart(2, '0')}.flac`, start: i * 100, end: (i + 1) * 100 }));
    for (const q of parts) await writeFile(path.join(out, q.file), 'part');
    await writeFile(path.join(out, 'plan.json'), JSON.stringify({ parts }));
    return { done: true, parts };
  }
  if (args[0] === 'join') {
    const [, planFile, partsDir, out] = args;
    const tag = args[args.indexOf('--tag') + 1];
    const n = JSON.parse(await readFile(planFile, 'utf8')).parts.length;
    const stems = (await readdir(path.join(partsDir, '0'))).filter((f) => /\.(flac|wav)$/.test(f)).map((f) => f.replace(/\.(flac|wav)$/, '').split('_').pop());
    for (let i = 0; i < n; i++) assert.ok(existsSync(path.join(partsDir, String(i))), `part ${i} downloaded`);
    await mkdir(out, { recursive: true });
    for (const st of stems) await writeFile(path.join(out, `original._${tag}_mt_0_${st}.${joinExt}`), `joined ${st}`);
    return { done: true, stems, parts: n, maxLag: 0, checks: [], seconds: 0.1 };
  }
  const [cmd, work, id] = args;
  const song = path.join(work, 'songs', id);
  if (cmd === 'detect') {
    const artist = args[args.indexOf('--artist') + 1] ?? '';
    const duet = artist.includes(' / ');
    return { done: true, otherPresent, jobs: [...(plan ?? ['drumsep', 'transkun']), ...(duet ? ['gender'] : [])], duetHint: duet ? 'two artists in the song info' : null, summary: plan ? 'vocals · drums · bass · guitar (for piano)' : 'vocals · drums · bass · piano' };
  }
  if (cmd === 'duet-prep') {
    const given = path.join(work, 'songs', id, 'stems', 'mvsep', 'given');
    await mkdir(given, { recursive: true });
    await writeFile(path.join(given, 'original._given_vocals.flac'), 'vocals');
    return { done: true };
  }
  if (cmd === 'duet-apply') {
    const cache = args[args.indexOf('--cache') + 1];
    const web = args[args.indexOf('--web') + 1];
    const f = path.join(cache, 'features', 'deep.json');
    const d = JSON.parse(await readFile(f, 'utf8'));
    await writeFile(f, JSON.stringify({ ...d, routing: { ...d.routing, duet: { duet: true }, roles: { ...d.routing.roles, vocals2: { instrument: 'male vocals' } } } }));
    await writeFile(path.join(web, 'vocals2.m4a'), 'second vocal');
    return { done: true, duet: true, reason: 'both heard', summary: 'female vocals · male vocals' };
  }
  if (cmd === 'prepare') {
    await mkdir(song, { recursive: true });
    await writeFile(path.join(song, 'original.flac'), 'pcm');
    return { done: true };
  }
  await writeAnalysis(path.join(song, 'features'));
  if (args.includes('--export')) {
    await mkdir(path.join(song, 'web'), { recursive: true });
    await writeFile(path.join(song, 'web', 'mix.m4a'), 'aac');
    await writeFile(path.join(song, 'web', 'vocals.m4a'), 'aac');
    await writeFile(path.join(song, 'web', 'audio.json'), '{}');
  }
  return { done: true, missing: [], totalSeconds: 1 };
};

let dir;
let settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'soundscape-deep-'));
  settings = new Settings(dir, safe);
  Object.assign(mock, { creates: [], busyOnce: false, badToken: false, credits: false, failJob: null, failFile: null, failAt: 1, neverDone: false, polls: new Map(), premium: false, balance: 42, active: 0, maxActive: 0, slow: 3 });
  pyCalls.length = 0;
  pyArgs.length = 0;
  splits.length = 0;
  plan = null;
  otherPresent = false;
  nParts = 1;
  joinExt = 'flac';
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const converted = []; // stand-in for ffmpeg: [src, dest]
function makePipeline(extra = {}, more = {}) {
  const events = [];
  const p = new DeepPipeline({
    ...more,
    dataDir: dir,
    workRoot: path.join(dir, 'work'),
    analysisDir,
    settings,
    client: (token) => new MvsepClient({ token, base: `${base}/api`, pollMs: 5, busyRetryMs: 5, ...extra }),
    runPy: fakePy,
    toFlac: async (src, dest) => {
      converted.push([path.basename(src), path.basename(dest)]);
      await writeFile(dest, 'flac');
      return dest;
    },
    onProgress: (e) => events.push(e),
  });
  const finished = (key) => new Promise((resolve) => {
    const t = setInterval(() => {
      const s = p.state.get(key);
      if (s && ['done', 'error', 'cancelled'].includes(s.state) && !p.current) {
        clearInterval(t);
        resolve(s);
      }
    }, 5);
  });
  return { p, events, finished };
}

test('the key is stored encrypted and never handed out as such', async () => {
  await settings.setKey('good');
  const raw = await readFile(path.join(dir, 'settings.json'), 'utf8');
  assert.ok(!raw.includes('"good"'));
  assert.equal(await settings.key(), 'good');
  const pub = await settings.public();
  assert.equal(pub.hasKey, true);
  assert.ok(!JSON.stringify(pub).includes('good'));
  await settings.clearKey();
  assert.equal((await settings.public()).hasKey, false);
});

test('MVSEP account check: a good key gives credits, a bad one a key error', async () => {
  assert.deepEqual(await new MvsepClient({ token: 'good', base: `${base}/api` }).user(), { premium: false, credits: 42 });
  await assert.rejects(new MvsepClient({ token: 'bad', base: `${base}/api` }).user(), (e) => e.kind === 'key');
});

test('lite tier end to end: jobs in order on the right inputs, stems kept for a local file, work folder gone', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.busyOnce = true; // a free account's previous job is still in the queue
  const { p, events, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'abc', title: 'T', input: '/x/song.mp3', keepSetting: 'keepStems' });
  const s = await finished('local-abc');
  assert.equal(s.state, 'done', s.message);
  assert.equal(mock.creates[0].sepType, 63);
  assert.deepEqual(mock.creates.slice(1).map((c) => c.sepType).sort(), [113, 37]); // (DrumSep splits first)
  assert.equal(splits[0], 'original.flac'); // SW in parts of the original
  assert.match(splits[1], /_drums\.flac$/); // DrumSep in parts of SW's joined drums
  assert.match(mock.creates.find((c) => c.sepType === 113).file, /_piano\.flac$/); // Transkun on SW's joined piano (whole)
  assert.deepEqual(mock.creates.find((c) => c.sepType === 37).opts, { add_opt1: '7', add_opt2: '0' });
  const stages = events.flatMap((e) => [e.stage, ...(e.parts ?? []).map((q) => q.stage)]);
  for (const st of ['prepare', 'mvsep', 'detect', 'busy', 'upload', 'queue', 'separate', 'download', 'done', 'features']) assert.ok(stages.includes(st), st);
  assert.deepEqual(pyCalls, ['prepare', 'split', 'join', 'detect', 'split', 'join', 'compute']);
  const cached = path.join(dir, 'features', 'local-abc');
  assert.deepEqual((await readdir(path.join(cached, 'features'))).sort(), ['deep.json', 'events.json', 'features.f32', 'manifest.json', 'piano_notes.json']);
  assert.ok(existsSync(path.join(cached, 'web', 'mix.m4a')));
  assert.ok(!existsSync(path.join(dir, 'work', 'local-abc')), 'no audio left in the work folder');
  assert.ok(await p.cache.ready('local', 'abc'));
  assert.deepEqual(await p.cache.file('local', 'abc', 'features/features.f32'), Buffer.alloc(4));
  await assert.rejects(p.cache.file('local', 'abc', '../settings.json'), /not a deep-layer file/);
});

test('a NetEase song: its audio fetched into the work folder, its stems kept in their own store', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true });
  const store = path.join(dir, 'restricted', 'netease');
  const { p, finished } = makePipeline({}, { stemStores: { netease: store } });
  let fetchedInto = null;
  const fetchInput = async (work) => {
    fetchedInto = work;
    const f = path.join(work, 'input.mp3');
    await writeFile(f, 'mp3');
    return f;
  };
  p.enqueue({ source: 'netease', id: '42', fetchInput, keepSetting: 'keepNeteaseStems' });
  const ne = await finished('netease-42');
  assert.equal(ne.state, 'done', ne.message);
  assert.equal(fetchedInto, path.join(dir, 'work', 'netease-42'));
  // the features in the cache, the stems apart
  assert.deepEqual(await readdir(path.join(dir, 'features', 'netease-42')), ['features']);
  assert.ok(existsSync(path.join(store, '42', 'web', 'mix.m4a')));
  assert.equal((await p.cache.file('netease', '42', 'web/mix.m4a')).toString(), 'aac');
  assert.ok(!existsSync(path.join(dir, 'work', 'netease-42')), 'the fetched audio went with the work folder');
  const info = await p.cache.info();
  assert.equal(info.stores.netease.songs, 1);
  assert.ok(info.stores.netease.bytes > 0);
  // clearing the cache keeps the store; clearing the store keeps the features
  await p.clearCache();
  assert.ok(existsSync(path.join(store, '42', 'web', 'mix.m4a')));
  await p.clearStore('netease');
  assert.ok(!existsSync(store));
});

test('with NetEase stems switched off only the analysis is kept (and older stems go)', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true, keepNeteaseStems: false });
  const store = path.join(dir, 'restricted', 'netease');
  await mkdir(path.join(store, '42', 'web'), { recursive: true });
  await writeFile(path.join(store, '42', 'web', 'mix.m4a'), 'old');
  const { p, finished } = makePipeline({}, { stemStores: { netease: store } });
  p.enqueue({ source: 'netease', id: '42', input: '/tmp/x.m4a', keepSetting: 'keepNeteaseStems' });
  const ne = await finished('netease-42');
  assert.equal(ne.state, 'done', ne.message);
  assert.deepEqual(await readdir(path.join(dir, 'features', 'netease-42')), ['features']);
  assert.ok(!existsSync(path.join(store, '42')));
  assert.ok(!existsSync(path.join(dir, 'work', 'netease-42')));
});

test('clear messages: no key, no consent, bad key, no credits, failed job, network down', async () => {
  const run = async (setup, extra) => {
    const { p, finished } = makePipeline(extra);
    await setup?.();
    p.enqueue({ source: 'local', id: 'e', input: '/x.mp3' });
    return finished('local-e');
  };
  let s = await run();
  assert.equal(s.kind, 'key');
  assert.match(s.message, /No MVSEP key/);
  await settings.setKey('good');
  s = await run();
  assert.match(s.message, /Confirm the MVSEP notice/);
  await settings.setDeep({ consented: true });
  s = await run(() => (mock.badToken = true));
  assert.equal(s.kind, 'key');
  mock.badToken = false;
  s = await run(() => (mock.credits = true));
  assert.equal(s.kind, 'credits');
  assert.match(s.message, /Not enough credits/);
  mock.credits = false;
  s = await run(() => (mock.failJob = 63));
  assert.equal(s.kind, 'failed');
  mock.failJob = null;
  const client = new MvsepClient({ token: 'good', base: 'http://127.0.0.1:9' }); // nothing listens on port 9
  await assert.rejects(client.user(), (e) => e.kind === 'network');
});

test('queue timeout and cancel', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true });
  mock.neverDone = true;
  const c = new MvsepClient({ token: 'good', base: `${base}/api`, pollMs: 5 });
  const hash = await c.create(path.join(analysisDir, 'deep.py'), 63);
  await assert.rejects(c.wait(hash, { timeoutMs: 30 }), (e) => e.kind === 'timeout' && /did not finish/.test(e.message));
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'c', input: '/x.mp3' });
  await new Promise((r) => setTimeout(r, 60));
  p.cancel('local', 'c');
  assert.equal((await finished('local-c')).state, 'cancelled');
  assert.ok(!existsSync(path.join(dir, 'work', 'local-c')));
});

test('a retry after a failure does not pay again for the jobs that finished', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true });
  mock.failJob = 113; // Transkun fails the first time
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'r', input: '/x.mp3' });
  assert.equal((await finished('local-r')).state, 'error');
  assert.ok(existsSync(path.join(dir, 'work', 'local-r', 'songs', 'r', 'stems', 'mvsep', 'sw', 'mvsep.done')));
  mock.failJob = null;
  const before = mock.creates.length;
  p.enqueue({ source: 'local', id: 'r', input: '/x.mp3' });
  assert.equal((await finished('local-r')).state, 'done');
  // SW is not paid again; Transkun is (DrumSep too when it was still running as Transkun failed and was stopped)
  const again = mock.creates.slice(before).map((c) => c.sepType);
  assert.ok(again.includes(113) && !again.includes(63), String(again));
  const info = await p.cache.info();
  assert.equal(info.songs, 1);
  await p.clearCache();
  assert.equal((await p.cache.info()).bytes, 0);
});

test('jobs run side by side once their input is there; time and credits are recorded', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.premium = true;
  mock.slow = 6;
  const { p, events, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'pp', input: '/x.mp3', keepSetting: 'keepStems' });
  const s = await finished('local-pp');
  assert.equal(s.state, 'done', s.message);
  assert.equal(mock.creates[0].sepType, 63, 'SW first: the others need its stems');
  assert.deepEqual(mock.creates.slice(1).map((c) => c.sepType).sort(), [113, 37]);
  assert.equal(mock.maxActive, 2, 'DrumSep and Transkun at the same time');
  assert.ok(events.some((e) => e.parts?.filter((q) => ['queue', 'separate'].includes(q.stage)).length === 2));
  assert.equal(s.credits, 12);
  const summary = JSON.parse(await readFile(path.join(dir, 'features', 'local-pp', 'features', 'deep.json'), 'utf8'));
  assert.equal(summary.mvsep.premium, true);
  assert.equal(summary.mvsep.creditsUsed, 12);
  assert.deepEqual(summary.mvsep.jobs.map((j) => j.name), ['sw', 'drumsep', 'transkun']);
  for (const j of summary.mvsep.jobs) for (const k of ['uploadSec', 'queueSec', 'downloadSec']) assert.equal(typeof j[k], 'number', `${j.name} ${k}`);
});

test('a failed job stops the other, and the retry waits for the started one instead of paying again', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.premium = true;
  mock.slow = 30; // DrumSep is still running when Transkun fails
  mock.failJob = 113;
  mock.failAt = 4; // (after DrumSep has split its input and sent its part)
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'rs', input: '/x.mp3' });
  const s = await finished('local-rs');
  assert.equal(s.state, 'error');
  const mv = path.join(dir, 'work', 'local-rs', 'songs', 'rs', 'stems', 'mvsep');
  assert.ok(existsSync(path.join(mv, 'drumsep.parts', '0.hash')), 'the started DrumSep job is remembered');
  mock.failJob = null;
  mock.slow = 3;
  const before = mock.creates.length;
  p.enqueue({ source: 'local', id: 'rs', input: '/x.mp3' });
  assert.equal((await finished('local-rs')).state, 'done');
  assert.deepEqual(mock.creates.slice(before).map((c) => c.sepType), [113], 'only the failed job is sent again');
});

test('detect decides the further jobs: a song without piano does not pay for Transkun', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  plan = ['drumsep'];
  const { p, events, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'np', input: '/x.mp3' });
  const s = await finished('local-np');
  assert.equal(s.state, 'done', s.message);
  assert.deepEqual(mock.creates.map((c) => c.sepType), [63, 37]);
  assert.equal(s.credits, 8);
  assert.equal(s.routing, 'vocals · drums · bass · guitar (for piano)');
  assert.ok(events.some((e) => e.parts?.find((q) => q.job === 'transkun')?.stage === 'skipped'));
  const summary = JSON.parse(await readFile(path.join(dir, 'features', 'local-np', 'features', 'deep.json'), 'utf8'));
  assert.deepEqual(summary.mvsep.skipped, ['transkun', 'gender']); // no piano; one singer
  // and nothing runs before SW and the detection: every later job came after detect
  assert.deepEqual(pyCalls, ['prepare', 'split', 'join', 'detect', 'split', 'join', 'compute']);
});

test('SW and DrumSep go in parts side by side, within the account limit; a retry resends only the failed part', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.premium = true;
  mock.slow = 6;
  nParts = 3;
  mock.failFile = '37/part-02.flac'; // one DrumSep part fails, the others are still running
  const { p, events, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'parts', input: '/x.mp3' });
  let s = await finished('local-parts');
  assert.equal(s.state, 'error');
  assert.deepEqual(mock.creates.map((c) => `${c.sepType}/${c.file}`).slice(0, 3).sort(), ['63/part-00.flac', '63/part-01.flac', '63/part-02.flac']);
  assert.ok(mock.maxActive >= 3, 'the SW parts at the same time');
  assert.ok(events.some((e) => e.parts?.some((q) => q.job === 'sw' && q.partsTotal === 3 && q.partsDone === 1)), 'progress per part');
  mock.failFile = null;
  mock.slow = 3;
  const before = mock.creates.length;
  p.enqueue({ source: 'local', id: 'parts', input: '/x.mp3' });
  s = await finished('local-parts');
  assert.equal(s.state, 'done', s.message);
  assert.deepEqual(mock.creates.slice(before).map((c) => `${c.sepType}/${c.file}`), ['37/part-02.flac'], 'only the failed part is sent again');
  const summary = JSON.parse(await readFile(path.join(dir, 'features', 'local-parts', 'features', 'deep.json'), 'utf8'));
  const sw = summary.mvsep.jobs.find((j) => j.name === 'sw');
  assert.equal(sw.parts, 3);
  assert.equal(typeof sw.wallSec, 'number');
});

test('cache reads legacy and current formats and skips incomplete, mismatched and newer data', async () => {
  const { p } = makePipeline();
  const featureDir = (id) => path.join(dir, 'features', `local-${id}`, 'features');
  await writeAnalysis(featureDir('legacy'), 0);
  await writeAnalysis(featureDir('current'));
  await writeAnalysis(featureDir('future'), ANALYSIS_SCHEMA_VERSION + 1);
  await writeAnalysis(featureDir('mixed'), 0);
  await writeAnalysis(featureDir('partial'));
  await writeFile(path.join(featureDir('partial'), 'features.f32'), Buffer.alloc(1));
  const manifestFile = path.join(featureDir('mixed'), 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  await writeFile(manifestFile, JSON.stringify({ ...manifest, schemaVersion: ANALYSIS_SCHEMA_VERSION }));
  assert.equal((await p.cache.ready('local', 'current')).schemaVersion, ANALYSIS_SCHEMA_VERSION);
  assert.ok(await p.cache.ready('local', 'legacy'));
  for (const id of ['future', 'mixed', 'partial']) assert.equal(await p.cache.ready('local', id), null);
  assert.deepEqual((await p.cache.list()).map((song) => song.id).sort(), ['current', 'legacy']);
});

test('slots: never more separations at once than the account allows', async () => {
  const { Slots } = await import('../deep/pipeline.js');
  const slots = new Slots(2);
  let busy = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    await slots.take();
    most = Math.max(most, ++busy);
    await new Promise((r) => setTimeout(r, 5));
    busy--;
    slots.give();
  }));
  assert.equal(most, 2);
  const stop = new AbortController();
  await slots.take();
  await slots.take();
  const waiting = slots.take(stop.signal);
  stop.abort();
  await assert.rejects(waiting, (e) => e.kind === 'cancelled');
});

test('the analysed songs: readable caches, newest first, with their kept stems', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true });
  const store = path.join(dir, 'restricted', 'netease');
  const { p, finished } = makePipeline({}, { stemStores: { netease: store } });
  p.enqueue({ source: 'local', id: 'aaa', input: '/x.mp3', keepSetting: 'keepStems' });
  await finished('local-aaa');
  await new Promise((r) => setTimeout(r, 20));
  p.enqueue({ source: 'netease', id: '77', input: '/y.mp3', keepSetting: 'keepNeteaseStems' });
  await finished('netease-77');
  // an analysis in an older format (no routing) is not listed
  await mkdir(path.join(dir, 'features', 'local-old', 'features'), { recursive: true });
  await writeFile(path.join(dir, 'features', 'local-old', 'features', 'deep.json'), '{}');
  const list = await p.cache.list();
  assert.deepEqual(list.map((x) => [x.source, x.id, x.stems]), [['netease', '77', true], ['local', 'aaa', true]]);
  assert.ok(list[0].at >= list[1].at);
});

test('a whole upload is never a WAV (a float WAV of a song is too large for MVSEP): converted to FLAC first', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  joinExt = 'wav'; // joined stems of an earlier version of the app
  converted.length = 0;
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'wv', input: '/x.mp3' });
  const s = await finished('local-wv');
  assert.equal(s.state, 'done', s.message);
  assert.deepEqual(converted, [['original._sw_mt_0_piano.wav', 'transkun.upload.flac']]);
  assert.equal(mock.creates.find((c) => c.sepType === 113).file, 'transkun.upload.flac');
});

test('a failed job says which job it was', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.failJob = 113;
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'nm', input: '/x.mp3' });
  const s = await finished('local-nm');
  assert.equal(s.state, 'error');
  assert.match(s.message, /^transkun: /);
});

test('two singers named in the song info: the gender split runs with the other further jobs', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'du', input: '/x.mp3', title: 'Us', artist: 'Him / Her' });
  const s = await finished('local-du');
  assert.equal(s.state, 'done', s.message);
  const detect = pyArgs.find((a) => a[0] === 'detect');
  assert.deepEqual(detect.slice(-4), ['--title', 'Us', '--artist', 'Him / Her']);
  const g = mock.creates.find((c) => c.sepType === 57);
  assert.ok(g, 'the gender split was sent');
  assert.deepEqual(g.opts, { add_opt1: '2', add_opt2: '0' }); // MelRoformer 2025.01, from the vocals
  assert.ok(splits.some((f) => /_vocals\.flac$/.test(f)), 'SW\'s vocals were split into parts'); // (jobs start in any order)
});

test('"Split two singers" later: only the gender split, from the kept stems, applied to the cached analysis', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  const { p, finished } = makePipeline();
  // an imported song analysed earlier, one singer named, stems kept
  p.enqueue({ source: 'local', id: 'later', input: '/x.mp3', title: 'Us', artist: 'Them', keepSetting: 'keepStems' });
  assert.equal((await finished('local-later')).state, 'done');
  assert.ok(!mock.creates.some((c) => c.sepType === 57), 'not split automatically');
  const before = mock.creates.length;
  pyCalls.length = 0;
  p.enqueue({ source: 'local', id: 'later', kind: 'gender' });
  const s = await finished('local-later');
  assert.equal(s.state, 'done', s.message);
  assert.equal(s.duet, true);
  assert.deepEqual(mock.creates.slice(before).map((c) => c.sepType), [57], 'only the gender split is sent (and paid)');
  assert.deepEqual(pyCalls, ['duet-prep', 'split', 'join', 'duet-apply']);
  const prep = pyArgs.find((a) => a[0] === 'duet-prep');
  assert.match(prep[prep.indexOf('--vocals') + 1], /web[\\/]vocals\.m4a$/);
  const summary = JSON.parse(await readFile(path.join(dir, 'features', 'local-later', 'features', 'deep.json'), 'utf8'));
  assert.equal(summary.routing.roles.vocals2.instrument, 'male vocals');
  assert.equal(summary.gender.duet, true);
  assert.equal((await p.cache.file('local', 'later', 'web/vocals2.m4a')).toString(), 'second vocal');
  assert.ok(!existsSync(path.join(dir, 'work', 'local-later')), 'work folder gone');
  // again: split already
  p.enqueue({ source: 'local', id: 'later', kind: 'gender' });
  assert.match((await finished('local-later')).message, /split already/);
});

test('"Split two singers" needs the kept stems', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true, keepStems: false });
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'nokeep', input: '/x.mp3', keepSetting: 'keepStems' });
  assert.equal((await finished('local-nokeep')).state, 'done');
  p.enqueue({ source: 'local', id: 'nokeep', kind: 'gender' });
  assert.match((await finished('local-nokeep')).message, /needs the stems this song kept/);
});

// ---- local models (deep/local.js stand-in): the same files as MVSEP's, one job at a time ----
function fakeLocal({ installed = true, failOn = null } = {}) {
  const calls = [];
  let active = 0;
  return {
    calls,
    maxActive: 0,
    async installed() {
      return installed ? { device: 'mps' } : null;
    },
    async run(job, input, out, { signal } = {}) {
      calls.push({ job, input: path.basename(input) });
      active++;
      this.maxActive = Math.max(this.maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { kind: 'cancelled' }); // (killed, as the real runner)
      if (job === failOn) throw new Error('out of memory');
      await mkdir(out, { recursive: true });
      const stems = { sw: ['vocals', 'bass', 'drums', 'guitar', 'piano', 'other'], drumsep: ['kick', 'snare', 'toms', 'hh', 'ride', 'crash', 'drums', 'residual'] }[job];
      if (stems) for (const s of stems) await writeFile(path.join(out, `original._${job}_mt_0_${s}.wav`), s);
      else await writeFile(path.join(out, 'original_Transkun.mid'), 'midi');
      return { job, device: 'mps', seconds: 1.5, parts: 1, partSeconds: [1.5], peakMB: 900 };
    },
  };
}

test('local models, no MVSEP key: lite runs all here (0 credits), a duet split is left out for want of a key', async () => {
  await settings.setDeep({ tier: 'lite' });
  const local = fakeLocal();
  const { p, finished } = makePipeline({}, { local });
  p.enqueue({ source: 'local', id: 'lo', input: '/x.mp3', title: 'Us', artist: 'Him / Her' });
  const s = await finished('local-lo');
  assert.equal(s.state, 'done', s.message);
  assert.equal(s.credits, 0);
  assert.equal(mock.creates.length, 0, 'nothing sent to MVSEP');
  assert.deepEqual(local.calls.map((c) => [c.job, c.input]).sort(), [['sw', 'original.flac'], ['drumsep', 'original._sw_mt_0_drums.wav'], ['transkun', 'original._sw_mt_0_piano.wav']].sort()); // (the jobs after SW wait for the one local slot in either order)
  assert.equal(local.maxActive, 1, 'one local job at a time');
  const report = JSON.parse(await readFile(path.join(dir, 'features', 'local-lo', 'features', 'deep.json'), 'utf8')).mvsep;
  assert.deepEqual(report.jobs.map((j) => [j.name, j.runner, j.device]), [['sw', 'local', 'mps'], ['drumsep', 'local', 'mps'], ['transkun', 'local', 'mps']]);
  assert.deepEqual(report.needsKey, ['gender']);
  assert.equal(report.creditsUsed, 0);
});

test('Mega is opt-in, needs weights and a present Other, and falls back to the standard analysis', async () => {
  const local = fakeLocal();
  let installed = true;
  local.orchestral = { installed: async () => installed };
  let fail = false;
  let calls = 0;
  local.runOrchestral = async (mix, other) => {
    calls++;
    assert.equal(path.basename(mix), 'original.flac');
    assert.match(other, /sw[/\\]other\.wav$/);
    if (fail) throw new Error('the model ran out of memory');
    return { families: ['saxophone'] };
  };
  const { p, finished } = makePipeline({}, { local });
  const run = async (id) => {
    p.enqueue({ source: 'local', id, input: '/x.mp3', keepSetting: 'keepStems' });
    const result = await finished(`local-${id}`);
    assert.equal(result.state, 'done', result.message);
    return result;
  };

  otherPresent = true;
  await run('off');
  await settings.setDeep({ orchestral: true });
  installed = false;
  await run('uninstalled');
  installed = true;
  otherPresent = false;
  await run('quiet');
  assert.equal(calls, 0);
  assert.equal(pyArgs.filter((a) => a.includes('--orchestral')).length, 0);

  otherPresent = true;
  fail = true;
  const fallback = await run('retry');
  assert.match(fallback.orchestralWarning, /out of memory/);
  assert.ok(await p.cache.ready('local', 'retry'));
  assert.equal(pyArgs.filter((a) => a.includes('--orchestral')).length, 0);
  fail = false;
  const retried = await run('retry');
  assert.equal(retried.orchestralWarning, undefined);
  assert.equal(calls, 2);
  assert.equal(pyArgs.filter((a) => a.includes('--orchestral')).length, 1);
  assert.equal(mock.creates.length, 0);
});

test('cancelling an experimental reanalysis keeps the earlier cache', async () => {
  const local = fakeLocal();
  const { p, finished } = makePipeline({}, { local });
  const job = { source: 'local', id: 'cancel-mega', input: '/x.mp3', keepSetting: 'keepStems' };
  p.enqueue({ ...job });
  await finished('local-cancel-mega');
  const baseline = await p.cache.file(job.source, job.id, 'features/deep.json');
  await settings.setDeep({ orchestral: true });
  otherPresent = true;
  local.orchestral = { installed: async () => true };
  let start;
  const started = new Promise((resolve) => { start = resolve; });
  local.runOrchestral = async (_mix, _other, _out, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    start();
  });
  p.enqueue({ ...job });
  await started;
  p.cancel(job.source, job.id);
  assert.equal((await finished('local-cancel-mega')).state, 'cancelled');
  assert.deepEqual(await p.cache.file(job.source, job.id, 'features/deep.json'), baseline);
});

test('local models with a key: the local jobs here, the duet split on MVSEP, side by side', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  const local = fakeLocal();
  const { p, finished } = makePipeline({}, { local });
  p.enqueue({ source: 'local', id: 'lk', input: '/x.mp3', title: 'Us', artist: 'Him / Her' });
  const s = await finished('local-lk');
  assert.equal(s.state, 'done', s.message);
  assert.deepEqual(mock.creates.map((c) => c.sepType), [57], 'only the gender split on MVSEP');
  assert.deepEqual(local.calls.map((c) => c.job).sort(), ['drumsep', 'sw', 'transkun']);
});

test('high quality without a key asks for one even with local models; without them as before', async () => {
  await settings.setDeep({ tier: 'hq' });
  const { p, finished } = makePipeline({}, { local: fakeLocal() });
  p.enqueue({ source: 'local', id: 'hq', input: '/x.mp3' });
  const s = await finished('local-hq');
  assert.equal(s.kind, 'key');
  assert.match(s.message, /High quality needs an MVSEP key \(for vocals, drums, bass\)/);
  const { p: p2, finished: f2 } = makePipeline({}, { local: fakeLocal({ installed: false }) });
  await settings.setDeep({ tier: 'lite' });
  p2.enqueue({ source: 'local', id: 'nk', input: '/x.mp3' });
  assert.match((await f2('local-nk')).message, /^No MVSEP key/);
});

test('a local job fails: not sent to MVSEP by itself; "Use MVSEP for this song" runs only that job there', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  const local = fakeLocal({ failOn: 'drumsep' });
  const { p, finished } = makePipeline({}, { local });
  p.enqueue({ source: 'local', id: 'lf', input: '/x.mp3' });
  const s = await finished('local-lf');
  assert.equal(s.state, 'error');
  assert.equal(s.kind, 'local');
  assert.equal(s.failedJob, 'drumsep');
  assert.match(s.message, /^drumsep \(on this computer\): out of memory/);
  assert.equal(mock.creates.length, 0, 'nothing sent to MVSEP by itself');
  const before = local.calls.length;
  p.retryWithMvsep('local', 'lf');
  const again = await finished('local-lf');
  assert.equal(again.state, 'done', again.message);
  assert.deepEqual(mock.creates.map((c) => c.sepType), [37], 'only DrumSep on MVSEP');
  // SW kept from the first try; Transkun here (in the first try, or again in the retry when it was still
  // running as DrumSep failed and was stopped)
  assert.deepEqual(local.calls.slice(before).map((c) => c.job).filter((j) => j !== 'transkun'), [], 'SW kept from the first try');
  const report = JSON.parse(await readFile(path.join(dir, 'features', 'local-lf', 'features', 'deep.json'), 'utf8')).mvsep;
  assert.deepEqual(report.jobs.map((j) => [j.name, j.runner]), [['sw', 'local'], ['drumsep', 'mvsep'], ['transkun', 'local']]);
});

test('"Split two singers" without a key: a clear message', async () => {
  const cache = path.join(dir, 'features', 'local-g2', 'features');
  await writeAnalysis(cache, 0);
  const web = path.join(dir, 'features', 'local-g2', 'web');
  await mkdir(web, { recursive: true });
  for (const f of ['vocals.m4a', 'mix.m4a']) await writeFile(path.join(web, f), 'aac');
  const { p, finished } = makePipeline({}, { local: fakeLocal() });
  p.enqueue({ source: 'local', id: 'g2', kind: 'gender' });
  const s = await finished('local-g2');
  assert.equal(s.kind, 'key');
  assert.match(s.message, /Splitting two singers runs on MVSEP/);
});
