// Point-sprite rendering of all particles: pos = home(t) + offset (from the sim).
// Brightness of drum particles is computed directly from t and the recent events,
// so the visual flash starts on the frame the event becomes audible.

import * as THREE from 'three';
import { COMMON, SIMPLEX } from '../sim/glsl.js';

const VERTEX = /* glsl */ `
attribute vec2 ref;
uniform sampler2D tOffset;
uniform sampler2D tAttrib;
uniform sampler2D tBase;
uniform float uStemEnabled[8];
uniform vec3 uStemColor[8];
uniform float uPointSize;
uniform float uPixelRatio;
uniform float uCoreLevel;
uniform float uCoreEnv;
uniform float uCoreHue;      // pitch-driven colour shift
uniform float uPianoAct[36];   // ring * 12 + fifths position
uniform float uPianoLevel;
varying vec3 vColor;
varying float vAlpha;
${SIMPLEX}
${COMMON}

vec3 hueShift(vec3 c, float a) {
  // rotate around the grey axis
  const vec3 k = vec3(0.57735);
  float ca = cos(a), sa = sin(a);
  return c * ca + cross(k, c) * sa + k * dot(k, c) * (1.0 - ca);
}

void main() {
  vec4 attr = texture2D(tAttrib, ref);
  int role = int(attr.r + 0.5);
  int stem = int(attr.g + 0.5);
  float seed = attr.b;
  if (uStemEnabled[stem] < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec4 b4 = texture2D(tBase, ref);
  vec3 base = b4.xyz;
  vec3 pos = homePosition(role, b4, seed) + texture2D(tOffset, ref).xyz;

  float bright = 0.0;
  float size = 1.0;
  vec3 color = uStemColor[stem];
  if (role == ROLE_DISC) {
    // sector brightness: own sector vs nearest neighbour, border softness from |T|
    float a = discAngle(b4);
    float x = fifthsCoord(a);
    float k = floor(x + 0.5);
    float f = x - k;                       // -0.5..0.5 from the sector centre
    float soft = mix(0.45, 0.05, uTonalMag);
    float own = 1.0 - 0.5 * smoothstep(0.5 - soft, 0.5, abs(f));
    int ring = int(b4.y + 0.5);
    float actOwn = uPianoAct[ring * 12 + int(mod(k, 12.0))];
    float actNb = uPianoAct[ring * 12 + int(mod(k + sign(f), 12.0))];
    float act = own * actOwn + (1.0 - own) * actNb;
    float hammer = 0.0;
    for (int i = 0; i < MAX_NOTES; i++) hammer += hammerAt(a, b4.y, i);
    float d = angDiff(a, uTonalAngle) / uPointerWidth;
    float pointer = uTonalMag * exp(-d * d);
    bright = 0.03 + 0.04 * uPianoLevel + 1.1 * act + 1.2 * min(hammer, 1.5) + 0.25 * pointer;
    size = 0.6 + 0.7 * act + 0.6 * min(hammer, 1.0);
    color = mix(color, vec3(1.0, 0.95, 0.85), min(hammer, 1.0) * 0.5);
  } else if (role == ROLE_CORE) {
    float r = length(base);
    bright = 0.10 + 0.8 * uCoreLevel * (1.0 - 0.6 * r) + 0.35 * uCoreEnv;
    color = hueShift(color, uCoreHue);
    size = 0.8 + 0.6 * uCoreLevel;
  }

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uPointSize * uPixelRatio * size * (4.0 / -mv.z);
  vColor = color;
  vAlpha = bright;
}
`;

const FRAGMENT = /* glsl */ `
uniform float uExposure;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d) * 4.0;
  if (r2 > 1.0) discard;
  float a = (1.0 - r2);
  a *= a;
  gl_FragColor = vec4(vColor * vAlpha * a * uExposure * 0.35, 1.0);
}
`;

export class ParticleView {
  constructor(sim, stems, params, sharedUniforms) {
    const size = sim.size;
    const n = size * size;
    const ref = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      ref[i * 2] = ((i % size) + 0.5) / size;
      ref[i * 2 + 1] = (Math.floor(i / size) + 0.5) / size;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('ref', new THREE.BufferAttribute(ref, 2));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);

    const enabled = new Array(8).fill(0);
    const colors = new Array(8).fill(null).map(() => new THREE.Vector3(1, 1, 1));
    stems.forEach((st, i) => {
      colors[i].fromArray(params.colors[st.id] ?? [1, 1, 1]);
    });

    this.uniforms = {
      ...sharedUniforms,
      tOffset: { value: null },
      tAttrib: { value: sim.attribTex },
      tBase: { value: sim.baseTex },
      uStemEnabled: { value: enabled },
      uStemColor: { value: colors },
      uPointSize: { value: params.pointSize },
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      uExposure: { value: params.exposure },
      uCoreLevel: { value: 0 },
      uCoreEnv: { value: 0 },
      uCoreHue: { value: 0 },
      uPianoAct: { value: new Float32Array(36) },
      uPianoLevel: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.stems = stems;
  }

  setEnabled(stemId, on) {
    const i = this.stems.findIndex((s) => s.id === stemId);
    if (i >= 0) this.uniforms.uStemEnabled.value[i] = on ? 1 : 0;
  }

  isEnabled(stemId) {
    const i = this.stems.findIndex((s) => s.id === stemId);
    return i >= 0 && this.uniforms.uStemEnabled.value[i] > 0.5;
  }
}
