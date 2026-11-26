import { parseScene } from './validate.js';

const CURRENT = 'soundscape-scene:v0';

export function sceneSelection({ storage, builtIn }) {
  let record;
  try {
    record = JSON.parse(storage.getItem(CURRENT));
  } catch {
    record = null;
  }
  const parse = (text) => {
    try {
      return parseScene(text);
    } catch {
      return null;
    }
  };
  const active = parse(record?.active);
  const previous = parse(record?.previous);
  const definition = active ?? previous ?? builtIn;
  const store = (next, fallback) => storage.setItem(CURRENT, JSON.stringify({
    active: next ? JSON.stringify(next) : null,
    previous: fallback ? JSON.stringify(fallback) : null,
  }));
  return {
    definition,
    select(next) { store(next, active ?? previous); },
    restore() { storage.removeItem(CURRENT); },
    rollback() {
      if (!active && !previous) return false;
      if (active && previous) store(previous, null);
      else storage.removeItem(CURRENT);
      return true;
    },
  };
}

export async function sceneParameters(definition) {
  const params = definition?.params ?? [];
  const values = Object.fromEntries(params.map(({ id, value }) => [id, value]));
  if (!params.length) return { params, values, key: null };
  const bytes = new TextEncoder().encode(JSON.stringify(definition));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const key = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { params, values, key };
}
