"""Experiment: MVSep Mega 53-stem (BS Roformer) for orchestral stems, without hurting the SW stems. See README.md.

  bench                       speed / memory of the architecture on this computer (random weights, no download)
  run --ckpt C IN OUT         separate IN with local weights -> OUT/<stem>.wav (unclipped float32)
  inject MIX SOLO OUT         make a mix with a known solo: OUT/mix.flac, OUT/ref-solo.flac (SOLO at --db vs the mix)
  eval SONG [--mega DIR]      compare with SW and the dedicated MVSEP stems (pseudo-references), print + JSON
  score REF EST [EST...]      SI-SDR of stems against a true reference (inject)

Run in analysis/separation's environment (bench / run) : uv run python ../experiments/mega53/mega53.py bench
"""

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "analysis"))
from local.mega53_model import CHUNK, SR, STEMS, build, carve, device, separate, usage  # noqa: E402

KEEP = ["bowed_strings", "brass", "woodwind", "saxophone", "wind", "vocal", "bass", "drums", "guitar", "piano"]
SW = ["vocals", "bass", "drums", "guitar", "piano", "other"]


# ---------- separation ----------
def cmd_bench(a):
    import torch

    m = build()
    x = torch.randn(1, 2, CHUNK, device=device()) * 0.1
    secs = []
    with torch.inference_mode():
        for _ in range(3):
            t = time.time()
            m(x)[0, :1].cpu()
            secs.append(round(time.time() - t, 1))
    # 50 % overlap: each second of audio is computed twice
    print(json.dumps({"device": device(), "params(M)": round(sum(p.numel() for p in m.parameters()) / 1e6),
                      "sec per 20 s chunk": secs, "est. sec for a 4 min song": round(secs[-1] * 240 / 10), **usage(device())}))


def cmd_run(a):
    started = time.monotonic()
    dev = a.device or device()
    x, sr = sf.read(a.input, dtype="float32", always_2d=True)
    if sr != SR or x.shape[1] != 2 or not len(x):
        raise ValueError("run needs a non-empty 44.1 kHz stereo input")
    m = build(a.ckpt, dev, None if a.all_heads else KEEP)
    indices = [STEMS.index(k) for k in KEEP] if a.all_heads else list(range(len(KEEP)))
    print(json.dumps({"stage": "loaded", "device": dev, "loadSeconds": round(time.monotonic() - started, 2)}), flush=True)
    alloc = []

    def progress(part):
        alloc.append(usage(dev)["mpsGB"])
        print(json.dumps({"stage": "separate", "part": part, "mpsGB": alloc[-1]}), flush=True)

    t = time.monotonic()
    y = separate(m, x.T, indices, dev, progress)
    elapsed = time.monotonic() - t
    a.out.mkdir(parents=True, exist_ok=True)
    peaks = {}
    for k, s in zip(KEEP, y):
        if not np.isfinite(s).all():
            raise ValueError(f"{k}: non-finite output")
        peaks[k] = {"peak": float(np.abs(s).max()), "samplesOverOne": int(np.count_nonzero(np.abs(s) > 1))}
        sf.write(a.out / f"{k}.wav", s.T, SR, subtype="FLOAT")
    info = {"device": dev, "seconds": round(elapsed, 1), "wallSeconds": round(time.monotonic() - started, 1),
            "audioSeconds": round(len(x) / SR, 1), "decodedStems": m.num_stems,
            **usage(dev), "mpsObservedMaxGB": max(alloc), "stems": peaks}
    (a.out / "run.json").write_text(json.dumps(info, indent=1))
    print(json.dumps(info))


# ---------- measuring ----------
def load(p):
    return sf.read(p, dtype="float32", always_2d=True)[0]


def dot(a, b):
    return float(np.einsum("i,i->", a.ravel().astype(np.float64), b.ravel().astype(np.float64)))


def si_sdr(ref, est):
    """scale-invariant SDR (dB); stereo is kept as one signal"""
    r, e = ref.ravel().astype(np.float64), est.ravel().astype(np.float64)
    t = dot(e, r) / max(dot(r, r), 1e-12) * r
    return float(10 * np.log10(dot(t, t) / max(((e - t) ** 2).sum(), 1e-12) + 1e-12))


def lag(ref, est, limit=2048):
    """shift of est against ref (samples), on 30 s from the loudest part"""
    from scipy.signal import correlate

    n = min(len(ref), len(est))
    limit = min(limit, n - 1)
    if limit <= 0:
        return 0
    w = min(n, 30 * SR)
    e = np.add.reduceat((ref[:n].mean(1)) ** 2, np.arange(0, n, SR))
    s = min(int(np.argmax(np.convolve(e, np.ones(30), "same")) * SR), n - w)
    c = correlate(est[s:s + w].mean(1), ref[s:s + w].mean(1), mode="full", method="fft")
    mid = w - 1
    return int(np.argmax(np.abs(c[mid - limit:mid + limit + 1])) - limit)


def shift(est, k, n):
    est = (est[k:] if k > 0 else np.pad(est, ((-k, 0), (0, 0))))[:n]
    return np.pad(est, ((0, n - len(est)), (0, 0)))


def align(ref, est):
    k = lag(ref, est)
    return shift(est, k, len(ref)), k


def rel_db(y, mix):
    return float(10 * np.log10(np.mean(y ** 2) / np.mean(mix ** 2) + 1e-12))


def find(d, *names):
    for nm in names:
        for p in sorted(Path(d).glob("*")):
            if p.suffix in (".flac", ".wav") and (p.stem == nm or p.stem.endswith(f"_{nm}") and p.stem.split("_mt_")[-1].split("_", 1)[-1] == nm):
                return p
    return None


def cmd_eval(a):
    base = ROOT / "songs" / a.song
    mix = load(a.input or base / "original.flac")
    mega_dir = a.mega or base / "diagnostics" / "mega53"
    sw_dir = a.sw or base / "stems/sw"
    sw = {s: load(find(sw_dir, s)) for s in SW}
    n = min(len(mix), *(len(v) for v in sw.values()))
    mix, sw = mix[:n], {k: v[:n] for k, v in sw.items()}
    # SW files are peak-normalised per stem (audio-separator): per-stem least-squares gains against the mix
    g = np.ones(len(SW))
    if not a.sw:
        gram = np.array([[dot(sw[i], sw[j]) for j in SW] for i in SW])
        g = np.linalg.lstsq(gram, np.array([dot(sw[i], mix) for i in SW]), rcond=None)[0]
        sw = {k: (v * f).astype(np.float32) for (k, v), f in zip(sw.items(), g)}
    mega = {}
    for nm, alts in {"vocals": ["vocals", "vocal"], "bass": ["bass"], "drums": ["drums"], "guitar": ["guitar"], "piano": ["piano"],
                     "strings": ["bowed_strings"], "brass": ["brass"], "woodwind": ["woodwind"], "saxophone": ["saxophone"], "wind": ["wind"]}.items():
        p = find(mega_dir, *alts)
        if p:
            mega[nm] = load(p)
    # one lag for all stems (all come from one pass), measured on the loud drums against SW's drums
    k = 0 if a.native else lag(sw["drums"], mega["drums"])
    mega = {s: shift(v, k, n) for s, v in mega.items()}
    # MVSEP scales its outputs: one gain for all, least squares of the core stems' sum against the mix
    core = [k for k in ["vocals", "bass", "drums", "guitar", "piano", "strings", "brass", "woodwind"] if k in mega]
    total = sum(mega[k] for k in core)
    gain = 1.0 if a.native else dot(total, mix) / max(dot(total, total), 1e-12)
    if not a.native:
        mega = {k: v * gain for k, v in mega.items()}
    out = {"song": a.song, "mega": str(mega_dir), "gain": round(gain, 3), "lag": k, "swGain": dict(zip(SW, np.round(g, 3).tolist()))}

    ref = {k: load(base / "final" / f"{k}.wav")[:n] for k in ["vocals", "bass", "drums", "strings", "brass"] if (base / "final" / f"{k}.wav").exists()}
    # In the real-song pilot use the specific saxophone prediction. Woodwind may overlap it.
    families = ["strings", "brass", "saxophone" if a.native else "woodwind"]
    carved = carve(sw["other"], {k: mega[k] for k in families if k in mega})
    out["regression: SI-SDR vs dedicated"] = {
        k: {"A sw": round(si_sdr(ref[k], sw[k]), 2), "B mega replaces": round(si_sdr(ref[k], mega[k]), 2),
            "C carve (= sw)": round(si_sdr(ref[k], sw[k]), 2)} for k in ["vocals", "bass", "drums"] if k in ref and k in mega}
    out["new stems: SI-SDR vs dedicated"] = {
        k: {"whole other": round(si_sdr(ref[k], sw["other"]), 2), "B mega": round(si_sdr(ref[k], mega[k]), 2),
            "C carved": round(si_sdr(ref[k], carved[k]), 2)} for k in ["strings", "brass"] if k in ref and k in mega}
    out["level dB / mix"] = {"sw": {k: round(rel_db(v, mix), 1) for k, v in sw.items()},
                             "mega": {k: round(rel_db(v, mix), 1) for k, v in mega.items()},
                             "carved": {k: round(rel_db(v, mix), 1) for k, v in carved.items()}}
    out["sum error dB / mix"] = {"A sw": round(rel_db(sum(sw.values()) - mix, mix), 1),
                                 "B mega (core stems)": round(rel_db(sum(mega[k] for k in core) - mix, mix), 1),
                                 "C carve": round(rel_db(sum(sw[k] for k in SW[:5]) + sum(carved.values()) - mix, mix), 1)}
    out["other reconstruction"] = {"maxAbsError": float(np.max(np.abs(sum(carved.values()) - sw["other"]))),
                                   "relativeDb": round(rel_db(sum(carved.values()) - sw["other"], sw["other"]), 2),
                                   "unchangedStems": SW[:5]}
    # how much of each Mega target lies in stems we must not touch (least-squares share of the target's energy)
    out["target energy explained by SW stem (%)"] = {
t: {k: round(100 * dot(mega[t], sw[k]) ** 2 / (dot(mega[t], mega[t]) * dot(sw[k], sw[k]) + 1e-12), 1)
            for k in SW} for t in ["strings", "brass", "woodwind", "saxophone"] if t in mega}
    d = base / "diagnostics" / "mega53-eval"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{a.tag}.json").write_text(json.dumps(out, indent=1))
    for k, v in carved.items():
        sf.write(d / f"{a.tag}-carved-{k}.wav", v, SR, subtype="FLOAT")
    print(json.dumps(out, indent=1))


def cmd_inject(a):
    mix, mix_sr = sf.read(a.mix, dtype="float32", always_2d=True)
    solo, solo_sr = sf.read(a.solo, dtype="float32", always_2d=True)
    if mix_sr != SR or solo_sr != SR or mix.shape[1] != 2 or solo.shape[1] not in (1, 2):
        raise ValueError("inject needs a stereo mix and mono or stereo solo at 44.1 kHz")
    solo = np.repeat(solo, 2, 1) if solo.shape[1] == 1 else solo
    n = min(len(mix), len(solo))
    mix, solo = mix[:n], solo[:n]
    on = np.abs(solo).max(1) > 10 ** (-50 / 20)
    if not on.any() or not np.any(mix):
        raise ValueError("inject needs audible background and solo audio")
    solo = solo * np.sqrt(np.mean(mix ** 2) / np.mean(solo[on] ** 2)) * 10 ** (a.db / 20)
    s = 0.98 / max(0.98, np.abs(mix + solo).max())
    a.out.mkdir(parents=True, exist_ok=True)
    sf.write(a.out / "mix.flac", (mix + solo) * s, SR, subtype="PCM_24")
    sf.write(a.out / "ref-solo.flac", solo * s, SR, subtype="PCM_24")
    sf.write(a.out / "ref-base.flac", mix * s, SR, subtype="PCM_24")


def cmd_score(a):
    r = load(a.ref)
    for e in a.est:
        y, k = align(r, load(e))
        print(f"{e}: SI-SDR {si_sdr(r, y):.2f} dB (lag {k})")


def selfcheck():
    g = np.random.default_rng(0)
    r = g.normal(size=(SR * 2, 2)).astype(np.float32) * 0.1
    assert si_sdr(r, r * 0.3) > 80
    assert abs(si_sdr(r, r + g.normal(size=r.shape).astype(np.float32) * 0.1)) < 0.2  # equal power noise: 0 dB
    assert align(r, np.roll(r, 37, 0))[1] == 37
    c = carve(r, {"t": r * 0.5})
    assert np.abs(sum(c.values()) - r).max() < 1e-6
    print("selfcheck ok")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("bench"); sub.add_parser("selfcheck")
    p = sub.add_parser("run")
    p.add_argument("--ckpt", type=Path, required=True)
    p.add_argument("--device", choices=["mps", "cuda", "cpu"])
    p.add_argument("--all-heads", action="store_true", help="decode all 53 stems for the performance control")
    p.add_argument("input", type=Path)
    p.add_argument("out", type=Path)
    p = sub.add_parser("eval")
    p.add_argument("song")
    p.add_argument("--mega", type=Path)
    p.add_argument("--sw", type=Path, help="unscaled float SW outputs")
    p.add_argument("--input", type=Path, help="override songs/<song>/original.flac")
    p.add_argument("--native", action="store_true", help="unscaled local Mega outputs at zero lag")
    p.add_argument("--tag", default="hosted")
    p = sub.add_parser("inject"); p.add_argument("mix", type=Path); p.add_argument("solo", type=Path); p.add_argument("out", type=Path); p.add_argument("--db", type=float, default=-6)
    p = sub.add_parser("score"); p.add_argument("ref", type=Path); p.add_argument("est", type=Path, nargs="+")
    a = ap.parse_args()
    {"bench": cmd_bench, "run": cmd_run, "eval": cmd_eval, "inject": cmd_inject, "score": cmd_score, "selfcheck": lambda _: selfcheck()}[a.cmd](a)


if __name__ == "__main__":
    main()
