// Transport bar: play/pause, time readout, seek slider. Keyboard: space = play/pause,
// left/right = seek -/+5 s, H = toggle HUD, R = reset camera, 1..9 = toggle layer (stem order).

function fmt(s) {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}

export class Controls {
  constructor(container, player, { onToggleHud, onResetView, onToggleLayer, onToggleLyrics }) {
    this.player = player;
    const bar = document.createElement('div');
    bar.className = 'transport';
    bar.innerHTML = `
      <button class="play" aria-label="Play">▶</button>
      <span class="time">0:00.0</span>
      <input class="seek" type="range" min="0" max="${player.duration}" step="0.01" value="0" aria-label="Seek">
      <span class="dur">${fmt(player.duration)}</span>`;
    container.appendChild(bar);
    this.btn = bar.querySelector('.play');
    this.time = bar.querySelector('.time');
    this.seek = bar.querySelector('.seek');
    this.dragging = false;

    this.btn.addEventListener('click', () => this.toggle());
    this.seek.addEventListener('input', () => {
      this.dragging = true;
      this.time.textContent = fmt(Number(this.seek.value));
    });
    this.seek.addEventListener('change', async () => {
      this.dragging = false;
      await this.player.seek(Number(this.seek.value));
    });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.toggle();
      } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        e.preventDefault();
        this.player.seek(this.player.position() + (e.code === 'ArrowRight' ? 5 : -5));
      } else if (e.code === 'KeyH') onToggleHud();
      else if (e.code === 'KeyR') onResetView();
      else if (e.code === 'KeyL') onToggleLyrics?.();
      else if (/^Digit[1-9]$/.test(e.code)) onToggleLayer?.(Number(e.code.slice(5)) - 1);
    });
    this.dur = bar.querySelector('.dur');
    this.unlisten = player.on(() => this.sync());
  }

  // drive another player (song change in the same page)
  setPlayer(player) {
    this.unlisten?.();
    this.player = player;
    this.seek.max = String(player.duration);
    this.dur.textContent = fmt(player.duration);
    this.unlisten = player.on(() => this.sync());
    this.sync();
    this.update();
  }

  toggle() {
    if (this.player.playing) this.player.pause();
    else this.player.play();
  }

  sync() {
    this.btn.textContent = this.player.playing ? '❚❚' : '▶';
    this.btn.setAttribute('aria-label', this.player.playing ? 'Pause' : 'Play');
  }

  update() {
    if (this.dragging) return;
    const p = this.player.position();
    this.seek.value = String(p);
    this.time.textContent = fmt(p);
  }
}
