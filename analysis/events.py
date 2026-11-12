"""Onset events per stem + beats/downbeats -> songs/<id>/features/events.json.

Onsets: spectral flux (librosa onset_strength, log-mel, positive differences),
normalised by its 99th percentile, then peak-picked against a local moving
average (+delta) with a minimum inter-onset interval. Event time = flux peak
frame centre. For drums, `low` / `high` / `snare` / `toms` are DrumSep piece
flux at the peak (kick vs hh+ride+crash, see config eventFields), each
normalised by its p99.

Beats: beat_this if installed, else librosa.beat.beat_track (no downbeats).

Strums (a stem with `strings`, the deep layer's guitar): every onset gets `dir`, 1 = down stroke (low
string to high, nearer a beat) or -1 = up stroke (nearer an off-beat, halfway between two beats).

Usage: uv run python events.py stop-this-flame
"""

import argparse
import json

import librosa
import numpy as np
import soundfile as sf

from common import EPS, fit_length, load_config, load_stem, song_dir, to_db


def band_flux(S_db: np.ndarray, freqs: np.ndarray, lo: float, hi: float) -> np.ndarray:
    band = S_db[(freqs >= lo) & (freqs < hi)]
    d = np.maximum(0.0, np.diff(band, axis=1, prepend=band[:, :1]))
    return d.mean(axis=0)


def p99_norm(x: np.ndarray) -> tuple[np.ndarray, float]:
    ref = float(np.percentile(x, 99)) + EPS
    return x / ref, ref


def stem_onsets(song_id, y, sr, hop, n_fft, frames, stem, level_db, gate_db):
    cfg = stem["onset"]
    flux = fit_length(librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop, n_fft=n_fft), frames)
    flux, ref = p99_norm(flux)
    wait = max(1, int(round(cfg["minIntervalMs"] / 1000 * sr / hop)))
    peaks = librosa.util.peak_pick(flux, pre_max=3, post_max=3, pre_avg=10, post_avg=10,
                                   delta=cfg["delta"], wait=wait)
    peaks = [p for p in peaks if level_db[p] > gate_db]

    bands = None
    if "eventFields" in stem:
        # per-field flux from DrumSep pieces: field = max over its pieces of (piece flux / p99)
        piece_flux = {}
        for piece, src in stem["pieces"].items():
            yp, _ = load_stem(song_id, {"source": src})
            f = fit_length(librosa.onset.onset_strength(y=yp, sr=sr, hop_length=hop, n_fft=n_fft), frames)
            piece_flux[piece] = p99_norm(f)[0]
        bands = {field: np.max([piece_flux[p] for p in pieces], axis=0)
                 for field, pieces in stem["eventFields"].items()}
    elif "drumBandsHz" in stem:
        S_db = librosa.power_to_db(np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop)) ** 2, ref=1.0)
        S_db = fit_length(S_db, frames)
        freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)
        bands = {k: p99_norm(band_flux(S_db, freqs, *v))[0] for k, v in stem["drumBandsHz"].items()}

    events = []
    for p in peaks:
        e = {"t": round(p * hop / sr, 4), "strength": round(float(min(flux[p], 2.0)), 3)}
        if bands:
            win = slice(max(0, p - 1), p + 2)
            for k, b in bands.items():
                e[k] = round(float(min(b[win].max(), 2.0)), 3)
        events.append(e)
    params = {"method": "librosa onset_strength (log-mel flux) / p99, peak_pick",
              "fluxP99": ref, "delta": cfg["delta"], "minIntervalMs": cfg["minIntervalMs"],
              "peakPick": {"pre_max": 3, "post_max": 3, "pre_avg": 10, "post_avg": 10, "wait": wait}}
    if "eventFields" in stem:
        params["eventFields"] = {"from": "DrumSep piece onset_strength / p99, max over pieces, +-1 frame",
                                 "pieces": stem["pieces"], "fields": stem["eventFields"]}
    elif bands:
        params["drumBandsHz"] = stem["drumBandsHz"]
    return events, params


def beats(song_id: str):
    path = song_dir(song_id) / "original.flac"
    try:
        from beat_this.inference import Audio2Beats
        y, sr = sf.read(path, dtype="float32", always_2d=True)
        a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
        b, db = a2b(y.mean(axis=1), sr)
        return {"source": "beat_this final0", "beats": np.round(b, 4).tolist(), "downbeats": np.round(db, 4).tolist()}
    except ImportError:
        y, sr = librosa.load(path, sr=22050, mono=True)
        tempo, frames = librosa.beat.beat_track(y=y, sr=sr, hop_length=256)
        t = librosa.frames_to_time(frames, sr=sr, hop_length=256)
        return {"source": "librosa.beat.beat_track (fallback; beat_this not installed)",
                "tempo": float(np.atleast_1d(tempo)[0]), "beats": np.round(t, 4).tolist(), "downbeats": []}


def strum_dirs(times, beat_times) -> list[int]:
    """1 (down) for an onset nearer a beat than an off-beat, else -1 (up). Off-beats: midpoints of
    neighbouring beats. Without beats everything is a down stroke."""
    b = np.asarray(beat_times, dtype=float)
    if len(b) < 2:
        return [1] * len(times)
    off = (b[:-1] + b[1:]) / 2
    out = []
    for t in times:
        db = np.min(np.abs(b - t))
        do = np.min(np.abs(off - t))
        out.append(1 if db <= do else -1)
    return out


def main(song_id: str) -> None:
    conf = load_config(song_id)
    a = conf["analysis"]
    hop, n_fft, gate_db = a["hop"], a["nFft"], a["gateDb"]
    manifest = json.loads((song_dir(song_id) / "features" / "manifest.json").read_text())
    frames = manifest["frames"]
    raw = np.fromfile(song_dir(song_id) / "features" / "features.f32", dtype="<f4").reshape(-1, frames)

    out = {"song": song_id, "onsets": {}, "onsetParams": {}}
    for stem in conf["stems"]:
        sid = stem["id"]
        y, sr = load_stem(song_id, stem)
        db_idx = next(c["index"] for c in manifest["channels"] if c["stem"] == sid and c["name"] == "db")
        ev, params = stem_onsets(song_id, y, sr, hop, n_fft, frames, stem, raw[db_idx], gate_db)
        out["onsets"][sid] = ev
        out["onsetParams"][sid] = params
        print(f"[{sid}] {len(ev)} onsets")
        # each sub-stem (e.g. drum piece) gets its own onset list: onsets["drums/kick"], ...
        piece_onset = stem.get("pieceOnset", {})
        for piece, src in stem.get("pieces", {}).items():
            piece_cfg = {"onset": piece_onset.get(piece, piece_onset.get("default", {"delta": 0.1, "minIntervalMs": 50}))}
            yp, _ = load_stem(song_id, {"source": src})
            pdb = to_db(fit_length(librosa.feature.rms(y=yp, frame_length=n_fft, hop_length=hop)[0], frames))
            pev, pparams = stem_onsets(song_id, yp, sr, hop, n_fft, frames, piece_cfg, pdb, gate_db)
            out["onsets"][f"{sid}/{piece}"] = pev
            out["onsetParams"][f"{sid}/{piece}"] = {**pparams, "source": src}
            print(f"[{sid}/{piece}] {len(pev)} onsets")
    out["beats"] = beats(song_id)
    print(f"beats: {len(out['beats']['beats'])} ({out['beats']['source']})")
    for stem in conf["stems"]:
        if "strings" in stem:
            ev = out["onsets"][stem["id"]]
            for e, d in zip(ev, strum_dirs([e["t"] for e in ev], out["beats"]["beats"])):
                e["dir"] = d
            out["onsetParams"][stem["id"]]["strum"] = "dir 1 = down (nearer a beat), -1 = up (nearer an off-beat)"
    (song_dir(song_id) / "features" / "events.json").write_text(json.dumps(out))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
