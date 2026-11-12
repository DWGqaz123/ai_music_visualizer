// NetEase login through NetEase's own web page (main process). The user logs in themselves (QR code with
// their phone, or their password) in a separate window showing music.163.com; that window has its own
// persistent storage partition, a sandbox, and may only go to NetEase pages. Once the page has set the
// session cookie (MUSIC_U), all its NetEase cookies are read and handed to the NetEase source, which checks
// and stores them encrypted. A cookie set from a real web login is what NetEase's risk control accepts; a
// session made through the API's QR login was refused ("-460 检测到您的网络环境存在风险") on some networks.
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
    const finish = (c) => {
      done = true;
      clearInterval(timer);
      console.log('[netease] web login: session found'); // (never the cookie itself)
      resolve(c);
    };
    const timer = setInterval(async () => {
      const c = await cookies().catch(() => '');
      if (!loggedIn(c) || done) return;
      finish(c);
      win.close();
    }, POLL_MS);
    // closed by the user: logged in all the same if the page got that far
    win.on('closed', async () => {
      clearInterval(timer);
      if (done) return;
      const c = await cookies().catch(() => '');
      if (loggedIn(c)) finish(c);
      else {
        console.log(`[netease] web login: window closed without a session (${describe(c)})`);
        reject(new Error('The NetEase login window was closed before logging in'));
      }
    });
    // only NetEase pages, in this window
    win.webContents.on('will-navigate', (e, url) => !allowed(url) && e.preventDefault());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) win.loadURL(url);
      return { action: 'deny' };
    });
    win.loadURL(URL_);
  });
}

// forget the web session (log out): the next login asks again
export function clearWebLogin() {
  return session.fromPartition(PARTITION).clearStorageData();
}
