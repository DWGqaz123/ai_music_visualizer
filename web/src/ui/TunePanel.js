// Tuning panel: a small box of labelled sliders (top right), shown / hidden with T or its button.
// Each item is a slider { key, label, min, max, step, value, auto?, onInput(v) } or a section heading
// { section: 'title' }. `auto` is the computed
// default; the value marks it and "Auto" resets every slider to it. Values are remembered per
// `storageKey` in this browser (best effort: the page works without storage).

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
    this.values = {};
    const saved = load(storageKey);

    const toggle = document.createElement('button');
    toggle.className = 'tune-toggle';
    toggle.textContent = 'Tune';
    toggle.title = 'Brightness (T)';
    const box = document.createElement('div');
    box.className = 'tune';
    box.hidden = !open;
    box.innerHTML = `<div class="tune-head"><span>${title}</span><button class="tune-reset">Auto</button></div>`;
    this.rows = [];
    for (const s of items) {
      if (s.section) {
        const h = document.createElement('div');
        h.className = 'tune-section';
        h.textContent = s.section;
        box.appendChild(h);
        continue;
      }
      const row = document.createElement('label');
      row.className = 'tune-row';
      row.innerHTML = `<span class="tune-label">${s.label}</span>
        <input type="range" min="${s.min}" max="${s.max}" step="${s.step}">
        <span class="tune-val"></span>`;
      const input = row.querySelector('input');
      const val = row.querySelector('.tune-val');
      input.addEventListener('input', () => this.set(s, Number(input.value)));
      box.appendChild(row);
      this.rows.push({ s, input, val });
    }
    container.append(toggle, box);
    this.box = box;
    this.toggleBtn = toggle;

    // the deep layer panel opens in the same place: one at a time
    const show = (on) => {
      box.hidden = !on;
      if (on) for (const other of document.querySelectorAll('.tune.deep')) other.hidden = true;
    };
    toggle.addEventListener('click', () => show(box.hidden));
    box.querySelector('.tune-reset').addEventListener('click', () => {
      for (const s of sliders) this.set(s, s.auto ?? s.value);
    });
    this.onKey = (e) => {
      if (e.code === 'KeyT' && !(e.target instanceof HTMLInputElement && e.target.type !== 'range')) show(box.hidden);
    };
    window.addEventListener('keydown', this.onKey);
    for (const s of sliders) this.set(s, saved[s.key] ?? s.auto ?? s.value);
  }

  get open() {
    return !this.box.hidden;
  }

  dispose() {
    window.removeEventListener('keydown', this.onKey);
    this.toggleBtn.remove();
    this.box.remove();
  }

  set(s, v) {
    const r = this.rows.find((x) => x.s === s);
    r.input.value = v;
    const auto = s.auto ?? s.value;
    r.val.textContent = v.toFixed(2) + (Math.abs(v - auto) < 1e-9 ? ' auto' : '');
    this.values[s.key] = v;
    s.onInput(v);
    save(this.storageKey, this.values);
  }
}
