// App settings in <userData>/settings.json (the deep layer's, the Colours panel's changes, and the player's
// state: queue, song, position, volume, mode, as the page saves it; web/src/player/persist.js checks it when read back). Secrets (the user's MVSEP key) are encrypted with Electron's
// safeStorage (the system keychain) and only ever decrypted here, in the main process; the page learns
// only whether a key is saved. Without keychain encryption no key is stored.

import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COLOURS, forgetSong } from '../../web/src/colours.js';

// keepNeteaseStems: course-project phase only (2026-11-11, student): NetEase stems kept in their own store
const PLAYER_MAX = 5_000_000; // (a long NetEase playlist as the queue: a few hundred bytes a song)
const DEFAULTS = { deep: { tier: 'lite', keepStems: true, keepNeteaseStems: true, consented: false, orchestral: false }, secrets: {} };

// only known items with a #rrggbb colour (web/src/colours.js), per layer
function cleanColours(store) {
  const layer = (x) => Object.fromEntries(COLOURS.filter((c) => typeof x?.[c.id] === 'string' && /^#[0-9a-f]{6}$/i.test(x[c.id])).map((c) => [c.id, x[c.id].toLowerCase()]));
  const songs = {};
  for (const [k, v] of Object.entries(store?.songs ?? {})) {
    const l = layer(v);
    if (typeof k === 'string' && k.length < 300 && Object.keys(l).length) songs[k] = l;
  }
  return { global: layer(store?.global), songs };
}

export class Settings {
  // safe: { isEncryptionAvailable(), encryptString(s) -> Buffer, decryptString(Buffer) -> s }
  constructor(dataDir, safe) {
    this.file = path.join(dataDir, 'settings.json');
    this.safe = safe;
    this.data = null;
  }

  async load() {
    if (this.data) return this.data;
    try {
      const d = JSON.parse(await readFile(this.file, 'utf8'));
      this.data = { deep: { ...DEFAULTS.deep, ...d.deep }, secrets: { ...d.secrets }, ...(d.player ? { player: d.player } : {}), ...(d.colours ? { colours: cleanColours(d.colours) } : {}) };
    } catch {
      this.data = structuredClone(DEFAULTS);
    }
    return this.data;
  }

  async save() {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 1));
    await rename(tmp, this.file);
  }

  // what the page may see
  async public() {
    const d = await this.load();
    return { ...d.deep, hasKey: !!d.secrets.mvsep, encryption: this.safe.isEncryptionAvailable() };
  }

  async setDeep({ tier, keepStems, keepNeteaseStems, consented, orchestral }) {
    const d = await this.load();
    if (tier === 'lite' || tier === 'hq') d.deep.tier = tier;
    if (typeof keepStems === 'boolean') d.deep.keepStems = keepStems;
    if (typeof keepNeteaseStems === 'boolean') d.deep.keepNeteaseStems = keepNeteaseStems;
    if (typeof orchestral === 'boolean') d.deep.orchestral = orchestral;
    if (consented === true) d.deep.consented = true;
    await this.save();
    return this.public();
  }

  // the player's state as the page saves it (it checks it when read back; here only a size limit)
  async player() {
    return (await this.load()).player ?? null;
  }

  async setPlayer(state) {
    if (JSON.stringify(state).length > PLAYER_MAX) throw new Error('Player state is too large');
    const d = await this.load();
    d.player = state;
    await this.save();
  }

  // the Colours panel's changes: { global: { id: '#rrggbb' }, songs: { <song key>: { id: '#rrggbb' } } }
  async colours() {
    return (await this.load()).colours ?? { global: {}, songs: {} };
  }

  async setColours(store) {
    const d = await this.load();
    d.colours = cleanColours(store);
    await this.save();
    return d.colours;
  }

  // a song gone (an imported file removed): its colours with it
  async forgetSongColours(key) {
    const d = await this.load();
    if (!d.colours?.songs?.[key]) return;
    d.colours = forgetSong(d.colours, key);
    await this.save();
  }

  async setKey(key) {
    if (!this.safe.isEncryptionAvailable()) throw new Error('This system has no keychain encryption, so the key cannot be stored safely.');
    const d = await this.load();
    d.secrets.mvsep = this.safe.encryptString(key).toString('base64');
    await this.save();
  }

  async clearKey() {
    const d = await this.load();
    delete d.secrets.mvsep;
    await this.save();
  }

  async key() {
    const d = await this.load();
    return d.secrets.mvsep ? this.safe.decryptString(Buffer.from(d.secrets.mvsep, 'base64')) : null;
  }
}
