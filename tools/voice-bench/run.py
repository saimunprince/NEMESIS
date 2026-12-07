"""Run the offline speech benchmark: Whisper base vs small on the benchmark audio.

    voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py [--set tts|mine]
        [--models base,small] [--threads 4] [--only bn01,en02] [--variants clean,noise]
        [--resume] [--report-only]

For each model it decodes every clip with:
    auto        Whisper picks the language (the app's Language = Auto)
    forced bn   for Bangla and Banglish lines (Language = Bangla)
    forced en   for English and Banglish lines (Language = English)
and scores WER (English, Banglish), CER (Bangla), roman CER (Bangla, Banglish: script-blind),
language-ID accuracy (auto only), real-time factor and per-clip latency.

Each decoded clip is appended at once to tools/voice-bench/results/<set>-partial.jsonl, so a
stopped run keeps what it did. --resume skips clips already in that file (a model whose clips are
all done is not even loaded); without --resume the file is started fresh. --report-only builds the
tables from the file without decoding anything.

Writes tools/voice-bench/results/<set>-<timestamp>.json and .md, plus <set>-latest.json/.md.
"""

from __future__ import annotations

import argparse
import gc
import json
import platform
import statistics
import sys
import time
from datetime import datetime

import benchlib as bl

MODES = ("auto", "bn", "en")


def modes_for(lang: str) -> list[str]:
    """Which Whisper language settings a line is decoded with."""
    return {"bn": ["auto", "bn"], "en": ["auto", "en"], "mixed": ["auto", "bn", "en"]}[lang]


def score(item: dict, text: str, detected: str, mode: str, app_text: str | None = None) -> dict:
    ref = item["text"]
    row = {
        "app_cer": bl.cer_counts(ref, text if app_text is None else app_text),
        "wer": bl.wer_counts(ref, text),
        "cer": bl.cer_counts(ref, text),
        "roman_cer": bl.roman_cer_counts(ref, text),
        "bengali_share": round(bl.bengali_share(text), 3),
    }
    if mode == "auto":
        row["lang_ok"] = bl.expected_lang_ok(item["lang"], detected)
    return row


def collect_clips(items: list[dict], audio_set: str, variants: list[str], root=None) -> list[tuple[dict, str, object]]:
    clips = []
    for item in items:
        for variant in variants:
            path = bl.clip_path(audio_set, variant, item["id"], root or bl.AUDIO_DIR)
            if path.exists():
                clips.append((item, variant, path))
    return clips


def row_key(row: dict) -> tuple:
    return (row["model"], row["mode"], row["id"], row["variant"])


def read_partial(path) -> tuple[list[dict], dict]:
    """Rows and model load times saved so far in a partial .jsonl (a torn last line is ignored)."""
    rows, loads = [], {}
    path = bl.Path(path)
    if not path.exists():
        return rows, loads
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue  # the run was stopped mid-write
        if "load" in record:
            loads[record["load"]] = record["secs"]
        elif "model" in record:
            rows.append(record)
    # A clip decoded twice (e.g. a resumed run overlapping) keeps its latest result.
    latest = {row_key(r): r for r in rows}
    return list(latest.values()), loads


def _append(path, record: dict) -> None:
    if path is None:
        return
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        handle.flush()


def report_from(audio_set: str, threads: int, models: list[str], variants: list[str], rows: list[dict], loads: dict) -> dict:
    return {
        "set": audio_set, "when": datetime.now().isoformat(timespec="seconds"), "threads": threads,
        "machine": f"{platform.system()} {platform.machine()} {platform.processor()}".strip(),
        "models": models, "variants": variants, "load_secs": loads, "rows": rows,
    }


def run(items: list[dict], audio_set: str, models: list[str], variants: list[str], threads: int, log=print, root=None,
        partial=None, resume: bool = False) -> dict:
    """Decode every clip. With `partial` (a .jsonl path) each result is appended as it is made;
    with `resume` too, clips already in that file are skipped and kept in the report."""
    clips = collect_clips(items, audio_set, variants, root)
    if not clips:
        raise SystemExit(f"No audio in {bl.AUDIO_DIR / audio_set}. Make it first (make_audio.py or record.py).")
    rows, loads = [], {}
    if partial is not None:
        partial = bl.Path(partial)
        partial.parent.mkdir(parents=True, exist_ok=True)
        if resume:
            rows, loads = read_partial(partial)
            wanted = {(model, mode, item["id"], variant) for model in models for mode in MODES for item, variant, _ in clips}
            rows = [r for r in rows if row_key(r) in wanted]
            if rows:
                log(f"Resuming: {len(rows)} results already in {partial.name}")
        else:
            partial.write_text("", encoding="utf-8")
    done = {row_key(r) for r in rows}
    audio = {}

    def samples_for(item, variant, path):
        key = (item["id"], variant)
        if key not in audio:
            samples, rate = bl.read_wav(path)
            if rate != bl.SAMPLE_RATE:
                import soxr

                samples = soxr.resample(samples, rate, bl.SAMPLE_RATE).astype("float32")
            audio[key] = samples
        return audio[key]

    for model in models:
        if not bl.whisper_installed(model):
            log(f"Whisper {model} is not installed; skipped")
            continue
        for mode in MODES:
            todo = [(item, variant, path) for item, variant, path in clips
                    if mode in modes_for(item["lang"]) and (model, mode, item["id"], variant) not in done]
            if not todo:
                continue
            started = time.perf_counter()
            recognizer = bl.load_whisper(model, "" if mode == "auto" else mode, threads)
            loads[f"{model}/{mode}"] = round(time.perf_counter() - started, 2)
            _append(partial, {"load": f"{model}/{mode}", "secs": loads[f"{model}/{mode}"]})
            # Warm-up so the first clip's latency is not the model's first-run cost.
            bl.decode(recognizer, samples_for(*todo[0])[: bl.SAMPLE_RATE], bl.SAMPLE_RATE)
            for count, (item, variant, path) in enumerate(todo, 1):
                samples = samples_for(item, variant, path)
                started = time.perf_counter()
                text, app_text, detected = bl.decode(recognizer, samples, bl.SAMPLE_RATE)
                seconds = time.perf_counter() - started
                row = {
                    "model": model, "mode": mode, "id": item["id"], "category": item["category"], "lang": item["lang"],
                    "variant": variant, "ref": item["text"], "hyp": text, "hyp_app": app_text, "detected": detected,
                    "audio_secs": round(samples.size / bl.SAMPLE_RATE, 3), "decode_secs": round(seconds, 4),
                }
                row.update(score(item, text, detected, mode, app_text))
                rows.append(row)
                _append(partial, row)
                if count % 50 == 0:
                    log(f"  {model:5} {mode:4} {count}/{len(todo)}")
            log(f"  {model:5} {mode:4} {len(todo)} clips done")
            del recognizer
            gc.collect()  # one Whisper in memory at a time
    return report_from(audio_set, threads, models, variants, rows, loads)


# ── Summaries ────────────────────────────────────────────────────────────────


def _rate(rows: list[dict], key: str) -> float | None:
    errors = sum(r[key][0] for r in rows)
    total = sum(r[key][1] for r in rows)
    return errors / total if total else None


def summarize(rows: list[dict]) -> dict:
    """Pooled rates (errors / reference units over all rows), speed and language-ID."""
    if not rows:
        return {}
    out = {"clips": len(rows)}
    for lang, key in (("en", "wer"), ("mixed", "wer"), ("bn", "cer"), ("bn", "roman_cer"), ("mixed", "roman_cer"), ("bn", "app_cer")):
        subset = [r for r in rows if r["lang"] == lang]
        if subset:
            out[f"{lang}_{key}"] = _rate(subset, key)
    lang_rows = [r for r in rows if "lang_ok" in r]
    if lang_rows:
        out["lang_id"] = sum(r["lang_ok"] for r in lang_rows) / len(lang_rows)
    bn_rows = [r for r in rows if r["lang"] == "bn"]
    if bn_rows:
        out["bn_script"] = statistics.mean(r["bengali_share"] for r in bn_rows)
    out["rtf"] = sum(r["decode_secs"] for r in rows) / sum(r["audio_secs"] for r in rows)
    latencies = sorted(r["decode_secs"] for r in rows)
    out["latency_mean"] = statistics.mean(latencies)
    out["latency_p90"] = latencies[min(len(latencies) - 1, int(0.9 * len(latencies)))]
    return out


def _pct(value) -> str:
    return "-" if value is None else f"{value * 100:.1f}%"


def _secs(value) -> str:
    return "-" if value is None else f"{value:.2f}"


def markdown(report: dict) -> str:
    rows = report["rows"]
    models = [m for m in report["models"] if any(r["model"] == m for r in rows)]
    lines = [
        f"# Offline speech benchmark — set `{report['set']}`",
        "",
        f"{report['when']} · {report['machine']} · {report['threads']} threads · variants: {', '.join(report['variants'])}",
        "",
        "Lower is better for error rates. Rates are pooled (all errors / all reference words or characters).",
        "roman CER = both sides turned into rough Latin letters first (script-blind: did it hear the right sounds).",
        "bn script = share of letters Whisper wrote in Bengali script on Bangla lines.",
        "BN CER app = BN CER on the text the app gets today (sherpa-onnx drops letters split over two tokens).",
        "",
        "## Overall, by model and language setting",
        "",
        "| model | language | clips | EN WER | BN CER | BN CER app | BN roman CER | BN script | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s | p90 s |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for model in models:
        for mode in MODES:
            s = summarize([r for r in rows if r["model"] == model and r["mode"] == mode])
            if not s:
                continue
            lines.append(
                f"| {model} | {mode} | {s['clips']} | {_pct(s.get('en_wer'))} | {_pct(s.get('bn_cer'))} | {_pct(s.get('bn_app_cer'))} | {_pct(s.get('bn_roman_cer'))} | "
                f"{_pct(s.get('bn_script'))} | {_pct(s.get('mixed_wer'))} | {_pct(s.get('mixed_roman_cer'))} | {_pct(s.get('lang_id'))} | "
                f"{s['rtf']:.3f} | {_secs(s['latency_mean'])} | {_secs(s['latency_p90'])} |"
            )
    lines += ["", "## Best setting per language, by audio variant", "",
              "English: WER with Language=English. Bangla: roman CER with Language=Bangla. Banglish: roman CER with Language=Bangla.", "",
              "| variant | " + " | ".join(f"{m} EN WER | {m} BN roman CER | {m} Banglish roman CER" for m in models) + " |",
              "|---|" + "---|" * (3 * len(models))]
    for variant in report["variants"]:
        cells = []
        for model in models:
            sub = [r for r in rows if r["model"] == model and r["variant"] == variant]
            en = summarize([r for r in sub if r["mode"] == "en" and r["lang"] == "en"])
            bn = summarize([r for r in sub if r["mode"] == "bn" and r["lang"] == "bn"])
            mx = summarize([r for r in sub if r["mode"] == "bn" and r["lang"] == "mixed"])
            cells += [_pct(en.get("en_wer")), _pct(bn.get("bn_roman_cer")), _pct(mx.get("mixed_roman_cer"))]
        lines.append(f"| {variant} | " + " | ".join(cells) + " |")
    lines += ["", "## By audio variant, Language = Auto", "",
              "| variant | " + " | ".join(f"{m} EN WER | {m} BN roman CER | {m} Banglish roman CER | {m} lang-ID | {m} RTF" for m in models) + " |",
              "|---|" + "---|" * (5 * len(models))]
    for variant in report["variants"]:
        cells = []
        for model in models:
            s = summarize([r for r in rows if r["model"] == model and r["variant"] == variant and r["mode"] == "auto"])
            cells += [_pct(s.get("en_wer")), _pct(s.get("bn_roman_cer")), _pct(s.get("mixed_roman_cer")), _pct(s.get("lang_id")),
                      f"{s['rtf']:.3f}" if s else "-"]
        lines.append(f"| {variant} | " + " | ".join(cells) + " |")
    lines += ["", "## By category (Language = Auto, clean audio)", "",
              "| category | " + " | ".join(f"{m} WER | {m} roman CER" for m in models) + " |",
              "|---|" + "---|" * (2 * len(models))]
    for category in bl.CATEGORIES:
        cells = []
        for model in models:
            sub = [r for r in rows if r["model"] == model and r["mode"] == "auto" and r["category"] == category and r["variant"] == "clean"]
            cells += [_pct(_rate(sub, "wer")) if sub else "-", _pct(_rate(sub, "roman_cer")) if sub else "-"]
        lines.append(f"| {category} | " + " | ".join(cells) + " |")
    lines += ["", "## Model load time (s)", "", "| model/language | seconds |", "|---|---|"]
    lines += [f"| {key} | {value} |" for key, value in report["load_secs"].items()]
    lines += ["", "## Sample transcripts (clean audio)", "", "| id | reference | " + " | ".join(f"{m} (auto)" for m in models) + " |",
              "|---|---|" + "---|" * len(models)]
    picks = {}
    for r in rows:
        if r["variant"] == "clean" and r["mode"] == "auto":
            picks.setdefault(r["id"], {"ref": r["ref"]})[r["model"]] = f"{r['hyp']} `{r['detected']}`"
    for item_id in [i for i in picks if i[-2:] in ("01", "03", "07")]:
        entry = picks[item_id]
        lines.append(f"| {item_id} | {entry['ref']} | " + " | ".join(entry.get(m, "-").replace("|", "/") for m in models) + " |")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--set", default="tts", help="audio set: tts (made by make_audio.py) or mine (record.py)")
    parser.add_argument("--models", default="base,small")
    parser.add_argument("--threads", type=int, default=4, help="Whisper threads (the app uses up to 4)")
    parser.add_argument("--only", default="", help="comma-separated item ids")
    parser.add_argument("--variants", default=",".join(bl.VARIANTS))
    parser.add_argument("--out", default=str(bl.RESULTS_DIR))
    parser.add_argument("--resume", action="store_true", help="skip clips already in <set>-partial.jsonl")
    parser.add_argument("--report-only", action="store_true", help="only build the tables from <set>-partial.jsonl")
    args = parser.parse_args(argv)

    items = bl.load_dataset()
    if args.only:
        wanted = set(args.only.split(","))
        items = [item for item in items if item["id"] in wanted]
    models, variants = args.models.split(","), args.variants.split(",")
    partial = bl.Path(args.out) / f"{args.set}-partial.jsonl"
    if args.report_only:
        rows, loads = read_partial(partial)
        ids = {item["id"] for item in items}
        rows = [r for r in rows if r["model"] in models and r["variant"] in variants and r["id"] in ids]
        if not rows:
            raise SystemExit(f"No results in {partial}")
        report = report_from(args.set, args.threads, models, variants, rows, loads)
    else:
        report = run(items, args.set, models, variants, args.threads, partial=partial, resume=args.resume)
    out = bl.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    text = markdown(report)
    for name in (f"{args.set}-{stamp}", f"{args.set}-latest"):
        (out / f"{name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
        (out / f"{name}.md").write_text(text, encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(text)
    print(f"Saved {out / (args.set + '-latest.md')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
