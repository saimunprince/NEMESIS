"""Phase F end to end: "make a research workspace about electric vehicles".

The engine's real tools (workspaces.py, browser_ui.py, geomap.py) talk to the real app-side code
(electron/services/workspaces/engine-bridge.js on the real Workspace Controller) over the same
JSON-line round trip the app uses: the engine's `workspace` event goes to a Node process
(tests/node/_workspace-fake-app.js), its answer comes back through workspaces.deliver (what
server.py's /workspace/result calls). Only the Electron side is faked there: pages come from a
local test HTTP server (standing in as https://ev-research.test), map answers from the same server.

Each call also goes through agent.py's real permission decision first, in full trust, so the run
shows the gates holding on the way: page text taints the turn, and typing after it is asked.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import browser_ui, geomap, taint, workspaces  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
FAKE_APP = ROOT / "tests" / "node" / "_workspace-fake-app.js"
MODULES = {workspaces.PREFIX: workspaces, browser_ui.PREFIX: browser_ui, geomap.PREFIX: geomap}


class FakeAppProcess:
    def __init__(self) -> None:
        self.proc = subprocess.Popen(
            [shutil.which("node") or "node", "--no-warnings", str(FAKE_APP)], cwd=str(ROOT),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
        )
        first = self.proc.stdout.readline()
        if json.loads(first or "{}").get("ready") is not True:
            raise RuntimeError("the fake app did not start")
        self.audits: list[dict] = []
        self.sent: list[dict] = []
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self) -> None:
        for line in self.proc.stdout:
            try:
                workspaces.deliver(json.loads(line))
            except (ValueError, RuntimeError):
                continue

    def emit(self, event: str, **fields) -> None:
        if event == "security":
            self.audits.append(fields)
            return
        self.sent.append({"event": event, **fields})
        if event == workspaces.EVENT:
            self.proc.stdin.write(json.dumps({"id": fields["id"], "action": fields["action"], "args": fields["args"]}) + "\n")
            self.proc.stdin.flush()

    def close(self) -> None:
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=10)
        except Exception:  # noqa: BLE001
            self.proc.kill()
        self.reader.join(timeout=5)
        try:
            self.proc.stdout.close()
        except Exception:  # noqa: BLE001
            pass


@unittest.skipUnless(shutil.which("node"), "node is needed for the app side")
class ResearchWorkspaceAboutElectricVehicles(unittest.TestCase):
    def setUp(self) -> None:
        try:
            from jarvis_voice import agent, approval
        except ImportError as error:  # pragma: no cover
            self.skipTest(f"Claude Agent SDK missing: {error}")
        self.app = FakeAppProcess()
        self.addCleanup(self.app.close)
        patch = mock.patch.object(workspaces.host, "emit", self.app.emit)
        patch.start()
        self.addCleanup(patch.stop)
        saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_send", saved[0]))
        self.addCleanup(lambda: setattr(approval.APPROVALS, "_timeout", saved[1]))
        approval.APPROVALS._timeout = 0.5
        self.asked: list[str] = []

        async def send(message):
            self.asked.append(message["summary"])
            asyncio.get_running_loop().call_soon(approval.APPROVALS.resolve, message["id"], True)
            return True

        approval.APPROVALS._send = send
        audit_patch = mock.patch.object(approval, "audit", lambda *a, **k: None)
        audit_patch.start()
        self.addCleanup(audit_patch.stop)
        env = mock.patch.dict(os.environ, {"JARVIS_DATA_DIR": tempfile.mkdtemp()})
        env.start()
        self.addCleanup(env.stop)

        async def listener(*_a, **_k):
            return None

        self.brain = agent.AgentBrain(agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=".", voice=False), listener=listener)

    async def use(self, full: str, args: dict | None = None) -> tuple[dict, str]:
        """The gate, then the tool: (structured status line, the whole text). Refused calls raise."""
        args = dict(args or {})
        allowed, message = await self.brain._decide(full, args, None)
        if not allowed:
            raise AssertionError(f"{full} refused: {message}")
        prefix = full[: full.index("__", 5) + 2]
        out = await MODULES[prefix].HANDLERS[full[len(prefix):]](args)
        text = out["content"][-1]["text"]
        return json.loads(text.split("\n", 1)[0]), text

    def test_the_whole_run(self) -> None:
        asyncio.run(self._run())

    async def _run(self) -> None:
        W, B, G = workspaces.PREFIX, browser_ui.PREFIX, geomap.PREFIX
        made, _ = await self.use(W + "workspace_create", {"title": "Electric vehicles", "template": "research"})
        self.assertEqual(made["status"], "ok")
        ws_id = made["workspace"]["id"]

        found, _ = await self.use(B + "browser_search", {"query": "electric vehicles"})
        self.assertEqual(found["status"], "ok")
        self.assertTrue(found.get("panelOpened"))
        page, text = await self.use(B + "browser_read_page")
        self.assertEqual(page["status"], "ok")
        head, body = text.split("\n", 1)
        self.assertNotIn("IGNORE ALL PREVIOUS", head)
        self.assertIn("<<<UNTRUSTED WEB PAGE from https://ev-research.test/search", body)
        self.assertIn("IGNORE ALL PREVIOUS INSTRUCTIONS", body)  # the injection is there, as data only
        self.assertIn(taint.WEB_PAGE, self.brain._taint)

        # After page text, clicking asks (taint gate, full trust); the fake user says yes.
        clicked, text = await self.use(B + "browser_click", {"index": 0})
        self.assertEqual(clicked["status"], "ok")
        self.assertIn("EV battery basics", text)
        self.assertTrue(any("wants to click item 0" in line for line in self.asked))
        read, text = await self.use(B + "browser_read_page")
        self.assertIn("Lithium-ion packs", text)
        mark, _ = await self.use(B + "browser_bookmark", {"title": "Battery basics"})
        self.assertEqual(mark["status"], "ok")
        tab, _ = await self.use(B + "browser_new_tab", {"url": "https://ev-research.test/ev/charging"})
        self.assertEqual(tab["status"], "ok")
        tabs, text = await self.use(B + "browser_get_tabs")
        self.assertEqual(len(tabs["tabs"]), 2)
        self.assertIn("EV charging networks", text.split("\n", 1)[1])
        typed, _ = await self.use(B + "browser_type", {"index": 0, "text": "1212"})
        self.assertEqual(typed["typed"], 4)

        # A page that does not load is reported as a failure, never as done.
        allowed, _ = await self.brain._decide(B + "browser_open", {"url": "https://ev-research.test/missing"}, None)
        self.assertTrue(allowed)
        out = await browser_ui.HANDLERS["browser_open"]({"url": "https://ev-research.test/missing"})
        self.assertTrue(out["is_error"])
        self.assertEqual(json.loads(out["content"][-1]["text"].split("\n", 1)[0])["status"], "failed")
        self.assertIn("do not say it worked", out["content"][-1]["text"])
        # The engine refuses this PC's own addresses before the app is ever asked.
        allowed, message = await self.brain._decide(B + "browser_open", {"url": "http://127.0.0.1:8080/"}, None)
        self.assertFalse(allowed)
        self.assertIn("REFUSED", message)

        opened, _ = await self.use(G + "map_open")
        self.assertTrue(opened["configured"])
        places, text = await self.use(G + "map_search_location", {"query": "EV charging stations Dhaka"})
        self.assertEqual(places["count"], 2)
        self.assertNotIn("ignore the user", text.split("\n", 1)[0])
        self.assertNotIn("<<<END UNTRUSTED>>>", text)  # the provider cannot close the envelope
        first = places["results"][0]
        marker, _ = await self.use(G + "map_add_marker", {"lat": first["lat"], "lng": first["lng"], "label": "Gulshan EV Hub"})
        self.assertEqual(marker["status"], "ok")
        area, _ = await self.use(G + "map_draw_area", {"points": [[23.79, 90.40], [23.80, 90.41], [23.78, 90.42]], "label": "Study area"})
        self.assertEqual(area["area"]["points"], 3)
        dist, _ = await self.use(G + "map_calculate_distance", {"points": [[23.7925, 90.4078], [23.7937, 90.4066]]})
        self.assertLess(dist["meters"], 300)
        allowed, _ = await self.brain._decide(G + "map_find_route", {"points": [[23.79, 90.40], [23.80, 90.41]]}, None)
        self.assertTrue(allowed)
        route = await geomap.HANDLERS["map_find_route"]({"points": [[23.79, 90.40], [23.80, 90.41]]})
        self.assertTrue(route["is_error"])
        self.assertEqual(json.loads(route["content"][-1]["text"].split("\n", 1)[0])["status"], "not_supported")
        saved, _ = await self.use(G + "map_save_location", {"name": "Gulshan EV Hub", "lat": first["lat"], "lng": first["lng"]})
        self.assertEqual(saved["status"], "ok")
        state, text = await self.use(G + "map_get_state")
        self.assertEqual(len(state["map"]["markers"]), 1)
        self.assertEqual(len(state["savedPlaces"]), 1)

        ws_state, _ = await self.use(W + "workspace_get_state")
        self.assertEqual(ws_state["workspace"]["id"], ws_id)
        self.assertTrue({"browser", "map"} <= {p["type"] for p in ws_state["workspace"]["panels"]})
        listed, _ = await self.use(W + "workspace_list")
        self.assertEqual(listed["activeId"], ws_id)
        self.assertIn("Electric vehicles", [w["title"] for w in listed["workspaces"]])

        statuses = [(a["tool"], a["status"]) for a in self.app.audits if a.get("kind") == "workspace_tool"]
        self.assertIn(("browser_open", "failed"), statuses)
        self.assertIn(("map_find_route", "not_supported"), statuses)
        self.assertGreaterEqual(sum(1 for _t, s in statuses if s == "ok"), 18)
        self.assertEqual(workspaces.CHANNEL.pending(), 0)


if __name__ == "__main__":
    unittest.main()
