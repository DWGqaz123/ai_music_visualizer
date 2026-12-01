// The Colours panel (desktop app; the palette button in the player): every element's colour, for all songs or
// for this song only (DESIGN.md 颜色：每个组件的颜色开放给用户). The rules are colours.js; this shows them:
//   top        All songs / This song (the song's title)
//   each item  a swatch (the system colour picker), the colour in use; a dot when this layer changed it; a hint
//              when it is close to another instrument / drum piece; ↺ back to inheriting (This song) or the
//              default (All songs)
//   bottom     Reset all (this layer, after a confirmation), Export (the colours in use, a .json file),
//              Import (into this layer: known items only)
// Changes apply at once (on.change) while the music plays.

import { COLOURS, GROUPS, closeTo, exportFile, inheritedHex, parseImport, resolve, rgbToHex, setItem, withLayer } from '../colours.js';
import { t } from '../i18n.js';
import { esc } from './songList.js';

export class ColourPanel {
  // store: { global, songs }; song(): { key, title } of the current song; on: { change(store), toast(msg) }
  constructor(container, store, { song, on, defaults }) {
    Object.assign(this, { store, song, on, defaults });
    this.layer = 'global';
    this.box = document.createElement('div');
    this.box.className = 'tune colours';
    this.box.hidden = true;
    container.append(this.box);
    this.box.addEventListener('click', (e) => e.stopPropagation());
    this.file = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', hidden: true });
    this.file.addEventListener('change', () => this.importFile());
    container.append(this.file);
  }

  get isOpen() {
    return !this.box.hidden;
  }

  // open (or close) it; the other side panels open in the same place, so they close
  show(on = this.box.hidden) {
    this.box.hidden = !on;
    if (!on) return;
    for (const other of document.querySelectorAll('.tune:not(.colours)')) other.hidden = true;
    this.render();
  }

  // the changes of the layer shown, and the colours in use for the current song
  changes() {
    return this.layer === 'global' ? this.store.global : this.store.songs[this.song().key] ?? {};
  }

  resolved() {
    return resolve(this.store.global, this.store.songs[this.song().key], this.defaults);
  }

  // the store changed (the panel, or a song change): redraw when open
  set(store) {
    this.store = store;
    if (this.isOpen) this.render();
  }

  update(changes) {
    this.store = withLayer(this.store, this.layer, this.song().key, changes);
    this.on.change(this.store);
    this.render();
  }

  render() {
    const cur = this.song();
    const changes = this.changes();
    const used = this.resolved();
    const near = closeTo(used);
    const row = (c) => {
      const hex = rgbToHex(used[c.id]);
      const own = c.id in changes;
      const hint = near[c.id] ? `<span class="col-near" title="${esc(near[c.id].map((x) => t(x)).join(', '))}">${t('Close to {name}', { name: t(near[c.id][0]) })}</span>` : '';
      return `<div class="col-row" data-id="${c.id}">
        <input type="color" class="col-swatch" value="${hex}" aria-label="${esc(t(c.label))}">
        <span class="col-label">${t(c.label)}${own ? `<i class="col-own" title="${this.layer === 'song' ? t('Changed for this song') : t('Changed for all songs')}"></i>` : ''}</span>
        ${hint}
        <button class="col-reset" ${own ? '' : 'disabled'} title="${this.layer === 'song' ? t('Back to All songs') : t('Back to the default')}">↺</button>
      </div>`;
    };
    this.box.innerHTML = `
      <div class="tune-head"><span>${t('Colours')}</span></div>
      <div class="col-tabs">
        <button class="col-tab${this.layer === 'global' ? ' is-on' : ''}" data-layer="global">${t('All songs')}</button>
        <button class="col-tab${this.layer === 'song' ? ' is-on' : ''}" data-layer="song" title="${esc(cur.title)}">${t('This song')}<span class="col-song">${esc(cur.title)}</span></button>
      </div>
      ${GROUPS.map((g) => `<div class="tune-section">${t(g)}</div>${COLOURS.filter((c) => c.group === g).map(row).join('')}`).join('')}
      <div class="col-foot">
        <button class="deep-btn" data-act="reset">${t('Reset all')}</button>
        <button class="deep-btn" data-act="export">${t('Export')}</button>
        <button class="deep-btn" data-act="import">${t('Import')}</button>
      </div>`;
    for (const b of this.box.querySelectorAll('[data-layer]')) b.addEventListener('click', () => { this.layer = b.dataset.layer; this.render(); });
    for (const r of this.box.querySelectorAll('.col-row')) {
      const id = r.dataset.id;
      // (the colour applies while it is being picked; the row redraws when the picker closes)
      r.querySelector('.col-swatch').addEventListener('input', (e) => this.pick(id, e.target.value, false));
      r.querySelector('.col-swatch').addEventListener('change', (e) => this.pick(id, e.target.value, true));
      r.querySelector('.col-reset').addEventListener('click', () => this.update(setItem(this.changes(), id, null)));
    }
    this.box.querySelector('[data-act="reset"]').addEventListener('click', () => this.resetAll());
    this.box.querySelector('[data-act="export"]').addEventListener('click', () => this.exportFile());
    this.box.querySelector('[data-act="import"]').addEventListener('click', () => this.file.click());
  }

  pick(id, hex, redraw) {
    const changes = setItem(this.changes(), id, hex, inheritedHex(id, this.store.global, this.layer, this.defaults));
    this.store = withLayer(this.store, this.layer, this.song().key, changes);
    this.on.change(this.store);
    if (redraw) this.render();
  }

  resetAll() {
    const ask = this.layer === 'song' ? t('Clear all of this song\'s colours? It will use the All songs colours.') : t('Set every colour back to the default for all songs?');
    if (window.confirm(ask)) this.update({});
  }

  exportFile() {
    const url = URL.createObjectURL(new Blob([exportFile(this.resolved())], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'soundscape-colours.json' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async importFile() {
    const f = this.file.files[0];
    this.file.value = '';
    if (!f) return;
    const r = parseImport(await f.text());
    if (r.error) {
      this.on.toast(t(r.error));
      return;
    }
    let changes = this.changes();
    for (const [id, hex] of Object.entries(r.colours)) changes = setItem(changes, id, hex, inheritedHex(id, this.store.global, this.layer, this.defaults));
    this.update(changes);
    this.on.toast(t('Colours imported into {layer}', { layer: this.layer === 'song' ? t('This song') : t('All songs') }));
  }
}
