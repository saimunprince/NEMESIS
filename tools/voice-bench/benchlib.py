"""Shared pieces of the offline speech benchmark: dataset, text metrics, audio, models.

Pure Python + numpy for everything except the model loaders (sherpa-onnx, imported on use),
so the metrics and the dataset checks run in tests without any model installed.

Metrics
    WER          word error rate on normalised text (English and Banglish).
    CER          character error rate on normalised text, spaces removed (Bangla).
    roman CER    both sides turned into rough Latin letters, then folded (h dropped,
                 y->i, w->u, v->b, z->j, repeats collapsed) before CER. Whisper often writes
                 Bangla in Latin letters; this asks "did it hear the right sounds" rather
                 than "did it use the right script". Approximate by design.
"""

from __future__ import annotations

import json
import re
import sys
import unicodedata
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
# The hex-token helpers are shared with the engine (jarvis_voice.whisper_tokens, stdlib only).
if str(REPO / "jarvis-voice") not in sys.path:
    sys.path.insert(0, str(REPO / "jarvis-voice"))

from jarvis_voice import whisper_tokens  # noqa: E402

DATASET = HERE / "dataset.json"
AUDIO_DIR = HERE / "audio"
RESULTS_DIR = HERE / "results"
MODELS_DIR = REPO / "voice-runtime" / "models" / "offline"

SAMPLE_RATE = 16000
LANGS = ("bn", "en", "mixed")
CATEGORIES = ("bangla", "english", "banglish", "names_terms", "numbers", "commands")
# Audio variants made from the TTS voices; "mine" recordings only have "clean".
VARIANTS = ("clean", "slow", "fast", "noise")
VARIANT_SPEED = {"clean": 1.0, "slow": 0.9, "fast": 1.1, "noise": 1.0}
NOISE_SNR_DB = 15.0
# Silence around each clip, like the app's VAD segment plus its trailing pad.
LEAD_SILENCE_SECS = 0.2
TRAIL_SILENCE_SECS = 0.3
SEGMENT_GAP_SECS = 0.06

WHISPER = {
    "base": ("sherpa-onnx-whisper-base", "base-encoder.int8.onnx", "base-decoder.int8.onnx", "base-tokens.txt"),
    "small": ("sherpa-onnx-whisper-small", "small-encoder.int8.onnx", "small-decoder.int8.onnx", "small-tokens.txt"),
}
VOICES = {
    "en": ("vits-piper-en_US-lessac-medium-int8", "en_US-lessac-medium.onnx"),
    "bn": ("vits-mimic3-bn-multi_low", "bn-multi_low.onnx"),
}

_BENGALI_CHAR = re.compile(r"[ঀ-৿]")
_ID = re.compile(r"^[a-z]{2}\d{2}$")


# ── Dataset ──────────────────────────────────────────────────────────────────


def load_dataset(path: Path = DATASET) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    problems = validate_dataset(data)
    if problems:
        raise ValueError("dataset.json is not valid: " + "; ".join(problems))
    return data["items"]


def validate_dataset(data: dict) -> list[str]:
    """Every problem with the dataset, as text ([] = fine)."""
    problems: list[str] = []
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        return ["'items' must be a non-empty list"]
    seen: set[str] = set()
    for index, item in enumerate(items):
        where = f"item {index}"
        if not isinstance(item, dict):
            problems.append(f"{where}: not an object")
            continue
        missing = [key for key in ("id", "category", "lang", "text") if not isinstance(item.get(key), str) or not item.get(key).strip()]
        if missing:
            problems.append(f"{where}: missing {', '.join(missing)}")
            continue
        where = item["id"]
        if not _ID.match(item["id"]):
            problems.append(f"{where}: id must look like ab01")
        if item["id"] in seen:
            problems.append(f"{where}: duplicate id")
        seen.add(item["id"])
        if item["category"] not in CATEGORIES:
            problems.append(f"{where}: unknown category {item['category']}")
        if item["lang"] not in LANGS:
            problems.append(f"{where}: lang must be one of {LANGS}")
            continue
        has_bn = bool(_BENGALI_CHAR.search(item["text"]))
        has_latin = bool(re.search(r"[A-Za-z]", item["text"]))
        if item["lang"] == "bn" and (not has_bn or has_latin):
            problems.append(f"{where}: lang bn must be Bengali script only")
        if item["lang"] == "en" and has_bn:
            problems.append(f"{where}: lang en must not contain Bengali script")
        if item["lang"] == "mixed" and not (has_bn and has_latin):
            problems.append(f"{where}: lang mixed needs both Bengali script and English words")
        if "command" in item and not valid_command_label(item["command"]):
            problems.append(f"{where}: command must be 'brain' or a quick-command label like quick:key/volume_up")
        keywords = item.get("keywords")
        if keywords is not None and (not isinstance(keywords, list) or not all(isinstance(k, str) and k.strip() for k in keywords)):
            problems.append(f"{where}: keywords must be a list of non-empty strings")
    return problems


# The route a line should take: "brain" (the model answers it) or one of the app's quick commands
# (src/renderer/services/quickCommands.ts, read through intent.mjs). Items without a label are
# "brain". The ids after key/ are the app's own; site/ and app/ take the app's table ids; a kind
# with no id (time, date, lock, and any the matcher learns later) is quick:<kind>.
_COMMAND_LABEL = re.compile(
    r"^(?:brain|quick:(?:key/(?:volume_up|volume_down|mute|play_pause|next|previous)|site/[a-z_]+|app/[a-z_]+|[a-z_]+))$"
)


def valid_command_label(label) -> bool:
    return isinstance(label, str) and bool(_COMMAND_LABEL.match(label))


def command_label(item: dict) -> str:
    """The expected route of a dataset item (brain unless labelled)."""
    return item.get("command") or "brain"


def expected_lang_ok(item_lang: str, detected: str) -> bool:
    """Is Whisper's detected language right? Banglish counts as right for bn or en."""
    detected = (detected or "").strip("<|>").lower()
    if item_lang == "mixed":
        return detected in ("bn", "en")
    return detected == item_lang


# ── Text normalisation and metrics ───────────────────────────────────────────

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
# Zero-width joiner / non-joiner: they change how a conjunct is drawn, not the word. Left in,
# they are format characters and would split one word into two.
_ZERO_WIDTH = re.compile("[\u200c\u200d]")
# Khanda ta written the old way (ta + hasant + ZWNJ/ZWJ) -> the one letter ৎ.
_KHANDA_TA_OLD = re.compile("\u09a4\u09cd[\u200c\u200d]")


def normalize(text: str) -> str:
    """Lowercase, Bangla digits -> ASCII, punctuation (incl. the daari) -> space.

    Bengali: NFC (which also gives one spelling of য়, ড়, ঢ়), the old khanda-ta spelling -> ৎ,
    zero-width joiners dropped."""
    text = _KHANDA_TA_OLD.sub("\u09ce", unicodedata.normalize("NFC", text))
    text = _ZERO_WIDTH.sub("", text).translate(_BN_DIGITS).lower()
    # Keep letters, digits and Bengali combining marks; everything else separates words.
    out = []
    for char in text:
        cat = unicodedata.category(char)
        out.append(char if cat[0] in ("L", "N", "M") else " ")
    return " ".join("".join(out).split())


def edit_distance(ref: list, hyp: list) -> int:
    """Levenshtein distance between two sequences."""
    if not ref:
        return len(hyp)
    previous = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        current = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, 1):
            current[j] = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (r != h))
        previous = current
    return previous[-1]


def wer_counts(reference: str, hypothesis: str) -> tuple[int, int]:
    """(errors, reference words) after normalisation."""
    ref, hyp = normalize(reference).split(), normalize(hypothesis).split()
    return edit_distance(ref, hyp), len(ref)


def cer_counts(reference: str, hypothesis: str) -> tuple[int, int]:
    """(errors, reference characters) after normalisation, spaces ignored."""
    ref, hyp = list(normalize(reference).replace(" ", "")), list(normalize(hypothesis).replace(" ", ""))
    return edit_distance(ref, hyp), len(ref)


def wer(reference: str, hypothesis: str) -> float:
    errors, total = wer_counts(reference, hypothesis)
    return errors / total if total else float(bool(errors))


def cer(reference: str, hypothesis: str) -> float:
    errors, total = cer_counts(reference, hypothesis)
    return errors / total if total else float(bool(errors))


# Rough Bengali -> Latin (as a Bangladeshi would type Banglish). Good enough for a CER.
_BN_CONSONANTS = {
    "ক": "k", "খ": "kh", "গ": "g", "ঘ": "gh", "ঙ": "ng", "চ": "ch", "ছ": "chh", "জ": "j", "ঝ": "jh", "ঞ": "n",
    "ট": "t", "ঠ": "th", "ড": "d", "ঢ": "dh", "ণ": "n", "ত": "t", "থ": "th", "দ": "d", "ধ": "dh", "ন": "n",
    "প": "p", "ফ": "f", "ব": "b", "ভ": "bh", "ম": "m", "য": "j", "র": "r", "ল": "l", "শ": "sh", "ষ": "sh",
    "স": "s", "হ": "h", "ড়": "r", "ঢ়": "rh", "য়": "y", "ৎ": "t",
}
_BN_NUKTA = {"ড": "ড়", "ঢ": "ঢ়", "য": "য়"}
_BN_VOWELS = {"অ": "o", "আ": "a", "ই": "i", "ঈ": "i", "উ": "u", "ঊ": "u", "ঋ": "ri", "এ": "e", "ঐ": "oi", "ও": "o", "ঔ": "ou"}
_BN_SIGNS = {"া": "a", "ি": "i", "ী": "i", "ু": "u", "ূ": "u", "ৃ": "ri", "ে": "e", "ৈ": "oi", "ো": "o", "ৌ": "ou"}
_BN_OTHER = {"ং": "ng", "ঃ": "h", "ঁ": "", "্": "", "়": ""}
_HASANT = "্"


def bengali_to_latin(text: str) -> str:
    """Bengali script -> rough Latin letters. Other characters pass through."""
    chars = list(unicodedata.normalize("NFC", text).translate(_BN_DIGITS))
    # Join consonant + nukta into one letter (NFC keeps them apart for these three).
    merged: list[str] = []
    for char in chars:
        if char == "়" and merged and merged[-1] in _BN_NUKTA:
            merged[-1] = _BN_NUKTA[merged[-1]]
        else:
            merged.append(char)
    out: list[str] = []
    for i, char in enumerate(merged):
        if char in _BN_CONSONANTS:
            out.append(_BN_CONSONANTS[char])
            nxt = merged[i + 1] if i + 1 < len(merged) else ""
            # Inherent vowel: not before a vowel sign / hasant, and dropped at the end of a word.
            if nxt in _BN_CONSONANTS or nxt in ("ং", "ঃ"):
                out.append("o")
        elif char in _BN_VOWELS:
            out.append(_BN_VOWELS[char])
        elif char in _BN_SIGNS:
            out.append(_BN_SIGNS[char])
        elif char in _BN_OTHER:
            out.append(_BN_OTHER[char])
        else:
            out.append(char)
    return "".join(out)


# Whisper often writes Bangla speech in Devanagari or Urdu script. Devanagari maps onto the
# Bengali block (same layout, +0x80) apart from a few letters; Urdu gets a rough letter map.
_DEVANAGARI_EXTRA = {"व": "ব", "ऑ": "অ", "ॉ": "ো", "ॅ": "ে", "ऍ": "এ", "ळ": "ল", "ऱ": "র", "।": " ", "॥": " "}
_URDU = str.maketrans({
    "ا": "a", "آ": "a", "ب": "b", "پ": "p", "ت": "t", "ٹ": "t", "ث": "s", "ج": "j", "چ": "ch", "ح": "h", "خ": "kh",
    "د": "d", "ڈ": "d", "ذ": "z", "ر": "r", "ڑ": "r", "ز": "z", "ژ": "j", "س": "s", "ش": "sh", "ص": "s", "ض": "z",
    "ط": "t", "ظ": "z", "ع": "a", "غ": "g", "ف": "f", "ق": "k", "ک": "k", "ك": "k", "گ": "g", "ل": "l", "م": "m",
    "ن": "n", "ں": "n", "و": "o", "ہ": "h", "ه": "h", "ھ": "h", "ی": "i", "ي": "i", "ے": "e", "ئ": "i", "ء": "",
    "ۂ": "h", "ة": "h", "أ": "a", "إ": "i", "ؤ": "o",
})


def devanagari_to_bengali(text: str) -> str:
    out = []
    for char in unicodedata.normalize("NFD", text):
        if char in _DEVANAGARI_EXTRA:
            out.append(_DEVANAGARI_EXTRA[char])
        elif "ऀ" <= char <= "ॿ":
            shifted = chr(ord(char) + 0x80)
            out.append(shifted if unicodedata.name(shifted, "") else "")
        else:
            out.append(char)
    return unicodedata.normalize("NFC", "".join(out))


def roman_fold(text: str) -> str:
    """Text in any script (Latin, Bengali, Devanagari, Urdu) -> folded Latin letters."""
    latin = bengali_to_latin(devanagari_to_bengali(normalize(text))).translate(_URDU)
    latin = "".join(c for c in unicodedata.normalize("NFKD", latin) if not unicodedata.combining(c))
    latin = latin.lower().replace("h", "").replace("y", "i").replace("w", "u").replace("v", "b").replace("z", "j").replace("q", "k")
    latin = re.sub(r"[^a-z0-9 ]", "", latin)
    latin = re.sub(r"(.)\1+", r"\1", latin)
    return " ".join(latin.split())


def roman_cer_counts(reference: str, hypothesis: str) -> tuple[int, int]:
    ref, hyp = list(roman_fold(reference).replace(" ", "")), list(roman_fold(hypothesis).replace(" ", ""))
    return edit_distance(ref, hyp), len(ref)


def roman_cer(reference: str, hypothesis: str) -> float:
    errors, total = roman_cer_counts(reference, hypothesis)
    return errors / total if total else float(bool(errors))


def bengali_share(text: str) -> float:
    """Fraction of letters in Bengali script (0 when there are no letters)."""
    letters = [c for c in text if unicodedata.category(c)[0] == "L" or _BENGALI_CHAR.match(c)]
    return sum(1 for c in letters if _BENGALI_CHAR.match(c)) / len(letters) if letters else 0.0


def script_segments(text: str) -> list[tuple[str, str]]:
    """Mixed text -> [(voice, piece)]: runs of Bengali script -> 'bn', the rest -> 'en'."""
    segments: list[tuple[str, str]] = []
    for word in text.split():
        voice = "bn" if _BENGALI_CHAR.search(word) else "en"
        if segments and segments[-1][0] == voice:
            segments[-1] = (voice, segments[-1][1] + " " + word)
        else:
            segments.append((voice, word))
    return segments


# ── Audio ────────────────────────────────────────────────────────────────────


def pink_noise(n: int, seed: int) -> np.ndarray:
    """Pink-ish (1/f) noise, unit RMS, reproducible from the seed."""
    rng = np.random.default_rng(seed)
    spectrum = np.fft.rfft(rng.standard_normal(n))
    freqs = np.fft.rfftfreq(n)
    freqs[0] = freqs[1] if n > 1 else 1.0
    noise = np.fft.irfft(spectrum / np.sqrt(freqs), n).astype(np.float32)
    rms = float(np.sqrt(np.mean(noise**2))) or 1.0
    return noise / rms


def add_noise(samples: np.ndarray, snr_db: float, seed: int) -> np.ndarray:
    """Mix noise at the given SNR (speech power measured over the whole clip)."""
    speech_rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
    if speech_rms == 0:
        return samples.astype(np.float32)
    noise = pink_noise(samples.size, seed) * speech_rms / (10 ** (snr_db / 20))
    mixed = samples + noise
    peak = float(np.max(np.abs(mixed)))
    return (mixed / peak * 0.95 if peak > 0.99 else mixed).astype(np.float32)


def snr_db(clean: np.ndarray, noisy: np.ndarray) -> float:
    noise = noisy.astype(np.float64) - clean.astype(np.float64)
    return 10 * np.log10(np.mean(clean.astype(np.float64) ** 2) / np.mean(noise**2))


def write_wav(path: Path, samples: np.ndarray, rate: int = SAMPLE_RATE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())


def read_wav(path: Path) -> tuple[np.ndarray, int]:
    """Mono float32 samples and the rate (stereo is averaged)."""
    with wave.open(str(path), "rb") as src:
        rate, channels, width = src.getframerate(), src.getnchannels(), src.getsampwidth()
        raw = src.readframes(src.getnframes())
    if width != 2:
        raise ValueError(f"{path}: only 16-bit WAV is supported")
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples, rate


def clip_path(audio_set: str, variant: str, item_id: str, root: Path = AUDIO_DIR) -> Path:
    return root / audio_set / variant / f"{item_id}.wav"


# ── Models ───────────────────────────────────────────────────────────────────


def whisper_installed(name: str, root: Path = MODELS_DIR) -> bool:
    folder, *files = WHISPER[name]
    return all((root / folder / f).exists() for f in files)


def voices_installed(root: Path = MODELS_DIR) -> bool:
    return all((root / folder / model).exists() for folder, model in VOICES.values())


def hex_tokens_file(name: str, root: Path = MODELS_DIR, cache: Path = AUDIO_DIR / "_tokens") -> Path:
    """A copy of Whisper's tokens.txt whose every token reads as the hex of its bytes.

    Same fix as the app (jarvis_voice.whisper_tokens): sherpa-onnx turns each token into
    text on its own, so a Bengali letter split over two tokens is lost from result.text.
    The bench keeps its copies under audio/ (not committed).
    """
    folder, _encoder, _decoder, tokens = WHISPER[name]
    return whisper_tokens.hex_tokens_file(root / folder / tokens, cache)


def load_whisper(name: str, language: str = "", threads: int = 4, root: Path = MODELS_DIR):
    """Whisper with hex tokens (see hex_tokens_file); use decode() to read its results."""
    import sherpa_onnx

    folder, encoder, decoder, _tokens = WHISPER[name]
    base = root / folder
    return sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=str(base / encoder), decoder=str(base / decoder), tokens=str(hex_tokens_file(name, root)),
        language=language, task="transcribe", num_threads=threads,
    )


def texts_from_hex_tokens(tokens: list[str]) -> tuple[str, str]:
    """(real text: bytes joined then decoded, text the old app got: each token decoded on its own)."""
    real = whisper_tokens.text_from_hex_tokens(tokens)
    if real is None:  # not hex tokens: nothing to rejoin
        real = " ".join("".join(tokens).split())
    return real, whisper_tokens.per_token_text(tokens)


def load_voice(language: str, threads: int = 4, root: Path = MODELS_DIR):
    import sherpa_onnx

    folder, model = VOICES[language]
    base = root / folder
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            vits=sherpa_onnx.OfflineTtsVitsModelConfig(model=str(base / model), tokens=str(base / "tokens.txt"), data_dir=str(base / "espeak-ng-data")),
            num_threads=threads,
        ),
    )
    return sherpa_onnx.OfflineTts(config)


def decode(recognizer, samples: np.ndarray, rate: int) -> tuple[str, str, str]:
    """One clip -> (real text, text the app got before the hex-token fix, detected language).

    Same call the app makes (one window; benchmark clips are short). Needs a recognizer
    from load_whisper (hex tokens)."""
    stream = recognizer.create_stream()
    stream.accept_waveform(rate, samples)
    recognizer.decode_stream(stream)
    result = stream.result
    real, app = texts_from_hex_tokens(list(result.tokens))
    return real, app, str(getattr(result, "lang", "") or "").strip("<|>")
