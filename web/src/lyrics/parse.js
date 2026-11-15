// Lyrics into one structure (pure; used by the desktop app's main process, which never hands the raw text
// to the page):
//   { lines: [{ start, end, text, words: [{ text, start, end }], backing, translation, section, isBacking? }],
//     timing: 'word' | 'line', heldWords: [[bool per word] per line] }   (seconds)
//   parseYrc(text, { translation })            NetEase's word-timed lyrics: [lineStartMs,durMs](wordStartMs,
//                                              durMs,0)word…; {"t":…,"c":[…]} JSON info lines are skipped
//   parseLrc(text, { duration, translation })  [mm:ss.xx] lines (several tags on one line, [offset:ms]); a line
//                                              ends where the next starts, the last one at the song's end or 5 s
//                                              after it starts, whichever is earlier; its time is shared out
//                                              evenly over its syllables (one per CJK character, one per word
//                                              elsewhere). The same time tag twice: the second is a translation.
//   translation: a translation in LRC (NetEase's tlyric), matched to the lines by time (within 0.1 s; the rest
//   is dropped)
// Both drop the credits at the top (作词 : …, Composer: …: a short role name before a colon), empty lines and
// "pure music" notes. A text with no lines left gives null. Then (finish(), the lyrics upgrade of 2026-11-14,
// DESIGN.md 歌词升级第一批):
//   backing      the part in brackets, () or （）, with its own word times: { text, words } or null; a line all
//                in brackets is a backing line (isBacking: true, its words those in the brackets). Brackets that
//                do not pair up are plain text.
//   section      'chorus' for a run of at least two lines in a row that each come more than once (compared
//                without punctuation, case, spaces and bracketed parts), else null
//   heldWords    a word sung long: at least 2.5 times the song's median word and at least 0.6 s (word-timed
//                lyrics only: a line-timed song's word times are estimates)

export const LYRICS_FORMAT = 3; // the structure's version: a kept copy of another version is not used

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u3040-\\u30ff\\uac00-\\ud7af';
const SYLLABLE = new RegExp(`[${CJK}]|[^\\s${CJK}]+`, 'g');
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const CREDIT = /^\s*[^:：\d[\]]{1,14}\s*[:：]\s*\S/; // a short role name before a colon
const PURE_MUSIC = /^\s*(纯音乐|純音樂|此歌曲为没有填词的纯音乐|instrumental)[，,、\s请請欣賞赏!！。.]*$/i;
const LAST_LINE_SEC = 5;
const OPEN = '(（';
const CLOSE = ')）';
const MATCH_SEC = 0.1; // a translation line this close to a line's start is its translation
export const HELD = { median: 2.5, minSec: 0.6 };

// syllables of a line: CJK characters one each, other runs of text one each; punctuation joins the one before
export function syllables(text) {
  const out = [];
  for (const s of text.match(SYLLABLE) ?? []) {
    if (PUNCT_ONLY.test(s) && out.length) out[out.length - 1] += s;
    else out.push(s);
  }
  return out;
}

// credits and notes at the top, empty and "pure music" lines anywhere
function clean(lines) {
  let i = 0;
  while (i < lines.length && (CREDIT.test(lines[i].text) || !lines[i].text.trim())) i++;
  const kept = lines.slice(i).filter((l) => l.text.trim() && !PURE_MUSIC.test(l.text));
  return kept.length ? kept : null;
}

const isCjk = new RegExp(`[${CJK}]`);
// words back into a line's text: a space between them unless both sides are CJK
export function joinWords(words) {
  return words.reduce((s, w, i) => s + (i && !(isCjk.test(s.slice(-1)) && isCjk.test(w.text[0])) ? ' ' : '') + w.text, '');
}

// brackets in a text pair up
function paired(text) {
  let d = 0;
  for (const c of text) {
    if (OPEN.includes(c)) d++;
    else if (CLOSE.includes(c) && --d < 0) return false;
  }
  return d === 0;
}

// words into the sung part and the bracketed part (each word cut at its brackets, keeping its time;
// punctuation left alone joins the word before it)
export function splitBacking(words) {
  const all = words.map((w) => w.text).join('');
  if (![...OPEN].some((c) => all.includes(c)) || !paired(all)) return { main: words, backing: [] };
  const main = [];
  const backing = [];
  const push = (list, w, text) => {
    const x = text.trim();
    if (!x) return;
    if (PUNCT_ONLY.test(x) && list.length) list[list.length - 1] = { ...list[list.length - 1], text: list[list.length - 1].text + x };
    else if (!PUNCT_ONLY.test(x)) list.push({ ...w, text: x });
  };
  let d = 0;
  for (const w of words) {
    let m = '';
    let b = '';
    for (const c of w.text) {
      if (OPEN.includes(c)) d++;
      else if (CLOSE.includes(c)) d--;
      else if (d > 0) b += c;
      else m += c;
    }
    push(main, w, m);
    push(backing, w, b);
  }
  return { main, backing };
}

// the text a line is compared by for the chorus: no bracketed parts, punctuation, case or spaces
export function chorusKey(text) {
  return text.replace(/[(（][^)）]*[)）]/g, '').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

// [{ start, text }] of an LRC text (offset applied), in order
function lrcStamps(src) {
  const offset = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(src)?.[1] ?? 0) / 1000; // + shows lines earlier
  const stamped = [];
  for (const raw of src.split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!tags.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const tag of tags) {
      const frac = tag[3] ? Number(tag[3]) / 10 ** tag[3].length : 0;
      stamped.push({ start: Math.max(0, Number(tag[1]) * 60 + Number(tag[2]) + frac - offset), text: body });
    }
  }
  return stamped.sort((a, b) => a.start - b.start); // (stable: two lines of one time keep their order)
}

// a translation (LRC) onto the lines: the nearest unused translation line within MATCH_SEC of a line's start
function addTranslation(lines, text) {
  if (!text) return;
  const stamps = lrcStamps(String(text)).filter((s) => s.text && s.text !== '//');
  const used = new Set();
  for (const l of lines) {
    let best = -1;
    stamps.forEach((s, i) => {
      if (!used.has(i) && Math.abs(s.start - l.start) <= MATCH_SEC + 1e-9 && (best < 0 || Math.abs(s.start - l.start) < Math.abs(stamps[best].start - l.start))) best = i;
    });
    if (best >= 0) {
      used.add(best);
      l.translation = stamps[best].text;
    }
  }
}

// the lyrics upgrade: backing parts and lines, the chorus, held words (see the top)
function finish(lines, timing, translation) {
  const out = lines.map((l) => {
    const { main, backing } = splitBacking(l.words);
    const base = { start: l.start, end: l.end, translation: l.translation ?? null, section: null };
    if (!main.length) return { ...base, text: joinWords(backing), words: backing, backing: null, isBacking: true };
    return { ...base, text: backing.length ? joinWords(main) : l.text, words: main, backing: backing.length ? { text: joinWords(backing), words: backing } : null };
  });
  addTranslation(out, translation);
  // the chorus: runs of at least two repeated lines in a row (backing lines left out)
  const sung = out.filter((l) => !l.isBacking);
  const count = new Map();
  for (const l of sung) {
    const k = chorusKey(l.text);
    if (k) count.set(k, (count.get(k) ?? 0) + 1);
  }
  const rep = sung.map((l) => (count.get(chorusKey(l.text)) ?? 0) >= 2);
  for (let i = 0; i < sung.length;) {
    let j = i;
    while (j < sung.length && rep[j]) j++;
    if (j - i >= 2) for (let k = i; k < j; k++) sung[k].section = 'chorus';
    i = Math.max(j, i + 1);
  }
  // held words: long against the song's median word
  const durs = sung.flatMap((l) => l.words.map((w) => w.end - w.start)).sort((a, b) => a - b);
  const median = durs.length ? durs[Math.floor(durs.length / 2)] : 0;
  const heldWords = out.map((l) => l.words.map((w) => timing === 'word' && w.end - w.start >= HELD.median * median && w.end - w.start >= HELD.minSec));
  return { lines: out, timing, heldWords };
}

export function parseYrc(text, { translation = null } = {}) {
  const lines = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim());
    if (!m) continue; // JSON info lines and anything else
    const start = Number(m[1]) / 1000;
    const end = start + Number(m[2]) / 1000;
    const words = [];
    // (a word runs to the next time tag: it may hold a bracket, "(ooh")
    for (const w of m[3].matchAll(/\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g)) {
      const t = w[3].trim();
      if (!t) continue;
      const ws = Number(w[1]) / 1000;
      words.push({ text: t, start: ws, end: ws + Number(w[2]) / 1000 });
    }
    if (words.length) lines.push({ start, end, text: words.map((w) => w.text).join(/[a-z]/i.test(m[3]) ? ' ' : ''), words });
  }
  const kept = clean(lines.sort((a, b) => a.start - b.start));
  return kept ? finish(kept, 'word', translation) : null;
}

export function parseLrc(text, { duration = Infinity, translation = null } = {}) {
  // the same time twice: the second line is the first one's translation
  const stamped = [];
  for (const s of lrcStamps(String(text ?? ''))) {
    const prev = stamped[stamped.length - 1];
    if (prev && Math.abs(prev.start - s.start) < 1e-6 && prev.text && s.text) {
      if (!prev.translation && s.text !== prev.text) prev.translation = s.text;
    } else if (prev && Math.abs(prev.start - s.start) < 1e-6 && !prev.text) Object.assign(prev, s);
    else stamped.push({ ...s });
  }
  // a line lasts until the next one starts (an empty line too: it ends the one before)
  const timed = stamped.map((l, i) => ({ ...l, end: i + 1 < stamped.length ? stamped[i + 1].start : Math.min(duration, l.start + LAST_LINE_SEC) }));
  const kept = clean(timed);
  if (!kept) return null;
  const lines = kept.map((l) => {
    const parts = syllables(l.text);
    const step = (l.end - l.start) / parts.length;
    return { ...l, words: parts.map((t, i) => ({ text: t, start: l.start + i * step, end: l.start + (i + 1) * step })) };
  });
  return finish(lines, 'line', translation);
}
