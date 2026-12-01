"""Deep layer of the desktop app: the offline pipeline on any song, in a work folder.

The app (desktop/deep/) calls it in two steps around the MVSEP jobs it runs itself:

  uv run python deep.py prepare <work> <id> <input audio>
      decode the input (mp3 / m4a / flac / wav) to <work>/songs/<id>/original.flac (ffmpeg): MVSEP gets
      this file, so the stems line up with it sample for sample
  uv run python deep.py detect <work> <id> --tier lite|hq [--title T] [--artist A]
      after the first MVSEP jobs (SW; on hq also the dedicated vocals / drums / bass): ingest them, measure
      each SW stem against the mix (routing.py) and write <work>/songs/<id>/routing.json: which instruments
      are there, which further jobs to run (DrumSep only with drums, Transkun only with piano, the gender
      split only with vocals and two singers named in the song info) and which stem drives each role. The last line lists the jobs: {"done": true, "jobs": [...], ...}
  uv run python deep.py compute <work> <id> --tier lite|hq [--export] [--title T] [--artist A]
      with the MVSEP downloads in <work>/songs/<id>/stems/mvsep/<job>/: write <work>/config/<id>.json
      from config/default-song.json and routing.json (a role without its instrument is left out and listed
      in deep.json as missing: the app uses its instant layer for the mountain and the beams there; the
      piano rings come from the remainder or stay dark, the vocal ring stays still), then ingest ->
      finalize -> features -> events (-> export: web audio for stem mute / solo).

  uv run python deep.py duet-prep <work> <id> --cache <song cache> --mix <mix.m4a> --vocals <vocals.m4a>
  uv run python deep.py duet-apply <work> <id> --cache <song cache> [--web <its web stems>]
      a song analysed before, its two singers split afterwards (the Deep panel's "Split two singers"): from
      the kept web stems, the gender split only; its stems' features replace the vocals' in the cached
      analysis (nothing else is computed again or paid again)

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

from format_version import ANALYSIS_SCHEMA_VERSION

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


def ingest_generic(work: Path, song_id: str, base: dict) -> None:
    """ingest the MVSEP downloads so far; ingest needs a config for the song: the generic one is enough"""
    (work / "config").mkdir(parents=True, exist_ok=True)
    (work / "config" / f"{song_id}.json").write_text(json.dumps({**{k: v for k, v in base.items() if k != "deep"}, "id": song_id}))
    import ingest_mvsep

    ingest_mvsep.main(song_id)


def routing_cfg(base: dict) -> dict:
    return {k: v for k, v in base["deep"].get("routing", {}).items() if not k.startswith("_")}


def detect(work: Path, song_id: str, tier: str, title: str = "", artist: str = "") -> None:
    """measure the SW stems, decide the further jobs and the roles; writes routing.json"""
    env_for(work)
    t0 = time.time()
    base = load_base()
    t = base["deep"]["tiers"][tier]
    song = work / "songs" / song_id
    say(stage="detect")
    import routing
    import soundfile as sf

    ingest_generic(work, song_id, base)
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
    cfg = routing_cfg(base)
    measured = routing.measure(stems, mix.mean(axis=1), sr, a["nFft"], a["hop"], cfg)
    conditional = [j["name"] for j in t["jobs"] if j.get("when")]
    p = routing.plan(measured, conditional, cfg, routing.duet_hint(title, artist))
    out = {"tier": tier, "thresholds": {**routing.DEFAULTS, **cfg}, "stems": measured,
           **p, "skipped": [j for j in conditional if j not in p["jobs"]], "summary": routing.summary(p["roles"]),
           "seconds": round(time.time() - t0, 1)}
    (song / "routing.json").write_text(json.dumps(out, indent=1))
    say(done=True, jobs=p["jobs"], roles=p["roles"], summary=out["summary"], duetHint=p["duetHint"], seconds=out["seconds"],
        otherPresent=measured.get("other", {}).get("verdict") == "present")


GENDERS = {"male vocals": "male", "female vocals": "female"}


def decide_duet(work: Path, song_id: str, mix=None, sr=None) -> dict:
    """after the gender split: measure the male and female stems against the mix; a duet puts them in the
    vocals / vocals2 roles. Updates and returns routing.json."""
    import routing
    import soundfile as sf

    base = load_base()
    song = work / "songs" / song_id
    ingest_generic(work, song_id, base)
    if mix is None:
        mix, sr = sf.read(song / "original.flac", dtype="float32", always_2d=True)
        mix = mix.mean(axis=1)
    g = song / "stems" / "mvsep" / "gender"
    stems = {k: sf.read(g / f"{k}.wav", dtype="float32", always_2d=True)[0].mean(axis=1) for k in ("male", "female") if (g / f"{k}.wav").exists()}
    a = base["analysis"]
    measured = routing.measure(stems, mix, sr, a["nFft"], a["hop"], routing_cfg(base))
    d = routing.duet(measured)
    rfile = song / "routing.json"
    route = json.loads(rfile.read_text())
    route["duet"] = {**d, "stems": measured}
    if d["duet"]:
        first, second = d["order"]
        route["roles"]["vocals"] = {"instrument": f"{first} vocals"}
        route["roles"]["vocals2"] = {"instrument": f"{second} vocals"}
        route["summary"] = routing.summary(route["roles"])
    rfile.write_text(json.dumps(route, indent=1))
    return route


def build_config(work: Path, song_id: str, tier: str, title: str, artist: str, orchestral: bool = False) -> tuple[dict, list[str], dict]:
    """the song's config from the generic one and routing.json (deep.py detect): each role from its own
    instrument's stem (the tier's source), a role without one left out (listed as missing: the app's
    instant layer there, or the object stays still); returns it, the missing roles and the routing"""
    base = load_base()
    deep = base.pop("deep")
    t = deep["tiers"][tier]
    base.pop("_comment", None)
    conf = {**base, "id": song_id, "title": title, "artist": artist, "deep": {"tier": tier}}
    route = json.loads((work / "songs" / song_id / "routing.json").read_text())
    families = []
    if orchestral:
        result = work / "songs" / song_id / "stems/orchestral/result.json"
        route["orchestral"] = json.loads(result.read_text())
        allowed = deep["local"]["orchestral"]["families"]
        families = [name for name in allowed if name in route["orchestral"]["families"]]
    missing = []
    stems = []
    for stem in conf["stems"]:
        stem = dict(stem)
        sid = stem["id"]
        lead = stem.pop("leadPitch", None)
        after = None  # a stem that follows this one (the second singer)
        if sid in t["sources"]:
            role = route["roles"].get(sid, {})
            inst = role.get("instrument")
            if inst != sid and not (sid == "vocals" and inst in GENDERS):
                # no instrument for this role; the guitar has no fallback (no string ring). The piano
                # role played by the remainder: `other` gets the rings below
                if sid != "guitar":
                    missing.append(sid)
                continue
            stem["source"] = f"mvsep/gender/{GENDERS[inst]}" if inst in GENDERS else t["sources"][sid]
            if inst in GENDERS:
                stem["instrument"] = inst
                # the second singer: a vocal stem like the first
                second = route["roles"]["vocals2"]["instrument"]
                after = {**stem, "source": f"mvsep/gender/{GENDERS[second]}", "instrument": second, "id": "vocals2"}
            if role.get("lead") and lead:
                stem["lead"] = True
                stem["pitch"] = lead  # instrumental music: the strings follow the guitar's pitch
        if sid == "other" and route["roles"].get("piano", {}).get("instrument") == "other":
            # the piano rings from the remainder's pitch classes
            piano = next(s for s in base["stems"] if s["id"] == "piano")
            stem["chroma"] = {**piano["chroma"], "rings": True}
        if sid == "other" and families:
            # Keep the existing visual features of Other on its full signal.
            stem["featureSource"] = ["final/other", *[f"final/{name}" for name in families]]
            # a family with an element in the garden has its own features (config: deep.local.orchestral.features)
            extra = deep["local"]["orchestral"].get("features", {})
            stems.extend({"id": name, "source": f"orchestral/{name}", "role": "audio", "env": stem["env"], **extra.get(name, {})} for name in families)
        stems.append(stem)
        if after:
            stems.append(after)
    conf["stems"] = stems
    (work / "config").mkdir(parents=True, exist_ok=True)
    (work / "config" / f"{song_id}.json").write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n")
    return conf, missing, route


def compute(work: Path, song_id: str, tier: str, export: bool, title: str, artist: str, orchestral: bool = False) -> None:
    env_for(work)
    t0 = time.time()
    times = {}

    def step(name, fn):
        say(stage=name)
        t = time.time()
        fn()
        times[name] = round(time.time() - t, 1)

    song = work / "songs" / song_id
    if (song / "stems" / "mvsep" / "gender").is_dir():
        step("duet", lambda: decide_duet(work, song_id))
    conf, missing, route = build_config(work, song_id, tier, title, artist, orchestral)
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
    summary = {"schemaVersion": ANALYSIS_SCHEMA_VERSION, "id": song_id, "tier": tier, "missing": missing, "stems": [s["id"] for s in conf["stems"]],
               "seconds": times, "totalSeconds": round(time.time() - t0, 1)}
    import soundfile as sf

    minutes = sf.info(song / "original.flac").duration / 60
    jobs = sorted(d for d in (song / "stems" / "mvsep").iterdir() if d.is_dir() and "." not in d.name)

    def runner(d):  # the app's record of where the job ran (local models: no credits)
        try:
            return json.loads((d / "mvsep.done").read_text()).get("runner", "mvsep")
        except (OSError, ValueError):
            return "mvsep"

    ran = [d.name for d in jobs if runner(d) != "local"]
    local = [d.name for d in jobs if runner(d) == "local"]
    # standard MVSEP models: about 1 credit per minute of audio per job (the local ones: none)
    summary["routing"] = {**{k: route.get(k) for k in ("stems", "roles", "present", "skipped", "summary", "thresholds", "hidden", "duetHint", "duet")},
                          "detectSeconds": route["seconds"], "jobsRun": ran, "jobsLocal": local, "creditsEstimate": round(minutes * len(ran), 1)}
    if orchestral:
        summary["routing"]["orchestral"] = route["orchestral"]
    # the stem strip's names of a duet: "Female vocals → vocal ring", "Male vocals → vocal ring 2"
    summary["instruments"] = {s["id"]: s["instrument"] for s in conf["stems"] if s.get("instrument")}
    (song / "features" / "deep.json").write_text(json.dumps(summary, indent=1))
    say(done=True, **summary)


def decode(src: Path, dest: Path, subtype: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    args = ["-sample_fmt", "s16"] if subtype == "PCM_16" else ["-c:a", "pcm_f32le"]
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(src), "-ar", "44100", "-ac", "2", *args, str(dest)], check=True)


def duet_prep(work: Path, song_id: str, cache: Path, mix: Path, vocals: Path) -> None:
    """the inputs of a later gender split, from a cached analysis with kept web stems"""
    song = work / "songs" / song_id
    say(stage="prepare")
    decode(mix, song / "original.flac", "PCM_16")
    given = song / "stems" / "mvsep" / "given"
    decode(vocals, given / "original._given_vocals.flac", "PCM_16")  # uploaded
    decode(vocals, given / "vocals.wav", "FLOAT")  # the reference the split is scaled to
    summary = json.loads((cache / "features" / "deep.json").read_text())
    route = {**summary["routing"], "seconds": summary["routing"].get("detectSeconds", 0)}
    (song / "routing.json").write_text(json.dumps(route, indent=1))
    say(done=True)


def duet_apply(work: Path, song_id: str, cache: Path, web: Path | None = None) -> None:
    """decide the duet; for a duet, the two singers' features in place of the vocals' in the cached analysis,
    their web stems in place of the vocals stem, and deep.json updated"""
    env_for(work)
    t0 = time.time()
    import numpy as np
    import soundfile as sf

    import features as F

    song = work / "songs" / song_id
    say(stage="duet")
    route = decide_duet(work, song_id)
    feat = cache / "features"
    summary = json.loads((feat / "deep.json").read_text())
    minutes = sf.info(song / "original.flac").duration / 60
    r = summary["routing"]
    r.update({k: route[k] for k in ("roles", "summary", "duet")}, jobsRun=sorted(set(r.get("jobsRun", [])) | {"gender"}),
             creditsEstimate=round(r.get("creditsEstimate", 0) + minutes, 1), duetHint="asked for in the Deep panel")
    if route["duet"]["duet"]:
        say(stage="features")
        manifest = json.loads((feat / "manifest.json").read_text())
        frames, hop, n_fft, gate = manifest["frames"], manifest["hop"], manifest["nFft"], manifest["gateDb"]
        data = np.fromfile(feat / "features.f32", dtype="<f4").reshape(-1, frames)
        vocal_cfg = next(s for s in load_base()["stems"] if s["id"] == "vocals")
        ch = F.Channels(frames)
        stems_meta = {}
        web_wavs = {}
        for sid in ("vocals", "vocals2"):
            gender = GENDERS[route["roles"][sid]["instrument"]]
            y2, sr = sf.read(song / "stems" / "mvsep" / "gender" / f"{gender}.wav", dtype="float32", always_2d=True)
            y2 = y2[: frames * hop]
            y2 = np.pad(y2, ((0, max(0, (frames - 1) * hop - len(y2))), (0, 0)))
            web_wavs[sid] = y2
            y = y2.mean(axis=1)
            resolved = {"source": f"mvsep/gender/{gender}", "instrument": route["roles"][sid]["instrument"]}
            F.level_features(ch, sid, y, sr, hop, n_fft, gate, vocal_cfg, resolved)
            F.pitch_features(ch, sid, y, sr, vocal_cfg["pitch"])
            S, freqs = F.power_spectrogram(y, sr, hop, n_fft, frames)
            F.vocal_as_bands(ch, sid, S, freqs, gate)
            stems_meta[sid] = resolved
        # the cached channels without the old vocals, then the two singers'
        keep = [m for m in manifest["channels"] if m["stem"] != "vocals"]
        rows = [data[m["index"]] for m in keep] + list(ch.data)
        metas = keep + ch.meta
        for i, m in enumerate(metas):
            m["index"] = i
        np.stack(rows).astype("<f4").tofile(feat / "features.f32")
        manifest["channels"] = metas
        manifest["stems"] = {k: v for k, v in manifest["stems"].items() if k != "vocals"} | stems_meta
        manifest["duet"] = F.duet_reference(ch)
        (feat / "manifest.json").write_text(json.dumps(manifest, indent=1))
        summary["stems"] = [s for s in summary["stems"] if s != "vocals"] + ["vocals", "vocals2"]
        summary["instruments"] = {**summary.get("instruments", {}), "vocals": route["roles"]["vocals"]["instrument"], "vocals2": route["roles"]["vocals2"]["instrument"]}
        # the web stems (stem mute / solo), when kept (their own store for NetEase): the two singers in place
        # of the vocals
        web = web or cache / "web"
        if (web / "audio.json").exists():
            say(stage="export")
            import export as E

            codec = E.aac_encoder()
            info = json.loads((web / "audio.json").read_text())
            for sid, y2 in web_wavs.items():
                wav = song / f"{sid}.wav"
                sf.write(wav, y2, sr, subtype="FLOAT")
                E.encode_aac(wav, web / f"{sid}.m4a", codec)
                info["compressed"]["stems"][sid] = f"{sid}.m4a"
            (web / "audio.json").write_text(json.dumps(info, indent=1))
    (feat / "deep.json").write_text(json.dumps(summary, indent=1))
    say(done=True, duet=route["duet"]["duet"], reason=route["duet"]["reason"], summary=route["summary"], seconds=round(time.time() - t0, 1))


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
    dp = sub.add_parser("duet-prep")
    dp.add_argument("work", type=Path)
    dp.add_argument("id")
    dp.add_argument("--cache", type=Path, required=True)
    dp.add_argument("--mix", type=Path, required=True)
    dp.add_argument("--vocals", type=Path, required=True)
    da = sub.add_parser("duet-apply")
    da.add_argument("work", type=Path)
    da.add_argument("id")
    da.add_argument("--cache", type=Path, required=True)
    da.add_argument("--web", type=Path, default=None)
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
    d.add_argument("--title", default="")
    d.add_argument("--artist", default="")
    c = sub.add_parser("compute")
    c.add_argument("--orchestral", action="store_true")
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
        elif args.cmd == "duet-prep":
            duet_prep(args.work, args.id, args.cache, args.mix, args.vocals)
        elif args.cmd == "duet-apply":
            duet_apply(args.work, args.id, args.cache, args.web)
        elif args.cmd == "split":
            split_cmd(args.input, args.out, args.target, args.max_parts, args.overlap)
        elif args.cmd == "join":
            join_cmd(args.plan, args.parts, args.out, args.tag, args.ref)
        elif args.cmd == "detect":
            detect(args.work, args.id, args.tier, args.title, args.artist)
        else:
            compute(args.work, args.id, args.tier, args.export, args.title, args.artist, args.orchestral)
    except Exception as err:  # the app shows this message
        say(error=f"{type(err).__name__}: {err}")
        sys.exit(1)
