// Visual parameters shared by the garden: piano particle rings, drum piece colours and thresholds,
// the drum envelope of the HUD sync box. Garden-specific shapes and motion are in garden/gardenState.js.

export const DEFAULT_PARAMS = {
  texSize: 512,
  maxEvents: 8,

  // drum envelope of the HUD sync box (visual, course 4.3): linear attack then exp decay
  drumAttack: 0.008,
  drumTau: 0.25,
  drumMinStrength: 0.25,

  // drum pieces: beam colour and the onset strength a hit needs to show
  drums: {
    ride: { color: [0.66, 0.5, 1.0], minStrength: 0.6 },
    crash: { color: [1.0, 0.34, 0.86], minStrength: 0.35 },
    hh: { color: [0.35, 0.8, 1.0], minStrength: 0.3 },
    snare: { color: [1.0, 0.76, 0.18], minStrength: 0.3 },
    kick: { color: [1.0, 0.16, 0.22], minStrength: 0.3 },
    toms: { color: [0.2, 0.92, 0.6], minStrength: 0.45 },
  },

  // piano rings: 3 register rings x 12 circle-of-fifths sectors, driven by the transcription.
  // Particles sit on a spring: offset'' = F - k*offset - c*offset'
  spring: { k: 30, c: 5 },
  maxNotes: 16,
  discRadii: [0.78, 0.98, 1.2], // ring centre radius (inner = left hand, outer = melody)
  discWidth: 0.13, // radial spread of each ring
  discThickness: 0.025,
  discTilt: 0.32, // rad, tilt of the ring plane towards the camera
  discLift: 0, // ring centre height
  discSpin: 0.06, // rad/s particle drift along the rings (sectors stay fixed)
  frontPitchClass: 3, // Eb sector faces the camera
  pointerLift: 0.14, // tonal-direction bump height at |T| = 1
  pointerWidth: 0.55, // rad
  pianoAttack: 0.006,
  pianoTau: 0.6, // hammer pulse decay (s)
  hammerKick: 9.0,
  hammerWidth: 0.22, // rad around the sector centre
  pianoColor: [0.9, 0.9, 1.0],
  pointSize: 2.2,
  exposure: 1.0,
};
