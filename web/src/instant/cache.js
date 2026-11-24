const CAPACITY = 64 * 1024 * 1024;
const MAX_SONGS = 16;

// The byte budget covers retained numeric arrays. The song cap also bounds the
// number of retained timelines containing JavaScript objects.
export class InstantCache {
  constructor(capacity = CAPACITY, maxSongs = MAX_SONGS) {
    this.capacity = capacity;
    this.maxSongs = maxSongs;
    this.entries = new Map();
    this.bytes = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.result;
  }

  store(key, result) {
    const bytes = result.sampler.data.byteLength + result.piano.act.byteLength + result.piano.starts.byteLength;
    this.drop(key);
    if (bytes > this.capacity || this.maxSongs < 1) return;
    while (this.bytes + bytes > this.capacity || this.entries.size >= this.maxSongs) {
      this.drop(this.entries.keys().next().value);
    }
    this.entries.set(key, { result, bytes });
    this.bytes += bytes;
  }

  drop(key) {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }
}
