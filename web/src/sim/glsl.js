// Shared GLSL chunks for the simulation and render shaders.

// 3D simplex noise — Ian McEwan, Stefan Gustavson (Ashima Arts), MIT License.
// https://github.com/stegu/webgl-noise
export const SIMPLEX = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

// curl of a 3-component noise potential (finite differences) -> divergence-free flow
vec3 curlNoise(vec3 p) {
  const float e = 0.1;
  vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
  vec3 o1 = vec3(0.0), o2 = vec3(31.4, 17.2, 5.9), o3 = vec3(-11.7, 43.1, 23.3);
  float a_y = snoise(p + o1 + dy) - snoise(p + o1 - dy);
  float a_z = snoise(p + o1 + dz) - snoise(p + o1 - dz);
  float b_x = snoise(p + o2 + dx) - snoise(p + o2 - dx);
  float b_z = snoise(p + o2 + dz) - snoise(p + o2 - dz);
  float c_x = snoise(p + o3 + dx) - snoise(p + o3 - dx);
  float c_y = snoise(p + o3 + dy) - snoise(p + o3 - dy);
  // potential A = (a, b, c); curl = (dc/dy - db/dz, da/dz - dc/dx, db/dx - da/dy)
  return vec3(c_y - b_z, a_z - c_x, b_x - a_y) / (2.0 * e);
}
`;

// Event uniforms + envelope + per-role home(t). Shared by sim and render.
export const COMMON = /* glsl */ `
#define MAX_EVENTS 8
#define MAX_NOTES 16
#define ROLE_CORE 0
#define ROLE_DISC 2
#define TAU 6.28318530718
#define SECTOR (TAU / 12.0)

// piano disc
uniform float uDiscRadii[3];
uniform float uDiscWidth;
uniform float uDiscThickness;
uniform float uDiscTilt;
uniform float uDiscSpin;
uniform float uSectorOffset;  // angle of fifths position 0 (C)
uniform float uTonalAngle;    // disc angle of arg T
uniform float uTonalMag;      // |T| x activity
uniform float uPointerLift;
uniform float uPointerWidth;
uniform float uNoteT[MAX_NOTES];
uniform float uNoteVel[MAX_NOTES];
uniform float uNoteSector[MAX_NOTES]; // fifths position 0..11
uniform float uNoteRing[MAX_NOTES];
uniform float uPianoAttack;
uniform float uPianoTau;
uniform float uHammerWidth;

uniform float uTime;
uniform float uEvT[MAX_EVENTS];
uniform float uEvLow[MAX_EVENTS];
uniform float uAttack;
uniform float uTau;

uniform float uCoreRadius;
uniform float uCoreScale;   // AM breathing, computed from t on the CPU
uniform float uFlowAmp;
uniform float uFlowFreq;
uniform float uFlowSpeed;
uniform float uCoreLift;    // pitch -> height


float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

// visual event envelope: linear attack, exponential decay (course 4.3)
float eventEnv(float dt) {
  if (dt < 0.0) return 0.0;
  if (dt < uAttack) return dt / uAttack;
  return exp(-(dt - uAttack) / uTau);
}

float pianoEnv(float dt) {
  if (dt < 0.0) return 0.0;
  if (dt < uPianoAttack) return dt / uPianoAttack;
  return exp(-(dt - uPianoAttack) / uPianoTau);
}

// signed shortest angular difference a - b in (-pi, pi]
float angDiff(float a, float b) {
  return mod(a - b + 0.5 * TAU, TAU) - 0.5 * TAU;
}

// disc particle's current angle: particles drift, sectors stay fixed
float discAngle(vec4 b) {
  return b.x + uDiscSpin * uTime * (1.0 + 0.15 * b.y);
}

// continuous circle-of-fifths coordinate (0..12) at a disc angle
float fifthsCoord(float angle) {
  return mod((angle - uSectorOffset) / SECTOR, 12.0);
}

vec3 discNormal() {
  return vec3(0.0, cos(uDiscTilt), sin(uDiscTilt));
}

vec3 tiltDisc(vec3 p) {
  float c = cos(uDiscTilt), s = sin(uDiscTilt);
  return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
}

// hammer pulse weight of note i on a disc particle (sector + ring proximity)
float hammerAt(float angle, float ring, int i) {
  float centre = uSectorOffset + uNoteSector[i] * SECTOR;
  float d = angDiff(angle, centre) / uHammerWidth;
  float ringMatch = abs(ring - uNoteRing[i]) < 0.5 ? 1.0 : 0.12;
  return exp(-d * d) * ringMatch * pianoEnv(uTime - uNoteT[i]) * uNoteVel[i];
}

vec3 homePosition(int role, vec4 base, float seed) {
  if (role == ROLE_DISC) {
    float a = discAngle(base);
    float r = uDiscRadii[int(base.y + 0.5)] + base.z * uDiscWidth;
    float d = angDiff(a, uTonalAngle) / uPointerWidth;
    float h = base.w * uDiscThickness + uPointerLift * uTonalMag * exp(-d * d);
    return tiltDisc(vec3(r * cos(a), h, r * sin(a)));
  }
  if (role == ROLE_CORE) {
    vec3 p = base.xyz * uCoreRadius * uCoreScale;
    // simplex curl peaks around |curl| ~ 10; soft-normalise to < 1 so uFlowAmp is a distance
    vec3 c = curlNoise(base.xyz * uFlowFreq + vec3(0.0, 0.0, uTime * uFlowSpeed) + seed * 0.01) * 0.25;
    p += uFlowAmp * c / (1.0 + length(c));
    p.y += uCoreLift;
    return p;
  }
  return base.xyz;
}
`;
