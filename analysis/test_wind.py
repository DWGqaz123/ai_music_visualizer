import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import deep
from features import Channels, wind_features

SR, HOP = 44100, 512
CFG = deep.load_base()["deep"]["local"]["orchestral"]["features"]["saxophone"]["wind"]


def run(y):
    ch = Channels(1 + len(y) // HOP)
    frames = np.arange(ch.frames) * HOP
    level = np.array([0.8 if np.abs(y[max(0, f - 256):f + 256]).max(initial=0) > 0.01 else 0.0 for f in frames])
    resolved = {}
    wind_features(ch, "saxophone", y, SR, HOP, CFG, level, resolved)
    return {m["name"]: d for m, d in zip(ch.meta, ch.data)}, resolved["wind"]


class WindFeatures(unittest.TestCase):
    def test_pitch_follows_the_notes_and_bridges_the_rest(self):
        t = np.arange(SR) / SR
        note = lambda hz: 0.3 * np.sin(2 * np.pi * hz * t) + 0.1 * np.sin(4 * np.pi * hz * t)
        out, wind = run(np.concatenate([note(261.626), np.zeros(SR), note(392.0)]).astype(np.float32))
        p = out["wind_pitch"]
        f = lambda s: int(s * SR / HOP)
        self.assertAlmostEqual(p[f(0.5)], 60, delta=0.3)
        self.assertAlmostEqual(p[f(2.5)], 67, delta=0.3)
        self.assertTrue(60 < p[f(1.5)] < 67)
        self.assertEqual(out["wind_bright"][0] >= 0, True)
        self.assertTrue(59 < wind["median"] < 68)

    def test_silence_has_finite_features(self):
        out, wind = run(np.zeros(SR, dtype=np.float32))
        self.assertEqual(wind["median"], 60.0)
        self.assertTrue(np.all(out["wind_bright"] == 0))


class WindConfig(unittest.TestCase):
    def config(self, families, orchestral=True):
        with tempfile.TemporaryDirectory() as d:
            work = Path(d)
            song = work / "songs/x"
            (song / "stems/orchestral").mkdir(parents=True)
            (song / "routing.json").write_text(json.dumps({"roles": {}}))
            (song / "stems/orchestral/result.json").write_text(json.dumps({"families": families}))
            return {s["id"]: s for s in deep.build_config(work, "x", "lite", "", "", orchestral)[0]["stems"]}

    def test_only_the_saxophone_has_the_horn_features(self):
        stems = self.config(["saxophone", "brass"])
        self.assertIn("wind", stems["saxophone"])
        self.assertEqual(stems["saxophone"]["source"], "orchestral/saxophone")
        self.assertNotIn("wind", stems["brass"])
        self.assertNotIn("saxophone", self.config(["saxophone"], orchestral=False))


if __name__ == "__main__":
    unittest.main()
