import { templateScene } from '../scene/templates.js';
import { parseScene } from '../scene/validate.js';

export function draftId(id) {
  return id === 'new' || templateScene(id) ? id : 'new';
}

const storageKey = (id) => `soundscape-workbench:v0:${draftId(id)}`;

export function loadDraft(id) {
  try {
    const text = localStorage.getItem(storageKey(id));
    return text ? parseScene(text) : null;
  } catch {
    return null;
  }
}

export function saveDraft(id, definition) {
  localStorage.setItem(storageKey(id), JSON.stringify(definition));
}

export function downloadScene(definition) {
  const text = JSON.stringify(definition, null, 2);
  parseScene(text);
  const name = definition.meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const href = URL.createObjectURL(new Blob([text + '\n'], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = `${name || 'scene'}.soundscape.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
