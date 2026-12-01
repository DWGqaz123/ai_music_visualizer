# Soundscape

Soundscape is an open-source, local-first music player with an audio-driven WebGPU
floating garden. Run the [desktop player](#desktop-app-desktop-electron-45) to import
and analyse your music or open the [scene gallery and workbench](#visual-scenes) to
create a visual template. See the [product and architecture roadmap](docs/architecture.md)
and the [design history](DESIGN.md). The [original course proposal](ICM%20-%20Proposal%20-%20Final%20Project.md)
is preserved as a historical record.

For the curated-song development workflow, place your own audio at
`songs/<id>/original.flac`. The community gallery includes a built-in demo.

## License

Soundscape's original software is licensed under the [GNU General Public License
version 3](LICENSE) (`GPL-3.0-only`). Third-party dependencies and model weights
retain their own terms. Scene files with a `meta.license` field use the license
declared in the file.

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

The root URL opens the template gallery. `garden.html` opens the curated-song
player and requires Chrome, Edge or Safari 26+. `?song=<id>` picks a song from
`config/songs.json`.
The stem strip above the player mutes a stem (click) or solos it (double-click); the
「调节」 panel (T) tunes brightness.

Keys: space = play/pause, ←/→ = seek ±5 s, ⌘/Ctrl + ←/→ = previous / next song, ⌘/Ctrl + ↑/↓ = volume,
H = HUD, T = brightness panel, R = reset camera, L = lyrics,
1–8 = toggle mountain / drums / piano / vocals / record / ball / guitar strings / saxophone horn.

Earlier directions (WebGL2 particle "onion": tag `webgl2-baseline`; its WebGPU port and the MLS-MPM
sandbox) were removed from the tree; they are in the git history.

## Desktop app (`desktop/`, Electron 45)

From the repository root, install the JavaScript dependencies once, then build and launch the desktop renderer.

```sh
npm --prefix web ci
npm --prefix desktop ci
npm --prefix desktop run build
npm --prefix desktop start
```

`start` loads `desktop/out/renderer` locally. Use `npm --prefix desktop run dev` for hot reload
and the curated songs. Rebuild the renderer after frontend changes to test them in `start`.

On first launch, import an audio file or sign in to NetEase and select a song. On later launches,
the desktop player restores the previous song and position. The local build opens the song guide
if a previously selected development-only sample is unavailable.

If NetEase responds with `-460`, Soundscape pauses playback requests to NetEase for 60 seconds.
Check the same song in the official NetEase app. If Soundscape reports an expired session, use
**Log in again** in the NetEase tab to open a fresh NetEase login window.

Import your own audio with File ▸ Import Audio Files… (⌘O), the "My files" tab of the song switcher, or
by dropping files onto the window (mp3, m4a, flac, wav). An imported song gets the instant layer: the
whole mix is analysed in a Web Worker in a few seconds (`web/src/instant/`), with live analysis
until then. The **Deep** panel offers optional local models. With these installed, the
Lite tier can analyse a song locally without an MVSEP key. Jobs that require MVSEP
use your own account and credits. The Python pipeline (`analysis/deep.py`, needs `uv`
and `ffmpeg`) computes the same types of features as the curated songs. When the
analysis is ready, **Switch now** uses it at the next bar line during playback.
Results are cached in the app's data folder. The local library records the original
file's path and tags and identifies it by a hash of its contents.

### Visual scenes

The web homepage is a template gallery. Preview Garden trio or Pulse Halo with
the built-in demo, download a scene, or open it in the Workbench. Use **Add element**
to place a block mountain, ribbon, ring, or another player element. Select a layer
to move, rotate, resize, or flip it. Switch the canvas to **3D** to orbit the scene
and move or rotate layers along the three axes. Use the layer list to hide or lock
a layer and the inspector to rename or duplicate it. Undo and redo track changes
for the current editing session. Drafts are saved in the current browser.
Export a draft to import it in the desktop player.

```sh
npm --prefix web run dev              # http://localhost:5322/
npm --prefix web run build:community  # web/dist, with the built-in demo and no local song files
```

The built-in [Garden trio scene](docs/scene-format/examples/garden-trio.soundscape.json)
loads by default. With a song open in the desktop app, use **File ▸ Import Scene…**
to preview and apply a `.soundscape.json` file. **Export Scene…** saves the current
definition, and **Restore Default Scene** brings back Garden trio.

[Pulse Halo](docs/scene-format/examples/pulse-halo.soundscape.json) is a second scene
with circles driven by bass and vocals and flashes driven by kicks. Import the file
in the desktop player, or open `http://localhost:5322/garden.html?scene=pulse-halo`
with the web development server and local demo assets available.

### Local model downloads

Choose **Install local models** under **Deep ▸ Local models** to set up offline
Lite analysis. The app downloads [BS-Roformer-SW and MDX23C DrumSep](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/model-configs)
for stem separation and installs Transkun for piano transcription. The optional
**Orchestral stems** add-on downloads [Mega 53-stem v1](https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/tag/v1.0.21)
for experimental saxophone, brass, and strings separation.

Soundscape has permission to offer these model downloads. The weights are
downloaded on demand into the app's data folder and follow their respective
upstream terms. Local playback and instant visualization work without the weights.

### Build an Apple Silicon test package

On an Apple Silicon Mac, install Node.js 24, the Xcode command line tools, and
`uv` via Homebrew. Then build from the repository root.

```sh
npm --prefix web ci
npm --prefix desktop ci
npm --prefix desktop run package:mac
```

Extract `desktop/out/macos/Soundscape-0.1.0-mac-arm64.zip` and open the included
`Soundscape.app`. This is a locally signed test build. Distribution to other
Macs through GitHub Releases requires a Developer ID signing and notarization step.

The app bundles `uv`, FFmpeg and the analysis scripts. For the first local analysis,
connect to the internet and choose **Install local models** under **Deep ▸ Local models**.
This downloads Python, the pinned dependencies and model weights into application
data. Once installation succeeds, **Analyse on this computer** in the Lite tier
works offline. Allow about 6 GB of free space for Python, dependencies, model
weights, and the initial package cache. Use your own local audio for this check.

## Tests

Run these from the repository root after installing the Web and Desktop npm dependencies.

```sh
npm run check       # Web, Electron and Python tests, then the web and desktop renderer builds
npm run test:e2e    # Chrome/WebGPU, Electron, and the built renderer with Vite stopped
```

Both commands use `uv` and `ffmpeg`. The end-to-end suite also needs Chrome with WebGPU support.
It starts its own localhost server, generates test music including a lead-guitar track and timed
lyrics, and exercises the real Python analysis pipeline with synthetic separation results. After
stopping the server, it tests the built renderer's first launch, playback, resume, and scene-file
import, export, and rollback. No curated music,
MVSEP key, or separation model install is needed. The beat tracker may fetch its checkpoint
on first use. Screenshots go to `web/e2e-out/regression/`, or a path passed as
`npm run test:e2e -- <outDir>`.

For checks against the local curated audio, start the Web development server, then run from `web/`.

```sh
node test/instant-eval.mjs song.flac [events.json]   # instant layer on a real song: time, onsets / beats vs offline
node test/garden-seek.mjs out      # match song-driven render state after seeks, save screenshots
node test/community.mjs out       # template browsing, downloads, WebGPU demo and workbench
node test/garden-shots.mjs out 12,47 '' 1 song=<id>   # screenshots at fixed times
node test/garden-record.mjs out 40 60   # video of 0:40-1:00 (no audio)
```

### A/V sync check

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
