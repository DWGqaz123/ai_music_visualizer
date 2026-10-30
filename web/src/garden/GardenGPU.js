// WebGPU / TSL renderers for the floating garden (see gardenState.js for the
// mappings). Neon style: emissive geometry on the dark background, bloom does
// the glow. All per-frame inputs come from pure functions of song time.

import * as THREE from 'three/webgpu';
import {
  Fn, abs, atan, cos, float, fract, max, mix, normalLocal, normalView, positionGeometry, positionLocal,
  instancedBufferAttribute, positionViewDirection, pow, sin, smoothstep, uniform, uniformArray, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { layoutDots } from '../render/DrumDots.js';
import { GARDEN, mountainColumns, mountainFrame, rippleLayout } from './gardenState.js';

// ---------- bass: spectrum mountain ----------
export class SpectrumMountain {
  constructor(bands, m = GARDEN.mountain) {
    this.m = m;
    this.cols = mountainColumns(m, bands);
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); // base at y = 0, scaled in y
    const mat = new THREE.MeshBasicNodeMaterial();
    mat.colorNode = Fn(() => {
      // bright edges and top, dim faces; instance colour (rgb x glow) multiplies this
      const e = max(abs(uv().x.sub(0.5)), abs(uv().y.sub(0.5))).mul(2);
      const edge = smoothstep(0.8, 0.97, e);
      const top = smoothstep(0.5, 0.9, normalLocal.y);
      const grad = positionLocal.y.mul(0.7).add(0.3);
      return vec4(vec3(float(0.16).add(edge.mul(1.3)).add(top.mul(0.45))).mul(grad), 1);
    })();
    this.mesh = new THREE.InstancedMesh(geo, mat, this.cols.length);
    this.mesh.frustumCulled = false;
    this.color = new THREE.Color().fromArray(m.color);
    this.tmp = { m4: new THREE.Matrix4(), c: new THREE.Color(), out: {} };
    this.cols.forEach((_, k) => this.mesh.setColorAt(k, this.color));
  }

  update(levels) {
    const { m4, c, out } = this.tmp;
    const f = mountainFrame(this.cols, levels, this.m, out);
    this.cols.forEach((col, k) => {
      m4.makeScale(this.m.width, f.height[k], this.m.width).setPosition(col.x, 0, col.z);
      this.mesh.setMatrixAt(k, m4);
      // dim when the band is quiet, white-hot at full level
      const g = f.glow[k];
      c.copy(this.color).multiplyScalar(0.25 + 1.1 * g).lerp(new THREE.Color(1, 0.9, 0.75), 0.35 * g * g);
      this.mesh.setColorAt(k, c);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
    return f;
  }
}

// ---------- summit ball ----------
export class SummitBallView {
  constructor(b = GARDEN.ball) {
    this.b = b;
    this.air = uniform(0);
    const col = vec3(...b.color);
    const mat = new THREE.MeshBasicNodeMaterial();
    // glowing meridians and latitude lines in the ball's own frame, so the spin is visible
    mat.colorNode = Fn(() => {
      const p = positionLocal.normalize();
      const lon = fract(atan(p.z, p.x).div(2 * Math.PI).mul(8));
      const lat = fract(p.y.mul(2.5).add(0.5));
      const line = max(smoothstep(0.1, 0.0, abs(lon.sub(0.5)).sub(0.4).negate()), smoothstep(0.08, 0.0, abs(lat.sub(0.5)).sub(0.42).negate()));
      const rim = float(1).sub(abs(normalView.dot(positionViewDirection)));
      // the body brightens in flight; the grid goes from bright lines on a dim body to dark lines
      // on a bright body, so it always shows
      const g = this.air;
      const body = float(0.07).add(rim.mul(rim).mul(0.25)).add(g.mul(0.55));
      const lit = col.mul(body.add(line.mul(0.55)));
      const dark = col.mul(body.mul(line.mul(0.8).oneMinus()));
      return vec4(mix(lit, dark, smoothstep(0.1, 0.6, g)), 1);
    })();
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(b.radius, 40, 24), mat);
    this.mesh = new THREE.Group(); // positioned on the summit, tilted spin axis
    this.mesh.add(this.ball);
    this.mesh.rotation.z = b.spinTilt; // meridian tops lean left from the default view
  }

  update(t, ball) {
    this.mesh.position.set(0, ball.y, 0);
    this.ball.rotation.y = t * this.b.spin;
    this.air.value = Math.min(1, ball.air / 0.3);
  }
}

// ---------- record base ----------
export class RecordBase {
  constructor(r = GARDEN.record, accent = GARDEN.mountain.color) {
    this.r = r;
    this.pulse = uniform(0);
    this.bass = uniform(0);
    const accentC = vec3(...accent);
    const mat = new THREE.MeshBasicNodeMaterial();
    mat.colorNode = Fn(() => {
      const p = positionLocal;
      const rad = vec2(p.x, p.z).length();
      const th = atan(p.z, p.x);
      // top face: grooves with a sheen that turns with the record, label, beat ticks on the rim
      const groove = pow(cos(rad.mul(r.grooves * 2 * Math.PI)).mul(0.5).add(0.5), 3);
      const sheen = pow(abs(cos(th)), 5);
      const vinyl = vec3(0.012, 0.012, 0.02).add(vec3(0.45, 0.5, 0.8).mul(groove.mul(float(0.012).add(sheen.mul(0.05))).mul(this.bass.mul(1.5).add(0.5))));
      const inLabel = smoothstep(r.labelRadius + 0.005, r.labelRadius - 0.005, rad);
      const notch = smoothstep(0.02, 0.0, abs(p.z)).mul(smoothstep(0.05, 0.08, rad)).mul(p.x.greaterThan(0).select(1, 0));
      const label = accentC.mul(float(0.12).add(this.pulse.mul(0.25))).add(vec3(1).mul(notch.mul(0.6)));
      const quarter = float(Math.PI / 2);
      const tickD = abs(fract(th.div(quarter).add(0.5)).sub(0.5)).mul(quarter).mul(rad);
      const tick = smoothstep(0.022, 0.008, tickD).mul(smoothstep(r.radius - 0.1, r.radius - 0.05, rad));
      const topCol = mix(vinyl, label, inLabel).add(accentC.mul(tick.mul(float(0.25).add(this.pulse.mul(1.4)))));
      // rim
      const rimCol = vec3(0.35, 0.4, 0.9).mul(float(0.03).add(this.bass.mul(0.1)));
      return vec4(mix(rimCol, topCol, smoothstep(0.3, 0.7, abs(normalLocal.y))), 1);
    })();
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(r.radius, r.radius, r.thickness, 192, 1), mat);
    this.mesh.position.y = -r.thickness / 2;
  }

  update({ angle, pulse }, bassEnv) {
    this.mesh.rotation.y = -angle;
    this.pulse.value = pulse;
    this.bass.value = bassEnv;
  }
}

// ---------- drums: 3D orbs ----------
export class DrumOrbs {
  constructor(track, params) {
    this.track = track;
    this.params = params;
    this.cap = params.capacity * (1 + params.bridges);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    // solid glowing core with a brighter fresnel rim, so the orbs read as spheres
    const f = float(1).sub(abs(normalView.dot(positionViewDirection)));
    mat.colorNode = vec4(vec3(float(0.6).add(f.mul(f).mul(1.9))), 1);
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18), mat, this.cap);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 10;
    this.m4 = new THREE.Matrix4();
    this.c = new THREE.Color();
    this.mesh.setColorAt(0, this.c); // allocates instanceColor

    // ripple rings: camera-facing sprites, a thin glowing ring at the edge of each quad
    const rcap = this.cap * GARDEN.ripple.count;
    this.rcap = rcap;
    this.rPos = new THREE.InstancedBufferAttribute(new Float32Array(rcap * 3), 3);
    this.rSize = new THREE.InstancedBufferAttribute(new Float32Array(rcap), 1);
    this.rCol = new THREE.InstancedBufferAttribute(new Float32Array(rcap * 3), 3); // colour x alpha
    for (const a of [this.rPos, this.rSize, this.rCol]) a.setUsage(THREE.DynamicDrawUsage);
    const rmat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    rmat.positionNode = instancedBufferAttribute(this.rPos);
    rmat.scaleNode = instancedBufferAttribute(this.rSize);
    const rgb = varying(instancedBufferAttribute(this.rCol));
    const w = GARDEN.ripple.width;
    rmat.colorNode = Fn(() => {
      const d = uv().sub(0.5).length().mul(2); // 0 centre .. 1 quad edge = ring radius
      const ring = smoothstep(w, 0, abs(d.sub(1 - w)));
      const halo = smoothstep(1, 0.6, d).mul(smoothstep(0.4, 1 - w, d)).mul(0.25); // faint inner sheen
      return vec4(rgb.mul(ring.add(halo)), 1);
    })();
    this.ripples = new THREE.Sprite(rmat);
    this.ripples.count = 0;
    this.ripples.frustumCulled = false;
    this.ripples.renderOrder = 11;
    this.mesh.add(this.ripples); // toggles with the orbs
  }

  get visible() {
    return this.mesh.visible;
  }

  set visible(v) {
    this.mesh.visible = v;
  }

  updateRipples(dots, t) {
    const rings = rippleLayout(dots, t).slice(-this.rcap);
    rings.forEach((r, i) => {
      this.rPos.array.set([r.x, r.y, r.z], i * 3);
      this.rSize.array[i] = 2 * r.radius;
      this.rCol.array.set([r.color[0] * r.alpha, r.color[1] * r.alpha, r.color[2] * r.alpha], i * 3);
    });
    for (const a of [this.rPos, this.rSize, this.rCol]) a.needsUpdate = true;
    this.ripples.count = rings.length;
  }

  update(t) {
    const all = layoutDots(this.track, this.params, t).slice(-this.cap);
    all.forEach((d, i) => {
      // shrink a little while fading so the afterglow does not stay a big ghost
      const s = d.size * (0.55 + 0.45 * Math.min(1, d.alpha));
      this.m4.makeScale(s, s, s).setPosition(d.x, d.y, d.z);
      this.mesh.setMatrixAt(i, this.m4);
      this.mesh.setColorAt(i, this.c.setRGB(d.color[0] * d.alpha, d.color[1] * d.alpha, d.color[2] * d.alpha));
    });
    this.mesh.count = all.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
    this.updateRipples(all, t);
    return all;
  }
}

// ---------- vocals: offset floating ring ----------
export class VocalRing {
  constructor(v = GARDEN.vocal) {
    this.v = v;
    this.amps = uniformArray([0, 0, 0, 0, 0, 0], 'float');
    this.phase = uniform(0);
    this.level = uniform(0);
    this.env = uniform(0);
    const R = v.radius;
    const mat = new THREE.MeshBasicNodeMaterial();
    // torus in local xy; move each vertex's ring point along the radius (contour harmonics k = 2..7
    // driven by the six AS bands) and out of plane, and scale the tube with the vocal level
    mat.positionNode = Fn(() => {
      const p = positionGeometry; // undeformed torus vertex
      const u = atan(p.y, p.x);
      const d = vec3(cos(u), sin(u), 0);
      const tubeOff = p.sub(d.mul(R)).div(0.1); // unit tube offset (geometry tube = 0.1 < R)
      const radial = float(0).toVar();
      const lift = float(0).toVar();
      for (let k = 0; k < 6; k++) {
        const a = this.amps.element(k);
        const h = k + 2;
        const ph = this.phase.mul(k % 2 ? -(1 + 0.3 * k) : 1 + 0.3 * k);
        radial.addAssign(a.mul(cos(u.mul(h).add(ph).add(k * 1.7))));
        lift.addAssign(a.mul(sin(u.mul(h - 1).sub(ph).add(k * 0.9))));
      }
      const tube = float(v.tube).add(this.level.mul(v.tubeLevel));
      return d.mul(radial.mul(v.wave).add(1).mul(R)).add(vec3(0, 0, lift.mul(v.wave * 0.6 * R))).add(tubeOff.mul(tube));
    })();
    const col = vec3(...v.color);
    mat.colorNode = vec4(col.mul(float(0.04).add(this.level.mul(0.2)).add(this.env.mul(0.14))), 1);
    // tilted ring inside groups that turn slowly around the vertical garden axis and a horizontal one
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.1, 12, 480), mat);
    this.ring.frustumCulled = false;
    this.ring.rotation.set(...v.tilt);
    // second turn around a horizontal axis (90 deg to the vertical one), nested inside the first
    this.tumble = new THREE.Group();
    this.tumble.add(this.ring);
    this.mesh = new THREE.Group();
    this.mesh.add(this.tumble);
  }

  update(f) {
    for (let k = 0; k < 6; k++) this.amps.array[k] = f.amps[k];
    this.phase.value = f.phase;
    this.level.value = f.level;
    this.env.value = f.env;
    const [x, y, z] = this.v.center;
    this.mesh.position.set(x, y + f.lift, z);
    this.mesh.rotation.y = f.spin;
    this.tumble.rotation.x = f.tumble;
  }
}
