// The play queue (pure: every operation returns a new state, so it is easy to test and to save).
//   state = { items: [song], index, mode, order, pos, fails }
//     items   the queue, songs { key, title, artist, … } (a key at most once)
//     index   the current song in items (-1: none)
//     mode    'loop' (list loop: after the last, the first) | 'one' (the song again when it ends) |
//             'shuffle' (a random order in which every song comes once a round)
//     order   shuffle only: keys in the round's order; pos: the current song's place in it. "Previous" goes
//             back along it.
//     fails   songs in a row that could not be played (failed / played)
// Next and previous:
//   next(s, { auto })   auto: the song ended by itself (repeat-one plays it again); else the Next button
//                       (repeat-one moves on, as music players do)
//   previous(s, pos)    more than 3 s into the song: back to its start ({ restart: true }); else the song before
// Edits: fromList (a list chosen in the library: the queue is that list, from that song), playAt, remove,
// move, playNext, add, setMode.

export const MODES = ['loop', 'one', 'shuffle'];
export const RESTART_AFTER = 3; // s
export const MAX_FAILS = 3;

export const empty = () => ({ items: [], index: -1, mode: 'loop', order: [], pos: -1, fails: 0 });

const keyAt = (s, i = s.index) => s.items[i]?.key ?? null;
const indexOf = (s, key) => s.items.findIndex((x) => x.key === key);
export const current = (s) => s.items[s.index] ?? null;

// Fisher-Yates with rng() in [0, 1)
function shuffled(keys, rng) {
  const a = [...keys];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// a new round: the current song first, the others shuffled
function newRound(s, rng) {
  const cur = keyAt(s);
  const rest = s.items.map((x) => x.key).filter((k) => k !== cur);
  return { ...s, order: cur ? [cur, ...shuffled(rest, rng)] : shuffled(rest, rng), pos: cur ? 0 : -1 };
}

// the queue = this list (one copy of each song), starting at `key`
export function fromList(s, songs, key, rng = Math.random) {
  const seen = new Set();
  const items = songs.filter((x) => !seen.has(x.key) && seen.add(x.key));
  const t = { ...s, items, index: items.findIndex((x) => x.key === key), fails: 0 };
  return t.mode === 'shuffle' ? newRound(t, rng) : { ...t, order: [], pos: -1 };
}

export function setMode(s, mode, rng = Math.random) {
  if (!MODES.includes(mode)) return s;
  const t = { ...s, mode };
  return mode === 'shuffle' ? newRound(t, rng) : { ...t, order: [], pos: -1 };
}

export const nextMode = (mode) => MODES[(MODES.indexOf(mode) + 1) % MODES.length];

// the song after the current one: { state, key } (key null: nothing to play)
export function next(s, { auto = false } = {}, rng = Math.random) {
  if (!s.items.length) return { state: s, key: null };
  if (s.mode === 'one' && auto && s.index >= 0) return { state: s, key: keyAt(s) };
  if (s.mode === 'shuffle') {
    let t = s.order.length === s.items.length ? s : newRound(s, rng);
    if (t.pos + 1 >= t.order.length) {
      // the round is over: a new one, not starting with the song just heard (when there is a choice)
      const last = t.order[t.order.length - 1];
      let order = shuffled(t.items.map((x) => x.key), rng);
      if (order.length > 1 && order[0] === last) order = [...order.slice(1), order[0]];
      t = { ...t, order, pos: -1 };
    }
    const key = t.order[t.pos + 1];
    return { state: { ...t, pos: t.pos + 1, index: indexOf(t, key) }, key };
  }
  const index = (s.index + 1) % s.items.length;
  return { state: { ...s, index }, key: keyAt(s, index) };
}

// position: seconds into the current song. { state, key, restart } (restart: play the current one again
// from the start)
export function previous(s, position = 0) {
  if (s.index < 0 || !s.items.length) return { state: s, key: null, restart: false };
  if (position > RESTART_AFTER) return { state: s, key: keyAt(s), restart: true };
  if (s.mode === 'shuffle') {
    if (s.pos <= 0) return { state: s, key: keyAt(s), restart: true }; // the round's first song: its start
    const key = s.order[s.pos - 1];
    return { state: { ...s, pos: s.pos - 1, index: indexOf(s, key) }, key, restart: false };
  }
  const index = (s.index - 1 + s.items.length) % s.items.length;
  return { state: { ...s, index }, key: keyAt(s, index), restart: false };
}

// a song chosen in the queue drawer (or one that is playing anyway)
export function playAt(s, i) {
  if (i < 0 || i >= s.items.length) return s;
  const key = keyAt(s, i);
  if (s.mode !== 'shuffle') return { ...s, index: i, fails: 0 };
  const order = s.order.filter((k) => k !== key);
  const pos = Math.min(s.pos + 1, order.length);
  order.splice(pos, 0, key); // next in the round, from here
  return { ...s, index: i, order, pos, fails: 0 };
}

// the queue now plays `key` (chosen elsewhere): its place if it is in the queue, else it goes in after the
// current song
export function playing(s, song) {
  const i = indexOf(s, song.key);
  if (i >= 0) return playAt(s, i);
  return playAt(playNext(s, song), s.index + 1);
}

// (the playing song stays: it is not removed while it plays)
export function remove(s, i) {
  if (i < 0 || i >= s.items.length || i === s.index) return s;
  const key = keyAt(s, i);
  const items = s.items.filter((_, j) => j !== i);
  let { order, pos } = s;
  if (s.mode === 'shuffle') {
    const at = order.indexOf(key);
    order = order.filter((k) => k !== key);
    if (at >= 0 && at < pos) pos -= 1;
  }
  return { ...s, items, index: i < s.index ? s.index - 1 : s.index, order, pos };
}

// drag in the drawer: the song at `from` to `to` (shuffle order unchanged: it is the play order)
export function move(s, from, to) {
  const n = s.items.length;
  if (from < 0 || from >= n || to < 0 || to >= n || from === to) return s;
  const items = [...s.items];
  const [x] = items.splice(from, 1);
  items.splice(to, 0, x);
  const cur = keyAt(s);
  return { ...s, items, index: cur ? items.findIndex((y) => y.key === cur) : -1 };
}

// "play next": right after the current song (taken from where it was, if in the queue already)
export function playNext(s, song) {
  if (song.key === keyAt(s)) return s;
  const without = remove(s, indexOf(s, song.key)); // (from where it was; -1: not in the queue)
  const items = [...without.items];
  const at = without.index + 1;
  items.splice(at, 0, song);
  let { order, pos } = without;
  if (s.mode === 'shuffle') {
    order = order.filter((k) => k !== song.key);
    order.splice(pos + 1, 0, song.key);
  }
  return { ...without, items, index: without.index < 0 ? 0 : without.index, order, pos };
}

// "add to queue": at the end (shuffle: somewhere later in this round)
export function add(s, song, rng = Math.random) {
  if (indexOf(s, song.key) >= 0) return s;
  const items = [...s.items, song];
  let { order } = s;
  if (s.mode === 'shuffle') {
    order = [...order];
    order.splice(s.pos + 1 + Math.floor(rng() * (order.length - s.pos)), 0, song.key);
  }
  return { ...s, items, index: s.index < 0 ? 0 : s.index, order };
}

// a song could not be played: { state, stop } (stop after MAX_FAILS in a row); ok(): one played
export const failed = (s) => ({ state: { ...s, fails: s.fails + 1 }, stop: s.fails + 1 >= MAX_FAILS });
export const ok = (s) => (s.fails ? { ...s, fails: 0 } : s);
