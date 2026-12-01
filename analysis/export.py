"""Export web playback audio for the configured excerpt -> songs/<id>/web/

One 16-bit stereo WAV per configured stem (summing its sources) plus a
residual = original - sum(stems). Sum of all exported files == original mix (up to
16-bit quantisation), which this script verifies.

Compressed copies for the web player (AAC in .m4a, which Chrome and Safari decode without a
time offset): mix.m4a (the original excerpt: what the player plays by default) and
<stem>.m4a (loaded on demand for solo / mute). Every compressed file is decoded again and
cross-correlated with its source; the lag must be 0 samples (sync with the visuals).

Usage: uv run python export.py stop-this-flame
"""

import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

from common import load_config, load_stem, song_dir, to_db


AAC_BITRATE = "192k"


def aac_encoder() -> str:
    """Apple's AAC encoder when ffmpeg has it (better quality), else ffmpeg's own."""
    enc = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
    return "aac_at" if " aac_at " in enc else "aac"


def encode_aac(src: Path, dst: Path, codec: str) -> int:
    """Encode src (wav) -> dst (m4a); return the lag in samples of the decoded file against src."""
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(src), "-c:a", codec, "-b:a", AAC_BITRATE, str(dst)], check=True)
    with tempfile.TemporaryDirectory() as tmp:
        dec = Path(tmp) / "dec.wav"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(dst), str(dec)], check=True)
        a, sr = sf.read(src, dtype="float32", always_2d=True)
        b, _ = sf.read(dec, dtype="float32", always_2d=True)
    # lag: cross-correlation over 1 s at the loudest point of the source (moving average by cumulative
    # sum, correlation over +-4096 samples by FFT)
    m = a.mean(axis=1)
    n = sr
    c = np.concatenate([[0.0], np.cumsum(np.abs(m), dtype=np.float64)])
    s0 = int(np.argmax(c[n:] - c[:-n]))
    seg = m[s0 : s0 + n].astype(np.float64)
    other = b.mean(axis=1).astype(np.float64)
    W = 4096
    lo, hi = max(0, s0 - W), min(len(other), s0 + n + W)
    win = other[lo:hi]
    size = 1 << int(np.ceil(np.log2(len(win) + n)))
    xc = np.fft.irfft(np.fft.rfft(win, size) * np.conj(np.fft.rfft(seg, size)), size)  # xc[k] = sum seg[i] * win[i + k]
    ks = np.arange(0, len(win) - n + 1)
    lags = ks + lo - s0
    keep = np.abs(lags) <= W
    return int(lags[keep][np.argmax(xc[ks][keep])])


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
    # compressed copies for the web player
    codec = aac_encoder()
    sf.write(out / "mix.wav", mix[a:b], sr, subtype="PCM_16")
    lags = {"mix": encode_aac(out / "mix.wav", out / "mix.m4a", codec)}
    (out / "mix.wav").unlink()
    for f in files:
        name = f.removesuffix(".wav")
        lags[name] = encode_aac(out / f, out / f"{name}.m4a", codec)
    bad = {k: v for k, v in lags.items() if v != 0}
    if bad:
        raise SystemExit(f"compressed audio is shifted against its source (samples): {bad}")
    compressed = {"codec": f"{codec} {AAC_BITRATE}", "mix": "mix.m4a",
                  "stems": {f.removesuffix(".wav"): f.replace(".wav", ".m4a") for f in files}, "lagSamples": 0}

    info = {"excerpt": ex, "sampleRate": sr, "files": files, "residualDb": residual_db, "reconstructionErrorDb": round(float(err), 1),
            "sumPeak": round(peak, 4), "compressed": compressed}
    (out / "audio.json").write_text(json.dumps(info, indent=1))
    print(json.dumps(info, indent=1))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
