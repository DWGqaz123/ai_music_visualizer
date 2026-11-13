// Imported-file library (sources/local.js) on synthetic WAV files in a temporary folder.
import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { LocalLibrary } from '../sources/local.js';

// 16-bit mono PCM WAV: `seconds` of a sine at `hz`
function wav(hz, seconds = 0.5, sr = 8000) {
  const n = Math.round(seconds * sr);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * hz * i) / sr)), 44 + i * 2);
  return b;
}

let dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'soundscape-local-'));
  await writeFile(path.join(dir, 'A tone.wav'), wav(440));
  await writeFile(path.join(dir, 'other.wav'), wav(220));
  await writeFile(path.join(dir, 'notes.txt'), 'not audio');
});
after(() => rm(dir, { recursive: true, force: true }));

test('imports audio files, skips others, titles from the file name when there are no tags', async () => {
  const lib = new LocalLibrary(path.join(dir, 'data1'));
  const { added, skipped } = await lib.import([path.join(dir, 'A tone.wav'), path.join(dir, 'notes.txt'), path.join(dir, 'missing.mp3')]);
  assert.equal(added.length, 1);
  assert.equal(added[0].title, 'A tone');
  assert.equal(added[0].format, 'wav');
  assert.ok(Math.abs(added[0].duration - 0.5) < 0.01);
  assert.equal(added[0].id.length, 16);
  assert.ok(!('path' in added[0]), 'the page never sees file paths');
  assert.deepEqual(skipped.map((s) => path.basename(s.path)), ['notes.txt', 'missing.mp3']);
  assert.match(skipped[0].reason, /Not a supported audio file/);
});

test('the id is the content hash: same file renamed is the same song, different audio is not', async () => {
  const lib = new LocalLibrary(path.join(dir, 'data2'));
  const a = (await lib.import([path.join(dir, 'A tone.wav')])).added[0];
  const b = (await lib.import([path.join(dir, 'other.wav')])).added[0];
  assert.notEqual(a.id, b.id);
  await rename(path.join(dir, 'A tone.wav'), path.join(dir, 'renamed.wav'));
  const again = (await lib.import([path.join(dir, 'renamed.wav')])).added[0];
  assert.equal(again.id, a.id);
  assert.equal((await lib.list()).length, 2);
  // the stored path follows the file: audio still reads
  const { data, mime } = await lib.audio(a.id);
  assert.equal(mime, 'audio/wav');
  assert.equal(data.subarray(0, 4).toString(), 'RIFF');
  await rename(path.join(dir, 'renamed.wav'), path.join(dir, 'A tone.wav'));
});

test('persists, searches, and reports a file that was moved away', async () => {
  const data = path.join(dir, 'data3');
  const lib = new LocalLibrary(data);
  const { added } = await lib.import([path.join(dir, 'other.wav')]);
  const reopened = new LocalLibrary(data);
  assert.equal((await reopened.list()).length, 1);
  assert.equal((await reopened.list({ query: 'OTH' })).length, 1);
  assert.equal((await reopened.list({ query: 'zzz' })).length, 0);
  assert.equal((await reopened.songDetail(added[0].id)).title, 'other');
  await rename(path.join(dir, 'other.wav'), path.join(dir, 'gone.bin'));
  await assert.rejects(reopened.audio(added[0].id), /moved or deleted/);
  await rename(path.join(dir, 'gone.bin'), path.join(dir, 'other.wav'));
  await assert.rejects(reopened.songDetail('0000000000000000'), /No imported song/);
});

test('lyrics: an .lrc of the same name next to the file (UTF-8 or GBK), else none', async () => {
  const lib = new LocalLibrary(path.join(dir, 'data-lyrics'));
  await writeFile(path.join(dir, 'Sung.wav'), wav(330, 6));
  await writeFile(path.join(dir, 'Gbk song.wav'), wav(300, 6));
  await writeFile(path.join(dir, 'Silent.wav'), wav(200, 1));
  // made-up lyrics; the GBK file written as GBK bytes for 月光 (D4 C2 B9 E2)
  await writeFile(path.join(dir, 'Sung.lrc'), '\uFEFF[00:01.00]星星在闪\n[00:03.00]Walking slow\n');
  await writeFile(path.join(dir, 'Gbk song.lrc'), Buffer.concat([Buffer.from('[00:02.00]'), Buffer.from([0xd4, 0xc2, 0xb9, 0xe2])]));
  const { added } = await lib.import(['Sung.wav', 'Gbk song.wav', 'Silent.wav'].map((f) => path.join(dir, f)));
  const [sung, gbk, silent] = added;
  const a = await lib.lyrics(sung.id);
  assert.equal(a.timing, 'line');
  assert.deepEqual(a.lines.map((l) => [l.start, l.end, l.text]), [[1, 3, '星星在闪'], [3, 6, 'Walking slow']]); // the song's end
  assert.equal((await lib.lyrics(gbk.id)).lines[0].text, '月光');
  assert.equal(await lib.lyrics(silent.id), null);
  assert.equal(await lib.lyrics('unknown'), null);
});
