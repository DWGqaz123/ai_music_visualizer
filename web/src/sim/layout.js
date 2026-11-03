// Static layout of the piano ring particles, read by the simulation and render kernels: per particle
// (angle, ring index, radial jitter, height jitter); the kernels build the ring position from it.

// deterministic PRNG so layouts are identical across reloads
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// particles per ring (inner, middle, outer)
export const RING_SHARE = [0.3, 0.4, 0.3];

export function buildRingLayout(size) {
  const n = size * size;
  const base = new Float32Array(n * 4);
  const rand = mulberry32(322);
  for (let i = 0; i < n; i++) {
    const rank = i / n;
    let ring = 0;
    for (let acc = RING_SHARE[0]; rank >= acc && ring < RING_SHARE.length - 1; acc += RING_SHARE[++ring]);
    base.set([2 * Math.PI * rand(), ring, rand() - 0.5, rand() - 0.5], i * 4);
  }
  return { base };
}
