// Stem strip (above the transport bar): one chip per stem of the current song.
//   click:        mute / unmute the stem
//   double-click: solo the stem (only it is heard); double-click again ends the solo
// A click waits DOUBLE_MS to make sure it is not the first half of a double-click. The player plays
// the mix until something changes, then downloads the stems it needs (the chip's dot pulses
// meanwhile) and crossfades to them. "恢复全部" clears mutes and solo. Mutes and the solo carry over
// to the next song by stem id (muting vocals stays a karaoke mode across songs): carry() applies them to
// the next player as soon as it exists, setPlayer() shows its chips (with a 3D carousel turn: the old
// row turns up and away, the new one comes up from below, chip by chip).
// stems: { id: { label, color: css colour } } for display; unknown ids show their id in grey.

const DOUBLE_MS = 250;

export class StemMixer {
  constructor(container, stems) {
    this.stems = stems;
    this.muted = new Set(); // stem ids the listener wants muted (kept across songs)
    this.solo = null; // the soloed stem id (kept across songs)
    this.root = document.createElement('div');
    this.root.className = 'mixer';
    this.root.setAttribute('role', 'group');
    this.root.setAttribute('aria-label', '音轨：单击静音，双击独奏');
    this.root.innerHTML = '<span class="mixer-head">音轨</span><div class="mixer-stage"></div>';
    this.stage = this.root.querySelector('.mixer-stage');
    container.appendChild(this.root);
    this.player = null;
    this.loading = 0;
    this.loadingIds = new Map(); // id -> changes of that chip still loading
  }

  // apply the carried-over mutes / solo to the next song's player (before it plays)
  carry(player) {
    this.carried = player;
    const ids = player.stemIds;
    const changes = {};
    for (const id of ids) if (this.muted.has(id) || this.solo === id) changes[id] = { mute: this.muted.has(id), solo: this.solo === id };
    if (Object.keys(changes).length) player.setStems(changes).catch((err) => console.error('stems:', err));
  }

  // show the stems of this player. animate: 3D carousel turn in two steps, so nothing of the new song
  // shows early: the old chips turn up and away in place (one after the other), then the new row is
  // put in and comes up from below
  setPlayer(player, { animate = false } = {}) {
    this.unlisten?.();
    if (this.carried !== player) this.carry(player);
    this.player = player;
    this.loadingIds.clear();
    this.unlisten = player.on((type) => type === 'stems' && this.sync());
    if (this.solo && !player.stemIds.includes(this.solo)) this.solo = null;
    const old = animate ? this.face : null;
    if (!old) {
      this.build(player, false);
      return;
    }
    clearTimeout(this.turnTimer);
    old.classList.add('carousel-out');
    this.root.classList.add('turning');
    const outMs = 420 + (old.children.length - 1) * 35;
    this.turnTimer = setTimeout(() => {
      this.root.classList.remove('turning');
      if (player === this.player) this.build(player, true);
    }, outMs);
  }

  build(player, animate) {
    const ids = player.stemIds;
    const face = document.createElement('div');
    face.className = 'mixer-face';
    face.innerHTML = `${ids
      .map((id, i) => {
        const s = this.stems[id] ?? { label: id, color: '#888' };
        return `<button class="mixer-chip" data-id="${id}" style="--c:${s.color};--i:${i}" aria-pressed="false" title="单击静音，双击独奏">
          <i class="mixer-dot"></i><span>${s.label}</span><b class="mixer-solo">独奏</b></button>`;
      })
      .join('')}<button class="mixer-reset" style="--i:${ids.length}" hidden>恢复全部</button>`;
    for (const chip of face.querySelectorAll('.mixer-chip')) {
      let timer = null;
      chip.addEventListener('click', () => {
        clearTimeout(timer);
        timer = setTimeout(() => this.toggleMute(chip.dataset.id), DOUBLE_MS);
      });
      chip.addEventListener('dblclick', () => {
        clearTimeout(timer);
        this.toggleSolo(chip.dataset.id);
      });
    }
    face.querySelector('.mixer-reset').addEventListener('click', () => this.reset());
    if (animate) {
      face.classList.add('carousel-in');
      setTimeout(() => face.classList.remove('carousel-in'), 550 + ids.length * 35);
    }
    this.stage.replaceChildren(face);
    this.face = face;
    this.sync();
  }

  // while the song changes the chips belong to no player
  setBusy(on) {
    this.root.classList.toggle('busy', on);
  }

  toggleMute(id) {
    const mute = !this.muted.has(id);
    if (mute) this.muted.add(id);
    else this.muted.delete(id);
    this.apply({ [id]: { mute } }, id);
  }

  // solo is exclusive: soloing a stem ends any other solo; a soloed stem is never muted
  toggleSolo(id) {
    const changes = {};
    if (this.solo === id) {
      this.solo = null;
      changes[id] = { solo: false };
    } else {
      if (this.solo) changes[this.solo] = { solo: false };
      this.solo = id;
      this.muted.delete(id);
      changes[id] = { solo: true, mute: false };
    }
    this.apply(changes, id);
  }

  reset() {
    const changes = {};
    for (const id of this.player.stemIds) if (this.muted.has(id) || this.solo === id) changes[id] = { mute: false, solo: false };
    this.muted.clear();
    this.solo = null;
    this.apply(changes);
  }

  apply(changes, chipId = null) {
    const player = this.player;
    if (chipId) this.loadingIds.set(chipId, (this.loadingIds.get(chipId) ?? 0) + 1);
    this.sync();
    player
      .setStems(changes)
      .catch((err) => console.error('stems:', err))
      .finally(() => {
        if (player !== this.player) return; // the song changed meanwhile
        if (chipId) this.loadingIds.set(chipId, this.loadingIds.get(chipId) - 1);
        this.sync();
      });
  }

  sync() {
    if (!this.player) return;
    for (const chip of this.face.querySelectorAll('.mixer-chip')) {
      const id = chip.dataset.id;
      const muted = this.muted.has(id);
      chip.classList.toggle('muted', muted);
      chip.classList.toggle('soloed', this.solo === id);
      chip.classList.toggle('silent', !!this.solo && this.solo !== id && !muted); // not heard because of the solo
      chip.classList.toggle('loading', (this.loadingIds.get(id) ?? 0) > 0);
      chip.setAttribute('aria-pressed', String(muted));
    }
    this.face.querySelector('.mixer-reset').hidden = !(this.muted.size || this.solo);
  }
}
