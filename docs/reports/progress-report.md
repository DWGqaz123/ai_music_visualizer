# Soundscape: Progress Report (Milestone 2)

15-622 Final Project · Winston Dong · November 2026

## Progress Reflection

I feel on track, and in some areas ahead of schedule. The interim goal was a working visualization with song selection and playback controls. I now have two complete songs. Stem mute/solo, which my proposal planned for after the milestone, also works.

The project has also grown beyond the proposal in two directions:

- **How deeply the visuals connect to the music.** I moved from four generic stems to the instruments each song actually uses. These include six separate drum pieces and a piano part transcribed to MIDI.
- **Scalability.** The work now extends beyond two hand-tuned songs to any song a user brings.

I am not yet satisfied with the musical depth of the mappings. So far, the visual parameters respond mainly to amplitude and loudness, pitch, and simple frequency content. The main goal for the rest of the semester is richer mappings, such as timbre, harmonic tension, and song structure.

## Steps / Requirements Completed

The interim plan was Steps 1–4 and 6, and Requirements 1–2. Steps 1–4 are complete. Step 6 is complete with two songs instead of three. Parts of Steps 7–8 are also done.

| Requirement | Status | What exists now |
|---|---|---|
| 1. One-song prototype | Done | *Stop This Flame* (Celeste) plays in full, not only a 60-second excerpt. Visual elements: a CQT "spectrum mountain" (bass), a record base locked to the downbeats (beat), rings of particles in circle-of-fifths sectors driven by MIDI (piano), a ring whose shape follows six vocal frequency bands (vocals), and light beams for six drum pieces (drums). The picture is a pure function of playback time, so it stays correct after pausing and seeking. This is checked by automated seek tests. |
| 2. Multi-song prototype | Two songs | A second song, *Love Never Felt So Good* (Michael Jackson), has its own configuration. It also has extra strings and brass stems. Songs change in the same page without a reload. |
| 3. Control bar | Partial | A tuning panel sets the brightness of each element, and an "Auto" button resets them. Keys turn each element on or off and reset the camera. Palette and motion controls are not built yet. |
| 4. Musical-part exploration | Done early | A stem strip mutes or solos each stem, with "Mute all". The visuals follow what is audible: a muted stem's element shows "this part is silent". |
| 5. Course connections and sync | In progress | Implemented so far: a dB scale and first-order envelopes for all levels; additive synthesis (harmonics 2–7) for the vocal ring's contour; a second-order damped impulse response for the kick (f = 8 Hz, ζ = 0.25); a CQT spectrum for the bass; and a tonal-centroid DFT over the circle of fifths for the piano. Drum beams start falling early so that they land exactly on the hit. The 100 ms check from a screen recording with captured audio is not done yet. |
| 6. Reproducible deliverables | In progress | The offline analysis is a scripted uv pipeline, and all parameters are in per-song configurations. Unit and end-to-end tests are in place, and the README has setup steps. |

Beyond the proposal, the project is now also a desktop app (Electron). A user can import any audio file and get a fast **instant layer**:

- **How it works:** the whole mix is analysed in a background worker: an STFT, spectral-flux onsets in three bands, beat tracking, chroma, and f0.
- **Speed:** about 2–3 s per song.
- **Evaluation:** I tested it against the offline analysis of the two tuned songs.

## Steps / Requirements Adjustments

- **Two tuned songs instead of three.** I am spending the time on deeper visuals per song, and on letting users bring their own songs. I would like your approval for this change.
- **Visual direction and platform.** I am using WebGPU (three.js) instead of WebGL. I replaced the particle "layers" with a 3D floating garden in which each instrument is its own object. I also tried an MLS-MPM liquid simulation and set it aside.
- **Separation.** I am using MVSEP RoFormer models and DrumSep instead of only htdemucs, which gives more and cleaner parts. I also use Transkun to transcribe the piano to MIDI.
- **Course connections.** The proposal planned AS-, AM- and FM-inspired motion. AS is in the vocal ring. I replaced the planned AM and FM motions with a second-order resonant response and with envelope, spectrum and chroma mappings. For the final report I will document at least three methods, with equations and timestamps. I also plan richer mappings:
  - timbre: spectral centroid and flux
  - harmonic tension and chord changes
  - vocal formants
  - stereo position
  - song sections from a self-similarity analysis
- **Scalability: any song, in two layers.**
  - **Sources:** imported files (done) and the user's own NetEase Cloud Music account (planned).
  - **Instant layer:** done.
  - **Deep layer (in progress):** uses the user's own MVSEP API key to separate stems. It then runs the same feature pipeline as the tuned songs and upgrades the picture.
  - **Model:** following your suggestion, I will also evaluate a recent multi-instrument transcription model.
  - **Licence:** the project will be open source and non-commercial.
  - **Rules:** no audio is redistributed, and no streaming restrictions are bypassed.
- **Remaining plan.**
  1. Finish the deep layer and add palette and motion settings to the control bar.
  2. Deepen the music–visual mappings.
  3. Add NetEase playback.
  4. Finish the 100 ms sync checks, recordings, documentation and the final report.

  The two tuned songs remain the core of the evaluation. Each new part must keep them working.

*AI use: I make the design decisions and AI coding agents carry out most of the implementation. Every step is recorded in `docs/ai-usage-log.md`, including what AI did and what I decided.*
