import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateDeepAnalysis } from '../../web/src/data/analysisFormat.js';

const component = /^[a-z0-9][a-z0-9_-]*$/i;
const entries = (dir) => readdir(dir).catch(() => []);
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const hasFile = (file) => stat(file).then((s) => s.isFile(), () => false);

export function cacheKey(source, id) {
  if (typeof source !== 'string' || typeof id !== 'string' || !component.test(source) || !component.test(id)) {
    throw new Error('Invalid analysis source or song id');
  }
  return `${source}-${id}`;
}

async function dirSize(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(file) : (await stat(file)).size;
  }
  return total;
}

async function inspect(folder) {
  const features = path.join(folder, 'features');
  const [summary, manifest, data, events] = await Promise.all([
    readJson(path.join(features, 'deep.json')),
    readJson(path.join(features, 'manifest.json')),
    stat(path.join(features, 'features.f32')),
    stat(path.join(features, 'events.json')),
  ]);
  validateDeepAnalysis(summary, manifest, data.size);
  if (!data.isFile() || !events.isFile() || events.size === 0 ||
      (summary.routing.roles.piano?.instrument === 'piano' && !(await hasFile(path.join(features, 'piano_notes.json'))))) {
    throw new Error('Analysis files are incomplete');
  }
  return summary;
}

export class AnalysisCache {
  constructor({ dataDir, workRoot, stemStores }) {
    Object.assign(this, { root: path.join(dataDir, 'features'), workRoot, stemStores });
  }

  dir(source, id) {
    return path.join(this.root, cacheKey(source, id));
  }

  webDir(source, id) {
    const local = this.dir(source, id);
    return Object.hasOwn(this.stemStores, source) ? path.join(this.stemStores[source], id, 'web') : path.join(local, 'web');
  }

  async ready(source, id) {
    // Missing, incomplete and newer formats can all be analysed again.
    return inspect(this.dir(source, id)).catch(() => null);
  }

  async list() {
    const out = [];
    for (const key of await entries(this.root)) {
      const i = key.indexOf('-');
      if (i < 1) continue;
      const source = key.slice(0, i);
      const id = key.slice(i + 1);
      if (!component.test(id) || !component.test(source)) continue;
      const summary = await this.ready(source, id);
      if (!summary) continue;
      const info = await stat(path.join(this.dir(source, id), 'features', 'deep.json')).catch(() => null);
      if (!info) continue;
      const stems = await hasFile(path.join(this.webDir(source, id), 'audio.json'));
      out.push({ source, id, at: info.mtimeMs, tier: summary.tier ?? null, summary: summary.routing.summary ?? null, stems });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  async publish(source, id, song, keepStems) {
    const summary = await inspect(song);
    const dest = this.dir(source, id);
    const web = this.webDir(source, id);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await cp(path.join(song, 'features'), path.join(dest, 'features'), { recursive: true });
    if (Object.hasOwn(this.stemStores, source)) {
      await rm(path.dirname(web), { recursive: true, force: true });
    }
    if (keepStems) await cp(path.join(song, 'web'), web, { recursive: true });
    return summary;
  }

  async updateSummary(source, id, patch, summary = null) {
    const file = path.join(this.dir(source, id), 'features', 'deep.json');
    const updated = { ...(summary ?? await readJson(file)), ...patch };
    await writeFile(file, JSON.stringify(updated, null, 1));
    return updated;
  }

  async info() {
    const songs = (await entries(this.root)).length;
    const stores = {};
    for (const [source, dir] of Object.entries(this.stemStores)) {
      stores[source] = { bytes: await dirSize(dir), songs: (await entries(dir)).length };
    }
    return { bytes: (await dirSize(this.root)) + (await dirSize(this.workRoot)), songs, stores };
  }

  async clearStore(source) {
    if (!Object.hasOwn(this.stemStores, source)) throw new Error(`no stem store for ${source}`);
    await rm(this.stemStores[source], { recursive: true, force: true });
  }

  async clear() {
    await rm(this.root, { recursive: true, force: true });
    await rm(this.workRoot, { recursive: true, force: true });
  }

  async file(source, id, rel) {
    if (typeof rel !== 'string' || !/^(features\/(manifest\.json|features\.f32|events\.json|piano_notes\.json|deep\.json)|web\/(audio\.json|(?:[a-z]+|vocals2)\.m4a))$/.test(rel)) {
      throw new Error(`not a deep-layer file: ${rel}`);
    }
    if (rel.startsWith('web/')) return readFile(path.join(this.webDir(source, id), rel.slice(4)));
    return readFile(path.join(this.dir(source, id), rel));
  }
}
