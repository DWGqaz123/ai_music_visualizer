"""Parts of an MVSEP job (chunks.py): split, then join what a separation of each part gives back.
Run: uv run python -m unittest test_chunks -v"""

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

import chunks

SR = 22050
rng = np.random.default_rng(7)


class Plan(unittest.TestCase):
    def test_parts_cover_the_song_with_overlaps(self):
        frames = 240 * 44100
        parts = chunks.plan_parts(frames, 44100, 30, 7, 3)
        self.assertEqual(len(parts), 7)  # 8 by length, at most 7
        self.assertEqual(parts[0]["start"], 0)
        self.assertEqual(parts[-1]["end"], frames)
        for a, b in zip(parts, parts[1:]):
            self.assertEqual(a["coreEnd"], b["coreStart"])
            self.assertEqual(a["end"] - b["start"], 6 * 44100)  # 3 s each side of the boundary
        self.assertEqual(len(chunks.plan_parts(20 * 44100, 44100, 30, 7, 3)), 1)  # a short song: one part


class SplitJoin(unittest.TestCase):
    def test_joined_stems_equal_the_whole_song_separation(self):
        n = 18 * SR
        stereo = lambda y: np.stack([y, 0.8 * y], axis=1).astype(np.float32)
        a = stereo(rng.standard_normal(n) * 0.1)  # two "instruments"
        b = stereo(np.sin(2 * np.pi * 220 * np.arange(n) / SR) * 0.2 + rng.standard_normal(n) * 0.02)
        x = a + b
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            sf.write(d / "in.wav", x, SR, subtype="FLOAT")
            plan = chunks.split(d / "in.wav", d / "parts", 4, 5, 0.5)
            self.assertEqual(len(plan["parts"]), 5)
            # a stand-in MVSEP: each part separated into its true stems, scaled down -3 dB; part 2 scaled
            # differently and part 3 returned 100 samples late with a longer file
            for p in plan["parts"]:
                i = p["index"]
                k = 0.5 if i == 2 else 0.7
                out = d / "res" / str(i)
                out.mkdir(parents=True)
                for name, y in (("vocals", a), ("other", b)):
                    seg = y[p["start"]:p["end"]] * k
                    if i == 3:
                        seg = np.concatenate([np.zeros((100, 2), np.float32), seg])
                    sf.write(out / f"part-{i:02d}_model_mt_0_{name}.flac", seg, SR, subtype="PCM_24")
            r = chunks.join(d / "parts" / "plan.json", d / "res", d / "joined", "sw", ["vocals", "other"])
            self.assertEqual(r["stems"], ["other", "vocals"])
            self.assertEqual([c["lag"] for c in r["checks"]], [0, 0, 0, -100, 0])  # late by 100: moved 100 earlier
            self.assertAlmostEqual(r["checks"][2]["gainRel"], 0.7 / 0.5, places=3)
            for name, y in (("vocals", a), ("other", b)):
                got, sr = sf.read(d / "joined" / f"original._sw_mt_0_{name}.flac", dtype="float32", always_2d=True)
                self.assertEqual(sr, SR)
                self.assertEqual(len(got), n)
                err = np.max(np.abs(got - 0.7 * y))
                self.assertLess(err, 2e-3, name)  # 24-bit parts, 16-bit joined; the median scale for every part

    def test_stem_names(self):
        self.assertEqual(chunks.stem_of("part-03_bs_roformer_sw_mt_0_vocals.flac"), "vocals")
        self.assertEqual(chunks.stem_of("part-03_drumsep_hh.wav"), "hh")
        self.assertIsNone(chunks.stem_of("readme.txt"))


if __name__ == "__main__":
    unittest.main()
