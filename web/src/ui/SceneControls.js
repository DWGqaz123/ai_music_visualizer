import { t, tMessage } from '../i18n.js';
import { EVENTS, bindSignals, readSignal } from '../scene/signals.js';
import { parseScene } from '../scene/validate.js';

export function unavailableElements(definition, song) {
  const readers = bindSignals(song.sampler);
  const frame = { readers, vocalPitchRef: song.vocalPitchMedian, beatPosition: () => 0, barPosition: () => 0 };
  const available = (signal) => Number.isFinite(readSignal(signal, frame, 0, NaN));
  return definition.elements.filter((item) => {
    if (item.layer?.hidden) return false;
    if (item.visibility && !available(item.visibility.while)) return true;
    if (item.type === 'event-beams') return !Object.values(item.pieces).some((piece) => Object.hasOwn(song.onsets ?? {}, EVENTS[piece.onsets].key));
    if (item.type === 'string-ring') return !available('guitar.stringMax');
    if (item.part === 'saxophone') return !song.saxophone;
    if (item.part === 'lyrics') return !song.lyrics;
    if (item.part === 'piano') return !song.piano;
    return false;
  }).map((item) => item.layer?.name ?? item.id);
}

function confirmScene(definition, unavailable) {
  const dialog = document.createElement('dialog');
  dialog.className = 'deep-modal-box scene-preview';
  const heading = document.createElement('h2');
  heading.textContent = t('Import Scene');
  dialog.append(heading);
  const { name, author, license, description } = definition.meta;
  for (const line of [name, t('Author: {value}', { value: author || t('Unspecified') }),
    t('License: {value}', { value: license || t('Unspecified') }), description,
    ...(unavailable.length ? [t('Unavailable for this song: {items}', { items: unavailable.join(', ') })] : [])]) {
    if (!line) continue;
    const p = document.createElement('p');
    p.textContent = line;
    dialog.append(p);
  }
  const form = document.createElement('form');
  form.method = 'dialog';
  form.className = 'deep-row';
  for (const [value, label] of [['cancel', t('Cancel')], ['apply', t('Apply Scene')]]) {
    const button = document.createElement('button');
    button.value = value;
    button.textContent = label;
    button.className = value === 'apply' ? 'deep-btn primary' : 'deep-btn';
    if (value === 'cancel') button.autofocus = true;
    form.append(button);
  }
  dialog.append(form);
  document.body.append(dialog);
  return new Promise((done) => {
    dialog.addEventListener('close', () => {
      done(dialog.returnValue === 'apply');
      dialog.remove();
    }, { once: true });
    dialog.showModal();
  });
}

export function sceneCommands(bridge, { selection, currentSong, savePlayback, reload, toast }) {
  let busy = false;
  return async (action) => {
    if (busy) return;
    busy = true;
    try {
      if (action === 'importScene') {
        const text = await bridge.pick();
        if (text === null) return;
        const definition = parseScene(text);
        if (!(await confirmScene(definition, unavailableElements(definition, currentSong())))) return;
        await savePlayback();
        selection.select(definition);
        reload();
      } else if (action === 'exportScene') {
        if (await bridge.save(JSON.stringify(selection.definition))) toast(t('Scene exported'));
      } else if (action === 'restoreScene') {
        await savePlayback();
        selection.restore();
        reload();
      }
    } catch (error) {
      const message = error.message.replace(/^Error invoking remote method 'scene:(?:pick|save)': (?:Error: )?/, '');
      toast(t('Scene file error: {why}', { why: tMessage(message) }));
    } finally {
      busy = false;
    }
  };
}
