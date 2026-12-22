"""Offline unit tests for the jarvis_voice engine (run: python -m unittest discover -s jarvis-voice/tests -t jarvis-voice)."""

# Keep every test away from the user's real "Documents/Jarvis Data" (usage log, tasks, ...).
import os as _os
import tempfile as _tempfile

if not _os.environ.get("JARVIS_DATA_DIR"):
    _os.environ["JARVIS_DATA_DIR"] = _tempfile.mkdtemp(prefix="jarvis-tests-")

# The Linux screen hands (linux_hands.supported) depend on the desktop the tests run on: off, so the
# prompts and tool lists are the same everywhere. Tests of the Linux hands turn it on themselves.
_os.environ.setdefault("JARVIS_SCREEN_HANDS", "off")
# The machine profile (machine.py) reads the machine the tests run on: off for the same reason.
_os.environ.setdefault("JARVIS_MACHINE_PROFILE", "off")
# Ways that worked (procedures.py) are learned and recalled from the user's real data folder: off, so a
# turn's prompt never carries one. Tests of procedures.py turn it on with their own folder.
_os.environ.setdefault("JARVIS_LEARN", "off")
