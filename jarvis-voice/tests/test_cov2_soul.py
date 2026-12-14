"""The soul (jarvis_voice/soul.py): the memory guard, backups, and one thought from request to "done".

No Claude Code process and no network: `claude_agent_sdk.ClaudeSDKClient` is replaced by a
scripted fake, the events the app would read from stdout are recorded, and the memory folder
is a temp folder laid out like the app's (<userData>/Memory/<account>).
"""

from __future__ import annotations

import asyncio
import base64
import dataclasses
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import claude_agent_sdk  # noqa: E402
from claude_agent_sdk import AssistantMessage, PermissionResultAllow, PermissionResultDeny, ResultMessage, TextBlock, ToolUseBlock  # noqa: E402

from jarvis_voice import bg_gate, gemini_relay, host, soul  # noqa: E402
from jarvis_voice.config import ConfigError  # noqa: E402


def said(text: str, error: str | None = None) -> AssistantMessage:
    return AssistantMessage(content=[TextBlock(text)], model="m", error=error)


def used_tool(name: str = "Read") -> AssistantMessage:
    return AssistantMessage(content=[ToolUseBlock("t1", name, {})], model="m")


def result(**fields) -> ResultMessage:
    base = dict(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="s")
    base.update(fields)
    return ResultMessage(**base)


class FakeClient:
    """Stands in for ClaudeSDKClient. `script` items are messages to yield, exceptions to
    raise, or `async def step(client)` callables to run in the middle of the answer."""

    script: list = []
    connect_error: BaseException | None = None
    made: list["FakeClient"] = []

    def __init__(self, options=None) -> None:
        self.options = options
        self.queries: list = []
        self.interrupted = False
        self.disconnected = False
        type(self).made.append(self)

    async def connect(self) -> None:
        if type(self).connect_error is not None:
            raise type(self).connect_error

    async def query(self, prompt) -> None:
        if hasattr(prompt, "__aiter__"):
            prompt = [item async for item in prompt]
        self.queries.append(prompt)

    async def receive_response(self):
        for item in list(type(self).script):
            if isinstance(item, BaseException):
                raise item
            if callable(item):
                await item(self)
            else:
                yield item

    async def interrupt(self) -> None:
        self.interrupted = True

    async def disconnect(self) -> None:
        self.disconnected = True


async def hang(_client) -> None:
    await asyncio.sleep(3600)


class SoulCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = os.path.realpath(self._tmp.name)
        self.home = os.path.join(base, "userData", "voice-beta-agent")
        self.memory = os.path.join(base, "userData", "Memory", "u-1")
        self.outside = os.path.join(base, "elsewhere")
        for folder in (self.home, self.memory, self.outside):
            os.makedirs(folder)
        env = mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": self.home})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self._tmp.cleanup)

        self.events: list[dict] = []
        emit = mock.patch.object(host, "emit", lambda event, **fields: self.events.append({"event": event, **fields}))
        emit.start()
        self.addCleanup(emit.stop)

        class Client(FakeClient):
            script = []
            connect_error = None
            made = []

        self.Client = Client
        sdk = mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", Client)
        sdk.start()
        self.addCleanup(sdk.stop)

        saved = bg_gate.GATE
        bg_gate.GATE = bg_gate.Gate()
        self.addCleanup(lambda: setattr(bg_gate, "GATE", saved))

    async def asyncTearDown(self) -> None:
        await soul.close_all()
        soul._runs.clear()  # a failed test must not leave its run behind for the next one

    def note(self, name: str, text: str = "") -> str:
        path = os.path.join(self.memory, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        return path

    def payload(self, run: str = "r1", **extra) -> dict:
        base = {
            "run": run,
            "mode": "moment",
            "system": "You are the soul.",
            "prompt": "What do you notice?",
            "memory_dir": self.memory,
            "config": {
                "mode": "custom",
                "voice": "live",
                "keys": {"gemini": "g-key", "anthropic": "a-key"},
                "brain": {"provider": "anthropic", "model": "claude-sonnet-5-5"},
            },
        }
        base.update(extra)
        return base

    def of_kind(self, kind: str, run: str | None = None) -> list[dict]:
        return [e for e in self.events if e["event"] == "soul" and e["kind"] == kind and (run is None or e["run"] == run)]

    async def closed(self, run: str, kind: str) -> None:
        """The "done" notice comes just before the brain is closed: wait for the run's task to end."""
        tasks = {t for t in asyncio.all_tasks() if t.get_name() == f"jarvis-{kind}-{run}"}
        if tasks:
            await asyncio.wait(tasks, timeout=2)

    async def done(self, run: str = "r1") -> dict:
        for _ in range(1000):
            found = self.of_kind("done", run)
            if found:
                await self.closed(run, "soul")
                return found[0]
            await asyncio.sleep(0.005)
        self.fail(f"run {run} never finished")

    async def think_through(self, script: list, run: str = "r1", **extra) -> dict:
        self.Client.script = script
        started = await soul.think(self.payload(run, **extra))
        self.assertEqual(started.get("ok"), True, started)
        return await self.done(run)


# ── The guard (pure) ─────────────────────────────────────────────────────────


class ReviewTest(SoulCase):
    def run_state(self, **fields) -> soul._Run:
        return soul._Run(id="r", mode="moment", memory_dir=self.memory, **fields)

    def check(self, name: str, args: dict, **fields) -> tuple[bool, str]:
        return soul.review(name, args, self.run_state(**fields), soul.MODES["moment"])

    def test_only_memory_tools_exist(self) -> None:
        for tool in ("PowerShell", "Bash", "WebFetch", "NotebookEdit", ""):
            self.assertEqual(self.check(tool, {"file_path": self.note("a.md")}), (False, soul.NO_OTHER_TOOLS), tool)

    def test_no_memory_folder_means_no_tools_at_all(self) -> None:
        run = soul._Run(id="r", mode="moment", memory_dir="")
        self.assertEqual(soul.review("Read", {"file_path": self.note("a.md")}, run, soul.MODES["moment"]), (False, soul.NO_OTHER_TOOLS))

    def test_reading_stays_inside_the_memory_folder(self) -> None:
        self.assertEqual(self.check("Read", {"file_path": self.note("a.md")}), (True, ""))
        stray = os.path.join(self.outside, "secret.md")
        self.assertEqual(self.check("Read", {"file_path": stray}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Read", {"file_path": os.path.join(self.memory, "..", "..", "elsewhere", "x.md")}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Read", {}), (False, soul.OUTSIDE_MEMORY))

    def test_search_tools_cannot_leave_the_folder(self) -> None:
        self.assertEqual(self.check("Grep", {"pattern": "birthday"}), (True, ""))
        self.assertEqual(self.check("Grep", {"pattern": "x", "path": self.memory}), (True, ""))
        self.assertEqual(self.check("Grep", {"pattern": "x", "path": self.outside}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Glob", {"pattern": "**/*.md"}), (True, ""))
        self.assertEqual(self.check("Glob", {"pattern": "../*.md"}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Glob", {"pattern": "people\\..\\..\\*"}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Glob", {"pattern": os.path.join(self.outside, "*.md")}), (False, soul.OUTSIDE_MEMORY))

    def test_read_limit(self) -> None:
        limit = soul.MODES["moment"].max_reads
        self.assertEqual(self.check("Read", {"file_path": self.note("a.md")}, reads=limit - 1), (True, ""))
        self.assertEqual(self.check("Read", {"file_path": self.note("a.md")}, reads=limit), (False, soul.READ_LIMIT_TEXT))
        self.assertEqual(self.check("Grep", {"pattern": "x"}, reads=limit), (False, soul.READ_LIMIT_TEXT))

    def test_writing_only_markdown_notes_inside_the_folder(self) -> None:
        self.assertEqual(self.check("Write", {"file_path": os.path.join(self.memory, "new.md"), "content": "hello"}), (True, ""))
        self.assertEqual(self.check("Write", {"file_path": os.path.join(self.memory, "NEW.MD"), "content": "hello"}), (True, ""))
        self.assertEqual(self.check("Write", {"file_path": os.path.join(self.outside, "new.md"), "content": "x"}), (False, soul.OUTSIDE_MEMORY))
        self.assertEqual(self.check("Edit", {"old_string": "a", "new_string": "b"}), (False, soul.OUTSIDE_MEMORY))
        for name in ("run.ps1", "notes.txt", "data.json", ".hidden.md", os.path.join(".git", "config.md"), ".talks.json"):
            target = os.path.join(self.memory, name)
            self.assertEqual(self.check("Write", {"file_path": target, "content": "x"}), (False, soul.ONLY_NOTES), name)
            self.assertEqual(self.check("Edit", {"file_path": target, "old_string": "a", "new_string": "b"}), (False, soul.ONLY_NOTES), name)

    def test_write_limit(self) -> None:
        full = [{"file": f"n{i}.md", "action": "created"} for i in range(soul.MODES["moment"].max_writes)]
        args = {"file_path": os.path.join(self.memory, "one-more.md"), "content": "x"}
        self.assertEqual(self.check("Write", args, writes=full[:-1]), (True, ""))
        self.assertEqual(self.check("Write", args, writes=full), (False, soul.WRITE_LIMIT_TEXT))

    def test_a_note_is_never_overwritten_with_much_less(self) -> None:
        old = "Mother's birthday is 4 March. She likes white roses. " * 4
        path = self.note("family.md", old)
        self.assertEqual(self.check("Write", {"file_path": path, "content": "gone"}), (False, soul.NO_ERASING))
        self.assertEqual(self.check("Write", {"file_path": path, "content": ""}), (False, soul.NO_ERASING))
        # Adding to it, or a small correction, is fine.
        self.assertEqual(self.check("Write", {"file_path": path, "content": old + "Father: 9 June."}), (True, ""))
        self.assertEqual(self.check("Write", {"file_path": path, "content": old[: int(len(old) * 0.8)]}), (True, ""))
        # An empty or whitespace-only note has nothing to lose.
        blank = self.note("blank.md", "  \n")
        self.assertEqual(self.check("Write", {"file_path": blank, "content": "x"}), (True, ""))

    def test_a_note_cannot_grow_without_end(self) -> None:
        target = os.path.join(self.memory, "long.md")
        self.assertEqual(self.check("Write", {"file_path": target, "content": "x" * soul.MAX_NOTE_CHARS}), (True, ""))
        self.assertEqual(self.check("Write", {"file_path": target, "content": "x" * (soul.MAX_NOTE_CHARS + 1)}), (False, soul.NOTE_TOO_LONG))

    def test_an_edit_cannot_blank_a_big_part(self) -> None:
        path = self.note("family.md", "x" * 2000)
        big = "y" * soul.ERASE_CHARS
        self.assertEqual(self.check("Edit", {"file_path": path, "old_string": big, "new_string": ""}), (False, soul.NO_ERASING))
        self.assertEqual(self.check("Edit", {"file_path": path, "old_string": big, "new_string": "   short   "}), (False, soul.NO_ERASING))
        self.assertEqual(self.check("Edit", {"file_path": path, "old_string": big, "new_string": "z" * soul.ERASE_CHARS}), (True, ""))
        # A small detail may be replaced by a shorter one.
        self.assertEqual(self.check("Edit", {"file_path": path, "old_string": "4 March 1961", "new_string": "4 March"}), (True, ""))
        # ... but not everywhere at once.
        self.assertEqual(
            self.check("Edit", {"file_path": path, "old_string": "4 March 1961", "new_string": "4 March", "replace_all": True}),
            (False, soul.NO_ERASING),
        )
        self.assertEqual(
            self.check("Edit", {"file_path": path, "old_string": "4 March", "new_string": "4 March 1961", "replace_all": True}),
            (True, ""),
        )


# ── Backups ──────────────────────────────────────────────────────────────────


class BackupTest(SoulCase):
    def test_backups_live_outside_the_memory_folder(self) -> None:
        root = soul.backup_root(self.memory)
        self.assertEqual(os.path.basename(root), "u-1")
        self.assertEqual(os.path.basename(os.path.dirname(root)), ".soul-backup")
        self.assertEqual(os.path.dirname(os.path.dirname(root)), os.path.dirname(self.memory))
        self.assertEqual(soul.backup_root(self.memory + os.sep), root)
        # Out of the soul's own reach.
        allowed, _ = soul.review("Read", {"file_path": os.path.join(root, "x.md")}, soul._Run(id="r", mode="moment", memory_dir=self.memory), soul.MODES["moment"])
        self.assertFalse(allowed)

    def test_back_up_copies_the_note_as_it_was(self) -> None:
        path = self.note(os.path.join("people", "family.md"), "the old words")
        when = datetime(2026, 12, 1, 9, 5, 7, 123000)
        copy = soul.back_up(path, self.memory, now=when)
        self.assertTrue(copy.startswith(os.path.join(soul.backup_root(self.memory), "2026-12-01")))
        with open(copy, encoding="utf-8") as handle:
            self.assertEqual(handle.read(), "the old words")
        # The sub-folder is part of the name, so two notes with one name do not collide.
        self.assertIn("people__family.md", os.path.basename(copy))
        other = soul.back_up(self.note("family.md", "another"), self.memory, now=when)
        self.assertNotEqual(other, copy)

    def test_a_new_note_has_nothing_to_back_up(self) -> None:
        self.assertEqual(soul.back_up(os.path.join(self.memory, "not-yet.md"), self.memory), "")
        self.assertFalse(os.path.exists(soul.backup_root(self.memory)))

    def test_only_old_backup_days_are_removed(self) -> None:
        now = datetime(2026, 12, 14, 12, 0, 0)
        root = soul.backup_root(self.memory)
        self.assertEqual(soul.prune_backups(self.memory, now=now), 0)  # no backup folder yet
        old = (now - timedelta(days=soul.BACKUP_DAYS + 1)).strftime("%Y-%m-%d")
        recent = (now - timedelta(days=soul.BACKUP_DAYS - 1)).strftime("%Y-%m-%d")
        for name in (old, recent, "not-a-date"):
            os.makedirs(os.path.join(root, name))
            Path(root, name, "copy.md").write_text("x", encoding="utf-8")
        self.note("family.md", "memory itself is never pruned")
        self.assertEqual(soul.prune_backups(self.memory, now=now), 1)
        self.assertEqual(sorted(os.listdir(root)), sorted([recent, "not-a-date"]))
        self.assertTrue(os.path.isfile(os.path.join(self.memory, "family.md")))


# ── Pictures ─────────────────────────────────────────────────────────────────


class ParseImagesTest(unittest.TestCase):
    PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode("ascii")

    def test_good_pictures_become_image_blocks(self) -> None:
        blocks = soul.parse_images([f"data:image/png;base64,{self.PNG}", f"data:IMAGE/JPEG;base64,{self.PNG}"])
        self.assertEqual([b["source"]["media_type"] for b in blocks], ["image/png", "image/jpeg"])
        self.assertTrue(all(b["type"] == "image" and b["source"] == {"type": "base64", "media_type": b["source"]["media_type"], "data": self.PNG} for b in blocks))

    def test_bad_pictures_are_left_out(self) -> None:
        bad = [
            "https://example.com/a.png",
            f"data:image/png,{self.PNG}",
            f"data:image/gif;base64,{self.PNG}",
            f"data:text/html;base64,{self.PNG}",
            "data:image/png;base64,",
            "data:image/png;base64,***not base64***",
            "data:image/png;base64," + "A" * (soul.MAX_IMAGE_B64_CHARS + 4),
            None,
            {"url": "x"},
        ]
        self.assertEqual(soul.parse_images(bad[:4]), [])
        self.assertEqual(soul.parse_images(bad[4:8]), [])
        self.assertEqual(soul.parse_images(bad[8:]), [])

    def test_not_a_list_and_too_many(self) -> None:
        self.assertEqual(soul.parse_images(None), [])
        self.assertEqual(soul.parse_images("data:image/png;base64," + self.PNG), [])
        many = [f"data:image/png;base64,{self.PNG}"] * (soul.MAX_IMAGES + 3)
        self.assertEqual(len(soul.parse_images(many)), soul.MAX_IMAGES)


# ── The request ──────────────────────────────────────────────────────────────


class RequestTest(SoulCase):
    async def refused(self, payload) -> str:
        with self.assertRaises(ConfigError) as caught:
            await soul.think(payload)
        return caught.exception.code

    async def test_malformed_requests_are_bad_requests(self) -> None:
        for bad in (None, [], "think"):
            self.assertEqual(await self.refused(bad), "bad_request")
        for run in ("", "   ", "has space", "../x", "x" * 65, None):
            self.assertEqual(await self.refused(self.payload(run)), "bad_request", run)
        self.assertEqual(await self.refused(self.payload(mode="dream")), "bad_request")
        self.assertEqual(await self.refused(self.payload(system="  ")), "bad_request")
        self.assertEqual(await self.refused(self.payload(system="x" * (soul.MAX_SYSTEM_CHARS + 1))), "bad_request")
        self.assertEqual(await self.refused(self.payload(prompt="")), "bad_request")
        self.assertEqual(await self.refused(self.payload(config=None)), "bad_config")
        self.assertEqual(self.Client.made, [])
        self.assertEqual(soul.status(), {"runs": []})

    async def test_no_key_for_the_brain_is_answered_with_a_code(self) -> None:
        payload = self.payload()
        payload["config"]["keys"] = {"gemini": "g-key"}
        self.assertEqual(await soul.think(payload), {"ok": False, "code": "anthropic_key_missing"})

    async def test_a_brain_that_cannot_run_the_harness(self) -> None:
        payload = self.payload()
        payload["config"]["keys"] = {"gemini": "g-key", "groq": "q-key"}
        payload["config"]["brain"] = {"provider": "groq", "model": "llama-3.3-70b-versatile"}
        self.assertEqual(await soul.think(payload), {"ok": False, "code": "brain_not_claude"})

    async def test_without_a_memory_folder_the_soul_does_not_run(self) -> None:
        for folder in ("", None, self.outside, os.path.dirname(self.memory), os.path.join(self.memory, "missing")):
            self.assertEqual(await soul.think(self.payload(memory_dir=folder)), {"ok": False, "code": "no_memory"}, folder)
        self.assertEqual(self.Client.made, [])

    async def test_the_soul_thinks_on_the_light_model_of_the_users_provider(self) -> None:
        done = await self.think_through([said("{}"), result()])
        self.assertEqual(done["model"], soul.SOUL_MODEL_ANTHROPIC)
        self.assertEqual(self.Client.made[0].options.model, soul.SOUL_MODEL_ANTHROPIC)

        payload = self.payload("r2")
        payload["config"]["keys"] = {"gemini": "g-key", "openrouter": "or-key"}
        payload["config"]["brain"] = {"provider": "openrouter", "model": "anthropic/claude-opus-5.5"}
        self.Client.script = [said("{}"), result()]
        self.assertTrue((await soul.think(payload))["ok"])
        self.assertEqual((await self.done("r2"))["model"], soul.SOUL_MODEL_OPENROUTER)


# ── One thought ──────────────────────────────────────────────────────────────


class ThinkTest(SoulCase):
    async def test_the_last_words_are_the_decision(self) -> None:
        self.Client.script = [said("let me look"), used_tool(), said('{"speak": false}'), result(total_cost_usd=0.0021, usage={"input_tokens": 900, "output_tokens": 40, "cache_read_input_tokens": 0, "service_tier": "standard", "cache_creation_input_tokens": None})]
        self.assertEqual(await soul.think(self.payload()), {"ok": True, "run": "r1", "mode": "moment"})
        self.assertEqual(soul.status()["runs"], [{"run": "r1", "mode": "moment", "reads": 0, "writes": 0}])
        done = await self.done()
        self.assertEqual((done["status"], done["error"], done["text"]), ("done", "", '{"speak": false}'))
        self.assertEqual(done["turns"], 3)
        self.assertEqual(done["cost_usd"], 0.0021)
        # Only the token counts are passed on.
        self.assertEqual(done["usage"], {"input_tokens": 900, "output_tokens": 40, "cache_read_input_tokens": 0})
        self.assertEqual(done["mode"], "moment")
        self.assertEqual(self.of_kind("started")[0]["images"], 0)
        client = self.Client.made[0]
        self.assertEqual(client.queries, ["What do you notice?"])
        self.assertTrue(client.disconnected)
        self.assertEqual(soul.status(), {"runs": []})

    async def test_the_brain_gets_memory_tools_only_and_a_fail_closed_guard(self) -> None:
        await self.think_through([said("{}"), result()])
        options = self.Client.made[0].options
        self.assertEqual(sorted(options.tools), sorted(["Read", "Glob", "Grep", "Write", "Edit"]))
        self.assertEqual(options.setting_sources, [])
        self.assertEqual(options.mcp_servers, {})
        self.assertEqual(os.path.normcase(str(options.cwd)), os.path.normcase(self.memory))
        self.assertEqual(options.system_prompt["prompt"], "You are the soul.")
        self.assertEqual(options.max_turns, soul.MODES["moment"].max_turns)
        self.assertIn("no-session-persistence", options.extra_args)
        self.assertEqual(options.hooks["PreToolUse"][0].on_failure, "block")
        # The official auto memory points at this account's folder, and is on.
        self.assertEqual(os.path.normcase(json.loads(options.settings)["autoMemoryDirectory"]), os.path.normcase(self.memory))
        self.assertEqual(options.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "0")
        self.assertEqual(options.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], str(soul.MODES["moment"].max_output_tokens))
        self.assertEqual(options.env["CLAUDE_CONFIG_DIR"], self.home)

    async def test_sleep_has_its_own_larger_limits(self) -> None:
        done = await self.think_through([said("diary written"), result()], mode="sleep")
        self.assertEqual(done["mode"], "sleep")
        options = self.Client.made[0].options
        self.assertEqual(options.max_turns, soul.MODES["sleep"].max_turns)
        self.assertEqual(options.effort, soul.MODES["sleep"].effort)
        self.assertEqual(options.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], str(soul.MODES["sleep"].max_output_tokens))

    async def test_pictures_go_with_the_prompt(self) -> None:
        picture = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"0" * 60).decode("ascii")
        done = await self.think_through([said("{}"), result()], images=[picture, "not a picture"])
        self.assertEqual(done["status"], "done")
        self.assertEqual(self.of_kind("started")[0]["images"], 1)
        (sent,) = self.Client.made[0].queries
        content = sent[0]["message"]["content"]
        self.assertEqual(content[0], {"type": "text", "text": "What do you notice?"})
        self.assertEqual([block["type"] for block in content[1:]], ["image"])
        self.assertEqual(content[1]["source"]["media_type"], "image/jpeg")

    async def test_a_very_long_prompt_is_cut(self) -> None:
        await self.think_through([said("{}"), result()], prompt="p" * (soul.MAX_PROMPT_CHARS + 500))
        self.assertEqual(len(self.Client.made[0].queries[0]), soul.MAX_PROMPT_CHARS)

    async def test_ending_on_a_tool_call_is_no_decision(self) -> None:
        done = await self.think_through([said("I will look"), used_tool(), result()])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "empty", ""))

    async def test_a_model_error_becomes_a_short_code(self) -> None:
        done = await self.think_through([said("Invalid API key · check it", error="authentication_failed"), result(is_error=True, result="ignored: already failed")])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "auth", ""))
        self.assertIn("Invalid API key", done["detail"])

    async def test_a_failed_result_becomes_a_short_code(self) -> None:
        done = await self.think_through([said("half an answer"), result(is_error=True, subtype="error_during_execution", errors=["429 rate_limit_error", "try later"])], run="a")
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "rate_limit", ""))
        self.assertIn("429", done["detail"])
        done = await self.think_through([result(is_error=True, result="Credit balance is too low")], run="b")
        self.assertEqual((done["status"], done["error"]), ("failed", "no_credit"))
        done = await self.think_through([result(is_error=True, subtype="error_max_turns")], run="c")
        self.assertEqual((done["status"], done["error"]), ("failed", "upstream"))

    async def test_a_brain_that_does_not_start(self) -> None:
        self.Client.connect_error = RuntimeError("401 invalid x-api-key")
        done = await self.think_through([])
        self.assertEqual((done["status"], done["error"]), ("failed", "auth"))
        self.assertEqual(self.of_kind("started"), [])
        self.assertEqual(soul.status(), {"runs": []})

    async def test_an_engine_fault_before_the_brain_exists(self) -> None:
        with mock.patch.object(claude_agent_sdk, "ClaudeSDKClient", side_effect=OSError("claude binary missing")):
            started = await soul.think(self.payload())
            self.assertTrue(started["ok"])
            done = await self.done()
        self.assertEqual((done["status"], done["error"]), ("failed", "engine_failed"))
        self.assertEqual(soul.status(), {"runs": []})

    async def test_a_crash_in_the_middle_of_the_answer(self) -> None:
        done = await self.think_through([said("thinking"), ConnectionError("pipe closed")])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "upstream", ""))
        self.assertTrue(self.Client.made[0].disconnected)

    async def test_the_clock_ends_a_thought_that_never_finishes(self) -> None:
        quick = dataclasses.replace(soul.MODES["moment"], timeout_secs=0.05)
        with mock.patch.dict(soul.MODES, {"moment": quick}):
            done = await self.think_through([said("still thinking"), hang])
        self.assertEqual((done["status"], done["error"], done["text"]), ("failed", "timeout", ""))
        self.assertTrue(self.Client.made[0].disconnected)

    async def test_a_free_gemini_key_reports_no_cost(self) -> None:
        payload = self.payload()
        payload["config"]["brain"] = {"provider": "gemini", "model": "gemini-3.5-flash-lite"}
        self.Client.script = [said("{}"), result(total_cost_usd=0.5, usage={"input_tokens": 10, "output_tokens": 2})]
        with mock.patch.object(gemini_relay, "base_url", return_value="http://127.0.0.1:9/relay"):
            self.assertTrue((await soul.think(payload))["ok"])
            done = await self.done()
        self.assertEqual(done["status"], "done")
        self.assertNotIn("cost_usd", done)
        self.assertEqual(done["usage"], {"input_tokens": 10, "output_tokens": 2})
        self.assertEqual(done["model"], "gemini-3.5-flash-lite")

    async def test_jarvis_cloud_uses_the_gateways_model_and_bills_it_as_awareness(self) -> None:
        done = await self.think_through([said("{}"), result()], config={
            "mode": "cloud", "voice": "live", "keys": {}, "brain": {},
            "cloud": {"url": "https://gateway.example.com", "token": "device-token", "brain_model": "claude-sonnet-5", "brain_provider": "anthropic"},
        })
        self.assertEqual(done["status"], "done")
        options = self.Client.made[0].options
        self.assertEqual(done["model"], options.model)
        self.assertNotIn(done["model"], (soul.SOUL_MODEL_ANTHROPIC, soul.SOUL_MODEL_OPENROUTER))
        self.assertEqual(options.env["ANTHROPIC_BASE_URL"], "https://gateway.example.com")
        self.assertIn(soul.PURPOSE, options.env["ANTHROPIC_CUSTOM_HEADERS"])

    async def test_old_backups_are_cleared_when_a_thought_starts(self) -> None:
        root = soul.backup_root(self.memory)
        old = (datetime.now() - timedelta(days=soul.BACKUP_DAYS + 5)).strftime("%Y-%m-%d")
        today = datetime.now().strftime("%Y-%m-%d")
        for name in (old, today):
            os.makedirs(os.path.join(root, name))
        await self.think_through([said("{}"), result()])
        self.assertEqual(os.listdir(root), [today])


# ── The guard while a thought runs (the PreToolUse hook) ─────────────────────


class HookTest(SoulCase):
    @staticmethod
    async def ask(client, tool: str, **args) -> dict:
        hook = client.options.hooks["PreToolUse"][0].hooks[0]
        out = await hook({"tool_name": tool, "tool_input": args}, "tu-1", None)
        return out["hookSpecificOutput"]

    async def test_reads_are_counted_and_shown_as_steps(self) -> None:
        note = self.note("family.md", "notes")
        answers: list[dict] = []

        async def read_things(client) -> None:
            answers.append(await self.ask(client, "Read", file_path=note))
            answers.append(await self.ask(client, "Grep", pattern="birthday"))
            answers.append(await self.ask(client, "Read", file_path=os.path.join(self.outside, "secret.md")))
            answers.append(await self.ask(client, "PowerShell", command="Get-ChildItem"))

        done = await self.think_through([read_things, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow", "allow", "deny", "deny"])
        self.assertEqual(answers[2]["permissionDecisionReason"], soul.OUTSIDE_MEMORY)
        self.assertEqual(answers[3]["permissionDecisionReason"], soul.NO_OTHER_TOOLS)
        self.assertNotIn("permissionDecisionReason", answers[0])
        self.assertTrue(all(a["hookEventName"] == "PreToolUse" for a in answers))
        self.assertEqual(done["reads"], 2)
        steps = self.of_kind("step")
        self.assertEqual([(s["tool"], s["file"], s["n"]) for s in steps], [("read", "family.md", 1), ("read", "birthday", 2)])

    async def test_reading_stops_at_the_limit(self) -> None:
        note = self.note("family.md", "notes")
        limit = soul.MODES["moment"].max_reads
        answers: list[dict] = []

        async def read_too_much(client) -> None:
            for _ in range(limit + 2):
                answers.append(await self.ask(client, "Read", file_path=note))

        done = await self.think_through([read_too_much, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow"] * limit + ["deny"] * 2)
        self.assertEqual(answers[-1]["permissionDecisionReason"], soul.READ_LIMIT_TEXT)
        self.assertEqual(done["reads"], limit)

    async def test_a_note_is_copied_before_it_is_changed(self) -> None:
        path = self.note("family.md", "Mother's birthday is 4 March.")
        fresh = os.path.join(self.memory, "people", "rahim.md")
        answers: list[dict] = []

        async def write_notes(client) -> None:
            answers.append(await self.ask(client, "Write", file_path=path, content="Mother's birthday is 4 March. She likes roses."))
            Path(path).write_text("Mother's birthday is 4 March. She likes roses.", encoding="utf-8")
            answers.append(await self.ask(client, "Write", file_path=fresh, content="Rahim is a colleague."))
            os.makedirs(os.path.dirname(fresh))
            Path(fresh).write_text("Rahim is a colleague.", encoding="utf-8")

        done = await self.think_through([write_notes, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow", "allow"])
        self.assertEqual(done["writes"], [{"file": "family.md", "action": "updated"}, {"file": "people/rahim.md", "action": "created"}])
        steps = self.of_kind("step")
        self.assertEqual([(s["tool"], s["file"], s["action"], s["n"]) for s in steps], [("write", "family.md", "updated", 1), ("write", "people/rahim.md", "created", 2)])
        # The words that were there before are kept, outside the memory folder.
        copies = [os.path.join(folder, name) for folder, _, names in os.walk(soul.backup_root(self.memory)) for name in names]
        self.assertEqual(len(copies), 1)
        self.assertEqual(Path(copies[0]).read_text(encoding="utf-8"), "Mother's birthday is 4 March.")

    async def test_refused_writes_change_nothing(self) -> None:
        path = self.note("family.md", "Mother's birthday is 4 March. She likes white roses and tea.")
        answers: list[dict] = []

        async def try_to_erase(client) -> None:
            answers.append(await self.ask(client, "Write", file_path=path, content="x"))
            answers.append(await self.ask(client, "Write", file_path=os.path.join(self.memory, "run.ps1"), content="x"))
            answers.append(await self.ask(client, "Write", file_path=os.path.join(self.outside, "a.md"), content="x"))

        done = await self.think_through([try_to_erase, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["deny"] * 3)
        self.assertEqual([a["permissionDecisionReason"] for a in answers], [soul.NO_ERASING, soul.ONLY_NOTES, soul.OUTSIDE_MEMORY])
        self.assertEqual(done["writes"], [])
        self.assertEqual(self.of_kind("step"), [])
        self.assertFalse(os.path.exists(soul.backup_root(self.memory)))

    async def test_no_backup_means_no_write(self) -> None:
        path = self.note("family.md", "Mother's birthday is 4 March.")
        answers: list[dict] = []

        async def write_note(client) -> None:
            with mock.patch.object(soul.shutil, "copy2", side_effect=OSError("disk full")):
                answers.append(await self.ask(client, "Edit", file_path=path, old_string="4 March", new_string="5 March"))

        done = await self.think_through([write_note, said("{}"), result()])
        self.assertEqual(answers[0]["permissionDecision"], "deny")
        self.assertTrue(answers[0]["permissionDecisionReason"])
        self.assertEqual(done["writes"], [])

    async def test_only_writes_that_reached_the_disk_are_reported(self) -> None:
        stale = self.note("stale.md", "an edit that will not apply")
        long_ago = time.time() - 3600
        os.utime(stale, (long_ago, long_ago))
        twice = self.note("twice.md", "first")
        answers: list[dict] = []

        async def allowed_but_not_all_written(client) -> None:
            # Allowed, but the Edit then fails in the CLI: the file stays as it was.
            answers.append(await self.ask(client, "Edit", file_path=stale, old_string="no such text", new_string="other"))
            # Allowed, but never written.
            answers.append(await self.ask(client, "Write", file_path=os.path.join(self.memory, "never.md"), content="x"))
            # Written twice: reported once.
            for text in ("first, second", "first, second, third"):
                answers.append(await self.ask(client, "Write", file_path=twice, content=text))
                Path(twice).write_text(text, encoding="utf-8")

        done = await self.think_through([allowed_but_not_all_written, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow"] * 4)
        self.assertEqual(done["writes"], [{"file": "twice.md", "action": "updated"}])

    async def test_writing_stops_at_the_limit(self) -> None:
        limit = soul.MODES["moment"].max_writes
        answers: list[dict] = []

        async def write_too_much(client) -> None:
            for index in range(limit + 1):
                answers.append(await self.ask(client, "Write", file_path=os.path.join(self.memory, f"n{index}.md"), content="x"))

        await self.think_through([write_too_much, said("{}"), result()])
        self.assertEqual([a["permissionDecision"] for a in answers], ["allow"] * limit + ["deny"])
        self.assertEqual(answers[-1]["permissionDecisionReason"], soul.WRITE_LIMIT_TEXT)

    async def test_the_permission_callback_applies_the_same_guard(self) -> None:
        note = self.note("family.md", "notes")
        verdicts: list = []

        async def ask_permission(client) -> None:
            can_use = client.options.can_use_tool
            verdicts.append(await can_use("Read", {"file_path": note}, None))
            verdicts.append(await can_use("Read", {"file_path": os.path.join(self.outside, "x.md")}, None))
            verdicts.append(await can_use("PowerShell", {"command": "whoami"}, None))
            verdicts.append(await can_use("Write", {"file_path": os.path.join(self.memory, "a.txt"), "content": "x"}, None))

        done = await self.think_through([ask_permission, said("{}"), result()])
        self.assertIsInstance(verdicts[0], PermissionResultAllow)
        for verdict, reason in zip(verdicts[1:], (soul.OUTSIDE_MEMORY, soul.NO_OTHER_TOOLS, soul.ONLY_NOTES)):
            self.assertIsInstance(verdict, PermissionResultDeny)
            self.assertEqual(verdict.message, reason)
        # Counted by the hook only, never twice.
        self.assertEqual(done["reads"], 0)


# ── One soul at a time ───────────────────────────────────────────────────────


class RunsTest(SoulCase):
    async def start_hanging(self, run: str, mode: str = "moment") -> None:
        self.Client.script = [hang]
        self.assertTrue((await soul.think(self.payload(run, mode=mode)))["ok"])
        for _ in range(1000):
            if self.of_kind("started", run):
                return
            await asyncio.sleep(0.005)
        self.fail("the run never started")

    async def test_stop_ends_a_running_thought(self) -> None:
        await self.start_hanging("r1")
        self.assertTrue(await soul.stop("r1"))
        done = await self.done("r1")
        self.assertEqual((done["status"], done["error"], done["text"]), ("stopped", "", ""))
        client = self.Client.made[0]
        self.assertTrue(client.interrupted)
        self.assertTrue(client.disconnected)
        self.assertEqual(soul.status(), {"runs": []})
        self.assertFalse(await soul.stop("r1"))
        self.assertFalse(await soul.stop("never-started"))
        with self.assertRaises(ConfigError):
            await soul.stop("not a run id")

    async def test_stop_works_even_when_the_brain_does_not_take_the_interrupt(self) -> None:
        await self.start_hanging("r1")

        async def broken() -> None:
            raise RuntimeError("transport closed")

        self.Client.made[0].interrupt = broken
        self.assertTrue(await soul.stop("r1"))
        self.assertEqual((await self.done("r1"))["status"], "stopped")

    async def test_a_thought_stopped_at_once_still_ends(self) -> None:
        self.Client.script = [hang]
        self.assertTrue((await soul.think(self.payload("r1")))["ok"])
        self.assertTrue(await soul.stop("r1"))
        await asyncio.sleep(0.05)
        self.assertEqual(soul.status(), {"runs": []})
        self.assertEqual([e["status"] for e in self.of_kind("done", "r1")], ["stopped"])

    async def test_the_same_run_cannot_start_twice(self) -> None:
        await self.start_hanging("r1")
        self.assertEqual(await soul.think(self.payload("r1")), {"ok": False, "code": "duplicate"})
        self.assertEqual(len(self.Client.made), 1)

    async def test_a_new_moment_replaces_the_old_one(self) -> None:
        await self.start_hanging("old")
        self.Client.script = [said("{}"), result()]
        self.assertTrue((await soul.think(self.payload("new")))["ok"])
        self.assertEqual((await self.done("old"))["status"], "stopped")
        self.assertEqual((await self.done("new"))["status"], "done")

    async def test_sleep_and_a_moment_never_overlap(self) -> None:
        await self.start_hanging("nap", mode="sleep")
        self.assertEqual(await soul.think(self.payload("m1")), {"ok": False, "code": "busy"})
        self.assertEqual([item["run"] for item in soul.status()["runs"]], ["nap"])
        await soul.stop("nap")
        await self.done("nap")

        await self.start_hanging("m2")
        self.assertEqual(await soul.think(self.payload("nap2", mode="sleep")), {"ok": False, "code": "busy"})
        self.assertEqual([item["run"] for item in soul.status()["runs"]], ["m2"])

    async def test_close_all_stops_everything_and_waits(self) -> None:
        await self.start_hanging("r1")
        await soul.close_all()
        self.assertEqual(soul.status(), {"runs": []})
        self.assertEqual(self.of_kind("done", "r1")[0]["status"], "stopped")
        await soul.close_all()  # nothing running: no error


if __name__ == "__main__":
    unittest.main()
