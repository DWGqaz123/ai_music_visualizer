// The saxophone's horn (WebGPU / TSL): the tube of saxState.js as glass of light. Additive and without depth
// writes, as the guitar strings; small enough (a few thousand vertices) to be rebuilt on the CPU every frame.

import * as THREE from 'three/webgpu';
import { Fn, abs, attribute, float, mix, normalView, positionViewDirection, pow, uniform, varying, vec3, vec4 } from 'three/tsl';
import { SAX, saxTube } from './saxState.js';

export const additive = () => ({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

// a tube of rings (rows x sides) with per-vertex light
export function rings(rows, sides) {
  const geo = new THREE.BufferGeometry();
  const n = rows * (sides + 1);
  for (const [name, size] of [['position', 3], ['normal', 3], ['light', 1], ['along', 1]]) geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size), size));
  const idx = [];
  for (let r = 0; r < rows - 1; r++) for (let k = 0; k < sides; k++) {
    const a = r * (sides + 1) + k;
    idx.push(a, a + 1, a + sides + 1, a + 1, a + sides + 2, a + sides + 1);
  }
  geo.setIndex(idx);
  return geo;
}

// glass of light: bright where the wall is seen edge-on, so the bell reads as hollow
export function glassMaterial(colour, gain) {
  const mat = new THREE.MeshBasicNodeMaterial({ ...additive(), side: THREE.DoubleSide });
  const light = varying(attribute('light', 'float'));
  const along = varying(attribute('along', 'float'));
  mat.colorNode = Fn(() => {
    const rim = pow(float(1).sub(abs(normalView.normalize().dot(positionViewDirection))), 2.2);
    const hot = mix(colour, vec3(1, 0.93, 0.8), along.mul(0.55));
    return vec4(hot.mul(light).mul(rim.mul(1.7).add(0.16)).mul(gain), 1);
  })();
  return mat;
}

export class SaxHorn {
  constructor(s = SAX) {
    this.s = s;
    this.gain = uniform(1); // brightness, live (tuning panel)
    this.show = uniform(0); // fade of the whole horn
    this.colour = uniform(new THREE.Color(...s.color)); // (the Colours panel)
    this.visible = 0; // eased towards the target in update()
    this.geo = rings(s.segments, s.sides);
    this.mesh = new THREE.Mesh(this.geo, glassMaterial(this.colour, this.gain.mul(this.show)));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.tmp = { T: new THREE.Vector3(), N: new THREE.Vector3(), B: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  }

  // src: the stem's curves (null: a song without a saxophone); want: whether it sounds; dt: real seconds since
  // the last frame (the fade only); gamma: the brightness curve
  update(src, t, want, dt, gamma = 1) {
    const { s, geo } = this;
    this.visible = want ? Math.min(1, this.visible + dt / s.fade) : Math.max(0, this.visible - dt / s.fade);
    this.show.value = this.visible;
    this.mesh.visible = !!src && this.visible > 0.001;
    if (!this.mesh.visible) return;
    const pts = saxTube(src, t, s, gamma);
    const pos = geo.attributes.position.array;
    const nor = geo.attributes.normal.array;
    const light = geo.attributes.light.array;
    const along = geo.attributes.along.array;
    const { T, N, B, up } = this.tmp;
    N.copy(up);
    let w = 0;
    for (let i = 0; i < s.segments; i++) {
      const p = pts[i];
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(s.segments - 1, i + 1)];
      const [dx, dy, dz] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
      T.set(dx, dy, dz).normalize();
      // the frame carried along the tube (no twist): the part of the last N at right angles to T
      N.addScaledVector(T, -N.dot(T));
      if (N.lengthSq() < 1e-4) N.copy(up).addScaledVector(T, -up.dot(T));
      N.normalize();
      B.crossVectors(T, N);
      const slope = (a[3] - b[3]) / (Math.hypot(dx, dy, dz) + 1e-5);
      const hot = Math.exp(-p[5] / 0.35);
      for (let k = 0; k <= s.sides; k++, w++) {
        const th = (2 * Math.PI * k) / s.sides;
        const c = Math.cos(th);
        const sn = Math.sin(th);
        const nx = c * N.x + sn * B.x;
        const ny = c * N.y + sn * B.y;
        const nz = c * N.z + sn * B.z;
        pos[w * 3] = p[0] + nx * p[3];
        pos[w * 3 + 1] = p[1] + ny * p[3];
        pos[w * 3 + 2] = p[2] + nz * p[3];
        nor[w * 3] = nx - slope * T.x;
        nor[w * 3 + 1] = ny - slope * T.y;
        nor[w * 3 + 2] = nz - slope * T.z;
        light[w] = p[4];
        along[w] = hot;
      }
    }
    for (const x of Object.values(geo.attributes)) x.needsUpdate = true;
  }
}
