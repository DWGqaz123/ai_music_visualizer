// Song change in the same page: one continuous fall from the old island to the new one. The islands
// are steps of a staircase coming towards the viewer: the next one is a step forward (towards the
// camera) and a long way down.
//   leave:  the summit ball jumps, bounces straight forward one step and falls; the camera moves in
//           closer and follows it forward and down, so the old island rises out of the frame.
//   void:   the ball falls at a capped speed (terminal velocity) for as long as the next song takes
//           to load, light streaks rush past.
//   swap:   once the old island is far above the view and the next song is ready, the island (the
//           `world` group) is moved under the ball, `drop` below it, and switched to the new song.
//   arrive: the ball falls on and lands on the centre of the summit while the camera pulls back from
//           its close view to the usual one; the ball bounces twice and settles. Then the scene is
//           shifted back so the island is at the origin again (camera and island together: invisible).
// Positions along the camera's horizontal view direction are `forward` (towards the camera).
// The camera target height follows a critically damped spring with velocity feed-forward (no lag
// while following a steady fall, a soft stop at the end). Driven by step(dt) with wall-clock dt
// (the song may be paused), so it is deterministic for a given dt sequence (tests).

export const TRANSITION = {
  gravity: 12,
  terminal: 10, // max fall speed
  up: 5, // launch speed up
  step: 2.6, // the next island is this far forward (towards the camera)
  aside: 1.7, // s the ball takes to travel the step forward (fast at first, then easing in)
  close: 0.55, // camera distance while falling, times the usual distance
  closeIn: 1.0, // s to move in
  follow: -0.1, // camera target height relative to the ball while following
  spring: 4, // rad/s of the camera spring
  voidDepth: 7, // the old island must be this far above the ball before it is swapped
  minVoid: 0.25, // s of falling at least after leaving the old island's depth
  drop: 6.5, // the new summit is placed this far below the ball at the swap
  restitution: 0.3,
  bounces: 2,
  settle: 0.35, // s the camera keeps braking after the ball has landed
  pullBack: 1.0, // s after the landing (= the new song starting) until the camera is back at its usual distance
  streaks: false, // light streaks rushing past while falling (off for now: student is comparing)
  radius: 0.135, // ball radius, as GARDEN.ball.radius (for streak spacing only; landing heights come from the caller)
};

// forward travel of the ball: bounced off at speed, easing to the step, zero speed at the end
function forwardAt(tau, tr) {
  const s = Math.min(1, tau / tr.aside);
  return tr.step * (1 - (1 - s) ** 3);
}

const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

export class SongFall {
  // ball: [x, y, z] scene position when the song change starts; target0: usual camera target height
  constructor(ball, target0, tr = TRANSITION) {
    this.tr = tr;
    this.tau = 0;
    this.y = ball[1];
    this.v = tr.up;
    this.target0 = target0;
    this.T = target0; // camera target height
    this.Tv = 0;
    this.worldY = 0; // height of the island group
    this.worldF = 0; // its forward position
    this.phase = 'leave'; // leave -> void -> arrive -> done
    this.voidTime = 0;
    this.bouncesLeft = tr.bounces;
    this.settled = false;
    this.landedAt = null;
  }

  // ready: the next song is loaded; yLand: ball centre height resting on the summit, in island
  // coordinates. Returns { ball, targetY, targetF, zoom, worldY, worldF, swap, landed, done, air,
  // streaks, speed }
  step(dt, { ready, yLand }) {
    const tr = this.tr;
    this.tau += dt;
    let swap = false;
    let landed = false;
    // ball: gravity, capped fall speed
    if (!this.settled) {
      this.v = Math.max(this.v - tr.gravity * dt, -tr.terminal);
      this.y += this.v * dt;
    }
    if (this.phase === 'leave' && this.y < -tr.voidDepth) this.phase = 'void';
    if (this.phase === 'void') {
      this.voidTime += dt;
      if (ready && this.voidTime >= tr.minVoid && this.tau >= tr.aside) {
        this.worldY = this.y - tr.drop - yLand;
        this.worldF = forwardAt(this.tau, tr); // under the ball (it has finished its step)
        this.phase = 'arrive';
        swap = true;
        // the camera brakes from its current speed to rest at the new usual view, a little after the
        // ball lands (time to land: the fall of `drop` with gravity and the speed cap)
        let y = 0;
        let v = this.v;
        let tl = 0;
        while (y > -tr.drop) {
          v = Math.max(v - tr.gravity / 240, -tr.terminal);
          y += v / 240;
          tl += 1 / 240;
        }
        // the curve starts from the previous frame's camera (T, Tv are still those), so this frame
        // already moves on: starting it at this frame would hold the camera still for one frame
        this.arrive = { t0: this.tau - dt, T0: this.T, V0: this.Tv, dur: tl + tr.settle + dt, zoom0: this.zoom };
      }
    }
    if (this.phase === 'arrive') {
      const floor = this.worldY + yLand;
      if (!this.settled && this.y <= floor) {
        this.y = floor;
        if (this.landedAt === null) {
          this.landedAt = this.tau;
          landed = true;
        }
        if (this.bouncesLeft > 0 && -this.v > 0.5) {
          this.v = -this.v * tr.restitution;
          this.bouncesLeft--;
        } else {
          this.v = 0;
          this.settled = true;
        }
      }
    }
    const home = this.target0 + this.worldY;
    // camera distance: in close while leaving and falling, back to the usual view on the arrival
    this.zoom = 1 + (tr.close - 1) * smooth(this.tau / tr.closeIn);
    if (this.arrive) {
      // camera target arriving: cubic from (T0, V0) to (home, speed 0) over `dur`
      const { t0, T0, V0, dur } = this.arrive;
      const u = Math.min(1, (this.tau - t0) / dur);
      const h00 = 2 * u ** 3 - 3 * u ** 2 + 1;
      const h10 = u ** 3 - 2 * u ** 2 + u;
      const h01 = -2 * u ** 3 + 3 * u ** 2;
      this.T = h00 * T0 + h10 * dur * V0 + h01 * home;
      // the camera stays close until the ball lands, then pulls back to the usual distance
      const back = this.landedAt === null ? 0 : (this.tau - this.landedAt) / tr.pullBack;
      this.zoom = this.arrive.zoom0 + (1 - this.arrive.zoom0) * smooth(back);
      if (u >= 1 && back >= 1 && this.settled) this.phase = 'done';
    } else {
      // camera target leaving: follow the ball down (never above the usual view of the old island)
      // on a spring with feed-forward of the ball's speed
      const ballD = this.y + tr.follow;
      const D = Math.min(home, ballD);
      const Dv = D < home ? Math.min(0, this.v) : 0;
      const w = tr.spring;
      const a = w * w * (D - this.T) + 2 * w * (Dv - this.Tv);
      this.Tv += a * dt;
      this.T += this.Tv * dt;
    }
    const f = forwardAt(this.tau, tr);
    // streaks: fade in while leaving the old island, out on the arrival
    const streaks = !tr.streaks ? 0 : Math.min(1, Math.max(0, (-this.y - 1) / 3)) * (this.landedAt === null ? 1 : Math.max(0, 1 - (this.tau - this.landedAt) / 0.4));
    // ball, camera target and island: [sideways, height, forward]; the camera target follows the ball
    // forward; zoom: camera distance from its target, times the usual one
    return {
      ball: [0, this.y, f],
      targetY: this.T,
      targetF: f,
      zoom: this.zoom,
      worldY: this.worldY,
      worldF: this.worldF,
      swap,
      landed,
      done: this.phase === 'done',
      air: this.settled ? 0 : Math.min(1, Math.abs(this.v) / 3 + (this.phase === 'arrive' ? 0 : 0.6)),
      streaks,
      speed: this.v,
    };
  }
}
