"""Scores for the voice benchmark: one row per (engine, language setting, clip), then pooled
tables by language, condition, microphone and speaker.

Speech (utterances)
    WER                word error rate on normalised text (benchlib.normalize: NFC, Bangla
                       digits, khanda ta, zero-width joiners, punctuation incl. the daari).
    WER tolerant       WER after also folding Bengali spellings that ASR systems write either
                       way and that do not change the word for a listener (ি/ী, ু/ূ, ই/ঈ, উ/ঊ,
                       ন/ণ, শ/ষ, chandrabindu dropped). Reported next to WER, never instead of it.
    CER                character error rate (Bangla lines).
    roman CER          script-blind CER (benchlib.roman_fold): did it hear the right sounds.
    BN words / EN words
                       mixed-language handling: the reference words of each language that came
                       through, after aligning both sides in rough Latin letters. A word counts
                       as through when its folded spelling is within a third of its length of
                       the heard word (first value; set so ajke/ajk counts and ajke/kal does not).
    command            the route the app's quick-command matcher (intent.mjs) gives the heard
                       text, against the label. Quick-command lines: share routed right. Brain
                       lines: share wrongly turned into a quick command (a false command).
                       "matcher on reference" is the same matcher on the perfect transcript: the
                       ceiling the speech engine cannot beat.
    keywords           share of labelled names / numbers found in the heard text (script-blind).
    lang-ID            engines that report a language: right for the line (Banglish: bn or en).
    empty              transcripts with no text (silence, the non-speech filter, or a decode
                       that failed inside the engine: sherpa-onnx then prints the error and
                       returns nothing). Counted as all words missed, and shown so it is seen.
    delay              decode seconds per clip (mean, p50, p90) and real-time factor. This is
                       the speech engine's own time on the whole clip, not the voice turn's
                       end-to-end delay (that is PERFORMANCE_BASELINE.md).

Wake word
    hit rate           wake lines where a keyword fired.
    false wakes        lines that must not wake, where one fired (and the share).
    false wakes / hour on background recordings: hits per hour of audio.

Groups with fewer than MIN_GROUP clips are marked "*": too few to say anything (first value).
"""

from __future__ import annotations

import json
import shutil
import statistics
import subprocess

import benchlib as bl

MIN_GROUP = 20  # first value: below this a rate is shown but marked as too few clips
WORD_MATCH_RATIO = 1 / 3  # first value, see the module docstring
INTENT = bl.HERE / "intent.mjs"

_BN_TOLERANT = str.maketrans({"ী": "ি", "ূ": "ু", "ঈ": "ই", "ঊ": "উ", "ণ": "ন", "ষ": "শ", "ঁ": None})


def tolerant(text: str) -> str:
    return bl.normalize(text).translate(_BN_TOLERANT)


def wer_tolerant_counts(reference: str, hypothesis: str) -> tuple[int, int]:
    ref, hyp = tolerant(reference).split(), tolerant(hypothesis).split()
    return bl.edit_distance(ref, hyp), len(ref)


def word_lang(word: str) -> str:
    return "bn" if bl._BENGALI_CHAR.search(word) else "en"


def _close(ref_word: str, hyp_word: str) -> bool:
    if ref_word == hyp_word:
        return True
    return bl.edit_distance(list(ref_word), list(hyp_word)) <= WORD_MATCH_RATIO * max(1, len(ref_word))


def words_through(reference: str, hypothesis: str) -> dict[str, list[int]]:
    """{'bn': [through, total], 'en': [through, total]} over the reference words.

    Both sides are folded to rough Latin letters word by word, aligned (edit distance with a
    soft match), and each reference word that lines up with a close heard word counts as through."""
    ref_words = []
    for word in bl.normalize(reference).split():
        folded = bl.roman_fold(word).replace(" ", "")
        if folded:
            ref_words.append((word_lang(word), folded))
    hyp = [w for w in (bl.roman_fold(word).replace(" ", "") for word in bl.normalize(hypothesis).split()) if w]
    n, m = len(ref_words), len(hyp)
    # cost[i][j]: alignment cost of ref[:i] and hyp[:j]
    cost = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        cost[i][0] = i
    for j in range(1, m + 1):
        cost[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            same = 0 if _close(ref_words[i - 1][1], hyp[j - 1]) else 1
            cost[i][j] = min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + same)
    out = {"bn": [0, 0], "en": [0, 0]}
    for lang, _w in ref_words:
        out[lang][1] += 1
    i, j = n, m
    while i > 0 and j > 0:
        same = 0 if _close(ref_words[i - 1][1], hyp[j - 1]) else 1
        if cost[i][j] == cost[i - 1][j - 1] + same:
            if not same:
                out[ref_words[i - 1][0]][0] += 1
            i, j = i - 1, j - 1
        elif cost[i][j] == cost[i - 1][j] + 1:
            i -= 1
        else:
            j -= 1
    return out


def keyword_hits(keywords: list[str], hypothesis: str) -> list[int]:
    """[found, total]: a keyword is found when its folded letters appear in the folded heard text."""
    heard = bl.roman_fold(hypothesis).replace(" ", "")
    found = sum(1 for k in keywords if bl.roman_fold(k).replace(" ", "") and bl.roman_fold(k).replace(" ", "") in heard)
    return [found, len(keywords)]


def score_utterance(clip: dict, text: str, detected: str = "") -> dict:
    ref = clip["text"]
    row = {
        "wer": list(bl.wer_counts(ref, text)),
        "wer_tolerant": list(wer_tolerant_counts(ref, text)),
        "cer": list(bl.cer_counts(ref, text)),
        "roman_cer": list(bl.roman_cer_counts(ref, text)),
        "bengali_share": round(bl.bengali_share(text), 3),
        "words": words_through(ref, text),
    }
    if clip.get("keywords"):
        row["keywords"] = keyword_hits(clip["keywords"], text)
    if detected:
        row["lang_ok"] = bl.expected_lang_ok(clip["lang"], detected)
    return row


# ── The app's quick-command matcher ──────────────────────────────────────────


def routes(lines: list[str], node: str | None = None, timeout: float = 120.0) -> tuple[list[str] | None, str]:
    """The app matcher's route for each line, or (None, why it could not run)."""
    node = node or shutil.which("node")
    if not node:
        return None, "node is not on PATH"
    if not lines:
        return [], ""
    try:
        done = subprocess.run([node, str(INTENT)], input=json.dumps(lines, ensure_ascii=False), capture_output=True,
                              text=True, encoding="utf-8", timeout=timeout, cwd=str(bl.REPO))
    except (OSError, subprocess.TimeoutExpired) as error:
        return None, f"intent.mjs did not run ({error})"
    if done.returncode != 0:
        return None, f"intent.mjs failed: {(done.stderr or '').strip().splitlines()[-1:] or ['?']}"
    try:
        out = json.loads(done.stdout)
    except json.JSONDecodeError:
        return None, "intent.mjs gave no JSON"
    if not isinstance(out, list) or len(out) != len(lines):
        return None, "intent.mjs answered the wrong number of lines"
    return out, ""


def add_routes(rows: list[dict], route_fn=routes) -> str:
    """Fill route_hyp / route_ref on rows that have a command label. Returns '' or why not."""
    labelled = [r for r in rows if r.get("command")]
    if not labelled:
        return ""
    refs = sorted({r["ref"] for r in labelled})
    hyps = [r["hyp"] for r in labelled]
    answer, why = route_fn(refs + hyps)
    if answer is None:
        return why
    ref_route = dict(zip(refs, answer[: len(refs)]))
    for row, route in zip(labelled, answer[len(refs):]):
        row["route_hyp"] = route
        row["route_ref"] = ref_route[row["ref"]]
    return ""


# ── Pooling ──────────────────────────────────────────────────────────────────


def _pool(rows: list[dict], key: str) -> float | None:
    errors = sum(r[key][0] for r in rows if key in r)
    total = sum(r[key][1] for r in rows if key in r)
    return errors / total if total else None


def summarize_asr(rows: list[dict]) -> dict:
    if not rows:
        return {}
    # Empty transcripts: silence-only audio, the engine's non-speech filter, or a decode that
    # failed inside the engine (sherpa-onnx prints the error and returns an empty result).
    out: dict = {"clips": len(rows), "empty": sum(1 for r in rows if not (r.get("hyp") or "").strip())}
    by_lang = {lang: [r for r in rows if r["lang"] == lang] for lang in bl.LANGS}
    for lang, sub in by_lang.items():
        if not sub:
            continue
        out[f"{lang}_clips"] = len(sub)
        out[f"{lang}_wer"] = _pool(sub, "wer")
        out[f"{lang}_wer_tolerant"] = _pool(sub, "wer_tolerant")
        out[f"{lang}_roman_cer"] = _pool(sub, "roman_cer")
        if lang == "bn":
            out["bn_cer"] = _pool(sub, "cer")
            out["bn_script"] = statistics.mean(r["bengali_share"] for r in sub)
    mixed = by_lang["mixed"]
    for word_lang_ in ("bn", "en"):
        through = sum(r["words"][word_lang_][0] for r in mixed)
        total = sum(r["words"][word_lang_][1] for r in mixed)
        out[f"mixed_{word_lang_}_words"] = through / total if total else None
    quick = [r for r in rows if r.get("route_hyp") is not None and r.get("command", "brain") != "brain"]
    brain = [r for r in rows if r.get("route_hyp") is not None and r.get("command") == "brain"]
    if quick:
        out["command_clips"] = len(quick)
        out["command_acc"] = sum(r["route_hyp"] == r["command"] for r in quick) / len(quick)
        out["command_ceiling"] = sum(r["route_ref"] == r["command"] for r in quick) / len(quick)
    if brain:
        out["brain_clips"] = len(brain)
        out["false_command"] = sum(r["route_hyp"] != "brain" for r in brain) / len(brain)
    kw = [r for r in rows if "keywords" in r]
    if kw:
        out["keywords"] = sum(r["keywords"][0] for r in kw) / sum(r["keywords"][1] for r in kw)
    lang_rows = [r for r in rows if "lang_ok" in r]
    if lang_rows:
        out["lang_id"] = sum(r["lang_ok"] for r in lang_rows) / len(lang_rows)
    audio = sum(r["audio_secs"] for r in rows)
    out["rtf"] = sum(r["decode_secs"] for r in rows) / audio if audio else None
    latencies = sorted(r["decode_secs"] for r in rows)
    out["latency_mean"] = statistics.mean(latencies)
    out["latency_p50"] = latencies[len(latencies) // 2]
    out["latency_p90"] = latencies[min(len(latencies) - 1, int(0.9 * len(latencies)))]
    return out


def summarize_wake(rows: list[dict]) -> dict:
    out: dict = {}
    pos = [r for r in rows if r["kind"] == "wake" and r["wake"] is True]
    neg = [r for r in rows if r["kind"] == "wake" and r["wake"] is False]
    bg = [r for r in rows if r["kind"] == "background"]
    if pos:
        out["wake_clips"] = len(pos)
        out["hit_rate"] = sum(bool(r["hits"]) for r in pos) / len(pos)
    if neg:
        out["not_wake_clips"] = len(neg)
        out["false_wakes"] = sum(bool(r["hits"]) for r in neg)
        out["false_wake_rate"] = out["false_wakes"] / len(neg)
    if bg:
        hours = sum(r["audio_secs"] for r in bg) / 3600
        out["background_hours"] = hours
        out["background_wakes"] = sum(len(r["hits"]) for r in bg)
        out["false_wakes_per_hour"] = out["background_wakes"] / hours if hours else None
    if rows:
        audio = sum(r["audio_secs"] for r in rows)
        out["rtf"] = sum(r["spot_secs"] for r in rows) / audio if audio else None
    return out


# ── Report ───────────────────────────────────────────────────────────────────


def _pct(value) -> str:
    return "-" if value is None else f"{value * 100:.1f}%"


def _n(count: int) -> str:
    return f"{count}*" if count < MIN_GROUP else str(count)


def _secs(value) -> str:
    return "-" if value is None else f"{value:.2f}"


SYNTHETIC_BANNER = (
    "> **SYNTHETIC AUDIO. Not a quality number.** These clips were made by the offline TTS voices "
    "(no human, no accent, no room, no microphone). They check that the harness runs end to end; "
    "they say nothing about how well Jarvis hears a person. No Bengali quality claim may be made from them."
)


def markdown(report: dict) -> str:
    lines = [f"# Voice benchmark: set `{report['set']}`", ""]
    if report["synthetic"]:
        lines += [SYNTHETIC_BANNER, ""]
    lines += [
        f"{report['when']} · {report['machine']} · commit {report.get('commit') or '?'} · {report['clip_count']} clips",
        "",
        "Rates are pooled (all errors / all reference words or characters). Lower is better for error rates; "
        f"higher for command accuracy, words through, keywords, lang-ID and hit rate. A count marked * is under {MIN_GROUP} clips: too few to say anything.",
        "",
    ]
    for note in report.get("notes", []):
        lines.append(f"- {note}")
    if report.get("notes"):
        lines.append("")
    asr = report.get("asr_rows", [])
    if asr:
        engines = list(dict.fromkeys(r["engine"] for r in asr))
        lines += ["## Speech to text, by engine and language setting", "",
                  "| engine | setting | clips | empty | EN WER | BN WER | BN WER tolerant | BN CER | BN roman CER | BN script | Banglish WER | Banglish roman CER | "
                  "Banglish BN words | Banglish EN words | command acc (n) | matcher on ref | false command (n) | keywords | lang-ID | RTF | mean s | p50 s | p90 s |",
                  "|" + "---|" * 23]
        for engine in engines:
            for setting in ("auto", "bn", "en"):
                s = summarize_asr([r for r in asr if r["engine"] == engine and r["setting"] == setting])
                if not s:
                    continue
                lines.append(
                    f"| {engine} | {setting} | {_n(s['clips'])} | {s['empty']} | {_pct(s.get('en_wer'))} | {_pct(s.get('bn_wer'))} | {_pct(s.get('bn_wer_tolerant'))} | "
                    f"{_pct(s.get('bn_cer'))} | {_pct(s.get('bn_roman_cer'))} | {_pct(s.get('bn_script'))} | {_pct(s.get('mixed_wer'))} | "
                    f"{_pct(s.get('mixed_roman_cer'))} | {_pct(s.get('mixed_bn_words'))} | {_pct(s.get('mixed_en_words'))} | "
                    f"{_pct(s.get('command_acc'))} ({_n(s.get('command_clips', 0))}) | {_pct(s.get('command_ceiling'))} | "
                    f"{_pct(s.get('false_command'))} ({_n(s.get('brain_clips', 0))}) | {_pct(s.get('keywords'))} | {_pct(s.get('lang_id'))} | "
                    f"{'-' if s.get('rtf') is None else format(s['rtf'], '.3f')} | {_secs(s['latency_mean'])} | {_secs(s['latency_p50'])} | {_secs(s['latency_p90'])} |"
                )
        for group, title in (("condition", "condition (noise, room)"), ("mic", "microphone"), ("speaker", "speaker")):
            values = list(dict.fromkeys(r[group] for r in asr))
            if len(values) < 2 and group != "condition":
                continue
            lines += ["", f"## By {title}: best language setting per line language", "",
                      "English lines with setting en, Bangla and Banglish lines with setting bn (falls back to auto when that setting was not run).", "",
                      f"| engine | {group} | clips | EN WER | BN roman CER | Banglish roman CER | command acc | false command | RTF |",
                      "|---|---|---|---|---|---|---|---|---|"]
            for engine in engines:
                for value in values:
                    sub = _best_setting([r for r in asr if r["engine"] == engine and r[group] == value])
                    s = summarize_asr(sub)
                    if not s:
                        continue
                    lines.append(f"| {engine} | {value} | {_n(s['clips'])} | {_pct(s.get('en_wer'))} | {_pct(s.get('bn_roman_cer'))} | "
                                 f"{_pct(s.get('mixed_roman_cer'))} | {_pct(s.get('command_acc'))} | {_pct(s.get('false_command'))} | "
                                 f"{'-' if s.get('rtf') is None else format(s['rtf'], '.3f')} |")
        lines += ["", "## Model load time (s)", "", "| engine/setting | seconds |", "|---|---|"]
        lines += [f"| {key} | {value} |" for key, value in report.get("load_secs", {}).items()]
        misses = [r for r in asr if r.get("route_hyp") is not None and r.get("command") and r["route_hyp"] != r["command"]]
        if misses:
            lines += ["", "## Command misses (first 30)", "", "| engine | setting | clip | label | matcher on ref | matcher on heard | heard |", "|---|---|---|---|---|---|---|"]
            for r in misses[:30]:
                lines.append(f"| {r['engine']} | {r['setting']} | {r['key']} | {r['command']} | {r['route_ref']} | {r['route_hyp']} | {r['hyp'].replace('|', '/')} |")
    wake = report.get("wake_rows", [])
    if wake:
        lines += ["", "## Wake word", "", "| engine | condition | wake lines | hit rate | not-wake lines | false wakes | background h | false wakes / h | RTF |",
                  "|---|---|---|---|---|---|---|---|---|"]
        for engine in dict.fromkeys(r["engine"] for r in wake):
            for condition in ["all"] + list(dict.fromkeys(r["condition"] for r in wake)):
                sub = [r for r in wake if r["engine"] == engine and (condition == "all" or r["condition"] == condition)]
                s = summarize_wake(sub)
                if not s:
                    continue
                lines.append(f"| {engine} | {condition} | {_n(s.get('wake_clips', 0))} | {_pct(s.get('hit_rate'))} | {_n(s.get('not_wake_clips', 0))} | "
                             f"{s.get('false_wakes', '-')} | {'-' if 'background_hours' not in s else format(s['background_hours'], '.2f')} | "
                             f"{'-' if s.get('false_wakes_per_hour') is None else format(s['false_wakes_per_hour'], '.1f')} | "
                             f"{'-' if s.get('rtf') is None else format(s['rtf'], '.3f')} |")
        wrong = [r for r in wake if r["kind"] == "wake" and bool(r["hits"]) != r["wake"]]
        if wrong:
            lines += ["", "| engine | clip | expected | fired | text |", "|---|---|---|---|---|"]
            for r in wrong[:30]:
                lines.append(f"| {r['engine']} | {r['key']} | {'wake' if r['wake'] else 'no wake'} | {', '.join(r['hits']) or 'nothing'} | {r.get('text') or ''} |")
    return "\n".join(lines) + "\n"


def _best_setting(rows: list[dict]) -> list[dict]:
    """Per clip, the row with the setting that suits its language (en -> en, bn/mixed -> bn), else auto."""
    want = {"en": "en", "bn": "bn", "mixed": "bn"}
    by_clip: dict = {}
    for r in rows:
        current = by_clip.get(r["key"])
        if r["setting"] == want.get(r["lang"]) or current is None:
            if current is None or current["setting"] != want.get(r["lang"]):
                by_clip[r["key"]] = r
    return list(by_clip.values())


def plain(value):
    """JSON-safe copy (paths -> text)."""
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if hasattr(value, "as_posix"):
        return value.as_posix()
    return value
