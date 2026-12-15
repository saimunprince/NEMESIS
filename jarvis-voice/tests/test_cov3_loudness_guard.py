"""loudness_guard: the numpy BS.1770 stand-in and its installer (no audio device used)."""

import builtins
import math
import sys
import unittest
from unittest import mock

import numpy as np

from jarvis_voice import loudness_guard as lg


def _sine(amplitude: float, rate: int = 48000, secs: float = 2.0, freq: float = 997.0) -> np.ndarray:
    t = np.arange(int(rate * secs)) / rate
    return amplitude * np.sin(2 * math.pi * freq * t)


class IntegratedLoudness(unittest.TestCase):
    def test_full_scale_sine_is_minus_three_lufs(self):
        # BS.1770: a 997 Hz sine at 0 dBFS on one channel reads -3.01 LUFS.
        self.assertAlmostEqual(lg.integrated_loudness(_sine(1.0), 48000), -3.01, delta=0.1)

    def test_twenty_db_quieter_reads_twenty_lu_lower(self):
        loud = lg.integrated_loudness(_sine(1.0), 48000)
        quiet = lg.integrated_loudness(_sine(0.1), 48000)
        self.assertAlmostEqual(loud - quiet, 20.0, delta=0.05)

    def test_other_rate_gives_the_same_reading(self):
        self.assertAlmostEqual(lg.integrated_loudness(_sine(0.5, rate=16000), 16000),
                               lg.integrated_loudness(_sine(0.5), 48000), delta=0.2)

    def test_two_channels_add_their_power(self):
        mono = lg.integrated_loudness(_sine(0.5), 48000)
        stereo = lg.integrated_loudness(np.stack([_sine(0.5), _sine(0.5)], axis=1), 48000)
        self.assertAlmostEqual(stereo - mono, 10 * math.log10(2), delta=0.05)

    def test_silence_is_minus_infinity(self):
        self.assertEqual(lg.integrated_loudness(np.zeros(48000), 48000), float("-inf"))

    def test_audio_below_absolute_gate_is_minus_infinity(self):
        self.assertEqual(lg.integrated_loudness(_sine(1e-5), 48000), float("-inf"))

    def test_relative_gate_drops_quiet_blocks(self):
        # Half loud, half far quieter (but above -70): the quiet half is gated out.
        loud = _sine(1.0, secs=2.0)
        mixed = np.concatenate([loud, _sine(0.001, secs=2.0)])
        gated = lg.integrated_loudness(mixed, 48000)
        # Without the gate the mean energy would be about 3 LU lower (-6 LUFS); only the
        # few blocks that straddle the change pull it down a little.
        self.assertGreater(gated, lg.integrated_loudness(loud, 48000) - 0.5)
        self.assertGreater(gated, -5.0)

    def test_rejects_bad_input(self):
        with self.assertRaises(ValueError):
            lg.integrated_loudness(_sine(0.5), 0)
        with self.assertRaises(ValueError):
            lg.integrated_loudness(np.zeros((10, 2, 2)), 48000)
        with self.assertRaises(ValueError):
            lg.integrated_loudness(np.zeros((48000, 6)), 48000)
        with self.assertRaises(ValueError):
            lg.integrated_loudness(np.zeros(100), 48000)  # shorter than one 400 ms block

    def test_k_weighting_at_48k_matches_the_standard(self):
        shelf, high_pass = lg._k_weighting(48000)
        # ITU-R BS.1770-4 table 1 and 2 coefficients.
        self.assertAlmostEqual(shelf[0][0], 1.53512485958697, places=5)
        self.assertAlmostEqual(shelf[1][1], -1.69065929318241, places=5)
        self.assertAlmostEqual(high_pass[1][1], -1.99004745483398, places=5)
        self.assertAlmostEqual(high_pass[1][2], 0.99007225036621, places=5)


class Install(unittest.TestCase):
    def setUp(self):
        self._reason = lg._fallback_reason
        self.addCleanup(setattr, lg, "_fallback_reason", self._reason)

    def test_existing_real_module_is_kept(self):
        real = mock.Mock(spec=[])
        with mock.patch.dict(sys.modules, {"loudness": real}):
            self.assertTrue(lg.install())
            self.assertIs(sys.modules["loudness"], real)

    def test_existing_fallback_reports_false(self):
        fake = mock.Mock(__jarvis_fallback__=True)
        with mock.patch.dict(sys.modules, {"loudness": fake}):
            self.assertFalse(lg.install())

    def test_blocked_dll_installs_numpy_fallback(self):
        real_import = builtins.__import__

        def blocked(name, *args, **kwargs):
            if name == "loudness":
                raise OSError("An Application Control policy has blocked this file")
            return real_import(name, *args, **kwargs)

        with mock.patch.dict(sys.modules):
            sys.modules.pop("loudness", None)
            with mock.patch("builtins.__import__", side_effect=blocked):
                self.assertFalse(lg.install())
            module = sys.modules["loudness"]
            self.assertTrue(module.__jarvis_fallback__)
            self.assertIs(module.integrated_loudness, lg.integrated_loudness)
            self.assertIn("Application Control", lg.fallback_reason())
            # A second call changes nothing and still says "fallback".
            self.assertFalse(lg.install())
            self.assertIs(sys.modules["loudness"], module)

    def test_importable_dll_is_used(self):
        real_import = builtins.__import__
        fake = mock.Mock(spec=[])

        def ok(name, *args, **kwargs):
            if name == "loudness":
                return fake
            return real_import(name, *args, **kwargs)

        with mock.patch.dict(sys.modules):
            sys.modules.pop("loudness", None)
            with mock.patch("builtins.__import__", side_effect=ok):
                self.assertTrue(lg.install())


if __name__ == "__main__":
    unittest.main()
