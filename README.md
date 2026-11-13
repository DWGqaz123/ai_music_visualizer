# Soundscape

CMU 15-322 Intro to Computer Music final project: a stem-driven 3D "floating garden"
visualizer (WebGPU) for hand-tuned songs. Design: [DESIGN.md](DESIGN.md).

Audio files are **not** in the repository (`songs/` is git-ignored). Put your own
copy of the song at `songs/<id>/original.flac`.

## Offline analysis (`analysis/`, uv, Python 3.12)

```sh
cd analysis
uv sync
(cd separation && uv sync && \
 uv run python separate_extra.py stop-this-flame sw && \
 uv run python separate_extra.py stop-this-flame drumsep)   # BS-Roformer-SW, DrumSep (separate env)
(cd separation && uv run python mvsep.py run stop-this-flame 41 bass --opt1 5)   # MVSEP jobs (API key in .env)
uv run python ingest_mvsep.py stop-this-flame   # MVSEP gain correction -> stems/mvsep/<job>/<stem>.wav
uv run python finalize.py stop-this-flame   # chosen stems -> songs/<id>/final/ (+ drums/<piece>.wav), config points there
uv run python features.py stop-this-flame   # -> songs/<id>/features/{features.f32, manifest.json}
uv run python events.py   stop-this-flame   # -> songs/<id>/features/events.json (onsets, beats)
uv run python export.py   stop-this-flame   # browser audio: mix.m4a + <stem>.m4a (AAC, lag-checked) and WAVs -> songs/<id>/web/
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

`garden.html` (the root URL redirects there; needs Chrome, Edge or Safari 26+). `?song=<id>` picks
the song; songs are listed in `config/songs.json` and change in place (song switcher at the top).
The stem strip above the player mutes a stem (click) or solos it (double-click); the
「调节」 panel (T) tunes brightness.

Keys: space = play/pause, ←/→ = seek ±5 s, ⌘/Ctrl + ←/→ = previous / next song, ⌘/Ctrl + ↑/↓ = volume,
H = HUD, T = brightness panel, R = reset camera, L = lyrics,
1–7 = toggle mountain / drums / piano / vocals / record / ball / guitar strings.

Earlier directions (WebGL2 particle "onion": tag `webgl2-baseline`; its WebGPU port and the MLS-MPM
sandbox) were removed from the tree; they are in the git history.

## Desktop app (`desktop/`, Electron 45, work in progress)

```sh
cd desktop
npm install
npm run dev        # serves web/ with Vite if needed, opens the garden in Electron
npm test           # imported-file library (Node test runner)
node test/e2e.mjs out ~/Music/a.mp3 ~/Music/b.flac   # real app: import, play, curated songs unchanged
node test/instant-e2e.mjs out ~/Music/a.flac 30,60 [curated id]   # instant layer: timing, seek, fps, screenshots
node test/deep-e2e.mjs out song.flac stems/   # deep layer with a mock MVSEP answering with stems you have
```

Import your own audio with File ▸ Import Audio Files… (⌘O), the "My files" tab of the song switcher, or
by dropping files onto the window (mp3, m4a, flac, wav). An imported song gets the instant layer: the
whole mix is analysed in a Web Worker in a few seconds (`web/src/instant/`), with a live analysis
until then. The **Deep** panel (top right) takes your own MVSEP API key (checked with MVSEP, stored in
the system keychain) and runs the deep layer: MVSEP separates the song with your account and credits,
the local pipeline (`analysis/deep.py`, needs `uv` and `ffmpeg`) computes the same features as the
curated songs, and the garden switches over at the next bar. Results are cached in the app's data
folder (`features/`); the panel shows the size and clears it. The app keeps only the file's path and tags
(`library.json` in the app's data folder); a song's id is a hash of the file's contents.

## Tests

```sh
cd web
npx vitest run                  # data layer, piano, garden mappings, song-change fall, instant analysis
node test/instant-eval.mjs song.flac [events.json]   # instant layer on a real song: time, onsets / beats vs offline
node test/garden-seek.mjs out      # same picture after seeks from different positions
node test/garden-shots.mjs out 12,47 '' 1 song=<id>   # screenshots at fixed times
node test/garden-record.mjs out 40 60   # video of 0:40-1:00 (no audio)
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
