"""Inspection plots -> docs/research/<id>-*.png

1. <id>-stems.png : per-stem level / env_fast / env_slow + onsets (excerpt window)
2. <id>-piano.png : piano chroma (fifths order) + tonal direction arg/|T| (full song)

Usage: uv run python report.py stop-this-flame [--start 0 --end 60]
"""

import argparse
import json

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from common import ROOT, load_config, song_dir

NOTE = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]


def load(song_id):
    d = song_dir(song_id) / "features"
    man = json.loads((d / "manifest.json").read_text())
    raw = np.fromfile(d / "features.f32", dtype="<f4").reshape(-1, man["frames"])
    ev = json.loads((d / "events.json").read_text())
    idx = {(c["stem"], c["name"]): c["index"] for c in man["channels"]}
    t = np.arange(man["frames"]) * man["hop"] / man["sampleRate"]
    return man, raw, ev, idx, t


def stems_plot(song_id, start, end, out):
    man, raw, ev, idx, t = load(song_id)
    stems = [s["id"] for s in load_config(song_id)["stems"]]
    w = (t >= start) & (t <= end)
    fig, axes = plt.subplots(len(stems), 1, figsize=(16, 2.2 * len(stems)), sharex=True)
    for ax, sid in zip(axes, stems):
        ax.plot(t[w], raw[idx[sid, "level"]][w], lw=0.5, color="0.7", label="level")
        ax.plot(t[w], raw[idx[sid, "env_fast"]][w], lw=0.8, label="env_fast")
        ax.plot(t[w], raw[idx[sid, "env_slow"]][w], lw=1.4, label="env_slow")
        on = [e for e in ev["onsets"][sid] if start <= e["t"] <= end]
        if sid == "drums":
            ax.vlines([e["t"] for e in on], 0, [e["low"] / 2 for e in on], color="tab:red", lw=0.8, label="low")
            ax.vlines([e["t"] for e in on], 0, [-e["high"] / 2 for e in on], color="tab:purple", lw=0.8, label="high")
            ax.set_ylim(-1.05, 1.05)
        else:
            ax.vlines([e["t"] for e in on], 0, [min(e["strength"], 1) * 0.3 for e in on], color="k", lw=0.5)
            ax.set_ylim(0, 1.05)
        ax.set_ylabel(sid)
        ax.legend(loc="upper right", fontsize=7, ncol=5)
    for b in ev["beats"]["beats"]:
        if start <= b <= end:
            axes[0].axvline(b, color="0.85", lw=0.4, zorder=0)
    axes[-1].set_xlabel("time (s)")
    fig.suptitle(f"{song_id}: stem envelopes and onsets {start:.0f}-{end:.0f} s")
    fig.tight_layout()
    fig.savefig(out, dpi=110)


def piano_plot(song_id, out):
    man, raw, ev, idx, t = load(song_id)
    order = sorted(range(12), key=lambda p: (7 * p) % 12)  # C G D A E B F# C# Ab Eb Bb F
    chroma = np.stack([raw[idx["piano", f"chroma_{p}"]] for p in order])
    level = raw[idx["piano", "level"]]
    fig, axes = plt.subplots(4, 1, figsize=(16, 11), sharex=True,
                             gridspec_kw={"height_ratios": [3, 1, 1, 1]})
    axes[0].imshow(chroma * level, aspect="auto", origin="lower", cmap="magma",
                   extent=[t[0], t[-1], -0.5, 11.5], interpolation="nearest")
    axes[0].set_yticks(range(12), [NOTE[p] for p in order])
    axes[0].set_title("piano stem chroma (circle-of-fifths order, x level)")
    for name, c in [("all", "k"), ("r0", "tab:blue"), ("r1", "tab:orange"), ("r2", "tab:green")]:
        ang = np.angle(raw[idx["piano", f"tonal_{name}_re"]] + 1j * raw[idx["piano", f"tonal_{name}_im"]])
        pos = (ang / (2 * np.pi) * 12) % 12  # fifths position
        mag = raw[idx["piano", f"tonal_{name}_mag"]]
        axes[1].scatter(t[::4], pos[::4], s=1, c=c, alpha=np.clip(mag[::4] * 3, 0.02, 1), label=name)
        axes[2].plot(t, mag, lw=0.7, c=c, label=name)
    axes[1].set_yticks(range(12), [NOTE[p] for p in order])
    axes[1].set_title("tonal direction arg T (as fifths position; alpha = |T|)")
    axes[1].legend(loc="upper right", fontsize=7, ncol=4, markerscale=6)
    axes[2].set_title("|T| x level")
    axes[2].legend(loc="upper right", fontsize=7, ncol=4)
    for name, c in [("r0", "tab:blue"), ("r1", "tab:orange"), ("r2", "tab:green")]:
        axes[3].plot(t, raw[idx["piano", f"register_{name}"]], lw=0.7, c=c, label=f"{name} {man['stems']['piano']['chroma']['registersMidi']}")
    axes[3].set_title("register energy (r0 low / r1 mid / r2 high)")
    axes[3].set_xlabel("time (s)")
    fig.tight_layout()
    fig.savefig(out, dpi=110)


def midi_plot(song_id, out):
    """Transcribed piano: roll, tonal direction audio vs MIDI, MIDI register activity."""
    man, raw, ev, idx, t = load(song_id)
    notes = json.loads((song_dir(song_id) / "features" / "piano_notes.json").read_text())["notes"]
    order = sorted(range(12), key=lambda p: (7 * p) % 12)
    fig, axes = plt.subplots(3, 1, figsize=(16, 10), sharex=True, gridspec_kw={"height_ratios": [3, 1.4, 1]})
    for s, e, p, v, *_ in notes:
        axes[0].plot([s, e], [p, p], lw=1.6, c=plt.cm.magma(0.25 + 0.7 * v / 127), solid_capstyle="butt")
    for m in man["stems"]["piano"]["chroma"]["registersMidi"][1:-1]:
        axes[0].axhline(m, color="0.6", lw=0.5, ls="--")
    axes[0].set_ylabel("MIDI pitch")
    axes[0].set_title(f"Transkun piano transcription ({len(notes)} notes; colour = velocity; dashed = register splits)")
    for pre, c, lab in [("tonal_all", "tab:gray", "audio CQT"), ("midi_tonal", "k", "MIDI")]:
        ang = np.angle(raw[idx["piano", f"{pre}_re"]] + 1j * raw[idx["piano", f"{pre}_im"]])
        mag = raw[idx["piano", f"{pre}_mag"]]
        axes[1].scatter(t[::4], ((ang / (2 * np.pi) * 12) % 12)[::4], s=1, c=c,
                        alpha=np.clip(mag[::4] * 3, 0.02, 1), label=lab)
    axes[1].set_yticks(range(12), [NOTE[p] for p in order])
    axes[1].set_title("tonal direction arg T: audio chroma vs MIDI chroma")
    axes[1].legend(loc="upper right", fontsize=8, markerscale=6)
    for name, c in [("r0", "tab:blue"), ("r1", "tab:orange"), ("r2", "tab:green")]:
        axes[2].plot(t, raw[idx["piano", f"midi_register_{name}"]], lw=0.7, c=c, label=name)
    axes[2].set_title("MIDI register activity (r0 low / r1 mid / r2 high)")
    axes[2].legend(loc="upper right", fontsize=8, ncol=3)
    axes[2].set_xlabel("time (s)")
    fig.tight_layout()
    fig.savefig(out, dpi=110)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    p.add_argument("--start", type=float, default=0)
    p.add_argument("--end", type=float, default=60)
    a = p.parse_args()
    out = ROOT / "docs" / "research"
    stems_plot(a.song_id, a.start, a.end, out / f"{a.song_id}-stems.png")
    piano_plot(a.song_id, out / f"{a.song_id}-piano.png")
    midi_plot(a.song_id, out / f"{a.song_id}-piano-midi.png")
    print("ok")
