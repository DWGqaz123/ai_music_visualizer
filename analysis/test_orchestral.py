import unittest

import numpy as np

from local.orchestral import SR, split_other


class OrchestralSplit(unittest.TestCase):
    def test_gate_preserves_other_and_does_not_touch_sw_core(self):
        t = np.arange(SR * 2) / SR
        sax = (0.3 * np.sin(2 * np.pi * 660 * t)).astype(np.float32)
        sax = np.column_stack((sax, sax))
        residual = (0.2 * np.sin(2 * np.pi * 1179 * t)).astype(np.float32)
        other = sax + np.column_stack((residual, residual))
        sw = {name: other * (i + 1) / 10 for i, name in enumerate(("vocals", "bass", "drums", "piano", "guitar"))}
        mix = other + sum(sw.values())
        original = {name: v.copy() for name, v in sw.items()}

        masks = {"saxophone": sax, "strings": np.zeros_like(sax)}
        analysis = {"nFft": 2048, "hop": 512}
        out, result = split_other(other, masks, mix, sw, {}, analysis, {})
        self.assertEqual(set(out), {"saxophone", "other"})
        self.assertEqual(result["strings"]["verdict"], "absent")
        np.testing.assert_allclose(sum(out.values()), other, atol=1e-7, rtol=0)
        for name in original:
            np.testing.assert_array_equal(sw[name], original[name])
        rejected, _ = split_other(other, masks, mix, sw, {"saxophone": 0}, analysis, {})
        np.testing.assert_array_equal(rejected["other"], other)
