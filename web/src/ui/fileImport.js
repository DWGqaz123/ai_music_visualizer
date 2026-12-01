import { tMessage } from '../i18n.js';
import { toast } from './Toast.js';

const reportError = (err) => toast(tMessage(String(err.message).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')));

export const pickAudio = (library) => library.pick().catch(reportError);

// File menu, file picker and drag and drop all report through the same library event.
export function watchAudioImports(library, onAdded) {
  const unsubscribe = library.onChanged(({ added, skipped }) => {
    if (skipped.length) toast(skipped.map((x) => `${x.path.split(/[\\/]/).pop()}: ${tMessage(x.reason)}`).join('\n'), 8000);
    if (added.length) onAdded(added);
  });
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let depth = 0;
  const dropping = (on) => document.body.classList.toggle('dropping', on);
  window.addEventListener('dragenter', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    depth++;
    dropping(true);
  }, options);
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) dropping(false);
  }, options);
  window.addEventListener('dragover', (e) => e.preventDefault(), options);
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    dropping(false);
    if (e.dataTransfer.files.length) library.importFiles(e.dataTransfer.files).catch(reportError);
  }, options);
  return () => {
    unsubscribe();
    controller.abort();
    dropping(false);
  };
}
