import { getLang, setLang, t, tMessage } from '../i18n.js';
import { pickAudio, watchAudioImports } from './fileImport.js';
import { NeteaseView } from './NeteaseView.js';
import { toast } from './Toast.js';

// The guide hands a successfully loaded song to the normal player, along with its list.
export function chooseFirstSong({ desktop, localSource, neteaseSource, loadSong }) {
  return new Promise((resolve) => {
    const root = document.createElement('main');
    root.className = 'first-run';
    root.setAttribute('aria-labelledby', 'first-run-title');
    root.innerHTML = `<div class="first-run-content">
      <header class="first-run-header">
        <h1 id="first-run-title">Soundscape</h1>
        <button type="button" class="first-run-subtle" data-start="lang"></button>
      </header>
      <div class="first-run-body">
        <section class="first-run-choices"></section>
        <section class="first-run-netease" hidden>
          <button type="button" class="first-run-subtle" data-start="back"></button>
          <div class="first-run-account"></div>
        </section>
      </div>
      <p class="first-run-status" role="status"></p>
    </div>`;

    const choices = root.querySelector('.first-run-choices');
    const panel = root.querySelector('.first-run-netease');
    const account = root.querySelector('.first-run-account');
    const body = root.querySelector('.first-run-body');
    const status = root.querySelector('.first-run-status');
    const back = root.querySelector('[data-start="back"]');
    const lang = root.querySelector('[data-start="lang"]');
    let openingAccount = false;
    let loading = false;

    function drawAccount() {
      account.innerHTML = view.html(null);
      view.bind(account);
    }
    const view = new NeteaseView(neteaseSource, { toast, redraw: drawAccount, remember: (songs) => songs });

    function drawLabels() {
      lang.textContent = getLang() === 'zh' ? 'English' : '中文';
      back.textContent = `‹ ${t('Back')}`;
      choices.innerHTML = `<h2>${t('Choose your first song')}</h2>
        <div class="first-run-options">
          <div class="first-run-option">
            <h3>${t('Play your own music')}</h3>
            <p>${t('Choose an audio file or drop it here. MP3, M4A, FLAC and WAV are supported.')}</p>
            <button type="button" class="first-run-action first-run-primary" data-start="import">${t('Import audio files…')}</button>
          </div>
          <div class="first-run-option">
            <h3>${t('NetEase')}</h3>
            <p>${t('Scan the QR code in the NetEase window, then choose a song from your playlists or search.')}</p>
            <button type="button" class="first-run-action" data-start="netease">${t('Log in to NetEase')}</button>
          </div>
        </div>`;
      if (!panel.hidden && !openingAccount) drawAccount();
    }

    async function openAccount() {
      choices.hidden = true;
      panel.hidden = false;
      back.focus();
      if (openingAccount || view.loggingIn) return;
      openingAccount = true;
      account.textContent = t('Loading…');
      await view.refresh();
      openingAccount = false;
      if (panel.hidden || !root.isConnected) return;
      if (!view.status?.loggedIn && view.status?.encryption !== false) await view.act('login');
      else drawAccount();
    }

    async function openSong(key, list, context = null) {
      if (loading) return;
      loading = true;
      body.inert = true;
      status.textContent = t('Opening your song…');
      try {
        const song = await loadSong(key);
        stopWatching();
        root.remove();
        resolve({ song, list, context });
      } catch (err) {
        loading = false;
        body.inert = false;
        status.textContent = t('Could not open that song: {why}', { why: tMessage(err.message) });
      }
    }

    root.addEventListener('click', (e) => {
      const action = e.target.closest('[data-start]')?.dataset.start;
      if (action === 'import') pickAudio(desktop.library);
      else if (action === 'netease') openAccount();
      else if (action === 'back') {
        panel.hidden = true;
        choices.hidden = false;
        choices.querySelector('[data-start="netease"]').focus();
      } else if (action === 'lang') {
        setLang(getLang() === 'zh' ? 'en' : 'zh');
        desktop.app.setLang(getLang());
        drawLabels();
        if (loading) status.textContent = t('Opening your song…');
      }
      const item = e.target.closest('.first-run-account .sw-item');
      if (item) {
        const list = view.list;
        openSong(item.dataset.key, list.songs, { mode: 'netease', label: list.title, list: { ...list } });
      }
    });

    const stopWatching = watchAudioImports(desktop.library, (added) => {
      const list = added.map(localSource.withMeta);
      openSong(list[0].key, list);
    });
    drawLabels();
    document.body.appendChild(root);
  });
}
