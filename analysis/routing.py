"""Deep layer, per-song routing: which instruments a song really has, which further MVSEP jobs are worth
running, and which stem drives each visual role. Pure functions (numpy only), called by deep.py detect.

Separation models do not recognise instruments: SW always gives six stems, and a stem for an instrument
the song does not have is near silence or leakage from another stem. For every SW stem:
  levelDb      RMS relative to the mix RMS
  activeFrac   share of frames (same frames as the features: nFft / hop) louder than the mix RMS + gateDb
  leak         its 0.5 s dB envelope follows another, louder stem (correlation >= leakCorr) and it is at
               least leakDb quieter: what the model let through, not an instrument
present = levelDb >= minLevelDb and activeFrac >= minActive and not a leak.

Roles keep their stem names, so the garden code does not change much. Every instrument drives its own
object only (2026-11-11: the guitar has its own element and no longer stands in for the piano):
  bass    the mountain     bass
  drums   the beams        drums (pieces: DrumSep, only when drums are present)
  vocals  the vocal ring   vocals
  piano   the piano rings  piano (notes: Transkun, only when piano is present) -> other's pitch classes
  guitar  the string ring  guitar; `lead` when the song has no vocals (the strings follow its pitch)
  vocals2 the second vocal ring, in a duet of a man and a woman (task 2026-11-12): the vocals split into
          a male and a female stem (MVSEP sep_type 57, job `gender`), run when the song info names two
          singers (duet_hint) or on request; when both are heard and neither is the other's leakage
          (duet), `vocals` is the one heard longer and `vocals2` the other, in place of the vocals stem
A role with no instrument is left out: the app uses its instant layer there, the string ring is not
shown. A guitar that is present but quieter than guitarShowDb is not shown either (too close to the
threshold: a wrong guess would make the strings flicker with leakage). Stems not used by a role fall
into `other` (the mix minus every other stem), so the stems still add up to the mix.
"""

import re

import numpy as np

DEFAULTS = {
    "gateDb": -40.0,
    "minLevelDb": -30.0,
    "minActive": 0.10,
    "leakCorr": 0.8,
    "leakDb": 10.0,
    "envSec": 0.5,
    # the string ring: a guitar between guitarNearDb and guitarShowDb is not shown ("near the threshold")
    "guitarNearDb": -35.0,
    "guitarShowDb": -25.0,
    "duetAuto": True,  # split the vocals by gender when the song info names two singers
}

# two singers in the song info: several artists, or a featuring / duet word in the title
ARTIST_SPLIT = re.compile(r"\s*(?:/|&|,|，|、|\bx\b|\bX\b|和)\s*")
DUET_WORDS = re.compile(r"\b(?:feat\.?|ft\.?|duet)(?:\b|\s)|合唱|对唱|對唱", re.IGNORECASE)


def duet_hint(title: str = "", artist: str = "") -> str | None:
    """why the song may be a duet (the gender split is worth running), or None"""
    names = [a for a in ARTIST_SPLIT.split(artist or "") if a.strip()]
    if len(names) >= 2:
        return f"two artists in the song info ({' / '.join(names[:3])})"
    m = DUET_WORDS.search(title or "")
    if m:
        return f"“{m.group(0).strip()}” in the title"
    return None


def duet(measured: dict) -> dict:
    """measured: measure() of the male and female stems against the mix. A duet when both are present
    (neither too quiet, too rarely heard, nor the other's leakage): {duet, reason, order: [first, second]},
    first = the one heard longer (the vocal ring), second = the other (vocal ring 2)."""
    m, f = measured.get("male"), measured.get("female")
    if not m or not f:
        return {"duet": False, "reason": "no male / female stems"}
    off = [f"{k}: {v['reason']}" for k, v in (("male", m), ("female", f)) if v["verdict"] != "present"]
    if off:
        return {"duet": False, "reason": "; ".join(off)}
    order = sorted(["male", "female"], key=lambda k: -measured[k]["activeFrac"])
    return {"duet": True, "reason": "both heard", "order": order}

ROLES = {
    "bass": ["bass"],
    "drums": ["drums"],
    "vocals": ["vocals"],
    "piano": ["piano", "other"],
    "guitar": ["guitar"],
}
# roles in the order they pick (an instrument drives one role only; `other` is never used up)
ROLE_ORDER = ["bass", "drums", "vocals", "piano", "guitar"]
# the further job a role needs when its own instrument is present
NEEDS = {"drumsep": "drums", "transkun": "piano", "gender": "vocals"}

EPS = 1e-10


def frame_rms(y: np.ndarray, n_fft: int, hop: int) -> np.ndarray:
    """RMS of centred frames (as librosa.feature.rms with center=True, constant padding)."""
    pad = n_fft // 2
    y = np.pad(y.astype(np.float64), (pad, pad))
    n = 1 + (len(y) - n_fft) // hop
    c = np.concatenate([[0.0], np.cumsum(y * y)])
    starts = np.arange(n) * hop
    return np.sqrt(np.maximum(c[starts + n_fft] - c[starts], 0.0) / n_fft)


def smooth(x: np.ndarray, frames: int) -> np.ndarray:
    if frames <= 1:
        return x
    c = np.concatenate([[0.0], np.cumsum(x)])
    half = frames // 2
    i = np.arange(len(x))
    lo = np.maximum(i - half, 0)
    hi = np.minimum(i + half + 1, len(x))
    return (c[hi] - c[lo]) / (hi - lo)


def db(x):
    return 20.0 * np.log10(np.maximum(x, EPS))


def measure(stems: dict, mix: np.ndarray, sr: int, n_fft: int = 2048, hop: int = 512, cfg: dict | None = None) -> dict:
    """stems: name -> mono samples (same rate and start as mix). Returns name -> measurements + verdict."""
    cfg = {**DEFAULTS, **(cfg or {})}
    mix_db = float(db(np.sqrt(np.mean(mix.astype(np.float64) ** 2))))
    gate = mix_db + cfg["gateDb"]
    env_frames = max(1, int(round(cfg["envSec"] * sr / hop)))
    out = {}
    env = {}
    for name, y in stems.items():
        y = y[: len(mix)]
        level = float(db(np.sqrt(np.mean(y.astype(np.float64) ** 2)))) - mix_db
        f = db(frame_rms(y, n_fft, hop))
        env[name] = smooth(f, env_frames)
        out[name] = {"levelDb": round(level, 1), "activeFrac": round(float(np.mean(f > gate)), 3)}
    for name, m in out.items():
        # the louder stem this one follows most closely, if any
        best = None
        for other, o in out.items():
            if other == name or o["levelDb"] - m["levelDb"] < cfg["leakDb"]:
                continue
            a, b = env[name], env[other]
            if np.std(a) < 1e-6 or np.std(b) < 1e-6:
                continue
            r = float(np.corrcoef(a, b)[0, 1])
            if r >= cfg["leakCorr"] and (best is None or r > best[1]):
                best = (other, r)
        if best:
            m["leakOf"] = best[0]
            m["leakCorr"] = round(best[1], 3)
        if m["levelDb"] < cfg["minLevelDb"]:
            m["verdict"], m["reason"] = "absent", f"too quiet ({m['levelDb']} dB < {cfg['minLevelDb']} dB)"
        elif m["activeFrac"] < cfg["minActive"]:
            m["verdict"], m["reason"] = "absent", f"too rarely heard ({m['activeFrac']:.0%} < {cfg['minActive']:.0%} of the time)"
        elif best:
            m["verdict"], m["reason"] = "leak", f"leakage of {best[0]} (envelope correlation {best[1]:.2f}, {out[best[0]]['levelDb'] - m['levelDb']:.0f} dB quieter)"
        else:
            m["verdict"], m["reason"] = "present", "present"
    return out


def plan(measured: dict, jobs: list[str], cfg: dict | None = None, hint: str | None = None) -> dict:
    """measured: from measure(); jobs: the tier's conditional jobs (drumsep / transkun).
    Returns { present, roles: role -> {instrument, lead?} (only roles with an instrument), jobs: to run,
    hidden: instrument -> why a present one drives nothing }."""
    cfg = {**DEFAULTS, **(cfg or {})}
    present = [k for k, m in measured.items() if m["verdict"] == "present"]
    hidden = {}
    g = measured.get("guitar")
    near = g is not None and "levelDb" in g and cfg["guitarNearDb"] <= g["levelDb"] < cfg["guitarShowDb"]
    if near and (g["verdict"] == "present" or g.get("reason", "").startswith("too quiet")):
        hidden["guitar"] = f"near the threshold ({g['levelDb']} dB, the strings show from {cfg['guitarShowDb']:g} dB)"
        g["reason"] = hidden["guitar"]
    roles = {}
    used = set()
    for role in ROLE_ORDER:
        for inst in ROLES[role]:
            if inst == "other":
                # the remainder keeps its own stem too (it is not used up); only when it has something
                if "other" in present:
                    roles[role] = {"instrument": "other"}
                break
            if inst in present and inst not in used and inst not in hidden:
                roles[role] = {"instrument": inst}
                used.add(inst)
                break
    if "guitar" in roles and "vocals" not in roles:
        roles["guitar"]["lead"] = True  # instrumental music: the guitar is the lead
    run = [j for j in jobs if NEEDS.get(j) and roles.get(NEEDS[j], {}).get("instrument") == NEEDS[j]]
    # the gender split: only with vocals and a reason to think two singers sing (hint), when allowed
    if "gender" in run and not (hint and cfg["duetAuto"]):
        run.remove("gender")
    return {"present": present, "roles": roles, "jobs": run, "hidden": hidden, "duetHint": hint if "gender" in run else None}


def summary(roles: dict) -> str:
    """'vocals · drums · bass · piano · guitar', 'drums · bass · guitar (lead)', 'female vocals · male vocals ·
    drums · …' for the Deep panel."""
    parts = []
    for role in ["vocals", "vocals2", "drums", "bass", "piano", "guitar"]:
        r = roles.get(role, {})
        inst = r.get("instrument")
        if inst is None:
            continue
        parts.append(f"{inst} (lead)" if r.get("lead") else inst if inst == role or role.startswith("vocals") else f"{inst} (for {role})")
    return " · ".join(parts) if parts else "nothing separated: instant layer"
