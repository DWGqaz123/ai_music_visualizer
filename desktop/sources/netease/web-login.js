// NetEase login through NetEase's own web page (main process). The user logs in themselves (QR code with
// their phone, or their password) in a separate window showing music.163.com; that window has its own
// persistent storage partition, a sandbox, and may only go to NetEase pages. Once the page has set the
// session cookie (MUSIC_U), all its NetEase cookies are read and handed to the NetEase source, which checks
// and stores them encrypted. NetEase controls whether the session can make playback requests.
// Tests point the window at a mock page (SOUNDSCAPE_NETEASE_LOGIN_URL).

import { BrowserWindow, session } from 'electron';

const URL_ = process.env.SOUNDSCAPE_NETEASE_LOGIN_URL ?? 'https://music.163.com/#/login';
const PARTITION = 'persist:soundscape-netease-login';
const POLL_MS = 1000;
const host = new URL(URL_).hostname;
// NetEase's domains (a test's mock page: its own host)
const DOMAINS = host.endsWith('163.com') ? ['163.com', 'netease.com'] : [host];
const ours = (domain) => {
  const d = String(domain ?? '').replace(/^\./, '').toLowerCase();
  return DOMAINS.some((x) => d === x || d.endsWith(`.${x}`));
};
const allowed = (url) => {
  try {
    return ours(new URL(url).hostname);
  } catch {
    return false;
  }
};

// the NetEase cookies of the login window (all its cookies, filtered here: Electron's own domain filter
// missed the web session's cookies)
async function cookies() {
  const all = await session.fromPartition(PARTITION).cookies.get({});
  const picked = new Map();
  for (const c of all) if (c.name && ours(c.domain)) picked.set(c.name, c.value ?? '');
  return [...picked].map(([k, v]) => `${k}=${v}`).join('; ');
}

// for the terminal: how many NetEase cookies, and whether one is the session (never their values)
const describe = (c) => `${c ? c.split('; ').length : 0} NetEase cookies, session ${loggedIn(c) ? 'yes' : 'no'}`;
const loggedIn = (c) => /(^|;\s*)MUSIC_U=[^;]+/.test(c);

// the cookies of a logged-in NetEase web session: the one already in the partition, or after the user
// logs in in the window (rejects when the window is closed first)
export async function webLogin(parent) {
  const existing = await cookies();
  console.log(`[netease] web login: ${describe(existing)}`);
  if (loggedIn(existing)) return existing;
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      parent: parent ?? undefined,
      width: 940,
      height: 720,
      title: 'NetEase login',
      autoHideMenuBar: true,
      backgroundColor: '#111111',
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    let done = false;
    const complete = (error, cookie) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      if (error) reject(error);
      else {
        console.log('[netease] web login: session found'); // (never the cookie itself)
        resolve(cookie);
      }
      if (!win.isDestroyed()) win.close();
    };
    const timer = setInterval(async () => {
      const c = await cookies().catch(() => '');
      if (loggedIn(c)) complete(null, c);
    }, POLL_MS);
    // closed by the user: logged in all the same if the page got that far
    win.on('closed', async () => {
      clearInterval(timer);
      if (done) return;
      const c = await cookies().catch(() => '');
      if (loggedIn(c)) complete(null, c);
      else {
        console.log(`[netease] web login: window closed without a session (${describe(c)})`);
        complete(new Error('The NetEase login window was closed before logging in'));
      }
    });
    // Electron can display an HTTP error document as a completed navigation.
    win.webContents.on('did-navigate', (_event, _url, status) => {
      if (status > 0) console.info(`[netease] web login: page HTTP ${status}`);
      if (status >= 400) complete(new Error(`The NetEase login page returned HTTP ${status}.`));
    });
    const load = (url) => {
      win.loadURL(url).catch((err) => {
        if (done || win.isDestroyed() || err.code === 'ERR_ABORTED') return;
        const code = /^ERR_[A-Z0-9_]+$/.test(err.code) ? ` (${err.code})` : '';
        complete(new Error(`Could not load the NetEase login page${code}.`));
      });
    };
    // only NetEase pages, in this window
    win.webContents.on('will-navigate', (e, url) => !allowed(url) && e.preventDefault());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) load(url);
      return { action: 'deny' };
    });
    load(URL_);
  });
}

// forget the web session (log out): the next login asks again
export function clearWebLogin() {
  return session.fromPartition(PARTITION).clearStorageData();
}
