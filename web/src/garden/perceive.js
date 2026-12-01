// The brightness curve (pure; DESIGN.md 亮度感知曲线). The sound side is logarithmic already (levels are dB
// mapped to 0..1), but the picture used those 0..1 as physical light, and the eye is not linear either: what is
// seen goes about as level^0.45, so loud passages hardly get brighter. An audio value that drives a brightness
// goes through x^gamma first (gamma: one value for the whole garden, the Brightness panel's "Brightness curve";
// 1: unchanged). 0 and 1 stay; in between it gets darker, so the contrast grows.
// Only brightness: heights, radii, displacements and shakes use the value as it is.

export const CURVE = { min: 1, max: 3, step: 0.05, value: 1 };

// x (0..1; outside it is limited) through the curve
export function perceive(x, gamma = 1) {
  const c = Math.min(1, Math.max(0, x));
  return gamma === 1 ? c : c ** gamma;
}

// the same for a value that runs to `top` instead of 1 (an excitation capped at 1.5): 0 and `top` stay; above
// `top` unchanged
export function perceiveTo(x, top, gamma = 1) {
  return gamma === 1 || x >= top ? x : top * perceive(x / top, gamma);
}
