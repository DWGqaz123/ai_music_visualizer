"""Strict loading, windowed inference and soft masks for Mega 53-stem v1."""

import resource
import sys

import numpy as np

STEMS = ("accordion,acoustic-guitar,back-vocal,banjo,bass,bassoon,bells,bowed_strings,brass,cello,clarinet,congas,"
         "digital-piano,dobro,double-bass,drums,electric-guitar,flute,french-horn,glockenspiel,guitar,harmonica,harp,"
         "harpsichord,hh,keys,kick,lead-vocal,mandolin,marimba,oboe,organ,percussion,piano,saxophone,sitar,snare,strings,"
         "synth,tambourine,timpani,toms,triangle,trombone,trumpet,tuba,ukulele,viola,violin,vocal,wind,wind-chimes,"
         "woodwind").split(",")
BANDS = (2,) * 24 + (4,) * 12 + (12,) * 8 + (24,) * 8 + (48,) * 8 + (128, 129)
SR, CHUNK = 44100, 882000  # 20 s, 50 % overlap (the published inference settings)
STFT_HOP = 512

def device():
    import torch

    return "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"


def build(ckpt=None, dev=None, keep=None):
    import torch
    from audio_separator.separator.uvr_lib_v5.roformer.bs_roformer import BSRoformer

    m = BSRoformer(dim=256, depth=12, stereo=True, num_stems=53, time_transformer_depth=1, freq_transformer_depth=1,
                   freqs_per_bands=BANDS, mlp_expansion_factor=2, mask_estimator_depth=2, multi_stft_hop_size=147)
    if ckpt:
        state = torch.load(ckpt, map_location="cpu", weights_only=True)
        m.load_state_dict(state.get("state_dict", state))  # strict: a mismatch must fail here, not sound wrong
    if keep:
        # Each mask head reads the same transformer output independently. Load every
        # weight strictly before selecting heads so a wrong checkpoint still fails.
        m.mask_estimators = torch.nn.ModuleList(m.mask_estimators[STEMS.index(s)] for s in keep)
        m.num_stems = len(keep)
    return m.eval().to(dev or device())


def usage(dev):
    import torch

    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    r = rss * (1 if sys.platform == "darwin" else 1024) / 1e9
    mps = torch.mps.driver_allocated_memory() / 1e9 if dev == "mps" else 0
    return {"rssPeakGB": round(r, 1), "mpsGB": round(mps, 1)}


def separate(m, x, indices, dev, progress=None):
    """x: (2, n). Overlap-add the selected outputs with a Hann window."""
    import torch

    step, n = CHUNK // 2, x.shape[1]
    win = np.hanning(CHUNK + 2)[1:-1].astype(np.float32)
    pad = np.pad(x, ((0, 0), (step, CHUNK)))
    tail = -CHUNK % STFT_HOP  # audio-separator's inverse STFT returns whole hops
    out = np.zeros((len(indices), 2, pad.shape[1]), np.float32)
    weight = np.zeros(pad.shape[1], np.float32)
    with torch.inference_mode():
        for a in range(0, n + step, step):
            window = np.pad(pad[None, :, a:a + CHUNK], ((0, 0), (0, 0), (0, tail)))
            y = m(torch.from_numpy(window).to(dev))[0, indices, :, :CHUNK].float().cpu().numpy()
            out[:, :, a:a + CHUNK] += y * win
            weight[a:a + CHUNK] += win
            if progress:
                progress(a // step + 1)
    out /= np.maximum(weight, 1e-6)
    return out[:, :, step:step + n]


def carve(other, targets):
    """split SW's `other` between the targets and a remainder with soft masks, so nothing outside `other` is
    touched and the pieces add up to it. targets: name -> (n, 2) on the same time line and scale."""
    from scipy.signal import istft, stft

    n = len(other)
    tail = max(0, 4096 - n)
    kw = dict(fs=SR, nperseg=4096, noverlap=3072)
    if not targets:
        return {"other": other}
    if tail:
        other = np.pad(other, ((0, tail), (0, 0)))
        targets = {k: np.pad(v, ((0, tail), (0, 0))) for k, v in targets.items()}
    O = stft(other.T, **kw)[2]
    T = {k: np.abs(stft(v.T, **kw)[2]) ** 2 for k, v in targets.items()}
    rest = np.maximum(np.abs(O) - np.sqrt(sum(T.values())), 0) ** 2
    total = sum(T.values()) + rest + 1e-12
    fix = lambda Z: istft(Z, **kw)[1][:, :n].T.astype(np.float32)
    out = {k: fix(O * v / total) for k, v in T.items()}
    out["other"] = other[:n] - sum(out.values())
    return out
