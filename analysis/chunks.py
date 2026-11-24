"""Split an MVSEP job's input into overlapping parts and join the parts' stems back (deep layer).

A long job (SW on the whole song, DrumSep on its drums) is the slow step; MVSEP runs a premium account's
jobs side by side, so the app sends the parts at once and joins the results:

  split  N = min(maxParts, ceil(duration / targetSec)) parts of equal core length L; part i covers
         [i L - overlap, (i+1) L + overlap] (clipped to the song), written as part-<i>.flac (24-bit) with
         plan.json (sample positions). Local parts stay in float WAV at their original level.
  join   for every stem: each part's output is put back at its place and the parts are crossfaded
         linearly across each 2 x overlap region round a boundary (weights sum to 1). Before that each
         part is checked against its own input: `ref` (the stems that together should equal the input:
         all six for SW, the `drums` output for DrumSep) gives
           lag   the shift (samples) that best lines the ref up with the input (cross-correlation)
           gain  the least-squares gain of ref vs input, relative to the parts' median, so a part MVSEP
                 scaled differently does not make a step in level
         The joined stem has the whole song's length, written as 16-bit FLAC like the original (a float
         WAV of a 5-minute song is over 100 MB: too large for MVSEP when a later job uploads it whole).
         Local joins use float WAV and retain the gain of each part.
         Seams are where a model starts afresh: the overlap keeps each model's first and last seconds
         out of the result.
"""

import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf

MAX_LAG = 2048  # samples searched each way


def plan_parts(frames: int, sr: int, target_sec: float, max_parts: int, overlap_sec: float) -> list[dict]:
    n = max(1, min(max_parts, math.ceil(frames / (target_sec * sr))))
    core = frames / n
    ov = int(round(overlap_sec * sr))
    parts = []
    for i in range(n):
        a = int(round(i * core))
        b = int(round((i + 1) * core))
        start = max(0, a - ov) if i > 0 else 0
        end = min(frames, b + ov) if i < n - 1 else frames
        parts.append({"index": i, "start": start, "end": end, "coreStart": a, "coreEnd": b})
    return parts


def split(src: Path, out: Path, target_sec: float, max_parts: int, overlap_sec: float, *, float_audio: bool = False) -> dict:
    y, sr = sf.read(src, dtype="float32", always_2d=True)
    out.mkdir(parents=True, exist_ok=True)
    parts = plan_parts(len(y), sr, target_sec, max_parts, overlap_sec)
    ext, subtype = ("wav", "FLOAT") if float_audio else ("flac", "PCM_24")
    if not float_audio:
        # A cloud fallback may receive hot float samples from the local SW. Set
        # headroom before cutting parts so all uploads share one gain.
        y /= max(1.0, float(np.abs(y).max(initial=0)))
    for p in parts:
        p["file"] = f"part-{p['index']:02d}.{ext}"
        sf.write(out / p["file"], y[p["start"]:p["end"]], sr, subtype=subtype)
    plan = {"source": src.name, "sr": sr, "frames": len(y), "channels": y.shape[1], "overlap": int(round(overlap_sec * sr)), "parts": parts}
    (out / "plan.json").write_text(json.dumps(plan, indent=1))
    return plan


def stem_of(name: str) -> str | None:
    """the stem of an MVSEP output file: <input>_<model>_mt_<n>_<stem>.<ext> or the last _-word"""
    import re

    m = re.search(r"_mt_\d+_(.+)\.(flac|wav)$", name) or re.search(r"_([A-Za-z-]+)\.(flac|wav)$", name)
    return m.group(1).lower() if m else None


def best_lag(ref: np.ndarray, x: np.ndarray, max_lag: int = MAX_LAG) -> int:
    """shift k (samples) maximising sum ref[t] x[t + k]: ref is late by -k"""
    n = min(len(ref), len(x))
    if n < 4 * max_lag:
        return 0
    m = 1 << int(math.ceil(math.log2(2 * n)))
    c = np.fft.irfft(np.fft.rfft(x[:n], m) * np.conj(np.fft.rfft(ref[:n], m)), m)
    lags = np.concatenate([np.arange(0, max_lag + 1), np.arange(-max_lag, 0)])
    vals = np.concatenate([c[: max_lag + 1], c[-max_lag:]])
    return int(lags[int(np.argmax(vals))])


def fit(y: np.ndarray, length: int, lag: int) -> np.ndarray:
    """a part's output put on its input's samples: shifted by lag, cut / zero-padded to length"""
    out = np.zeros((length, y.shape[1]), dtype=np.float32)
    # output sample t belongs at input sample t + lag
    src0 = max(0, -lag)
    dst0 = max(0, lag)
    k = max(0, min(len(y) - src0, length - dst0))
    out[dst0:dst0 + k] = y[src0:src0 + k]
    return out


def weights(p: dict, n_parts: int, ov: int) -> np.ndarray:
    """crossfade weight over the part's samples: linear ramps across [boundary - ov, boundary + ov]"""
    length = p["end"] - p["start"]
    w = np.ones(length, dtype=np.float32)
    if p["index"] > 0:
        r = min(2 * ov, length)
        w[:r] = (np.arange(r) + 0.5) / r
    if p["index"] < n_parts - 1:
        r = min(2 * ov, length)
        w[length - r:] = np.minimum(w[length - r:], 1 - (np.arange(r) + 0.5) / r)
    return w


def join(plan_file: Path, parts_root: Path, out: Path, tag: str, ref_stems: list[str], *, float_audio: bool = False) -> dict:
    """Join part outputs from parts_root/<i>/ using the cloud or local audio format."""
    plan = json.loads(plan_file.read_text())
    sr, frames, ov = plan["sr"], plan["frames"], plan["overlap"]
    parts = plan["parts"]
    n = len(parts)
    files = []
    for p in parts:
        d = parts_root / str(p["index"])
        by = {stem_of(f.name): f for f in sorted(d.iterdir()) if f.suffix.lower() in (".flac", ".wav") and stem_of(f.name)}
        if not by:
            raise RuntimeError(f"part {p['index']}: no stems in {d}")
        files.append(by)
    stems = sorted(set.intersection(*(set(f) for f in files)))
    refs = [s for s in ref_stems if s in stems]
    if not refs:
        raise RuntimeError(f"join: MVSEP gave none of the reference stems {ref_stems} (got {stems})")
    # per part: lag and gain of the reference against the part's own input
    checks = []
    for p, by in zip(parts, files):
        x, _ = sf.read(plan_file.parent / p["file"], dtype="float32", always_2d=True)
        r = sum(sf.read(by[s], dtype="float32", always_2d=True)[0] for s in refs)
        lag = best_lag(r.mean(axis=1), x.mean(axis=1))
        rr = fit(r, len(x), lag)
        g = float(np.sum(rr * x) / max(np.sum(rr * rr), 1e-12))
        checks.append({"index": p["index"], "lag": lag, "gain": g})
    med = float(np.median([c["gain"] for c in checks])) or 1.0
    for c in checks:
        c["gainRel"] = 1.0 if float_audio else round(c["gain"] / med, 4)
    out.mkdir(parents=True, exist_ok=True)
    channels = None
    written = []
    for s in stems:
        acc = None
        wsum = np.zeros(frames, dtype=np.float32)
        for p, by, c in zip(parts, files, checks):
            y, _ = sf.read(by[s], dtype="float32", always_2d=True)
            if acc is None:
                channels = y.shape[1]
                acc = np.zeros((frames, channels), dtype=np.float32)
            y = fit(y, p["end"] - p["start"], c["lag"]) * c["gainRel"]
            if y.shape[1] != channels:
                y = np.repeat(y.mean(axis=1, keepdims=True), channels, axis=1)
            w = weights(p, n, ov)
            acc[p["start"]:p["end"]] += y * w[:, None]
            wsum[p["start"]:p["end"]] += w
        acc /= np.maximum(wsum, 1e-6)[:, None]
        if float_audio:
            f = out / f"original._{tag}_mt_0_{s}.wav"
            sf.write(f, acc, sr, subtype="FLOAT")
        else:
            f = out / f"original._{tag}_mt_0_{s}.flac"
            sf.write(f, np.clip(acc, -1.0, 1.0), sr, subtype="PCM_16")
        written.append(f.name)
    for c in checks:
        c["gain"] = round(c["gain"], 4)
    return {"stems": stems, "files": written, "parts": n, "checks": checks, "maxLag": max(abs(c["lag"]) for c in checks)}
