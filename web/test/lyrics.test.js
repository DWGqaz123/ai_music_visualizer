// Lyrics parsing (web/src/lyrics/parse.js). All lyrics here are made up for the tests.
import { describe, expect, it } from 'vitest';
import { chorusKey, parseLrc, parseYrc, syllables } from '../src/lyrics/parse.js';

describe('yrc (word-timed)', () => {
  const yrc = [
    '{"t":0,"c":[{"tx":"作词: "},{"tx":"某人"}]}',
    '{"t":1000,"c":[{"tx":"作曲: "},{"tx":"某人"}]}',
    '[12000,1500](12000,500,0)月(12500,400,0)光(12900,600,0)下',
    '[14000,2000](14000,700,0)Hello (14700,1300,0)night',
  ].join('\n');

  it('times every word, skips the JSON info lines', () => {
    const r = parseYrc(yrc);
    expect(r.timing).toBe('word');
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ start: 12, end: 13.5, text: '月光下' });
    expect(r.lines[0].words).toEqual([{ text: '月', start: 12, end: 12.5 }, { text: '光', start: 12.5, end: 12.9 }, { text: '下', start: 12.9, end: 13.5 }]);
    expect(r.lines[1].text).toBe('Hello night');
    expect(r.lines[1].words[1]).toEqual({ text: 'night', start: 14.7, end: 16 });
  });

  it('is null without a lyric line', () => {
    expect(parseYrc('{"t":0,"c":[]}')).toBeNull();
    expect(parseYrc('')).toBeNull();
  });
});

describe('LRC (line-timed)', () => {
  it('reads several tags on a line, offset, and ends a line where the next starts', () => {
    const r = parseLrc('[offset:500]\n[00:10.00][00:30.00]星星在闪\n[00:20.50]Walking slow tonight\n', { duration: 32 });
    expect(r.timing).toBe('line');
    expect(r.lines.map((l) => [l.start, l.end, l.text])).toEqual([
      [9.5, 20, '星星在闪'],
      [20, 29.5, 'Walking slow tonight'],
      [29.5, 32, '星星在闪'], // the last line: the song's end, sooner than 5 s
    ]);
  });

  it('shares a line out: one per CJK character, one per word elsewhere', () => {
    const r = parseLrc('[00:01.00]星星在闪\n[00:05.00]Walking slow tonight\n[00:08.00]\n');
    expect(r.lines[0].words.map((w) => [w.text, w.start, w.end])).toEqual([['星', 1, 2], ['星', 2, 3], ['在', 3, 4], ['闪', 4, 5]]);
    expect(r.lines[1].words.map((w) => w.text)).toEqual(['Walking', 'slow', 'tonight']);
    expect(r.lines[1].words[2].end).toBe(8); // the empty line ends it
    expect(r.lines[0].end).toBe(5);
  });

  it('a last line ends 5 s after it starts when the song goes on', () => {
    const r = parseLrc('[01:00.00]最后一句', { duration: 300 });
    expect(r.lines[0].end).toBe(65);
  });

  it('drops the credits at the top, empty lines and pure-music notes', () => {
    const r = parseLrc('[00:00.00]作词 : 某甲\n[00:00.50]作曲：某乙\n[00:01.00]Composer: Somebody\n[00:01.50]Lyrics by: A\n[00:02.00]\n[00:03.00]第一句歌词\n[00:05.00]纯音乐，请欣赏\n[00:06.00]Second: a line with a colon later on');
    expect(r.lines.map((l) => l.text)).toEqual(['第一句歌词', 'Second: a line with a colon later on']);
    expect(parseLrc('[00:00.00]纯音乐，请欣赏')).toBeNull();
  });

  it('syllables: punctuation joins the one before, mixed scripts split', () => {
    expect(syllables('你好，世界!')).toEqual(['你', '好，', '世', '界!']);
    expect(syllables('我爱 rock and roll')).toEqual(['我', '爱', 'rock', 'and', 'roll']);
  });
});

describe('backing parts (brackets)', () => {
  it('in a line: taken out with their own word times, half- and full-width', () => {
    const y = parseYrc('[1000,3000](1000,200,0)Stay (1200,500,0)(stay (1700,300,0)with (2000,300,0)me) (2300,500,0)now').lines[0];
    expect(y.text).toBe('Stay now');
    expect(y.words.map((w) => w.text)).toEqual(['Stay', 'now']);
    expect(y.backing.text).toBe('stay with me');
    expect(y.backing.words.map((w) => [w.text, w.start, w.end])).toEqual([['stay', 1.2, 1.7], ['with', 1.7, 2], ['me', 2, 2.3]]);
    const l = parseLrc('[00:01.00]我爱你（啊啊）\n[00:05.00]end').lines[0];
    expect(l.text).toBe('我爱你');
    expect(l.backing.text).toBe('啊啊');
    expect(l.backing.words.map((w) => w.text)).toEqual(['啊', '啊']); // (their share of the line's time)
    expect(l.backing.words[1].end).toBe(5);
  });

  it('a line all in brackets is a backing line; brackets that do not pair up are text', () => {
    const r = parseLrc('[00:01.00]Hold on\n[00:03.00](ooh yeah)\n[00:05.00]Walk (on\n[00:07.00]end');
    expect(r.lines[1]).toMatchObject({ isBacking: true, text: 'ooh yeah', backing: null });
    expect(r.lines[1].words.map((w) => w.text)).toEqual(['ooh', 'yeah']);
    expect(r.lines[2]).toMatchObject({ text: 'Walk (on', backing: null });
    expect(r.lines[0].isBacking).toBeUndefined();
  });
});

describe('translations', () => {
  it("NetEase's: matched by time within 0.1 s, the rest dropped", () => {
    const r = parseYrc('[1000,1000](1000,1000,0)Moon\n[3000,1000](3000,1000,0)Sun\n[5000,1000](5000,1000,0)Star', { translation: '[00:01.08]月亮\n[00:03.20]太阳\n[00:04.95]星星\n[00:09.00]多余' });
    expect(r.lines.map((l) => l.translation)).toEqual(['月亮', null, '星星']);
    const l = parseLrc('[00:02.00]Low and slow\n[00:04.00]Second', { translation: '[00:02.00]低而慢\n[00:04.00]//' });
    expect(l.lines.map((x) => x.translation)).toEqual(['低而慢', null]); // ("//": NetEase's empty line)
  });

  it('an imported .lrc: the same time tag twice, the second line is the translation', () => {
    const r = parseLrc('[00:01.00]Hello\n[00:01.00]你好\n[00:03.00]Bye\n[00:05.00]end');
    expect(r.lines.map((l) => [l.text, l.translation])).toEqual([['Hello', '你好'], ['Bye', null], ['end', null]]);
    expect(r.lines[0].end).toBe(3); // (the translation takes no time of its own)
  });
});

describe('chorus', () => {
  const lrc = (texts) => parseLrc(texts.map((x, i) => `[00:${String(i * 2).padStart(2, '0')}.00]${x}`).join('\n'), { duration: 60 });
  it('two repeated lines in a row are a chorus, every time they come', () => {
    const r = lrc(['verse one', 'Hold me tight', 'Never let go', 'verse two', 'hold me, TIGHT!', 'never let go (go)', 'bye']);
    expect(r.lines.map((l) => l.section)).toEqual([null, 'chorus', 'chorus', null, 'chorus', 'chorus', null]);
  });

  it('a single repeated line is not', () => {
    const r = lrc(['la la', 'one', 'la la', 'two']);
    expect(r.lines.every((l) => l.section === null)).toBe(true);
  });

  it('compared without punctuation, case, spaces and bracketed parts', () => {
    expect(chorusKey('Hold me, TIGHT! (yeah)')).toBe(chorusKey('hold me tight'));
    expect(chorusKey('抱紧我。')).toBe(chorusKey('抱紧 我'));
  });
});

describe('held words', () => {
  it('word-timed: at least 2.5 × the median and at least 0.6 s', () => {
    const words = (d) => d.map((x, i) => `(${1000 + i * 2000},${x},0)w${i} `).join('');
    const r = parseYrc(`[1000,9000]${words([200, 200, 1000, 400, 200])}`);
    // median 200 ms: 1000 ms is held; 400 ms is not (under 2.5 ×)
    expect(r.heldWords).toEqual([[false, false, true, false, false]]);
    const short = parseYrc(`[1000,9000]${words([100, 100, 300, 100])}`);
    expect(short.heldWords).toEqual([[false, false, false, false]]); // 3 × the median, but under 0.6 s
  });

  it('line-timed lyrics have none', () => {
    const r = parseLrc('[00:01.00]a b c\n[00:02.00]long\n[00:12.00]x');
    expect(r.heldWords.flat().every((x) => x === false)).toBe(true);
  });
});
