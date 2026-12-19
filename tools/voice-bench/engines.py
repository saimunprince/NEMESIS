"""Speech engines behind one interface, so the current offline pipeline and any installed
alternative are scored on exactly the same clips and in exactly the same way.

Speech to text (AsrEngine):
    app-offline-base / app-offline-small
        the app's own offline ears: jarvis_voice.offline_voice.transcribe, the function the
        voice engine calls (Whisper through sherpa-onnx, hex tokens, 28 s windows, the
        non-speech filter). This is "the current offline pipeline".
    whisper-<size>
        any sherpa-onnx Whisper folder found in voice-runtime/models/offline
        (sherpa-onnx-whisper-<size>/<size>-encoder.int8.onnx ...), decoded directly. Also
        reports the language Whisper detected, which the app path does not return. base and
        small run only when named (the app path already runs them).
    --engine-file adapter.py
        anything else: a Python file that defines ENGINES (a list) or engines() returning
        AsrEngine / WakeEngine objects. Nothing is downloaded by this harness.

Wake word (WakeEngine):
    app-kws    the app's offline keyword spotter (wake_word_bg.py: sherpa-onnx GigaSpeech
               zipformer, the same keyword list, boosts and thresholds).

Every engine says whether it can run here (available() -> (ok, reason)), and is loaded once
per language setting; the load time is measured. Settings are the app's Language choices:
auto (detect), bn (Bangla), en (English).
"""

from __future__ import annotations

import importlib.util
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np

import benchlib as bl

SETTINGS = ("auto", "bn", "en")
APP_EARS = ("base", "small")


@dataclass
class Transcript:
    text: str
    detected: str = ""  # language the engine detected ("" when it does not say)


class AsrEngine:
    """Speech to text. Subclasses set name / description and implement the methods."""

    name = "asr"
    description = ""
    default = True  # part of a run that names no engines
    settings: tuple[str, ...] = SETTINGS
    kind = "asr"

    def available(self) -> tuple[bool, str]:
        return True, ""

    def load(self, setting: str) -> None:
        """Get ready for a language setting (may be slow: it is timed)."""

    def transcribe(self, samples: np.ndarray, rate: int, setting: str) -> Transcript:
        raise NotImplementedError

    def unload(self) -> None:
        """Free the model (one model in memory at a time)."""


class WakeEngine:
    """Wake word: which keywords fired on a clip."""

    name = "wake"
    description = ""
    default = True
    kind = "wake"

    def available(self) -> tuple[bool, str]:
        return True, ""

    def load(self) -> None:
        pass

    def spot(self, samples: np.ndarray, rate: int) -> list[str]:
        raise NotImplementedError

    def unload(self) -> None:
        pass


# ── Whisper (sherpa-onnx), any size ──────────────────────────────────────────


def whisper_files(folder: Path) -> dict | None:
    """encoder / decoder / tokens of a sherpa-onnx Whisper folder (int8 preferred), or None."""
    folder = Path(folder)
    if not folder.is_dir():
        return None
    found = {}
    for part in ("encoder", "decoder"):
        int8 = sorted(folder.glob(f"*-{part}.int8.onnx"))
        plain = sorted(folder.glob(f"*-{part}.onnx"))
        if not (int8 or plain):
            return None
        found[part] = (int8 or plain)[0]
    tokens = sorted(folder.glob("*-tokens.txt")) or sorted(folder.glob("tokens.txt"))
    if not tokens:
        return None
    found["tokens"] = tokens[0]
    return found


class SherpaWhisper(AsrEngine):
    WINDOW_SECS = 28.0  # same window as the app (offline_voice.WHISPER_WINDOW_SECS)

    def __init__(self, folder: Path, threads: int = 4):
        self.folder = Path(folder)
        size = self.folder.name.replace("sherpa-onnx-whisper-", "")
        self.name = f"whisper-{size}"
        # base and small are already run through the app's own path (app-offline-*): run directly
        # only when named (for language ID), so a default run does not decode the same model twice.
        self.default = size not in APP_EARS
        self.description = f"sherpa-onnx Whisper {size}, decoded directly (int8, {threads} threads)"
        self.threads = threads
        self._model = None
        self._setting = None

    def available(self):
        if whisper_files(self.folder) is None:
            return False, f"model files not found in {self.folder}"
        try:
            import sherpa_onnx  # noqa: F401
        except ImportError:
            return False, "sherpa-onnx is not installed in this Python"
        return True, ""

    def load(self, setting):
        import sherpa_onnx

        files = whisper_files(self.folder)
        tokens = bl.whisper_tokens.hex_tokens_file(files["tokens"], bl.AUDIO_DIR / "_tokens")
        self._model = sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=str(files["encoder"]), decoder=str(files["decoder"]), tokens=str(tokens),
            language="" if setting == "auto" else setting, task="transcribe", num_threads=self.threads,
        )
        self._setting = setting

    def transcribe(self, samples, rate, setting):
        if self._model is None or self._setting != setting:
            self.load(setting)
        window = int(self.WINDOW_SECS * rate)
        texts, detected = [], ""
        for start in range(0, max(1, samples.size), window):
            text, _app, lang = bl.decode(self._model, samples[start:start + window], rate)
            if text:
                texts.append(text)
            detected = detected or lang
        return Transcript(" ".join(texts), detected)

    def unload(self):
        self._model = None
        self._setting = None


# ── The app's own offline ears ───────────────────────────────────────────────


class AppOffline(AsrEngine):
    """jarvis_voice.offline_voice.transcribe with the chosen ears (base or small)."""

    def __init__(self, ears: str = "base", models_dir: Path | None = None):
        self.ears = ears
        self.models_dir = Path(models_dir) if models_dir else bl.MODELS_DIR
        self.name = f"app-offline-{ears}"
        self.description = f"the app's offline ears (jarvis_voice.offline_voice.transcribe), Whisper {ears}"
        self._module = None

    def _offline_voice(self):
        if self._module is None:
            if str(bl.REPO / "jarvis-voice") not in sys.path:
                sys.path.insert(0, str(bl.REPO / "jarvis-voice"))
            from jarvis_voice import offline_voice

            self._module = offline_voice
        return self._module

    def available(self):
        folder = bl.WHISPER.get(self.ears, (f"sherpa-onnx-whisper-{self.ears}",))[0]
        if whisper_files(self.models_dir / folder) is None:
            return False, f"Whisper {self.ears} is not installed in {self.models_dir}"
        try:
            self._offline_voice()
        except Exception as error:  # noqa: BLE001 — pipecat / loguru missing: say why
            return False, f"the voice engine cannot be imported here ({type(error).__name__}: {error})"
        return True, ""

    def _language(self, setting):
        return self._offline_voice().stt_language("auto" if setting == "auto" else setting)

    def load(self, setting):
        module = self._offline_voice()
        used = module.set_ears(self.ears, self.models_dir)
        if used != self.ears:
            raise RuntimeError(f"the app picked Whisper {used}, not {self.ears}")
        module.recognizer(self._language(setting))

    def transcribe(self, samples, rate, setting):
        pcm16 = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2").tobytes()
        return Transcript(self._offline_voice().transcribe(pcm16, rate, self._language(setting)))

    def unload(self):
        module = self._module
        if module is not None:
            for key in [k for k in module._models if k and k[0] == "stt"]:
                module._models.pop(key, None)


# ── The app's offline wake word ──────────────────────────────────────────────


def _wake_module():
    spec = importlib.util.spec_from_file_location("wake_word_bg_bench", bl.REPO / "wake_word_bg.py")
    module = importlib.util.module_from_spec(spec)
    # wake_word_bg reads --name from argv at import; the bench passes names explicitly.
    saved = sys.argv
    sys.argv = [saved[0]]
    try:
        spec.loader.exec_module(module)
    finally:
        sys.argv = saved
    return module


class AppKws(WakeEngine):
    def __init__(self, models_dir: Path | None = None, names: tuple[str, ...] = ()):
        self.models_dir = Path(models_dir) if models_dir else bl.MODELS_DIR
        self.names = tuple(names)
        self.name = "app-kws"
        self.description = "the app's offline wake word (wake_word_bg.py, sherpa-onnx GigaSpeech KWS)" + (
            f", extra names: {', '.join(self.names)}" if self.names else "")
        self._wake = None
        self._spotter = None

    def available(self):
        try:
            self._wake = self._wake or _wake_module()
        except Exception as error:  # noqa: BLE001
            return False, f"wake_word_bg.py cannot be loaded ({type(error).__name__}: {error})"
        if self._wake.find_kws_model(str(self.models_dir)) is None:
            return False, f"the wake-word model is not installed in {self.models_dir}"
        try:
            import sherpa_onnx  # noqa: F401
        except ImportError:
            return False, "sherpa-onnx is not installed in this Python"
        return True, ""

    def load(self):
        self._wake = self._wake or _wake_module()
        model = self._wake.find_kws_model(str(self.models_dir))
        keywords = self._wake.write_keywords_file(model, set(self.names))
        try:
            self._spotter = self._wake.make_spotter(model, keywords)
        finally:
            Path(keywords).unlink(missing_ok=True)

    def spot(self, samples, rate):
        if self._spotter is None:
            self.load()
        if rate != self._wake.SAMPLE_RATE:
            import soxr

            samples = soxr.resample(samples, rate, self._wake.SAMPLE_RATE).astype(np.float32)
        return [str(hit) for hit in self._wake.spot_samples(self._spotter, samples)]

    def unload(self):
        self._spotter = None


# ── Discovery and plug-ins ───────────────────────────────────────────────────


def discover(models_dir: Path | None = None, threads: int = 4) -> list:
    """Every built-in engine, available or not (available() says which)."""
    models_dir = Path(models_dir) if models_dir else bl.MODELS_DIR
    engines: list = [AppOffline(ears, models_dir) for ears in APP_EARS]
    if models_dir.is_dir():
        for folder in sorted(models_dir.glob("sherpa-onnx-whisper-*")):
            if folder.is_dir():
                engines.append(SherpaWhisper(folder, threads))
    engines.append(AppKws(models_dir))
    return engines


def load_engine_file(path: Path) -> list:
    """Engines from an adapter file: ENGINES (a list) or engines() (returning one)."""
    path = Path(path)
    spec = importlib.util.spec_from_file_location(f"voice_bench_adapter_{path.stem}", path)
    if spec is None or spec.loader is None:
        raise ValueError(f"{path}: not a Python file")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    found = module.engines() if callable(getattr(module, "engines", None)) else getattr(module, "ENGINES", None)
    if not isinstance(found, (list, tuple)) or not found:
        raise ValueError(f"{path}: define ENGINES (a list) or engines()")
    for engine in found:
        if not isinstance(engine, (AsrEngine, WakeEngine)):
            raise ValueError(f"{path}: {engine!r} is not an AsrEngine or WakeEngine")
    return list(found)


def pick(engines: list, names: list[str], kind: str) -> tuple[list, list[str]]:
    """The named engines of a kind ([] names = every available default one), and notes on the rest.
    Names that are not engines of any kind are reported by unknown_names()."""
    notes, chosen = [], []
    by_name = {e.name: e for e in engines if e.kind == kind}
    for engine in by_name.values():
        if names and engine.name not in names:
            continue
        if not names and not getattr(engine, "default", True):
            continue
        ok, reason = engine.available()
        if ok:
            chosen.append(engine)
        else:
            notes.append(f"{engine.name}: skipped, {reason}")
    return chosen, notes


def unknown_names(engines: list, names: list[str]) -> list[str]:
    known = {e.name for e in engines}
    return [name for name in names if name not in known]
