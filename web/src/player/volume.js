// The player's volume: a slider 0..1 on a dB scale (it sounds even along the slider), -50 dB at the
// bottom end, 0 dB at the top; 0 is silence. The garden does not follow it (it is after everything the
// garden reads: SongPlayer's output node).

export const MIN_DB = -50;

export function sliderToGain(v) {
  if (!(v > 0)) return 0;
  return 10 ** ((MIN_DB * (1 - Math.min(1, v))) / 20);
}

export function gainToSlider(g) {
  if (!(g > 0)) return 0;
  const db = 20 * Math.log10(Math.min(1, g));
  return Math.max(0, 1 - db / MIN_DB);
}
