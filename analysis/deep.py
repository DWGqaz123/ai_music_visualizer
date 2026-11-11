"""Deep layer of the desktop app: the offline pipeline on any song, in a work folder.

The app (desktop/deep/) calls it in two steps around the MVSEP jobs it runs itself:

  uv run python deep.py prepare <work> <id> <input audio>
      decode the input (mp3 / m4a / flac / wav) to <work>/songs/<id>/original.flac (ffmpeg): MVSEP gets
      this file, so the stems line up with it sample for sample
  uv run python deep.py compute <work> <id> --tier lite|hq [--export] [--title T] [--artist A]
      with the MVSEP downloads in <work>/songs/<id>/stems/mvsep/<job>/: write <work>/config/<id>.json
      from config/default-song.json, then ingest -> finalize -> features -> events (-> export, web
      audio for stem mute / solo). A part that is missing is left out (no transcription: no piano notes;
      no DrumSep: no drum pieces) and listed in deep.json, and the app falls back to its instant layer
      for that module.

Progress: one JSON object per line on stdout ({"stage": ..., ...}); the last one is {"done": true, ...}.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def say(**kw):
    print(json.dumps(kw), flush=True)


def prepare(work: Path, song_id: str, src: Path) -> None:
    song = work / "songs" / song_id
    song.mkdir(parents=True, exist_ok=True)
    out = song / "original.flac"
    say(stage="prepare", input=src.name)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(src), "-ar", "44100", "-ac", "2", "-sample_fmt", "s16", str(out)], check=True)
    import soundfile as sf

    info = sf.info(out)
    say(done=True, file=str(out), seconds=round(info.duration, 2))


def build_config(work: Path, song_id: str, tier: str, title: str, artist: str) -> tuple[dict, list[str]]:
    """the song's config from the generic one; returns it and the parts that are missing"""
    base = json.loads((HERE.parent / "config" / "default-song.json").read_text())
    t = base.pop("deep")["tiers"][tier]
    base.pop("_comment", None)
    conf = {**base, "id": song_id, "title": title, "artist": artist, "deep": {"tier": tier}}
    mvsep = work / "songs" / song_id / "stems" / "mvsep"
    missing = []
    stems = []
    for stem in conf["stems"]:
        stem = dict(stem)
        if stem["id"] in t["sources"]:
            src = t["sources"][stem["id"]]
            job = src.split("/")[1]
            if not (mvsep / job).is_dir():
                missing.append(stem["id"])
                continue
            stem["source"] = src
        if "pieces" in stem and not (mvsep / "drumsep").is_dir():
            missing.append("drum pieces")
            stem.pop("pieces")
            stem.pop("eventFields", None)
            stem.pop("pieceOnset", None)
        if "transcription" in stem and not list((mvsep / "transkun").glob("*.mid*")):
            missing.append("piano transcription")
            stem.pop("transcription")
        stems.append(stem)
    conf["stems"] = stems
    (work / "config").mkdir(parents=True, exist_ok=True)
    (work / "config" / f"{song_id}.json").write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n")
    return conf, missing


def compute(work: Path, song_id: str, tier: str, export: bool, title: str, artist: str) -> None:
    # the pipeline modules read these when imported
    os.environ["SOUNDSCAPE_SONGS_DIR"] = str(work / "songs")
    os.environ["SOUNDSCAPE_CONFIG_DIR"] = str(work / "config")
    sys.path.insert(0, str(HERE))
    t0 = time.time()
    times = {}

    def step(name, fn):
        say(stage=name)
        t = time.time()
        fn()
        times[name] = round(time.time() - t, 1)

    conf, missing = build_config(work, song_id, tier, title, artist)
    song = work / "songs" / song_id
    import events
    import export as export_mod
    import features
    import finalize
    import ingest_mvsep

    step("ingest", lambda: ingest_mvsep.main(song_id))
    step("finalize", lambda: finalize.main(song_id))
    midi = sorted((song / "stems" / "mvsep" / "transkun").glob("*.mid*"))
    if midi:
        shutil.copy(midi[0], song / "final" / "piano.transkun.mid")
    step("features", lambda: features.main(song_id))
    step("events", lambda: events.main(song_id))
    if export:
        step("export", lambda: export_mod.main(song_id))
        for wav in (song / "web").glob("*.wav"):
            wav.unlink()  # the app plays the compressed copies
    summary = {"id": song_id, "tier": tier, "missing": missing, "stems": [s["id"] for s in conf["stems"]],
               "seconds": times, "totalSeconds": round(time.time() - t0, 1)}
    (song / "features" / "deep.json").write_text(json.dumps(summary, indent=1))
    say(done=True, **summary)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("work", type=Path)
    a.add_argument("id")
    a.add_argument("input", type=Path)
    c = sub.add_parser("compute")
    c.add_argument("work", type=Path)
    c.add_argument("id")
    c.add_argument("--tier", choices=["lite", "hq"], default="lite")
    c.add_argument("--export", action="store_true")
    c.add_argument("--title", default="")
    c.add_argument("--artist", default="")
    args = p.parse_args()
    try:
        if args.cmd == "prepare":
            prepare(args.work, args.id, args.input)
        else:
            compute(args.work, args.id, args.tier, args.export, args.title, args.artist)
    except Exception as err:  # the app shows this message
        say(error=f"{type(err).__name__}: {err}")
        sys.exit(1)
