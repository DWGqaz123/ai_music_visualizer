"""Generate three shuffled A/B/C listening comparisons from a completed native eval."""

import argparse
import json
import math
import random
import re
import subprocess

import numpy as np
import soundfile as sf

from mega53 import ROOT, SR, find, load

CLIP = 15 * SR
MEGA = {"strings": "bowed_strings", "brass": "brass", "saxophone": "saxophone"}


def power(y):
    return float(np.mean(y ** 2))


def intervals(sources, vocal):
    n = min(len(vocal), *(len(y) for y in sources.values()))
    starts = range(0, n - CLIP + 1, SR * 5)
    levels = {i: power(sources["B"][i:i + CLIP]) for i in starts}
    audible = {i for i in levels if min(power(y[i:i + CLIP]) for y in sources.values()) > 1e-6}
    if not levels:
        raise ValueError("listening comparison needs at least 15 seconds")
    choices = []
    for mode in ("strong", "vocal overlap", "weak"):
        available = [i for i in levels if all(abs(i - j) >= CLIP for _, j in choices)]
        if not available:
            raise ValueError("need three non-overlapping excerpts")
        # A barely audible estimate can fall below the EBU absolute gate. Prefer
        # quiet excerpts that still have a measurable sound in all three groups.
        candidates = [i for i in available if i in audible] or available
        if mode == "strong":
            start = max(candidates, key=levels.get)
        elif mode == "vocal overlap":
            start = max(candidates, key=lambda i: power(vocal[i:i + CLIP]) * levels[i])
        else:
            entries = sorted(candidates, key=levels.get)
            start = entries[len(entries) // 4]
        choices.append((mode, start))
    return choices


def loudness(y):
    result = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-f", "f32le", "-ar", str(SR),
                             "-ac", "2", "-i", "pipe:0", "-af", "ebur128", "-f", "null", "-"],
                            input=np.ascontiguousarray(y, dtype="<f4").tobytes(), capture_output=True, check=True)
    readings = re.findall(r"I:\s+([-\d.]+) LUFS", result.stderr.decode())
    if not readings:
        raise RuntimeError("ffmpeg did not report integrated loudness")
    return float(readings[-1])


def main():
    p = argparse.ArgumentParser()
    p.add_argument("song")
    p.add_argument("family", choices=MEGA)
    a = p.parse_args()
    base = ROOT / "songs" / a.song / "diagnostics" / "mega53-eval"
    sources = {
        "A": load(find(base / "sw-float", "other")),
        "B": load(base / "local-v1" / f"{MEGA[a.family]}.wav"),
        "C": load(base / f"local-v1-float-carved-{a.family}.wav"),
    }
    vocals = load(find(base / "sw-float", "vocals"))
    excerpts = []
    for mode, start in intervals(sources, vocals):
        cuts = {k: y[start:start + CLIP] for k, y in sources.items()}
        measured = {k: loudness(y) for k, y in cuts.items()}
        if any(v <= -69.9 or not math.isfinite(v) for v in measured.values()):
            raise ValueError(f"{a.family}: {mode} excerpt is below the EBU loudness gate")
        excerpts.append((mode, start, cuts, measured))
    out = base / "blind"
    out.mkdir(exist_ok=True)
    key = {}
    rng = random.SystemRandom()
    for clip, (mode, start, cuts, measured) in enumerate(excerpts, start=1):
        gains = {k: 10 ** ((-23 - v) / 20) for k, v in measured.items()}
        headroom = 0.98 / max(0.98, *(float(np.abs(cuts[k]).max()) * gains[k] for k in cuts))
        keys = list(cuts)
        rng.shuffle(keys)
        for ix, k in enumerate(keys, start=1):
            name = f"excerpt-{clip}-{ix}.wav"
            sf.write(out / name, cuts[k] * gains[k] * headroom, SR, subtype="FLOAT")
            key[name] = {"group": k, "selection": mode, "startSec": start / SR, "family": a.family,
                         "inputLUFS": measured[k], "gain": gains[k] * headroom}
    (base / "blind-key.json").write_text(json.dumps(key, indent=2) + "\n")


if __name__ == "__main__":
    main()
