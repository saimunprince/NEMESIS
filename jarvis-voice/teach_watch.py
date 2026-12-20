"""Teach by showing (R6): one recording, started by the app (electron/services/teach/recorder.js).

Not the engine and not a tool of the brain: the app runs this file with the engine's Python while
the user records, and reads JSON lines from it. See jarvis_voice/teach/watch.py.
"""

import sys

from jarvis_voice.teach.watch import main

if __name__ == "__main__":
    sys.exit(main())
