// The NetEase mode of the library drawer (desktop app). At the top always: the account (Log in opens
// NetEase's own login page in a window, where the user logs in themselves; log out) and the search box.
// Below, either
//   home   Daily picks, the songs opened here, the account's playlists ("liked" first, then its own,
//          then the collected ones)
//   list   one list of songs: search results, a playlist, the daily picks, the opened ones (with Back)
// The login, the cookie and the play URLs stay in the main process (desktop/sources/netease/).

import { t, tMessage } from '../i18n.js';
import { esc, songRows } from './songList.js';

const clean = (err) => tMessage(String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, ''));

export class NeteaseView {
  // source: the page's NetEase source (sources/index.js); redraw(): draw the drawer again;
  // remember(songs): the drawer keeps them (song pill titles)
  constructor(source, { toast = () => {}, redraw, remember }) {
    Object.assign(this, { source, toast, redraw, remember });
    this.status = null; // { loggedIn, nickname, encryption }
    this.loggingIn = false; // the login window is open
    this.query = '';
    this.playlists = null; // the account's, once loaded
    this.list = null; // { title, songs, back } shown instead of home
    this.busy = false;
  }

  // account and playlists again (start, import, login, logout)
  async refresh() {
    try {
      this.status = await this.source.account.status();
      this.playlists = this.status.loggedIn ? await this.source.playlists() : null;
    } catch (err) {
      this.playlists = null;
      if (this.status?.loggedIn) this.toast(clean(err));
    }
  }

  html(current) {
    return `<div class="ne-head">${this.accountHtml()}
        <form class="ne-search"><input class="ne-query" type="search" placeholder="${t('Search NetEase')}" value="${esc(this.query)}" autocomplete="off"><button class="ne-btn" type="submit" ${this.busy ? 'disabled' : ''}>${this.busy ? '…' : t('Search')}</button></form>
      </div>
      ${this.list ? this.listHtml(current) : this.homeHtml()}`;
  }

  accountHtml() {
    const s = this.status;
    if (this.loggingIn) return `<div class="ne-row ne-account"><span>${t('Log in in the NetEase window (QR code or password)…')}</span></div>`;
    if (s?.loggedIn) return `<div class="ne-row ne-account"><span>${t('NetEase')} · ${esc(s.nickname ?? t('logged in'))}</span><button class="ne-btn" data-ne="relogin">${t('Log in again')}</button><button class="ne-btn" data-ne="logout">${t('Log out')}</button></div>`;
    if (s?.expired) return `<div class="ne-row ne-account"><span>${t('Your NetEase session needs to be renewed')}</span><button class="ne-btn primary" data-ne="relogin" ${s.encryption ? '' : 'disabled'}>${t('Log in again')}</button></div>`;
    return `<div class="ne-row ne-account"><span>${t('Not logged in: only free songs play')}</span><button class="ne-btn primary" data-ne="login" ${s && !s.encryption ? 'disabled' : ''}>${t('Log in')}</button></div>`;
  }

  homeHtml() {
    const row = (attr, name, sub, cover) => `<button class="ne-pl" ${attr}>${cover ? `<img src="${esc(cover)}?param=88y88" alt="" loading="lazy">` : '<span class="ne-pl-art"></span>'}<span class="sw-info"><span class="sw-title">${esc(name)}</span><span class="sw-meta">${esc(sub)}</span></span></button>`;
    const lists = this.playlists ?? [];
    const group = (title, items) => (items.length ? `<div class="lib-section">${title} <span>${items.length}</span></div>${items.map((p) => row(`data-pl="${esc(p.id)}"`, this.listName(p), t('{n} songs', { n: p.count }), p.cover)).join('')}` : '');
    return `${this.status?.loggedIn ? row('data-ne="daily"', t('Daily picks'), t('Recommended for you today'), null) : ''}
      ${row('data-ne="recent"', t('Opened here'), t('Songs you played in this app'), null)}
      ${group(t('My playlists'), lists.filter((p) => p.mine))}
      ${group(t('Collected'), lists.filter((p) => !p.mine))}
      ${this.status?.loggedIn ? '' : `<div class="sw-hint">${t('Log in to see your playlists and daily picks.')}</div>`}`;
  }

  // a playlist's name: the account's "liked" one by its meaning (NetEase names it "<nickname>喜欢的音乐"),
  // the others as their owners named them
  listName(p) {
    return p.liked ? t('Liked songs') : p.name;
  }

  listHtml(current) {
    const { title, songs } = this.list;
    return `<div class="ne-row ne-list-head"><button class="ne-btn" data-ne="back">‹ ${t('Back')}</button><span class="sw-title">${esc(t(title))}</span><span class="sw-meta">${songs ? songs.length : '…'}</span></div>
      ${songs ? (songs.length ? songRows(songs, current, { actions: this.actions }) : `<div class="sw-empty">${t('No songs.')}</div>`) : `<div class="sw-empty">${t('Loading…')}</div>`}`;
  }

  // after the drawer put html() in: wire it up
  bind(body) {
    const form = body.querySelector('.ne-search');
    const input = body.querySelector('.ne-query');
    input?.addEventListener('input', () => (this.query = input.value));
    input?.addEventListener('keydown', (e) => e.stopPropagation()); // typing is not a garden shortcut
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.search(input.value);
    });
    for (const b of body.querySelectorAll('[data-ne]')) b.addEventListener('click', () => this.act(b.dataset.ne));
    for (const b of body.querySelectorAll('[data-pl]')) {
      const p = this.playlists.find((x) => x.id === b.dataset.pl);
      b.addEventListener('click', () => this.show(this.listName(p), () => this.source.playlist(p.id)));
    }
  }

  // a list of songs in place of home, loaded by load()
  async show(title, load) {
    this.list = { title, songs: null };
    this.redraw();
    try {
      const songs = this.remember(await load());
      if (this.list?.title === title) this.list.songs = songs;
    } catch (err) {
      this.toast(clean(err));
      this.list = null;
    }
    this.redraw();
  }

  async search(q) {
    this.query = q.trim();
    if (!this.query) return;
    this.busy = true;
    await this.show(t('Results for “{q}”', { q: this.query }), () => this.source.list({ query: this.query }));
    this.busy = false;
    this.redraw();
  }

  async act(what) {
    try {
      if (what === 'login' || what === 'relogin') {
        if (this.loggingIn) return;
        this.loggingIn = true;
        this.redraw();
        try {
          const r = await this.source.account.login(what === 'relogin');
          this.toast(`${r.nickname ? t('Logged in to NetEase as {name}', { name: r.nickname }) : t('Logged in to NetEase')}${r.warning ? ` · ${tMessage(r.warning)}` : ''}`, r.warning ? 8000 : undefined);
          await this.refresh();
        } finally {
          this.loggingIn = false;
          this.redraw();
        }
      } else if (what === 'logout') {
        this.status = await this.source.account.logout();
        this.playlists = null;
        this.list = null;
        this.redraw();
        this.toast(t('Logged out of NetEase'));
      } else if (what === 'back') {
        this.list = null;
        this.redraw();
      } else if (what === 'daily') await this.show('Daily picks', () => this.source.daily()); // (titles translated when drawn)
      else if (what === 'recent') await this.show('Opened here', () => this.source.list());
    } catch (err) {
      this.toast(clean(err));
    }
  }
}
