// Default visual parameters (bass core, piano disc, drum dots). Per-song overrides
// can later come from config/<id>.json "visual".

export const DEFAULT_PARAMS = {
  texSize: 512,
  maxEvents: 8,

  // kick envelope for the drums -> core coupling (visual, course 4.3): linear attack then exp decay
  drumAttack: 0.008,
  drumTau: 0.25,
  drumMinStrength: 0.25,

  // spring-damper per role: offset'' = F - k*offset - c*offset'
  spring: {
    core: { k: 40, c: 7 },
    disc: { k: 30, c: 5 },
  },

  // drum layer: one screen-space dot per drum-piece onset. Each piece owns a
  // region [x0, x1, y0, y1] in NDC; regions are large, reach towards the centre
  // and may overlap each other and the centre objects. Hits random-walk
  // inside it (`step` = fraction of the region per hit). size in CSS px;
  // tau = main fade; tail = short dim afterglow.
  drumDots: {
    capacity: 160,
    attack: 0.006,
    pop: 0.45, // size overshoot at the hit
    popTau: 0.045,
    bridges: 3, // linking dots between consecutive hits of one piece
    bridgeSize: 0.45,
    bridgeAlpha: 0.7,
    bridgeGap: 0.5, // only link hits less than this many seconds apart
    pieces: {
      ride: { region: [-0.92, -0.02, 0.1, 0.9], step: 0.14, color: [0.66, 0.5, 1.0], size: 50, tau: 0.3, tailAmp: 0.12, tailTau: 0.25, minStrength: 0.6 },
      crash: { region: [-0.5, 0.5, 0.22, 0.9], step: 0.2, color: [1.0, 0.34, 0.86], size: 160, tau: 0.8, tailAmp: 0.12, tailTau: 0.6, minStrength: 0.35 },
      hh: { region: [0.02, 0.92, 0.1, 0.9], step: 0.11, color: [0.35, 0.8, 1.0], size: 40, tau: 0.12, tailAmp: 0.12, tailTau: 0.18, minStrength: 0.3 },
      snare: { region: [-0.92, 0.05, -0.8, -0.05], step: 0.15, color: [1.0, 0.76, 0.18], size: 90, tau: 0.22, tailAmp: 0.12, tailTau: 0.3, minStrength: 0.3 },
      kick: { region: [-0.55, 0.55, -0.8, -0.15], step: 0.17, color: [1.0, 0.16, 0.22], size: 120, tau: 0.3, tailAmp: 0.12, tailTau: 0.35, minStrength: 0.3 },
      toms: { region: [-0.05, 0.92, -0.8, -0.05], step: 0.15, color: [0.2, 0.92, 0.6], size: 80, tau: 0.28, tailAmp: 0.12, tailTau: 0.3, minStrength: 0.45 },
    },
  },

  // coupling W[drums][bass]: kicks push the core outwards
  coreKick: 6.0,
  coupleDrumsToCore: 0.35,

  // bass core (AM breathing: scale = 1 + A0 * (1 + m * env_slow) * carrier(beat))
  coreRadius: 0.55,
  breathA0: 0.05,
  breathM: 2.5,
  breathBeats: 2, // carrier period in beats
  flowAmp: 0.08,
  flowAmpEnv: 0.22,
  flowFreq: 1.6,
  flowSpeed: 0.12,
  pitchLift: 0.015, // core height per semitone from the median bass pitch

  // piano disc: 3 register rings x 12 circle-of-fifths sectors, driven by the transcription
  maxNotes: 16,
  discRadii: [0.78, 0.98, 1.2], // ring centre radius (inner = left hand, outer = melody)
  discWidth: 0.13, // radial spread of each ring
  discThickness: 0.025,
  discTilt: 0.32, // rad, tilt of the disc plane towards the camera
  discSpin: 0.06, // rad/s particle drift along the rings (sectors stay fixed)
  frontPitchClass: 3, // Eb sector faces the camera
  pointerLift: 0.14, // tonal-direction bump height at |T| = 1
  pointerWidth: 0.55, // rad
  pianoAttack: 0.006,
  pianoTau: 0.6, // hammer pulse decay (s)
  hammerKick: 9.0,
  hammerWidth: 0.22, // rad around the sector centre

  // colours (placeholder until palettes are decided)
  colors: {
    bass: [1.0, 0.42, 0.16],
    drums: [0.55, 0.85, 1.0],
    piano: [0.9, 0.9, 1.0],
    vocals: [1.0, 0.75, 0.9],
    other: [0.6, 0.6, 0.9],
  },
  pointSize: 2.2,
  exposure: 1.0,
};
