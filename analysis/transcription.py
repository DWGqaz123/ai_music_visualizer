"""Piano transcription (MIDI) -> notes, piano-roll features, validation.

Reads the stem's config "transcription": {"midi": "final/piano.transkun.mid", ...} and
  * writes features/piano_notes.json: [[start, end, pitch, velocity], ...] + pedal
  * returns frame-rate channels derived from the notes (used by features.py):
      roll activation a_p(t) = vel/127 * exp(-(t - start)/decay) while the note
      (or the sustain pedal) holds it, then a short release; folded into
      chroma / registers exactly like the audio CQT path, so the two can be compared.
  * validate(): onset agreement with the audio onsets of the piano stem and
    frame-wise correlation of MIDI chroma vs audio chroma.

Usage (validation + listening file): uv run python transcription.py stop-this-flame
"""

import argparse
import json

import numpy as np
import pretty_midi
import soundfile as sf

from common import load_config, song_dir

RELEASE_SEC = 0.08


def load_notes(song_id, cfg):
    pm = pretty_midi.PrettyMIDI(str(song_dir(song_id) / cfg["midi"]))
    notes = sorted((n for inst in pm.instruments for n in inst.notes), key=lambda n: (n.start, n.pitch))
    pedal = sorted((c.time, c.value) for inst in pm.instruments for c in inst.control_changes if c.number == 64)
    return notes, pedal


def pedal_intervals(pedal):
    """[(down, up)] from CC64 (value >= 64 = down)."""
    out, down = [], None
    for t, v in pedal:
        if v >= 64 and down is None:
            down = t
        elif v < 64 and down is not None:
            out.append((down, t))
            down = None
    if down is not None:
        out.append((down, np.inf))
    return out


def sounding_end(note, pedals):
    end = note.end
    for a, b in pedals:
        if a <= end < b:
            return max(end, b)
    return end


def piano_roll(notes, pedal, frames, frame_rate, decay):
    """(88, frames) activation for MIDI 21..108."""
    roll = np.zeros((88, frames))
    t = np.arange(frames) / frame_rate
    pedals = pedal_intervals(pedal)
    for n in notes:
        if not 21 <= n.pitch <= 108:
            continue
        end = sounding_end(n, pedals) + RELEASE_SEC
        a, b = int(n.start * frame_rate), min(frames, int(np.ceil(end * frame_rate)) + 1)
        seg = t[a:b]
        env = (n.velocity / 127) * np.exp(-(seg - n.start) / decay)
        env[seg < n.start] = 0
        roll[n.pitch - 21, a:b] = np.maximum(roll[n.pitch - 21, a:b], env)
    return roll


def write_notes(song_id, notes, pedal, cfg):
    out = song_dir(song_id) / "features" / "piano_notes.json"
    pedals = pedal_intervals(pedal)
    data = {"source": cfg, "format": "[start, end, pitch, velocity, soundingEnd]",
            "soundingEnd": "end extended by the sustain pedal (CC64), before release",
            "releaseSec": RELEASE_SEC, "decaySec": cfg["decaySec"],
            "notes": [[round(n.start, 4), round(n.end, 4), n.pitch, n.velocity, round(min(sounding_end(n, pedals), n.end + 30), 4)]
                      for n in notes],
            "pedal": [[round(t, 4), v] for t, v in pedal]}
    out.write_text(json.dumps(data))
    return out


def validate(song_id):
    conf = load_config(song_id)
    stem = next(s for s in conf["stems"] if "transcription" in s)
    cfg = stem["transcription"]
    notes, pedal = load_notes(song_id, cfg)
    feat = song_dir(song_id) / "features"
    man = json.loads((feat / "manifest.json").read_text())
    raw = np.fromfile(feat / "features.f32", dtype="<f4").reshape(-1, man["frames"])
    idx = {(c["stem"], c["name"]): c["index"] for c in man["channels"]}
    ev = json.loads((feat / "events.json").read_text())["onsets"][stem["id"]]

    # 1) onsets: cluster MIDI note starts within 30 ms (chords), match to audio onsets within 50 ms
    starts = np.array(sorted(n.start for n in notes))
    clusters = [starts[0]]
    for s in starts[1:]:
        if s - clusters[-1] > 0.03:
            clusters.append(s)
    clusters = np.array(clusters)
    audio = np.array([e["t"] for e in ev])
    d_m2a = np.min(np.abs(clusters[:, None] - audio[None, :]), axis=1)
    d_a2m = np.min(np.abs(audio[:, None] - clusters[None, :]), axis=1)
    print(f"MIDI onset clusters {len(clusters)}, audio onsets {len(audio)}")
    print(f"  MIDI onsets with an audio onset within 50 ms: {100 * np.mean(d_m2a < 0.05):.0f}%  (median offset {1000 * np.median(d_m2a[d_m2a < 0.05]):.0f} ms)")
    print(f"  audio onsets explained by a MIDI onset within 50 ms: {100 * np.mean(d_a2m < 0.05):.0f}%")

    # 2) chroma agreement where the piano is playing
    level = raw[idx[stem["id"], "level"]]
    a = np.stack([raw[idx[stem["id"], f"chroma_{p}"]] for p in range(12)])
    m = np.stack([raw[idx[stem["id"], f"midi_chroma_{p}"]] for p in range(12)])
    act = level > 0.3
    am, mm = a - a.mean(0), m - m.mean(0)
    corr = (am * mm).sum(0) / (np.sqrt((am ** 2).sum(0) * (mm ** 2).sum(0)) + 1e-9)
    print(f"  chroma correlation (frames with piano level > 0.3): median {np.median(corr[act]):.2f}, "
          f"> 0.7 in {100 * np.mean(corr[act] > 0.7):.0f}% of frames")
    ta = np.angle(raw[idx[stem["id"], "tonal_all_re"]] + 1j * raw[idx[stem["id"], "tonal_all_im"]])
    tm = np.angle(raw[idx[stem["id"], "midi_tonal_re"]] + 1j * raw[idx[stem["id"], "midi_tonal_im"]])
    dang = np.abs(np.angle(np.exp(1j * (ta - tm)))) / (2 * np.pi) * 12  # in fifths steps
    print(f"  tonal direction difference (audio vs MIDI): median {np.median(dang[act]):.2f} fifths, "
          f"< 1 fifth in {100 * np.mean(dang[act] < 1):.0f}% of frames")

    # 3) listening check: L = piano stem, R = simple additive synth of the MIDI (first 60 s)
    y, sr = sf.read(song_dir(song_id) / "final" / "piano.wav", dtype="float32", always_2d=True)
    n = int(60 * sr)
    synth = np.zeros(n)
    tt = np.arange(n) / sr
    for note in notes:
        if note.start >= 60:
            break
        a0, a1 = int(note.start * sr), min(n, int((note.end + 0.3) * sr))
        tseg = tt[a0:a1] - note.start
        f = pretty_midi.note_number_to_hz(note.pitch)
        tone = sum(np.sin(2 * np.pi * f * k * tseg) / k ** 1.5 for k in (1, 2, 3, 4) if f * k < sr / 2)
        synth[a0:a1] += (note.velocity / 127) * np.exp(-tseg / 0.8) * np.minimum(1, tseg / 0.003) * tone
    synth *= np.abs(y[:n]).max() / (np.abs(synth).max() + 1e-9)
    out = song_dir(song_id) / "diagnostics" / "piano-vs-transkun-0-60s.wav"
    sf.write(out, np.stack([y[:n].mean(1), synth], axis=1), sr, subtype="PCM_16")
    print(f"listening file (L = piano stem, R = MIDI synth): {out}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("song_id")
    validate(p.parse_args().song_id)
