// Lyrics into one structure (pure; used by the desktop app's main process, which never hands the raw text
// to the page):
//   { lines: [{ start, end, text, words: [{ text, start, end }] }], timing: 'word' | 'line' }   (seconds)
//   parseYrc(text)                 NetEase's word-timed lyrics: [lineStartMs,durMs](wordStartMs,durMs,0)word…;
//                                  {"t":…,"c":[…]} JSON info lines are skipped
//   parseLrc(text, { duration })   [mm:ss.xx] lines (several tags on one line, [offset:ms]); a line ends where
//                                  the next starts, the last one at the song's end or 5 s after it starts,
//                                  whichever is earlier; its time is shared out evenly over its syllables
//                                  (one per CJK character, one per word elsewhere)
// Both drop the credits at the top (作词 : …, Composer: …: a short role name before a colon), empty lines and
// "pure music" notes. A text with no lines left gives null.

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u3040-\\u30ff\\uac00-\\ud7af';
const SYLLABLE = new RegExp(`[${CJK}]|[^\\s${CJK}]+`, 'g');
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const CREDIT = /^\s*[^:：\d[\]]{1,14}\s*[:：]\s*\S/; // a short role name before a colon
const PURE_MUSIC = /^\s*(纯音乐|純音樂|此歌曲为没有填词的纯音乐|instrumental)[，,、\s请請欣賞赏!！。.]*$/i;
const LAST_LINE_SEC = 5;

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

export function parseYrc(text) {
  const lines = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim());
    if (!m) continue; // JSON info lines and anything else
    const start = Number(m[1]) / 1000;
    const end = start + Number(m[2]) / 1000;
    const words = [];
    for (const w of m[3].matchAll(/\((\d+),(\d+),\d+\)([^(]*)/g)) {
      const t = w[3].trim();
      if (!t) continue;
      const ws = Number(w[1]) / 1000;
      words.push({ text: t, start: ws, end: ws + Number(w[2]) / 1000 });
    }
    if (words.length) lines.push({ start, end, text: words.map((w) => w.text).join(/[a-z]/i.test(m[3]) ? ' ' : ''), words });
  }
  const kept = clean(lines.sort((a, b) => a.start - b.start));
  return kept ? { lines: kept, timing: 'word' } : null;
}

export function parseLrc(text, { duration = Infinity } = {}) {
  const src = String(text ?? '');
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
  stamped.sort((a, b) => a.start - b.start);
  // a line lasts until the next one starts (an empty line too: it ends the one before)
  const timed = stamped.map((l, i) => ({ ...l, end: i + 1 < stamped.length ? stamped[i + 1].start : Math.min(duration, l.start + LAST_LINE_SEC) }));
  const kept = clean(timed);
  if (!kept) return null;
  const lines = kept.map((l) => {
    const parts = syllables(l.text);
    const step = (l.end - l.start) / parts.length;
    return { ...l, words: parts.map((t, i) => ({ text: t, start: l.start + i * step, end: l.start + (i + 1) * step })) };
  });
  return { lines, timing: 'line' };
}
