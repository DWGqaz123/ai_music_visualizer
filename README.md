# Soundscape

Soundscape is a local-first music player that turns a song into a floating 3D garden. The song's stems drive
the garden: the bass raises a block mountain, the voice lights a ring, every drum piece drops its own beam of
light, and piano notes, guitar strings, the saxophone and the lyrics each have their own element. The garden is
rendered with WebGPU and follows the audio clock, so pausing and seeking give the same picture as playing.

It started as the final project of CMU 15-322 *Intro to Computer Music* and is now developed as an open-source
project. It is a work in progress: there are no release builds yet, and the desktop app is tested on Apple
Silicon Macs.

## What it does

- **Plays your own music.** Import audio files (mp3, m4a, flac, wav), or sign in to your own NetEase Cloud Music
  account and play what that account can play.
- **Analyses any song in two layers.** An *instant* layer analyses the whole mix in the browser in a few seconds.
  An optional *deep* layer separates the stems (on your computer with local models, or with your own
  [MVSEP](https://mvsep.com) key), transcribes the piano, and tracks beats, onsets, pitch and timbre.
- **Lets you mute or solo each stem** and see what it does in the picture.
- **Describes the picture in scene files.** A scene says which elements appear, where, and which music drives
  them. The web gallery previews scenes with a built-in demo, and the **Workbench** edits them: place and
  transform layers in 2D or 3D, and connect each element to the music (loudness, a bass frequency band, pitch,
  drum hits, the beat, timbre) through smoothing, range, curve and output. The desktop app imports the result.

## Quick start

You need Node.js 24 and a browser with WebGPU (Chrome, Edge, or Safari 26+). The analysis pipeline also needs
[uv](https://docs.astral.sh/uv/) and FFmpeg.

### Scene gallery and Workbench (web)

```sh
npm --prefix web ci
npm --prefix web run dev              # http://localhost:5322/
```

The homepage lists the template scenes. Preview one with the built-in demo, download it, or open it in the
Workbench. Drafts are saved in the browser; **Export scene** writes a `.soundscape.json` file.

### Desktop player (Electron)

```sh
npm --prefix web ci
npm --prefix desktop ci
npm --prefix desktop run build
npm --prefix desktop start
```

On first launch, import an audio file (**File ▸ Import Audio Files…**, ⌘O, or drop files onto the window) or
sign in to NetEase. The player restores the last song and position on later launches. Rebuild the renderer
(`npm --prefix desktop run build`) after changing files in `web/`, or use `npm --prefix desktop run dev` for hot
reload.

## Using the player

**Analysis.** An imported song gets the instant layer straight away. The **Deep** panel runs the deep layer:

- **Local models** (*Deep ▸ Local models ▸ Install local models*) download
  [BS-Roformer-SW and MDX23C DrumSep](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/model-configs)
  and install Transkun for piano transcription. The Lite tier then runs offline. The optional *Orchestral stems*
  add-on downloads [Mega 53-stem v1](https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/tag/v1.0.21)
  for experimental saxophone, brass and strings. Allow about 6 GB of disk space. Soundscape has permission to
  offer these downloads; the weights follow their upstream terms.
- **MVSEP** jobs use your own account and credits. The key is stored encrypted in the system keychain and never
  reaches the page.

When the analysis is ready, **Switch now** uses it from the next bar line. Results are cached in the app's data
folder; the library identifies a file by a hash of its contents.

**NetEase Cloud Music.** Soundscape is not affiliated with NetEase. It uses your own login and plays only what
your account is allowed to play; the login cookie stays in the system keychain. If NetEase answers `-460`,
Soundscape pauses requests for 60 seconds; check the same song in the official app. If the session has expired,
use **Log in again** in the NetEase tab.

**Scenes.** *File ▸ Import Scene…* previews and applies a `.soundscape.json` file, *Export Scene…* saves the
current one, and *Restore Default Scene* brings back Garden trio.

**Keys.** Space play/pause · ←/→ seek 5 s · ⌘/Ctrl + ←/→ previous/next song · ⌘/Ctrl + ↑/↓ volume ·
H HUD · T brightness panel · R reset camera · L lyrics · 1–8 toggle mountain / drums / piano / vocals / record /
ball / guitar strings / saxophone horn. Click a stem in the stem strip to mute it, double-click to solo it.

## Scene files

| Scene | Description |
| --- | --- |
| [Garden trio](docs/scene-format/examples/garden-trio.soundscape.json) | The default garden |
| [Pulse Halo](docs/scene-format/examples/pulse-halo.soundscape.json) | Rings driven by bass and voice, flashes on the kick |
| [Music Connections](docs/scene-format/examples/music-connections.soundscape.json) | A ring and a ribbon wired to the music with Workbench connections |

Scene files are JSON, at most 256 KB, with no scripts, URLs or external resources. The format is described by
[scene-v0.schema.json](docs/scene-format/scene-v0.schema.json) and
[scene-v1.schema.json](docs/scene-format/scene-v1.schema.json); version 1 adds music connections
([scene-v1.md](docs/scene-format/scene-v1.md)). The Workbench writes version 0 unless a scene uses connections,
so older players can still read it.

## Repository layout

| Path | Contents |
| --- | --- |
| `web/` | The garden renderer (three.js WebGPU), the instant analysis, the scene runtime, the gallery and Workbench (Vite) |
| `desktop/` | The Electron app: sources (local files, NetEase), the deep analysis pipeline, MVSEP and local models |
| `analysis/` | Python analysis (uv, Python 3.12): stem separation, features, events, piano transcription |
| `config/` | Per-song analysis parameters for the curated development songs |
| `docs/` | The scene format, the [architecture and roadmap](docs/architecture.md), and the [AI usage log](docs/ai-usage-log.md) |
| [`DESIGN.md`](DESIGN.md) | The design decisions and their history (in Chinese) |

## Development

### Tests

```sh
npm run check       # Web, Electron and Python unit tests, then the web and desktop builds
npm run test:e2e    # Chrome/WebGPU, Electron and the built renderer, on generated test music
```

Both use `uv` and FFmpeg; the end-to-end suite also needs Chrome with WebGPU. It starts its own server and
generates its own music, so it needs no audio files, MVSEP key or model install (the beat tracker may download
its checkpoint on first use). Screenshots go to `web/e2e-out/regression/` or to `npm run test:e2e -- <outDir>`.
A few unit tests check the analysis of a curated song and are skipped when it is not present.

### Curated songs

The two songs the garden was tuned on are not in the repository. To work with your own copy, put the audio at
`songs/<id>/original.flac` and run the offline pipeline from `analysis/` (parameters in `config/<id>.json`,
resolved values written next to the features):

```sh
cd analysis
uv sync
(cd separation && uv sync && \
 uv run python separate_extra.py stop-this-flame sw && \
 uv run python separate_extra.py stop-this-flame drumsep)   # BS-Roformer-SW, DrumSep (separate env)
(cd separation && uv run python mvsep.py run stop-this-flame 41 bass --opt1 5)   # MVSEP jobs (key in .env)
uv run python ingest_mvsep.py stop-this-flame   # MVSEP gain correction
uv run python finalize.py stop-this-flame       # chosen stems -> songs/<id>/final/
uv run python features.py stop-this-flame       # -> songs/<id>/features/
uv run python events.py   stop-this-flame       # onsets, beats
uv run python export.py   stop-this-flame       # browser audio -> songs/<id>/web/
uv run python report.py   stop-this-flame       # inspection plots
```

`web/public/songs/<id>/` links into `songs/`. With the web dev server running, `garden.html?song=<id>` opens a
curated song, and `npm --prefix desktop run dev` shows them in the desktop app. Scripts for checks on real songs
are in `web/test/` (`garden-seek.mjs`, `garden-shots.mjs`, `garden-record.mjs`, `instant-eval.mjs`), and
`analysis/sync_check.py` measures audio–picture latency from a screen recording with sound.

### Apple Silicon test package

```sh
npm --prefix web ci
npm --prefix desktop ci
npm --prefix desktop run package:mac
```

This builds `desktop/out/macos/Soundscape-0.1.0-mac-arm64.zip`, a locally signed test build that bundles `uv`,
FFmpeg and the analysis scripts. Distribution to other Macs needs Developer ID signing and notarization.

## Background

Soundscape began as a CMU 15-322 final project; the [original proposal](ICM%20-%20Proposal%20-%20Final%20Project.md)
is kept as a record. The project was built with AI coding assistants; the [AI usage log](docs/ai-usage-log.md)
records who proposed and decided what.

## License

Soundscape's own software is licensed under the [GNU General Public License version 3](LICENSE)
(`GPL-3.0-only`). Dependencies and model weights keep their own terms; the model weights are downloaded on
demand from their upstream sources. Scene files with a `meta.license` field use the license they declare.
