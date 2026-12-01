// Floating 3D garden: parameters and pure per-frame mappings (song time t ->
// shape values). No hidden state, so pause / seek / reload give the same picture.
//   bass   -> spectrum mountain: a grid of cuboid columns, low bands in the centre
//   piano  -> the existing 3-ring disc (particles), floating around the mountain
//   record -> base disc, rotation locked to the beat grid
//   drums  -> beams of light falling from the sky round the record, landing on a plane just below it
//             with a ripple; thickness / colour / texture per drum piece, runs of hits in a row

import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { eventEnvelope } from '../data/EventTrack.js';
import { perceive } from './perceive.js';

const RECORD_THICKNESS = 0.05;
export const RECORD_BOTTOM = -RECORD_THICKNESS; // y_r: the record's underside (its top is y = 0)
export const BEAM_PIECES = ['kick', 'snare', 'toms', 'hh', 'ride', 'crash'];

export const GARDEN = {
  mountain: {
    radius: 0.72, // grid footprint radius
    pitch: 0.1, // column spacing
    width: 0.082, // column side
    baseHeight: 0.06, // every column, silent
    profileHeight: 0.32, // static mountain shape (centre)
    specHeight: 0.75, // spectrum contribution (centre)
    bandJitter: 0.6, // +- bands per column, so a ring is not uniform
    radialPower: 1.0, // band = (r / radius)^p * maxBand
    maxBand: 15, // outermost band: higher bands (> MIDI 54) are rarely active in the bass stem
    color: [1.0, 0.42, 0.16],
  },
  // ball on the summit of the mountain (world units, seconds)
  ball: {
    radius: 0.135, // (0.09 until 2026-11-13: the student made it 50 % bigger)
    footprint: 0.21, // columns within this distance of the axis carry the ball (centre + 2 rings, so it is never sunk)
    gravity: 5.0, // floaty
    maxLaunch: 2.6, // m/s cap on the throw (max hop ~ v^2 / 2g = 0.68)
    restitution: 0.35,
    substep: 1 / 480,
    warmup: 4, // s re-simulated after a seek
    spin: 1.6, // rad/s self rotation, always
    spinTilt: 0.45, // rad, tilt of the spin axis
    color: [0.3, 0.62, 1.0], // blue
  },
  record: {
    radius: 1.55,
    thickness: RECORD_THICKNESS,
    labelRadius: 0.3,
    beatsPerTurn: 16, // 4 bars (8 s at 120 BPM) per turn; was 4 (1 bar), too fast
    grooves: 22, // groove lines per unit radius
  },
  piano: { discLift: 0.34, discTilt: 0.12, texSize: 256 },
  vocal: {
    center: [0, 0.45, 0], // on the garden axis, around the mountain
    tilt: [0.95, 0.0, -0.35], // Euler xyz (rad): offset from the garden axis
    radius: 1.9,
    tube: 0.008, // tube radius when silent
    tubeLevel: 0.018, // extra tube radius at full level
    wave: 0.05, // contour amplitude per AS band (fraction of radius)
    spin: (2 * Math.PI) / 90, // rad/s turn of the tilted ring around the garden axis (90 s per turn)
    tumble: (2 * Math.PI) / 45, // rad/s turn around the horizontal axis (45 s per turn)
    waveSpeed: 0.25, // rad/s phase drift of the contour harmonics
    pitchLift: 0.012, // ring height per semitone from the median vocal pitch
    color: [0.72, 0.58, 1.0], // light purple
  },
  // the second singer of a duet (deep layer): the same ring tilted and turning the other way, bright red
  // (the student's choice, 2026-11-12; the kick beams' red is 1.0 0.16 0.22, in another place and shape)
  vocal2Color: [1.0, 0.2, 0.25],
  // drums (tuned by eye). Times in s, lengths in world units.
  drums: {
    // Every drum hit is a beam of light falling from the sky (y = `sky`) at `fallSpeed`, timed to land
    // exactly at the hit on an invisible plane `drop` below the record's underside (so it starts falling
    // a little before the hit: no visual lag). On landing it stands as a column of light that fades
    // (tau) and sends a ripple across the plane. Beams land round the record, outside its edge, each
    // piece in its own sector (deg round the vertical axis, 90 = towards the camera; radius range). The
    // beams keep their place in the view: their frame turns with the camera's orbit, not with the record. Hits of one piece less than `runGap` s apart land one `step` further along a straight
    // line (reflected at the sector's edges), so a dense run draws a row of beams lighting up in order;
    // after a pause a new row starts at a new spot. Pieces differ in width, colour and texture.
    beams: {
      sky: 5,
      drop: 0.6,
      fallSpeed: 18, // units/s: ~0.3 s from the sky to the plane
      bolt: 1.4, // length of the falling beam
      column: 3.2, // height of the standing column after landing
      runGap: 0.4,
      attack: 0.006,
      gain: 0.55, // overall beam brightness (additive, under bloom)
      // impact: a flash pops where a beam lands (size = flash x width, width capped at 0.16, fades with flashTau), and `bits`
      // particles (per piece) burst out sideways, then float up and fade over `life` s
      // density: a piece hit more often per second (over the song) than its `rate` here is dimmed by
      // (rate / songRate)^power, never below `floor`, so a busy song is not brighter overall; never brightened.
      // Reference rates: Stop This Flame (hits/s after the minStrength thresholds), which stays unchanged.
      density: { power: 0.90, floor: 0.35, rate: { kick: 1.62, snare: 1.06, toms: 1.36, hh: 4.75, ride: 0.8, crash: 0.14 } },
      impact: { flash: 7, flashTau: 0.1, pop: 0.6, life: 1.6, spread: 0.35, spreadTau: 0.25, rise: 0.3, size: 0.06 },
      pieces: {
        // the camera looks from 90 deg: crash in front, the other five on the two sides (left ~180 deg,
        // right ~0 deg), reaching back into the depth (up to ~40 deg past the side) but none behind,
        // 12 deg gaps between neighbouring pieces
        // radii 0.5 further out since 2026-11-12 (the student: more room round the garden; the string ring now
        // reaches 2.40, 2.6 swinging): was 2.4..3.6, crash 2.3..3.0
        snare: { sector: [132, 156], r: [2.9, 4.1], width: 0.08, tau: 0.25, ripple: 0.5, rippleLife: 0.6, step: 0.16, bits: 8, texture: 'spiral' },
        hh: { sector: [168, 192], r: [2.9, 4.1], width: 0.025, tau: 0.12, ripple: 0.22, rippleLife: 0.35, step: 0.1, bits: 3, texture: 'sharp' },
        // (toms further out again, 2026-11-12: the student moved the green beams outwards)
        toms: { sector: [204, 228], r: [3.6, 4.8], width: 0.1, tau: 0.35, ripple: 0.55, rippleLife: 0.9, step: 0.16, bits: 8, texture: 'core' },
        kick: { sector: [-24, 12], r: [2.9, 4.1], width: 0.14, tau: 0.3, ripple: 0.7, rippleLife: 0.8, step: 0.18, bits: 10, texture: 'core' },
        ride: { sector: [24, 48], r: [2.9, 4.1], width: 0.04, tau: 0.25, ripple: 0.3, rippleLife: 0.5, step: 0.12, bits: 4, texture: 'core' },
        crash: { sector: [65, 115], r: [2.8, 3.5], width: 0.35, tau: 1.0, ripple: 1.4, rippleLife: 1.6, step: 0.3, bits: 18, texture: 'haze' },
      },
    },
    // kick: after landing, the kick column throbs like an under-damped second-order system (mass-spring-
    // damper) hit by the kick: width x (1 + throb x h(tau) / h_max), h(tau) = e^(-zeta w tau) sin(w_d tau),
    // w = 2 pi f, w_d = w sqrt(1 - zeta^2)
    kick: {
      freq: 8, // Hz: first maximum ~27 ms after the hit
      zeta: 0.25, // damping ratio: 2-3 rebounds, settled in ~0.4 s
      throb: 0.6,
      ballImpulse: 0.9, // m/s per unit strength, only while the ball touches the summit
      ballImpulseMax: 1.5,
    },
  },
  // the original view (above the record, looking slightly down on the garden), pulled back ~1.35x so
  // the beams on the sides are in the frame
  // autoRotate off (the student's choice, 2026-11-12): the camera stays where it is unless dragged; the garden's
  // parts keep their own turning. (On before, from the first WebGL scene: an orbit of 3 deg/s at 120 Hz.)
  // 2026-11-12: pulled back another 15 % (was [0, 2.4, 6.6]; the beams moved out), the same angle
  camera: { position: [0, 2.7, 7.59], target: [0, 0.4, 0], autoRotate: false },
};

function hash01(a, b) {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// static column layout: hex-ish square grid clipped to the footprint circle.
// Each column: x, z, r (0..1 of the radius), band (continuous, 0 = centre), static height
export function mountainColumns(m = GARDEN.mountain, bands = BASS_SPECTRUM.bands) {
  const cols = [];
  const n = Math.ceil(m.radius / m.pitch);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const x = i * m.pitch;
      const z = j * m.pitch;
      const r = Math.hypot(x, z) / m.radius;
      if (r > 1) continue;
      const h = hash01(i + 0.37, j - 0.71);
      const jitter = (2 * hash01(j + 3.1, i + 7.3) - 1) * m.bandJitter;
      const band = Math.min(bands - 1, Math.max(0, Math.pow(r, m.radialPower) * Math.min(m.maxBand, bands - 1) + jitter));
      const shape = Math.pow(1 - r, 1.6);
      cols.push({ x, z, r, band, shape, rest: m.baseHeight + m.profileHeight * shape * (0.6 + 0.4 * h) });
    }
  }
  return cols;
}

// linear interpolation in a band array at a continuous band index
export function bandAt(levels, b) {
  const i = Math.min(levels.length - 2, Math.floor(b));
  const f = b - i;
  return levels[i] * (1 - f) + levels[i + 1] * f;
}

// height of one column for a band level s
export const columnHeight = (c, s, m = GARDEN.mountain) => c.rest + m.specHeight * s * (0.55 + 0.45 * c.shape);

// column heights and brightness for one frame of spectrum levels (0..1 per band). gamma: the brightness curve
// (perceive.js): the brightness only, the heights follow the levels as they are
export function mountainFrame(cols, levels, m = GARDEN.mountain, out = { height: null, glow: null }, gamma = 1) {
  out.height ??= new Float32Array(cols.length);
  out.glow ??= new Float32Array(cols.length);
  cols.forEach((c, k) => {
    const s = bandAt(levels, c.band);
    out.height[k] = columnHeight(c, s, m);
    out.glow[k] = perceive(s, gamma);
  });
  return out;
}

// Ball on the summit: rests on the highest central column, is carried up when
// the columns rise (so a sudden bass peak throws it), then flies and falls under
// gravity and bounces softly. State is integrated in small fixed substeps; after
// a seek it is rebuilt by re-simulating the last `warmup` seconds from rest, so
// any song time gives (nearly) the same picture.
export class SummitBall {
  // surface(t) -> summit height under the ball at song time t
  // lift(t): extra height under the ball that does not throw it by itself (kick shock wave);
  // kicks: EventTrack of kick onsets, each gives an upward impulse while the ball touches the summit
  constructor(surface, b = GARDEN.ball, { lift = null, kicks = null, k = GARDEN.drums.kick } = {}) {
    this.surface = surface;
    this.b = b;
    this.lift = lift;
    this.kicks = kicks;
    this.k = k;
    this.reset(0);
  }

  reset(t) {
    const t0 = Math.max(0, t - this.b.warmup);
    this.t = t0;
    this.ground = this.surface(t0);
    this.liftPrev = this.lift ? this.lift(t0) : 0;
    this.y = this.ground + (this.lift ? this.lift(t0) : 0) + this.b.radius;
    this.v = 0;
    this.step(t);
  }

  step(t1) {
    const { gravity, maxLaunch, restitution, radius, substep } = this.b;
    const n = Math.ceil((t1 - this.t) / substep);
    if (n <= 0) return this;
    const h = (t1 - this.t) / n;
    for (let i = 1; i <= n; i++) {
      const ta = this.t + h * (i - 1);
      const tb = this.t + h * i;
      const g1 = this.surface(tb);
      const vs = (g1 - this.ground) / h; // surface speed (spectrum only)
      const lift = this.lift ? this.lift(tb) : 0;
      const touching = this.y - (this.ground + this.liftPrev + radius) < 0.01;
      this.ground = g1;
      this.liftPrev = lift;
      if (this.kicks && touching) {
        // kick from the ground: upward impulse proportional to strength, capped
        for (const e of this.kicks.inRange(ta + 1e-9, tb)) {
          this.v = Math.max(this.v, 0) + Math.min(this.k.ballImpulseMax, this.k.ballImpulse * e.strength);
        }
      }
      this.v -= gravity * h;
      this.y += this.v * h;
      const floor = g1 + lift + radius;
      if (this.y <= floor) {
        this.y = floor;
        // bounce softly, or ride the rising surface (that is what launches it)
        if (this.v < 0) {
          const bounce = -this.v * restitution;
          this.v = bounce > 0.05 ? bounce : 0;
        }
        this.v = Math.min(maxLaunch, Math.max(this.v, vs));
      }
    }
    this.t = t1;
    return this;
  }

  // height above the resting position (for glow)
  get air() {
    return this.y - this.ground - this.liftPrev - this.b.radius;
  }
}

// record rotation (rad) and beat pulse (1 at each beat, decays within the beat)
// barPos (optional, bars from the downbeats): the turn is then locked to the bar, so a fixed
// point of the record passes the camera at the same place every turn (4/4: beatsPerTurn 4 = 1 bar per turn)
export function recordFrame(beatPos, r = GARDEN.record, barPos = null) {
  const frac = beatPos - Math.floor(beatPos);
  const turns = barPos === null ? beatPos / r.beatsPerTurn : (barPos * 4) / r.beatsPerTurn;
  return { angle: 2 * Math.PI * turns, pulse: Math.exp(-frac / 0.12), beat: Math.floor(beatPos) };
}

// the second vocal ring's parameters: the first one's, tilted and turning the other way
export function vocal2Params(color = GARDEN.vocal2Color, v = GARDEN.vocal) {
  return { ...v, tilt: [-v.tilt[0], v.tilt[1], -v.tilt[2]], spin: -v.spin, tumble: -v.tumble, waveSpeed: -v.waveSpeed, color };
}

// vocal ring inputs at t for one vocal stem ('vocals', or 'vocals2' of a duet). pitchMedian: the pitch the
// ring's height is measured from (a duet: the two singers' common reference, so a sung interval is the
// difference of the two rings' heights). glowLevel, glowEnv: the level and the envelope as they drive the ring's
// brightness (through the brightness curve `gamma`); the tube's thickness and the contour use `level` itself
export function vocalFrame(t, sampler, pitchMedian, v = GARDEN.vocal, stem = 'vocals', gamma = 1) {
  const level = sampler.sample(stem, 'level', t);
  const env = sampler.sample(stem, 'env_fast', t);
  const pitch = sampler.sample(stem, 'pitch_midi', t);
  const conf = sampler.sample(stem, 'pitch_conf', t);
  const semis = Math.max(-12, Math.min(12, pitch - pitchMedian)) * Math.min(1, conf * 1.5) * level;
  const amps = [1, 2, 3, 4, 5, 6].map((k) => sampler.sample(stem, `as_a${k}`, t) * level);
  return { level, env, glowLevel: perceive(level, gamma), glowEnv: perceive(env, gamma), semis, lift: semis * v.pitchLift, amps, phase: t * v.waveSpeed, spin: t * v.spin, tumble: t * v.tumble };
}

// ---------------- drum layers ----------------

// an element is shown only while its stem sounds (the student, 2026-11-13: silent, as in a quiet passage or
// muted, it is not seen at all; the summit ball and the record always are). present(): the element's own
// driving value was above `threshold` within the last `hold` s of song time (short gaps between notes do not
// make it flicker); fade(): its visibility moving towards that, in real time
export const PRESENCE = { threshold: 0.02, hold: 1.5, fadeIn: 0.25, fadeOut: 0.8 };

export class Presence {
  constructor(p = PRESENCE) {
    this.p = p;
    this.last = -Infinity; // song time of the last sound
    this.value = 0; // 0 hidden .. 1 shown
    this.want = false; // it sounds (within the hold)
  }

  // active: the element's driving value at song time t; dt: real seconds since the last frame
  update(active, t, dt) {
    if (this.last > t) this.last = -Infinity; // a seek back: what came before is not known
    if (active > this.p.threshold) this.last = t;
    return this.fade(t - this.last <= this.p.hold, dt);
  }

  fade(want, dt) {
    this.want = want;
    this.value = want ? Math.min(1, this.value + dt / this.p.fadeIn) : Math.max(0, this.value - dt / this.p.fadeOut);
    return this.value;
  }

  // after a seek or a song change: shown at once if the element sounds there (no fade from nothing)
  reset() {
    this.last = -Infinity;
    this.value = 0;
  }
}

// kick resonance: impulse response of an under-damped second-order system (mass-spring-damper),
// h(tau) = e^(-zeta w tau) sin(w_d tau) for tau >= 0. Course link: second-order resonant system.
export function kickImpulse(tau, k = GARDEN.drums.kick) {
  if (tau <= 0) return 0;
  const w = 2 * Math.PI * k.freq;
  const wd = w * Math.sqrt(1 - k.zeta * k.zeta);
  return Math.exp(-k.zeta * w * tau) * Math.sin(wd * tau);
}

// time of the first maximum of kickImpulse
export function kickPeakTime(k = GARDEN.drums.kick) {
  const w = 2 * Math.PI * k.freq;
  const wd = w * Math.sqrt(1 - k.zeta * k.zeta);
  return Math.atan2(wd, k.zeta * w) / wd;
}

// continuous bar count from the downbeat list (bar i starts at downbeats[i]; extrapolated
// outside the list with the nearest bar length)
export function barPos(downbeats, t) {
  const d = downbeats;
  const n = d.length;
  if (n < 2) return 0;
  let i;
  if (t < d[0]) i = 0;
  else if (t >= d[n - 1]) i = n - 2;
  else {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (d[mid] <= t) lo = mid;
      else hi = mid;
    }
    i = lo;
  }
  return i + (t - d[i]) / (d[i + 1] - d[i]);
}

// ---- drum beams ----

// landing spots of one piece's hits: runs of hits (< runGap apart) step along a straight line inside the
// piece's sector, reflected at its edges; each run starts at a hashed spot with a hashed direction.
// Returns [x, z] per hit (world, round the vertical axis).
export function beamSpots(times, p, runGap, seed = 0) {
  const out = [];
  let u = 0.5;
  let v = 0.5;
  let du = 0;
  let dv = 0;
  const a0 = (p.sector[0] * Math.PI) / 180;
  const a1 = (p.sector[1] * Math.PI) / 180;
  const arcLen = ((a1 - a0) * (p.r[0] + p.r[1])) / 2; // sector size in world units, to make `step` metric
  const radLen = p.r[1] - p.r[0];
  const reflect = (x, d) => (x < 0 ? [-x, -d] : x > 1 ? [2 - x, -d] : [x, d]);
  times.forEach((t, n) => {
    if (n === 0 || t - times[n - 1] > runGap) {
      u = hash01(seed + 0.31, n);
      v = hash01(seed + 0.53, n);
      const a = 2 * Math.PI * hash01(seed + 0.77, n);
      du = arcLen ? (p.step * Math.cos(a)) / arcLen : 0;
      dv = radLen ? (p.step * Math.sin(a)) / radLen : 0;
    } else {
      [u, du] = reflect(u + du, du);
      [v, dv] = reflect(v + dv, dv);
    }
    const ang = a0 + u * (a1 - a0);
    const r = p.r[0] + v * radLen;
    out.push([r * Math.cos(ang), r * Math.sin(ang)]);
  });
  return out;
}

// per-piece brightness factor from how often the piece is hit over the whole song (hits/s over the span
// from the first to the last drum hit of any piece): 1 up to the reference rate, then dimmed
export function densityDim(tracks, d) {
  const times = Object.values(tracks).flatMap((tr) => tr.events.map((e) => e.t));
  const span = times.length > 1 ? Math.max(...times) - Math.min(...times) : 0;
  return Object.fromEntries(Object.entries(tracks).map(([piece, tr]) => {
    const rate = span > 0 ? tr.events.length / span : 0;
    const ref = d.rate[piece] ?? Infinity;
    return [piece, rate > ref ? Math.max(d.floor, (ref / rate) ** d.power) : 1];
  }));
}

// all beams of all pieces, sorted by time: { t, s, piece, x, z }. A beam's brightness `a` is its hit's strength
// through the brightness curve (gamma, perceive.js) × its piece's density factor (not through the curve)
export class BeamTrack {
  constructor(tracks, b = GARDEN.drums.beams, gamma = 1) {
    this.b = b;
    this.gamma = gamma;
    this.events = [];
    Object.entries(tracks).forEach(([piece, track], pi) => {
      const settings = b.pieces[piece];
      const spots = beamSpots(track.events.map((e) => e.t), settings, b.runGap, settings.seed ?? pi * 3.3);
      track.events.forEach((e, n) => this.events.push({ t: e.t, s: Math.min(e.strength, 1.5), piece, x: spots[n][0], z: spots[n][1] }));
    });
    this.autoDim = densityDim(tracks, b.density);
    this.dim = { ...this.autoDim };
    for (const e of this.events) e.a = perceive(e.s, this.gamma) * this.dim[e.piece]; // brightness of the beam and its impact
    this.events.sort((a, c) => a.t - c.t);
    this.times = Float64Array.from(this.events, (e) => e.t);
    const fall = (b.sky - b.drop) / b.fallSpeed;
    const life = Math.max(b.impact.life, ...Object.values(b.pieces).map((p) => Math.max(6 * p.tau, p.rippleLife)));
    this.window = [fall + 0.01, life]; // events this far after / before t can be visible
  }

  // manual brightness factor for one piece (the tuning panel), in place of its density factor
  setDim(piece, v) {
    this.dim[piece] = v;
    for (const e of this.events) if (e.piece === piece) e.a = perceive(e.s, this.gamma) * v;
  }

  // the brightness curve (the tuning panel), live
  setCurve(gamma) {
    this.gamma = gamma;
    for (const e of this.events) e.a = perceive(e.s, gamma) * this.dim[e.piece];
  }

  countUpTo(t) {
    let lo = 0;
    let hi = this.times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // index range of the events that may be visible at t: still falling (up to `fall` s ahead) or
  // recently landed
  near(t) {
    return [this.countUpTo(t - this.window[1]), this.countUpTo(t + this.window[0])];
  }
}

// visible beam segments, ripples, impact flashes and floating particles at t. Heights are relative to
// the landing plane (0) upwards. Beam: { piece, x, z, y0, y1, width, alpha, landed }; ripple: { piece, x,
// z, radius, alpha }; glow (flash or particle): { piece, x, y, z, size, alpha }.
export function beamsAt(track, t, k = GARDEN.drums.kick, audible = null) {
  const b = track.b;
  const im = b.impact;
  const top = b.sky - b.drop; // the sky above the plane
  const hmax = kickImpulse(kickPeakTime(k), k);
  const beams = [];
  const ripples = [];
  const glows = [];
  const [i0, i1] = track.near(t);
  for (let i = i0; i < i1; i++) {
    const e = track.events[i];
    const p = b.pieces[e.piece];
    if (audible && p.event && !audible(p.event.stem)) continue;
    const age = t - e.t;
    if (age < 0) {
      // falling: the head reaches the plane exactly at the hit
      const head = -age * b.fallSpeed;
      if (head >= top) continue;
      beams.push({ piece: e.piece, x: e.x, z: e.z, y0: head, y1: Math.min(top, head + b.bolt), width: p.width, alpha: e.a, landed: false });
      continue;
    }
    const env = eventEnvelope(age, b.attack, p.tau);
    if (env > 0.01) {
      let w = p.width * (0.5 + 0.5 * env);
      if (p.throb ?? e.piece === 'kick') w *= 1 + k.throb * Math.max(-0.8, kickImpulse(age, k) / hmax); // second-order throb
      beams.push({ piece: e.piece, x: e.x, z: e.z, y0: 0, y1: b.column, width: w, alpha: e.a * env, landed: true });
    }
    const q = age / p.rippleLife;
    if (q < 1) ripples.push({ piece: e.piece, x: e.x, z: e.z, radius: p.ripple * (1 - (1 - q) ** 3), alpha: e.a * (1 - q) ** 2 });
    // impact flash: pops (overshoot) and fades fast
    const fl = eventEnvelope(age, b.attack, im.flashTau);
    if (fl > 0.01) glows.push({ piece: e.piece, x: e.x, y: 0.02, z: e.z, size: im.flash * Math.min(p.width, 0.16) * (1 + im.pop * Math.exp(-age / 0.05)), alpha: e.a * fl });
    // floating particles: burst out sideways (eased), then drift up, fading
    if (age < im.life) {
      const fade = (1 - age / im.life) ** 1.5 * Math.min(1, age / 0.03);
      const out = 1 - Math.exp(-age / im.spreadTau);
      for (let j = 0; j < p.bits; j++) {
        const a = 2 * Math.PI * hash01(i, j + 0.17);
        const reach = im.spread * (0.4 + 0.6 * hash01(i, j + 0.43)) * Math.max(1, p.width * 6);
        const rise = im.rise * (0.5 + hash01(i, j + 0.71));
        glows.push({
          piece: e.piece,
          x: e.x + Math.cos(a) * reach * out,
          y: 0.03 + rise * age + 0.05 * Math.sin(3 * age + 6 * hash01(i, j + 0.9)),
          z: e.z + Math.sin(a) * reach * out,
          size: im.size * (0.7 + 0.6 * hash01(i, j + 0.29)),
          alpha: e.a * fade,
        });
      }
    }
  }
  return { beams, ripples, glows };
}
