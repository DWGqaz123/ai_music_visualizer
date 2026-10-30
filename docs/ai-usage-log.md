# AI usage log

Course requirement: record what AI wrote and what the student decided.

## 2026-10-28 — M1 setup (bass core + drum shockwave)

**Student decided**
- Scope and visual direction (DESIGN.md): two songs, onion-layer particle body,
  M1 = bass core + drum shockwave only.
- Use local git only for now; M1 demo excerpt = 0:00–1:00.

**AI (Claude Code) implemented**
- `analysis/`: uv project; `separate.py` (Demucs htdemucs_6s via Python API +
  residual stem), `features.py` (RMS→dB→0–1, one-pole envelopes, STFT bands,
  centroid, pYIN, piano CQT chroma + circle-of-fifths DFT, FM phase),
  `events.py` (spectral-flux onsets, drum low/high bands, beats),
  `export.py`, `report.py`, `sync_check.py`.
- `web/`: Vite + three; StemPlayer (AudioContext master clock with output-latency
  compensation), FeatureSampler, EventTrack, BeatGrid, GPGPU spring-damper sim,
  point-sprite renderer + bloom, debug HUD, transport bar; unit + browser tests.
- Engineering choices made by AI (open for review): stem audio exported as
  16-bit WAV excerpt; drum shockwave = radial push + travelling ripple on the shell;
  bass AM carrier period = 2 beats from the beat grid; simplex curl noise for the
  core flow; placeholder colours.

**Findings reported to student (need listening / decisions)**
- guitar stem ≈ −39 dB, 96 % energy in 60–250 Hz → likely bleed, provisionally
  merged into `other`.
- residual ≈ −29 dB, mostly 250 Hz–4 kHz.
- Piano chroma on the piano stem confirms the B♭ ↔ E♭ oscillation; tonal
  direction (fifths DFT k=1) is stable → piano layer v2 looks viable; register
  split is weakly differentiated.
- Student decided: piano + bass from BS-Roformer-SW, drums further split with
  DrumSep, harmony/karaoke split deferred until the vocal layer exists. AI added
  `analysis/separation/` (separate uv env for python-audio-separator, because it
  pins an older rotary-embedding-torch than beat_this needs), made the residual
  config-dependent, and switched drum event fields to DrumSep pieces.
- Student decided: use MVSEP (online, student's API key) for as many stems as
  possible. AI wrote `analysis/separation/mvsep.py` (API client),
  `analysis/ingest_mvsep.py` (gain correction), ran Mega 53-stem as a diagnosis
  (no guitar; acoustic piano; strings/orchestral percussion from 49 s), and
  switched bass/drums/drum pieces/vocals to MVSEP, piano kept on SW, other =
  remainder, guitar dropped.
- Student decided: consolidate final stems, delete superseded ones (keep Mega 53
  diagnosis + accompaniment), and make drums a separate layer of percussive dots
  across the screen driven by individual drum pieces. AI wrote `finalize.py`
  (songs/<id>/final/ with drums/<piece>.wav + provenance), per-piece onset lists
  in events.py, verified features unchanged (max diff 0.0) before deleting.
- Student decided: piano layer data from transcription. AI ran Transkun (MVSEP)
  on final/piano.wav, wrote `transcription.py` (notes JSON, pedal-aware piano
  roll, validation) and MIDI-derived channels in features.py. Validation: 100 %
  of audio piano onsets matched by a MIDI onset (≤ 50 ms), chroma correlation
  median 0.82, tonal direction within one fifth in 95 % of frames; audio flux
  onsets lag MIDI starts by ~30 ms.
- Student decided: build the piano layer now, re-split registers, drive it with
  MIDI. AI chose the split from the note histogram (48/60, natural left/right-hand
  gap), implemented PianoTrack (pedal-aware activation per ring x fifths sector),
  disc home(t), sector brightness with |T|-controlled edges, tonal pointer bump,
  hammer pulses via the spring-damper sim, HUD piano strip, layer toggle keys,
  and unit tests.
- Student decided: delete the temporary white drum shell, start the real drum
  layer with a different colour per drum piece and larger dots. AI removed the
  shell code, wrote DrumDots (screen-space dot per drum-piece onset, hashed
  fixed position, pop + exponential fade), proposed the colour/size table, and
  added per-piece onset parameters after finding crash re-triggering every
  0.1 s in the chorus (267 -> 27 crash onsets).
- Student decided: same drum piece in the same region, consecutive hits in a
  row with a sticky afterglow. AI implemented per-piece rows (cymbals top,
  kick/snare/toms bottom), column-per-hit layout, a dim envelope tail and
  bridge dots between consecutive hits, as a pure layout function with tests.
- Student decided: random placement inside a bounded area per piece (not one
  direction), shorter afterglow. AI replaced rows with per-piece regions and a
  bounded random walk (reflecting edges), cut the tail to 12 % / tau <= 0.6 s, and
  bridged only hits <= 0.5 s apart; tests updated.
- beat_this installed (student approved): 424 beats, 106 downbeats, 4/4,
  median IBI 0.500 s → 120 BPM (librosa on the mix had estimated ≈117.5 BPM).

## 2026-10-29 — WebGPU / MLS-MPM migration, step 0–1

**Student decided**
- Migrate to WebGPU with an MLS-MPM 3D liquid (task doc `docs/tasks/2026-10-28-webgpu-mpm-migration.md`).
- Connect the public GitHub repo, commit the WebGL2 version as baseline (tag `webgl2-baseline`), work on branch `webgpu-mpm`.

**AI (Claude Code) implemented**
- Step 0: verified no audio / derived data / `.env` in the commit, committed, tagged and pushed.
- Step 1: `web/sandbox/mpm.html` + `mpm.js`, a port of the three.js r186 MLS-MPM example (MIT) without
  gravity, with per-layer home springs on a static onion layout, key-triggered kick / snare / spin
  forces (smooth envelopes, speed limit), live tuning via the three.js Inspector, a GPU-readback
  divergence monitor with auto-reset, and benchmark / stress scripts (`test/mpm-bench.mjs`,
  `test/mpm-stress.mjs`). Results reported to the student.
- Student decided after step 1: liquid feel OK for now; 131k particles, 1 substep; per-layer
  liquidity as proposed by AI (bass most liquid, piano stiffest, vocals medium, halo loose).
  AI applied these as sandbox defaults, shrank particles to fix halo occlusion, and made the
  rest density self-calibrate from the home layout.
- Step 2: AI ported the renderer to WebGPU in a parallel entry (`webgpu.html`, `src/webgpu/`): TSL compute
  for the offset spring-damper, TSL ports of home(t) / piano disc / envelopes, the same simplex noise in WGSL,
  instanced sprites, clip-space drum dots, TSL bloom. Found and fixed a TSL pitfall (`t.mix(a, b)` means
  mix(a, b, t)) and calibrated background colour and bloom strength so WebGL2 and WebGPU screenshots match
  (~0.01/255 mean difference). Unit tests, e2e pause/seek checks (both backends) and build pass.

## 2026-10-29 — Floating garden (visual direction D)

**Student decided**
- New concept: a floating 3D garden — cuboid mountain driven by bass, piano rings kept as they are,
  a record-like base, drums as 3D spheres anywhere in space, vocals as one separate offset floating ring.
- From AI's options: pause MPM and use solid geometry; spectrum mountain (bands by distance from the
  centre); neon glow on dark background; record rotation locked to the beat.

**AI (Claude Code) implemented**
- `analysis/features.py`: bass CQT spectrum channels `spec_0..23` (2 semitones per band from MIDI 24,
  shared dB range, one-pole envelope); config `spectrum` block.
- `web/garden.html`, `src/main-garden.js`, `src/garden/gardenState.js` (pure mappings + parameters),
  `src/garden/GardenGPU.js` (instanced cuboid mountain, record shader, 3D drum orbs, TSL-deformed vocal torus);
  3D option for the drum region walk; `discLift` for the piano disc; camera view option in SceneGPU.
- AI choices open for review: column layout / heights, record grooves and beat ticks, orb regions and sizes,
  vocal ring position / tilt / contour harmonics, all brightness levels.
- Tests: `test/garden.test.js`; e2e pause/seek checks pass on garden.html and still on webgpu.html.
- Student tuning after the first look: vocal ring 2x larger and centred on the garden axis, turning
  slowly around it (30 s per turn), light purple; drum orbs 1.5x larger and brighter; fewer mountain
  columns (349 -> 161) and the outer ring mapped to bands that the bass actually plays (AI measured
  triggered columns with `test/garden-activity.mjs`: outer 30 % -> 50 %).
- Student tried the album cover printed on the record (picture disc with grooves) and rejected it; reverted.
- Student decided: play the whole song instead of the 0:00–1:00 excerpt. AI made `excerpt.end: null`
  mean the whole song in export.py and re-exported the stems (209.4 s; reconstruction error −77 dB).
- Student decided: a small ball on the summit, thrown up by the bass and falling naturally, always spinning.
  AI implemented `SummitBall` (rides the highest central columns, launch = surface speed capped at 2.6 m/s,
  gravity 5, soft bounce, 4 s re-simulation after a seek) and a gridded glowing sphere; `test/ball-stats.mjs`
  measures it over the song (≈ 0.9 hops/s, 28 % of the time in the air, p90 hop 0.47).
- Student tuning: summit ball tried as beeswax amber, then blue wax, then back to the glowing grid in blue;
  grid lines turn dark as the ball brightens in flight so the grid always shows; spin-axis tilt direction
  chosen by the student from AI's close-up comparison. Vocal ring also turns around a horizontal axis
  (45 s per turn); vertical turn slowed to 90 s.
- Student decided: drum orbs get a struck-surface ripple, then smaller orbs. AI added camera-facing ripple
  rings (2 per hit, 0.08 s apart, ease-out growth to 3.6x the orb radius over 0.6 s, `rippleLayout` + tests)
  and scaled orb sizes by 0.7.
