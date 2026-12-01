import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const MEGA53 = {
  name: 'mvsep_mega_model_bs_roformer_53_stems_v1.ckpt',
  bytes: 1368919887,
  sha256: 'c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f',
  release: 'https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/tag/v1.0.21',
};
const url = `https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.21/${MEGA53.name}`;
const size = async (file) => (await stat(file).catch((err) => {
  if (err.code !== 'ENOENT') throw err;
  return null;
}))?.size ?? 0;

export class OrchestralWeights {
  constructor(dir, seed, onProgress) {
    Object.assign(this, { dir, seed, onProgress });
    this.file = path.join(dir, MEGA53.name);
    this.partial = `${this.file}.part`;
    this.installing = null;
  }

  async installed() {
    return await size(this.file) === MEGA53.bytes;
  }

  async status() {
    return { installed: await this.installed(), installing: this.installing?.stage ?? null,
      bytes: MEGA53.bytes, release: MEGA53.release, memoryGB: Math.round(os.totalmem() / 1e9) };
  }

  async install() {
    if (this.installing) return;
    const abort = new AbortController();
    const { signal } = abort;
    this.installing = { abort, stage: 'download' };
    const send = (stage, message) => {
      this.installing.stage = stage;
      this.onProgress({ kind: 'orchestral', stage, message });
    };
    try {
      if (!(await this.installed())) {
        await mkdir(this.dir, { recursive: true });
        let offset = await size(this.partial);
        if (offset > MEGA53.bytes) offset = 0;
        if (offset === 0 && this.seed && await size(this.seed) === MEGA53.bytes) {
          send('copy');
          await pipeline(createReadStream(this.seed), createWriteStream(this.partial), { signal });
        } else if (offset < MEGA53.bytes) {
          send('download');
          const response = await fetch(url, { signal, headers: offset ? { Range: `bytes=${offset}-` } : {} });
          const append = response.status === 206;
          if (!response.ok || (append && !response.headers.get('content-range')?.startsWith(`bytes ${offset}-`))) {
            await response.body?.cancel();
            throw new Error(`Mega 53-stem download returned HTTP ${response.status}`);
          }
          await pipeline(Readable.fromWeb(response.body), createWriteStream(this.partial, { flags: append ? 'a' : 'w' }), { signal });
        }
        send('verify');
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(this.partial, { signal })) hash.update(chunk);
        if (await size(this.partial) !== MEGA53.bytes || hash.digest('hex') !== MEGA53.sha256) {
          await rm(this.partial, { force: true });
          throw new Error('Mega 53-stem failed its size or checksum verification');
        }
        signal.throwIfAborted();
        await rename(this.partial, this.file);
      }
      send('done');
    } catch (err) {
      send(signal.aborted ? 'cancelled' : 'error', signal.aborted ? undefined : err.message);
    } finally {
      this.installing = null;
    }
  }

  cancel() {
    this.installing?.abort.abort();
  }

  async uninstall() {
    if (this.installing) throw new Error('Cancel the Mega 53-stem installation first');
    await rm(this.dir, { recursive: true, force: true });
  }
}
