// The queue drawer (right side; the queue button in the player): the queue in order, the playing song
// marked. Each song: click to play it, "play next", remove; drag to reorder. The queue itself and its rules
// are player/queue.js; this only shows it and asks for changes.

import { esc, vinyl } from './songList.js';
import { fmt } from './PlayerBar.js';
import { t } from '../i18n.js';

const MODE = { loop: 'List loop', one: 'Repeat one', shuffle: 'Shuffle' };

export class QueueDrawer {
  // on: { play(i), remove(i), move(from, to), playNext(i), close() }
  constructor(container, on) {
    this.on = on;
    this.root = document.createElement('aside');
    this.root.className = 'queue';
    this.root.setAttribute('aria-label', t('Queue'));
    container.appendChild(this.root);
    this.root.addEventListener('click', (e) => e.stopPropagation());
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    window.addEventListener('keydown', (e) => e.code === 'Escape' && this.isOpen && on.close());
    this.state = null;
  }

  get isOpen() {
    return this.root.classList.contains('open');
  }

  open(on) {
    this.root.classList.toggle('open', on);
    if (on) {
      this.render();
      this.root.querySelector('.q-item.is-current')?.scrollIntoView({ block: 'center' });
    }
  }

  set(state) {
    this.state = state;
    if (this.isOpen) this.render();
  }

  render() {
    const s = this.state;
    const items = s?.items ?? [];
    const scroll = this.root.querySelector('.q-body')?.scrollTop ?? 0;
    this.root.innerHTML = `
      <div class="q-head"><span class="q-title">${t('Queue')}</span><span class="q-meta">${t('{n} songs', { n: items.length })} · ${t(MODE[s?.mode ?? 'loop'])}</span><button class="lib-btn q-close" title="${t('Close (Esc)')}">×</button></div>
      <div class="q-body">${items.length ? items.map((x, i) => `
        <div class="q-item${i === s.index ? ' is-current' : ''}" draggable="true" data-i="${i}">
          <button class="q-main" data-act="play" title="${t('Play')}">
            ${x.cover ? `<img class="sw-cover" src="${esc(x.cover)}?param=88y88" alt="" loading="lazy">` : vinyl(x, i === s.index)}
            <span class="sw-info"><span class="sw-title">${esc(x.title)}</span><span class="sw-meta">${esc(x.artist ?? '')}${x.duration ? ` · ${fmt(x.duration)}` : ''}</span></span>
          </button>
          <span class="q-acts">
            ${i === s.index ? `<span class="sw-eq" aria-label="${t('Now playing')}"><i></i><i></i><i></i></span>` : `<button class="q-act" data-act="next" title="${t('Play next')}">⤒</button><button class="q-act" data-act="remove" title="${t('Remove from the queue')}">×</button>`}
          </span>
        </div>`).join('') : `<div class="sw-empty">${t('The queue is empty. Choose a song in the library: its list becomes the queue.')}</div>`}</div>`;
    this.root.querySelector('.q-body').scrollTop = scroll;
    this.root.querySelector('.q-close').addEventListener('click', () => this.on.close());
    for (const row of this.root.querySelectorAll('.q-item')) {
      const i = Number(row.dataset.i);
      for (const b of row.querySelectorAll('[data-act]')) {
        b.addEventListener('click', () => (b.dataset.act === 'play' ? this.on.play(i) : b.dataset.act === 'next' ? this.on.playNext(i) : this.on.remove(i)));
      }
      row.addEventListener('dragstart', (e) => {
        this.dragFrom = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(i)); // (not files: the window's file drop ignores it)
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => {
        if (this.dragFrom === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        const r = row.getBoundingClientRect();
        row.classList.toggle('drop-above', e.clientY < r.top + r.height / 2);
        row.classList.toggle('drop-below', e.clientY >= r.top + r.height / 2);
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const below = row.classList.contains('drop-below');
        row.classList.remove('drop-above', 'drop-below');
        const from = this.dragFrom;
        this.dragFrom = undefined;
        if (from === undefined) return;
        let to = i + (below ? 1 : 0);
        if (from < to) to -= 1;
        if (to !== from) this.on.move(from, to);
      });
    }
  }
}
