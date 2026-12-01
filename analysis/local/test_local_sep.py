"""Local stems use MVSEP's naming convention and keep their gain as float WAVs.

  uv run python -m unittest test_local_sep   (in analysis/local)
"""

import re
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import soundfile as sf

import local_sep

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from ingest_mvsep import stem_name  # noqa: E402  (how compute reads MVSEP's files)
from separation_io import use_float_output  # noqa: E402

SR = 44100


class FakeSeparator:
    """writes each stem of the model as audio-separator does: custom_output_names[stem].wav in output_dir"""

    def __init__(self, job):
        self.job = job
        self.output_dir = None

    def separate(self, src, custom_output_names):
        x, sr = sf.read(src, dtype="float32", always_2d=True)
        stems = local_sep.REF["sw"] if self.job == "sw" else local_sep.PIECES
        for i, s in enumerate(stems):
            name = custom_output_names[s.capitalize()]
            sf.write(Path(self.output_dir) / f"{name}.wav", x / len(stems) * (1 + 0.01 * i), sr, subtype="FLOAT")


def tone(path, seconds):
    t = np.arange(int(SR * seconds)) / SR
    y = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    sf.write(path, np.stack([y, y], axis=1), SR)


class LocalOutputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.orig = local_sep.separator
        local_sep.separator = lambda models, job, out: FakeSeparator(job)

    def tearDown(self):
        local_sep.separator = self.orig

    def run_job(self, job, seconds=130.0):
        tone(self.tmp / "in.flac", seconds)
        return local_sep.run(job, self.tmp / "in.flac", self.tmp / job, self.tmp)

    def test_sw_like_mvsep(self):
        d = self.run_job("sw")
        self.assertEqual(d["parts"], 3)  # 130 s in parts of about 60 s, one after the other
        files = sorted(f.name for f in (self.tmp / "sw").iterdir())
        self.assertEqual(files, sorted(f"original._sw_mt_0_{s}.wav" for s in local_sep.REF["sw"]))
        for f in (self.tmp / "sw").iterdir():
            info = sf.info(f)
            self.assertEqual((info.format, info.subtype, info.samplerate), ("WAV", "FLOAT", SR))
            self.assertAlmostEqual(info.duration, 130.0, places=2)
        # what compute and the app read from them
        self.assertEqual(sorted(stem_name(f) for f in (self.tmp / "sw").iterdir()), sorted(local_sep.REF["sw"]))
        self.assertTrue(all(re.search(r"_drums\.(flac|wav)$", f) for f in files if "drums" in f))  # pipeline.js stemFile

    def test_drumsep_keeps_input_and_residual(self):
        src = self.tmp / "in.wav"
        x = (1.25 * np.sin(np.arange(65 * SR) * (2 * np.pi * 220 / SR))).astype(np.float32)
        x = np.repeat(x[:, None], 2, axis=1)
        sf.write(src, x, SR, subtype="FLOAT")
        d = local_sep.run("drumsep", src, self.tmp / "drumsep", self.tmp)
        self.assertEqual(d["parts"], 2)
        stems = sorted(stem_name(f) for f in (self.tmp / "drumsep").iterdir())
        self.assertEqual(stems, sorted(local_sep.PIECES + ["drums", "residual"]))  # MVSEP's DrumSep set

        def read(name):
            return sf.read(self.tmp / "drumsep" / f"original._drumsep_mt_0_{name}.wav", dtype="float32")[0]

        np.testing.assert_allclose(read("drums"), x, rtol=0, atol=3e-7)
        np.testing.assert_allclose(sum(read(p) for p in local_sep.PIECES + ["residual"]), x, rtol=0, atol=5e-7)

    def test_float_writer_keeps_over_range_and_quiet_samples(self):
        model = SimpleNamespace(output_dir=self.tmp, sample_rate=SR)
        use_float_output(SimpleNamespace(model_instance=model))
        self.assertEqual(model.normalization_threshold, float("inf"))
        x = np.array([[1.4, -1.1], [0.000003, -0.000009]], dtype=np.float32)
        model.write_audio("stem.wav", x)
        np.testing.assert_array_equal(sf.read(self.tmp / "stem.wav", dtype="float32")[0], x)


if __name__ == "__main__":
    unittest.main()
