// Deep layer (deep/mvsep.js, deep/settings.js, deep/pipeline.js) against a mock MVSEP server and a fake
// analysis step: no real account, key or network.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, test } from 'node:test';
import { MvsepClient } from '../deep/mvsep.js';
import { DeepPipeline } from '../deep/pipeline.js';
import { Settings } from '../deep/settings.js';

const analysisDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'analysis');

// --- mock MVSEP: jobs finish after two polls; scripted failures through `mock` ---
const mock = { creates: [], uploads: [], busyOnce: false, badToken: false, credits: false, failJob: null, neverDone: false, polls: new Map(), premium: false, balance: 42, active: 0, maxActive: 0, slow: 3 };
const STEMS = { 63: ['vocals', 'bass', 'drums', 'guitar', 'piano', 'other'], 37: ['kick', 'snare', 'toms', 'hh', 'ride', 'crash', 'drums'], 113: ['midi'] };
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
      if (mock.failJob === job.sepType) {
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

// fake deep.py: prepare writes the original, compute writes the analysis files
const pyCalls = [];
let plan = null; // what fake detect finds: the further jobs to run
const fakePy = async (args) => {
  pyCalls.push(args[0]);
  const [cmd, work, id] = args;
  const song = path.join(work, 'songs', id);
  if (cmd === 'detect') return { done: true, jobs: plan ?? ['drumsep', 'transkun'], summary: plan ? 'vocals · drums · bass · guitar (for piano)' : 'vocals · drums · bass · piano' };
  if (cmd === 'prepare') {
    await mkdir(song, { recursive: true });
    await writeFile(path.join(song, 'original.flac'), 'pcm');
    return { done: true };
  }
  await mkdir(path.join(song, 'features'), { recursive: true });
  for (const f of ['manifest.json', 'events.json', 'piano_notes.json', 'deep.json']) await writeFile(path.join(song, 'features', f), '{}');
  await writeFile(path.join(song, 'features', 'features.f32'), 'f32');
  if (args.includes('--export')) {
    await mkdir(path.join(song, 'web'), { recursive: true });
    await writeFile(path.join(song, 'web', 'mix.m4a'), 'aac');
    await writeFile(path.join(song, 'web', 'audio.json'), '{}');
  }
  return { done: true, missing: [], totalSeconds: 1 };
};

let dir;
let settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'soundscape-deep-'));
  settings = new Settings(dir, safe);
  Object.assign(mock, { creates: [], busyOnce: false, badToken: false, credits: false, failJob: null, neverDone: false, polls: new Map(), premium: false, balance: 42, active: 0, maxActive: 0, slow: 3 });
  pyCalls.length = 0;
  plan = null;
});

function makePipeline(extra = {}) {
  const events = [];
  const p = new DeepPipeline({
    dataDir: dir,
    workRoot: path.join(dir, 'work'),
    analysisDir,
    settings,
    client: (token) => new MvsepClient({ token, base: `${base}/api`, pollMs: 5, busyRetryMs: 5, ...extra }),
    runPy: fakePy,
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
  p.enqueue({ source: 'local', id: 'abc', title: 'T', input: '/x/song.mp3', keepStems: true });
  const s = await finished('local-abc');
  assert.equal(s.state, 'done', s.message);
  assert.deepEqual(mock.creates.map((c) => c.sepType), [63, 37, 113]);
  assert.equal(mock.creates[0].file, 'original.flac');
  assert.match(mock.creates[1].file, /_drums\.flac$/); // DrumSep on SW's drums
  assert.match(mock.creates[2].file, /_piano\.flac$/); // Transkun on SW's piano
  assert.deepEqual(mock.creates[1].opts, { add_opt1: '7', add_opt2: '0' });
  const stages = events.flatMap((e) => [e.stage, ...(e.parts ?? []).map((q) => q.stage)]);
  for (const st of ['prepare', 'mvsep', 'detect', 'busy', 'upload', 'queue', 'separate', 'download', 'done', 'features']) assert.ok(stages.includes(st), st);
  assert.deepEqual(pyCalls, ['prepare', 'detect', 'compute']);
  const cached = path.join(dir, 'features', 'local-abc');
  assert.deepEqual((await readdir(path.join(cached, 'features'))).sort(), ['deep.json', 'events.json', 'features.f32', 'manifest.json', 'piano_notes.json']);
  assert.ok(existsSync(path.join(cached, 'web', 'mix.m4a')));
  assert.ok(!existsSync(path.join(dir, 'work', 'local-abc')), 'no audio left in the work folder');
  assert.ok(await p.ready('local', 'abc'));
  assert.equal((await p.file('local', 'abc', 'features/features.f32')).toString(), 'f32');
  await assert.rejects(p.file('local', 'abc', '../settings.json'), /not a deep-layer file/);
});

test('a song that must not keep stems (NetEase) keeps only the analysis', async () => {
  await settings.setKey('good');
  await settings.setDeep({ consented: true });
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'netease', id: '42', input: '/tmp/x.m4a', keepStems: false });
  const ne = await finished('netease-42');
  assert.equal(ne.state, 'done', ne.message);
  assert.deepEqual(await readdir(path.join(dir, 'features', 'netease-42')), ['features']);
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
  assert.deepEqual(mock.creates.slice(before).map((c) => c.sepType), [113]);
  const info = await p.cacheInfo();
  assert.equal(info.songs, 1);
  await p.clearCache();
  assert.equal((await p.cacheInfo()).bytes, 0);
});

test('jobs run side by side once their input is there; time and credits are recorded', async () => {
  await settings.setKey('good');
  await settings.setDeep({ tier: 'lite', consented: true });
  mock.premium = true;
  mock.slow = 6;
  const { p, events, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'pp', input: '/x.mp3', keepStems: true });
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
  const { p, finished } = makePipeline();
  p.enqueue({ source: 'local', id: 'rs', input: '/x.mp3' });
  const s = await finished('local-rs');
  assert.equal(s.state, 'error');
  const mv = path.join(dir, 'work', 'local-rs', 'songs', 'rs', 'stems', 'mvsep');
  assert.ok(existsSync(path.join(mv, 'drumsep.hash')), 'the started DrumSep job is remembered');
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
  assert.deepEqual(summary.mvsep.skipped, ['transkun']);
  // and nothing runs before SW and the detection: every later job came after detect
  assert.deepEqual(pyCalls, ['prepare', 'detect', 'compute']);
});
