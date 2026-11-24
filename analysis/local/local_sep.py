"""Optional local models for the deep layer: the jobs MVSEP runs otherwise, on this computer, with the same
results on disk, so the rest of the pipeline (detect, compute, analysis/ingest_mvsep.py) cannot tell them apart.
The app's Deep panel installs this environment and the weights into its data folder (nothing of it ships
with the app); see DESIGN.md "本机模型".

  sw        BS-Roformer-SW, six stems          -> <out>/original._sw_mt_0_<stem>.wav
  drumsep   MDX23C DrumSep, six pieces, plus `drums` (its input) and `residual` (the input minus the pieces),
            as MVSEP's DrumSep gives them       -> <out>/original._drumsep_mt_0_<piece>.wav
  transkun  Transkun piano transcription        -> <out>/original_Transkun.mid

Separation runs in overlapping parts one after the other (analysis/chunks.py split -> each part -> join), so
a long song needs the model memory of one part only. Local stages pass unclipped float WAVs.
Device: CUDA (NVIDIA), else MPS (Apple silicon), else CPU.

Commands (JSON lines of progress on stdout, the last one {"done": ...}, as analysis/deep.py):
  run <job> <input> <outdir> --models DIR
  download --models DIR      fetch the SW and DrumSep weights from their published place (audio-separator)
  selftest --models DIR      a few seconds of synthetic audio through all three jobs: seconds per audio second
  device                     the device it would use
"""

import argparse
import json
import logging
import resource
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import chunks  # noqa: E402
from separation_io import use_float_output  # noqa: E402

MODELS = {"sw": "BS-Roformer-SW.ckpt", "drumsep": "MDX23C-DrumSep-aufr33-jarredou.ckpt"}
# the stems that together equal a part's input (join checks lag and gain against them)
REF = {"sw": ["vocals", "bass", "drums", "guitar", "piano", "other"], "drumsep": ["drums"]}
PIECES = ["kick", "snare", "toms", "hh", "ride", "crash"]
PART_SEC = 60.0  # separated one after the other: longer parts than MVSEP's (fewer seams), memory still small
MAX_PARTS = 12
OVERLAP_SEC = 3.0


def say(**msg):
    print(json.dumps(msg), flush=True)


def device() -> str:
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def peak_mb() -> float:
    # (this process, or the largest finished child: Transkun runs as one)
    r = max(resource.getrusage(who).ru_maxrss for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN))
    return round(r / 1e6 if sys.platform == "darwin" else r / 1e3, 1)  # bytes on macOS, KB elsewhere


def separator(models: Path, job: str, out: Path):
    from audio_separator.separator import Separator

    sep = Separator(output_dir=str(out), output_format="WAV", sample_rate=44100, model_file_dir=str(models), log_level=logging.WARNING)
    sep.load_model(model_filename=MODELS[job])
    use_float_output(sep)
    return sep


def separate_part(sep, job: str, src: Path, out: Path, tag: str) -> None:
    """one part into out/original._<tag>_mt_0_<stem>.wav (the names chunks.join reads)"""
    out.mkdir(parents=True, exist_ok=True)
    sep.output_dir = str(out)
    if getattr(sep, "model_instance", None) is not None:
        sep.model_instance.output_dir = str(out)
    stems = REF["sw"] if job == "sw" else PIECES
    names = {s.capitalize(): f"original._{tag}_mt_0_{s}" for s in stems} | {s: f"original._{tag}_mt_0_{s}" for s in stems}
    sep.separate(str(src), custom_output_names=names)
    if job == "drumsep":
        # as MVSEP's DrumSep: its input as `drums` (the reference join and ingest calibrate against) and what
        # the pieces leave out as `residual`
        x, sr = sf.read(src, dtype="float32", always_2d=True)
        total = np.zeros_like(x)
        for p in PIECES:
            y, _ = sf.read(out / f"original._{tag}_mt_0_{p}.wav", dtype="float32", always_2d=True)
            n = min(len(x), len(y))
            total[:n] += y[:n]
        sf.write(out / f"original._{tag}_mt_0_drums.wav", x, sr, subtype="FLOAT")
        sf.write(out / f"original._{tag}_mt_0_residual.wav", x - total, sr, subtype="FLOAT")
    missing = [s for s in stems if not (out / f"original._{tag}_mt_0_{s}.wav").exists()]
    if missing:
        raise RuntimeError(f"{job}: the model gave no {', '.join(missing)} ({sorted(f.name for f in out.iterdir())})")


def run_separation(job: str, src: Path, outdir: Path, models: Path) -> dict:
    t0 = time.time()
    say(stage="load", job=job)
    with tempfile.TemporaryDirectory(prefix=f"soundscape-local-{job}-") as tmp:
        tmp = Path(tmp)
        plan = chunks.split(src, tmp / "in", PART_SEC, MAX_PARTS, OVERLAP_SEC, float_audio=True)
        sep = separator(models, job, tmp / "parts")
        n = len(plan["parts"])
        part_sec = []
        for p in plan["parts"]:
            t = time.time()
            say(stage="separate", job=job, part=p["index"] + 1, parts=n)
            separate_part(sep, job, tmp / "in" / p["file"], tmp / "parts" / str(p["index"]), f"{job}-{p['index']}")
            part_sec.append(round(time.time() - t, 1))
        say(stage="join", job=job)
        part_out = Path(f"{outdir}.part")
        shutil.rmtree(part_out, ignore_errors=True)
        joined = chunks.join(tmp / "in" / "plan.json", tmp / "parts", part_out, job, REF[job], float_audio=True)
    shutil.rmtree(outdir, ignore_errors=True)
    part_out.rename(outdir)
    return {"job": job, "device": device(), "seconds": round(time.time() - t0, 1), "parts": n, "partSeconds": part_sec,
            "maxLag": joined["maxLag"], "files": joined["files"], "peakMB": peak_mb()}


def run_transkun(src: Path, outdir: Path) -> dict:
    t0 = time.time()
    outdir.mkdir(parents=True, exist_ok=True)
    out = outdir / "original_Transkun.mid"
    say(stage="transcribe", job="transkun")
    dev = device()
    for d in [dev, "cpu"] if dev != "cpu" else ["cpu"]:
        # (a device the model cannot use: the CPU instead; still on this computer)
        r = subprocess.run([sys.executable, "-m", "transkun.transcribe", str(src), str(out), "--device", d], capture_output=True, text=True)
        if r.returncode == 0 and out.exists():
            return {"job": "transkun", "device": d, "seconds": round(time.time() - t0, 1), "parts": 1, "files": [out.name], "peakMB": peak_mb()}
        err = (r.stderr.strip().splitlines() or ["(no message)"])[-1]
    raise RuntimeError(f"transkun failed: {err}")


def run(job: str, src: Path, outdir: Path, models: Path) -> dict:
    return run_transkun(src, outdir) if job == "transkun" else run_separation(job, src, outdir, models)


def download(models: Path) -> dict:
    models.mkdir(parents=True, exist_ok=True)
    from audio_separator.separator import Separator

    for job, name in MODELS.items():
        say(stage="download", job=job)
        Separator(output_dir=str(models), model_file_dir=str(models), log_level=logging.WARNING).load_model(model_filename=name)
    return {"bytes": sum(f.stat().st_size for f in models.rglob("*") if f.is_file())}


def selftest(models: Path) -> dict:
    """6 s of synthetic audio (chords, a bass line, clicks) through SW, then DrumSep on its drums and Transkun
    on its piano: whether it all runs, and how long a second of audio takes"""
    sr, secs = 44100, 6.0
    t = np.arange(int(sr * secs)) / sr
    y = 0.2 * sum(np.sin(2 * np.pi * f * t) for f in (220, 277.2, 329.6)) + 0.3 * np.sin(2 * np.pi * 55 * t)
    clicks = np.zeros_like(t)
    clicks[:: sr // 2] = 1.0
    y += 0.5 * np.convolve(clicks, np.exp(-np.arange(2000) / 200), mode="same")
    y = (y / np.max(np.abs(y)) * 0.8).astype(np.float32)
    with tempfile.TemporaryDirectory(prefix="soundscape-selftest-") as tmp:
        tmp = Path(tmp)
        sf.write(tmp / "test.flac", np.stack([y, y], axis=1), sr)
        sw = run("sw", tmp / "test.flac", tmp / "sw", models)
        ds = run("drumsep", tmp / "sw" / "original._sw_mt_0_drums.wav", tmp / "drumsep", models)
        tk = run("transkun", tmp / "sw" / "original._sw_mt_0_piano.wav", tmp / "transkun", models)
    per = {j["job"]: round(j["seconds"] / secs, 2) for j in (sw, ds, tk)}
    return {"device": device(), "secondsPerSecond": per, "peakMB": peak_mb()}


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("job", choices=["sw", "drumsep", "transkun"])
    r.add_argument("input", type=Path)
    r.add_argument("outdir", type=Path)
    r.add_argument("--models", type=Path, required=True)
    o = sub.add_parser("orchestral")
    o.add_argument("input", type=Path)
    o.add_argument("other", type=Path)
    o.add_argument("outdir", type=Path)
    o.add_argument("--ckpt", type=Path, required=True)
    for name in ("download", "selftest"):
        sub.add_parser(name).add_argument("--models", type=Path, required=True)
    sub.add_parser("device")
    a = ap.parse_args()
    try:
        if a.cmd == "run":
            say(done=run(a.job, a.input, a.outdir, a.models))
        elif a.cmd == "orchestral":
            from local.orchestral import run as run_orchestral

            say(done=run_orchestral(a.input, a.other, a.outdir, a.ckpt, say))
        elif a.cmd == "download":
            say(done=download(a.models))
        elif a.cmd == "selftest":
            say(done=selftest(a.models))
        else:
            say(done={"device": device()})
    except Exception as e:  # noqa: BLE001 (reported to the app as its message)
        say(error=f"{type(e).__name__}: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
