// Floating 3D garden: parameters and pure per-frame mappings (song time t ->
// shape values). No hidden state, so pause / seek / reload give the same picture.
//   bass   -> spectrum mountain: a grid of cuboid columns, low bands in the centre
//   piano  -> the existing 3-ring disc (particles), floating around the mountain
//   record -> base disc, rotation locked to the beat grid
//   drums  -> 3D orbs, one per drum-piece onset, each piece in its own space region
//   vocals -> one offset floating ring, contour from the vocal AS bands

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
    radius: 0.09,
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
    thickness: 0.05,
    labelRadius: 0.3,
    beatsPerTurn: 4,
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
  // ripples from each drum hit: `count` rings, `delay` s apart, expanding from the orb surface
  // to (1 + spread) x its radius over `life` s, fading as they grow
  ripple: { count: 2, delay: 0.08, life: 0.6, spread: 2.6, alpha: 0.9, width: 0.07 },
  // world-space regions [x0, x1, y0, y1, z0, z1] around the garden; size = orb radius
  orbs: {
    ride: { region: [-2.3, -0.7, 0.8, 2.0, -1.3, 1.3], step: 0.16, size: 0.052 },
    crash: { region: [-1.1, 1.1, 1.7, 2.5, -1.2, 0.8], step: 0.22, size: 0.178 },
    hh: { region: [0.7, 2.3, 0.8, 2.0, -1.3, 1.3], step: 0.13, size: 0.048 },
    snare: { region: [-2.3, -0.8, -0.9, 0.5, -1.3, 1.3], step: 0.17, size: 0.105 },
    kick: { region: [-1.2, 1.2, -1.0, -0.3, -0.6, 1.6], step: 0.2, size: 0.136 },
    toms: { region: [0.8, 2.3, -0.9, 0.5, -1.3, 1.3], step: 0.17, size: 0.095 },
  },
  camera: { position: [0, 1.9, 4.9], target: [0, 0.4, 0] },
};

// drum piece params for the 3D layer: the screen-space table (colour, envelope,
// thresholds) with region / step / size replaced by the 3D values
export function orbPieces(drumDots, orbs = GARDEN.orbs) {
  return Object.fromEntries(Object.entries(drumDots.pieces).map(([k, v]) => [k, { ...v, ...orbs[k] }]));
}

function hash01(a, b) {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// static column layout: hex-ish square grid clipped to the footprint circle.
// Each column: x, z, r (0..1 of the radius), band (continuous, 0 = centre), static height
export function mountainColumns(m = GARDEN.mountain, bands = 24) {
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

// column heights and brightness for one frame of spectrum levels (0..1 per band)
export function mountainFrame(cols, levels, m = GARDEN.mountain, out = { height: null, glow: null }) {
  out.height ??= new Float32Array(cols.length);
  out.glow ??= new Float32Array(cols.length);
  cols.forEach((c, k) => {
    const s = bandAt(levels, c.band);
    out.height[k] = columnHeight(c, s, m);
    out.glow[k] = s;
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
  constructor(surface, b = GARDEN.ball) {
    this.surface = surface;
    this.b = b;
    this.reset(0);
  }

  reset(t) {
    const t0 = Math.max(0, t - this.b.warmup);
    this.t = t0;
    this.ground = this.surface(t0);
    this.y = this.ground + this.b.radius;
    this.v = 0;
    this.step(t);
  }

  step(t1) {
    const { gravity, maxLaunch, restitution, radius, substep } = this.b;
    const n = Math.ceil((t1 - this.t) / substep);
    if (n <= 0) return this;
    const h = (t1 - this.t) / n;
    for (let i = 1; i <= n; i++) {
      const g1 = this.surface(this.t + h * i);
      const vs = (g1 - this.ground) / h; // surface speed
      this.ground = g1;
      this.v -= gravity * h;
      this.y += this.v * h;
      const floor = g1 + radius;
      if (this.y <= floor) {
        this.y = floor;
        // bounce softly, or ride the rising surface (that is what launches it)
        const bounce = -this.v * restitution;
        this.v = Math.min(maxLaunch, Math.max(bounce > 0.05 ? bounce : 0, vs));
      }
    }
    this.t = t1;
    return this;
  }

  // height above the resting position (for glow)
  get air() {
    return this.y - this.ground - this.b.radius;
  }
}

// record rotation (rad) and beat pulse (1 at each beat, decays within the beat)
export function recordFrame(beatPos, r = GARDEN.record) {
  const frac = beatPos - Math.floor(beatPos);
  return { angle: (2 * Math.PI * beatPos) / r.beatsPerTurn, pulse: Math.exp(-frac / 0.12), beat: Math.floor(beatPos) };
}

// vocal ring inputs at t
export function vocalFrame(t, sampler, pitchMedian, v = GARDEN.vocal) {
  const level = sampler.sample('vocals', 'level', t);
  const env = sampler.sample('vocals', 'env_fast', t);
  const pitch = sampler.sample('vocals', 'pitch_midi', t);
  const conf = sampler.sample('vocals', 'pitch_conf', t);
  const semis = Math.max(-12, Math.min(12, pitch - pitchMedian)) * Math.min(1, conf * 1.5) * level;
  const amps = [1, 2, 3, 4, 5, 6].map((k) => sampler.sample('vocals', `as_a${k}`, t) * level);
  return { level, env, semis, lift: semis * v.pitchLift, amps, phase: t * v.waveSpeed, spin: t * v.spin, tumble: t * v.tumble };
}

// ripple rings for the visible drum orbs at time t (bridges have no hit time and get none).
// Each ring: centre, radius, alpha (0..1), colour.
export function rippleLayout(dots, t, r = GARDEN.ripple) {
  const out = [];
  for (const d of dots) {
    if (d.t === undefined) continue;
    for (let j = 0; j < r.count; j++) {
      const p = (t - d.t - j * r.delay) / r.life;
      if (p < 0 || p >= 1) continue;
      const ease = 1 - (1 - p) ** 3; // fast out, slow settle: a struck surface
      out.push({
        x: d.x, y: d.y, z: d.z, color: d.color,
        radius: d.size * (1 + r.spread * ease),
        alpha: r.alpha * (1 - p) ** 2 * (j === 0 ? 1 : 0.55),
      });
    }
  }
  return out;
}
