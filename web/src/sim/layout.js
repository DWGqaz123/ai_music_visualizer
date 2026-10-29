// Assigns every particle to a stem (by config share) and builds the two static
// data textures read by the simulation and render shaders:
//   attrib: r = roleId, g = stemIndex, b = seed (0..1), a = rank within stem (0..1)
//   base:   core: xyz = rest position in the unit ball, w = 0
//           disc: (angle, ring index, radial jitter, height jitter)

// particle roles; stems with any other role (e.g. drums: 'dots') get no particles
export const ROLES = { core: 0, disc: 2, ribbon: 3, halo: 4 };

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

function unitSphere(rand) {
  const z = 2 * rand() - 1;
  const a = 2 * Math.PI * rand();
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), z, r * Math.sin(a)];
}

// disc particles per ring (inner, middle, outer)
export const DISC_RING_SHARE = [0.3, 0.4, 0.3];

function basePosition(role, rand, rank) {
  if (role === ROLES.disc) {
    // not a position: (angle, ring index, radial jitter, height jitter); home(t) builds the ring
    let ring = 0;
    for (let acc = DISC_RING_SHARE[0]; rank >= acc && ring < DISC_RING_SHARE.length - 1; acc += DISC_RING_SHARE[++ring]);
    return [2 * Math.PI * rand(), ring, rand() - 0.5, rand() - 0.5];
  }
  const [x, y, z] = unitSphere(rand);
  switch (role) {
    case ROLES.core: {
      // dense centre: radius ~ u^(1/2) concentrates more than uniform-volume u^(1/3)
      const r = Math.sqrt(rand());
      return [x * r, y * r, z * r, 0];
    }
    default:
      return [x, y, z, 0];
  }
}

export function buildLayout(stems, size) {
  const n = size * size;
  const attrib = new Float32Array(n * 4);
  const base = new Float32Array(n * 4);
  const rand = mulberry32(322);
  const share = (st) => (st.role in ROLES ? st.share : 0);
  const total = stems.reduce((s, st) => s + share(st), 0);
  const counts = stems.map((st) => Math.floor((share(st) / total) * n));
  const last = counts.findLastIndex((c, i) => share(stems[i]) > 0);
  counts[last] += n - counts.reduce((a, b) => a + b, 0);

  let i = 0;
  stems.forEach((st, stemIndex) => {
    const role = ROLES[st.role];
    for (let k = 0; k < counts[stemIndex]; k++, i++) {
      const rank = k / counts[stemIndex];
      attrib.set([role, stemIndex, rand(), rank], i * 4);
      base.set(basePosition(role, rand, rank), i * 4);
    }
  });
  return { attrib, base, counts };
}
