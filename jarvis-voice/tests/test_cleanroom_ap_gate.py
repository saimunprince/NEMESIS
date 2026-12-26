"""Clean-room stage 1 (agent-parts): black-box tests for agent_gate.py, the parts that need no brain.

Spec: docs/cleanroom/agent-parts.md, section 9. Methods the spec says are called unbound on other
objects (`_typed_args`, `_note_typed` by live_eye.py) or that only read the brain's config are called
on small stand-ins, as live_eye.py and the existing tests do. The hooks are tested through a real
brain in test_cleanroom_ap_brain.py.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from types import SimpleNamespace

try:
    from jarvis_voice import agent_gate as gate
    from jarvis_voice import lean, safety, schedules
    from jarvis_voice.agent_gate import ToolGateMixin

    ERROR = ""
except ImportError as error:
    gate = None
    ERROR = str(error)

if gate is not None:
    class _Box(ToolGateMixin):
        pass


def stand_in(**fields):
    """A bare object with the gate's methods and only the state given (no AgentBrain)."""
    config = SimpleNamespace(memory_dir=fields.pop("memory_dir", ""), voice=fields.pop("voice", True), cwd="/w")
    box = _Box()
    box._config = config
    for name, value in fields.items():
        setattr(box, name, value)
    return box


@unittest.skipIf(gate is None, f"engine imports missing: {ERROR}")
class Constants(unittest.TestCase):
    def test_values(self) -> None:
        self.assertEqual(gate.IDENTITY_FIRE_FRESH_SECS, 60.0)
        self.assertEqual(gate.MAX_RECEIPTS, 200)
        self.assertEqual(gate.RECEIPT_OUTPUT_CHARS, 4000)

    def test_refusals_start_as_refusals(self) -> None:
        for name in ("_IDENTITY_UNCLEAR", "_IDENTITY_AMBIGUOUS", "_IDENTITY_FAULT", "_PROVE_FALLBACK"):
            self.assertTrue(getattr(gate, name).startswith("REFUSED FOR NOW:"), name)
        for name in ("_IDENTITY_UNKNOWN", "_IDENTITY_DISABLED", "_DENIED_FALLBACK"):
            self.assertTrue(getattr(gate, name).startswith("REFUSED:"), name)
        self.assertIn("{why}", gate._DENIED_FALLBACK)
        self.assertIn("Settings, People", gate._IDENTITY_UNKNOWN)


@unittest.skipIf(gate is None, f"engine imports missing: {ERROR}")
class Helpers(unittest.TestCase):
    def test_stretch_pair(self) -> None:
        self.assertEqual(gate._stretch_pair([2, 5]), (2, 5))
        self.assertEqual(gate._stretch_pair((0, 0)), (0, 0))
        for bad in ([5, 2], [-1, 3], [True, 3], [1.0, 2], [1], [1, 2, 3], "12", None):
            self.assertIsNone(gate._stretch_pair(bad), bad)

    def test_fired_text(self) -> None:
        self.assertEqual(gate._fired_text("call mum"), "call mum")
        self.assertEqual(gate._fired_text([{"type": "text", "text": "a"}, SimpleNamespace(text="b"), {"x": 1}]), "a b")
        self.assertEqual(gate._fired_text(None), "")

    def test_identity_turn(self) -> None:
        self.assertEqual(gate._identity_turn(stand_in(voice=True)), ("spoken", None, ""))
        self.assertEqual(gate._identity_turn(stand_in(voice=False)), ("typed", None, ""))
        self.assertEqual(gate._identity_turn(stand_in(_ident_turn=("scheduled", None, "w1"))), ("scheduled", None, "w1"))
        self.assertEqual(gate._identity_turn(stand_in(voice=False, _ident_turn=("bad",))), ("typed", None, ""))

    def test_accepted(self) -> None:
        wanted = {"channel": "voice", "origin": "spoken", "who": "x"}

        def old(name, args, channel): ...
        def new(name, args, **kw): ...
        def some(name, args, channel, who): ...

        self.assertEqual(gate._accepted(old, wanted), {"channel": "voice"})
        self.assertEqual(gate._accepted(new, wanted), wanted)
        self.assertEqual(gate._accepted(some, wanted), {"channel": "voice", "who": "x"})

    def test_gate_enforcing(self) -> None:
        self.assertTrue(gate._gate_enforcing(SimpleNamespace(enforcing=lambda: True)))
        self.assertFalse(gate._gate_enforcing(SimpleNamespace(enforcing=False)))
        self.assertTrue(gate._gate_enforcing(SimpleNamespace(on=True, _enforce=True)))
        self.assertFalse(gate._gate_enforcing(SimpleNamespace(on=True, _enforce=False)))

        def broken():
            raise RuntimeError("x")

        self.assertFalse(gate._gate_enforcing(SimpleNamespace(enforcing=broken)))

    def test_identity_sentence(self) -> None:
        plain = SimpleNamespace()
        self.assertEqual(gate._identity_sentence(plain, "deny", "speaker_unclear", ""), gate._IDENTITY_UNCLEAR)
        self.assertEqual(gate._identity_sentence(plain, "deny", "ambiguous_identity", ""), gate._IDENTITY_AMBIGUOUS)
        self.assertEqual(gate._identity_sentence(plain, "deny", "profile_disabled", ""), gate._IDENTITY_DISABLED)
        self.assertEqual(gate._identity_sentence(plain, "deny", "store_fault", ""), gate._IDENTITY_FAULT)
        self.assertEqual(gate._identity_sentence(plain, "prove", "", ""), gate._PROVE_FALLBACK)
        self.assertEqual(gate._identity_sentence(plain, "deny", "proof_needed", ""), gate._PROVE_FALLBACK)
        self.assertEqual(gate._identity_sentence(SimpleNamespace(PROVE="prove it"), "prove", "", ""), "prove it")
        self.assertEqual(gate._identity_sentence(plain, "deny", "not_recognized", ""), gate._IDENTITY_UNKNOWN)
        self.assertEqual(gate._identity_sentence(plain, "deny", "", "send_mail"), gate._DENIED_FALLBACK.format(why="send mail"))
        self.assertEqual(gate._identity_sentence(plain, "deny", "", ""), gate._DENIED_FALLBACK.format(why="this kind of action"))
        self.assertEqual(gate._identity_sentence(SimpleNamespace(DENIED="No ({why})."), "deny", "", "a_b"), "No (a b).")
        self.assertEqual(gate._identity_sentence(SimpleNamespace(DENIED="No {other}"), "deny", "", "x"), gate._DENIED_FALLBACK.format(why="x"))


@unittest.skipIf(gate is None, f"engine imports missing: {ERROR}")
class TypedLine(unittest.TestCase):
    """SA-03, called unbound on an object that has only `_typed_line`, as live_eye.py does."""

    def test_typed_text_is_checked_with_the_line_so_far(self) -> None:
        box = SimpleNamespace(_typed_line="")
        args = {"text": "format"}
        self.assertIs(ToolGateMixin._typed_args(box, safety.SCREEN_TYPE_TOOL, args), args)
        ToolGateMixin._note_typed(box, safety.SCREEN_TYPE_TOOL, args)
        self.assertEqual(box._typed_line, "format")
        joined = ToolGateMixin._typed_args(box, safety.SCREEN_TYPE_TOOL, {"text": " c:"})
        self.assertEqual(joined["text"], "format c:")
        self.assertIs(ToolGateMixin._typed_args(box, "Read", args), args)

    def test_a_line_break_or_enter_starts_a_new_line(self) -> None:
        box = SimpleNamespace(_typed_line="")
        ToolGateMixin._note_typed(box, safety.SCREEN_TYPE_TOOL, {"text": "first\nsecond"})
        self.assertEqual(box._typed_line, "second")
        ToolGateMixin._note_typed(box, safety.SCREEN_KEY_TOOL, {"text": " ctrl+Enter "})
        self.assertEqual(box._typed_line, "")
        ToolGateMixin._note_typed(box, safety.SCREEN_TYPE_TOOL, {"text": "abc"})
        ToolGateMixin._note_typed(box, safety.SCREEN_KEY_TOOL, {"text": "tab"})
        self.assertEqual(box._typed_line, "abc")

    def test_the_line_keeps_its_last_2000_characters(self) -> None:
        box = SimpleNamespace(_typed_line="")
        ToolGateMixin._note_typed(box, safety.SCREEN_TYPE_TOOL, {"text": "a" * 1990})
        ToolGateMixin._note_typed(box, safety.SCREEN_TYPE_TOOL, {"text": "b" * 20})
        self.assertEqual(len(box._typed_line), 2000)
        self.assertTrue(box._typed_line.endswith("b" * 20))


@unittest.skipIf(gate is None, f"engine imports missing: {ERROR}")
class TalkAndQuick(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.memory = os.path.join(tmp.name, "mem")
        self.brain = stand_in(memory_dir=self.memory)

    def test_talk_tools(self) -> None:
        talk = lambda name, args=None: ToolGateMixin._talk_tool(self.brain, name, args)  # noqa: E731
        self.assertTrue(talk("mcp__life__choose_my_name"))
        self.assertTrue(talk("mcp__self__what_can_you_do"))
        self.assertTrue(talk("mcp__jarvis__remember"))
        self.assertTrue(talk(lean.LEAN_PREFIX + lean.RECALL_TOOL))
        self.assertTrue(talk("Write", {"file_path": os.path.join(self.memory, "a.md")}))
        self.assertFalse(talk("Write", {"file_path": os.path.join(self.memory + "x", "a.md")}))
        self.assertFalse(talk("Write", None))
        self.assertFalse(talk("mcp__jarvis__web_search"))
        self.assertFalse(talk("PowerShell", {"command": "dir"}))

    def test_memory_saves(self) -> None:
        save = lambda name, args=None: ToolGateMixin._memory_save(self.brain, name, args)  # noqa: E731
        for name in ("mcp__jarvis__memory", "mcp__jarvis__remember", "mcp__jarvis__follow_up",
                     "mcp__jarvis__remember_photo", "mcp__jarvis__remember_face", lean.LEAN_PREFIX + lean.REMEMBER_TOOL):
            self.assertTrue(save(name), name)
        self.assertTrue(save("MultiEdit", {"file_path": os.path.join(self.memory, "a.md")}))
        self.assertFalse(save("Read", {"file_path": os.path.join(self.memory, "a.md")}))
        self.assertFalse(save("mcp__jarvis__recall"))

    def test_quick_tools(self) -> None:
        quick = lambda name, args=None: ToolGateMixin._quick_tool(self.brain, name, args)  # noqa: E731
        self.assertTrue(quick("mcp__jarvis__manage_notes"))
        self.assertTrue(quick("mcp__jarvis__change_look"))
        self.assertTrue(quick(schedules.SCHEDULE_TOOLS[0]))
        self.assertTrue(quick("mcp__phone__message_phone"))
        self.assertTrue(quick(lean.LEAN_PREFIX + lean.OPEN_TOOL))
        for name in ("PowerShell", "Read", "mcp__research__deep_research", "mcp__tasks__start_task", "mcp__jarvis__web_search"):
            self.assertFalse(quick(name, {}), name)

    def test_hush_after_a_memory_note_once_the_answer_was_said(self) -> None:
        inside = {"file_path": os.path.join(self.memory, "a.md")}
        self.brain._turn_spoken, self.brain._hush_rest = 120, False
        ToolGateMixin._hush_after(self.brain, "Write", inside)
        self.assertTrue(self.brain._hush_rest)
        ToolGateMixin._hush_after(self.brain, "Read", inside)
        self.assertTrue(self.brain._hush_rest)  # reading memory leaves it
        ToolGateMixin._hush_after(self.brain, "mcp__life__choose_my_name", {})
        self.assertTrue(self.brain._hush_rest)
        ToolGateMixin._hush_after(self.brain, "PowerShell", {"command": "dir"})
        self.assertFalse(self.brain._hush_rest)
        self.brain._turn_spoken = 30
        ToolGateMixin._hush_after(self.brain, lean.LEAN_PREFIX + lean.REMEMBER_TOOL, {})
        self.assertFalse(self.brain._hush_rest)  # only a short line before the note
        self.brain._turn_spoken = 80
        ToolGateMixin._hush_after(self.brain, lean.LEAN_PREFIX + lean.REMEMBER_TOOL, {})
        self.assertTrue(self.brain._hush_rest)


@unittest.skipIf(gate is None, f"engine imports missing: {ERROR}")
class IdentityLines(unittest.TestCase):
    def begins(self, brain, origin, stretches=None, mid_job=False):
        if origin is not None:
            ToolGateMixin.identity_line(brain, origin, stretches)
        ToolGateMixin._identity_line_begins(brain, mid_job)
        return brain._ident_turn

    def test_origin_of_a_line(self) -> None:
        brain = stand_in(voice=True)
        self.assertEqual(self.begins(brain, "spoken", [1, 3]), ("spoken", (1, 3), ""))
        self.assertEqual(self.begins(brain, "typed", [1, 3]), ("typed", None, ""))  # typed lines carry no stretches
        self.assertEqual(self.begins(brain, "nonsense"), ("spoken", None, ""))
        self.assertEqual(self.begins(brain, None), ("spoken", None, ""))  # nothing said: the brain's own kind
        self.assertEqual(self.begins(stand_in(voice=False), None), ("typed", None, ""))

    def test_a_line_joining_running_work(self) -> None:
        brain = stand_in(voice=True)
        self.begins(brain, "spoken", [4, 6])
        self.assertEqual(self.begins(brain, "spoken", [2, 5], mid_job=True), ("spoken", (2, 6), ""))
        typed = stand_in(voice=False)
        self.begins(typed, "typed")
        self.assertEqual(self.begins(typed, "typed", mid_job=True), ("typed", None, ""))
        mixed = stand_in(voice=True)
        self.begins(mixed, "typed")
        self.assertEqual(self.begins(mixed, "spoken", [1, 1], mid_job=True), ("spoken", None, ""))


if __name__ == "__main__":
    unittest.main()
