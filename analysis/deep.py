"""Deep layer of the desktop app: the offline pipeline on any song, in a work folder.

The app (desktop/deep/) calls it in two steps around the MVSEP jobs it runs itself:

  uv run python deep.py prepare <work> <id> <input audio>
      decode the input (mp3 / m4a / flac / wav) to <work>/songs/<id>/original.flac (ffmpeg): MVSEP gets
      this file, so the stems line up with it sample for sample
  uv run python deep.py detect <work> <id> --tier lite|hq
      after the first MVSEP jobs (SW; on hq also the dedicated vocals / drums / bass): ingest them, measure
      each SW stem against the mix (routing.py) and write <work>/songs/<id>/routing.json: which instruments
      are there, which further jobs to run (DrumSep only with drums, Transkun only with piano) and which
      stem drives each role. The last line lists the jobs: {"done": true, "jobs": [...], ...}
  uv run python deep.py compute <work> <id> --tier lite|hq [--export] [--title T] [--artist A]
      with the MVSEP downloads in <work>/songs/<id>/stems/mvsep/<job>/: write <work>/config/<id>.json
      from config/default-song.json and routing.json (a role without its instrument is left out and listed
      in deep.json as missing: the app uses its instant layer for the mountain and the beams there; the
      piano rings come from the remainder or stay dark, the vocal ring stays still), then ingest ->
      finalize -> features -> events (-> export: web audio for stem mute / solo).

  uv run python deep.py split <input> <out dir> [--target 30] [--max-parts 7] [--overlap 3]
  uv run python deep.py join <plan.json> <parts dir> <out dir> --tag sw --ref vocals,bass,...
      a long MVSEP job sent as overlapping parts side by side and joined back (chunks.py)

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


def load_base() -> dict:
    return json.loads((HERE.parent / "config" / "default-song.json").read_text())


def env_for(work: Path) -> None:
    # the pipeline modules read these when imported
    os.environ["SOUNDSCAPE_SONGS_DIR"] = str(work / "songs")
    os.environ["SOUNDSCAPE_CONFIG_DIR"] = str(work / "config")
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))


def detect(work: Path, song_id: str, tier: str) -> None:
    """measure the SW stems, decide the further jobs and the roles; writes routing.json"""
    env_for(work)
    t0 = time.time()
    base = load_base()
    t = base["deep"]["tiers"][tier]
    song = work / "songs" / song_id
    # ingest needs a config for the song: the generic one is enough here
    (work / "config").mkdir(parents=True, exist_ok=True)
    (work / "config" / f"{song_id}.json").write_text(json.dumps({**{k: v for k, v in base.items() if k != "deep"}, "id": song_id}))
    say(stage="detect")
    import ingest_mvsep
    import routing
    import soundfile as sf

    ingest_mvsep.main(song_id)
    mix, sr = sf.read(song / "original.flac", dtype="float32", always_2d=True)
    sw = song / "stems" / "mvsep" / "sw"
    stems = {}
    for name in ["vocals", "bass", "drums", "guitar", "piano", "other"]:
        f = sw / f"{name}.wav"
        if f.exists():
            stems[name] = sf.read(f, dtype="float32", always_2d=True)[0].mean(axis=1)
    if not stems:
        raise RuntimeError("detect: no SW stems (stems/mvsep/sw)")
    a = base["analysis"]
    cfg = {k: v for k, v in base["deep"].get("routing", {}).items() if not k.startswith("_")}
    measured = routing.measure(stems, mix.mean(axis=1), sr, a["nFft"], a["hop"], cfg)
    conditional = [j["name"] for j in t["jobs"] if j.get("when")]
    p = routing.plan(measured, conditional, cfg)
    out = {"tier": tier, "thresholds": {**routing.DEFAULTS, **cfg}, "stems": measured,
           **p, "skipped": [j for j in conditional if j not in p["jobs"]], "summary": routing.summary(p["roles"]),
           "seconds": round(time.time() - t0, 1)}
    (song / "routing.json").write_text(json.dumps(out, indent=1))
    say(done=True, jobs=p["jobs"], roles=p["roles"], summary=out["summary"], seconds=out["seconds"])


def build_config(work: Path, song_id: str, tier: str, title: str, artist: str) -> tuple[dict, list[str], dict]:
    """the song's config from the generic one and routing.json (deep.py detect): each role from its own
    instrument's stem (the tier's source), a role without one left out (listed as missing: the app's
    instant layer there, or the object stays still); returns it, the missing roles and the routing"""
    base = load_base()
    t = base.pop("deep")["tiers"][tier]
    base.pop("_comment", None)
    conf = {**base, "id": song_id, "title": title, "artist": artist, "deep": {"tier": tier}}
    route = json.loads((work / "songs" / song_id / "routing.json").read_text())
    missing = []
    stems = []
    for stem in conf["stems"]:
        stem = dict(stem)
        sid = stem["id"]
        lead = stem.pop("leadPitch", None)
        if sid in t["sources"]:
            role = route["roles"].get(sid, {})
            if role.get("instrument") != sid:
                # no instrument for this role; the guitar has no fallback (no string ring). The piano
                # role played by the remainder: `other` gets the rings below
                if sid != "guitar":
                    missing.append(sid)
                continue
            stem["source"] = t["sources"][sid]
            if role.get("lead") and lead:
                stem["lead"] = True
                stem["pitch"] = lead  # instrumental music: the strings follow the guitar's pitch
        if sid == "other" and route["roles"].get("piano", {}).get("instrument") == "other":
            # the piano rings from the remainder's pitch classes
            piano = next(s for s in base["stems"] if s["id"] == "piano")
            stem["chroma"] = {**piano["chroma"], "rings": True}
        stems.append(stem)
    conf["stems"] = stems
    (work / "config").mkdir(parents=True, exist_ok=True)
    (work / "config" / f"{song_id}.json").write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n")
    return conf, missing, route


def compute(work: Path, song_id: str, tier: str, export: bool, title: str, artist: str) -> None:
    env_for(work)
    t0 = time.time()
    times = {}

    def step(name, fn):
        say(stage=name)
        t = time.time()
        fn()
        times[name] = round(time.time() - t, 1)

    conf, missing, route = build_config(work, song_id, tier, title, artist)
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
    import soundfile as sf

    minutes = sf.info(song / "original.flac").duration / 60
    ran = sorted(d.name for d in (song / "stems" / "mvsep").iterdir() if d.is_dir() and "." not in d.name)
    # standard MVSEP models: about 1 credit per minute of audio per job
    summary["routing"] = {**{k: route.get(k) for k in ("stems", "roles", "present", "skipped", "summary", "thresholds", "hidden")},
                          "detectSeconds": route["seconds"], "jobsRun": ran, "creditsEstimate": round(minutes * len(ran), 1)}
    (song / "features" / "deep.json").write_text(json.dumps(summary, indent=1))
    say(done=True, **summary)


def split_cmd(src: Path, out: Path, target: float, max_parts: int, overlap: float) -> None:
    import chunks

    plan = chunks.split(src, out, target, max_parts, overlap)
    say(done=True, parts=[{k: q[k] for k in ("index", "file", "start", "end")} for q in plan["parts"]], sr=plan["sr"], frames=plan["frames"])


def join_cmd(plan: Path, parts: Path, out: Path, tag: str, ref: str) -> None:
    import chunks

    t = time.time()
    r = chunks.join(plan, parts, out, tag, [x for x in ref.split(",") if x])
    say(done=True, **r, seconds=round(time.time() - t, 1))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("split")
    s.add_argument("input", type=Path)
    s.add_argument("out", type=Path)
    s.add_argument("--target", type=float, default=30.0)
    s.add_argument("--max-parts", type=int, default=7)
    s.add_argument("--overlap", type=float, default=3.0)
    j = sub.add_parser("join")
    j.add_argument("plan", type=Path)
    j.add_argument("parts", type=Path)
    j.add_argument("out", type=Path)
    j.add_argument("--tag", required=True)
    j.add_argument("--ref", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("work", type=Path)
    a.add_argument("id")
    a.add_argument("input", type=Path)
    d = sub.add_parser("detect")
    d.add_argument("work", type=Path)
    d.add_argument("id")
    d.add_argument("--tier", choices=["lite", "hq"], default="lite")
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
        elif args.cmd == "split":
            split_cmd(args.input, args.out, args.target, args.max_parts, args.overlap)
        elif args.cmd == "join":
            join_cmd(args.plan, args.parts, args.out, args.tag, args.ref)
        elif args.cmd == "detect":
            detect(args.work, args.id, args.tier)
        else:
            compute(args.work, args.id, args.tier, args.export, args.title, args.artist)
    except Exception as err:  # the app shows this message
        say(error=f"{type(err).__name__}: {err}")
        sys.exit(1)
