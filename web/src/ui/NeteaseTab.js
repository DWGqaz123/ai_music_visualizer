// The NetEase tab of the song switcher (desktop app): the account (QR login: the code is shown here and
// the user scans it with the NetEase Cloud Music app on their own phone; log out), a search box, and the
// list: search results, or the songs opened here before when nothing is searched. The switcher draws it
// above its song list (html / bind) and asks it for the list (list). The login itself, the cookie and the
// play URLs stay in the main process (desktop/sources/netease/).

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const POLL_MS = 2000;
const QR_TEXT = {
  waiting: 'Scan with the NetEase Cloud Music app on your phone',
  scanned: 'Scanned: confirm the login on your phone',
  expired: 'The code expired',
};

export class NeteaseTab {
  // source: the page's NetEase source (sources/index.js); toast(msg)
  constructor(source, { toast = () => {} } = {}) {
    this.source = source;
    this.toast = toast;
    this.status = null; // { loggedIn, nickname, encryption }
    this.qr = null; // { key, image, state }
    this.query = '';
    this.results = null; // songs of the last search (null: show the recent ones)
    this.busy = false;
    this.switcher = null;
    this.source.account.status().then((s) => {
      this.status = s;
      this.redraw();
    }).catch(() => {});
  }

  // the songs the tab lists
  async list() {
    return this.results ?? this.source.list();
  }

  redraw() {
    if (this.switcher?.tab === 'netease') this.switcher.render();
  }

  html() {
    const s = this.status;
    let account;
    if (this.qr) {
      account = `<div class="ne-qr">
          ${this.qr.image ? `<img src="${esc(this.qr.image)}" alt="NetEase login QR code" width="148" height="148">` : ''}
          <div class="ne-qr-text">${esc(QR_TEXT[this.qr.state] ?? '')}</div>
          <div class="ne-row">${this.qr.state === 'expired' ? '<button class="ne-btn primary" data-ne="login">New code</button>' : ''}<button class="ne-btn" data-ne="cancel">Cancel</button></div>
        </div>`;
    } else if (s?.loggedIn) {
      account = `<div class="ne-row ne-account"><span>NetEase · ${esc(s.nickname ?? 'logged in')}</span><button class="ne-btn" data-ne="logout">Log out</button></div>`;
    } else {
      account = `<div class="ne-row ne-account"><span>Not logged in: only free songs play</span><button class="ne-btn primary" data-ne="login" ${s && !s.encryption ? 'disabled' : ''}>Log in</button></div>`;
    }
    const label = this.results ? `Results for “${esc(this.query)}” · ${this.results.length}` : 'Opened here';
    return `<div class="ne-head">
        ${account}
        <form class="ne-search"><input class="ne-query" type="search" placeholder="Search NetEase" value="${esc(this.query)}" autocomplete="off"><button class="ne-btn" type="submit" ${this.busy ? 'disabled' : ''}>${this.busy ? '…' : 'Search'}</button></form>
        <div class="sw-hint">${label}</div>
      </div>`;
  }

  // after the switcher put html() in: wire it up (root: the switcher's menu)
  bind(root, switcher) {
    this.switcher = switcher;
    const form = root.querySelector('.ne-search');
    const input = root.querySelector('.ne-query');
    for (const el of root.querySelectorAll('.ne-head')) el.addEventListener('click', (e) => e.stopPropagation());
    input?.addEventListener('input', () => (this.query = input.value));
    input?.addEventListener('keydown', (e) => e.stopPropagation()); // typing is not a garden shortcut
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.search(input.value);
    });
    for (const b of root.querySelectorAll('[data-ne]')) b.addEventListener('click', () => this.act(b.dataset.ne));
  }

  async search(q) {
    this.query = q.trim();
    if (!this.query) {
      this.results = null;
    } else {
      this.busy = true;
      this.redraw();
      try {
        this.results = await this.source.list({ query: this.query });
      } catch (err) {
        this.toast(`NetEase search failed: ${clean(err)}`);
      }
      this.busy = false;
    }
    await this.switcher?.refreshSource('netease');
    this.switcher?.root.querySelector('.ne-query')?.focus();
  }

  async act(what) {
    try {
      if (what === 'login') {
        this.stopPolling();
        this.qr = { ...(await this.source.account.qrStart()), state: 'waiting' };
        this.redraw();
        this.poll();
      } else if (what === 'cancel') {
        this.stopPolling();
        this.qr = null;
        this.redraw();
      } else if (what === 'logout') {
        this.status = await this.source.account.logout();
        this.redraw();
        this.toast('Logged out of NetEase');
      }
    } catch (err) {
      this.toast(clean(err));
    }
  }

  poll() {
    this.timer = setTimeout(async () => {
      if (!this.qr) return;
      try {
        const r = await this.source.account.qrCheck(this.qr.key);
        if (!this.qr) return;
        if (r.state === 'ok') {
          this.qr = null;
          this.status = r;
          this.toast(`Logged in to NetEase${r.nickname ? ` as ${r.nickname}` : ''}`);
        } else this.qr.state = r.state;
        this.redraw();
        if (this.qr && r.state !== 'expired') this.poll();
      } catch (err) {
        this.toast(clean(err));
        this.qr = null;
        this.redraw();
      }
    }, POLL_MS);
  }

  stopPolling() {
    clearTimeout(this.timer);
  }
}

const clean = (err) => String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
