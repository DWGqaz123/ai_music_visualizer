// MLS-MPM liquid sandbox (step 1 of docs/tasks/2026-10-28-webgpu-mpm-migration.md).
//
// The MPM kernels (clear grid, P2G x2, grid update, G2P) are adapted from the
// three.js example webgpu_compute_particles_fluid.html (r186, MIT License),
// which itself follows WebGPU-Ocean by matsuoka-601 (MIT License).
//
// Changes for Soundscape: no gravity; every particle has a home position in a
// static onion layout (bass core / piano disc / vocal ribbon / other halo) and
// a per-layer spring F = k (home - x) - c v added in G2P; key-triggered music
// impulses (kick shell, snare hit, spin) applied as smooth multi-frame forces
// with a speed limit; divergence monitor with automatic reset.

import * as THREE from 'three/webgpu';
import {
  Fn, If, Return, instancedArray, instanceIndex, uniform, uniformArray, attribute, float, clamp, struct,
  atomicStore, int, ivec3, array, vec3, atomicAdd, Loop, atomicLoad, max, pow, mat3, vec4, storage,
  exp, select, mix, length, varying,
} from 'three/tsl';
import { Inspector } from 'three/addons/inspector/Inspector.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import WebGPU from 'three/addons/capabilities/WebGPU.js';

const MAX_PARTICLES = 8192 * 32; // 262144
const GRID = 64;
const WORKGROUP = 64;
const FIXED_POINT = 1e7;
const STRUCT_FLOATS = 20; // vec3 -> 4 floats, mat3 -> 12 floats (WebGPU alignment)

// onion layers (domain [0,1]^3, centre 0.5); drums are a separate screen-space layer, not particles
// liquidity per layer (student decision 2026-10-29): bass most liquid, piano stiffest
// (keeps the sector rings readable), vocals medium, other halo loose like dust
const LAYERS = [
  { id: 'bass', share: 0.2, color: '#ff6a2a', k: 40, c: 4 },
  { id: 'piano', share: 0.2, color: '#dfe6ff', k: 160, c: 14 },
  { id: 'vocals', share: 0.2, color: '#ff8fc8', k: 80, c: 7 },
  { id: 'other', share: 0.28, color: '#8f8cff', k: 25, c: 2.5 },
];

const params = {
  particleCount: 8192 * 16, // 131k, 1 substep (student decision 2026-10-29)
  substeps: 1,
  particleRadius: 0.0026,
  stiffness: 3,
  restDensity: 4,
  viscosity: 0.1,
  springScale: 1,
  dampingScale: 1,
  kickStrength: 6,
  snareStrength: 8,
  spinStrength: 3,
  impulseTau: 0.15,
  maxSpeed: 1.5, // domain units / s
  gravity: false,
};

const stats = { fps: 0, maxSpeed: 0, maxDeviation: 0, nan: 0, resets: 0, simMs: null };
const statsEl = document.getElementById('stats');

if (!WebGPU.isAvailable()) {
  document.body.appendChild(WebGPU.getErrorMessage());
  throw new Error('No WebGPU support');
}

// ---------------------------------------------------------------- layout
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotX(p, a) {
  const [x, y, z] = p;
  return [x, y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
}

function rotZ(p, a) {
  const [x, y, z] = p;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
}

function homePoint(layer, rand) {
  const z = 2 * rand() - 1;
  const a = 2 * Math.PI * rand();
  const s = Math.sqrt(1 - z * z);
  const dir = [s * Math.cos(a), z, s * Math.sin(a)];
  switch (layer) {
    case 0: { // bass core
      const r = 0.1 * Math.pow(rand(), 0.45);
      return dir.map((d) => d * r);
    }
    case 1: { // piano disc: three rings, tilted towards the camera
      const ring = Math.floor(rand() * 3);
      const r = [0.13, 0.16, 0.19][ring] + (rand() - 0.5) * 0.02;
      const th = 2 * Math.PI * rand();
      return rotX([r * Math.cos(th), (rand() - 0.5) * 0.008, r * Math.sin(th)], 0.32);
    }
    case 2: { // vocal ribbon: tilted band
      const th = 2 * Math.PI * rand();
      const r = 0.235 + (rand() - 0.5) * 0.012;
      return rotZ(rotX([r * Math.cos(th), (rand() - 0.5) * 0.04, r * Math.sin(th)], 0.5), 0.6);
    }
    default: { // other: dust halo
      const r = 0.28 + 0.07 * rand();
      return dir.map((d) => d * r);
    }
  }
}

// any prefix of the particle list keeps the layer proportions (golden-ratio sequence)
function buildHomes() {
  const total = LAYERS.reduce((s, l) => s + l.share, 0);
  const cum = [];
  LAYERS.reduce((acc, l) => (cum.push(acc + l.share / total), acc + l.share / total), 0);
  const rand = mulberry32(322);
  const homes = new Float32Array(MAX_PARTICLES * 4);
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const u = (i * phi) % 1;
    let layer = cum.findIndex((c) => u < c);
    if (layer < 0) layer = LAYERS.length - 1; // u rounding past the last cumulative share
    const p = homePoint(layer, rand);
    homes.set([0.5 + p[0], 0.5 + p[1], 0.5 + p[2], layer], i * 4);
  }
  return homes;
}

// mass-weighted mean particles per grid cell of the home layout (a natural rest density)
function homeDensity(homes, n) {
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const key = (Math.floor(homes[i * 4] * GRID) * GRID + Math.floor(homes[i * 4 + 1] * GRID)) * GRID + Math.floor(homes[i * 4 + 2] * GRID);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let s1 = 0;
  let s2 = 0;
  for (const c of counts.values()) {
    s1 += c;
    s2 += c * c;
  }
  return s2 / s1;
}

// ---------------------------------------------------------------- setup
console.log('[mpm] module loaded');
const homes = buildHomes();
// rest density = mass-weighted particles per cell of the home layout, recalibrated when the count changes
const calibratedDensity = (n) => Math.round(homeDensity(homes, n) * 2) / 2;
params.restDensity = calibratedDensity(params.particleCount);
const particleArray = new Float32Array(MAX_PARTICLES * STRUCT_FLOATS);
function resetParticles() {
  particleArray.fill(0);
  for (let i = 0; i < MAX_PARTICLES; i++) particleArray.set(homes.subarray(i * 4, i * 4 + 3), i * STRUCT_FLOATS);
}
resetParticles();

const particleBuffer = instancedArray(particleArray, struct({
  position: { type: 'vec3' },
  velocity: { type: 'vec3' },
  C: { type: 'mat3' },
}));
const homeBuffer = instancedArray(homes, 'vec4');
const cellCount = GRID ** 3;
const cellBuffer = instancedArray(cellCount, struct({
  x: { type: 'int', atomic: true },
  y: { type: 'int', atomic: true },
  z: { type: 'int', atomic: true },
  mass: { type: 'int', atomic: true },
}));
const cellBufferFloat = instancedArray(cellCount, 'vec4');

const u = {
  gridSize: uniform(new THREE.Vector3(GRID, GRID, GRID)),
  count: uniform(params.particleCount, 'uint'),
  stiffness: uniform(params.stiffness),
  restDensity: uniform(params.restDensity),
  viscosity: uniform(params.viscosity),
  dt: uniform(1 / 60),
  time: uniform(0),
  gravity: uniform(0),
  k: uniformArray(LAYERS.map((l) => l.k), 'float'),
  c: uniformArray(LAYERS.map((l) => l.c), 'float'),
  springScale: uniform(1),
  dampingScale: uniform(1),
  colors: uniformArray(LAYERS.map((l) => new THREE.Color(l.color)), 'color'),
  kickT: uniform(-100),
  kickStrength: uniform(params.kickStrength),
  snareT: uniform(-100),
  snarePos: uniform(new THREE.Vector3(0.5, 0.8, 0.5)),
  snareStrength: uniform(params.snareStrength),
  spin: uniform(0),
  impulseTau: uniform(params.impulseTau),
  maxSpeed: uniform(params.maxSpeed),
  radius: uniform(params.particleRadius),
};

const encodeFixed = (f) => int(f.mul(FIXED_POINT));
const decodeFixed = (i) => float(i).div(FIXED_POINT);
const cellPtrOf = (c) => c.x.mul(int(GRID * GRID)).add(c.y.mul(int(GRID))).add(c.z);

// quadratic B-spline weights around a particle (shared by P2G and G2P)
function stencil(gridPosition) {
  const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
  const d = gridPosition.fract().sub(0.5).toConst('cellDiff');
  const w0 = float(0.5).mul(float(0.5).sub(d)).mul(float(0.5).sub(d));
  const w1 = float(0.75).sub(d.mul(d));
  const w2 = float(0.5).mul(float(0.5).add(d)).mul(float(0.5).add(d));
  return { cellIndex, weights: array([w0, w1, w2]).toConst('weights') };
}

function forEachCell(cellIndex, weights, gridPosition, body) {
  Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }) => {
    Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }) => {
      Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }) => {
        const weight = weights.element(gx).x.mul(weights.element(gy).y).mul(weights.element(gz).z);
        const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
        const cellDist = vec3(cellX).add(0.5).sub(gridPosition).toConst('cellDist');
        body({ weight, cell: cellBuffer.element(cellPtrOf(cellX)), cellPtr: cellPtrOf(cellX), cellDist });
      });
    });
  });
}

const clearGridKernel = Fn(() => {
  const cell = cellBuffer.element(instanceIndex);
  atomicStore(cell.get('x'), 0);
  atomicStore(cell.get('y'), 0);
  atomicStore(cell.get('z'), 0);
  atomicStore(cell.get('mass'), 0);
})().compute(cellCount).setName('clearGrid');

const p2g1Kernel = Fn(() => {
  const p = particleBuffer.element(instanceIndex);
  const pos = p.get('position').toConst('particlePosition');
  const vel = p.get('velocity').toConst('particleVelocity');
  const C = p.get('C').toConst('C');
  const gridPosition = pos.mul(u.gridSize).toVar();
  const { cellIndex, weights } = stencil(gridPosition);
  forEachCell(cellIndex, weights, gridPosition, ({ weight, cell, cellDist }) => {
    const velContrib = weight.mul(vel.add(C.mul(cellDist))).toConst('velContrib'); // particle mass = 1
    atomicAdd(cell.get('x'), encodeFixed(velContrib.x));
    atomicAdd(cell.get('y'), encodeFixed(velContrib.y));
    atomicAdd(cell.get('z'), encodeFixed(velContrib.z));
    atomicAdd(cell.get('mass'), encodeFixed(weight));
  });
})().compute(MAX_PARTICLES, [WORKGROUP, 1, 1]).setName('p2g1');

const p2g2Kernel = Fn(() => {
  const gridPosition = particleBuffer.element(instanceIndex).get('position').mul(u.gridSize).toVar();
  const { cellIndex, weights } = stencil(gridPosition);
  const density = float(0).toVar('density');
  forEachCell(cellIndex, weights, gridPosition, ({ weight, cell }) => {
    density.addAssign(decodeFixed(atomicLoad(cell.get('mass'))).mul(weight));
  });
  const volume = float(1).div(density);
  const pressure = max(0.0, pow(density.div(u.restDensity), 5.0).sub(1).mul(u.stiffness)).toConst('pressure');
  const stress = mat3(pressure.negate(), 0, 0, 0, pressure.negate(), 0, 0, 0, pressure.negate()).toVar('stress');
  const dudv = particleBuffer.element(instanceIndex).get('C').toConst('dudv');
  stress.addAssign(dudv.add(dudv.transpose()).mul(u.viscosity));
  const term = volume.mul(-4).mul(stress).mul(u.dt);
  forEachCell(cellIndex, weights, gridPosition, ({ weight, cell, cellDist }) => {
    const momentum = term.mul(weight).mul(cellDist).toConst('momentum');
    atomicAdd(cell.get('x'), encodeFixed(momentum.x));
    atomicAdd(cell.get('y'), encodeFixed(momentum.y));
    atomicAdd(cell.get('z'), encodeFixed(momentum.z));
  });
})().compute(MAX_PARTICLES, [WORKGROUP, 1, 1]).setName('p2g2');

const updateGridKernel = Fn(() => {
  const cell = cellBuffer.element(instanceIndex);
  const mass = decodeFixed(atomicLoad(cell.get('mass'))).toConst();
  If(mass.lessThanEqual(0), () => {
    Return();
  });
  const vx = decodeFixed(atomicLoad(cell.get('x'))).div(mass).toVar();
  const vy = decodeFixed(atomicLoad(cell.get('y'))).div(mass).toVar();
  const vz = decodeFixed(atomicLoad(cell.get('z'))).div(mass).toVar();
  const x = int(instanceIndex).div(int(GRID * GRID));
  const y = int(instanceIndex).div(int(GRID)).mod(int(GRID));
  const z = int(instanceIndex).mod(int(GRID));
  If(x.lessThan(int(1)).or(x.greaterThan(int(GRID - 2))), () => vx.assign(0));
  If(y.lessThan(int(1)).or(y.greaterThan(int(GRID - 2))), () => vy.assign(0));
  If(z.lessThan(int(1)).or(z.greaterThan(int(GRID - 2))), () => vz.assign(0));
  cellBufferFloat.element(instanceIndex).assign(vec4(vx, vy, vz, mass));
})().compute(cellCount).setName('updateGrid');

// smooth impulse envelope: 10 ms linear attack, exponential decay (applied over several frames)
const impulseEnv = (age) => select(age.lessThan(0), float(0),
  select(age.lessThan(0.01), age.div(0.01), exp(age.sub(0.01).negate().div(u.impulseTau))));

const g2pKernel = Fn(() => {
  const p = particleBuffer.element(instanceIndex);
  const pos = p.get('position').toVar('particlePosition');
  const gridPosition = pos.mul(u.gridSize).toVar();
  const vel = vec3(0).toVar();
  const { cellIndex, weights } = stencil(gridPosition);
  const B = mat3(0).toVar('B');
  forEachCell(cellIndex, weights, gridPosition, ({ weight, cellPtr, cellDist }) => {
    const wv = cellBufferFloat.element(cellPtr).xyz.mul(weight).toConst('weightedVelocity');
    B.addAssign(mat3(wv.mul(cellDist.x), wv.mul(cellDist.y), wv.mul(cellDist.z)));
    vel.addAssign(wv);
  });
  p.get('C').assign(B.mul(4));

  // --- external forces, in domain units (grid units / gridSize) ---
  vel.divAssign(u.gridSize);
  const home4 = homeBuffer.element(instanceIndex);
  const layer = int(home4.w);
  const home = home4.xyz;
  const k = u.k.element(layer).mul(u.springScale);
  const c = u.c.element(layer).mul(u.dampingScale);
  const acc = home.sub(pos).mul(k).sub(vel.mul(c)).toVar('acc'); // home spring

  const r = pos.sub(0.5).toConst('fromCentre');
  const radial = r.div(max(length(r), 1e-4)).toConst('radial');
  acc.addAssign(radial.mul(u.kickStrength.mul(impulseEnv(u.time.sub(u.kickT))))); // kick: shell push
  const d = pos.sub(u.snarePos);
  const local = exp(d.dot(d).negate().div(0.006));
  acc.addAssign(radial.mul(u.snareStrength.mul(impulseEnv(u.time.sub(u.snareT))).mul(local))); // snare: local
  acc.addAssign(vec3(r.z.negate(), 0, r.x).mul(u.spin)); // spin around the vertical axis
  acc.addAssign(vec3(0, -9.81, 0).mul(u.gravity));
  vel.addAssign(acc.mul(u.dt));

  // speed limit (keeps strong impulses from diverging)
  const speed = length(vel);
  If(speed.greaterThan(u.maxSpeed), () => {
    vel.mulAssign(u.maxSpeed.div(speed));
  });

  pos.addAssign(vel.mul(u.dt));
  pos.assign(clamp(pos, vec3(2 / GRID), vec3(1 - 2 / GRID)));
  vel.mulAssign(u.gridSize);
  p.get('position').assign(pos);
  p.get('velocity').assign(vel);
})().compute(MAX_PARTICLES, [WORKGROUP, 1, 1]).setName('g2p');

// indirect dispatch so the particle count can change without recompiling
const dispatch = [0, 1, 2].map(() => new THREE.IndirectStorageBufferAttribute(new Uint32Array([1, 1, 1]), 1));
const dispatchStorage = dispatch.map((b) => storage(b, 'uint', 3));
const workgroupKernel = Fn(() => {
  const groups = u.count.sub(1).div(WORKGROUP).add(1);
  dispatchStorage.forEach((s) => s.element(0).assign(groups));
})().compute(1);

// ---------------------------------------------------------------- scene
const renderer = new THREE.WebGPURenderer({ antialias: true, requiredLimits: { maxStorageBuffersInVertexStage: 2 } });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;
renderer.inspector = new Inspector();
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#05060a');
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.01, 10);
camera.position.set(0, 0.32, 1.25);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const geometry = BufferGeometryUtils.mergeVertices(new THREE.IcosahedronGeometry(1, 1).deleteAttribute('uv'));
const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.25, metalness: 0.0 });
material.positionNode = Fn(() => attribute('position').mul(u.radius).add(particleBuffer.element(instanceIndex).get('position')))();
// per-particle colour computed in the vertex stage (instanceIndex is a vertex-stage input)
material.colorNode = varying(Fn(() => {
  const layer = int(homeBuffer.element(instanceIndex).w);
  const speed = length(particleBuffer.element(instanceIndex).get('velocity')).div(GRID);
  return mix(u.colors.element(layer), vec3(1), clamp(speed.mul(1.2), 0, 0.8));
})());
const mesh = new THREE.Mesh(geometry, material);
mesh.count = params.particleCount;
mesh.position.set(-0.5, -0.5, -0.5);
mesh.frustumCulled = false;
scene.add(mesh);

// ---------------------------------------------------------------- controls
function setCount(n) {
  params.particleCount = n;
  mesh.count = n;
  u.count.value = n;
  params.restDensity = calibratedDensity(n);
  u.restDensity.value = params.restDensity;
}

function resetToHome() {
  resetParticles();
  particleBuffer.value.needsUpdate = true;
  stats.resets++;
}

function kick() {
  u.kickT.value = u.time.value;
}

function snare() {
  // random point on the outer layers, deterministic sequence
  const a = Math.random() * Math.PI * 2;
  const z = Math.random() * 2 - 1;
  const s = Math.sqrt(1 - z * z);
  u.snarePos.value.set(0.5 + 0.28 * s * Math.cos(a), 0.5 + 0.28 * z, 0.5 + 0.28 * s * Math.sin(a));
  u.snareT.value = u.time.value;
}

window.addEventListener('keydown', (e) => {
  if (e.repeat && e.code !== 'KeyR') return;
  if (e.code === 'KeyK') kick();
  else if (e.code === 'KeyS') snare();
  else if (e.code === 'KeyR') u.spin.value = params.spinStrength;
  else if (e.code === 'KeyH') resetToHome();
  else if (e.code === 'KeyG') {
    params.gravity = !params.gravity;
    u.gravity.value = params.gravity ? 1 : 0;
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyR') u.spin.value = 0;
});

const gui = renderer.inspector.createParameters('MPM');
gui.add(params, 'particleCount', 8192, MAX_PARTICLES, 8192).onChange(setCount);
gui.add(params, 'substeps', 1, 4, 1);
gui.add(params, 'particleRadius', 0.002, 0.01, 0.0002).onChange((v) => (u.radius.value = v));
gui.add(params, 'stiffness', 0, 50, 0.5).onChange((v) => (u.stiffness.value = v));
gui.add(params, 'restDensity', 0.5, 60, 0.5).onChange((v) => (u.restDensity.value = v));
gui.add(params, 'viscosity', 0, 1, 0.01).onChange((v) => (u.viscosity.value = v));
gui.add(params, 'springScale', 0, 4, 0.05).onChange((v) => (u.springScale.value = v));
gui.add(params, 'dampingScale', 0, 4, 0.05).onChange((v) => (u.dampingScale.value = v));
gui.add(params, 'kickStrength', 0, 40, 0.5).onChange((v) => (u.kickStrength.value = v));
gui.add(params, 'snareStrength', 0, 40, 0.5).onChange((v) => (u.snareStrength.value = v));
gui.add(params, 'spinStrength', 0, 20, 0.5);
gui.add(params, 'impulseTau', 0.03, 0.6, 0.01).onChange((v) => (u.impulseTau.value = v));
gui.add(params, 'maxSpeed', 0.2, 6, 0.1).onChange((v) => (u.maxSpeed.value = v));

// ---------------------------------------------------------------- loop
function simulate(frameDt) {
  const n = params.substeps;
  u.dt.value = frameDt / n;
  renderer.compute(workgroupKernel);
  for (let i = 0; i < n; i++) {
    renderer.compute(clearGridKernel);
    renderer.compute(p2g1Kernel, dispatch[0]);
    renderer.compute(p2g2Kernel, dispatch[1]);
    renderer.compute(updateGridKernel);
    renderer.compute(g2pKernel, dispatch[2]);
  }
}

// divergence monitor: read the particle buffer back periodically
let checking = false;
async function checkDivergence() {
  if (checking) return;
  checking = true;
  const n = params.particleCount;
  const buf = new Float32Array(await renderer.getArrayBufferAsync(particleBuffer.value, null, 0, n * STRUCT_FLOATS * 4));
  let maxV = 0;
  let maxDev = 0;
  let nan = 0;
  for (let i = 0; i < n; i++) {
    const o = i * STRUCT_FLOATS;
    const px = buf[o];
    if (!Number.isFinite(px) || !Number.isFinite(buf[o + 4])) {
      nan++;
      continue;
    }
    maxV = Math.max(maxV, Math.hypot(buf[o + 4], buf[o + 5], buf[o + 6]) / GRID);
    maxDev = Math.max(maxDev, Math.hypot(px - homes[i * 4], buf[o + 1] - homes[i * 4 + 1], buf[o + 2] - homes[i * 4 + 2]));
  }
  Object.assign(stats, { maxSpeed: maxV, maxDeviation: maxDev, nan });
  if (nan > 0) resetToHome(); // diverged: start again from home
  checking = false;
}

const timer = new THREE.Timer();
timer.connect(document);
let frames = 0;
let fpsT0 = performance.now();

function render() {
  timer.update();
  const dt = THREE.MathUtils.clamp(timer.getDelta(), 1e-5, 1 / 60);
  u.time.value += dt;
  simulate(dt);
  controls.update();
  renderer.render(scene, camera);

  frames++;
  const now = performance.now();
  if (now - fpsT0 > 500) {
    stats.fps = (frames * 1000) / (now - fpsT0);
    frames = 0;
    fpsT0 = now;
    checkDivergence();
  }
  statsEl.textContent =
    `particles ${params.particleCount}  substeps ${params.substeps}\n` +
    `fps ${stats.fps.toFixed(0)}${stats.simMs ? `   bench ${stats.simMs.toFixed(2)} ms/frame` : ''}\n` +
    `max speed ${stats.maxSpeed.toFixed(3)}   max |x - home| ${stats.maxDeviation.toFixed(3)}\n` +
    `NaN ${stats.nan}   resets ${stats.resets}`;
}

// GPU throughput benchmark: frames simulated + rendered back to back, waiting for the GPU
async function bench({ count = params.particleCount, substeps = params.substeps, frames: nFrames = 120, dt = 1 / 60, kickEvery = 30 } = {}) {
  renderer.setAnimationLoop(null);
  setCount(count);
  params.substeps = substeps;
  const device = renderer.backend.device;
  for (let i = 0; i < 20; i++) {
    u.time.value += dt;
    simulate(dt);
    renderer.render(scene, camera);
  }
  await device.queue.onSubmittedWorkDone();
  const t0 = performance.now();
  for (let i = 0; i < nFrames; i++) {
    u.time.value += dt;
    if (kickEvery && i % kickEvery === 0) kick();
    simulate(dt);
    renderer.render(scene, camera);
  }
  await device.queue.onSubmittedWorkDone();
  const ms = (performance.now() - t0) / nFrames;
  stats.simMs = ms;
  await checkDivergence();
  renderer.setAnimationLoop(render);
  return { count, substeps, msPerFrame: ms, fps: 1000 / ms, maxSpeed: stats.maxSpeed, maxDeviation: stats.maxDeviation, nan: stats.nan };
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

async function init() {
  const t0 = performance.now();
  const log = (msg) => console.log(`[mpm] ${msg} (${(performance.now() - t0).toFixed(0)} ms)`);
  await renderer.init();
  log('renderer ready');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  log('environment ready');
  await renderer.compileComputeAsync([clearGridKernel, p2g1Kernel, p2g2Kernel, updateGridKernel, g2pKernel, workgroupKernel]);
  log('compute kernels compiled');
  renderer.setAnimationLoop(render);
  window.mpm = { bench, setCount, kick, snare, resetToHome, params, stats, uniforms: u, homeDensity: (n) => homeDensity(homes, n) };
}

init().catch((err) => {
  console.error(err);
  const el = document.createElement('div');
  el.id = 'error';
  el.textContent = `error: ${err.message}`;
  document.body.appendChild(el);
});
