// While a song plays and the mouse rests IDLE_MS, the player, the song pill, the stem strip and the
// pointer fade out (body.idle, 0.4 s in CSS); a move, a click, a key or the wheel brings them back at once.
// They stay while paused, while a drawer (queue, library) is open, and while the keyboard focus is in
// the player (allowed() says when hiding is allowed).

const IDLE_MS = 3000;

export class AutoHide {
  constructor(allowed) {
    this.allowed = allowed;
    const wake = () => this.wake();
    for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, wake, { passive: true });
    this.wake();
  }

  wake() {
    document.body.classList.remove('idle');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), IDLE_MS);
  }

  // (not allowed now: look again a little later, without waking)
  check() {
    if (this.allowed()) document.body.classList.add('idle');
    else this.timer = setTimeout(() => this.check(), 500);
  }
}
