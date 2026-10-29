"""MVSEP API client (https://mvsep.com/full_api). API key: MVSEP_API_KEY in <project>/.env.

  uv run python mvsep.py algorithms [--grep piano]     # list sep_types and their add_opt choices
  uv run python mvsep.py user                           # account info (credits / premium)
  uv run python mvsep.py run <song_id> <sep_type> <out_name> [--opt1 K] [--opt2 K] [--opt3 K]
                         [--input original.flac] [--format flac16]  # submit, poll, download -> songs/<id>/stems/mvsep/<out_name>/
"""

import argparse
import json
import re
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
API = "https://mvsep.com/api"
OUTPUT_FORMATS = {"mp3": 0, "wav16": 1, "flac16": 2, "m4a": 3, "wav32": 4, "flac24": 5}  # flac24/wav32 premium-only


def api_key() -> str:
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("MVSEP_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("MVSEP_API_KEY not found in .env")


def algorithms(grep: str | None) -> None:
    algos = requests.get(f"{API}/app/algorithms", timeout=60).json()
    for a in sorted(algos, key=lambda a: a["render_id"]):
        desc = " ".join(d.get("short_description", "") for d in a.get("algorithm_descriptions", []) if d.get("lang") == "en")
        text = f"{a['name']} {desc} " + json.dumps(a.get("algorithm_fields", []))
        if grep and not re.search(grep, text, re.I):
            continue
        print(f"[{a['render_id']}] {a['name']}  (orientation={a.get('orientation')}, price={a.get('price_coefficient')})")
        for f in a.get("algorithm_fields", []):
            opts = f.get("options")
            opts = json.loads(opts) if isinstance(opts, str) else opts
            print(f"    {f['name']} '{f.get('text')}' default={f.get('default_key')}")
            for k, v in (opts or {}).items():
                if not grep or re.search(grep, f"{v}", re.I) or len(opts) <= 12:
                    print(f"        {k}: {v}")


def user() -> None:
    r = requests.get(f"{API}/app/user", params={"api_token": api_key()}, timeout=60).json()
    data = r.get("data", r)
    keep = {k: v for k, v in data.items() if k not in ("api_token", "email", "name", "id")}
    print(json.dumps(keep, indent=1, ensure_ascii=False))


def run(song_id, sep_type, out_name, opts, input_rel, fmt) -> None:
    song = ROOT / "songs" / song_id
    src = song / input_rel
    out = song / "stems" / "mvsep" / out_name
    out.mkdir(parents=True, exist_ok=True)
    form = {"api_token": api_key(), "sep_type": str(sep_type), "output_format": str(OUTPUT_FORMATS[fmt])}
    form.update({k: str(v) for k, v in opts.items() if v is not None})
    for attempt in range(40):  # non-premium: one job at a time; wait for the previous one to clear
        with open(src, "rb") as f:
            r = requests.post(f"{API}/separation/create", data=form, files={"audiofile": (src.name, f)}, timeout=600).json()
        if r.get("success") or "unprocessed file in queue" not in json.dumps(r):
            break
        print("  previous job still queued, retrying in 30 s", flush=True)
        time.sleep(30)
    if not r.get("success"):
        raise SystemExit(f"create failed: {r.get('data', r)}")
    job = r["data"]["hash"]
    print(f"submitted {src.name} sep_type={sep_type} {opts} -> {job}")

    t0 = time.time()
    while True:
        s = requests.get(f"{API}/separation/get", params={"hash": job}, timeout=60).json()
        st = s.get("status")
        if st == "done":
            break
        if st in ("failed", "not_found") or not s.get("success", True):
            raise SystemExit(f"job {st}: {s.get('data', {}).get('message')}")
        d = s.get("data", {})
        print(f"  {int(time.time() - t0):4d}s {st} {d.get('current_order', '')}/{d.get('queue_count', '')}", flush=True)
        time.sleep(15)

    data = s["data"]
    for fobj in data["files"]:
        url = fobj["url"]
        name = re.sub(r"[^\w.\-()]+", "_", fobj.get("download") or url.rsplit("/", 1)[-1])
        with requests.get(url, stream=True, timeout=600) as resp:
            resp.raise_for_status()
            with open(out / name, "wb") as fh:
                for chunk in resp.iter_content(1 << 20):
                    fh.write(chunk)
        print(f"  saved {out / name}")
    meta = {"hash": job, "sep_type": sep_type, "opts": opts, "input": input_rel, "format": fmt,
            "algorithm": data.get("algorithm"), "algorithm_description": data.get("algorithm_description"),
            "files": [f.get("download") for f in data["files"]], "seconds": round(time.time() - t0)}
    (out / "mvsep.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False))
    print(json.dumps(meta, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("algorithms")
    a.add_argument("--grep")
    sub.add_parser("user")
    r = sub.add_parser("run")
    r.add_argument("song_id")
    r.add_argument("sep_type", type=int)
    r.add_argument("out_name")
    r.add_argument("--input", default="original.flac")
    r.add_argument("--format", default="flac16", choices=list(OUTPUT_FORMATS))
    for i in (1, 2, 3):
        r.add_argument(f"--opt{i}")
    args = p.parse_args()
    if args.cmd == "algorithms":
        algorithms(args.grep)
    elif args.cmd == "user":
        user()
    else:
        run(args.song_id, args.sep_type, args.out_name,
            {"add_opt1": args.opt1, "add_opt2": args.opt2, "add_opt3": args.opt3}, args.input, args.format)
