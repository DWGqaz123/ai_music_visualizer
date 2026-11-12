// Mock MVSEP for the end-to-end tests (a premium account): each job is "done" after three polls and
// returns the matching stems from stemsDir (sw/*.wav, drumsep/*.flac, transkun/*.mid*). No account,
// key or credits. The key "test-key" is the only valid one.
// A part of a job sent in parts (an upload named part-NN.flac) gets the same span of those stems: the
// span is read from the app's plan.json in its work folder (workRoot), cut sample-exact with ffmpeg.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

// the newest <workRoot>/*/songs/*/stems/mvsep/<dir>.parts/in/plan.json
function findPlan(workRoot, dir) {
  let best = null;
  for (const key of existsSync(workRoot) ? readdirSync(workRoot) : []) {
    const songs = path.join(workRoot, key, 'songs');
    for (const id of existsSync(songs) ? readdirSync(songs) : []) {
      const f = path.join(songs, id, 'stems', 'mvsep', `${dir}.parts`, 'in', 'plan.json');
      if (existsSync(f) && (!best || statSync(f).mtimeMs > statSync(best).mtimeMs)) best = f;
    }
  }
  return best && JSON.parse(readFileSync(best, 'utf8'));
}

const stemOf = (f) => f.replace(/\.(flac|wav)$/i, '').split('_').pop();

const FILES = { 63: 'sw', 37: 'drumsep', 113: 'transkun' };

export async function startMockMvsep(stemsDir, { workRoot = path.join(tmpdir(), 'soundscape-deep') } = {}) {
  const jobs = [];
  const cuts = mkdtempSync(path.join(tmpdir(), 'mock-mvsep-parts-'));
  // the span of every stem for one part: files in their own folder
  const cut = (dir, part) => {
    const plan = findPlan(workRoot, dir);
    const p = plan?.parts?.[part];
    if (!p) throw new Error(`mock MVSEP: no plan for ${dir} part ${part}`);
    const out = path.join(cuts, `${dir}-${part}-${p.start}`);
    if (existsSync(out)) return out;
    mkdirSync(out);
    for (const f of readdirSync(path.join(stemsDir, dir)).filter((x) => /\.(flac|wav)$/i.test(x))) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(stemsDir, dir, f), '-af', `atrim=start_sample=${p.start}:end_sample=${p.end}`, '-c:a', 'pcm_f32le', path.join(out, `part-${String(part).padStart(2, '0')}_${dir}_mt_0_${stemOf(f)}.wav`)]);
    }
    return out;
  };
  const stats = { active: 0, maxActive: 0 };
  const polls = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (b) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(b)));
    if (url.pathname === '/api/app/user') return url.searchParams.get('api_token') === 'test-key' ? json({ success: true, data: { premium_enabled: 1, credits: 100 - 4 * jobs.length } }) : json({ success: false, data: { message: 'Invalid api token' } });
    if (url.pathname === '/api/separation/create') {
      const body = Buffer.concat(await Array.fromAsync(req)).toString('latin1');
      const sep = Number(body.match(/name="sep_type"\r\n\r\n(\d+)/)[1]);
      jobs.push({ sep, file: body.match(/filename="([^"]+)"/)[1] });
      stats.maxActive = Math.max(stats.maxActive, ++stats.active);
      return json({ success: true, data: { hash: `job${jobs.length - 1}` } });
    }
    if (url.pathname === '/api/separation/get') {
      const h = url.searchParams.get('hash');
      const n = (polls.get(h) ?? 0) + 1;
      polls.set(h, n);
      if (n < 3) return json({ success: true, status: n === 1 ? 'waiting' : 'processing', data: { current_order: 2, queue_count: 4 } });
      const job = jobs[Number(h.slice(3))];
      if (!job.over) stats.active--;
      job.over = true;
      const dir = FILES[job.sep];
      const part = /^part-(\d+)\./.exec(job.file)?.[1];
      if (part != null) {
        job.cut ??= cut(dir, Number(part));
        const files = readdirSync(job.cut).map((f) => ({ url: `http://127.0.0.1:${server.address().port}/cuts/${path.basename(job.cut)}/${encodeURIComponent(f)}`, download: f }));
        return json({ success: true, status: 'done', data: { files } });
      }
      const files = readdirSync(path.join(stemsDir, dir)).map((f) => ({ url: `http://127.0.0.1:${server.address().port}/files/${dir}/${encodeURIComponent(f)}`, download: dir === 'sw' ? `original._sw_mt_0_${f}` : f }));
      return json({ success: true, status: 'done', data: { files } });
    }
    if (url.pathname.startsWith('/cuts/')) {
      const [, , dir, f] = url.pathname.split('/');
      res.writeHead(200);
      return createReadStream(path.join(cuts, dir, decodeURIComponent(f))).pipe(res);
    }
    if (url.pathname.startsWith('/files/')) {
      const [, , dir, f] = url.pathname.split('/');
      res.writeHead(200);
      return createReadStream(path.join(stemsDir, dir, decodeURIComponent(f))).pipe(res);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/api`, jobs, stats, close: () => (server.close(), rmSync(cuts, { recursive: true, force: true })) };
}
