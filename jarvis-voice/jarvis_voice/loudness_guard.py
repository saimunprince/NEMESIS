"""Written from docs/cleanroom/engine-a.md (clean-room, 24 Dec 2026).

Pipecat imports the native ``loudness`` package as soon as it loads. On Windows, Smart App
Control can refuse to load that DLL, and the whole engine would then fail to start. ``install()``
puts a numpy version of ``integrated_loudness`` (ITU-R BS.1770-4, in LUFS) under the module name
``loudness`` when the native one cannot be imported. Pipecat itself is left untouched.
"""

from __future__ import annotations

import sys
import types
import math

import numpy as np

# Gating blocks of 400 ms, a new one every 100 ms.
BLOCK_SECS = 0.4
STEP_SECS = 0.1
# Blocks under -70 LUFS never count; then blocks 10 LU under the first average are dropped.
ABSOLUTE_GATE_LUFS = -70.0
RELATIVE_GATE_LU = -10.0
# Left, right, centre, then the two surround channels.
CHANNEL_WEIGHTS = (1.0, 1.0, 1.0, 1.41, 1.41)

# Set when this process put the stand-in in place.
_fallback_reason = None

# Analog prototype of the K-weighting pre-filter (the values libebur128 uses).
_SHELF_F0 = 1681.974450955533
_SHELF_GAIN_DB = 3.999843853973347
_SHELF_Q = 0.7071752369554196
_HIGHPASS_F0 = 38.13547087602444
_HIGHPASS_Q = 0.5003270373238773

# Impulse responses are cut where they have died away below this level.
_IR_FLOOR = 1e-12
_ir_cache = {}


def install():
    """Make ``import loudness`` work. True = native library in use, False = numpy stand-in."""
    global _fallback_reason
    present = sys.modules.get("loudness")
    if present is not None:
        return getattr(present, "__jarvis_fallback__", False) is not True
    try:
        import loudness  # noqa: F401
    except (ImportError, OSError) as error:
        stand_in = types.ModuleType("loudness", "numpy BS.1770 loudness used when the native DLL is blocked.")
        stand_in.__jarvis_fallback__ = True
        stand_in.integrated_loudness = integrated_loudness
        sys.modules["loudness"] = stand_in
        _fallback_reason = str(error)
        return False
    return True


def fallback_reason():
    """Why the stand-in was installed by this process, or None."""
    return _fallback_reason


def _k_weighting(rate):
    """The two K-weighting biquads for this sample rate, each as (b, a) coefficient lists."""
    k = math.tan(math.pi * _SHELF_F0 / rate)
    v_high = 10.0 ** (_SHELF_GAIN_DB / 20.0)
    v_band = v_high ** 0.4996667741545416
    norm = 1.0 + k / _SHELF_Q + k * k
    shelf_b = [(v_high + v_band * k / _SHELF_Q + k * k) / norm,
               2.0 * (k * k - v_high) / norm,
               (v_high - v_band * k / _SHELF_Q + k * k) / norm]
    shelf_a = [1.0, 2.0 * (k * k - 1.0) / norm, (1.0 - k / _SHELF_Q + k * k) / norm]

    k = math.tan(math.pi * _HIGHPASS_F0 / rate)
    norm = 1.0 + k / _HIGHPASS_Q + k * k
    high_b = [1.0, -2.0, 1.0]
    high_a = [1.0, 2.0 * (k * k - 1.0) / norm, (1.0 - k / _HIGHPASS_Q + k * k) / norm]
    return (shelf_b, shelf_a), (high_b, high_a)


def _impulse_response(rate):
    """Impulse response of both filters in a row, computed once per sample rate."""
    cached = _ir_cache.get(rate)
    if cached is not None:
        return cached
    (sb, sa), (hb, ha) = _k_weighting(rate)
    b = np.convolve(sb, hb)
    a = np.convolve(sa, ha)
    order = len(a) - 1
    limit = max(rate * 4, 4096)
    out = []
    past_x = [0.0] * (order + 1)
    past_y = [0.0] * order
    quiet_run = 0
    for n in range(limit):
        past_x = [1.0 if n == 0 else 0.0] + past_x[:-1]
        y = sum(b[i] * past_x[i] for i in range(order + 1)) - sum(a[i + 1] * past_y[i] for i in range(order))
        past_y = [y] + past_y[:-1]
        out.append(y)
        quiet_run = quiet_run + 1 if abs(y) < _IR_FLOOR else 0
        if n > 64 and quiet_run >= 64:
            break
    response = np.asarray(out, dtype=np.float64)
    _ir_cache[rate] = response
    return response


def _k_filter(samples, rate):
    """Apply K-weighting from zero state, by FFT convolution (equal to the IIR filter)."""
    response = _impulse_response(rate)
    count = samples.shape[0]
    size = count + len(response) - 1
    fft_size = 1 << max(0, (size - 1).bit_length())
    spectrum = np.fft.rfft(response, fft_size)
    signal = np.fft.rfft(samples, fft_size, axis=0)
    filtered = np.fft.irfft(signal * spectrum[:, None], fft_size, axis=0)
    return filtered[:count]


def integrated_loudness(data, rate):
    """BS.1770 integrated loudness of float samples (-1..1) in LUFS."""
    rate = int(rate)
    if rate <= 0:
        raise ValueError("sample rate must be positive")
    audio = np.asarray(data, dtype=np.float64)
    if audio.ndim == 1:
        audio = audio[:, None]
    if audio.ndim != 2 or audio.shape[1] == 0:
        raise ValueError("audio must be shaped (samples,) or (samples, channels)")
    channels = audio.shape[1]
    if channels > len(CHANNEL_WEIGHTS):
        raise ValueError("at most five channels are supported")
    block = int(round(BLOCK_SECS * rate))
    if audio.shape[0] < block:
        raise ValueError("audio is shorter than one gating block")

    weighted = _k_filter(audio, rate)
    step = int(round(STEP_SECS * rate))
    starts = range(0, audio.shape[0] - block + 1, step)
    squares = weighted * weighted
    # Running sum makes every block's mean square one subtraction.
    running = np.vstack([np.zeros((1, channels)), np.cumsum(squares, axis=0)])
    first = np.fromiter(starts, dtype=np.int64)
    per_channel = (running[first + block] - running[first]) / block
    gains = np.asarray(CHANNEL_WEIGHTS[:channels])
    power = per_channel @ gains

    with np.errstate(divide="ignore"):
        loudness = -0.691 + 10.0 * np.log10(power)
    kept = power[loudness > ABSOLUTE_GATE_LUFS]
    if kept.size == 0:
        return float("-inf")
    threshold = -0.691 + 10.0 * math.log10(float(np.mean(kept))) + RELATIVE_GATE_LU
    with np.errstate(divide="ignore"):
        kept_loudness = -0.691 + 10.0 * np.log10(kept)
    final = kept[kept_loudness > threshold]
    if final.size == 0:
        return float("-inf")
    return float(-0.691 + 10.0 * math.log10(float(np.mean(final))))
