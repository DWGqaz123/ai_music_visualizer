// one step of a one-pole envelope follower (time constants in s): moves `y` towards `x` with the
// attack constant when rising, the release constant when falling
export function onePoleStep(y, x, dt, attack, release) {
  const tau = x > y ? attack : release;
  return y + (x - y) * (1 - Math.exp(-dt / tau));
}
