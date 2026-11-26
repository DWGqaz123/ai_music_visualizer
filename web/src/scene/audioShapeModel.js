import { CatmullRomCurve3, Color, IcosahedronGeometry, InstancedMesh, LatheGeometry, Object3D, TubeGeometry, Vector2, Vector3 } from 'three';

const TAU = 2 * Math.PI;
const fraction = (n) => n - Math.floor(n);

function sparks(out, i, time, beat, level) {
  const seed = fraction(i * 0.61803398875);
  const angle = seed * TAU + time * (0.24 + (i % 4) * 0.036);
  const radius = 1.68 + (i % 7) * 0.13 + 0.24 * level;
  const twinkle = 0.5 + 0.5 * Math.sin(i * 2.17 + beat * 2.2);
  out.position.set(Math.cos(angle) * radius, Math.sin(angle * 2 + i) * (0.32 + 0.35 * seed), Math.sin(angle) * radius);
  out.rotation.set(angle, angle * 0.3, i);
  out.scale.setScalar(0.65 + seed * 0.65 + twinkle * 0.22 + level * 0.45);
  return 0.43 + twinkle * 0.57;
}

function crystals(out, i, time, beat, level) {
  const lane = i - 3;
  const spread = 0.41 + level * 0.12;
  const bob = Math.sin(beat * Math.PI / 2 + i * 0.85);
  const scale = 1.1 - Math.abs(lane) * 0.17;
  out.position.set(lane * spread, 0.55 - Math.abs(lane) * 0.17 + bob * 0.10, -0.12 * lane * lane);
  out.rotation.set(0.19 * bob, time * 0.52 + i * 0.56, -lane * (0.23 + 0.13 * level));
  out.scale.set(scale, scale * (1 + 0.32 * level), scale);
  return 0.66 + bob * 0.18 + 0.2 * level;
}

function waves(out, i, _time, beat, level) {
  const progress = fraction(beat / 6 + i / 7);
  const fade = Math.sin(progress * Math.PI);
  const spread = 0.77 + 0.42 * progress;
  out.position.set(0, level * 0.16 * fade, -2.15 + 4.2 * progress);
  out.rotation.set(0, 0, 0);
  out.scale.set(spread, 0.8 + 1.3 * level, 0.72 + 0.36 * level);
  return fade * (0.53 + 0.4 * (1 - progress));
}

function waveGeometry() {
  const points = Array.from({ length: 25 }, (_, i) => {
    const u = i / 24;
    const edge = (2 * u - 1) ** 2;
    return new Vector3((u - 0.5) * 5.35, 0.19 * Math.sin(u * TAU * 1.16), 0.48 * edge + 0.12 * Math.cos(u * TAU));
  });
  return new TubeGeometry(new CatmullRomCurve3(points), 40, 0.019, 5, false);
}

const models = {
  sparks: { count: 32, pose: sparks, geometry: () => new IcosahedronGeometry(0.048, 0) },
  crystals: { count: 7, pose: crystals, geometry: () => new LatheGeometry([
    new Vector2(0, -0.63), new Vector2(0.19, -0.34), new Vector2(0.25, 0.34), new Vector2(0, 0.88),
  ], 5) },
  waves: { count: 7, pose: waves, geometry: waveGeometry },
};

// Shared by the workbench and playback. Each pose depends only on song time and signal values.
export function createAudioShapeModel(shape, material) {
  const { count, pose, geometry } = models[shape];
  const mesh = new InstancedMesh(geometry(), material, count);
  mesh.frustumCulled = false;
  const transform = new Object3D();
  const color = new Color();
  function update(time = 0, beat = 0, level = 0) {
    for (let i = 0; i < count; i++) {
      const light = pose(transform, i, time, beat, level);
      transform.updateMatrix();
      mesh.setMatrixAt(i, transform.matrix);
      mesh.setColorAt(i, color.setScalar(light));
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
  }
  update();
  return { mesh, update };
}
