// Drum beams: every drum hit is a beam of light falling from the sky round the record, landing on an
// invisible plane just below it exactly at the hit, standing there as a fading column and sending a
// ripple across the plane; a flash pops where it lands and particles float up from there. Each drum piece has its own width, colour and texture; runs of hits of one
// piece land in a row (gardenState.beamSpots). Inputs: gardenState.beamsAt (pure in song time).

import * as THREE from 'three/webgpu';
import {
  Fn, abs, float, fract, instancedBufferAttribute, normalView, positionViewDirection, pow, smoothstep, uniform, uv,
  varying, vec4,
} from 'three/tsl';
import { DEFAULT_PARAMS } from '../sim/params.js';
import { GARDEN, RECORD_BOTTOM, beamsAt } from './gardenState.js';

export const BEAM_PIECES = ['kick', 'snare', 'toms', 'hh', 'ride', 'crash'];
const CAP = 48; // beams per piece on screen at once

// texture of a beam (brightness 0..~1.5) from: along (0 bottom .. 1 top), around (0..1), its length,
// the facing term (1 in the middle of the beam, 0 at its silhouette) and time
function texture(kind, along, around, len, facing, time) {
  const y = along.mul(len); // world units up the beam
  switch (kind) {
    case 'core': // kick, toms, ride: a dense bright core
      return float(0.3).add(pow(facing, 1.5).mul(0.7));
    case 'spiral': // snare: a twisted stripe running up
      return float(0.3).add(smoothstep(0.55, 0.85, fract(around.mul(2).add(y.mul(2.5)).sub(time.mul(3)))).mul(0.9));
    case 'haze': // crash: soft wide haze, transparent at its edge
      return pow(facing, 2).mul(0.45);
    default: // hh 'sharp': thin and bright
      return float(0.9);
  }
}

export class Beams {
  constructor(b = GARDEN.drums.beams) {
    this.b = b;
    this.time = uniform(0);
    this.gain = uniform(b.gain); // overall beam brightness, live (tuning panel)
    this.colours = Object.fromEntries(BEAM_PIECES.map((p) => [p, DEFAULT_PARAMS.drums[p].color])); // (the Colours panel)
    this.root = new THREE.Group();
    this.root.position.y = RECORD_BOTTOM - b.drop; // the landing plane

    const beamGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 20, 1, true).translate(0, 0.5, 0); // base at y = 0
    this.pieces = BEAM_PIECES.map((piece) => {
      const p = b.pieces[piece];
      const info = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3); // alpha, length, landed
      info.setUsage(THREE.DynamicDrawUsage);
      const geo = beamGeo.clone();
      geo.setAttribute('aInfo', info);
      const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const inf = varying(instancedBufferAttribute(info));
      const colour = uniform(new THREE.Color(...DEFAULT_PARAMS.drums[piece].color)); // (the Colours panel)
      const col = colour;
      mat.colorNode = Fn(() => {
        const along = uv().y;
        const facing = abs(normalView.dot(positionViewDirection));
        const tex = texture(p.texture, along, uv().x, inf.y, facing, this.time);
        // falling bolt: brightest at its head (bottom); standing column: bright at the plane, fading up
        const shape = inf.z.greaterThan(0.5).select(pow(float(1).sub(along), 0.8), pow(float(1).sub(along), 1.6));
        return vec4(col.mul(tex.mul(shape).mul(inf.x).mul(this.gain)), 1);
      })();
      const mesh = new THREE.InstancedMesh(geo, mat, CAP);
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.root.add(mesh);
      return { piece, info, mesh, colour };
    });

    // ripples: flat rings on the landing plane
    this.rippleCol = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 6 * 3), 3);
    this.rippleCol.setUsage(THREE.DynamicDrawUsage);
    const ringGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    ringGeo.setAttribute('aCol', this.rippleCol);
    const ringMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const rcol = varying(instancedBufferAttribute(this.rippleCol));
    ringMat.colorNode = Fn(() => {
      const d = uv().sub(0.5).length().mul(2); // 1 = ring radius
      const ring = smoothstep(0.08, 0, abs(d.sub(0.93)));
      const inner = smoothstep(1, 0.4, d).mul(smoothstep(0.2, 0.9, d)).mul(0.18);
      return vec4(rcol.mul(ring.add(inner)), 1);
    })();
    this.ripples = new THREE.InstancedMesh(ringGeo, ringMat, CAP * 6);
    this.ripples.frustumCulled = false;
    this.ripples.count = 0;
    this.root.add(this.ripples);
    // impact flashes and floating particles: camera-facing soft glows
    const GCAP = 1024;
    this.gcap = GCAP;
    this.gPos = new THREE.InstancedBufferAttribute(new Float32Array(GCAP * 3), 3);
    this.gSize = new THREE.InstancedBufferAttribute(new Float32Array(GCAP), 1);
    this.gCol = new THREE.InstancedBufferAttribute(new Float32Array(GCAP * 3), 3);
    for (const a of [this.gPos, this.gSize, this.gCol]) a.setUsage(THREE.DynamicDrawUsage);
    const gMat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    gMat.positionNode = instancedBufferAttribute(this.gPos);
    gMat.scaleNode = instancedBufferAttribute(this.gSize);
    const gcol = varying(instancedBufferAttribute(this.gCol));
    gMat.colorNode = Fn(() => {
      const d = uv().sub(0.5).length().mul(2);
      return vec4(gcol.mul(pow(smoothstep(1, 0, d), 2).add(smoothstep(0.3, 0, d).mul(0.6))), 1); // halo + hot centre
    })();
    this.glows = new THREE.Sprite(gMat);
    this.glows.count = 0;
    this.glows.frustumCulled = false;
    this.root.add(this.glows);

    this.tmp = { m4: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3() };
  }

  // a piece's colour (the Colours panel): the beams now, the ripples and flashes from the next frame
  setColour(piece, rgb) {
    this.colours[piece] = rgb;
    this.pieces.find((p) => p.piece === piece).colour.value.fromArray(rgb);
  }

  // track: gardenState.BeamTrack; on: whether the drums are shown (heard); azimuth: the camera's orbit
  // angle (the beams keep their place in the view, sector 90 deg = towards the camera)
  update(track, t, on = true, azimuth = 0) {
    const { m4, q, p, s } = this.tmp;
    this.root.rotation.y = azimuth;
    this.time.value = t;
    const { beams, ripples, glows } = on ? beamsAt(track, t) : { beams: [], ripples: [], glows: [] };
    for (const pc of this.pieces) {
      const list = beams.filter((x) => x.piece === pc.piece).slice(-CAP);
      list.forEach((x, i) => {
        const len = x.y1 - x.y0;
        p.set(x.x, x.y0, x.z);
        s.set(x.width, len, x.width);
        pc.mesh.setMatrixAt(i, m4.compose(p, q, s));
        pc.info.array.set([x.alpha, len, x.landed ? 1 : 0], i * 3);
      });
      pc.mesh.count = list.length;
      pc.mesh.instanceMatrix.needsUpdate = true;
      pc.info.needsUpdate = true;
    }
    const rl = ripples.slice(-CAP * 6);
    const rg = this.gain.value / this.b.gain; // ripples follow the overall gain (1 at the default)
    rl.forEach((r, i) => {
      p.set(r.x, 0.001, r.z);
      s.set(2 * r.radius, 1, 2 * r.radius);
      this.ripples.setMatrixAt(i, m4.compose(p, q, s));
      const c = this.colours[r.piece];
      const a = r.alpha * rg;
      this.rippleCol.array.set([c[0] * a, c[1] * a, c[2] * a], i * 3);
    });
    this.ripples.count = rl.length;
    this.ripples.instanceMatrix.needsUpdate = true;
    this.rippleCol.needsUpdate = true;
    const gl = glows.slice(-this.gcap);
    gl.forEach((g, i) => {
      this.gPos.array.set([g.x, g.y, g.z], i * 3);
      this.gSize.array[i] = g.size;
      const c = this.colours[g.piece];
      const a = g.alpha * this.gain.value;
      this.gCol.array.set([c[0] * a, c[1] * a, c[2] * a], i * 3);
    });
    for (const at of [this.gPos, this.gSize, this.gCol]) at.needsUpdate = true;
    this.glows.count = gl.length;
    return { beams, ripples, glows };
  }
}
