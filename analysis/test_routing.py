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


class Duet(unittest.TestCase):
    def test_song_info_hints(self):
        self.assertIn("two artists", routing.duet_hint("Shallow", "Lady Gaga / Bradley Cooper"))
        self.assertIn("two artists", routing.duet_hint("x", "周杰伦、费玉清"))
        self.assertIn("two artists", routing.duet_hint("x", "A & B"))
        self.assertIn("two artists", routing.duet_hint("x", "A x B"))
        self.assertIn("feat", routing.duet_hint("Lose Yourself (feat. Someone)", "Eminem"))
        self.assertIn("ft", routing.duet_hint("Song ft. Her", "Him"))
        self.assertIn("合唱", routing.duet_hint("明天会更好（合唱版）", "群星"))
        self.assertIn("duet", routing.duet_hint("A Duet", "One").lower())
        self.assertIsNone(routing.duet_hint("Stop This Flame", "Celeste"))
        self.assertIsNone(routing.duet_hint("Left Behind", "Xavier"))  # (no "ft" inside a word, no x inside a name)

    def two(self, **stems):
        return routing.measure(stems, sum(stems.values()) + busy(amp=0.2), SR)

    def test_both_heard_is_a_duet_the_longer_one_first(self):
        n = int(12 * SR)
        t = np.arange(n) / SR
        male = (0.2 * np.sin(2 * np.pi * 130 * t) * (np.mod(t, 4) < 3)).astype(np.float32)  # 3 of every 4 s
        female = (0.2 * np.sin(2 * np.pi * 330 * t) * (np.mod(t, 4) < 1.5)).astype(np.float32)
        d = routing.duet(self.two(male=male, female=female))
        self.assertTrue(d["duet"])
        self.assertEqual(d["order"], ["male", "female"])

    def test_one_near_silent_is_not_a_duet(self):
        d = routing.duet(self.two(male=tone(130), female=(1e-4 * rng.standard_normal(int(12 * SR))).astype(np.float32)))
        self.assertFalse(d["duet"])
        self.assertIn("female: too quiet", d["reason"])

    def test_leakage_is_not_a_duet(self):
        female = busy(amp=0.3)
        male = (female * 10 ** (-15 / 20) + 0.002 * rng.standard_normal(len(female))).astype(np.float32)
        d = routing.duet(routing.measure({"male": male, "female": female}, female + male + busy(amp=0.05), SR, cfg={"minLevelDb": -40}))
        self.assertFalse(d["duet"])
        self.assertIn("male: leakage of female", d["reason"])

    def test_gender_job_only_with_vocals_and_a_hint(self):
        m = lambda present: {k: {"verdict": "present" if k in present else "absent", "levelDb": -12.0, "reason": "x"} for k in ["vocals", "bass", "drums", "guitar", "piano", "other"]}
        jobs = ["drumsep", "transkun", "gender"]
        self.assertIn("gender", routing.plan(m({"vocals", "drums"}), jobs, hint="two artists")["jobs"])
        self.assertNotIn("gender", routing.plan(m({"vocals", "drums"}), jobs, hint=None)["jobs"])  # one singer
        self.assertNotIn("gender", routing.plan(m({"drums", "guitar"}), jobs, hint="two artists")["jobs"])  # instrumental
        self.assertNotIn("gender", routing.plan(m({"vocals"}), jobs, cfg={"duetAuto": False}, hint="two artists")["jobs"])
        self.assertEqual(routing.plan(m({"vocals"}), jobs, hint="two artists")["duetHint"], "two artists")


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
            self.assertEqual(r["skipped"], ["transkun", "gender"])  # no piano; one singer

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


class DuetPipeline(unittest.TestCase):
    """deep.py detect (two singers named) -> gender split -> decide_duet -> build_config -> ingest + finalize
    + features on synthetic stems: a man (C3) and a woman (E4) in turns"""

    def test_duet_end_to_end(self):
        sr = 44100
        n = int(12 * sr)
        t = np.arange(n) / sr
        male = 0.15 * np.sin(2 * np.pi * 130.81 * t) * (np.mod(t, 4) < 2.5)
        female = 0.15 * np.sin(2 * np.pi * 329.63 * t) * (np.mod(t, 4) >= 2.5)
        parts = {
            "vocals": male + female,
            "bass": 0.2 * np.sin(2 * np.pi * 55 * t),
            "drums": 0.2 * rng.standard_normal(n) * (np.mod(t, 0.5) < 0.05),
            "guitar": 1e-5 * rng.standard_normal(n),
            "piano": 1e-5 * rng.standard_normal(n),
            "other": 0.05 * rng.standard_normal(n),
        }
        stereo = lambda y: np.stack([y, y], axis=1).astype(np.float32)
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            song = work / "songs" / "d"
            mv = song / "stems" / "mvsep"
            (mv / "sw").mkdir(parents=True)
            mix = sum(parts.values())
            sf.write(song / "original.flac", stereo(mix), sr, subtype="PCM_24")
            for k, y in parts.items():
                sf.write(mv / "sw" / f"original._sw_{k}.wav", stereo(y * 0.7), sr, subtype="FLOAT")
            env = {**os.environ}
            run = lambda *a: subprocess.run([sys.executable, str(HERE / "deep.py"), *a], capture_output=True, text=True, env=env, check=True)
            last = json.loads(run("detect", str(work), "d", "--tier", "lite", "--title", "Two Of Us", "--artist", "Him / Her").stdout.strip().splitlines()[-1])
            self.assertIn("gender", last["jobs"])
            self.assertIn("two artists", last["duetHint"])
            # what MVSEP's gender split gives back (scaled down), and DrumSep (drums are present)
            (mv / "gender").mkdir()
            sf.write(mv / "gender" / "original._gender_mt_0_male.flac", stereo(male * 0.6), sr, subtype="PCM_24")
            sf.write(mv / "gender" / "original._gender_mt_0_female.flac", stereo(female * 0.6), sr, subtype="PCM_24")
            (mv / "drumsep").mkdir()
            for piece in ["kick", "snare", "toms", "hh", "ride", "crash", "drums"]:
                sf.write(mv / "drumsep" / f"original._drumsep_mt_7_{piece}.wav", stereo(parts["drums"] * (0.7 if piece == "drums" else 0.1)), sr, subtype="FLOAT")
            sys.path.insert(0, str(HERE))
            import deep

            deep.env_for(work)
            route = deep.decide_duet(work, "d")
            self.assertTrue(route["duet"]["duet"], route["duet"])
            self.assertEqual(route["roles"]["vocals"], {"instrument": "male vocals"})  # heard longer
            self.assertEqual(route["roles"]["vocals2"], {"instrument": "female vocals"})
            self.assertTrue(route["summary"].startswith("male vocals · female vocals · drums · bass"))
            conf, missing, _ = deep.build_config(work, "d", "lite", "Two Of Us", "Him / Her")
            ids = [s["id"] for s in conf["stems"]]
            self.assertEqual(ids[ids.index("vocals"):ids.index("vocals") + 2], ["vocals", "vocals2"])
            v1, v2 = (next(s for s in conf["stems"] if s["id"] == k) for k in ("vocals", "vocals2"))
            self.assertEqual((v1["source"], v2["source"]), ("mvsep/gender/male", "mvsep/gender/female"))
            self.assertIn("pitch", v2)
            import features
            import finalize
            import ingest_mvsep

            ingest_mvsep.main("d")
            finalize.main("d")
            mix_read, _ = sf.read(song / "original.flac", dtype="float32", always_2d=True)
            total = sum(sf.read(song / "final" / f"{s}.wav", dtype="float32", always_2d=True)[0] for s in ids)
            self.assertLess(float(np.max(np.abs(total - mix_read))), 1e-5)
            features.main("d")
            man = json.loads((song / "features" / "manifest.json").read_text())
            self.assertAlmostEqual(man["duet"]["medians"]["vocals"], 48.0, delta=0.3)
            self.assertAlmostEqual(man["duet"]["medians"]["vocals2"], 64.0, delta=0.3)
            self.assertAlmostEqual(man["duet"]["refPitch"], 56.0, delta=0.3)

    def test_split_singers_later_from_the_kept_stems(self):
        """analysed as one singer first (no gender split), split afterwards from the cached web stems"""
        sr = 44100
        n = int(12 * sr)
        t = np.arange(n) / sr
        # a little vibrato and breath: a pure tone is periodic, and the web stems' lag check would find a
        # whole number of periods (real voices are not)
        vib = lambda f: 2 * np.pi * np.cumsum(f * (1 + 0.004 * np.sin(2 * np.pi * 5.3 * t))) / sr
        male = (0.15 * np.sin(vib(130.81)) + 0.004 * rng.standard_normal(n)) * (np.mod(t, 4) < 2.5)
        female = (0.15 * np.sin(vib(329.63)) + 0.004 * rng.standard_normal(n)) * (np.mod(t, 4) >= 2.5)
        parts = {"vocals": male + female, "bass": 0.2 * np.sin(2 * np.pi * 55 * t), "drums": 1e-5 * rng.standard_normal(n),
                 "guitar": 1e-5 * rng.standard_normal(n), "piano": 1e-5 * rng.standard_normal(n), "other": 0.05 * rng.standard_normal(n)}
        stereo = lambda y: np.stack([y, y], axis=1).astype(np.float32)
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            work, work2, cache = tmp / "w1", tmp / "w2", tmp / "cache"
            song = work / "songs" / "s"
            (song / "stems" / "mvsep" / "sw").mkdir(parents=True)
            sf.write(song / "original.flac", stereo(sum(parts.values())), sr, subtype="PCM_24")
            for k, y in parts.items():
                sf.write(song / "stems" / "mvsep" / "sw" / f"original._sw_{k}.wav", stereo(y * 0.7), sr, subtype="FLOAT")
            def run(*a):
                r = subprocess.run([sys.executable, str(HERE / "deep.py"), *a], capture_output=True, text=True, env={**os.environ})
                self.assertEqual(r.returncode, 0, f"{a[0]}: {r.stdout[-600:]} {r.stderr[-1200:]}")
                return r

            run("detect", str(work), "s", "--tier", "lite")  # one singer named: no gender split
            run("compute", str(work), "s", "--tier", "lite", "--export")
            import shutil

            cache.mkdir()
            shutil.copytree(song / "features", cache / "features")
            shutil.copytree(song / "web", cache / "web")
            before = json.loads((cache / "features" / "manifest.json").read_text())
            raw0 = np.fromfile(cache / "features" / "features.f32", dtype="<f4").reshape(-1, before["frames"])
            bass0 = {m["name"]: raw0[m["index"]] for m in before["channels"] if m["stem"] == "bass"}
            # later: the inputs from the cache, MVSEP's gender split (stand-in), the result applied
            run("duet-prep", str(work2), "s", "--cache", str(cache), "--mix", str(cache / "web" / "mix.m4a"), "--vocals", str(cache / "web" / "vocals.m4a"))
            g = work2 / "songs" / "s" / "stems" / "mvsep" / "gender"
            g.mkdir()
            # MVSEP gives back what it was given: as long as the uploaded vocals (decoded from AAC: a little longer)
            given = sf.info(work2 / "songs" / "s" / "stems" / "mvsep" / "given" / "vocals.wav").frames
            fit = lambda y: np.pad(y, (0, given - len(y)))
            sf.write(g / "original._gender_mt_0_male.flac", stereo(fit(male) * 0.5), sr, subtype="PCM_24")
            sf.write(g / "original._gender_mt_0_female.flac", stereo(fit(female) * 0.5), sr, subtype="PCM_24")
            last = json.loads(run("duet-apply", str(work2), "s", "--cache", str(cache)).stdout.strip().splitlines()[-1])
            self.assertTrue(last["duet"], last)
            man = json.loads((cache / "features" / "manifest.json").read_text())
            self.assertEqual(man["frames"], before["frames"])
            raw = np.fromfile(cache / "features" / "features.f32", dtype="<f4").reshape(-1, man["frames"])
            self.assertEqual(raw.shape[0], len(man["channels"]))
            names = [(m["stem"], m["name"]) for m in man["channels"]]
            self.assertEqual(len(names), len(set(names)), "no channel twice")
            self.assertIn(("vocals2", "pitch_midi"), names)
            for name, row in bass0.items():  # the rest of the analysis is untouched
                m = next(c for c in man["channels"] if c["stem"] == "bass" and c["name"] == name)
                self.assertTrue(np.array_equal(raw[m["index"]], row), name)
            self.assertAlmostEqual(man["duet"]["refPitch"], 56.0, delta=0.5)
            summary = json.loads((cache / "features" / "deep.json").read_text())
            self.assertEqual(summary["instruments"]["vocals2"], "female vocals")
            self.assertIn("gender", summary["routing"]["jobsRun"])
            self.assertTrue(summary["routing"]["summary"].startswith("male vocals · female vocals"))
            audio = json.loads((cache / "web" / "audio.json").read_text())
            self.assertEqual(audio["compressed"]["stems"]["vocals2"], "vocals2.m4a")
            self.assertTrue((cache / "web" / "vocals2.m4a").exists())


if __name__ == "__main__":
    unittest.main()
