export const RIBBON_COLOR = '#82ead8';
export const RIBBON_HEIGHT = 1.15;
export const RIBBON_SEGMENTS = 48;

export function ribbonVertices(out, { length, width }, time = 0, level = 0) {
  for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
    const u = i / RIBBON_SEGMENTS;
    const phase = u * 7.6 - 2.5 * time;
    const x = (u - 0.5) * length;
    const y = (0.30 + 0.30 * level) * Math.sin(phase) + 0.09 * Math.sin(2 * phase + 0.6);
    const z = (0.19 + 0.20 * level) * Math.cos(phase + 0.5);
    const twist = Math.sin(phase + 0.4) * (0.65 + 0.45 * level);
    const half = width * (0.12 + 0.38 * Math.sin(u * Math.PI));
    const dy = half * Math.cos(twist);
    const dz = half * Math.sin(twist);
    const offset = i * 6;
    out[offset] = x;
    out[offset + 1] = y - dy;
    out[offset + 2] = z - dz;
    out[offset + 3] = x;
    out[offset + 4] = y + dy;
    out[offset + 5] = z + dz;
  }
}

export function ribbonSurface() {
  const positions = new Float32Array((RIBBON_SEGMENTS + 1) * 6);
  const uvs = new Float32Array((RIBBON_SEGMENTS + 1) * 4);
  const faces = new Uint16Array(RIBBON_SEGMENTS * 6);
  for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
    const u = i / RIBBON_SEGMENTS;
    uvs.set([u, 0, u, 1], i * 4);
    if (i < RIBBON_SEGMENTS) {
      const a = i * 2;
      faces.set([a, a + 2, a + 1, a + 1, a + 2, a + 3], i * 6);
    }
  }
  return { positions, uvs, faces };
}
