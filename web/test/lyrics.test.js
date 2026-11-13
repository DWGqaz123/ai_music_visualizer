// Lyrics parsing (web/src/lyrics/parse.js). All lyrics here are made up for the tests.
import { describe, expect, it } from 'vitest';
import { parseLrc, parseYrc, syllables } from '../src/lyrics/parse.js';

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
