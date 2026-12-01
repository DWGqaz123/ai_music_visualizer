"""Generate test audio and metadata on demand, with no external tracks or model weights."""

import json
import sys
from pathlib import Path

import numpy as np
import pretty_midi
import soundfile as sf


RATE = 44100
DURATION = 44
IDS = ("stop-this-flame", "love-never-felt-so-good")


def write_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def synthesize(root, instrumental=False):
    rng = np.random.default_rng(4321)
    time = np.arange(DURATION * RATE) / RATE
    phase = np.mod(time, 0.5)
    notes = time[:: RATE // 2]
    kick = (0.17 * np.sin(2 * np.pi * (55 * phase + 4 * (1 - np.exp(-phase * 50))))
            + 0.08 * rng.uniform(-1, 1, len(time))) * np.exp(-phase * 44)
    hh_phase = np.mod(time + 0.25, 0.5)
    hh = 0.08 * rng.uniform(-1, 1, len(time)) * np.exp(-hh_phase * 94)
    drums = kick + hh
    vibrato = 2 * np.pi * 195 * time + 0.30 * np.sin(2 * np.pi * 5.3 * time)
    voice = (0.12 * np.sin(vibrato) + 0.025 * np.sin(vibrato * 2)) * (0.6 + 0.4 * np.sin(2 * np.pi * 0.7 * time))
    bass = (0.16 * np.sin(2 * np.pi * 54 * time + 0.9 * np.sin(1.4 * time))) * (0.6 + 0.4 * np.sin(2.7 * time))
    piano = (0.13 * np.sin(2 * np.pi * 329.63 * phase) + 0.04 * np.sin(2 * np.pi * 493.88 * phase)) * np.exp(-phase * 4)
    other = 0.03 * rng.uniform(-1, 1, len(time))
    stems = dict(vocals=voice, bass=bass, drums=drums, piano=piano, guitar=np.zeros_like(time), other=other)
    if instrumental:
        kick *= 1.75
        hh *= 1.75
        drums = kick + hh
        stems["drums"] = drums
        notes_hz = np.array([196, 246.94, 261.63, 329.63, 293.66, 246.94])
        fundamental = notes_hz[np.floor(time * 4).astype(int) % len(notes_hz)]
        pluck = np.mod(time, 0.25)
        guitar_phase = 2 * np.pi * fundamental * pluck
        stems["guitar"] = 0.21 * (np.sin(guitar_phase) + 0.28 * np.sin(2 * guitar_phase)) * np.exp(-pluck * 11)
        stems["vocals"] = np.zeros_like(time)
    mix = sum(stems.values())
    model = root / "model-output"
    for directory in ("sw", "drumsep", "transkun"):
        (model / directory).mkdir(parents=True)
    for name, audio in stems.items():
        sf.write(model / "sw" / f"{name}.wav", audio, RATE, subtype="PCM_24")
    quiet = np.zeros_like(time)
    for name, audio in dict(kick=kick, hh=hh, drums=drums, snare=quiet, toms=quiet, ride=quiet, crash=quiet).items():
        sf.write(model / "drumsep" / f"{name}.wav", audio, RATE, subtype="PCM_24")
    midi = pretty_midi.PrettyMIDI()
    instrument = pretty_midi.Instrument(0)
    for t in notes:
        instrument.notes.append(pretty_midi.Note(96, 64, t, t + 0.42))
    midi.instruments.append(instrument)
    midi.write(str(model / "transkun" / "piano.mid"))

    sf.write(root / "Synthetic A.wav", mix, RATE, subtype="PCM_16")
    sf.write(root / "Synthetic B.wav", mix * 0.8, RATE, subtype="PCM_16")
    for suffix in ("A", "B"):
        (root / f"Synthetic {suffix}.lrc").write_text("[00:01.00]Synthetic test lyric\n[00:04.00]Second line\n", encoding="utf-8")
    return mix, stems, notes


def write_curated(root, mix, stems, notes):
    config = root / "config"
    config.mkdir()
    write_json(config / "songs.json", {"songs": [
        {"id": key, "title": f"Test piece {i + 1}", "artist": "Soundscape fixtures", "duration": DURATION,
         "colors": ["#ff9a3d", "#3d6bff"]}
        for i, key in enumerate(IDS)
    ]})
    beats = {"beats": notes.tolist(), "downbeats": notes[::4].tolist()}
    for i, key in enumerate(IDS):
        song = root / "songs" / key
        features, web = song / "features", song / "web"
        features.mkdir(parents=True)
        web.mkdir()
        write_json(config / f"{key}.json", {
            "audio": {"excerpt": {"start": 0}},
            "stems": [{"id": "bass", "spectrum": {"bands": 24}},
                      {"id": "piano", "chroma": {"registersMidi": [21, 52, 68, 109]}}],
        })
        sf.write(web / "mix.wav", mix, RATE)
        names = ("bass", "drums", "piano", "vocals", "other")
        for name in names:
            sf.write(web / f"{name}.wav", stems[name], RATE)
        write_json(web / "audio.json", {"compressed": {"mix": "mix.wav", "stems": {n: f"{n}.wav" for n in names}}})

        hop = 512
        frames = int(np.ceil(DURATION * RATE / hop))
        t = np.arange(frames) * hop / RATE
        bass = 0.50 + 0.22 * np.sin(t * (2 + i))
        signals = {
            "bass": {"level": bass, "env_slow": bass,
                     **{f"spec_{k}": bass * (1 - k / 30) for k in range(24)}},
            "drums": {"level": 0.5, "env_fast": 0.5},
            "piano": {"midi_tonal_re": 0.5, "midi_tonal_im": 0.1, "midi_tonal_mag": 0.5, "midi_register_all": 0.5},
            "vocals": {"level": 0.5, "env_fast": 0.4, "pitch_midi": 55, "pitch_conf": 1,
                       **{f"as_a{k}": 0.1 * k for k in range(1, 7)}},
        }
        channels, values = [], []
        for stem, fields in signals.items():
            for name, value in fields.items():
                channels.append(dict(stem=stem, name=name, index=len(channels)))
                values.append(np.broadcast_to(value, (frames,)))
        np.asarray(values, dtype="<f4").tofile(features / "features.f32")
        write_json(features / "manifest.json", dict(sampleRate=RATE, hop=hop, frames=frames, channels=channels))
        hits = [{"t": t, "strength": 0.9, "low": 0.9, "high": 0.0} for t in notes.tolist()]
        write_json(features / "events.json", {"onsets": {"drums": hits, "drums/kick": hits}, "beats": beats})
        write_json(features / "piano_notes.json", {"notes": [[t, t + 0.42, 64, 96] for t in notes.tolist()]})


if __name__ == "__main__":
    root = Path(sys.argv[1])
    write_curated(root, *synthesize(root, sys.argv[2:] == ["instrumental"]))
