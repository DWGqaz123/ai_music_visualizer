// Tuning panel: a small box of labelled sliders (top right), shown / hidden with T (no button since
// 2026-11-12: the student removed the top-right buttons).
// Each item is a slider { key, label, min, max, step, value, auto?, onInput(v) }, a switch { key, label,
// toggle: true, value, store?, onInput(on) } (store: kept under that key for every song instead of this
// panel's), or a section heading { section: 'title' }. `auto` is the computed
// default; the value marks it and "Auto" resets every slider to it. Values are remembered per
// `storageKey` in this browser (best effort: the page works without storage).

import { t } from '../i18n.js';

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    return {};
  }
}

function save(key, values) {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // storage blocked: values just aren't remembered
  }
}

export class TunePanel {
  constructor(container, { title, storageKey, sliders: items, open = false }) {
    const sliders = items.filter((s) => !s.section);
    this.storageKey = storageKey;
    this.sliders = sliders;
    const saved = load(storageKey);
    this.values = saved;

    const box = document.createElement('div');
    box.className = 'tune';
    box.hidden = !open;
    box.innerHTML = `<div class="tune-head"><span>${t(title)}</span><button class="tune-reset">${t('Auto')}</button></div>`;
    this.rows = [];
    for (const s of items) {
      if (s.section) {
        const h = document.createElement('div');
        h.className = 'tune-section';
        h.textContent = t(s.section);
        box.appendChild(h);
        continue;
      }
      const row = document.createElement('label');
      row.className = 'tune-row';
      row.innerHTML = s.toggle
        ? `<span class="tune-label"></span><input type="checkbox" class="tune-toggle"><span class="tune-val"></span>`
        : `<span class="tune-label"></span>
        <input type="range" min="${s.min}" max="${s.max}" step="${s.step}">
        <span class="tune-val"></span>`;
      const input = row.querySelector('input');
      row.querySelector('.tune-label').textContent = s.scope ? s.label : t(s.label);
      const val = row.querySelector('.tune-val');
      input.addEventListener(s.toggle ? 'change' : 'input', () => this.set(s, s.toggle ? input.checked : Number(input.value)));
      box.appendChild(row);
      this.rows.push({ s, input, val });
    }
    container.append(box);
    this.box = box;

    // the deep layer panel opens in the same place: one at a time
    const show = (on) => {
      box.hidden = !on;
      if (on) for (const other of document.querySelectorAll('.tune.deep, .tune.colours')) other.hidden = true;
    };
    box.querySelector('.tune-reset').addEventListener('click', () => {
      for (const s of sliders) this.set(s, s.auto ?? s.value);
    });
    this.onKey = (e) => {
      if (e.code === 'KeyT' && !(e.target instanceof HTMLInputElement && e.target.type !== 'range')) show(box.hidden);
    };
    window.addEventListener('keydown', this.onKey);
    for (const s of sliders) {
      let remembered = s.store ? load(s.store).value : s.scope ? load(s.scope)[s.key] : saved[s.key];
      // Older versions wrote every slider's default on load. Keep genuine changes above template defaults.
      if (s.previousDefault !== undefined && remembered === s.previousDefault && !saved._explicit?.[s.key]) remembered = undefined;
      this.set(s, remembered ?? s.auto ?? s.value, false);
    }
  }

  get open() {
    return !this.box.hidden;
  }

  dispose() {
    window.removeEventListener('keydown', this.onKey);
    this.box.remove();
  }

  set(s, v, persist = true) {
    const r = this.rows.find((x) => x.s === s);
    const auto = s.auto ?? s.value;
    if (s.toggle) {
      r.input.checked = v;
      r.val.textContent = v === auto ? t('auto') : '';
    } else {
      r.input.value = v;
      r.val.textContent = v.toFixed(2) + (Math.abs(v - auto) < 1e-9 ? ` ${t('auto')}` : '');
    }
    s.onInput(v);
    if (!persist) return;
    if (s.store) save(s.store, { value: v });
    else if (s.scope) save(s.scope, { ...load(s.scope), [s.key]: v });
    else {
      this.values[s.key] = v;
      this.values._explicit ??= {};
      this.values._explicit[s.key] = true;
      save(this.storageKey, this.values);
    }
  }
}
