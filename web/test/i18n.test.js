// The interface's two languages (src/i18n.js, src/i18n/zh.js): every text the code shows through t() has its
// Chinese, with the same {placeholders}; the switch; the main process's messages.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { getLang, setLang, t, tMessage } from '../src/i18n.js';
import { ZH } from '../src/i18n/zh.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? (f === 'i18n' ? [] : files(p)) : p.endsWith('.js') && !p.endsWith('i18n.js') ? [p] : [];
});
const read = (f) => readFileSync(f, 'utf8');
const unquote = (s) => s.replace(/\\'/g, "'").replace(/\\"/g, '"');

// t('…') written out in the code
function literalKeys() {
  const keys = new Set();
  for (const f of files(SRC)) for (const m of read(f).matchAll(/\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)) keys.add(unquote(m[2]));
  return keys;
}
// texts that reach t() through a table or an argument: their string values in the code
function indirectKeys() {
  const keys = new Set();
  const grab = (text) => {
    for (const m of text.matchAll(/'((?:\\'|[^'])*)'/g)) keys.add(unquote(m[1]));
  };
  const tables = { 'ui/DeepPanel.js': ['STAGES', 'PART', 'INSTALL', 'DEVICE'], 'ui/PlayerBar.js': ['MODE_LABEL'], 'ui/Library.js': ['SOURCE', 'ANALYSIS'], 'ui/DeepPrompt.js': ['COST'], 'ui/DeepControls.js': ['LAYERS'], 'garden/tuning.js': ['PIECE_LABEL'] };
  for (const [f, names] of Object.entries(tables)) {
    const s = read(path.join(SRC, f));
    for (const n of names) grab(s.match(new RegExp(`const ${n} = \\{([^}]*)\\}`))[1].replace(/^\s*\w+:/gm, '').replace(/\b\w+: /g, ''));
  }
  const garden = read(path.join(SRC, 'main-garden.js'));
  const tuning = read(path.join(SRC, 'garden/tuning.js'));
  for (const m of (garden + tuning).matchAll(/\blabel: '((?:\\'|[^'])*)'/g)) keys.add(unquote(m[1])); // stem chips, sliders
  for (const m of tuning.matchAll(/\blayer\('\w+', '([^']*)'/g)) keys.add(m[1]); // element sliders
  for (const m of tuning.matchAll(/\bsection: '([^']*)'/g)) keys.add(m[1]);
  grab(read(path.join(SRC, 'ui/PlayerBar.js')).match(/const LABELS = \{([\s\S]*?)\};/)[1].replace(/'\s*\(.*?\)'|' \(\{mod\}.\)'|' \(L\)'/g, ''));
  keys.add(read(path.join(SRC, 'ui/DeepPanel.js')).match(/const NOTICE =\n([\s\S]*?);\n/)[1].split('\n').map((l) => unquote(l.trim().replace(/^'|' \+$|'$/g, ''))).join(''));
  // the Colours panel's items and messages (colours.js)
  const colours = read(path.join(SRC, 'colours.js'));
  for (const m of colours.matchAll(/\blabel: '([^']*)'/g)) keys.add(m[1]);
  for (const m of colours.matchAll(/\b(?:kick|snare|toms|hh|ride|crash): '([^']*)'/g)) keys.add(m[1]);
  for (const m of colours.matchAll(/\berror: '([^']*)'/g)) keys.add(m[1]);
  for (const m of colours.matchAll(/\bgroup: '([^']*)'/g)) keys.add(m[1]);
  keys.delete('');
  keys.delete('#888');
  return keys;
}
const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('every text has its Chinese', () => {
  it('the t() texts in the code, and the tables and labels that go through t()', () => {
    const missing = [...literalKeys(), ...indirectKeys()].filter((k) => !/^[#\d]/.test(k) && !(k in ZH));
    expect(missing).toEqual([]);
  });

  it('the same {placeholders} in both', () => {
    const bad = Object.entries(ZH).filter(([en, zh]) => holes(en).join() !== holes(zh).join());
    expect(bad).toEqual([]);
  });
});

describe('switching', () => {
  afterEach(() => setLang('en'));
  it('English by default; Chinese after the switch, placeholders filled; unknown texts as they are', () => {
    expect(getLang()).toBe('en');
    expect(t('{n} songs', { n: 3 })).toBe('3 songs');
    setLang('zh');
    expect(t('{n} songs', { n: 3 })).toBe('3 首');
    expect(t('Play next')).toBe('下一首播放');
    expect(t('Some song title')).toBe('Some song title');
  });

  it('the main process messages: the known ones in Chinese, the details kept', () => {
    const m = 'NetEase refused the request (-460: 检测到您的网络环境存在风险): log in and try again [exhigh: -460]';
    expect(tMessage(m)).toBe(m); // English: unchanged
    setLang('zh');
    expect(tMessage(m)).toBe('网易云拒绝了请求（-460: 检测到您的网络环境存在风险）：请登录后再试 [exhigh: -460]');
    expect(tMessage('This song needs NetEase VIP [fee 1; exhigh: code 404]')).toBe('这首歌需要网易云会员 [fee 1; exhigh: code 404]');
    expect(tMessage('NetEase temporarily blocked playback (-460). Try again in 45 s, or check playback in NetEase.')).toContain('请等待 45 秒后再试');
    expect(tMessage('The NetEase login page returned HTTP 404.')).toContain('网易云登录页返回 HTTP 404');
    expect(tMessage('The NetEase request timed out.')).toBe('网易云请求超时，请稍后再试。');
    expect(tMessage('The NetEase audio download timed out.')).toBe('从网易云下载音频超时，请稍后再试。');
    expect(tMessage('The file was moved or deleted: /a/b.mp3. Import it again.')).toBe('文件已被移动或删除：/a/b.mp3。请重新导入。');
    expect(tMessage('Something new')).toBe('Something new');
  });
});
