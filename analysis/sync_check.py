"""Audio/visual sync check on a screen recording with captured audio (Requirement 5).

For each marked drum event (song time), the tool
  1. locates it in the recording via a piecewise recording->song alignment:
     every 0.5 s, a 4 s window of the recording's log-mel spectrogram is matched
     against the original by normalised cross-correlation (works across
     pauses/seeks; a continuity prior resolves bar-to-bar repetition),
  2. refines the audible onset to the nearest onset-strength peak in the recording,
  3. finds the first video frame after it where ROI brightness rises by >= 25 % of
     its local peak rise, and reports latency = visual onset - audio onset.

Usage:
  uv run python sync_check.py rec.mov stop-this-flame [--events 30.418,33.1,...]
        [--roi x,y,w,h (fractions of frame)] [--limit-ms 100]
If --events is omitted, the 5 strongest low-band drum events covered by the
recording are used.
"""

import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import librosa
import numpy as np
import scipy.signal as sps

from common import song_dir

SR = 22050
HOP = 256
FRAME_RATE = SR / HOP  # onset envelope rate (~86 Hz)


def mel_features(y):
    """32-band log-mel, z-normalised per band: (bands, frames)."""
    m = librosa.power_to_db(librosa.feature.melspectrogram(y=y, sr=SR, hop_length=HOP, n_mels=32))
    return (m - m.mean(axis=1, keepdims=True)) / (m.std(axis=1, keepdims=True) + 1e-9)


def video_brightness(path: Path, roi):
    """Mean luma of ROI per frame + frame timestamps (seconds)."""
    probe = json.loads(subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
         "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout)
    w, h = probe["streams"][0]["width"], probe["streams"][0]["height"]
    x, y, rw, rh = roi
    crop = f"crop={int(rw * w)}:{int(rh * h)}:{int(x * w)}:{int(y * h)},scale=64:-2,format=gray"
    out = subprocess.run(
        ["ffmpeg", "-v", "info", "-nostats", "-i", str(path), "-vf", f"{crop},showinfo", "-f", "rawvideo", "-"],
        capture_output=True, check=True)
    times = [float(line.split("pts_time:")[1].split()[0])
             for line in out.stderr.decode(errors="ignore").splitlines() if "pts_time:" in line]
    frames = np.frombuffer(out.stdout, dtype=np.uint8)
    n = len(times)
    frames = frames[: (frames.size // n) * n].reshape(n, -1)
    return np.array(times), frames.mean(axis=1).astype(np.float64)


def map_recording(rec_f, ref_f, win=4.0, step=0.5, min_corr=0.6, prior_slack=0.05):
    """Piecewise recording -> song alignment. Every `step` s, a `win` s window of the
    recording is located in the song by multi-band normalised cross-correlation.
    Returns [(rec_start, offset, ncc)] with song_t = rec_t + offset in that window."""
    n = int(win * FRAME_RATE)
    # running sums for the reference's local (per-lag) energy
    c1 = np.concatenate([np.zeros((ref_f.shape[0], 1)), np.cumsum(ref_f, axis=1)], axis=1)
    c2 = np.concatenate([np.zeros((ref_f.shape[0], 1)), np.cumsum(ref_f ** 2, axis=1)], axis=1)
    s1, s2 = c1[:, n:] - c1[:, :-n], c2[:, n:] - c2[:, :-n]
    ref_energy = np.sqrt(np.maximum((s2 - s1 ** 2 / n).sum(axis=0), 1e-9))
    segs, prev = [], None
    for a in range(0, rec_f.shape[1] - n, int(step * FRAME_RATE)):
        seg = rec_f[:, a:a + n]
        seg = seg - seg.mean(axis=1, keepdims=True)
        norm = np.sqrt((seg ** 2).sum())
        if norm < 1e-6:
            continue
        num = sum(sps.correlate(ref_f[b], seg[b], mode="valid", method="fft") for b in range(seg.shape[0]))
        ncc = num / (ref_energy * norm)
        k = int(np.argmax(ncc))
        if prev is not None:  # continuity prior: keep the previous offset if nearly as good
            kp = a + prev
            if 0 <= kp < len(ncc) and ncc[kp] >= ncc[k] - prior_slack:
                k = kp
        if ncc[k] >= min_corr:
            segs.append((a / FRAME_RATE, (k - a) / FRAME_RATE, float(ncc[k])))
            prev = k - a
        else:
            prev = None
    return segs


def locate(segs, song_t, win=4.0, margin=0.3):
    """Recording time(s) where song time song_t is audible: one per contiguous
    play-through, using the median offset of the windows that cover it."""
    hits = [(s, off, c) for s, off, c in segs if s + margin <= song_t - off <= s + win - margin]
    out = []
    for s, off, c in hits:
        rt = song_t - off
        if out and abs(out[-1][0] - rt) < 0.05:
            out[-1][1].append((rt, c))
        else:
            out.append((rt, [(rt, c)]))
    return [(float(np.median([r for r, _ in g])), float(np.mean([c for _, c in g]))) for _, g in out]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("recording")
    p.add_argument("song_id")
    p.add_argument("--events", default="")
    p.add_argument("--roi", default="0.3,0.2,0.4,0.6")
    p.add_argument("--limit-ms", type=float, default=100)
    p.add_argument("--rise", type=float, default=0.25)
    a = p.parse_args()
    rec = Path(a.recording)
    roi = [float(v) for v in a.roi.split(",")]

    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "rec.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(rec), "-ac", "1", "-ar", str(SR), str(wav)], check=True)
        y_rec, _ = librosa.load(wav, sr=SR)
    y_ref, _ = librosa.load(song_dir(a.song_id) / "original.flac", sr=SR, mono=True)
    rec_raw = librosa.onset.onset_strength(y=y_rec, sr=SR, hop_length=HOP)
    vt, vb = video_brightness(rec, roi)

    segs = map_recording(mel_features(y_rec), mel_features(y_ref))
    ev = json.loads((song_dir(a.song_id) / "features" / "events.json").read_text())["onsets"]["drums"]
    if a.events:
        marks = [float(v) for v in a.events.split(",")]
    else:
        strong = sorted(ev, key=lambda e: -e["low"])
        marks = []
        for e in strong:
            if locate(segs, e["t"]) and all(abs(e["t"] - m) > 2 for m in marks):
                marks.append(e["t"])
            if len(marks) == 5:
                break

    rows = []
    for st, (rt, score) in [(st, hit) for st in marks for hit in locate(segs, st)]:
        # refine to the onset-strength peak within +-30 ms in the recording
        c = int(rt * FRAME_RATE)
        lo, hi = max(c - 3, 0), c + 4
        audio_t = (lo + int(np.argmax(rec_raw[lo:hi]))) / FRAME_RATE
        # visual: baseline before, peak after
        pre = (vt > audio_t - 0.12) & (vt < audio_t - 0.01)
        post = (vt >= audio_t - 0.05) & (vt < audio_t + 0.35)
        base = float(np.median(vb[pre])) if pre.any() else float(vb[post][0])
        rise = vb[post] - base
        if not post.any() or rise.max() <= 0:
            rows.append({"songT": st, "recAudioT": round(audio_t, 3), "visualT": None, "latencyMs": None, "corr": round(score, 2)})
            continue
        idx = int(np.argmax(rise >= a.rise * rise.max()))
        vis_t = float(vt[post][idx])
        rows.append({"songT": st, "recAudioT": round(audio_t, 3), "visualT": round(vis_t, 3),
                     "latencyMs": round((vis_t - audio_t) * 1000, 1), "corr": round(score, 2)})

    fps = 1 / np.median(np.diff(vt))
    print(f"video {fps:.1f} fps (frame = {1000 / fps:.1f} ms), audio onset resolution {1000 / FRAME_RATE:.1f} ms")
    print(f"{'song t':>8} {'rec audio':>10} {'rec visual':>11} {'latency':>9} {'corr':>5}")
    ok = True
    for r in rows:
        lat = r["latencyMs"]
        flag = "" if lat is not None and lat <= a.limit_ms else "  <-- FAIL"
        ok &= flag == ""
        print(f"{r['songT']:8.3f} {r['recAudioT']:10.3f} {str(r['visualT']):>11} {str(lat):>9} {r['corr']:5.2f}{flag}")
    missing = [st for st in marks if not locate(segs, st)]
    if missing:
        ok = False
        print("not found in recording (song t):", missing)
    print("PASS" if ok and rows else "FAIL", f"(limit {a.limit_ms:.0f} ms)")
    out = rec.with_suffix(".sync.json")
    out.write_text(json.dumps({"recording": rec.name, "roi": roi, "videoFps": fps, "rows": rows, "pass": ok}, indent=1))
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
