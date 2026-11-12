// App settings in <userData>/settings.json. Secrets (the user's MVSEP key) are encrypted with Electron's
// safeStorage (the system keychain) and only ever decrypted here, in the main process; the page learns
// only whether a key is saved. Without keychain encryption no key is stored.

import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// keepNeteaseStems: course-project phase only (2026-11-11, student): NetEase stems kept in their own store
const DEFAULTS = { deep: { tier: 'lite', keepStems: true, keepNeteaseStems: true, consented: false }, secrets: {} };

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
      this.data = { deep: { ...DEFAULTS.deep, ...d.deep }, secrets: { ...d.secrets } };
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

  async setDeep({ tier, keepStems, keepNeteaseStems, consented }) {
    const d = await this.load();
    if (tier === 'lite' || tier === 'hq') d.deep.tier = tier;
    if (typeof keepStems === 'boolean') d.deep.keepStems = keepStems;
    if (typeof keepNeteaseStems === 'boolean') d.deep.keepNeteaseStems = keepNeteaseStems;
    if (consented === true) d.deep.consented = true;
    await this.save();
    return this.public();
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
