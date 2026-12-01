// Debug HUD: song time, FPS, audio latency, stem envelope curves around the
// playhead, drum events (low = red up, high = violet down), the piano rings' sectors and a sync box
// that lights with the drum envelope (frameState.drumSync) — for checking audio/visual alignment in
// screen recordings (analysis/sync_check.py).
import { t } from '../i18n.js';

const STORE_KEY = 'soundscape-hud'; // 'hidden' when the listener closed it (this browser)

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const WINDOW_BEFORE = 3.0;
const WINDOW_AFTER = 1.5;

export class Hud {
  constructor(container, { sampler, drumTrack }) {
    this.sampler = sampler;
    this.drumTrack = drumTrack;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud';
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    // close button on the HUD, and a small button to bring it back while it is hidden (H also toggles)
    this.closeBtn = document.createElement('button');
    this.closeBtn.className = 'hud-close';
    this.closeBtn.textContent = '×';
    this.openBtn = document.createElement('button');
    this.openBtn.className = 'hud-open';
    this.labels();
    container.append(this.closeBtn, this.openBtn);
    this.closeBtn.addEventListener('click', () => this.toggle());
    this.openBtn.addEventListener('click', () => this.toggle());
    this.visible = true;
    this.fps = 0;
    this.lastFrame = performance.now();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    let hidden = false;
    try {
      hidden = localStorage.getItem(STORE_KEY) === 'hidden';
    } catch {
      // storage blocked: shown
    }
    this.show(!hidden);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.w = Math.min(560, window.innerWidth - 32);
    this.h = 330;
    this.canvas.width = this.w * dpr;
    this.canvas.height = this.h * dpr;
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // bottom-right corner of the HUD (the top edge is under the song switcher on mid-size screens)
    this.closeBtn.style.left = `${16 + this.w - 30}px`;
    this.closeBtn.style.top = `${16 + this.h - 30}px`;
  }

  // its two buttons' names, in the interface's language (the monitor itself is a developer read-out: English)
  labels() {
    this.closeBtn.title = `${t('Hide monitor')} (H)`;
    this.closeBtn.setAttribute('aria-label', t('Hide monitor'));
    this.openBtn.textContent = t('Monitor');
    this.openBtn.title = `${t('Show monitor')} (H)`;
  }

  toggle() {
    this.show(!this.visible);
    try {
      localStorage.setItem(STORE_KEY, this.visible ? 'shown' : 'hidden');
    } catch {
      // storage blocked: not remembered
    }
  }

  show(on) {
    this.visible = on;
    this.canvas.style.display = on ? '' : 'none';
    this.closeBtn.hidden = !on;
    this.openBtn.hidden = on;
  }

  // 3 rings x 12 circle-of-fifths sectors, tonal pointer underneath
  drawPiano(g, piano, x0, y0, w, h) {
    const cols = 12;
    const cw = w / cols;
    const rh = (h - 16) / 3;
    g.font = '10px ui-monospace, Menlo, monospace';
    for (let k = 0; k < cols; k++) {
      const pc = (7 * k) % 12; // fifths position -> pitch class
      g.fillStyle = '#888';
      g.fillText(NOTE_NAMES[pc], x0 + k * cw + 2, y0 + h - 4);
      for (let r = 0; r < 3; r++) {
        const v = Math.min(1, piano.act[r * 12 + k]);
        g.fillStyle = `rgba(235,235,255,${0.08 + 0.92 * v})`;
        g.fillRect(x0 + k * cw + 1, y0 + (2 - r) * rh, cw - 2, rh - 2); // outer ring on top
      }
    }
    const px = x0 + ((piano.tonalPos + 0.5) % 12) * cw;
    g.strokeStyle = `rgba(255,200,90,${0.3 + 0.7 * piano.tonalMag})`;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(px, y0 - 2);
    g.lineTo(px, y0 + 3 * rh);
    g.stroke();
    g.lineWidth = 1;
    g.font = '12px ui-monospace, Menlo, monospace';
  }

  draw({ t, state, latency, sync, piano }) {
    const now = performance.now();
    const dtMs = now - this.lastFrame;
    this.lastFrame = now;
    this.fps = this.fps * 0.9 + (1000 / Math.max(dtMs, 1)) * 0.1;
    if (!this.visible) return;

    const g = this.ctx;
    const { w, h } = this;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(8,8,14,0.72)';
    g.fillRect(0, 0, w, h);
    g.font = '12px ui-monospace, Menlo, monospace';
    g.fillStyle = '#ddd';
    g.fillText(`t ${t.toFixed(3)} s   ${state}   ${this.fps.toFixed(0)} fps   latency ${(latency * 1000).toFixed(1)} ms`, 10, 18);
    const last = this.drumTrack.recent(t, 1)[0];
    if (last) {
      g.fillText(`drum #${last.index} @ ${last.t.toFixed(3)}  +${((t - last.t) * 1000).toFixed(0)} ms  low ${last.low.toFixed(2)} high ${last.high.toFixed(2)}`, 10, 34);
    }

    // sync box (top-right): brightness = drum shock envelope
    const v = Math.min(1, sync);
    g.fillStyle = `rgb(${Math.round(255 * v)},${Math.round(255 * v)},${Math.round(255 * v)})`;
    g.fillRect(w - 46, 8, 36, 36);
    g.strokeStyle = '#666';
    g.strokeRect(w - 46, 8, 36, 36);

    if (piano) {
      g.fillStyle = '#888';
      g.fillText('piano (rings: high / mid / low, fifths order; amber = tonal direction)', 10, h - 82);
      this.drawPiano(g, piano, 10, h - 74, w - 20, 70);
    }

    // curves
    const top = 62;
    const plotH = h - top - 10 - (piano ? 92 : 0);
    const t0 = t - WINDOW_BEFORE;
    const t1 = t + WINDOW_AFTER;
    const x = (tt) => ((tt - t0) / (t1 - t0)) * w;
    const lanes = [
      { stem: 'bass', names: ['level', 'env_slow'], colors: ['#7a4a33', '#ff8a3d'] },
      { stem: 'drums', names: ['level', 'env_fast'], colors: ['#33566a', '#8fd8ff'] },
    ];
    const laneH = plotH / (lanes.length + 1);
    lanes.forEach((lane, li) => {
      const y0 = top + laneH * (li + 1);
      g.fillStyle = '#888';
      g.fillText(lane.stem, 4, y0 - laneH + 12);
      lane.names.forEach((name, ni) => {
        g.strokeStyle = lane.colors[ni];
        g.lineWidth = ni ? 1.5 : 1;
        g.beginPath();
        for (let px = 0; px <= w; px += 2) {
          const tt = t0 + (px / w) * (t1 - t0);
          const val = this.sampler.sample(lane.stem, name, Math.max(tt, 0));
          const py = y0 - val * (laneH - 4);
          if (px === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.stroke();
      });
    });

    // drum events lane
    const yE = top + laneH * (lanes.length + 0.5);
    g.fillStyle = '#888';
    g.fillText('events', 4, yE - laneH / 2 + 12);
    for (const e of this.drumTrack.inRange(t0, t1)) {
      const px = x(e.t);
      g.strokeStyle = '#ff5a5a';
      g.beginPath();
      g.moveTo(px, yE);
      g.lineTo(px, yE - Math.min(e.low, 1.2) * (laneH / 2 - 2));
      g.stroke();
      g.strokeStyle = '#b48cff';
      g.beginPath();
      g.moveTo(px, yE);
      g.lineTo(px, yE + Math.min(e.high, 1.2) * (laneH / 2 - 2));
      g.stroke();
    }

    // playhead
    g.strokeStyle = '#fff';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x(t), top);
    g.lineTo(x(t), h - 6);
    g.stroke();
  }
}
