"""Shared helpers: paths, config, stem loading, dB mapping, one-pole smoothing."""

import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
EPS = 1e-10
# the desktop app's deep layer runs this pipeline on a temporary folder: songs and configs can live
# elsewhere (unset: the project's songs/ and config/). Read when used, so one process can work on several.


def song_dir(song_id: str) -> Path:
    return Path(os.environ.get("SOUNDSCAPE_SONGS_DIR", ROOT / "songs")) / song_id


def config_path(song_id: str) -> Path:
    return Path(os.environ.get("SOUNDSCAPE_CONFIG_DIR", ROOT / "config")) / f"{song_id}.json"


def load_config(song_id: str) -> dict:
    return json.loads(config_path(song_id).read_text())


def stem_sources(stem: dict) -> list[str]:
    src = stem["source"]
    return [src] if isinstance(src, str) else list(src)


REMAINDER = "@remainder"


def load_stem(song_id: str, stem: dict, mono: bool = True) -> tuple[np.ndarray, int]:
    """Sum the separated files listed in stem['source'] (paths under stems/, or
    final/..., no extension); returns (samples, sr). source "@remainder" = original mix minus
    every other configured stem, so all stems together reproduce the mix."""
    if stem["source"] == REMAINDER:
        mix, sr = sf.read(song_dir(song_id) / "original.flac", dtype="float32", always_2d=True)
        for other in load_config(song_id)["stems"]:
            if other["source"] != REMAINDER:
                mix = mix - load_stem(song_id, other, mono=False)[0][: len(mix)]
        return (mix.mean(axis=1) if mono else mix), sr
    total, sr = None, None
    for name in stem_sources(stem):
        rel = f"{name}.wav" if name.startswith("final/") else f"stems/{name}.wav"
        y, sr = sf.read(song_dir(song_id) / rel, dtype="float32", always_2d=True)
        total = y if total is None else total + y
    return (total.mean(axis=1) if mono else total), sr


def to_db(x: np.ndarray) -> np.ndarray:
    """Amplitude -> dB (course 7.4): 20*log10(max(x, eps))."""
    return 20.0 * np.log10(np.maximum(x, EPS))


def power_to_db(p: np.ndarray) -> np.ndarray:
    return 10.0 * np.log10(np.maximum(p, EPS))


def db_map(db: np.ndarray, floor: float, ceil: float) -> np.ndarray:
    """Linear map [floor, ceil] dB -> [0, 1], clipped."""
    return np.clip((db - floor) / (ceil - floor), 0.0, 1.0)


def auto_db_range(db: np.ndarray, gate_db: float, span_max: float = 48.0) -> tuple[float, float]:
    """ceil = 98th percentile of active frames; floor = 10th percentile, at most span_max below ceil."""
    active = db[db > gate_db]
    if active.size == 0:
        return gate_db, gate_db + span_max
    ceil = float(np.percentile(active, 98))
    floor = max(float(np.percentile(active, 10)), ceil - span_max)
    return round(floor, 2), round(ceil, 2)


def one_pole(u: np.ndarray, dt: float, tau_attack: float, tau_release: float) -> np.ndarray:
    """First-order recursive smoother (course 9.6): y[m] = a*y[m-1] + (1-a)*u[m],
    a = exp(-dt/tau), with separate tau for rising (attack) and falling (release) input."""
    a_up = np.exp(-dt / tau_attack)
    a_dn = np.exp(-dt / tau_release)
    y = np.empty_like(u)
    prev = u[0]
    for m, x in enumerate(u):
        a = a_up if x > prev else a_dn
        prev = a * prev + (1.0 - a) * x
        y[m] = prev
    return y


def zero_phase_one_pole(u: np.ndarray, dt: float, tau: float) -> np.ndarray:
    """Forward-backward one-pole along axis 0 (offline, no lag)."""
    a = np.exp(-dt / tau)
    y = np.array(u, dtype=np.float64)
    for rng in (range(1, len(y)), range(len(y) - 2, -1, -1)):
        step = -1 if rng.step == 1 else 1
        for m in rng:
            y[m] = a * y[m + step] + (1.0 - a) * y[m]
    return y


def fit_length(x: np.ndarray, n: int) -> np.ndarray:
    """Trim or edge-pad axis -1 to length n."""
    if x.shape[-1] >= n:
        return x[..., :n]
    pad = [(0, 0)] * (x.ndim - 1) + [(0, n - x.shape[-1])]
    return np.pad(x, pad, mode="edge")
