"""Normalise MVSEP downloads into stems/mvsep/<job>/<stem>.wav (float32).

MVSEP returns its stems scaled down (~ -3 dB). For each job the gain is solved by
least squares so that the job's complementary outputs (e.g. bass + other) best
reconstruct the original mix; jobs without a full partition (DrumSep pieces) use
the gain of a reference stem instead (their `drums` output vs the gain-corrected
MVSEP drums job). The gain and the reconstruction error are written to ingest.json.

Usage: uv run python ingest_mvsep.py stop-this-flame
"""

import argparse
import json
import re

import numpy as np
import soundfile as sf

from common import song_dir, to_db

# job -> files whose sum should equal the mix (None = calibrate against `ref`)
PARTITIONS = {
    "bass": ["bass", "other"],
    "drums": ["drums", "other"],
    "vocals": ["vocals", "other"],
    "strings": ["strings", "other"],
    "brass": ["brass", "other"],
    "sw": ["vocals", "bass", "drums", "guitar", "piano", "other"],  # BS Roformer SW: six stems at once
}
# job: (own stems whose sum should equal the reference, ingested reference stems, the first that exists:
# the dedicated job, else SW's). The gender split's male + female equal the vocals it was given.
REFERENCED = {
    "drumsep": (["drums"], ["drums/drums", "sw/drums"]),
    "gender": (["male", "female"], ["vocals/vocals", "sw/vocals", "given/vocals"]),  # (given: deep.py duet-prep)
}


def stem_name(path):
    # MVSEP names its outputs <input>_<model>_mt_<n>_<stem>.<ext>; otherwise the last _-separated word
    m = re.search(r"_mt_\d+_(.+)\.(flac|wav)$", path.name) or re.search(r"_([A-Za-z-]+)\.(flac|wav)$", path.name)
    return m.group(1).lower()


def rms_db(x):
    return round(float(to_db(np.sqrt(np.mean(x ** 2)))), 2)


def main(song_id):
    base = song_dir(song_id) / "stems" / "mvsep"
    mix, sr = sf.read(song_dir(song_id) / "original.flac", dtype="float32", always_2d=True)
    order = [j for j in PARTITIONS if (base / j).is_dir()] + [j for j in REFERENCED if (base / j).is_dir()]
    for job in order:
        d = base / job
        raw = {stem_name(p): p for p in d.glob("original.*") if p.suffix in (".flac", ".wav")}
        audio = {k: sf.read(p, dtype="float32", always_2d=True)[0][: len(mix)] for k, p in raw.items()}
        info = {"files": {k: p.name for k, p in raw.items()}}
        if job in PARTITIONS:
            parts = [k for k in audio if any(k.startswith(x) for x in PARTITIONS[job])]
            s = sum(audio[k] for k in parts)
            g = float(np.sum(s * mix) / np.sum(s * s))
            info.update(method="least squares: g * sum(%s) ~ mix" % "+".join(parts),
                        reconstructionErrorDb=rms_db(mix - g * s))
        else:
            own, refs = REFERENCED[job]
            ref = next(x for x in refs if (base / f"{x}.wav").exists())
            r = sf.read(base / f"{ref}.wav", dtype="float32", always_2d=True)[0][: len(mix)]
            a = sum(audio[k] for k in own)
            m = min(len(a), len(r))  # (a reference decoded from AAC can run a few ms longer)
            a, r = a[:m], r[:m]
            g = float(np.sum(a * r) / np.sum(a * a))
            info.update(method=f"least squares: g * {'+'.join(own)} ~ ingested {ref}", referenceErrorDb=rms_db(r - g * a))
        info["gain"] = round(g, 5)
        info["levelsDb"] = {}
        for k, y in audio.items():
            sf.write(d / f"{k}.wav", g * y, sr, subtype="FLOAT")
            info["levelsDb"][k] = rms_db(g * y)
        (d / "ingest.json").write_text(json.dumps(info, indent=1))
        print(job, json.dumps({k: v for k, v in info.items() if k != "files"}))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
