"""The engine's screen helper (jarvis-voice/jarvis_voice/linux_screen_helper.py), loaded by path.

The sidecar does not import the engine: it runs this file on the system Python (screen_link.py).
Its tests load it here, so the portal side of the one shared session is tested with the fake `gi`
(_fake_gi.py) beside the sidecar's own portal helpers."""

import importlib.util
import os
import sys

PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                    "jarvis-voice", "jarvis_voice", "linux_screen_helper.py")


def load():
    if "linux_screen_helper" in sys.modules:
        return sys.modules["linux_screen_helper"]
    spec = importlib.util.spec_from_file_location("linux_screen_helper", PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules["linux_screen_helper"] = module
    spec.loader.exec_module(module)
    return module
