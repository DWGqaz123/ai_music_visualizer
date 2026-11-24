"""Features and audio for the wind / strings visual prototype (web/wind-lab.html). Local only:
everything is written to web/public/songs/_windlab/ (git-ignored).
Run with analysis/.venv/bin/python from the repository root."""
import json, subprocess
from pathlib import Path
import librosa, numpy as np

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "web/public/songs/_windlab"
S = ROOT / "songs"
SR, HOP = 22050, 256
CW = S / "careless-whisper/diagnostics/mega53-eval"
JT = S / "just-the-two-of-us/diagnostics/mega53-eval"
LN = S / "love-never-felt-so-good"
CLIPS = {
    "sax-careless": dict(start=0, dur=45, mix=CW / "netEase-original.flac", sax=CW / "local-v1-float-carved-saxophone.wav",
                         bass=CW / "sw-float/original._sw_mt_0_bass.wav", vocals=CW / "sw-float/original._sw_mt_0_vocals.wav"),
    "sax-two-of-us": dict(start=None, dur=45, mix=JT / "netEase-original.flac", sax=JT / "local-v1-float-carved-saxophone.wav",
                          bass=JT / "sw-float/original._sw_mt_0_bass.wav", vocals=JT / "sw-float/original._sw_mt_0_vocals.wav"),
    "orch-love-never": dict(start=None, dur=45, mix=LN / "original.flac", brass=LN / "final/brass.wav", strings=LN / "final/strings.wav",
                            bass=LN / "final/bass.wav", vocals=LN / "final/vocals.wav"),
}

def env(x, att, rel):
    dt, y, s = HOP / SR, np.zeros_like(x), 0.0
    for i, v in enumerate(x):
        s += (v - s) * (1 - np.exp(-dt / (att if v > s else rel)))
        y[i] = s
    return y

def level(y, peak):
    db = 20 * np.log10(librosa.feature.rms(y=y, hop_length=HOP)[0] / peak + 1e-6)
    return np.clip((db + 35) / 35, 0, 1)

r = lambda a: np.round(np.asarray(a, float), 3).tolist()

for name, c in CLIPS.items():
    dur = c["dur"]
    if c["start"] is None:  # the window where the featured stems sound most
        f = c.get("sax") or c["brass"]
        y, _ = librosa.load(f, sr=SR)
        e = np.convolve(librosa.feature.rms(y=y, hop_length=HOP)[0], np.ones(int(dur * SR / HOP)), "valid")
        c["start"] = round(float(np.argmax(e) * HOP / SR), 2)
    st, out = c["start"], {"fps": SR / HOP, "start": c["start"], "dur": dur}
    for k in ("sax", "brass", "strings", "bass", "vocals"):
        if k not in c:
            continue
        y, _ = librosa.load(c[k], sr=SR, offset=st, duration=dur)
        peak = np.percentile(librosa.feature.rms(y=y, hop_length=HOP)[0], 99) + 1e-9
        o = {"level": level(y, peak)}
        o["level"] = env(o["level"], .012, .12)
        if k == "sax":
            f0, _, prob = librosa.pyin(y, fmin=100, fmax=1100, sr=SR, hop_length=HOP, frame_length=2048)
            m = librosa.hz_to_midi(f0); ok = np.isfinite(m)
            loud = ok & (o["level"][:len(m)] > .25) & (prob > .3)
            mid = float(np.median(m[loud]))
            ok &= np.abs(m - mid) < 17  # drop sub-harmonic outliers
            o["pitch"] = np.interp(np.arange(len(m)), np.where(ok)[0], m[ok]); o["conf"] = np.where(ok, prob, 0)
            o["voiced"] = ok * 1.0
            cent = librosa.feature.spectral_centroid(y=y, sr=SR, hop_length=HOP)[0]
            o["bright"] = env(np.clip((np.log2(cent + 1) - 9) / 3, 0, 1) * (o["level"] > .05), .03, .1)
            out["saxMedian"] = mid; print(name, "voiced", ok.mean(), "median", mid, "range", np.percentile(m[loud], [2, 98]))
        if k in ("brass", "strings"):
            C = np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.midi_to_hz(40), n_bins=60)) ** 2
            ch = np.stack([C[p::12].sum(0) for p in range(12)]); ch = np.roll(ch, 40 % 12, 0)
            ch = np.array([env(x, .02, .1) for x in ch]); ch /= ch.max(0) + 1e-12
            o["chroma"] = [r(x) for x in (ch ** 1.5) * (o["level"] > .02)]
            bands = np.stack([C[a:a + 12].sum(0) for a in (8, 20, 32, 44)])
            bd = 10 * np.log10(bands + 1e-12); bd -= np.percentile(bd.max(0), 98)
            o["bands"] = [r(env(x, .08, .35)) for x in np.clip((bd + 30) / 30, 0, 1) * (o["level"] > .02)]
            on = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
            fr = librosa.onset.onset_detect(onset_envelope=on, sr=SR, hop_length=HOP, delta=.12)
            q = np.percentile(on[fr], 90) if len(fr) else 1
            o["onsets"] = [[round(float(i * HOP / SR), 3), round(float(min(1.2, on[i] / q)), 2)] for i in fr if o["level"][min(i + 4, len(o["level"]) - 1)] > .1]
        if k == "bass":
            C = np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.midi_to_hz(28), n_bins=24)) ** 2
            d = 10 * np.log10(C + 1e-12); d -= np.percentile(d.max(0), 98)
            o["spec"] = [r(env(x, .01, .15)) for x in np.clip((d + 35) / 35, 0, 1)]
        out[k] = {a: (v if isinstance(v, list) else r(v)) for a, v in o.items()}
    (OUT / f"{name}.json").write_text(json.dumps(out))
    for tag in ("mix", "sax", "brass", "strings"):
        if tag in c:
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(st), "-t", str(dur), "-i", str(c[tag]), "-vn", "-c:a", "aac", "-b:a", "160k", str(OUT / f"{name}-{tag}.m4a")], check=True)
    print(name, "start", st)
