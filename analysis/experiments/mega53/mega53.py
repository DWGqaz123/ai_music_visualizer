"""Experiment: MVSep Mega 53-stem (BS Roformer) for orchestral stems, without hurting the SW stems. See README.md.

  bench                       speed / memory of the architecture on this computer (random weights, no download)
  run --ckpt C IN OUT         separate IN with local weights -> OUT/<stem>.flac (only the stems we may use)
  inject MIX SOLO OUT         make a mix with a known solo: OUT/mix.flac, OUT/ref-solo.flac (SOLO at --db vs the mix)
  eval SONG [--mega DIR]      compare with SW and the dedicated MVSEP stems (pseudo-references), print + JSON
  score REF EST [EST...]      SI-SDR of stems against a true reference (inject)

Run in analysis/separation's environment (bench / run) : uv run python ../experiments/mega53/mega53.py bench
"""

import argparse
import json
import resource
import time
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[3]
STEMS = ("accordion,acoustic-guitar,back-vocal,banjo,bass,bassoon,bells,bowed_strings,brass,cello,clarinet,congas,"
         "digital-piano,dobro,double-bass,drums,electric-guitar,flute,french-horn,glockenspiel,guitar,harmonica,harp,"
         "harpsichord,hh,keys,kick,lead-vocal,mandolin,marimba,oboe,organ,percussion,piano,saxophone,sitar,snare,strings,"
         "synth,tambourine,timpani,toms,triangle,trombone,trumpet,tuba,ukulele,viola,violin,vocal,wind,wind-chimes,"
         "woodwind").split(",")
KEEP = ["bowed_strings", "brass", "woodwind", "saxophone", "wind", "vocal", "bass", "drums", "guitar", "piano"]
BANDS = (2,) * 24 + (4,) * 12 + (12,) * 8 + (24,) * 8 + (48,) * 8 + (128, 129)
SR, CHUNK = 44100, 882000  # 20 s, 50 % overlap (the published inference settings)
SW = ["vocals", "bass", "drums", "guitar", "piano", "other"]


# ---------- separation ----------
def device():
    import torch

    return "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"


def build(ckpt=None):
    import torch
    from audio_separator.separator.uvr_lib_v5.roformer.bs_roformer import BSRoformer

    m = BSRoformer(dim=256, depth=12, stereo=True, num_stems=53, time_transformer_depth=1, freq_transformer_depth=1,
                   freqs_per_bands=BANDS, mlp_expansion_factor=2, mask_estimator_depth=2, multi_stft_hop_size=147)
    if ckpt:
        state = torch.load(ckpt, map_location="cpu", weights_only=True)
        m.load_state_dict(state.get("state_dict", state))  # strict: a mismatch must fail here, not sound wrong
    return m.eval().to(device())


def usage():
    import torch

    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e9
    mps = torch.mps.driver_allocated_memory() / 1e9 if device() == "mps" else 0
    return {"rssPeakGB": round(r, 1), "mpsGB": round(mps, 1)}


def separate(m, x, keep):
    """x: (2, n). Overlap-add with a Hann-like window, keeping only `keep`."""
    import torch

    idx = [STEMS.index(k) for k in keep]
    step, n = CHUNK // 2, x.shape[1]
    win = np.hanning(CHUNK + 2)[1:-1].astype(np.float32)
    pad = np.pad(x, ((0, 0), (step, CHUNK)))
    out = np.zeros((len(keep), 2, pad.shape[1]), np.float32)
    weight = np.zeros(pad.shape[1], np.float32)
    with torch.inference_mode():
        for a in range(0, n + step, step):
            y = m(torch.from_numpy(pad[None, :, a:a + CHUNK]).to(device()))[0, idx].float().cpu().numpy()
            out[:, :, a:a + CHUNK] += y * win
            weight[a:a + CHUNK] += win
    return (out / np.maximum(weight, 1e-6))[:, :, step:step + n]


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
                      "sec per 20 s chunk": secs, "est. sec for a 4 min song": round(secs[-1] * 240 / 10), **usage()}))


def cmd_run(a):
    x, sr = sf.read(a.input, dtype="float32", always_2d=True)
    assert sr == SR and x.shape[1] == 2, "44.1 kHz stereo input"
    m = build(a.ckpt)
    t = time.time()
    y = separate(m, x.T, KEEP)
    a.out.mkdir(parents=True, exist_ok=True)
    for k, s in zip(KEEP, y):
        sf.write(a.out / f"{k}.flac", s.T, SR, subtype="PCM_24")
    info = {"device": device(), "seconds": round(time.time() - t, 1), "audioSeconds": round(len(x) / SR, 1), **usage()}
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


def carve(other, targets):
    """split SW's `other` between the targets and a remainder with soft masks, so nothing outside `other` is
    touched and the pieces add up to it. targets: name -> (n, 2) on the same time line and scale."""
    from scipy.signal import istft, stft

    kw = dict(fs=SR, nperseg=4096, noverlap=3072)
    O = stft(other.T, **kw)[2]
    T = {k: np.abs(stft(v.T, **kw)[2]) ** 2 for k, v in targets.items()}
    rest = np.maximum(np.abs(O) - np.sqrt(sum(T.values())), 0) ** 2
    total = sum(T.values()) + rest + 1e-12
    n = len(other)
    fix = lambda Z: istft(Z, **kw)[1][:, :n].T.astype(np.float32)
    out = {k: fix(O * v / total) for k, v in T.items()}
    out["other"] = other - sum(out.values())
    return out


def find(d, *names):
    for nm in names:
        for p in sorted(Path(d).glob("*")):
            if p.suffix in (".flac", ".wav") and (p.stem == nm or p.stem.endswith(f"_{nm}") and p.stem.split("_mt_")[-1].split("_", 1)[-1] == nm):
                return p
    return None


def cmd_eval(a):
    base = ROOT / "songs" / a.song
    mix = load(base / "original.flac")
    mega_dir = a.mega or base / "diagnostics" / "mega53"
    sw = {s: load(base / "stems/sw" / f"{s}.wav") for s in SW}
    n = min(len(mix), *(len(v) for v in sw.values()))
    mix, sw = mix[:n], {k: v[:n] for k, v in sw.items()}
    # SW files are peak-normalised per stem (audio-separator): per-stem least-squares gains against the mix
    G = np.array([[dot(sw[i], sw[j]) for j in SW] for i in SW])
    g = np.linalg.solve(G, np.array([dot(sw[i], mix) for i in SW]))
    sw = {k: (v * f).astype(np.float32) for (k, v), f in zip(sw.items(), g)}
    mega = {}
    for nm, alts in {"vocals": ["vocals", "vocal"], "bass": ["bass"], "drums": ["drums"], "guitar": ["guitar"], "piano": ["piano"],
                     "strings": ["bowed_strings"], "brass": ["brass"], "woodwind": ["woodwind"], "saxophone": ["saxophone"], "wind": ["wind"]}.items():
        p = find(mega_dir, *alts)
        if p:
            mega[nm] = load(p)
    # one lag for all stems (all come from one pass), measured on the loud drums against SW's drums
    k = lag(sw["drums"], mega["drums"])
    mega = {s: shift(v, k, n) for s, v in mega.items()}
    # MVSEP scales its outputs: one gain for all, least squares of the core stems' sum against the mix
    core = [k for k in ["vocals", "bass", "drums", "guitar", "piano", "strings", "brass", "woodwind"] if k in mega]
    total = sum(mega[k] for k in core)
    gain = dot(total, mix) / dot(total, total)
    mega = {k: v * gain for k, v in mega.items()}
    out = {"song": a.song, "mega": str(mega_dir), "gain": round(gain, 3), "lag": k, "swGain": dict(zip(SW, np.round(g, 3).tolist()))}

    ref = {k: load(base / "final" / f"{k}.wav")[:n] for k in ["vocals", "bass", "drums", "strings", "brass"] if (base / "final" / f"{k}.wav").exists()}
    carved = carve(sw["other"], {k: mega[k] for k in ["strings", "brass", "woodwind"] if k in mega})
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
    # how much of each Mega target lies in stems we must not touch (least-squares share of the target's energy)
    out["target energy explained by SW stem (%)"] = {
t: {k: round(100 * dot(mega[t], sw[k]) ** 2 / (dot(mega[t], mega[t]) * dot(sw[k], sw[k]) + 1e-12), 1)
            for k in SW} for t in ["strings", "brass", "woodwind", "saxophone"] if t in mega}
    d = base / "diagnostics" / "mega53-eval"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{a.tag}.json").write_text(json.dumps(out, indent=1))
    for k, v in carved.items():
        sf.write(d / f"{a.tag}-carved-{k}.flac", np.clip(v, -1, 1), SR, subtype="PCM_16")
    print(json.dumps(out, indent=1))


def cmd_inject(a):
    mix, solo = load(a.mix), load(a.solo)
    solo = np.repeat(solo, 2, 1) if solo.shape[1] == 1 else solo
    n = min(len(mix), len(solo))
    mix, solo = mix[:n], solo[:n]
    on = np.abs(solo).max(1) > 10 ** (-50 / 20)
    solo = solo * np.sqrt(np.mean(mix ** 2) / np.mean(solo[on] ** 2)) * 10 ** (a.db / 20)
    s = 0.98 / max(0.98, np.abs(mix + solo).max())
    a.out.mkdir(parents=True, exist_ok=True)
    sf.write(a.out / "mix.flac", (mix + solo) * s, SR, subtype="PCM_24")
    sf.write(a.out / "ref-solo.flac", solo * s, SR, subtype="PCM_24")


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
    p = sub.add_parser("run"); p.add_argument("--ckpt", type=Path, required=True); p.add_argument("input", type=Path); p.add_argument("out", type=Path)
    p = sub.add_parser("eval"); p.add_argument("song"); p.add_argument("--mega", type=Path); p.add_argument("--tag", default="hosted")
    p = sub.add_parser("inject"); p.add_argument("mix", type=Path); p.add_argument("solo", type=Path); p.add_argument("out", type=Path); p.add_argument("--db", type=float, default=-6)
    p = sub.add_parser("score"); p.add_argument("ref", type=Path); p.add_argument("est", type=Path, nargs="+")
    a = ap.parse_args()
    {"bench": cmd_bench, "run": cmd_run, "eval": cmd_eval, "inject": cmd_inject, "score": cmd_score, "selfcheck": lambda _: selfcheck()}[a.cmd](a)


if __name__ == "__main__":
    main()
