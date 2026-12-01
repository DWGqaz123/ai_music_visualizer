// Guitar string ring (WebGPU / TSL): six thin rings of light round the record, displaced per vertex by
// the modal sum of guitarState.js (same formula as stringOffset there, plus the distortion shiver).
// Inputs per frame: guitarFrame(t) (pure in song time). Additive and without depth writes, so a fading
// string never hides what is behind it; bloom does the glow.

import * as THREE from 'three/webgpu';
import { Fn, abs, atan, cos, float, floor, pow, sin, uniform, uniformArray, varyingProperty, vec3, vec4, positionGeometry } from 'three/tsl';
import { modeAmps } from './guitarState.js';

const SECTOR = (2 * Math.PI) / 12;
const GEO_TUBE = 0.1; // tube radius of the geometry (scaled to the real one in the shader)

export class GuitarRing {
  constructor(g, radii) {
    this.g = g;
    this.radii = radii;
    this.chroma = uniformArray(new Array(g.count * 12).fill(0), 'float');
    this.modes = uniformArray(new Array(g.count * g.modes).fill(0), 'float');
    this.glow = uniformArray(new Array(g.count).fill(0), 'float');
    this.level = uniformArray(new Array(g.count).fill(0), 'float');
    this.glowLevel = uniformArray(new Array(g.count).fill(0), 'float'); // the level as brightness (the curve)
    this.curve = uniform(1); // the brightness curve (perceive.js), for the light that follows the swing
    this.distortion = uniform(0);
    this.sectorOffset = uniform(0);
    this.time = uniform(0);
    this.show = uniform(0); // fade of the whole ring
    this.gain = uniform(1); // brightness, live (tuning panel)
    this.sceneGain = uniform(1);
    this.colour = uniform(new THREE.Color(...g.color)); // (the Colours panel; set while hidden too)
    this.visible = 0; // eased towards the target in update()
    this.mesh = new THREE.Group();
    this.mesh.position.y = g.y;
    this.strings = [];
    this.setRadii(radii);
    this.mesh.visible = false;
  }

  // (re)build the six strings at these radii (inner = low string); the screenshots compare candidates
  setRadii(radii) {
    for (const s of this.strings) {
      this.mesh.remove(s);
      s.geometry.dispose();
      s.material.dispose();
    }
    this.radii = radii;
    this.strings = radii.map((R, i) => {
      const s = new THREE.Mesh(new THREE.TorusGeometry(R, GEO_TUBE, 6, 720), this.material(i, R));
      s.rotation.x = Math.PI / 2; // torus xy -> the record plane: local y -> world z, angle as the piano disc
      s.frustumCulled = false;
      this.mesh.add(s);
      return s;
    });
  }

  material(i, R) {
    const g = this.g;
    const amps = modeAmps(g);
    const lit = varyingProperty('float', `vStringLit${i}`);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    mat.positionNode = Fn(() => {
      const p = positionGeometry;
      const th = atan(p.y, p.x);
      const d = vec3(cos(th), sin(th), 0);
      const tubeOff = p.sub(d.mul(R)).div(GEO_TUBE);
      // the sector under this vertex: its pitch class and the place inside it (0..1)
      const pos = th.sub(this.sectorOffset).div(SECTOR);
      const k = floor(pos.add(0.5));
      const fifths = k.sub(floor(k.div(12)).mul(12));
      const f7 = fifths.mul(7);
      const pc = f7.sub(floor(f7.div(12)).mul(12));
      const u = pos.sub(k).add(0.5);
      const w = this.chroma.element(pc.add(i * 12).toInt());
      const sum = float(0).toVar();
      for (let n = 0; n < g.modes; n++) sum.addAssign(this.modes.element(i * g.modes + n).mul(amps[n]).mul(sin(u.mul((n + 1) * Math.PI))));
      const disp = w.mul(sum).mul(g.amp * g.excite);
      // distortion: a fine fast shiver along the string, only where it sounds
      const lv = this.level.element(i);
      const shiver = this.distortion.mul(lv).mul(g.shiver).mul(sin(th.mul(61).add(this.time.mul(47))).mul(sin(th.mul(23).sub(this.time.mul(31)))));
      // the light along the string: where it swings (the excitation: through the brightness curve, as
      // perceiveTo with the excitation's cap 1.5) and its level (through the curve already)
      const swing = abs(disp).mul(g.amp === 0 ? 0 : 1 / g.amp);
      const lightS = this.curve.equal(1).or(swing.greaterThanEqual(1.5)).select(swing, pow(swing.div(1.5), this.curve).mul(1.5));
      lit.assign(lightS.add(this.glowLevel.element(i).mul(0.3)));
      const tube = float(g.tube).add(lv.mul(g.tubeLevel)).add(this.distortion.mul(lv).mul(g.tubeDist));
      const r = disp.add(shiver).add(R);
      // radial, with part of it up out of the plane (seen from the camera's low angle)
      return d.mul(r).add(vec3(0, 0, disp.mul(-g.lift))).add(tubeOff.mul(tube));
    })();
    const col = this.colour;
    mat.colorNode = vec4(col.mul(this.glow.element(i).add(lit.mul(0.8))).mul(g.brightness).mul(this.show).mul(this.gain).mul(this.sceneGain), 1);
    return mat;
  }

  // f: guitarFrame(t); off: sector offset (shared with the piano rings); want: whether the song has a
  // guitar role; dt: real seconds since the last frame (the fade only); gamma: the brightness curve (the
  // one guitarFrame was given)
  update(f, off, t, want, dt, gamma = 1) {
    const g = this.g;
    this.visible = want ? Math.min(1, this.visible + dt / g.fade) : Math.max(0, this.visible - dt / g.fade);
    this.show.value = this.visible;
    this.mesh.visible = this.visible > 0.001;
    if (!this.mesh.visible || !f) return;
    this.chroma.array.splice(0, f.chroma.length, ...f.chroma);
    this.modes.array.splice(0, f.modes.length, ...f.modes);
    this.glow.array.splice(0, f.glow.length, ...f.glow);
    this.level.array.splice(0, f.level.length, ...f.level);
    this.glowLevel.array.splice(0, f.glowLevel.length, ...f.glowLevel);
    this.curve.value = gamma;
    this.distortion.value = f.distortion;
    this.sectorOffset.value = off;
    this.time.value = t;
  }
}
