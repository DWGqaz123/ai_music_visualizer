// MVSEP API client (https://mvsep.com/full_api), main process only: the user's own API token never
// reaches the page. Same calls as analysis/separation/mvsep.py: user, separation/create (multipart
// upload), separation/get (poll), then download the result files.
// Errors carry a `kind` the app turns into a clear message: key, credits, network, timeout, failed,
// cancelled.

import { createWriteStream, openAsBlob } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const API = 'https://mvsep.com/api';
const FLAC16 = 2; // output_format: 16-bit FLAC (plenty for the analysis)

export class MvsepError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

// an MVSEP message -> kind
function kindOf(message) {
  if (/token|unauthori[sz]ed|api key|not found user|invalid user/i.test(message)) return 'key';
  if (/credit|balance|not enough|limit|insufficient/i.test(message)) return 'credits';
  return 'failed';
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(t);
    reject(new MvsepError('cancelled', 'Cancelled'));
  }, { once: true });
});

export class MvsepClient {
  constructor({ token, base = API, fetch = globalThis.fetch, pollMs = 5000, busyRetryMs = 30000 }) {
    this.token = token;
    this.base = base;
    this.fetch = fetch;
    this.pollMs = pollMs;
    this.busyRetryMs = busyRetryMs;
  }

  async request(url, init = {}) {
    let r;
    try {
      r = await this.fetch(url, init);
    } catch (err) {
      if (init.signal?.aborted) throw new MvsepError('cancelled', 'Cancelled');
      throw new MvsepError('network', `Cannot reach MVSEP (${err.cause?.code ?? err.message}). Check the internet connection.`);
    }
    let body;
    try {
      body = await r.json();
    } catch {
      throw new MvsepError(r.status === 401 || r.status === 403 ? 'key' : 'failed', `MVSEP answered ${r.status}`);
    }
    if (r.status === 401 || r.status === 403) throw new MvsepError('key', body?.data?.message ?? body?.message ?? 'The MVSEP key was refused');
    return body;
  }

  // account: { premium, credits } (the API also returns name / email: not kept)
  async user(signal) {
    const r = await this.request(`${this.base}/app/user?api_token=${encodeURIComponent(this.token)}`, { signal });
    const d = r?.data ?? r;
    if (r?.success === false || !d || d.message) throw new MvsepError(kindOf(String(d?.message ?? 'refused')), d?.message ?? 'The MVSEP key was refused');
    return { premium: !!(d.premium_enabled ?? d.premium), credits: d.credits ?? d.balance ?? null };
  }

  // upload a file and start a job; a free account runs one job at a time, so "file in queue" means: wait
  async create(file, sepType, opts = {}, { signal, onWait } = {}) {
    for (let attempt = 0; ; attempt++) {
      const form = new FormData();
      form.set('api_token', this.token);
      form.set('sep_type', String(sepType));
      form.set('output_format', String(FLAC16));
      for (const [k, v] of Object.entries(opts)) if (v !== null && v !== undefined) form.set(k, String(v));
      form.set('audiofile', await openAsBlob(file), path.basename(file));
      const r = await this.request(`${this.base}/separation/create`, { method: 'POST', body: form, signal });
      if (r.success) return r.data.hash;
      const message = String(r.data?.message ?? r.message ?? JSON.stringify(r.data ?? r));
      if (/unprocessed file in queue/i.test(message) && attempt < 40) {
        onWait?.();
        await sleep(this.busyRetryMs, signal);
        continue;
      }
      throw new MvsepError(kindOf(message), `MVSEP did not start the job: ${message}`);
    }
  }

  // poll until done: onStatus({ status, position, queue }) on each poll; timeoutMs ends the wait
  async wait(hash, { signal, onStatus, timeoutMs = 2 * 3600 * 1000 } = {}) {
    const t0 = Date.now();
    for (;;) {
      const r = await this.request(`${this.base}/separation/get?hash=${encodeURIComponent(hash)}`, { signal });
      const status = r.status;
      if (status === 'done') return r.data;
      if (status === 'failed' || status === 'not_found' || r.success === false) {
        const message = String(r.data?.message ?? status);
        throw new MvsepError(kindOf(message), `MVSEP job ${status}: ${message}`);
      }
      onStatus?.({ status, position: r.data?.current_order ?? null, queue: r.data?.queue_count ?? null });
      if (Date.now() - t0 > timeoutMs) throw new MvsepError('timeout', `MVSEP did not finish within ${Math.round(timeoutMs / 60000)} minutes (still ${status})`);
      await sleep(this.pollMs, signal);
    }
  }

  // download the job's files into dir; returns the saved paths
  async download(data, dir, { signal } = {}) {
    await mkdir(dir, { recursive: true });
    const saved = [];
    for (const f of data.files ?? []) {
      const name = String(f.download || f.url.split('/').pop()).replace(/[^\w.\-()]+/g, '_');
      let r;
      try {
        r = await this.fetch(f.url, { signal });
      } catch (err) {
        if (signal?.aborted) throw new MvsepError('cancelled', 'Cancelled');
        throw new MvsepError('network', `Download failed (${err.cause?.code ?? err.message})`);
      }
      if (!r.ok) throw new MvsepError('failed', `Download failed: ${r.status}`);
      const dest = path.join(dir, name);
      await pipeline(Readable.fromWeb(r.body), createWriteStream(dest));
      saved.push(dest);
    }
    return saved;
  }
}
