"""Per-stem control features -> songs/<id>/features/{features.f32, manifest.json}.

Frame convention: frame m is centred at t = m * hop / sr (librosa center=True).
features.f32 is channel-major Float32: channel c occupies floats
[c*frames, (c+1)*frames). manifest.json lists every channel and every parameter.

Usage: uv run python features.py stop-this-flame
"""

import argparse
import json
from datetime import datetime, timezone

import librosa
import numpy as np

from common import (EPS, auto_db_range, db_map, fit_length, load_config, load_stem,
                    one_pole, power_to_db, song_dir, to_db, zero_phase_one_pole)
from format_version import ANALYSIS_SCHEMA_VERSION

FIFTHS = np.array([(7 * p) % 12 for p in range(12)])  # pitch class -> position on circle of fifths
VOCAL_BANDS_HZ = [150, 300, 600, 1200, 2400, 4800, 9600]  # 6 log-spaced bands for the AS contour


class Channels:
    def __init__(self, frames: int):
        self.frames = frames
        self.data: list[np.ndarray] = []
        self.meta: list[dict] = []

    def add(self, stem: str, name: str, values: np.ndarray, **info) -> None:
        values = np.asarray(values, dtype=np.float32)
        assert values.shape == (self.frames,), (stem, name, values.shape)
        assert np.all(np.isfinite(values)), (stem, name)
        self.meta.append({"stem": stem, "name": name, "index": len(self.data),
                          "min": float(values.min()), "max": float(values.max()), **info})
        self.data.append(values)


def level_features(ch, sid, y, sr, hop, n_fft, gate_db, cfg, resolved):
    """RMS -> dB -> [0,1] (auto dB range) with fast / slow one-pole envelopes."""
    dt = hop / sr
    rms = fit_length(librosa.feature.rms(y=y, frame_length=n_fft, hop_length=hop)[0], ch.frames)
    db = to_db(rms)
    floor, ceil = auto_db_range(db, gate_db)
    resolved["dbRange"] = [floor, ceil]
    level = db_map(db, floor, ceil)
    level[db < gate_db] = 0.0
    ch.add(sid, "db", db, unit="dB")
    ch.add(sid, "level", level, unit="0-1", dbRange=[floor, ceil], gateDb=gate_db)
    for kind in ("fast", "slow"):
        e = cfg["env"][kind]
        ch.add(sid, f"env_{kind}", one_pole(level, dt, e["attack"], e["release"]),
               unit="0-1", tauAttack=e["attack"], tauRelease=e["release"])
    return level


def power_spectrogram(y, sr, hop, n_fft, frames):
    S = fit_length(np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop, window="hann")) ** 2, frames)
    return S, librosa.fft_frequencies(sr=sr, n_fft=n_fft)


def pitch_features(ch, sid, y, sr, cfg):
    """pYIN f0 at sr/2 with hop/2 so frame times match the main grid."""
    y2 = librosa.resample(y, orig_sr=sr, target_sr=sr // 2)
    f0, voiced, prob = librosa.pyin(y2, fmin=cfg["fmin"], fmax=cfg["fmax"], sr=sr // 2,
                                    frame_length=2048, hop_length=256)
    f0 = fit_length(f0, ch.frames)
    prob = fit_length(np.nan_to_num(prob), ch.frames)
    midi = librosa.hz_to_midi(np.where(np.isnan(f0), np.nan, f0))
    # hold last voiced pitch so the visual doesn't snap to zero between notes
    held = np.empty(ch.frames)
    last = float(np.nanmedian(midi)) if np.isfinite(midi).any() else 48.0
    for m in range(ch.frames):
        if np.isfinite(midi[m]):
            last = midi[m]
        held[m] = last
    ch.add(sid, "pitch_midi", held, unit="MIDI (held)", fminHz=cfg["fmin"], fmaxHz=cfg["fmax"])
    ch.add(sid, "pitch_conf", prob, unit="0-1 (pyin voiced prob)")


def wind_features(ch, sid, y, sr, hop, cfg, level, resolved):
    """The horn of a solo wind stem (saxophone).
    wind_pitch   pYIN f0 in MIDI, frames far from the solo's median (sub-harmonics, leakage) dropped, straight
                 lines over the gaps, so a step is a short slope and a rest never falls to zero
    wind_bright  spectral centroid on a log axis (brightHz -> 0..1) while it sounds, fast one-pole envelope
    manifest: `wind.median`, the pitch its height is measured from (frames that sound clearly)"""
    y2 = librosa.resample(y, orig_sr=sr, target_sr=sr // 2)
    f0, _, prob = librosa.pyin(y2, fmin=cfg["fmin"], fmax=cfg["fmax"], sr=sr // 2, frame_length=2048, hop_length=hop // 2)
    f0 = fit_length(np.nan_to_num(f0), ch.frames)
    prob = fit_length(np.nan_to_num(prob), ch.frames)
    ok = (f0 > 0) & (level > 0)
    midi = librosa.hz_to_midi(np.maximum(f0, 1.0))
    clear = ok & (level > cfg["clearLevel"]) & (prob > cfg["clearProb"])
    sure = clear if clear.any() else ok
    median = float(np.median(midi[sure])) if sure.any() else 60.0
    ok &= np.abs(midi - median) <= cfg["rangeSemis"]
    pitch = np.interp(np.arange(ch.frames), np.where(ok)[0], midi[ok]) if ok.any() else np.full(ch.frames, median)
    ch.add(sid, "wind_pitch", pitch, unit="MIDI (gaps interpolated)", fminHz=cfg["fmin"], fmaxHz=cfg["fmax"])
    lo, hi = np.log2(cfg["brightHz"])
    cent = fit_length(librosa.feature.spectral_centroid(y=y, sr=sr, n_fft=2048, hop_length=hop)[0], ch.frames)
    bright = np.clip((np.log2(np.maximum(cent, 1.0)) - lo) / (hi - lo), 0, 1) * (level > 0)
    e = cfg["env"]
    ch.add(sid, "wind_bright", one_pole(bright, hop / sr, e["attack"], e["release"]), unit="0-1", brightHz=cfg["brightHz"])
    resolved["wind"] = {**cfg, "median": round(median, 2)}


def vocal_as_bands(ch, sid, S, freqs, gate_db):
    """Six log-spaced band levels -> AS contour amplitudes a_k."""
    for k, (lo, hi) in enumerate(zip(VOCAL_BANDS_HZ[:-1], VOCAL_BANDS_HZ[1:]), start=1):
        bdb = power_to_db(S[(freqs >= lo) & (freqs < hi)].sum(axis=0))
        bfloor, bceil = auto_db_range(bdb, gate_db)
        ch.add(sid, f"as_a{k}", db_map(bdb, bfloor, bceil), unit="0-1", bandHz=[lo, hi], dbRange=[bfloor, bceil])


def piano_chroma(ch, sid, y, sr, hop, cfg, level, resolved):
    """CQT -> per-register chroma -> circle-of-fifths DFT k=1 (tonal direction)."""
    dt = hop / sr
    C = np.abs(librosa.cqt(y, sr=sr, hop_length=hop, fmin=librosa.midi_to_hz(21),
                           n_bins=88, bins_per_octave=12)) ** 2
    C = fit_length(C, ch.frames)
    midi = np.arange(21, 109)
    regs = cfg["registersMidi"]
    tau = cfg["smoothSec"]
    resolved["chroma"] = {"registersMidi": regs, "smoothSec": tau, "smoothing": "forward-backward one-pole",
                          "dft": "T = sum_p c_p exp(i*2*pi*fifths(p)/12), fifths(p) = 7p mod 12"}
    phase = np.exp(1j * 2 * np.pi * FIFTHS / 12)
    names = ["all"] + [f"r{i}" for i in range(len(regs) - 1)]
    bounds = [(regs[0], regs[-1])] + list(zip(regs[:-1], regs[1:]))
    for name, (lo, hi) in zip(names, bounds):
        sel = (midi >= lo) & (midi < hi)
        chroma = np.zeros((12, ch.frames))
        for i in np.where(sel)[0]:
            chroma[midi[i] % 12] += C[i]
        energy = chroma.sum(axis=0)
        chroma = chroma / (energy + EPS)  # L1 per frame
        chroma = zero_phase_one_pole(chroma.T, dt, tau).T
        T = (chroma * phase[:, None]).sum(axis=0)
        mag = np.abs(T) * level  # quiet piano -> no tonal direction
        ch.add(sid, f"tonal_{name}_re", T.real, unit="DFT k=1 real", midi=[lo, hi])
        ch.add(sid, f"tonal_{name}_im", T.imag, unit="DFT k=1 imag", midi=[lo, hi])
        ch.add(sid, f"tonal_{name}_mag", mag, unit="0-1 (|T| x level)", midi=[lo, hi])
        edb = power_to_db(energy)
        ef, ec = auto_db_range(edb, -80)
        ch.add(sid, f"register_{name}", db_map(edb, ef, ec), unit="0-1", midi=[lo, hi], dbRange=[ef, ec])
        if name == "all":
            for p in range(12):
                ch.add(sid, f"chroma_{p}", chroma[p], unit="0-1 (L1, smoothed)",
                       pitchClass=librosa.midi_to_note(60 + p, octave=False), fifthsPos=int(FIFTHS[p]))
        elif cfg.get("rings"):
            # the piano rings without a transcription (deep layer: guitar / other / untranscribed piano
            # behind the piano role): pitch classes per register, lightly smoothed, times the register's
            # energy so quiet passages stay dark (linear power, normalised by the app)
            raw = np.zeros((12, ch.frames))
            for i in np.where(sel)[0]:
                raw[midi[i] % 12] += C[i]
            raw = zero_phase_one_pole(raw.T, dt, cfg.get("ringsSmoothSec", 0.05)).T
            for p in range(12):
                ch.add(sid, f"ring_{name}_{p}", raw[p], unit="linear power (CQT)", midi=[lo, hi])


def guitar_strings(ch, sid, y, sr, hop, cfg, env, gate_db, S, freqs, level, resolved):
    """String ring (deep layer, a guitar stem): one string per register, low to high.
    str_<i>          the register's CQT energy in dB, one dB range shared by the six strings (a register
                     the guitar never reaches stays dark), mapped to 0..1, fast one-pole envelope
    str_r<i>_<p>     pitch classes of the register: CQT bins folded to 12, lightly smoothed (as the piano
                     rings' ring_r*), L1 per frame (0..1, sums to 1 where the register sounds)
    distortion       spectral flatness 80 Hz - 8 kHz in dB (each bin floored flatFloorDb below the frame's
                     peak, so empty bins do not decide it), 0.1 s smoothing, flatDbRange -> 0..1 (clean,
                     tonal 0 .. distorted, noise-like 1); held while the guitar is silent. Measured
                     (floor 50 dB): SW guitar of Stop This Flame -29 dB, piano -25, vocals -20, drums -12"""
    dt = hop / sr
    regs = cfg["registersMidi"]
    lo, hi = regs[0], regs[-1]
    C = np.abs(librosa.cqt(y, sr=sr, hop_length=hop, fmin=librosa.midi_to_hz(lo), n_bins=hi - lo,
                           bins_per_octave=12)) ** 2
    C = fit_length(C, ch.frames)
    midi = np.arange(lo, hi)
    n = len(regs) - 1
    energy = np.stack([C[(midi >= a) & (midi < b)].sum(axis=0) for a, b in zip(regs[:-1], regs[1:])])
    edb = power_to_db(energy)
    floor, ceil = auto_db_range(edb.ravel(), -80, span_max=40)
    e = env["fast"]
    tau = cfg["smoothSec"]
    for i, (a, b) in enumerate(zip(regs[:-1], regs[1:])):
        lv = db_map(edb[i], floor, ceil) * (level > 0)
        ch.add(sid, f"str_{i}", one_pole(lv, dt, e["attack"], e["release"]), unit="0-1", midi=[a, b],
               dbRange=[floor, ceil], tauAttack=e["attack"], tauRelease=e["release"])
        sel = (midi >= a) & (midi < b)
        raw = np.zeros((12, ch.frames))
        for k in np.where(sel)[0]:
            raw[midi[k] % 12] += C[k]
        raw = zero_phase_one_pole(raw.T, dt, tau).T
        raw = raw / (raw.sum(axis=0) + EPS)
        for pc in range(12):
            ch.add(sid, f"str_r{i}_{pc}", raw[pc], unit="0-1 (L1)", midi=[a, b], pitchClass=pc)

    band = (freqs >= 80) & (freqs < 8000)
    P = S[band] + 1e-12
    P = np.maximum(P, P.max(axis=0) * 10 ** (-cfg["flatFloorDb"] / 10))
    flat = np.exp(np.mean(np.log(P), axis=0)) / np.mean(P, axis=0)  # geometric / arithmetic mean
    fdb = power_to_db(flat)
    active = level > 0
    held = fdb.copy()
    last = float(np.median(fdb[active])) if active.any() else cfg["flatDbRange"][0]
    for m in range(ch.frames):
        if active[m]:
            last = fdb[m]
        held[m] = last
    ts = cfg["timbreSmoothSec"]
    held = zero_phase_one_pole(held, dt, ts)
    ch.add(sid, "distortion", db_map(held, *cfg["flatDbRange"]), unit="0-1", flatDbRange=cfg["flatDbRange"])
    resolved["strings"] = {**cfg, "dbRange": [floor, ceil], "strings": n,
                           "flatness": "exp(mean log P) / mean P over 80 Hz - 8 kHz (STFT power)"}


def midi_piano(ch, sid, song_id, sr, hop, chroma_cfg, cfg, resolved):
    """Same chroma / fifths-DFT / register pipeline as piano_chroma, but on the
    transcribed notes (piano roll) instead of the CQT: immune to bleed from other
    instruments. Channels are prefixed midi_."""
    from transcription import load_notes, piano_roll, write_notes

    dt = hop / sr
    notes, pedal = load_notes(song_id, cfg)
    write_notes(song_id, notes, pedal, cfg)
    roll = piano_roll(notes, pedal, ch.frames, sr / hop, cfg["decaySec"])
    midi = np.arange(21, 109)
    regs = chroma_cfg["registersMidi"]
    tau = chroma_cfg["smoothSec"]
    phase = np.exp(1j * 2 * np.pi * FIFTHS / 12)
    resolved["transcription"] = {**cfg, "notes": len(notes), "pedalEvents": len(pedal),
                                 "roll": "vel/127 * exp(-(t-start)/decay) while held (note or pedal) + 80 ms release"}
    names = ["all"] + [f"r{i}" for i in range(len(regs) - 1)]
    bounds = [(regs[0], regs[-1])] + list(zip(regs[:-1], regs[1:]))
    for name, (lo, hi) in zip(names, bounds):
        sel = (midi >= lo) & (midi < hi)
        chroma = np.zeros((12, ch.frames))
        for i in np.where(sel)[0]:
            chroma[midi[i] % 12] += roll[i]
        energy = chroma.sum(axis=0)
        active = np.clip(energy / (np.percentile(energy[energy > 0], 95) + EPS), 0, 1) if (energy > 0).any() else energy
        chroma = zero_phase_one_pole((chroma / (energy + EPS)).T, dt, tau).T
        T = (chroma * phase[:, None]).sum(axis=0)
        pre = "midi_tonal" if name == "all" else f"midi_tonal_{name}"
        ch.add(sid, f"{pre}_re", T.real, unit="DFT k=1 real", midi=[lo, hi])
        ch.add(sid, f"{pre}_im", T.imag, unit="DFT k=1 imag", midi=[lo, hi])
        ch.add(sid, f"{pre}_mag", np.abs(T) * active, unit="0-1 (|T| x activity)", midi=[lo, hi])
        ch.add(sid, f"midi_register_{name}", active, unit="0-1 (roll energy / p95)", midi=[lo, hi])


def bass_spectrum(ch, sid, y, sr, hop, cfg, gate_db, resolved):
    """Log-frequency spectrum for the spectrum mountain: CQT semitone bins from
    midiLo, summed into `bands` groups of `bandSemis` semitones. One shared dB range
    over all bands (so the spectral shape survives), then a one-pole envelope."""
    dt = hop / sr
    n_bins = cfg["bands"] * cfg["bandSemis"]
    C = np.abs(librosa.cqt(y, sr=sr, hop_length=hop, fmin=librosa.midi_to_hz(cfg["midiLo"]),
                           n_bins=n_bins, bins_per_octave=12)) ** 2
    C = fit_length(C, ch.frames)
    P = C.reshape(cfg["bands"], cfg["bandSemis"], -1).sum(axis=1)
    db = power_to_db(P)
    floor, ceil = auto_db_range(db.ravel(), gate_db, span_max=cfg["spanDb"])
    e = cfg["env"]
    resolved["spectrum"] = {**cfg, "dbRange": [floor, ceil], "transform": "CQT power, shared dB range, one-pole"}
    for k in range(cfg["bands"]):
        lo = cfg["midiLo"] + k * cfg["bandSemis"]
        ch.add(sid, f"spec_{k}", one_pole(db_map(db[k], floor, ceil), dt, e["attack"], e["release"]),
               unit="0-1", midi=[lo, lo + cfg["bandSemis"]], dbRange=[floor, ceil])


def duet_reference(ch, stems=("vocals", "vocals2")) -> dict:
    """two singers (a duet in the deep layer): each one's median pitch (voiced frames: pitch confidence over
    0.5 while heard) and their mean, the common reference the two vocal rings' heights are measured from,
    so a sung interval shows as the difference of their heights"""
    get = lambda sid, name: next(d for d, m in zip(ch.data, ch.meta) if m["stem"] == sid and m["name"] == name)
    medians = {}
    for sid in stems:
        voiced = (get(sid, "pitch_conf") > 0.5) & (get(sid, "level") > 0)
        pitch = get(sid, "pitch_midi")
        medians[sid] = round(float(np.median(pitch[voiced] if voiced.any() else pitch)), 2)
    return {"medians": medians, "refPitch": round(float(np.mean(list(medians.values()))), 2)}


def main(song_id: str) -> None:
    conf = load_config(song_id)
    a = conf["analysis"]
    hop, n_fft, gate_db = a["hop"], a["nFft"], a["gateDb"]
    out = song_dir(song_id) / "features"
    out.mkdir(exist_ok=True)

    ch = None
    stems_meta = {}
    for stem in conf["stems"]:
        sid = stem["id"]
        y, sr = load_stem(song_id, {"source": stem.get("featureSource", stem["source"])})
        if ch is None:
            ch = Channels(1 + len(y) // hop)
            duration = len(y) / sr
        resolved = {"source": stem["source"]}
        print(f"[{sid}] level")
        level = level_features(ch, sid, y, sr, hop, n_fft, gate_db, stem, resolved)
        S, freqs = power_spectrogram(y, sr, hop, n_fft, ch.frames) if stem["role"] == "ribbon" or "strings" in stem else (None, None)
        if "pitch" in stem:
            print(f"[{sid}] pyin")
            pitch_features(ch, sid, y, sr, stem["pitch"])
            resolved["pitch"] = stem["pitch"]
        if "wind" in stem:
            print(f"[{sid}] wind")
            wind_features(ch, sid, y, sr, hop, stem["wind"], level, resolved)
        if stem["role"] == "ribbon":
            vocal_as_bands(ch, sid, S, freqs, gate_db)
        if "chroma" in stem:
            print(f"[{sid}] cqt chroma")
            piano_chroma(ch, sid, y, sr, hop, stem["chroma"], level, resolved)
        if "strings" in stem:
            print(f"[{sid}] strings")
            guitar_strings(ch, sid, y, sr, hop, stem["strings"], stem["env"], gate_db, S, freqs, level, resolved)
        if "transcription" in stem:
            print(f"[{sid}] transcription")
            midi_piano(ch, sid, song_id, sr, hop, stem["chroma"], stem["transcription"], resolved)
        if "spectrum" in stem:
            print(f"[{sid}] spectrum")
            bass_spectrum(ch, sid, y, sr, hop, stem["spectrum"], gate_db, resolved)
        stems_meta[sid] = resolved

    duet = duet_reference(ch) if "vocals2" in stems_meta else None
    np.stack(ch.data).astype("<f4").tofile(out / "features.f32")
    manifest = {
        "schemaVersion": ANALYSIS_SCHEMA_VERSION,
        "song": song_id,
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sampleRate": sr,
        "hop": hop,
        "nFft": n_fft,
        "window": "hann",
        "frameTime": "t = m * hop / sampleRate (frame centre)",
        "frames": ch.frames,
        "duration": duration,
        "gateDb": gate_db,
        "layout": "channel-major float32 little-endian",
        "librosa": librosa.__version__,
        "stems": stems_meta,
        **({"duet": duet} if duet else {}),
        "channels": ch.meta,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"wrote {len(ch.data)} channels x {ch.frames} frames")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    main(p.parse_args().song_id)
