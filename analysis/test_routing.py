"""Per-song routing (routing.py, deep.py detect / build_config) on synthetic signals: no audio files, no
account. Run: uv run python -m unittest test_routing -v"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

import routing

SR = 22050
HERE = Path(__file__).resolve().parent
rng = np.random.default_rng(1)


def tone(f, sec=12.0, amp=0.2, sr=SR, gate=None):
    t = np.arange(int(sec * sr)) / sr
    y = amp * np.sin(2 * np.pi * f * t)
    if gate is not None:  # on / off pattern, period in seconds
        y *= (np.floor(t / gate) % 2 == 0)
    return y.astype(np.float32)


def busy(sec=12.0, amp=0.2, sr=SR):
    """noise with a slowly changing loudness: an envelope worth following"""
    n = int(sec * sr)
    env = 0.3 + 0.7 * np.abs(np.sin(2 * np.pi * 0.37 * np.arange(n) / sr)) ** 3
    return (amp * env * rng.standard_normal(n)).astype(np.float32)


def song(**stems):
    mix = sum(stems.values())
    return stems, mix


class Measure(unittest.TestCase):
    def test_near_silent_stem_is_absent(self):
        stems, mix = song(vocals=tone(440), bass=tone(55), piano=(1e-4 * rng.standard_normal(int(12 * SR))).astype(np.float32))
        m = routing.measure(stems, mix, SR)
        self.assertEqual(m["piano"]["verdict"], "absent")
        self.assertIn("too quiet", m["piano"]["reason"])
        self.assertEqual(m["vocals"]["verdict"], "present")

    def test_rarely_heard_stem_is_absent(self):
        short = tone(660, amp=0.3)
        short[int(0.5 * SR):] = 0  # 0.5 s of 12 s
        stems, mix = song(vocals=tone(440), guitar=short)
        m = routing.measure(stems, mix, SR, cfg={"minLevelDb": -40})
        self.assertEqual(m["guitar"]["verdict"], "absent")
        self.assertIn("rarely", m["guitar"]["reason"])

    def test_leakage(self):
        # another stem 15 dB down plus a little noise: what a model lets through
        other = busy(amp=0.3)
        leak = (other * 10 ** (-15 / 20) + 0.002 * rng.standard_normal(len(other))).astype(np.float32)
        stems, mix = song(other=other, piano=leak, vocals=tone(440, amp=0.15))
        m = routing.measure(stems, mix, SR, cfg={"minLevelDb": -40})
        self.assertEqual(m["piano"]["verdict"], "leak")
        self.assertEqual(m["piano"]["leakOf"], "other")
        self.assertEqual(m["other"]["verdict"], "present")


class Plan(unittest.TestCase):
    def measured(self, present, guitar_db=-12.0):
        m = {k: {"verdict": "present" if k in present else "absent", "levelDb": -12.0, "reason": "present" if k in present else "too quiet"}
             for k in ["vocals", "bass", "drums", "guitar", "piano", "other"]}
        m["guitar"]["levelDb"] = guitar_db
        return m

    def test_piano_and_guitar_each_drive_their_own_object(self):
        p = routing.plan(self.measured({"vocals", "bass", "drums", "guitar", "piano", "other"}), ["drumsep", "transkun"])
        self.assertEqual(p["roles"]["piano"], {"instrument": "piano"})
        self.assertEqual(p["roles"]["guitar"], {"instrument": "guitar"})
        self.assertEqual(p["jobs"], ["drumsep", "transkun"])
        self.assertEqual(routing.summary(p["roles"]), "vocals · drums · bass · piano · guitar")

    def test_guitar_without_piano_lights_the_strings_not_the_piano_rings(self):
        p = routing.plan(self.measured({"vocals", "bass", "drums", "guitar", "other"}), ["drumsep", "transkun"])
        self.assertEqual(p["roles"]["guitar"], {"instrument": "guitar"})
        self.assertEqual(p["roles"]["piano"], {"instrument": "other"})  # the remainder's pitch classes
        self.assertEqual(p["jobs"], ["drumsep"])  # no Transkun without piano
        self.assertEqual(routing.summary(p["roles"]), "vocals · drums · bass · other (for piano) · guitar")
        # and nothing at all for the rings when the remainder is empty too
        p = routing.plan(self.measured({"vocals", "bass", "drums", "guitar"}), ["drumsep", "transkun"])
        self.assertNotIn("piano", p["roles"])
        self.assertEqual(p["roles"]["guitar"], {"instrument": "guitar"})

    def test_instrumental_guitar_is_the_lead_of_the_strings_not_of_the_vocal_ring(self):
        p = routing.plan(self.measured({"bass", "drums", "guitar", "other"}), ["drumsep", "transkun"])
        self.assertNotIn("vocals", p["roles"])
        self.assertEqual(p["roles"]["guitar"], {"instrument": "guitar", "lead": True})
        self.assertEqual(routing.summary(p["roles"]), "drums · bass · other (for piano) · guitar (lead)")

    def test_guitar_near_the_threshold_is_not_shown(self):
        for level, verdict in [(-28.0, "present"), (-33.0, "absent")]:
            m = self.measured({"vocals", "bass", "drums", "piano", "other"} | ({"guitar"} if verdict == "present" else set()), guitar_db=level)
            p = routing.plan(m, ["drumsep", "transkun"])
            self.assertNotIn("guitar", p["roles"], level)
            self.assertIn("near the threshold", p["hidden"]["guitar"])
            self.assertIn("near the threshold", m["guitar"]["reason"])
        # far below it: just absent, no special reason
        m = self.measured({"vocals"}, guitar_db=-48.0)
        p = routing.plan(m, [])
        self.assertEqual(p["hidden"], {})
        self.assertEqual(m["guitar"]["reason"], "too quiet")

    def test_no_drums_no_drumsep(self):
        p = routing.plan(self.measured({"vocals", "piano", "other"}), ["drumsep", "transkun"])
        self.assertEqual(p["jobs"], ["transkun"])
        self.assertNotIn("drums", p["roles"])


class Strums(unittest.TestCase):
    def test_on_the_beat_down_off_the_beat_up(self):
        import events

        beats = [1.0, 1.5, 2.0, 2.5, 3.0]
        self.assertEqual(events.strum_dirs([1.02, 1.24, 1.76, 2.49, 2.0], beats), [1, -1, -1, 1, 1])
        self.assertEqual(events.strum_dirs([0.5], []), [1])


class DetectAndFinalize(unittest.TestCase):
    """deep.py detect -> build_config -> ingest -> finalize on a synthetic SW result without piano"""

    def test_stems_still_add_up_to_the_mix(self):
        n = int(12 * 44100)
        t = np.arange(n) / 44100
        parts = {
            "vocals": 0.15 * np.sin(2 * np.pi * 440 * t) * (np.sin(2 * np.pi * 0.3 * t) > -0.5),
            "bass": 0.2 * np.sin(2 * np.pi * 55 * t),
            "drums": 0.2 * rng.standard_normal(n) * (np.mod(t, 0.5) < 0.05),
            "guitar": 0.1 * (np.sin(2 * np.pi * 196 * t) + np.sin(2 * np.pi * 247 * t)),
            "piano": 1e-5 * rng.standard_normal(n),  # the song has none
            "other": 0.05 * rng.standard_normal(n),
        }
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            song = work / "songs" / "x"
            sw = song / "stems" / "mvsep" / "sw"
            sw.mkdir(parents=True)
            mix = sum(parts.values())
            stereo = lambda y: np.stack([y, y], axis=1).astype(np.float32)
            sf.write(song / "original.flac", stereo(mix), 44100, subtype="PCM_24")
            for k, y in parts.items():
                sf.write(sw / f"original._sw_{k}.wav", stereo(y * 0.7), 44100, subtype="FLOAT")  # MVSEP's lower level
            env = {**os.environ}
            run = lambda *a: subprocess.run([sys.executable, str(HERE / "deep.py"), *a], capture_output=True, text=True, env=env, check=True)
            last = json.loads(run("detect", str(work), "x", "--tier", "lite").stdout.strip().splitlines()[-1])
            self.assertEqual(last["jobs"], ["drumsep"])  # drums yes, piano no: no Transkun
            self.assertEqual(last["roles"]["guitar"], {"instrument": "guitar"})
            self.assertEqual(last["roles"]["piano"], {"instrument": "other"})
            r = json.loads((song / "routing.json").read_text())
            self.assertEqual(r["stems"]["piano"]["verdict"], "absent")
            self.assertEqual(r["skipped"], ["transkun"])

            # DrumSep ran (drums are present): its pieces of SW's drums
            ds = song / "stems" / "mvsep" / "drumsep"
            ds.mkdir()
            d = parts["drums"] * 0.7
            for piece, k in {"kick": 0.5, "snare": 0.5, "toms": 0, "hh": 0, "ride": 0, "crash": 0, "drums": 1}.items():
                sf.write(ds / f"original._drumsep_mt_7_{piece}.wav", stereo(d * k), 44100, subtype="FLOAT")
            # the config from the plan, then ingest + finalize
            sys.path.insert(0, str(HERE))
            import deep

            deep.env_for(work)
            conf, missing, _ = deep.build_config(work, "x", "lite", "X", "")
            ids = [s["id"] for s in conf["stems"]]
            self.assertNotIn("piano", ids)  # the rings come from the remainder
            self.assertIn("piano", missing)
            guitar = next(s for s in conf["stems"] if s["id"] == "guitar")
            self.assertEqual(guitar["source"], "mvsep/sw/guitar")
            self.assertNotIn("lead", guitar)  # the song has vocals
            self.assertNotIn("pitch", guitar)
            other = next(s for s in conf["stems"] if s["id"] == "other")
            self.assertTrue(other["chroma"]["rings"])
            import finalize
            import ingest_mvsep

            ingest_mvsep.main("x")
            finalize.main("x")
            mix_read, _ = sf.read(song / "original.flac", dtype="float32", always_2d=True)
            total = sum(sf.read(song / "final" / f"{s['id']}.wav", dtype="float32", always_2d=True)[0] for s in conf["stems"])
            self.assertLess(float(np.max(np.abs(total - mix_read))), 1e-5)
            # the SW piano (near silence) is inside `other` now, nothing is lost

            # the string ring's features on the guitar stem
            import features

            features.main("x")
            man = json.loads((song / "features" / "manifest.json").read_text())
            names = {c["name"] for c in man["channels"] if c["stem"] == "guitar"}
            for n in ["str_0", "str_5", "str_r0_0", "str_r5_11", "distortion"]:
                self.assertIn(n, names)
            raw = np.fromfile(song / "features" / "features.f32", dtype="<f4").reshape(-1, man["frames"])
            ch = {c["name"]: raw[c["index"]] for c in man["channels"] if c["stem"] == "guitar"}
            # G3 (196 Hz, MIDI 55) and B3 (247 Hz, MIDI 59): string 2 [52, 58) holds G, string 3 [58, 64) holds B
            mid = slice(len(ch["str_0"]) // 4, 3 * len(ch["str_0"]) // 4)
            for string, pc in [(2, 7), (3, 11)]:
                med = [float(np.median(ch[f"str_r{string}_{q}"][mid])) for q in range(12)]
                self.assertEqual(int(np.argmax(med)), pc)
                self.assertGreater(med[pc], 0.5)  # the rest leaks into the neighbouring semitones
            self.assertGreater(float(np.median(ch["str_2"][mid])), float(np.median(ch["str_5"][mid])) + 0.3)
            # two pure tones: tonal, not distorted
            self.assertLess(float(np.median(ch["distortion"][mid])), 0.2)

            # instrumental music: the guitar's lead mode tracks its pitch (pyin), the vocal ring stays out
            r["roles"].pop("vocals")
            r["roles"]["guitar"]["lead"] = True
            (song / "routing.json").write_text(json.dumps(r))
            conf, missing, _ = deep.build_config(work, "x", "lite", "X", "")
            guitar = next(s for s in conf["stems"] if s["id"] == "guitar")
            self.assertTrue(guitar["lead"])
            self.assertEqual(guitar["pitch"]["fmin"], 75)
            self.assertNotIn("vocals", [s["id"] for s in conf["stems"]])
            self.assertNotIn("leadPitch", guitar)


if __name__ == "__main__":
    unittest.main()
