// The inspector's "Music connections" block: one row per connection (source -> target), the open row's
// settings below it, and a menu that adds a connection to a target the element does not use yet.

import {
  BAND_LABELS, BUILT_IN_GROUPS, SOURCE_GROUPS, TARGETS, autoRange, sourceKey, sourceLabel, sourceOption,
} from '../scene/drive.js';
import { addConnection, connectionRows, freeTargets, removeConnection, setConnection, withSource } from './connectionModel.js';

const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const DEEP = ' · deep analysis';

function labelled(text, control) {
  return make('label', { className: 'field' }, text, control);
}

// a select whose options are the source groups; `key` is selected (kept as its own option when not offered)
function sourceSelect(groups, key, fallback) {
  const select = make('select');
  let found = false;
  for (const { group, options } of groups) {
    const optgroup = make('optgroup', { label: group });
    for (const o of options) {
      found ||= o.key === key;
      optgroup.append(new Option(o.label + (o.deep ? DEEP : ''), o.key, false, o.key === key));
    }
    select.append(optgroup);
  }
  if (!found) select.prepend(new Option(fallback, key, true, true));
  return select;
}

function rowText(row) {
  if (row.kind === 'built-in') return [`Built-in · ${sourceOption(row.source)?.label ?? row.source}`, 'Motion & glow'];
  if (row.kind === 'template') return ['Template mapping', TARGETS.brightness.label];
  return [sourceLabel(row.drive.source), TARGETS[row.drive.target].label];
}

// element: the selected layer; state: { open } (the open row's id, kept across rebuilds; undefined opens the
// first row); commit(record = true): record the edit (or not) and rebuild the inspector
export function connectionsPanel(element, state, commit) {
  const rows = connectionRows(element);
  if (state.open === undefined) state.open = rows[0]?.id ?? null;
  else if (!rows.some((r) => r.id === state.open)) state.open = null;
  const panel = make('section', { className: 'connections' });
  panel.setAttribute('aria-label', 'Music connections');

  const change = (focus, edit) => {
    edit();
    commit();
    if (focus) panel.ownerDocument.querySelector(`[data-connection-field="${focus}"]`)?.focus();
  };

  const free = freeTargets(element);
  const add = make('select', { className: 'connection-add', disabled: !free.length });
  add.setAttribute('aria-label', 'Add connection');
  add.title = free.length ? 'Connect music to a property' : 'Every property of this layer has a connection';
  add.append(new Option('+ Add', '', true, true), ...free.map((t) => new Option(TARGETS[t].label, t)));
  add.addEventListener('change', () => {
    const target = add.value;
    if (!target) return;
    change(null, () => {
      if (addConnection(element, target)) state.open = target;
    });
  });
  panel.append(make('div', { className: 'connections-head' }, make('h4', { textContent: 'Music connections' }), add));

  const list = make('ul', { className: 'connection-list' });
  for (const row of rows) {
    const open = row.id === state.open;
    const [from, to] = rowText(row);
    const toggle = make('button', { type: 'button', className: 'connection-row' },
      make('span', { className: 'connection-source', textContent: from }), make('span', { className: 'connection-arrow', textContent: '→' }),
      make('span', { className: 'connection-target', textContent: to }));
    toggle.title = `${from} → ${to}`;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.addEventListener('click', () => {
      state.open = open ? null : row.id;
      commit(false);
      panel.ownerDocument.querySelector(`[data-connection-row="${row.id}"]`)?.focus();
    });
    toggle.dataset.connectionRow = row.id;
    const item = make('li', { className: `connection${open ? ' is-open' : ''}` }, toggle);
    if (row.kind !== 'built-in') {
      const remove = make('button', { type: 'button', className: 'connection-remove', textContent: '✕' });
      remove.setAttribute('aria-label', `Remove ${to} connection`);
      remove.title = `Remove the ${to.toLowerCase()} connection`;
      remove.addEventListener('click', () => change(null, () => removeConnection(element, row.id)));
      item.append(remove);
    }
    if (open) item.append(editor(element, row, change));
    list.append(item);
  }
  if (!rows.length) list.append(make('li', { className: 'connection-empty', textContent: 'No connections yet.' }));
  panel.append(list);
  return panel;
}

function editor(element, row, change) {
  const box = make('div', { className: 'connection-editor' });
  if (row.kind === 'template') {
    box.append(make('p', { textContent: 'This template sets the brightness with its own formula. Remove it to connect brightness to music here.' }));
    return box;
  }
  if (row.kind === 'built-in') {
    const select = sourceSelect(BUILT_IN_GROUPS, row.source, row.source);
    select.dataset.connectionField = 'source';
    select.addEventListener('change', () => change('source', () => setConnection(element, row.id, select.value)));
    box.append(labelled('Audio input', select), make('p', { className: 'connection-note', textContent: 'Moves the shape and sets its glow.' }));
    return box;
  }

  const d = row.drive;
  const set = (focus, next) => change(focus, () => setConnection(element, row.id, { ...d, ...next }));
  const select = (key, label, options, value, onChange) => {
    const s = make('select');
    for (const [v, text] of options) s.add(new Option(text, v, false, String(v) === String(value)));
    s.dataset.connectionField = key;
    s.addEventListener('change', () => onChange(s.value));
    return labelled(label, s);
  };
  const number = (key, label, value, [min, max], step, onChange) => {
    const input = make('input', { type: 'number', value: String(value), min: String(min), max: String(max), step: String(step) });
    input.dataset.connectionField = key;
    input.addEventListener('change', () => {
      if (!Number.isFinite(input.valueAsNumber)) {
        input.value = String(value);
        return;
      }
      if (onChange(clamp(input.valueAsNumber, min, max)) === false) input.value = String(value);
    });
    return labelled(label, input);
  };

  const source = sourceSelect(SOURCE_GROUPS, sourceKey(d.source), sourceLabel(d.source));
  source.dataset.connectionField = 'source';
  source.addEventListener('change', () => change('source', () => setConnection(element, row.id, withSource(d, source.value))));
  box.append(labelled('Audio input', source));

  if (d.source.bands) {
    const bands = BAND_LABELS.map((text, k) => [k, text]);
    const [lo, hi] = d.source.bands;
    box.append(make('div', { className: 'coordinates' },
      select('band-lo', 'Lowest band', bands, lo, (v) => set('band-lo', { source: { bands: [+v, Math.max(+v, hi)] } })),
      select('band-hi', 'Highest band', bands, hi, (v) => set('band-hi', { source: { bands: [Math.min(lo, +v), +v] } }))));
  }
  if (d.source.events) {
    box.append(make('div', { className: 'coordinates' },
      number('attack', 'Attack (s)', d.source.attack, [0.001, 2], 0.005, (v) => set('attack', { source: { ...d.source, attack: v } })),
      number('decay', 'Decay (s)', d.source.decay, [0.01, 10], 0.05, (v) => set('decay', { source: { ...d.source, decay: v } }))));
  }
  box.append(number('smooth', 'Smoothing (s)', d.smooth ?? 0, [0, 2], 0.05, (v) => set('smooth', { smooth: v })));

  const custom = Array.isArray(d.range);
  box.append(select('range', 'Range', [['auto', 'Auto'], ['custom', 'Custom']], custom ? 'custom' : 'auto', (v) => {
    const auto = autoRange(d.source);
    set('range', { range: v === 'auto' ? 'auto' : (auto.every(Number.isFinite) ? [...auto] : [48, 84]) });
  }));
  if (custom) {
    const [lo, hi] = d.range;
    box.append(make('div', { className: 'coordinates' },
      number('range-lo', 'Range from', lo, [-1000, 1000], 0.01, (v) => v !== hi && set('range-lo', { range: [v, hi] })),
      number('range-hi', 'Range to', hi, [-1000, 1000], 0.01, (v) => v !== lo && set('range-hi', { range: [lo, v] }))));
  }
  box.append(select('curve', 'Curve', [['perceived', 'Perceived'], ['linear', 'Linear']], d.curve ?? TARGETS[d.target].curve,
    (v) => set('curve', { curve: v })));
  const { limits } = TARGETS[d.target];
  const step = limits[1] <= 0.1 ? 0.001 : 0.01;
  box.append(make('div', { className: 'coordinates' },
    number('out-from', 'Output from', d.out[0], limits, step, (v) => set('out-from', { out: [v, d.out[1]] })),
    number('out-to', 'Output to', d.out[1], limits, step, (v) => set('out-to', { out: [d.out[0], v] }))));
  return box;
}
