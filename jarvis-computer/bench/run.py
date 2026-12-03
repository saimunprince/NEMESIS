"""Screen-control benchmark runner (roadmap 7.4 / 4.4). No cloud model needed.

Runs the scripted scenarios in bench/scenarios.py against real Windows apps
(Notepad, Calculator, a tiny password test window) through uia.py, N times,
and writes:

  bench/results/<stamp>.json + .md     every run, per step
  bench/results/latest.json + .md      the same, for the newest run

It moves the real mouse and keyboard on this desktop: do not touch the PC
while it runs (~1-2 min per run). Close Notepad and Calculator first; a
scenario whose app is already open is SKIPPED, never touched.

Run:
  computer-runtime\\venv\\Scripts\\python.exe jarvis-computer\\bench\\run.py --runs 3
  ... --only calc_multiply,password      some scenarios
  ... --dump                             print every snapshot (tab names hidden)
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import platform
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa: BLE001
    pass


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--only", default="", help="comma-separated scenario ids")
    ap.add_argument("--out", default=os.path.join(HERE, "results"))
    ap.add_argument("--dump", action="store_true")
    args = ap.parse_args(argv)

    import bookkeeping
    import scenarios

    wanted = [s for s in args.only.split(",") if s]
    chosen = [s for s in scenarios.SCENARIOS if not wanted or s[0] in wanted]
    unknown = set(wanted) - {s[0] for s in scenarios.SCENARIOS}
    if unknown:
        print("unknown scenario id(s):", ", ".join(sorted(unknown)))
        return 2

    runs = []
    t0 = time.monotonic()
    for n in range(1, max(1, args.runs) + 1):
        print(f"== run {n}/{args.runs}")
        results = []
        for sid, title, fn in chosen:
            print(f"  {sid}: {title}")
            res = scenarios.run_scenario(sid, title, fn, dump=args.dump)
            results.append(res)
            print(f"    -> {res.status.upper()} {res.ms:.0f} ms, wrong target {res.wrong_target}, "
                  f"recoveries {res.recoveries}" + (f" ({res.error})" if res.error else ""))
            for s in res.steps:
                if not s.passed or s.skips:
                    print(f"       step '{s.name}': {s.outcome} - {s.detail}")
            for note in res.notes:
                if note.startswith("FAIL"):
                    print(f"       {note}")
            time.sleep(0.8)  # let the app finish closing
        runs.append(results)

    w, h = scenarios.pyautogui.size()
    meta = {
        "date": _dt.datetime.now().isoformat(timespec="seconds"),
        "runs": len(runs),
        "machine": f"{platform.platform()}, screen {w}x{h}",
        "python": platform.python_version(),
        "planner": "scripted (no cloud model in the loop)",
        "total_seconds": round(time.monotonic() - t0, 1),
    }
    data = bookkeeping.to_json(runs, meta)
    md = bookkeeping.to_markdown(data)
    os.makedirs(args.out, exist_ok=True)
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    for name in (stamp, "latest"):
        with open(os.path.join(args.out, name + ".json"), "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        with open(os.path.join(args.out, name + ".md"), "w", encoding="utf-8") as f:
            f.write(md)
    tot = data["totals"]
    print(f"\n{tot['passes']}/{tot['scenario_runs']} passed, wrong target {tot['wrong_target']}, "
          f"recoveries {tot['recoveries']}  ->  {os.path.join(args.out, stamp)}.md")
    return 0 if tot["passes"] == tot["scenario_runs"] else 1


if __name__ == "__main__":
    sys.exit(main())
