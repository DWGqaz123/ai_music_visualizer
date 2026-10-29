"""Stem separation with Demucs htdemucs_6s.

Writes songs/<id>/stems/{drums,bass,other,vocals,guitar,piano,residual}.wav
as 32-bit float, 44.1 kHz stereo. `residual = original - sum(stems)` so that
playing every stem (including residual) reproduces the original mix exactly.

Usage: uv run python separate.py stop-this-flame [--device mps|cpu]
"""

import argparse
import json
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

ROOT = Path(__file__).resolve().parent.parent
MODEL = "htdemucs_6s"


def separate(song_id: str, device: str, shifts: int, overlap: float) -> None:
    song_dir = ROOT / "songs" / song_id
    src = song_dir / "original.flac"
    out_dir = song_dir / "stems"
    out_dir.mkdir(parents=True, exist_ok=True)

    model = get_model(MODEL)
    model.eval()

    mix, sr = sf.read(src, dtype="float32", always_2d=True)  # (n, ch)
    assert sr == model.samplerate, f"expected {model.samplerate} Hz, got {sr}"
    wav = torch.from_numpy(mix.T.copy())  # (ch, n)

    # Same normalisation as demucs.separate
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std()
    x = (wav - mean) / std

    t0 = time.time()
    with torch.no_grad():
        est = apply_model(model, x[None], device=device, shifts=shifts,
                          split=True, overlap=overlap, progress=True)[0]
    est = (est * std + mean).cpu().numpy()  # (stems, ch, n)
    elapsed = time.time() - t0

    total = np.zeros_like(mix.T)
    for name, stem in zip(model.sources, est):
        sf.write(out_dir / f"{name}.wav", stem.T, sr, subtype="FLOAT")
        total += stem
    residual = mix.T - total
    sf.write(out_dir / "residual.wav", residual.T, sr, subtype="FLOAT")

    def db(x):
        return float(20 * np.log10(max(np.sqrt(np.mean(x ** 2)), 1e-12)))

    info = {
        "model": MODEL,
        "sources": list(model.sources),
        "samplerate": sr,
        "frames": int(mix.shape[0]),
        "shifts": shifts,
        "overlap": overlap,
        "device": device,
        "seconds": round(elapsed, 1),
        "rms_db": {name: round(db(s), 2) for name, s in zip(model.sources, est)},
        "residual_rms_db": round(db(residual), 2),
        "mix_rms_db": round(db(mix.T), 2),
    }
    (out_dir / "separation.json").write_text(json.dumps(info, indent=2))
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    p.add_argument("--device", default="mps" if torch.backends.mps.is_available() else "cpu")
    p.add_argument("--shifts", type=int, default=1)
    p.add_argument("--overlap", type=float, default=0.25)
    a = p.parse_args()
    separate(a.song_id, a.device, a.shifts, a.overlap)
