"""Local experimental orchestral separation. Only the existing SW remainder is split."""

import json
import math
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from local.mega53_model import CHUNK, SR, build, carve, device, separate, usage
from routing import DEFAULTS, measure

HEADS = {"saxophone": "saxophone", "brass": "brass", "strings": "bowed_strings"}


def split_other(other, masks, mix, sw, display_db, analysis, cfg):
    carved = carve(other, masks)
    mono = {k: v.mean(axis=1) for k, v in {**sw, **carved}.items()}
    measured = measure(mono, mix.mean(axis=1), SR, analysis["nFft"], analysis["hop"], cfg)
    verdicts = {k: measured[k] for k in masks}
    kept = {}
    for family, result in verdicts.items():
        result["showDb"] = display_db.get(family, DEFAULTS["minLevelDb"])
        if result["verdict"] == "present" and result["levelDb"] >= result["showDb"]:
            kept[family] = carved[family]
    return {**kept, "other": other - sum(kept.values())}, verdicts


def run(mix_path, other_path, out, ckpt, say):
    base = json.loads((Path(__file__).resolve().parents[2] / "config/default-song.json").read_text())
    config = base["deep"]["local"]["orchestral"]
    families = config["families"]
    cfg = base["deep"]["routing"]
    start = time.monotonic()
    mix, sr = sf.read(mix_path, dtype="float32", always_2d=True)
    if sr != SR or mix.shape[1] != 2 or not len(mix):
        raise ValueError("Mega 53-stem requires 44.1 kHz stereo audio")

    def read(file):
        data, rate = sf.read(file, dtype="float32", always_2d=True)
        if rate != sr:
            raise ValueError("The sample rate of an SW stem differs from the mix")
        return np.pad(data[:len(mix)], ((0, max(0, len(mix) - len(data))), (0, 0)))

    other = read(other_path)
    dev = device()
    say(stage="load", job="orchestral")
    model = build(ckpt, dev, [HEADS[s] for s in families])
    parts = math.ceil(len(mix) / (CHUNK // 2)) + 1
    y = separate(model, mix.T, list(range(len(families))), dev,
                 lambda part: say(stage="separate", job="orchestral", part=part, parts=parts))
    if not np.isfinite(y).all():
        raise ValueError("Mega 53-stem produced non-finite audio")
    say(stage="masks", job="orchestral")
    sw = {f.stem: read(f) for f in other_path.parent.glob("*.wav")
          if f.stem in ("bass", "drums", "guitar", "piano", "vocals")}
    tracks, verdicts = split_other(other, dict(zip(families, y.transpose(0, 2, 1))), mix, sw, config["showDb"], base["analysis"], cfg)
    out.mkdir(parents=True, exist_ok=True)
    for name, samples in tracks.items():
        sf.write(out / f"{name}.wav", samples, sr, subtype="FLOAT")
    report = {"model": "Mega 53-stem v1", "experimental": True,
              "families": [s for s in tracks if s != "other"], "measured": verdicts,
              "device": dev, "parts": parts, "seconds": round(time.monotonic() - start, 1), **usage(dev)}
    (out / "result.json").write_text(json.dumps(report, indent=1))
    return report
