// What the player remembers between runs (desktop app: the main process's settings; a browser: its local
// storage): the queue, the current song and where in it, the volume, the mode. Opened again, the song
// waits paused there. fromSaved() takes only what makes sense (a damaged or old file gives the defaults).

import { MODES, empty } from './queue.js';

const SONG_FIELDS = ['key', 'title', 'artist', 'album', 'cover', 'colors', 'duration', 'source'];

const song = (x) => Object.fromEntries(SONG_FIELDS.filter((f) => x?.[f] !== undefined).map((f) => [f, x[f]]));

export function toSaved({ queue, current, position, volume, muted }) {
  return {
    v: 1,
    queue: { items: queue.items.map(song), index: queue.index, mode: queue.mode, order: queue.order, pos: queue.pos },
    current,
    position: Math.max(0, Number(position) || 0),
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1,
    muted: !!muted,
  };
}

export function fromSaved(d) {
  const out = { queue: empty(), current: null, position: 0, volume: 0.8, muted: false };
  if (!d || d.v !== 1) return out;
  const q = d.queue ?? {};
  const items = Array.isArray(q.items) ? q.items.filter((x) => typeof x?.key === 'string').map(song) : [];
  const keys = new Set(items.map((x) => x.key));
  const mode = MODES.includes(q.mode) ? q.mode : 'loop';
  const index = Number.isInteger(q.index) && q.index >= 0 && q.index < items.length ? q.index : items.length ? 0 : -1;
  const order = mode === 'shuffle' && Array.isArray(q.order) && q.order.length === items.length && q.order.every((k) => keys.has(k)) ? [...q.order] : [];
  const pos = order.length && Number.isInteger(q.pos) && q.pos >= 0 && q.pos < order.length ? q.pos : -1;
  out.queue = { ...empty(), items, index, mode, order, pos };
  out.current = typeof d.current === 'string' ? d.current : null;
  out.position = Number.isFinite(d.position) && d.position >= 0 ? d.position : 0;
  out.volume = Number.isFinite(d.volume) ? Math.min(1, Math.max(0, d.volume)) : 0.8;
  out.muted = !!d.muted;
  return out;
}
