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

## 2026-10-30 — Drum layers (task `docs/tasks/2026-10-30-drum-layers.md`)

**Student decided**
- Layer the drums by piece: kick = ground, snare = middle, hh = record edge, ride / crash = sky, toms = far away,
  each with a visual that fits its role and acts on the garden objects (design in DESIGN.md "鼓组分层").

**AI (Claude Code) implemented and chose the start values**
- Pure functions in `gardenState.js` with tests: kick shock wave (`kickWindow`, `kickWave`), record ripples
  (`kickRipples`), bar position / 16th slot from the downbeats (`barPos`, `barSlot`), `hhTicks`, `rideStars`,
  `crashState`, `tomRipples`; `SummitBall` takes the kick wave as extra ground and kicks as capped impulses;
  `ringWalk` for the snare band.
- Renderers in `GardenGPU.js`: wave in the mountain, kick ripples + 16 hh ticks in the record shader,
  `RideStars`, `CrashSky` (aurora + sky flash; bloom boost in main), `TomRipples`.
- Found and fixed: the record turn was counted from the first beat (a pickup at 0.38 s), one beat off the
  bar; it is now locked to the downbeats.
- Adjusted from the task's start values after looking at frames: crash sky flash / aurora / bloom boost much
  lower (the first try turned the whole frame pink); toms moved to 7–10 units (the camera orbits at ~5);
  ride band lowered to 1.5–2.2 (it was above the default view).
- Checks: unit tests; e2e pause / seek; `test/garden-seek.mjs` (same frame, pixel-identical, after seeks
  from different positions); 0:40–1:00 recording via `test/garden-record.mjs` (video only).
  Not done: `sync_check.py` needs a screen recording with audio, which headless Chrome cannot make.
- Student decided: hh ticks become small cuboids that pop outwards (away from the centre) and slowly return.
  AI made them instanced boxes on the record (pop 0.22, attack 12 ms, return tau 0.3 s).
- Student decided: the hh blocks are part of the record itself, outer face on the rim. AI made them full-thickness
  blocks flush with the edge and drew dark cut-outs in the record shader that show when a block pops out.
- Student decided: a resting hh block must be invisible. AI shares one surface function between the record and the
  blocks (evaluated at the block's home position in record coordinates), so blocks only show while popped.
- Student decided: the record turns too fast. AI slowed it from 1 bar to 4 bars per turn (still locked to the downbeats).
- Student decided: kick acts on the record, not on the bass columns. AI removed the mountain shock wave and made
  the record's top surface a finely divided disc that a raised wave runs across (`recordWaveHeight` + test); the
  ball keeps its kick impulse.

## 2026-10-30 — Rhythm world below the record (task `docs/tasks/2026-10-30-drums-underworld.md`)

**Student decided**
- The record is the boundary: pitch world above (mountain, piano, vocals), rhythm world below (drums), growing
  downwards like a reflection. Kick becomes a round peak hanging under the record with a felt "shake".

**AI (Claude Code) implemented and chose the start values**
- Kick peak = impulse response of an under-damped second-order (mass-spring-damper) system, summed over the
  last 8 kicks: x(t) = sum s A e^(-zeta w tau) sin(w_d tau), f = 8 Hz, zeta = 0.25 (first maximum 27 ms after the
  hit, 2-3 rebounds, settled in ~0.4 s), clamped above and below (`kickImpulse`, `kickPeak`, tests). Course link:
  resonance / impulse response of a second-order system. The record and the garden above thump by 0.012 x / A.
- Removed the kick wave on the record's top surface; the ball keeps its kick impulse.
- Mirrored snare / toms / ride / crash below the record; crash aurora hangs upside down and rises, the sky wash
  became an abyss glow lighting the record's underside and the peak; underside shading (reflection + edge ring).
- Camera: lowered to [0, 0.45, 5.6] -> [0, -0.35, 0] (the task's start value hid the resting peak behind the
  record's front edge); alternative `?cam=bob` drifts with a 32-beat period, for the student to compare.
- Checks: unit tests; e2e pause / seek; `garden-seek.mjs` pixel-identical after seeks; recording 0:40-1:00.
  `sync_check.py` still needs a recording with audio (not possible headless).

## 2026-10-31 — Drum disc (task `docs/tasks/2026-10-31-drum-disc.md`)

**Student decided**
- No hanging peak; the drums should read as one whole: every piece on one face-down disc under the record
  (a ring step sequencer: one track of 16 cells per piece, one turn = one bar). Not to commit the underworld
  version first.

**AI (Claude Code) chose the track layout and start values and implemented it**
- `src/garden/DrumDisc.js` (plate with seams, pointer, kick cap, snare runs, crash rim; 64 instanced pillars;
  ride drops; crash curtain; axle) and pure functions in `gardenState.js` with tests: `slotTrack`, `slotPops`,
  `slotAfterglow` (last 4 bars, e^(-bars ago / 2), capped), `snareRuns` / `snareRunAt`, `rideDrops`,
  `kickShake`, `discHang`, `slotAngle` / `pointerAngle`.
- Kick shake = impulse response of an under-damped second-order system (f = 8 Hz, zeta = 0.25, last 8 kicks),
  now moving the whole disc along its normal and rocking it (course link: second-order resonance).
- Deviations found while building, reported to the student: slots use the nearest 16th instead of floor (with
  floor, early onsets fell one cell back; with rounding kick sits on 0/2/7/9/11 for >= 99 % of hits); the disc
  hangs lower at larger tilts (R sin(tilt) + 0.12) because at 45 degrees its near rim would cut through the record;
  auto-orbit of the camera turned off (the disc's tilt assumes a fixed camera); the shake response is normalised
  so 0.12 is the drop of one s = 1 kick.
- Removed: hanging peak and its underside glow, snare orbs and their ring band, ride star band, toms horizon
  ripples, the big aurora and the lower-hemisphere wash, the 16 hh blocks on the record edge, with their pure
  functions and tests (`ringWalk`, `rippleLayout`, `orbPieces`, `kickPeak`, `peakProfile`, `hhTicks`,
  `rideStars`, `tomRipples`).
- Checks: unit tests; e2e pause / seek; `garden-seek.mjs` pixel-identical after seeks; tilt 30 / 45 / 60
  screenshots; 47 / 50 / 65 s; `?cam=bob`; recording 0:40-1:00. `sync_check.py` still needs a recording with
  audio.
- Student decided: the drum disc is simply the record's other side (one body), no tilt, no hanging, no axle;
  the kick shakes only the disc, the record stays still. AI made the disc a thin skin under the record with the
  record's radius (tracks scaled x1.15), removed tilt / hang / axle / thump and the record's own underside
  shading, set the drop to 0.06, compared camera heights (-0.7 / -1.6 / -2.6) and chose -1.6, and turned the
  camera's auto-orbit back on.
- Student decided: drop the clock / ring idea; each drum piece sits in its own corner of the underside as a clump
  of hanging pillars, like peaks or plants, with a resting length when quiet. AI placed the clumps (kick in the
  centre, the others at the four diagonals), laid pillars on a sunflower spiral with a peak-shaped resting length
  (`clusterLayout` + tests), kept the 16th-of-the-bar mapping for grid pieces (pillar k = 16th k) and a hashed
  pillar for ride, kept after-light, kick shake and crash, and removed the pointer, rings, seams, snare runs and
  ride drops with their functions and tests.
- Student decided: not only cuboids; fewer, larger, tidier pillars per clump. AI gave each piece its own shape
  (kick hexagonal prisms, snare boxes, hh downward cones, toms cylinders, ride triangular prisms), 8 pillars
  (ride 6) in a centre + ring layout without jitter, and folded the 16ths onto 8 pillars (pillar = the 8th in
  the bar); tests updated.
- Student decided (with a reference image of a ribbon made of cubes): replace the clumps with a triangular-prism
  "waterfall" under the record, three faces of small translucent 3D cubes in different colours, fading with depth,
  cubes extending with the rhythm. From AI's options: faces = kick / snare / hh; motion = "time waterfall"; toms,
  ride and crash hidden for now (to be designed later). AI implemented `Waterfall.js` and `facePulse` (16 columns
  = 16ths of the bar, a hit's bump enters the top of its column and flows down one row per 62.5 ms; the kick face
  rings with the second-order impulse response) with tests, removed the clumps, disc plate, crash rim / curtain /
  bloom boost and the unused functions (`clusterLayout`, `slotPops`, `slotAfterglow`, `kickShake`, `crashState`).
  First render was white (additive overlap of many translucent cubes); brightness lowered to 0.09 at rest.
- Student decided: when it moves, the whole face moves together, pushed downwards like a wave. AI changed
  `facePulse` so a hit drives the whole top row (slightly curved front, 12 ms per column from the middle) and
  the band travels down; dropped the per-column 16th mapping and the then-unused `slotTrack` / `barSlot` /
  `barPhase` with their tests; lowered the hit brightness (a wave lights a whole row).
- Student decided: separate the three faces (no seamless prism) and make the cubes solid with texture. AI pushed
  each panel out by 0.55 (open corners), switched to lit, slightly rounded solid cubes (RoundedBoxGeometry,
  MeshStandardNodeMaterial, a key light + hemisphere fill used only by the waterfall), colour fading into the
  background with depth and an emissive glow for the wave; first try was too bright under bloom, toned down.
- Student decided: fewer cubes, not so regular, a feeling of falling water, cubes moving on their own. AI replaced
  the grid with a loose stream per panel (110 cubes, random position / size / spin, falling at 0.22 units/s and
  wrapping, swaying; `streamCubes` / `cubeAt`), and made the wave a function of each cube's current depth
  (`facePulse` at given points, travelling at 1.1 units/s); tests updated.
- Student decided: spheres instead of cubes. AI swapped the geometry, renamed the helpers (`streamBalls`, `ballAt`) and
  dropped the self-spin (invisible on a sphere).
- Student decided: all balls the same size. AI set one diameter (0.08, the old average).
- Student decided: no natural downward flow; instead an inertia trail with the rotation. AI made the waterfall turn
  with the record and gave each depth the record's angle 0.6 s per unit depth earlier (`trailAngle` + test), so the
  panels twist into a trailing spiral; the balls keep a fixed depth (falling removed).

## 2026-11-02 — Drum beams (replacing the waterfall)

**Student decided**
- Drums are beams of light falling from the sky, hitting the space a little below the record with ripples;
  thickness / colour / texture tell the drum pieces apart; consecutive hits of one drum appear one after
  another in a region (a dense run makes a row of beams).

**AI (Claude Code) implemented and chose the start values**
- `gardenState.js`: `beamSpots` (runs of hits < 0.4 s apart step along a straight line inside the piece's sector,
  reflected at its edges; a pause starts a new row), `BeamTrack`, `beamsAt` (a beam falls at 18 units/s so it
  lands exactly at the hit, then stands and fades; ripples); tests (row inside the sector, landing time, fade,
  per-piece widths, kick throb, seek invariance).
- `Beams.js`: one instanced open cylinder per piece with its own texture shader (kick core, snare spiral, toms
  bands, hh sharp, ride dashes, crash haze), ripples as flat rings. Kick keeps the second-order resonance as a
  throb of its column width. All six pieces are shown again.
- Removed the waterfall (`Waterfall.js`, `streamBalls`, `ballAt`, `trailAngle`, `facePulse`, its lights);
  camera back above the record ([0, 0.6, 6.2] -> [0, -0.2, 0]); first render too bright (kick column near the
  camera tinted the frame), overall gain 0.55.
- Student decided: beams keep a fixed place (not turning with the record / view), toms and ride get the solid bright
  core, all drums behind and beside the record (never in the 180 deg facing the camera). AI moved the sectors into
  180-360 deg, made the beam group follow the camera's orbit angle so beams stay put on screen, and switched toms /
  ride to the 'core' texture (the 'bands' / 'dashed' textures removed).
- Student decided: crash moves to the front of the view; the initial camera goes back to the original slightly
  downward view. AI set the crash sector to 65-115 deg (radius 2.3-3.0) and the camera to [0, 1.9, 4.9] -> [0, 0.4, 0].
- Student decided: the five non-crash drums only on the two sides (none behind), further out; the initial camera
  pulled back. AI put snare / hh / toms on the left (150-210 deg) and kick / ride on the right (-20-30 deg) at radius
  2.4-3.4, and moved the camera to [0, 2.4, 6.6] -> [0, 0.4, 0].
- Student decided: the beam end should not just vanish; add an impact when it hits the ground, and particles
  floating out after it lands. AI added an impact flash (pop + 0.1 s fade) and per-piece particle bursts that spread
  out and float up for 1.6 s, both pure in t inside `beamsAt` (test added), rendered as additive sprites.

## 2026-11-03 — Second song: Love Never Felt So Good (Michael Jackson, DM Classic Radio Mix)

**Student decided**
- Apply the same visuals to a second song; first run the identification and separation steps and see which
  instruments there are; then continue with the pipeline.

**AI (Claude Code) did**
- MVSEP Mega 53-stem diagnosis plus dedicated checks (guitar, organ, synth, strings, brass): no guitar / organ;
  strings and brass are real layers; tempo 120 BPM 4/4 (beat_this).
- Same pipeline as song 1: MVSEP vocals / drums / bass / DrumSep, local BS-Roformer-SW piano, gain correction
  (ingest_mvsep.py now also handles strings / brass), finalize (stems sum to the mix within -155 dB), Transkun piano
  transcription, features, events, web export. Chose (open for review): strings and brass as separate stems,
  piano register split at MIDI 52 / 68 from the note histogram.
- `config/love-never-felt-so-good.json`; the garden loads it with `?song=love-never-felt-so-good`, no code changes.

**Student decided:** drum beam brightness adapts to each song's drum density (instead of per-song tuning).

**AI (Claude Code) did**
- `densityDim` in gardenState.js: per piece, factor = (reference rate / song rate)^0.75, floor 0.35, never above 1;
  reference rates are Stop This Flame's, so song 1 is unchanged. Applied to beams, ripples, flashes and particles.
  Song 2: snare 0.40, crash 0.72, kick 0.96, hh 0.95. Two new tests (45 pass).

**Student decided:** side drum beams reach further into the depth, with bigger gaps between pieces.

**AI (Claude Code) did**
- New sectors (12 deg gaps, radius 2.4-3.6): left snare 132-156, hh 168-192, toms 204-228; right ride 24-48,
  kick -24..12; crash unchanged. Tests pass; checked in screenshots.

**Student decided:** the automatic density dimming was not visible enough; add an on-page slider panel so the
viewer can tune brightness by hand. (Student also raised the density power to 0.9 in gardenState.js.)

**AI (Claude Code) did**
- `web/src/ui/TunePanel.js` (button top right, or T): sliders for overall beam brightness, one factor per drum
  piece (default = its density factor, marked 自动), and bloom strength; 自动 resets; values remembered per song
  in localStorage (best effort). `BeamTrack.setDim`, live `Beams.gain` uniform. Checked in headless Chrome.
- Student: the panel should cover the whole image, not only the drums. Added a master exposure on the final image
  (SceneGPU), brightness uniforms for the mountain, record, ball, vocal ring and piano particles (their existing
  exposure); the panel now has sections 整体 / 各元素 / 鼓件. Checked in headless Chrome.

**Student decided:** add a polished song switcher to the garden page.

**AI (Claude Code) did**
- `config/songs.json` (song index: title, artist, version, year, BPM, duration, two accent colours) and
  `web/src/ui/SongSwitcher.js`: a frosted pill at the top centre with the current song and a spinning mini vinyl
  (CSS, in the song's colours; no cover art since the repo is public); it opens a list of song cards with year /
  BPM / duration and a "now playing" indicator. Choosing a song fades the screen out and reloads with ?song=; the
  page fades in once the scene runs. Narrow screens: the pill moves to the left. Checked in headless Chrome
  (desktop and 390 px wide), switching loads the other song.

**Student decided:** a song change animation: the ball jumps, bounces forward, falls, and lands exactly on the
centre of the next song's island.

**AI (Claude Code) did**
- `web/src/garden/transition.js` (pure poses, tested): leave = ballistic jump forward and down with the camera
  following part of the way, stems fade out, screen fades; arrive (`?arrive=1`) = camera comes down with the ball
  falling from rest, landing on the summit exactly when the camera is home, two restitution bounces, record flash.
  Same gravity in both halves. The animation clock advances at most 1/30 s per frame so the shader-compile stall
  on a new page does not skip the arrival. Checked frame by frame in headless Chrome; 47 tests pass.

**Student decided:** change songs in the same page (no reload) with one continuous fall; play a compressed mix and
load single stems only when needed, keeping solo / mute possible later.

**AI (Claude Code) did**
- `analysis/export.py`: mix.m4a and <stem>.m4a (AAC 192k), each decoded again and cross-correlated with its source
  (lag must be 0 samples). Measured in Chrome first: AAC 0 samples, Opus/WebM 22, so AAC.
- `web/src/audio/SongPlayer.js`: plays the mix; `setStem(id, {solo, mute})` downloads only the stems that must be
  heard and crossfades (30 ms) at one scheduled audio-clock time; master volume; `dispose()` (stops, aborts
  downloads, releases buffers). StemPlayer kept for the other pages.
- `main-garden.js` split into built-once (scene, materials, particle simulation from the piano stem alone, so the
  same for every song) and per-song (`loadSong` / `dispose`); Controls.setPlayer, TunePanel.dispose; the switcher
  calls back instead of reloading; back / forward buttons change songs in place.
- `transition.js` rewritten as `SongFall` (stepped): jump, fall at capped speed while the next song loads, swap the
  island once the old one is out of view, land on the summit centre; camera on a spring while leaving and on a
  planned braking curve (cubic Hermite) on arrival (fixes an overshoot found in the timeline). `FallStreaks`.
- Checked: 49 tests; headless Chrome frame sheet of the switch; the new song starts at the landing; stems solo /
  mute; JS heap flat over 8 switches (47-52 MB); seek check PASS (PSNR >= 53.7 dB).

**Student decided:** the islands are a staircase towards the viewer, not on one vertical line: the ball bounces
straight forward and falls onto the next island in front and below; the view is closer than usual while falling
and pulls back to the usual view as the ball lands.

**AI (Claude Code) did**
- `SongFall`: forward travel of one `step` (2.6) along the camera's level view direction (eased, never back), the
  next island placed under the ball at that step; camera distance eases to 0.55x while leaving and back to 1x on
  the arrival (timed with the landing); streaks follow the camera target. Tests updated (50 pass); frame sheet in
  headless Chrome; the camera ends exactly at the usual view.
- Student: streaks off for now (switch `streaks` in TRANSITION); the camera pulls back only after the landing and
  takes 1 s (`pullBack`), so the view is fully back 1 s into the new song. Tests updated (50 pass).

**Student decided:** per-stem mute on the page.

**AI (Claude Code) did**
- `web/src/ui/StemMixer.js` + styles: a strip of chips above the transport bar (one per stem of the current song,
  colour dot = the element showing it), click = mute / unmute through `SongPlayer.setStem`, pulsing dot while the
  stems download, "恢复全部"; mutes carry over to the next song by stem id. Checked in headless Chrome: muting
  vocals plays bass+drums+piano+other, adding drums drops it, the next song keeps both muted, reset goes back to
  the mix; phone width wraps.

**Student decided:** the picture follows the mutes; double-click a stem to solo it, double-click again to end.

**AI (Claude Code) did**
- `SongPlayer.setStems` (several changes, one load and one crossfade) and `audible(id)` (follows the applied
  state). StemMixer: click waits 250 ms for a possible double-click; solo is exclusive and unmutes the stem;
  soloed / silent chip styles; mutes and solo carry over to the next song.
- main-garden: elements of stems not heard fade (0.25 s) to a 6 % ghost (bass mountain, drum beams, piano rings,
  vocal ring), multiplied with the tuning sliders; the ball ignores kicks while the drums are not heard.
  Checked in headless Chrome (mute vocals, solo piano, solo drums, end solo keeps the vocals muted, reset).
- Student: no half-transparent ghost; a muted stem's element should simply rest, like the stem being silent.
  Replaced the fade with a gated view of the data: features of stems not heard read 0, the piano gets no notes,
  the drums drop no beams, the summit under the ball is flat; brightness unchanged. Checked in headless Chrome
  (solo piano: mountain down, no beams, vocal ring still, ball back on the summit).

**Student decided:** the HUD (top left) can be hidden; the ball does not spin while falling, only after it lands.

**AI (Claude Code) did**
- Hud: × button at its bottom-right corner (the top edge sits under the song switcher on mid-size screens; found
  by the click test) and a small 「监控」 button to bring it back (under the switcher on phones); H still toggles;
  remembered in this browser. All three pages get it.
- SummitBallView.spinOffset: the angle is frozen during the fall and the spin resumes from it at the landing
  (continuous, driven by the new song's time). Checked in headless Chrome.

**Student decided:** the song title and the stem chips change only when the ball lands, with a 3D carousel turn
(the previous one turns up and away).

**AI (Claude Code) did**
- SongSwitcher.setCurrent(id, {animate}) and StemMixer.setPlayer(player, {animate}): the old face is kept above the
  new one and both run CSS keyframes (perspective, rotateX +-80 deg, 0.45 / 0.55 s; chips staggered 35 ms; reduced
  motion: no turn). StemMixer.carry() applies the carried mutes / solo at the island swap so the stems load during
  the fall; chips are disabled while falling. Checked: UI stays on the old song until the landing; frames of the
  turn captured by holding the animations at 150 / 330 / 560 ms.
- Student: switch the title and chips halfway down (at the island swap), and nothing of the new song may show
  before the turn (the first version put the new content in at once and turned both). Now two steps: the old face
  turns away in place, then the new one is put in and turns in; the URL changes with the new title. Checked with a
  per-frame log in headless Chrome: old turns away at 1.93 s, new title + URL at 2.42 s, new chips at 2.52 s,
  landing ~2.6 s.
- Student: a hitch in the fall at the page change. Per-frame log in headless Chrome: at the swap frame the ball
  moved on but the camera stood still for one frame (the arrival curve started at that frame, progress 0), so
  the ball jumped 0.165 down on screen. Fix: the curve starts from the previous frame. New test (second
  difference of the ball's screen height across the swap < 0.02; the old code gives 0.175). 51 tests pass.

**Student decided:** remove code of abandoned designs and debugging, keep the brightness tuning; delete the old
two pages, the MPM sandbox and the Demucs script (asked and confirmed).

**AI (Claude Code) did**
- Module graph of the entries to find what only the old pages used; deleted index.html / webgpu.html, main.js,
  main-webgpu.js, render/*, sim/ParticleSim.js, sim/glsl.js, webgpu/DrumDotsGPU.js, audio/StemPlayer.js, their tests
  (drumdots, player, e2e, compare-backends, frames), sandbox/mpm.*, mpm-bench / mpm-stress, the MPM task doc,
  analysis/separate.py; root index.html now redirects to garden.html; vite config builds the garden only.
- Shared modules cut to the garden: ParticleSimGPU / tslCommon only the piano rings (no core, curl noise, kick
  coupling, per-stem roles), layout.buildRingLayout, params without core / drum-dot settings (`drums` table),
  frameState.drumSync for the HUD sync box (sync_check.py measures that box).
- Garden debug code: ?cam=bob, Z-N drum keys + console.log, unused kick.maxStrength, stale comments, ball-stats /
  garden-activity scripts. Analysis: fm_phase feature and config `fm` / `share`; features regenerated.
- Checked: 37 tests; seek check PASS; screenshots before / after at the same times differ only in the piano ring
  particles (0.06-0.18 % of pixels; the ring layout no longer draws the old per-particle seed); song change, solo
  and root redirect in headless Chrome without errors. README updated; HANDOFF marked as historical.
- Bug (student): with the bass muted the ball sank into the mountain. The ball's ground returned 0, but the
  columns keep their rest height when silent; it now uses level 0 per band, i.e. the same rest height the mountain
  shows. Checked in headless Chrome: ball bottom never below the summit top (0.305) after muting.

**Student decided:** a 「静音全部」 button in the stem strip while every stem plays, opposite 「恢复全部」.

**AI (Claude Code) did**
- StemMixer.muteAll (every stem muted, solo cleared: silence, nothing to download); the two buttons share one
  place; "anything changed" counts only the current song's stems (mutes carried from another song for stems this
  song lacks do not count). Checked in headless Chrome: mute all -> silence, no beams, 5 muted chips; restore ->
  mix; muting one stem shows 恢复全部.

**Student decided:** all text on the page in English.

**AI (Claude Code) did**
- Translated the song switcher, stem strip, brightness panel and HUD buttons (and their aria labels / tooltips);
  widened the panel's value column (English "auto" wrapped) and put the panel above the HUD button on phones.
  Checked desktop and 390 px screenshots; no CJK text left in web/src.

## 2026-11-09 — Desktop app (task docs/tasks/2026-11-09-netease-byok.md), phase 0

**Student decided:** open-source desktop app with three sources (two hand-tuned songs, imported files, the user's
NetEase account) and two layers (instant, deep with the user's own MVSEP key); NetEase through the original
NeteaseCloudMusicApi npm package as a function library; browser version backed up on `browser-backup`; work on
`desktop`; phase order 1, 2 -> 4 -> 3.

**AI (Claude Code) did**
- Research: NeteaseCloudMusicApi (GitHub archived 2024-04, npm releases by the author through 4.32.0 in 2026-05,
  MIT, no unblock dependency); the maintained fork @neteasecloudmusicapienhanced/api (MIT, but depends on
  unblockmusic-utils, which conflicts with the boundary); how MineRadio (GPL, read only) uses NetEase: same package
  as a library, a localhost HTTP server, plaintext cookie file, restriction messages from fee / freeTrialInfo, and
  fallbacks to other platforms plus a decryptor (outside our boundary).
- Electron spike in a scratch folder: Electron 45.2.3 / Chromium 156 opens garden.html with context isolation and
  sandbox: WebGPU (Metal 3), rendering, AAC decode and playback work unchanged.

### Phase 1 — Electron shell, source interface, imported files

**AI (Claude Code) did**
- `desktop/`: main process (context isolation, sandbox, no Node in the page, navigation and new windows blocked,
  IPC only from our page), sandboxed preload exposing `window.soundscapeDesktop`, launcher that starts Vite and
  clears ELECTRON_RUN_AS_NODE, File ▸ Import menu (⌘O).
- One source interface (list / songDetail / audio / lyrics): `web/src/sources/` (curated over HTTP, desktop sources
  through the bridge) and `desktop/sources/local.js` (imported files: content-hash ids, tags via music-metadata,
  library.json, no paths given to the page, clear error for moved files).
- Garden: songs loaded by source; imported songs decoded from bytes (`SongPlayer.fromBytes`) and drawn with silent
  analysis data (`sources/silent.js`) until phase 2; switcher with source tabs and an import button; drag and drop
  with an overlay; toast messages; the stem strip hides for songs without stems.
- Tests: desktop library (3, synthetic WAVs), song keys and silent data giving finite, resting garden values (2),
  Electron end-to-end with synthetic mp3 / m4a / flac / wav files: import through the button, each plays, curated
  song unchanged, non-audio refused, no page errors (10 checks PASS). Browser: 39 tests, seek check PASS.

### Phase 2 — instant layer

**AI (Claude Code) did**
- `web/src/instant/analysis.js` (pure, runs in a Web Worker): two STFTs (22 kHz / 1024 for onsets and levels,
  5.5 kHz / 2048 for pitch), band spectral-flux onsets with level gates, tempo by autocorrelation with a
  120 BPM prior, Ellis dynamic-programming beats, downbeats from harmonic change + kick - snare, chroma by
  register for the piano rings and hammer pulses, mid-band level, octave bands and HPS f0 for the vocal ring;
  output in the curated data formats. `worker.js` / `client.js` (session cache), `InstantPianoTrack`,
  `live.js` (AnalyserNode stand-in until the analysis is ready); songs can swap their analysis in place.
- Tuning against the curated songs' offline analysis (`test/instant-eval.mjs`): onset thresholds by F-measure
  grid search; level mapping calibrated to the curated song averages. Found and fixed: onsets 20-30 ms early
  with a 2048 window (now 1024), false kicks from high-frequency noise (level gate), downbeats wrong on a
  four-on-the-floor song (harmonic change), mountain and piano too bright on a full mix (calibration).
- Tests: synthetic signals (FFT, sine band, sweep, 120 BPM kick train timing / tempo / beats, hi-hat noise,
  A440 chroma and hammer pulse, f0) — 45 web tests; Electron end-to-end on both curated originals imported as
  files: analysis 2.0 / 3.0 s in the app, live analysis moves the picture before, beams after, same state when
  seeking to 75 s from 20 s and 150 s, 120 fps like the curated songs, no page errors.
- Student: the instant mountain moves with the drums, not the bass. Measured: on Love Never Felt So Good the
  mountain correlated 0.06 with the offline bass stem and 0.93 with the kick. Tried a median filter (HPSS-style,
  little gain: the disco kick rings too long), a kick-gated replacement (worse), then a low quantile (20th) over
  0.5 s on the low bins: bass 0.54, kick 0.11 (Stop This Flame bass 0.85). Trade-off documented (~0.15 s
  late / early, fast bass notes smoothed). Recalibrated the level mapping; tests and e2e PASS.

### Phase 4 — deep layer (own MVSEP key)

**AI (Claude Code) did**
- Python: path overrides in `common.py` (SOUNDSCAPE_SONGS_DIR / SOUNDSCAPE_CONFIG_DIR), `config/default-song.json`
  (generic parameters, the lite / HQ MVSEP jobs and stem sources), `deep.py` (prepare: ffmpeg decode; compute:
  ingest / finalize / features / events / export, missing parts listed, JSON progress lines), the SW job in
  ingest (and a tolerant stem-name parser), export's lag check by FFT (70 s -> 12 s, verified with known shifts).
- Main process: `deep/mvsep.js` (create / poll / download, errors classified: key, credits, network, timeout,
  failed, cancelled), `deep/settings.js` (key encrypted with safeStorage, never sent to the page),
  `deep/pipeline.js` (one song at a time, finished jobs kept for retries, only features (+ stems for local
  files) kept, work folder deleted), IPC + preload.
- Page: `sources/deep.js` (cached data in the curated formats, missing parts from the instant layer, crossfade
  sampler), Deep panel (key with the notice first, tier, keep stems, analyse / cancel / retry with progress,
  cache size / clear), switch at the next downbeat crossfaded over one bar, cached deep data on reopening.
- Tests: mock MVSEP server + fake analysis step (7 tests: key storage, account check, lite end to end with the
  right inputs, NetEase keeps only features, error messages, timeout and cancel, retry without paying again);
  offline lite simulation on song 2 (34.5 s local compute); Electron end to end with a mock MVSEP answering
  with song 2's real stems (11 checks PASS). Real MVSEP runs with the student's key: to be done by the student.

**Student decision (2026-11-11): MVSEP premium, keep the work on MVSEP**
- Student's first real run (free account, lite, 4:11 song): at most ~53 min end to end, 35 s of it local; the
  rest was MVSEP's free queue (position 59 of 185 at one point). AI checked MVSEP's queue / plans pages
  (accounts with credits are served first and may run jobs in parallel), and measured a local alternative for
  the piano transcription: MuScriptor medium on the M5 Pro, 30 s on the piano stem, 98 s on the full mix, F1
  0.71 against MVSEP's Transkun notes (after removing a 1.95 s bar offset it writes into the MIDI; on the full
  mix it labelled the piano as nylon guitar). The student bought MVSEP premium and chose to keep the models on
  MVSEP.
- AI changed `deep/pipeline.js`: jobs start as soon as their input exists, always side by side (up to 8;
  student: assume a premium account by default) (lite: SW, then DrumSep and Transkun together); a job still running on
  MVSEP keeps its hash, so a retry waits for it instead of paying again; one failure stops its siblings
  (resumable). Per-job upload / queue / separate / download times, total time and credits used (balance
  before and after) go into `features/deep.json` and the Deep panel ("took 3 min · 12 credits"). Polling every
  5 s instead of 15 s.
- Tests: 9 deep tests (new: premium runs DrumSep and Transkun at once with time and credits recorded; a failure
  with a sibling still running, then a retry that sends only the failed job); Electron end to end with a mock
  premium MVSEP: 14 checks PASS (two jobs at once, 12 credits recorded and shown).

### Deep layer: adaptive routing per song (task 2026-11-11)

**Student decided** the approach (generic SW split -> detect -> further jobs only when needed -> roles by
priority, stand-ins named in the UI). **AI (Claude Code) implemented it and chose the starting thresholds.**
- `analysis/routing.py` (pure numpy): per SW stem level vs the mix, share of frames above "mix RMS - 40 dB",
  leakage by 0.5 s dB-envelope correlation; plan of further jobs and roles. `deep.py detect` (ingest SW,
  measure, routing.json); `build_config` from the plan (`instrument` field, absent roles left out, so the
  remainder takes them and the stems still sum to the mix); `features.py` per-register pitch classes for
  a piano role without notes.
- Main process: SW (and HQ's dedicated jobs) -> detect -> only the planned jobs, still side by side;
  skipped jobs shown as "not needed". Page: piano rings from a stand-in stem with the instant layer's
  function, the garden's tonal channels mapped to that stem, stem chips named "Guitar -> piano rings",
  Deep panel "Instruments" line with a per-stem table; no drums at all -> instant drum onsets.
- Measured: detect 1.0-1.7 s. Offline on both curated songs' local SW stems (Stop This Flame separated
  locally for this): verdicts match the manual diagnosis of song 2; closest call Stop This Flame's guitar
  at -31.3 dB vs the -30 dB line (harmless either way).
- Found while testing: reopening a song whose piano came from a stand-in stopped the render loop
  (`piano/midi_tonal_re` missing, the instant fallback was no longer taken): fixed by mapping those channels
  to the stand-in's own chroma DFT.
- Tests: 7 Python (near-silent stem absent, rarely-heard absent, leakage of a stem 15 dB down, guitar takes
  the harmony, no drums -> no DrumSep, instrumental, detect + finalize on synthetic SW output: stems sum to
  the mix within 1e-5); 13 desktop (new: no piano -> no Transkun, 8 credits); 49 web (labels, rings from a
  stem, channel mapping); Electron end to end with a mock premium MVSEP: normal song 18 PASS, "no piano,
  with guitar" song (built from song 2's real stems) 18 PASS. Real runs on three songs: by the student.

### Garden: guitar string ring (task 2026-11-11)

**Student decided** that a guitar gets its own element when piano and guitar are both in a song, and that
every instrument drives only its own object (the guitar no longer stands in for the piano; no guitar for
the vocal ring). **AI (Claude Code) proposed the six-string ring and the plucked-string model, implemented
it and chose the starting values.**
- Routing: new `guitar` role (guitar only; `lead` without vocals), piano rings piano -> other -> none, vocal
  ring vocals -> none; a guitar between -35 and -25 dB is not shown ("near the threshold"). Deep songs no
  longer fill the vocal ring or the piano rings from the mix.
- Features: per-register (6 strings) energy and pitch classes, spectral flatness with a 50 dB floor per frame
  (without it empty bins decide: tonal stems all came out at -50 to -110 dB), smoothed centroid, pyin only
  in lead mode; `events.py` labels every guitar onset a down or up stroke from the beats.
- Page: `garden/guitarState.js` (pure in song time: sum of standing-wave modes per lit circle-of-fifths
  sector, tau_n = tau_1 / n, strums 15 ms per string) and `garden/GuitarRing.js` (TSL vertex displacement,
  additive). Two radius candidates for the student to pick.
- Not settled: the distortion measure. Separated stems are noisy and a synthetic clipped chord measured only
  2 dB flatter than a clean one; needs a real distorted guitar.
- Tests: 10 Python (piano and guitar each their own role, guitar only, instrumental lead, near the
  threshold, strum direction, string features on synthetic tones, lead adds pitch tracking); 59 web (pluck
  and decay, higher modes faster, strum order, quiet register not plucked, sector direction shared with
  the piano rings, lead mode, muted, seek = play); Electron end to end with a mock premium MVSEP on three
  songs built from Stop This Flame's real stems: 22 / 21 / 22 PASS, plain song 19 PASS.

### Desktop phase 3: NetEase Cloud Music (2026-11-11)

**Student decided** the source (the `NeteaseCloudMusicApi` package as a function library, phase 0), the
boundaries, and on 2026-11-11 that during the course project NetEase songs may keep their stems locally,
in a separate store so access can be managed later. **AI (Claude Code) implemented it.**
- `desktop/sources/netease/`: 9 library calls behind one module (QR login, status, logout, search, detail,
  play URL, lyrics); cookie encrypted with safeStorage, never sent to the page; only the play URL NetEase
  gives the account is used, otherwise the reason is shown (VIP, purchase, no copyright, preview only).
  AI checked the installed package: requests only to music.163.com / interface.music.163.com, no code that
  fetches songs from other platforms.
- Deep layer: the audio is fetched into the job's work folder when it starts; kept stems of NetEase songs go
  to `<userData>/restricted/netease/<id>/` (own switch, size and delete button in the Deep panel).
- Page: a NetEase tab in the song switcher (account, QR code, search, songs opened here); hints on results.
- Tests with mock servers only (no real account was used): 5 source tests, 2 pipeline tests, Electron end to
  end with a mock NetEase and a mock MVSEP, 23 PASS. The real login and playback are for the student.

### Deep layer: SW and DrumSep in parallel parts (2026-11-11)

**Student asked** how long a deep analysis takes and chose options A + B (DrumSep and SW in parts).
**AI (Claude Code)** measured it from the timing the app records (no key was used by AI): two premium runs,
1.25-1.3 x the song length, DrumSep's separation 62 % of it; proposed the options and implemented them.
- `analysis/chunks.py` (+ `deep.py split / join`): up to 7 parts of ~30 s with 3 s on each side of a
  boundary; per-part lag (cross-correlation) and gain (least squares, relative to the median) against the
  part's own input; linear crossfades across the overlaps; joined files named as before.
- `desktop/deep/pipeline.js`: a shared pool of the account's 8 parallel jobs (`Slots`), jobs with `parts`
  split -> sent side by side -> joined; each part resumable on its own.
- Tests: 3 Python (part plan, split + join recovers stems with a shifted and a rescaled part, stem names);
  2 new desktop tests (parts side by side and only the failed part resent; slot limit) and the existing ones
  updated; mock-MVSEP end to end now cuts the real stems per part: plain 19, piano + guitar 22, guitar 22,
  NetEase 23 PASS, detection numbers identical to the whole-song runs. Real time and credits: by the student.

### Code clean-up (2026-11-12)

**Student asked** for a review by the simplest-possible principle: redundant checks, fallbacks, debug
scripts, abandoned designs, dead code; **decided** to keep the free-account wait-and-retry and the old
design documents. **AI (Claude Code)** found and removed: deep-layer fallbacks that can no longer happen,
the stand-in label mechanism, feature channels nothing reads (and the work to compute them, e.g. pyin on
the bass and onsets of four stems in the deep layer), dead config keys and branches, the old WAV export
path in the player, an unreferenced research script; made the tests delete their temp folders (about
12 GB had piled up) and fixed an outdated assertion. All suites pass: Python 13, web 56, desktop 21, end to
end plain 19 / piano + guitar 22 / guitar 22 / instrumental 22 / NetEase 23 / import 7 / instant 7.

### Song library drawer: Local / NetEase (2026-11-12)

**Student decided** the drawer on the left, playlists shown without a play queue, and daily picks in the NetEase
mode, modelled on MineRadio's features (AI looked at MineRadio's routes and element ids only; no code copied).
**AI (Claude Code) implemented it:** `web/src/ui/Library.js` (drawer, Local mode, pin), `NeteaseView.js`
(account, search, daily picks, playlists, song lists), `songList.js` (shared rows, album covers), the pill
reduced to the current song; main process `playlists / playlist / daily` (user_playlist, playlist_track_all,
recommend_songs). Tests: desktop 22, web 56, NetEase end to end 27, import 8, instant 7, deep 19 PASS.

### NetEase login through NetEase's web page (2026-11-12)

**Student reported** `-460 检测到您的网络环境存在风险` on the campus network while the official app and MineRadio worked.
**AI (Claude Code)** compared: MineRadio ships the identical library (4.32.0) and adds no device / IP handling; the
difference is the login (NetEase's own web page in a window, then that session's cookies). AI replaced the API
QR login with the same approach in its own code (`desktop/sources/netease/web-login.js`: separate persistent
partition, sandbox, 163.com pages only; cookies checked with `login_status`, stored encrypted; partition cleared
on logout). Tests: desktop 22, web 56, NetEase end to end 28 (mock login page), deep 19 PASS. The real login on
the campus network: by the student.

### Song card from the pill (2026-11-12)

**Student sketched** the interaction: hovering the song pill brings out a card for the song to the left, which
then unfolds downwards into its playlist / the playlists / daily picks. **AI (Claude Code) implemented it:** the
card flies from the pill (FLIP transform), the library unfolds under it (clip-path), folds back when the pointer
leaves; the card shows cover, title, artist · album, length, source, analysis layer and where the song was
chosen; the library reopens at that list with the song marked. Found while testing: a second open() during
the opening cancelled the unfolding (fixed). Tests: NetEase end to end 30, import 8, instant 7, deep 19, web 56.

### Library: an "Analysed" mode (2026-11-12)

**Student asked** for a third mode next to Local and NetEase with every deep-analysed song (imported and
NetEase). **AI (Claude Code) implemented it:** `DeepPipeline.list()` (current-format analyses, newest first,
tier, instruments, kept stems), `deep:list` IPC, `analysedSongs()` on the page (titles from each source), the
mode with tags and an instruments line, refreshed when shown and when an analysis finishes. Tests: desktop 24,
web 58; end-to-end tests not run (paused by the student).

### Duet: two vocal rings, a man and a woman (task 2026-11-12)

**Student decided** that a duet gets two vocal rings and to start with a man and a woman (MVSEP sep_type 57).
**AI (Claude Code)** looked up the model's parameters in MVSEP's public algorithm list (no key: MelRoformer
2025.01 = add_opt1 2, add_opt2 0, outputs male / female), proposed the triggers (song info), the roles and the
common reference pitch, and implemented them: `routing.duet_hint / duet`, the `gender` job in both tiers (in
parallel parts), `decide_duet` and vocals / vocals2 in the config, the duet reference in the features, a later
"Split two singers" from the kept web stems (`deep.py duet-prep / duet-apply`, only that job), the second ring
(vocalFrame by stem, opposite tilt and turn, two colour candidates), the Deep panel's reasons and button.
Found while testing: a job waiting on an input that is not an MVSEP job never started yet was reported done (the
"never started" check removed in the clean-up was put back). Tests: Python 20, desktop 30, web 63; end-to-end
and screenshots not run (Playwright paused by the student).

### Lyrics on a far wall above the garden (task 2026-11-12, option B)

**Student decided** that the lyrics go on a far wall above and behind the garden, in white with a glow,
shaking with the drums (option A, lyrics along the vocal ring, was tried and dropped). **AI (Claude Code)**
implemented the parsing (NetEase word-timed yrc / LRC, sibling .lrc in UTF-8 / GBK or timed lyrics in the tags;
parsed in the main process, NetEase's cached locally), the layout (the wall placed from the default view so the
line sits between the garden's top and the view's top edge, turned after the camera's azimuth with a 1 s lag,
long lines shrunk to 80 % of the width), the sung part lighting up inside each word, and the shake (the kick's
damped 8 Hz response reused: kick up / down, snare left / right, a kick flash). Placement check over a whole
camera turn: the current line always above the garden (at least 22 px); the next line, under it, is below the
garden's highest point 25 of 118 s. All test lyrics are made up; no real account was used. Tests: desktop 34,
web 79; screenshots and the recording not taken yet (Playwright paused by the student).
**Student then asked** for the wall to stay fixed (not turn with the camera) and for less brightness and a
smaller glow: the wall now faces the default view, letters at 0.7 instead of 1.6 (the bloom is global, so the
glow shrinks with the letters' brightness). With the camera's slow auto-rotation a long line is whole in the
view 41 of 240 s of a turn. Tests: web 80.
**Student clarified** that the lyrics should not move at all, neither with the camera nor with the garden: the
"wall" (planes in the scene, first turning after the camera, then fixed in the world) was replaced by planes hung
on the camera 60 units ahead, fixed on the screen and behind the whole garden, still in the bloom. Over a whole
camera turn: the current line always above the garden (at least 23 px), the next line over its top 50 of 240 s.
Tests: web 80.
**Student then chose** to go back to the wall turning after the camera (1 s lag); the brightness stays at
0.7. Tests: web 79.
**Student asked** for the wall 50 units behind the garden and the current line lower: 8 % from the top (was
5.5 %). Over a camera turn the current line now clears the garden's highest point by 3 px at least; the next
line is over it 36 of 118 s.
**Student asked** for the shake to go forward (towards the viewer), smaller and farther letters, and the line
lower: kick and snare now push the line towards the camera (6 % / 4 % of the distance), letters 4.5 % of the view
height (was 6 %), wall 75 units back, line at 9 % from the top (9.5 % touched the vocal ring's highest point; at
9 % it clears it by 1 px). Tests: web 79.
**Student asked** for the line at 13 % from the top and less brightness and glow: letters 0.45 (was 0.7). At 13 %
the line is lower than the garden's highest point: the vocal ring at its top reaches the current line up to
33 of 118 s (29 px at most), the next line 48 s; the test now counts this instead of requiring a gap. Tests: web 79.
**Student dropped** the rule that the lyrics stay above the garden: the line now stands straight behind the
garden centre at its height (the camera looks down, so on screen it is 16.6 % from the top in the default view,
with the upper garden in front of it). AI pointed out that "behind" in depth is not the same as "behind" on
screen (that would sink the wall ~22 units below the ground). Tests: web 79.
**Student asked** to look at it with Playwright, the line lower and the shake at 20 %: the line 3 units below the
garden centre (21.3 % from the top in the default view), shake 1.2 % / 0.8 % of the distance. AI ran the desktop
app with a throwaway profile and made-up lyrics put into the page (no account) and checked the screenshots:
both scripts render, the sung part lights up, the ball and the vocal ring pass in front. Tests: web 79.
**Student cancelled** the shake entirely (with the kick flash) and moved the line to 30 % from the top: the wall's
centre 8.7 units below the garden centre, worked out from the default view. Tests: web 76 (the shake tests removed).
**Student asked** why the lyrics sat left of the middle. AI measured it in the app: the camera's auto-orbit (inherited
from the first WebGL scene, 3 deg/s at 120 Hz) kept the 1 s follower 3 deg behind, 45 px to the left; a lead by
the measured turn rate was tried and dropped (a drag made the wall overshoot). **Student decided** to turn the
auto-orbit off: the camera stays still unless dragged, the lyrics are centred (0 px measured). Tests: web 77.
**Student asked** for the lyrics 50 % farther: the wall at 112.5 units (was 75), the camera's far plane 200 (was
100, which would have cut the wall off); the height is now worked out from the screen position (30 % from the top),
so the distance no longer moves the line on screen. Checked in the app with a screenshot. Tests: web 77.
**Student asked** for the wall back at 75 units and letters 50 % smaller: letters 2.25 % of the view height (about
17 px at 760 px; the next line about 10 px); the camera's far plane back to 100. Checked in the app with a
screenshot. Tests: web 77.
**Student asked** for the letters at 75 % of the earlier size: 3.375 % of the view height (75 % of 4.5 %; about 26 px).

### Guitar ring bigger, clear of the record (2026-11-12)

**Student asked** for a bigger string ring with a gap between its inner string and the record. **AI (Claude Code)**
noted that the inner string (1.66) was 0.11 from the record's edge while the strings swing 0.2, and moved the ring
out to 1.90..2.40 (same spacing; a 0.35 gap). Checked in the desktop app with a made-up strum put into the page
(a throwaway profile, the curated song). Tests: web 77.**Student then asked** for the drum beams further out and the default camera a little further back: every beam sector
0.5 further out (crash 2.8..3.5, the others 2.9..4.1), clear of the string ring's swing (2.6); the camera 15 % further
back along the same angle ([0, 2.7, 7.59]). Checked with a screenshot in the app. Tests: web 77.**Student asked** for the string ring bigger again: 2.05..2.55 (the outer string swings to ~2.75, just inside the
crash beams from 2.8). Checked with a screenshot. Tests: web 77.**Student asked** for the green beams on the left further out: the toms (204..228 deg) at radius 3.6..4.8 (was
2.9..4.1). Checked with a screenshot after a run of tom hits in the curated song. Tests: web 77.

### Player bar: a real music player (task 2026-11-12)

**Student decided** the player's scope: keep the song pill at the top as the library entry, no "like" button for
now (it would write to the NetEase account), auto-hide while playing, and an energy progress bar. **AI (Claude
Code)** proposed the layout and the queue rules (the list a song is chosen in becomes the queue; repeat-one
replays only at the end; a shuffle round plays every song once; 3 s rule for previous; the playing song cannot
be removed; stop after 3 failures in a row) and implemented them: pure queue / persistence / volume / energy
modules with tests, the bar, the queue drawer, auto-hide, a shared output volume node after everything the
garden reads, next-song audio prefetch, the state remembered in the app's settings, Media Session with a silent
looping <audio> element, and a Playback menu. AI computed the energy bar from the decoded mix rather than the
instant layer (the same for every source, ready at once). Checked in the desktop app with Playwright (a
throwaway profile, curated songs, volume 0): 13 checks passed. Media keys and macOS Now Playing are left for the
student to try; not tested on Windows. Tests: web 90, desktop 35.**Student then asked** for a button to hide the player, wider gaps between the centre buttons and a thinner progress
bar: a chevron hides the player and the stem strip (a small "Player" tab brings them back, remembered in the
browser), gaps 22 px (was 10), bar 11 px (was 22). Checked in the app. Tests: web 90.**Student removed** the Deep and Tune buttons at the top right: the Deep panel opens from the player's deep analysis
button (DeepPanel.show()), the brightness panel with T; the end-to-end scripts click the player's button. Checked in
the app. Tests: web 90.

### Clean-up of the lyrics and player rounds (2026-11-13)

**Student asked** to remove unused code and redundant checks and fallbacks from these rounds. **AI (Claude Code)**
removed the old Controls.js (after the student's go-ahead), the second NetEase lyrics call (lyric_new already
carries the LRC; `lyric` taken off the whitelist) and its song-detail call for the length, the main-process shape
check of the player state (the page checks it when read back; only the size limit stays, raised to 5 MB) and the
queue's own item cap, the Media Session feature guards (Chromium has all of it), the player bar's checks for a
missing player and its plain-bar fallback (every song has its decoded mix), the repeated "unknown song" stand-ins
(one place now), a second library refresh at start-up, and an unused parameter. Tests: web 90, desktop 35; the
in-app checks (player, panels, collapse, lyrics) run again, all passed.

### Haze over the garden: bloom tightened (2026-11-13)

**Student asked** why the whole picture looked hazy. **AI (Claude Code)** measured the same paused frame in the app
with the UI hidden (the background's median luminance: 12.9 without bloom, 21.6 with it; the camera move and the
lyric wall were ruled out) and compared bloom variants with screenshots. **Student chose** the recommended one:
radius 0.3 (was 0.5), threshold 0.15 (was 0.05), strength 2.1 unchanged: 17.8.**Student then asked** for the radius and threshold in the brightness panel: two sliders under Bloom (defaults from
one BLOOM constant in SceneGPU.js). Checked in the app. Tests: web 90.**Student then set** new bloom defaults in the panel (strength 1.3, radius 0.03, threshold 0.25) and asked for a
stronger glow on the two vocal rings only. AI explained that the bloom is global and added a second bloom on the
vocal rings alone (the scene pass writes a `vocalGlow` channel, 1 where a vocal ring is drawn; that bloom takes the
colour times the channel), with "Vocal glow" and "Vocal glow radius" sliders. Checked in the app: only the rings
glow more, the frame rate unchanged. Tests: web 90.

### Deep analysis done: a note with "Switch now" (2026-11-13)

**Student asked** for a note when a deep analysis finishes, with a one-click switch, and decided (from AI's
options) that the playing song no longer switches by itself, and that another song's finished analysis gets a note
without a button. **AI (Claude Code)** implemented it: ui/Notice.js (bottom right, above the player; one at a time;
with a button it stays, without one it closes after 8 s), "Switch now" runs the existing switch at the next bar
line, a blue dot on the player's deep button while it waits, the note closed on a song change; the two end-to-end
scripts click "Switch now". Checked in the app with a made-up "done" event for another song; the "Switch now" path
needs a real analysis (the end-to-end scripts need the student's audio and stems), not run. Tests: web 90.

### "Analyse now" card and "full power" badge (2026-11-13)

**Student asked** for a large card offering a one-click deep analysis while a song has none, and a badge at the top
right once a song's deep analysis is in use. **AI (Claude Code)** implemented ui/DeepPrompt.js: the card (what it
adds, the cost for the tier, Analyse now, or Set up MVSEP key which opens the Deep panel with its consent notice;
Not now for the session; the stage and Cancel while it runs; gone when done) and the badge. Checked in the app
with an imported made-up tone and a throwaway profile (no key): the card, Set up, Not now, the badge; "Analyse now"
with a key and the running state need a real MVSEP run, not done here. Tests: web 90.

### Interface language: English / Chinese (2026-11-13)

**Student asked** for a switch between an English and a Chinese interface, and whether NetEase's language could
switch with it. **AI (Claude Code)** checked what NetEase offers (no language setting; titles, artists, playlists
and lyrics in their original language; Chinese translated titles `tns` and lyrics `tlyric` only; a Chinese-only
login page; Chinese server messages) and did what is possible: i18n.js with t() (the English text as its key) and
a Chinese table of about 220 entries, an EN / 中 button in the player (remembered), every part redrawn on a switch,
the desktop menu following, the main process's known messages put into Chinese, the liked playlist named by its
meaning, NetEase's Chinese title under a foreign song's title in Chinese. A test checks that every text has its
Chinese with the same placeholders. While checking in the app, AI found and fixed an older bug: with a long audio
output latency (0.17 s here) a song that played out was never seen as ended (no next song); now judged by the
buffer, with a regression test. Also: the "Analyse now" card no longer shows through an open side panel. Tests:
web 95, desktop 35; in-app checks passed.

### Stem mute sometimes not working (2026-11-13)

**Student reported** that muting / unmuting stems sometimes failed. **AI (Claude Code)** tested the strip in the app
(each step comparing the strip, the player's state and the running sources; first catching its own check reading
too early, before the strip's 250 ms double-click wait) and found two causes: a stem that failed to load once kept
failing for the song, silently (the strip showed it muted while nothing changed); and clicks during a song change
were dropped. Fixed: a failed load is retried, the change taken back with a note; clicks during a change apply and
carry over. Tests: web 96 (a retry test that fails without the fix); in-app strip check 14/14, player 13/13.

### Silent elements not seen at all (2026-11-13)

**Student noticed** that with stems muted the garden showed only the ball (the other elements as faint remains),
and decided (from AI's options) that a silent element, in a quiet passage or muted, is not seen at all, while the
summit ball and the record always stay. **AI (Claude Code)** implemented Presence in gardenState.js (the element's
own driving value above 0.02 within the last 1.5 s of song time; fade in 0.25 s, out 0.8 s) for the mountain,
the piano rings, both vocal rings and the guitar strings, independent of the layer keys; a unit test; checked in
the app (all muted: only the record and the ball; bass muted: only the mountain gone). Tests: web 99.
**Student then asked** for the summit ball 50 % bigger: radius 0.135 (was 0.09; the physics rests it one radius
above the summit, the fall's streak spacing uses the same value). Checked with a screenshot. Tests: web 99.**Student then asked** for more pattern on the ball, like a disco ball: AI replaced the latitude / longitude grid with
16 rows of square mirror tiles (fewer per row towards the poles), dark seams, per-tile tilt so the tiles facing a
light flash as the ball spins, and a few twinkling by song time. Checked with close-up screenshots. Tests: web 99.

### Optional local models (2026-11-13 / 14)

**Student decided** (task docs/tasks/2026-11-13-local-models.md) that the models MVSEP runs for the lite tier can be
installed on the computer, optional, and used first when installed, to save credits. **AI (Claude Code)** built a
local runner (analysis/local/local_sep.py, its own uv env: SW and DrumSep through audio-separator in 60 s parts one
after the other, Transkun; the same files MVSEP gives, so nothing after it changed), install / test run / uninstall
into the app's data folder (weights downloaded from where they are published, not shipped), per-job scheduling
(local first, MVSEP with a key, the duet split skipped without one, local failures not sent to MVSEP on their own
but offered with "Use MVSEP for this song"), the runner recorded per job, and the Deep panel's "Local models"
section, plan line and buttons in both languages. Measured on this Mac (MPS): a fresh install 2 min 50 s, 2.51 GB;
lite analysis fully local in 0.85x the song's length (96-216 s, 0 credits), faster than MVSEP premium on the same
songs; SW detection levels within 1.1 dB and 11 of 12 verdicts the same; local Transkun F1 0.59-0.79 against
MVSEP's (high precision, fewer notes; MPS and CPU identical). MVSEP was not called (a mock in the tests; the
user's key was not used). Tests: web 99, desktop 42, analysis 20 + 2.

### Lyrics: less glow, drifting particles (2026-11-14)

**Student asked** for less glow on the lyrics and particles coming off them. **AI (Claude Code)** marked the letters
in a new `lyricMask` channel of the scene pass so the global bloom keeps only 35 % on them (the letters' own
brightness unchanged), and added small particles born at the sung edge while a word is sung (40 a second, rising and
spreading, fading over 1.6 s), computed from song time so seeking shows the same. Screenshots in the app caught a
bug in its own first version (a loop variable hiding the particle count: no particles drawn). Tests: web 100.

### Lyrics upgrade, first batch (2026-11-14)

**Student** looked at the open-source player Folia for ideas (its approach only; its code was not read or copied)
and chose six items for the lyrics: brightness driven by the voice, held words, backing vocals, chorus, duet
colours and translations; the particles added earlier the same day were removed. **AI (Claude Code)** proposed the
concrete rules and values (task docs/tasks/2026-11-14-lyrics-upgrade-1.md and DESIGN.md) and implemented them:
parsing (brackets split per word with their own times, NetEase translations matched by time, the same time tag
twice in an .lrc, chorus runs, held words, a version on the lyrics cache), the layout under the current line,
a per-column brightness texture (sung / unsung, the word being sung following the voice, muted voice 0), held
words swelling in the shader without moving their neighbours, a duet line's glow in its singer's ring colour,
and the tuning panel's Lyrics section (Translation switch kept for every song). Also fixed: a yrc word holding a
bracket was cut off. Checked in the app with made-up lyrics (screenshots and a 10 s recording, kept out of the
repo), which caught a backing line vanishing with its line. While running the tests AI also made three of its
own earlier desktop tests independent of which local job finishes first (they failed now and then). Tests: web
115, desktop 42 (12 runs in a row).

### Lyrics: word-by-word lighting removed; second batch (2026-11-14)

**Student found** every word lit a little after it was heard, and after AI's fixes (a faster sweep, lighting a bit
early) **decided** to remove the word-by-word lighting altogether: whole lines alike, the voice now driving the
whole current line. **Student then chose** the second batch: hi-hat flashes and crash ripples, nothing during
interludes, the first shake version back (kick up and down, snare sideways, a kick flash), and long lines in two
rows. **AI (Claude Code)** proposed the rules and values (task docs/tasks/2026-11-14-lyrics-upgrade-2.md, DESIGN.md)
and implemented them: a pure drums module over the garden's existing drum hits and their density factor, the
shake through the kick beams' second-order response (the same code), crash rings and held words in the shader,
two-row lines with break rules, and two tuning sliders. It adapted the task's "sung part" wording to the removed
word lighting and said so. In-app checks (made-up lyrics, screenshots and recordings kept out of the repo) caught
a line breaking before a comma; AI also noted that at the given speed a crash ring crosses a word in under a
frame, so it reads as a flash, and suggested slower values for the student to decide. Tests: web 128, desktop 42.
**Student then** removed the hi-hat flashes and crash ripples (AI deleted their code and the "Lyric drums" slider),
made the shake move the current line only, and changed held words to grow at once when sung, no brighter, and
shrink back slowly (0.6 s). Checked in the app (a held word 24 -> 27 px at once, brightness unchanged). Tests:
web 123.
**Student asked** whether the words beside a held word could make room; AI assessed two ways (a fixed gap drawn
into the line, or pushing the neighbours aside as the word grows) and recommended the second with an extra push;
the student chose it. AI implemented it in the shader (the held word's row read shifted on each side) with a pure
function for the distance and a test; measured in the app: the gaps beside the word 4 / 3 px -> 9 / 7 px.

### Colours panel (2026-11-14)

**Student decided** against automatic colours (by mood or album cover) and to open every element's colour to the
user instead, for all songs and per song. **AI (Claude Code)** proposed the panel, the inheritance rule (this song
-> all songs -> default, only differences stored), the close-colour hint and the glow / background limits (task
docs/tasks/2026-11-14-colour-panel.md), and implemented them: a pure colour table with tests, every hard-coded
colour turned into a uniform (no rebuild), storage in the app's settings, the panel with import / export, marks on
the song card and library rows, and a 1.5 s colour fade with the song change. AI made the record a 15th item (it
borrowed the bass peaks' colour), raised the background limit to 0.25 (the default itself is 0.21 in OKLab), and
reported that the default bass peaks and guitar are already "close" and that the app has no way to delete an
imported file yet (the function that forgets its colours is ready). Checked in the app: each item changes alone,
reset returns to the same picture within the paused-frame noise, per-song colours survive song changes and a
restart. Tests: web 133, desktop 43.


### NetEase -460: the device id (2026-11-14)

**Student reported** the `-460` refusal of the play URL on every network, and agreed to a diagnostic line.
**AI (Claude Code)** first guessed at the `NMTID` cookie, then read the MIT library's request code and withdrew
that (the library makes a random one for every request); it found instead that the device id is set only by the
library's anonymous-device registration, which this app does not call. The diagnostic (cookie names and lengths
only; AI did not print the values although the student allowed it) confirmed it in the student's log: logged in,
device id sent as the text "undefined". AI proposed one id per installation, stored locally and sent with every
call. AI started the change before the student had decided and was stopped by the tool's permission check; it
then asked. **Student decided** this corrects a malformed request and is not a way round the risk control. AI
implemented it with a test and removed the diagnostic. Tests: desktop 44.
**Student tried it:** `-460` still happens, now and then. AI checked offline that the id is stored and reaches the library, so the
device id was not the cause (or not the only one), and said so; it did not go on changing request fields.
**Student decided** to keep the fix, leave the rest as a TODO and commit.

### Brightness curve (2026-11-15)

**Student raised** that hearing is logarithmic, so brightness should follow what is perceived too. **AI (Claude)**
analysed that the sound side is in dB already and what is missing is the eye's side (seen brightness goes about as
level^0.45 with no tone mapping and an sRGB output), and proposed one parameter, gamma, on the audio -> brightness
step; the student decided to add it at 1 (unchanged) and try values (task docs/tasks/2026-11-15-brightness-curve.md).
**AI (Claude Code)** implemented it: one pure function, every audio -> brightness place found in the code and
put through it on the brightness path only (bass peaks, both vocal rings, piano rings, guitar strings, drum beams,
the record's bass glow, the lyrics' voice and kick flash), the slider, and unit tests (gamma 1 equal to before,
gamma 2 changes brightness and no geometry). AI left out the ball (its glow follows its height in flight, not a
level) and the piano's tonal highlight, and said so. Checked in the app: gamma 1 equals the picture before within
the noise of a paused frame; AI reported that the first baseline launch differed from two later ones and compared
against a second launch of the old code. **AI found and reported** that the loud / quiet brightness ratio hardly
grows with gamma on the two curated songs (4.68 -> 5.02, 2.08 -> 2.18): the quiet picture is mostly fixed floors,
and loud values are mostly 0.6-0.9, not 1. It suggested Exposure 0.7 with gamma 2.2 and measured it. AI also found
the seek-consistency script failing on its pixel threshold, the same before this change, and left it. The default
value is the student's to decide. Tests: web 144, desktop 44.

### Mega 53-stem manual trial (2026-11-23)

**Student set the scope** to add an optional Mega 53-stem model to the current app for manual testing. The preceding experiment kept the five core SW tracks and split its remainder. **AI (Codex)** integrated the v1 weights with independent installation and an off-by-default setting. The mixer shows saxophone, brass and bowed strings when they pass detection. The student will listen and decide whether to advance the feature after testing.

**AI tested** installation in an isolated Electron profile and two local 24-second excerpts from the NetEase trial files. Reanalysis of Careless Whisper added the saxophone to the same player, with working solo and mute. Just the Two of Us also produced a saxophone stem. Removing the weights preserved the base local models and the analysis cache.

### Workbench music connections, stage A (2026-12-02)

**Student raised** that they want to choose, in the workbench, which musical parameter an element follows
(notes, frequency, level) and whether it drives colour, motion or brightness. **AI (Claude)** described what the
workbench could do then (three loudness inputs, on three element types), and proposed "music connections": one
source → shaping → one target per row, stored as a `drive` list in a new scene format version and compiled at
load into the expressions the player already evaluates, in three stages (A: brightness and shape; B: motion;
C: piano notes). **Student decided** the scope: the recommended plan, no colour, the 24 bass bands only, built-in
garden parts brightness only, notes in stage C. AI wrote the stage A task (docs/tasks/2026-12-02-workbench-connections-a.md).
**AI (Claude Code)** implemented it: format v1 schema and validator, the compiler and the event envelope,
the "Music connections" block in the inspector (replacing the "Audio input" menu), unit tests (53), an added
workbench e2e section, and checks in the web preview and the desktop app on a curated song. **AI found and
reported**: the default band range it had first written was G#1–F#2, not E1–E2 (fixed); a variable name clash
that broke every preview (fixed before reporting); and one place where it deviated from the task text (a ring's
`light` row stays `light` only while `lightFor` can express it, otherwise it becomes a `drive`). Waiting for the
student to review before stage B.
**Student decided** (2026-12-03) to keep that behaviour for the ring's `light` row.

### Open-source cleanup (2026-12-04)

**AI (Claude Code)** audited the public repository and listed what to add, remove or continue. **Student decided**:
task docs and course reports stay on the local machine only (untracked and ignored; earlier commits still hold
them); HANDOFF.md is deleted; new commits use the GitHub noreply address (history unchanged); the remote branches
`browser-backup` and `webgpu-mpm` are deleted.
**AI (Claude Code)** then checked a fresh clone: `npm run check` failed because three web suites read the local
curated-song analysis; they now skip with a reason when it is absent. With that, `npm run check` and the full
end-to-end suite (140 checks) passed on the clone. AI rewrote the README for first-time visitors and reported
9 dependency advisories in desktop/ (7 through NeteaseCloudMusicApi), not yet upgraded.
