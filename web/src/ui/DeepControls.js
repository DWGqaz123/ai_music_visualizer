import { t, tMessage } from '../i18n.js';
import { parseKey, songKey } from '../sources/index.js';
import { DeepPanel, stageText } from './DeepPanel.js';
import { DeepPrompt } from './DeepPrompt.js';
import { closeNotice, notice } from './Notice.js';

const LAYERS = { curated: 'Curated analysis', deep: 'Deep analysis in use', instant: 'Instant layer', live: 'Listening (instant layer starting)' };
const remoteMessage = (err) => tMessage(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));

export function createDeepControls(app, { desktop, current, bar, find, library, useDeep, toast }) {
  const info = () => {
    const { id: key, analysis } = current();
    return { ...parseKey(key), key, title: find(key)?.title ?? '', analysis };
  };
  let progress = null;
  let shownSong = null;
  let statusRequest = 0;
  let promptRequest = 0;

  const panel = desktop ? new DeepPanel(app, desktop, { song: info, toast, onLocal: sync }) : null;
  const prompt = desktop ? new DeepPrompt(app.ownerDocument.body, {
    analyse: () => {
      const { source, id } = info();
      desktop.deep.analyse(source, id).catch((err) => toast(remoteMessage(err)));
    },
    cancel: () => {
      const { source, id } = info();
      desktop.deep.cancel(source, id).catch((err) => toast(remoteMessage(err)));
    },
    setUp: () => panel.show(true),
  }) : null;

  function sync() {
    const song = current();
    const analysing = !!desktop && parseKey(song.id).source !== 'curated';
    const running = progress && !['done', 'error', 'cancelled'].includes(progress.state);
    const deep = song.analysis === 'deep';
    const layer = t(LAYERS[song.analysis] ?? '');
    if (running) bar.setDeep('running', t('Deep analysis running: {stage}', { stage: stageText(progress) }));
    else if (progress?.state === 'done' && !deep) bar.setDeep('pending', t('Deep analysis ready: “Switch now” in the note, or open the song again'));
    else if (deep || song.analysis === 'curated') bar.setDeep('ready', layer);
    else if (progress?.state === 'error') bar.setDeep('error', t('Deep analysis failed: {stage}', { stage: stageText(progress) }));
    else bar.setDeep('none', `${layer}${analysing ? ` · ${t('Deep analysis: open the panel to run it')}` : ''}`);

    const request = ++promptRequest;
    if (!prompt) return;
    if (!analysing || deep || progress?.state === 'done') prompt.show(song.id, null, { deep });
    else if (running) prompt.show(song.id, 'running', { stage: stageText(progress) });
    else {
      Promise.all([desktop.deep.settings(), desktop.deep.preview({ minutes: 4 })]).then(
        ([settings, plan]) => {
          if (request === promptRequest && song === current()) prompt.show(song.id, 'offer', { settings, plan });
        },
        (err) => {
          if (request === promptRequest && song === current()) console.warn('Deep analysis offer:', err.message);
        },
      );
    }
  }

  function follow() {
    const song = current();
    if (song !== shownSong) {
      shownSong = song;
      progress = null;
      closeNotice();
      const request = ++statusRequest;
      const { source, id } = parseKey(song.id);
      if (desktop && source !== 'curated') {
        desktop.deep.status(source, id).then(
          (status) => {
            if (song !== current() || request !== statusRequest) return;
            progress = status.progress;
            sync();
          },
          (err) => {
            if (song === current() && request === statusRequest) console.warn('Deep analysis status:', err.message);
          },
        );
      }
    }
    sync();
  }

  desktop?.deep.onProgress((p) => {
    if (p.state === 'done' && library.mode === 'deep' && library.isOpen) library.loadAnalysed();
    const key = songKey(p.source, p.id);
    const title = find(key)?.title ?? p.id;
    const song = current();
    if (song.id !== key) {
      if (p.state === 'done') notice({ title: t('Deep analysis ready'), text: `${title} · ${t('find it under Analysed in the library')}` });
      return;
    }
    ++statusRequest;
    progress = p;
    sync();
    if (p.state === 'done') {
      notice({
        title: t('Deep analysis ready'),
        text: `${title} · ${t('switch the garden to it')}`,
        action: { label: t('Switch now'), run: () => useDeep(song) },
      });
    } else if (p.state === 'error') toast(stageText(p), 8000);
  });

  return {
    follow,
    show: () => panel?.show(),
    refresh: () => panel?.refresh(),
    relabel: () => {
      if (panel && !panel.box.hidden) panel.render();
      sync();
    },
    applied(data) {
      panel?.refresh();
      sync();
      toast(t('Deep analysis in use') + (data.missing?.length ? ` (${t('instant layer for: {stems}', { stems: data.missing.join(', ') })})` : ''));
    },
    sync,
  };
}
