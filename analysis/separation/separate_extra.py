"""Extra separations with python-audio-separator (runs in this isolated uv env).

  sw       BS-Roformer-SW (6 stems) on the original mix   -> songs/<id>/stems/sw/<stem>.wav
  drumsep  MDX23C DrumSep on a drum stem                  -> songs/<id>/stems/drumsep/<piece>.wav

Usage:
  uv run python separate_extra.py stop-this-flame sw
  uv run python separate_extra.py stop-this-flame drumsep [--drums stems/drums.wav]
"""

import argparse
import json
import re
import sys
import time
from pathlib import Path

from audio_separator.separator import Separator

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from separation_io import use_float_output  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
MODEL_DIR = Path.home() / ".cache" / "audio-separator-models"
MODELS = {
    "sw": "BS-Roformer-SW.ckpt",
    "drumsep": "MDX23C-DrumSep-aufr33-jarredou.ckpt",
}


def run(song_id: str, job: str, drums: str) -> None:
    song = ROOT / "songs" / song_id
    src = song / "original.flac" if job == "sw" else song / drums
    out = song / "stems" / job
    out.mkdir(parents=True, exist_ok=True)

    sep = Separator(output_dir=str(out), output_format="WAV", sample_rate=44100,
                    model_file_dir=str(MODEL_DIR))
    sep.load_model(model_filename=MODELS[job])
    use_float_output(sep)
    t0 = time.time()
    files = sep.separate(str(src))
    elapsed = time.time() - t0

    stems = []
    for f in files:
        path = out / Path(f).name
        m = re.search(r"_\(([^)]+)\)", path.name)
        name = m.group(1).lower().replace(" ", "_") if m else path.stem
        path.rename(out / f"{name}.wav")
        stems.append(name)
    info = {"model": MODELS[job], "input": str(src.relative_to(song)), "stems": stems,
            "seconds": round(elapsed, 1)}
    (out / "separation.json").write_text(json.dumps(info, indent=2))
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    p.add_argument("job", choices=list(MODELS))
    p.add_argument("--drums", default="stems/drums.wav")
    a = p.parse_args()
    run(a.song_id, a.job, a.drums)
