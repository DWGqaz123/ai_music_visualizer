// WebGPU / TSL renderers for the floating garden (see gardenState.js for the
// mappings). Neon style: emissive geometry on the dark background, bloom does
// the glow. All per-frame inputs come from pure functions of song time.

import * as THREE from 'three/webgpu';
import {
  abs, asin, atan, clamp, cos, float, floor, Fn, fract, hash, max, mix, mrt, normalLocal, normalView, positionGeometry, positionLocal, positionViewDirection, pow, sin, smoothstep, uniform, uniformArray, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { GARDEN, mountainColumns, mountainFrame } from './gardenState.js';

// ---------- bass: spectrum mountain ----------
export class SpectrumMountain {
  constructor(bands, m = GARDEN.mountain) {
    this.m = m;
    this.cols = mountainColumns(m, bands);
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); // base at y = 0, scaled in y
    this.gain = uniform(1); // brightness, live (tuning panel)
    this.show = uniform(1); // shown while the bass sounds (gardenState.js Presence); hidden at 0
    const mat = new THREE.MeshBasicNodeMaterial();
    this.material = mat;
    mat.colorNode = Fn(() => {
      // bright edges and top, dim faces; instance colour (rgb x glow) multiplies this
      const e = max(abs(uv().x.sub(0.5)), abs(uv().y.sub(0.5))).mul(2);
      const edge = smoothstep(0.8, 0.97, e);
      const top = smoothstep(0.5, 0.9, normalLocal.y);
      const grad = positionLocal.y.mul(0.7).add(0.3);
      return vec4(vec3(float(0.16).add(edge.mul(1.3)).add(top.mul(0.45))).mul(grad).mul(this.gain).mul(this.show), 1);
    })();
    this.mesh = new THREE.InstancedMesh(geo, mat, this.cols.length);
    this.mesh.frustumCulled = false;
    this.color = new THREE.Color().fromArray(m.color);
    this.tmp = { m4: new THREE.Matrix4(), c: new THREE.Color(), out: {} };
    this.cols.forEach((_, k) => this.mesh.setColorAt(k, this.color));
  }

  // its colour (the Colours panel): used from the next frame on
  setColour(rgb) {
    this.color.fromArray(rgb);
  }

  // visibility 0..1 (the layer key hides the mesh itself; this hides its material)
  setShow(v) {
    this.show.value = v;
    this.material.visible = v > 0.001;
  }

  // gamma: the brightness curve (perceive.js): the columns' brightness, not their heights
  update(levels, gamma = 1) {
    const { m4, c, out } = this.tmp;
    const f = mountainFrame(this.cols, levels, this.m, out, gamma);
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
    this.gain = uniform(1); // brightness, live (tuning panel)
    this.time = uniform(0); // song time (the tiles' twinkle: the same picture after a seek)
    this.colour = uniform(new THREE.Color(...b.color)); // (the Colours panel)
    const col = this.colour;
    const mat = new THREE.MeshBasicNodeMaterial();
    // a disco ball (the student, 2026-11-13; a latitude / longitude grid before): rows of small square
    // mirror tiles in the ball's own frame (fewer to a row towards the poles, so they stay square), thin
    // dark gaps between them; each tile tilted a little differently, so the tiles facing the light
    // (up-left, towards the viewer) flash one by one as the ball spins, and a few twinkle on their own
    const ROWS = 16;
    mat.colorNode = Fn(() => {
      const p = positionLocal.normalize();
      const rowF = asin(clamp(p.y, -1, 1)).div(Math.PI).add(0.5).mul(ROWS);
      const row = floor(rowF);
      const v = fract(rowF);
      const perRow = max(float(4), floor(cos(row.add(0.5).div(ROWS).sub(0.5).mul(Math.PI)).mul(ROWS * 2)));
      const colF = atan(p.z, p.x).div(2 * Math.PI).add(0.5).mul(perRow);
      const u = fract(colF);
      const gap = smoothstep(0, 0.1, u).mul(smoothstep(1, 0.9, u)).mul(smoothstep(0, 0.12, v)).mul(smoothstep(1, 0.88, v));
      const facet = hash(row.mul(131).add(floor(colF)));
      const light = vec3(-0.35, 0.6, 0.72).normalize(); // (view space)
      const flash = smoothstep(0.86, 0.97, normalView.dot(light).add(facet.sub(0.5).mul(0.3)));
      const twinkle = pow(sin(this.time.mul(2.5).add(facet.mul(40))).mul(0.5).add(0.5), 16).mul(0.7);
      const rim = float(1).sub(abs(normalView.dot(positionViewDirection)));
      // the tiles brighten in flight
      const tile = float(0.08).add(facet.mul(0.2)).add(rim.mul(rim).mul(0.2)).add(this.air.mul(0.5));
      const c = col.mul(tile).add(vec3(0.85, 0.92, 1).mul(flash.add(twinkle).mul(1.3)));
      return vec4(c.mul(gap.mul(0.88).add(0.12)).mul(this.gain), 1);
    })();
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(b.radius, 64, 40), mat);
    this.mesh = new THREE.Group(); // positioned on the summit, tilted spin axis
    this.mesh.add(this.ball);
    this.mesh.rotation.z = b.spinTilt; // meridian tops lean left from the default view
    this.spinOffset = 0; // added to the spin angle (keeps the spin continuous across a song change)
  }

  update(t, ball) {
    this.mesh.position.set(0, ball.y, 0);
    this.ball.rotation.y = t * this.b.spin + this.spinOffset;
    this.air.value = Math.min(1, ball.air / 0.3);
    this.time.value = t;
  }
}

// ---------- record base ----------
export class RecordBase {
  constructor(r = GARDEN.record, accent = GARDEN.mountain.color) {
    this.r = r;
    this.pulse = uniform(0);
    this.bass = uniform(0);
    this.gain = uniform(1); // brightness, live (tuning panel)
    this.colour = uniform(new THREE.Color(...accent)); // label and ticks (the Colours panel)
    const accentC = this.colour;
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
      // underside: dark, with a glowing edge ring
      const edgeRing = smoothstep(r.radius - 0.08, r.radius - 0.01, rad);
      const bottomCol = vec3(0.012, 0.012, 0.02).add(vec3(0.35, 0.4, 0.9).mul(edgeRing.mul(0.2)));
      const rimCol = vec3(0.35, 0.4, 0.9).mul(float(0.03).add(this.bass.mul(0.1)));
      const face = normalLocal.y.greaterThan(0).select(topCol, bottomCol);
      return vec4(mix(rimCol, face, smoothstep(0.3, 0.7, abs(normalLocal.y))).mul(this.gain), 1);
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

// ---------- vocals: offset floating ring ----------
export class VocalRing {
  constructor(v = GARDEN.vocal, element = null) {
    this.v = v;
    const count = element ? (element.harmonics?.length ?? 0) : 6;
    this.amps = uniformArray(Array(Math.max(1, count)).fill(0), 'float');
    this.phase = uniform(0);
    this.level = uniform(0); // (the tube's thickness)
    this.glowLevel = uniform(0); // the level and the envelope as brightness (through the brightness curve)
    this.glowEnv = uniform(0);
    this.gain = uniform(1); // brightness, live (tuning panel)
    if (element) {
      this.sceneTube = uniform(0);
      this.sceneLight = uniform(0);
      this.sceneGain = uniform(1);
    }
    this.show = uniform(1); // fade of the whole ring (the second singer's: only in a duet)
    this.visible = 1;
    const R = element?.radius ?? v.radius;
    const wave = element?.wave ?? v.wave;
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
      for (let k = 0; k < count; k++) {
        const a = this.amps.element(k);
        const h = k + 2;
        const ph = this.phase.mul(k % 2 ? -(1 + 0.3 * k) : 1 + 0.3 * k);
        radial.addAssign(a.mul(cos(u.mul(h).add(ph).add(k * 1.7))));
        lift.addAssign(a.mul(sin(u.mul(h - 1).sub(ph).add(k * 0.9))));
      }
      const tube = this.sceneTube ?? float(v.tube).add(this.level.mul(v.tubeLevel));
      return d.mul(radial.mul(wave).add(1).mul(R)).add(vec3(0, 0, lift.mul(wave * 0.6 * R))).add(tubeOff.mul(tube));
    })();
    this.colour = uniform(new THREE.Color(...v.color)); // (the Colours panel)
    const col = this.colour;
    const light = this.sceneLight ?? float(0.04).add(this.glowLevel.mul(0.2)).add(this.glowEnv.mul(0.14));
    const lit = col.mul(light);
    mat.colorNode = vec4((element ? lit.mul(this.sceneGain) : lit).mul(this.gain).mul(this.show), 1);
    if (!element || element.glow === 'vocal') mat.mrtNode = mrt({ vocalGlow: float(1) });
    // tilted ring inside groups that turn slowly around the vertical garden axis and a horizontal one
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.1, 12, 480), mat);
    this.ring.frustumCulled = false;
    this.ring.rotation.set(...(element ? (element.transform?.tilt ?? [0, 0, 0]) : v.tilt));
    this.mesh = new THREE.Group();
    if (element) {
      let parent = this.mesh;
      this.turns = (element.transform?.rotate ?? []).map(({ axis }, i) => {
        if (i > 0) {
          const group = new THREE.Group();
          parent.add(group);
          parent = group;
        }
        return { axis, group: parent };
      });
      parent.add(this.ring);
      return;
    }
    // second turn around a horizontal axis (90 deg to the vertical one), nested inside the first
    this.tumble = new THREE.Group();
    this.tumble.add(this.ring);
    this.mesh.add(this.tumble);
  }

  // visibility 0..1: shown while its singer sounds (gardenState.js Presence; the second ring only in a duet)
  setShow(v) {
    this.visible = v;
    this.show.value = v;
    this.ring.visible = v > 0.001;
  }

  update(f) {
    for (let k = 0; k < 6; k++) this.amps.array[k] = f.amps[k];
    this.phase.value = f.phase;
    this.level.value = f.level;
    this.glowLevel.value = f.glowLevel;
    this.glowEnv.value = f.glowEnv;
    const [x, y, z] = this.v.center;
    this.mesh.position.set(x, y + f.lift, z);
    this.mesh.rotation.y = f.spin;
    this.tumble.rotation.x = f.tumble;
  }

  updateScene(frame) {
    for (let i = 0; i < frame.harmonics.length; i++) this.amps.array[i] = frame.harmonics[i];
    this.phase.value = frame.phase;
    this.sceneTube.value = frame.tube;
    this.sceneLight.value = frame.light;
    this.sceneGain.value = frame.gain;
    this.mesh.position.set(frame.position[0], frame.position[1], frame.position[2]);
    for (let i = 0; i < this.turns.length; i++) {
      const { axis, group } = this.turns[i];
      group.rotation[axis] = frame.rotate[i];
    }
  }
}


// ---------- song change: light streaks rushing past while the ball falls ----------
// Thin vertical lines at fixed scene heights (so they rush up past the falling camera), wrapped into
// a band round the camera target; length grows with the fall speed. `alpha` fades the whole set.
export class FallStreaks {
  constructor(n = 220, span = 18, seed = 7) {
    this.n = n;
    this.span = span;
    this.alpha = uniform(0);
    let s = seed;
    const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    this.base = Array.from({ length: n }, () => {
      const a = 2 * Math.PI * rand();
      const r = 0.7 + 4.3 * Math.sqrt(rand());
      return [r * Math.cos(a), span * rand(), r * Math.sin(a), 0.4 + 0.6 * rand()];
    });
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const along = uv().y;
    mat.colorNode = vec4(vec3(0.55, 0.65, 1.0).mul(smoothstep(0, 0.5, along).mul(smoothstep(1, 0.5, along))).mul(this.alpha).mul(0.6), 1);
    this.mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.006, 0.006, 1, 4, 1, true), mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.m4 = new THREE.Matrix4();
  }

  // centre: the camera target (the band of streaks surrounds it)
  update(centerY, speed, alpha, cx = 0, cz = 0) {
    this.alpha.value = alpha;
    this.mesh.visible = alpha > 0.001;
    if (!this.mesh.visible) return;
    const len = 0.25 + Math.abs(speed) * 0.09;
    const { span } = this;
    this.base.forEach(([x, y, z, k], i) => {
      const wy = centerY - span / 2 + ((((y - centerY) % span) + span) % span);
      this.m4.makeScale(1, len * k, 1).setPosition(cx + x, wy, cz + z);
      this.mesh.setMatrixAt(i, this.m4);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
