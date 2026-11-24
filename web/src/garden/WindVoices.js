// WebGPU / TSL views of windState.js (prototype, wind-lab.html only). Additive light without depth writes,
// as the guitar strings; the shapes are small enough to be rebuilt on the CPU every frame.
import * as THREE from 'three/webgpu';
import { attribute, mix, uniform, varying, vec3, vec4 } from 'three/tsl';
import { additive, glassMaterial, rings } from './SaxHorn.js';
import { WIND, bowAt, brassFrame, stringPoint } from './windState.js';

export class BrassCrown {
  constructor(offset, b = WIND.brass) {
    this.b = b;
    this.gain = uniform(1.5);
    this.colour = uniform(new THREE.Color(...b.color));
    this.mesh = new THREE.Group();
    const ROWS = 28;
    const SIDES = 28;
    // a horn of length 1: narrow pipe, then the bell
    const profile = (u) => 0.1 + 0.16 * u + 0.74 * u ** 6;
    this.horns = Array.from({ length: 12 }, (_, pc) => {
      const geo = rings(ROWS, SIDES);
      let w = 0;
      for (let r = 0; r < ROWS; r++) {
        const u = r / (ROWS - 1);
        const slope = ((profile(Math.min(1, u + 0.01)) - profile(u)) / 0.01) * 0.3;
        for (let k = 0; k <= SIDES; k++, w++) {
          const th = (2 * Math.PI * k) / SIDES;
          geo.attributes.position.setXYZ(w, Math.cos(th) * profile(u), u, Math.sin(th) * profile(u));
          geo.attributes.normal.setXYZ(w, Math.cos(th), -slope, Math.sin(th));
          geo.attributes.light.array[w] = 0.15 + 0.85 * u ** 2;
          geo.attributes.along.array[w] = u ** 6;
        }
      }
      const light = uniform(0);
      const mesh = new THREE.Mesh(geo, glassMaterial(this.colour, this.gain.mul(light)));
      mesh.frustumCulled = false;
      const th = offset + ((pc * 7) % 12) * (Math.PI / 6);
      mesh.position.set(b.radius * Math.cos(th), b.y, b.radius * Math.sin(th));
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(th) * Math.cos(b.tilt), Math.sin(b.tilt), Math.sin(th) * Math.cos(b.tilt)));
      this.mesh.add(mesh);
      return { mesh, light };
    });
  }

  update(src, t) {
    brassFrame(src, t, this.b).forEach((f, p) => {
      const { mesh, light } = this.horns[p];
      mesh.visible = f.length > 0;
      if (!mesh.visible) return;
      const r = this.b.mouth * (0.45 + 0.55 * Math.min(1, f.open));
      mesh.scale.set(r, f.length, r);
      light.value = f.light;
    });
  }
}

export class StringVeil {
  constructor(s = WIND.strings) {
    this.s = s;
    this.gain = uniform(1.4);
    this.colour = uniform(new THREE.Color(...s.color));
    const lines = s.sections * s.threads;
    const n = lines * s.points;
    const geo = (this.geo = new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('light', new THREE.BufferAttribute(new Float32Array(n), 1));
    const idx = [];
    for (let l = 0; l < lines; l++) for (let k = 0; k < s.points - 1; k++) idx.push(l * s.points + k, l * s.points + k + 1);
    geo.setIndex(idx);
    const mat = new THREE.LineBasicNodeMaterial(additive());
    const light = varying(attribute('light', 'float'));
    mat.colorNode = vec4(mix(this.colour, vec3(0.9, 1, 0.95), light.sub(0.8).clamp(0, 0.6)).mul(light).mul(this.gain), 1);
    this.mesh = new THREE.LineSegments(geo, mat);
    this.mesh.frustumCulled = false;
  }

  update(src, t) {
    const { s, geo } = this;
    const bow = bowAt(src.onsets, t);
    const pos = geo.attributes.position.array;
    let w = 0;
    for (let i = 0; i < s.sections; i++) {
      const lv = src.band(i, t);
      for (let j = 0; j < s.threads; j++) for (let k = 0; k < s.points; k++, w++) {
        const u = k / (s.points - 1);
        const p = stringPoint(i, j, u, lv, t, s);
        pos.set(p, w * 3);
        const lag = bow.pos + (j / s.threads - 0.5) * 0.06 + (i - 1.5) * 0.03; // the section's players are not quite together
        const under = Math.exp(-(((u - lag) / 0.13) ** 2));
        geo.attributes.light.array[w] = lv * Math.sin(Math.PI * u) ** 0.8 * (0.3 + 1.6 * under + 0.15 * bow.attack);
      }
    }
    for (const x of Object.values(geo.attributes)) x.needsUpdate = true;
  }
}
