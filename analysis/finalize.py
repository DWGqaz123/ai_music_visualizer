"""Collect the chosen stems into songs/<id>/final/ and point the config at them.

  final/<stem>.wav            one file per configured stem ("@remainder" is rendered)
  final/drums/<piece>.wav     drum pieces + residual (= drums - sum(pieces))
  final/sources.json          where every file came from

Usage: uv run python finalize.py stop-this-flame
"""

import argparse
import json

import numpy as np
import soundfile as sf

from common import ROOT, load_config, load_stem, song_dir, to_db


def rms_db(x):
    return round(float(to_db(np.sqrt(np.mean(x ** 2)))), 2)


def main(song_id):
    conf = load_config(song_id)
    final = song_dir(song_id) / "final"
    (final / "drums").mkdir(parents=True, exist_ok=True)
    mix, sr = sf.read(song_dir(song_id) / "original.flac", dtype="float32", always_2d=True)
    sources = {"separation": conf.get("separation", {}), "files": {}}

    total = np.zeros_like(mix)
    for stem in conf["stems"]:
        y, _ = load_stem(song_id, stem, mono=False)
        y = y[: len(mix)]
        sf.write(final / f"{stem['id']}.wav", y, sr, subtype="FLOAT")
        total += y
        sources["files"][f"{stem['id']}.wav"] = {"from": stem["source"], "rmsDb": rms_db(y)}
        if "pieces" in stem:
            pieces_sum = np.zeros_like(y)
            for piece, src in stem["pieces"].items():
                p, _ = load_stem(song_id, {"source": src}, mono=False)
                p = p[: len(mix)]
                sf.write(final / "drums" / f"{piece}.wav", p, sr, subtype="FLOAT")
                pieces_sum += p
                sources["files"][f"drums/{piece}.wav"] = {"from": src, "rmsDb": rms_db(p)}
            rest = y - pieces_sum
            sf.write(final / "drums" / "residual.wav", rest, sr, subtype="FLOAT")
            sources["files"]["drums/residual.wav"] = {"from": "drums - sum(pieces)", "rmsDb": rms_db(rest)}
            stem["pieces"] = {piece: f"final/drums/{piece}" for piece in stem["pieces"]}
    sources["sumVsMixErrorDb"] = rms_db(mix - total)
    (final / "sources.json").write_text(json.dumps(sources, indent=1, ensure_ascii=False))

    for stem in conf["stems"]:
        stem["source"] = f"final/{stem['id']}"
    conf["hiddenStems"] = []
    path = ROOT / "config" / f"{song_id}.json"
    path.write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(sources, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
