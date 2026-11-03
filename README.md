# Soundscape

CMU 15-322 Intro to Computer Music final project: a stem-driven GPGPU particle
visualizer for two hand-tuned songs. Design: [DESIGN.md](DESIGN.md).

Audio files are **not** in the repository (`songs/` is git-ignored). Put your own
copy of the song at `songs/<id>/original.flac`.

## Offline analysis (`analysis/`, uv, Python 3.12)

```sh
cd analysis
uv sync
uv run python separate.py stop-this-flame   # htdemucs_6s -> songs/<id>/stems/*.wav
(cd separation && uv sync && \
 uv run python separate_extra.py stop-this-flame sw && \
 uv run python separate_extra.py stop-this-flame drumsep)   # BS-Roformer-SW, DrumSep (separate env)
(cd separation && uv run python mvsep.py run stop-this-flame 41 bass --opt1 5)   # MVSEP jobs (API key in .env)
uv run python ingest_mvsep.py stop-this-flame   # MVSEP gain correction -> stems/mvsep/<job>/<stem>.wav
uv run python finalize.py stop-this-flame   # chosen stems -> songs/<id>/final/ (+ drums/<piece>.wav), config points there
uv run python features.py stop-this-flame   # -> songs/<id>/features/{features.f32, manifest.json}
uv run python events.py   stop-this-flame   # -> songs/<id>/features/events.json (onsets, beats)
uv run python export.py   stop-this-flame   # stems for the browser (config audio.excerpt; end null = whole song) -> songs/<id>/web/*.wav
uv run python report.py   stop-this-flame   # inspection plots -> docs/research/<id>-*.png
```

All parameters live in `config/<id>.json`; every resolved value (dB ranges,
smoothing constants, onset thresholds, library versions) is written to
`manifest.json` / `events.json`.

## Web app (`web/`, Vite + three 0.186.1)

```sh
cd web
npm install
npx vite            # http://localhost:5322/
```

`web/public/songs/<id>/{features,web}` are symlinks into `songs/`.

Entries (branch `webgpu-mpm`):
- `index.html` — WebGL2 version (also tagged `webgl2-baseline`, the fallback for the interim check)
- `webgpu.html` — WebGPU / TSL port of the same scene (needs Chrome, Edge or Safari 26+)
- `garden.html` — floating 3D garden (current visual direction; `?cam=bob` = camera drifting with the beat; keys 1–6 = mountain / drums / piano / vocals / record / ball; Z X C V B N = kick / snare / hh / ride / crash / toms beams)
- `sandbox/mpm.html` — standalone MLS-MPM liquid sandbox (K / S / R / H / G keys)

Keys: space = play/pause, ←/→ = seek ±5 s, H = HUD, R = reset camera,
1 / 2 / 3 = toggle bass / drums / piano layer.

## Tests

```sh
cd web
npx vitest run                  # data layer, clock, pause/seek logic, frame purity
node test/e2e.mjs               # real Chrome: 3 pause/resume, 3 seeks (GPU state read back), screenshots
node test/e2e.mjs http://localhost:5322/webgpu.html   # same checks on the WebGPU entry
node test/frames.mjs 30.2 12 out  # burst screenshots while playing
node test/compare-backends.mjs out 20.4 52.0   # WebGL2 vs WebGPU screenshots at the same times
node test/garden-seek.mjs out      # garden: same picture after seeks from different positions
node test/garden-record.mjs out 40 60   # garden: video of 0:40-1:00 (no audio)
node test/mpm-bench.mjs out       # MPM sandbox: fps table for 32k-262k particles x 1/2/4 substeps
node test/mpm-stress.mjs out      # MPM sandbox: maximum impulses, divergence and recovery
```

### A/V sync check (Requirement 5)

Record the screen **with audio** (e.g. QuickTime + a loopback device), then:

```sh
cd analysis
uv run python sync_check.py ~/Movies/rec.mov stop-this-flame [--events 30.418,...] [--roi x,y,w,h]
```

It aligns the recording to the song (multi-band NCC, robust to pauses and
seeks), finds each drum onset in the recorded audio and the first frame where
ROI brightness rises, and reports the latency. Validated on a synthetic
recording with a known 40 ms delay: measured 21–42 ms (resolution ≈ one video
frame + one 11.6 ms analysis frame; it tends to under-estimate).
