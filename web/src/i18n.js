// The interface's language: English (the default) or Chinese, switched from the player (and remembered in this
// browser). t('English text', { name: value }) gives the text in the current language: the English text is
// its own key, its Chinese is in i18n/zh.js ({name} placeholders filled in either way). onLang(fn): the
// parts of the page that show text draw themselves again on a change.
// Messages from the desktop app's main process (NetEase, imported files) come in English: tMessage() puts
// the known ones into Chinese, keeping their details.
// Song titles, artists, playlist names and lyrics stay as their source gives them (NetEase has no other
// language for them; in Chinese, a foreign song also shows NetEase's own Chinese title, songList.js).

import { MESSAGES, ZH } from './i18n/zh.js';

const STORE = 'soundscape-lang';
export const LANGS = ['en', 'zh'];

function load() {
  try {
    const l = localStorage.getItem(STORE);
    return LANGS.includes(l) ? l : 'en';
  } catch {
    return 'en';
  }
}

let lang = load();
const listeners = new Set();
if (typeof document !== 'undefined') document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';

export const getLang = () => lang;

export function t(en, vars = null) {
  const s = lang === 'zh' ? ZH[en] ?? en : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s;
}

export function setLang(l) {
  if (!LANGS.includes(l) || l === lang) return;
  lang = l;
  try {
    localStorage.setItem(STORE, l);
  } catch {
    // storage blocked: not remembered
  }
  if (typeof document !== 'undefined') document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en'; // (not in the tests)
  for (const fn of listeners) fn(l);
}

export const onLang = (fn) => listeners.add(fn);

export function tMessage(msg) {
  if (lang !== 'zh') return msg;
  return MESSAGES.reduce((m, [re, zh]) => m.replace(re, zh), msg);
}
