"""Offline unit tests for the jarvis_voice engine (run: python -m unittest discover -s jarvis-voice/tests -t jarvis-voice)."""

# Keep every test away from the user's real "Documents/Jarvis Data" (usage log, tasks, ...).
import os as _os
import tempfile as _tempfile

if not _os.environ.get("JARVIS_DATA_DIR"):
    _os.environ["JARVIS_DATA_DIR"] = _tempfile.mkdtemp(prefix="jarvis-tests-")
