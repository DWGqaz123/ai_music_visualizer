"""Export web playback stems for the configured excerpt -> songs/<id>/web/<stem>.wav

One 16-bit stereo WAV per configured stem (summing its sources) plus a
residual = original - sum(stems). Sum of all exported files == original mix (up to
16-bit quantisation), which this script verifies.

Usage: uv run python export.py stop-this-flame
"""

import argparse
import json

import numpy as np
import soundfile as sf

from common import load_config, load_stem, song_dir, to_db


def main(song_id: str) -> None:
    conf = load_config(song_id)
    ex = conf["audio"]["excerpt"]
    out = song_dir(song_id) / "web"
    out.mkdir(exist_ok=True)

    mix, sr = sf.read(song_dir(song_id) / "original.flac", dtype="float32", always_2d=True)
    a = int(round(ex["start"] * sr))
    b = len(mix) if ex.get("end") is None else int(round(ex["end"] * sr))  # end null = whole song
    total = np.zeros_like(mix[a:b])
    files = []
    def write(name, seg):
        nonlocal total
        sf.write(out / f"{name}.wav", seg, sr, subtype="PCM_16")
        total = total + sf.read(out / f"{name}.wav", dtype="float32", always_2d=True)[0]
        files.append(f"{name}.wav")

    for stem in conf["stems"]:
        y, _ = load_stem(song_id, stem, mono=False)
        write(stem["id"], y[a:b])
    # residual = original - sum(configured stems), so the stems may come from different models
    residual = mix[a:b] - total
    residual_db = round(float(to_db(np.sqrt(np.mean(residual ** 2)))), 1)
    if "residual" in conf.get("hiddenStems", []):
        write("residual", residual)

    err = to_db(np.sqrt(np.mean((total - mix[a:b]) ** 2)))
    peak = float(np.abs(total).max())
    info = {"excerpt": ex, "sampleRate": sr, "files": files, "residualDb": residual_db, "reconstructionErrorDb": round(float(err), 1),
            "sumPeak": round(peak, 4)}
    (out / "audio.json").write_text(json.dumps(info, indent=1))
    print(json.dumps(info, indent=1))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
