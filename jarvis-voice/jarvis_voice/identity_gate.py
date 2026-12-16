"""People: "may the person Jarvis is dealing with do this?", asked before every tool call.

The engine does not know who anyone is and holds no rule. It names the KIND of action a tool call
is, asks the app's main process (electron/services/identity: the state and the rules live there),
and follows the answer. The brain is not part of this: it cannot pass a name, and a refusal is
made here, at the tool call, not in the prompt (docs/MULTI_USER_IDENTITY_PLAN.md 5.7).

    engine ──stdout {"event": "identity_ask", "id", "action", "channel", "tool"}──> app
    app    ──POST /beta/identity/answer {id, effect, mode} (engine token)────────> engine

Off unless the app says People is on (POST /beta/identity). While off, `check` answers "allow"
at once and nothing is asked: the engine behaves as it did before this file existed.

`mode` comes with every answer:
    log      the answer is recorded by the app and the call goes on (the first stage)
    enforce  the answer is followed

This is added in front of the engine's other checks (safety.py deny list, taint gate, approval).
An "allow" here skips none of them.
"""

from __future__ import annotations

import asyncio
import re
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from loguru import logger

ANSWER_TIMEOUT_SECS = 3.0
EFFECTS = ("allow", "confirm", "prove", "deny")

# Kinds of action (the same names as electron/services/identity/roles.js ACTIONS).
EVERYDAY = "everyday"
OWN_MEMORY = "own_memory"
DELETE_FILES = "delete_files"
SYSTEM_SETTINGS = "system_settings"
INSTALL_SOFTWARE = "install_software"
PRIVILEGED_COMMAND = "privileged_command"
CREDENTIALS = "credentials"
REMOTE_CONTROL = "remote_control"
PAYMENTS = "payments"

DENIED = (
    "REFUSED: the person Jarvis is dealing with right now is not allowed to do this ({why}). It was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it is not allowed for them."
)
PROVE = (
    "REFUSED FOR NOW: this needs the person to prove who they are first. It was not run. "
    "Tell them to open Settings, People, and prove it is them with their PIN, then ask again. Do not ask for the PIN yourself."
)
DECLINED = (
    "REFUSED: they declined this on screen (or did not approve it in time), so it was not run. "
    "Do not try it again or another way to do the same thing; tell them briefly that it was not done."
)

_INSTALL = re.compile(
    r"\b(?:winget|choco|scoop)\s+(?:install|upgrade)\b|\bmsiexec\b|\b(?:apt|apt-get|dnf|yum|pacman|zypper|brew|snap|flatpak)\s+(?:-\S+\s+)*(?:install|-S\b)"
    r"|\bInstall-(?:Package|Module)\b|\bAdd-AppxPackage\b|\bpip3?\s+install\b|\bnpm\s+(?:i|install)\s+(?:-g|--global)\b",
    re.IGNORECASE,
)
_PRIVILEGED = re.compile(
    r"-Verb\s+RunAs|\bsudo\b|\bpkexec\b|\brunas\b|\bnet\s+(?:user|localgroup)\b|\bSet-ExecutionPolicy\b|\bbcdedit\b|\bdiskpart\b"
    r"|\b(?:New|Set|Remove)-LocalUser\b|\bAdd-LocalGroupMember\b|\btakeown\b|\bicacls\b|\bchown\b|\bchmod\s+(?:-R\s+)?[0-7]{3,4}\s+/",
    re.IGNORECASE,
)
_SETTINGS = re.compile(
    r"\breg(?:\.exe)?\s+(?:add|delete|import)\b|\b(?:Set|New|Remove)-ItemProperty\b[^|;]*\b(?:HKLM|HKCU|Registry)|\bSet-(?:NetFirewall\w+|MpPreference|TimeZone|Date|DnsClient\w*|NetIPAddress)\b"
    r"|\bnetsh\b|\bpowercfg\b|\bsc(?:\.exe)?\s+(?:config|stop|delete)\b|\b(?:Stop|Set|Disable)-Service\b|\bsystemctl\s+(?:enable|disable|stop|mask)\b|\bgsettings\s+set\b|\bdefaults\s+write\b",
    re.IGNORECASE,
)
_CREDENTIALS = re.compile(
    r"\bcmdkey\b|\bvaultcmd\b|\bGet-(?:Stored)?Credential\b|\bsecret-tool\b|\bsecurity\s+find-(?:generic|internet)-password\b|Login Data|\.ssh[\\/]|\bid_rsa\b|\bkeyring\b",
    re.IGNORECASE,
)
_DELETE = re.compile(r"\b(?:Remove-Item|rm|del|erase|rmdir|rd|shred|Clear-RecycleBin|unlink)\b", re.IGNORECASE)

# Tool-name hints for the app's own tools (mcp__<server>__<tool>); the last part is looked at.
_MEMORY_TOOL = re.compile(r"(?:^|_)(?:remember|recall|forget|memory|memories|past_conversations?)(?:_|$)", re.IGNORECASE)
_PAY_TOOL = re.compile(r"(?:^|_)(?:pay|payment|purchase|checkout|buy|transfer_money)(?:_|$)", re.IGNORECASE)
_REMOTE_TOOL = re.compile(r"(?:^|_)(?:phone|remote|device)(?:_|$)", re.IGNORECASE)
_KEY_TOOL = re.compile(r"(?:^|_)(?:credential|password|secret|api_key|keys?)(?:_|$)", re.IGNORECASE)
_DELETE_TOOL = re.compile(r"(?:^|_)(?:delete|remove|trash|erase)(?:_|$)", re.IGNORECASE)
_INSTALL_TOOL = re.compile(r"(?:^|_)(?:install|uninstall)(?:_|$)", re.IGNORECASE)
_SETTINGS_TOOL = re.compile(r"(?:^|_)(?:settings?|setting_set|configure)(?:_|$)", re.IGNORECASE)

SHELL_TOOLS = frozenset({"Bash", "PowerShell"})


def classify(name: str, args: Mapping[str, Any] | None = None) -> str:
    """The kind of action one tool call is. Anything not recognised as more is "everyday"."""
    args = args or {}
    if name in SHELL_TOOLS:
        text = str(args.get("command") or "")
        # The most guarded kind a command touches wins.
        if _CREDENTIALS.search(text):
            return CREDENTIALS
        if _PRIVILEGED.search(text):
            return PRIVILEGED_COMMAND
        if _INSTALL.search(text):
            return INSTALL_SOFTWARE
        if _SETTINGS.search(text):
            return SYSTEM_SETTINGS
        if _DELETE.search(text):
            return DELETE_FILES
        return EVERYDAY
    short = name.rsplit("__", 1)[-1]
    if _PAY_TOOL.search(short):
        return PAYMENTS
    if _KEY_TOOL.search(short):
        return CREDENTIALS
    if _MEMORY_TOOL.search(short):
        return OWN_MEMORY
    if _INSTALL_TOOL.search(short):
        return INSTALL_SOFTWARE
    if _DELETE_TOOL.search(short):
        return DELETE_FILES
    if _SETTINGS_TOOL.search(short):
        return SYSTEM_SETTINGS
    if _REMOTE_TOOL.search(short):
        return REMOTE_CONTROL
    return EVERYDAY


@dataclass(frozen=True)
class Answer:
    effect: str  # allow | confirm | prove | deny
    enforce: bool
    action: str
    asked: bool  # False: People is off, nothing was asked


ALLOW_OFF = Answer("allow", False, "", False)

Send = Callable[[dict[str, Any]], Any]


def _emit_to_app(message: dict[str, Any]) -> None:
    from jarvis_voice.host import emit

    emit("identity_ask", **message)


class Gate:
    """The switch, and the questions waiting for the app's answer."""

    def __init__(self, send: Send | None = None, timeout_secs: float = ANSWER_TIMEOUT_SECS) -> None:
        self._send = send or _emit_to_app
        self._timeout = timeout_secs
        self._on = False
        self._enforce = False
        self._waiting: dict[str, asyncio.Future[dict[str, Any]]] = {}

    @property
    def on(self) -> bool:
        return self._on

    def set_enabled(self, on: bool, mode: str = "log") -> bool:
        """The app's switch, with the stage it is in; the stage is what a missing answer falls back on."""
        self._on = bool(on)
        self._enforce = self._on and mode == "enforce"
        return self._on

    def _no_answer(self, action: str) -> Answer:
        # Enforcing and the app is silent: nothing runs. Only logging: the call goes on as before.
        return Answer("deny" if self._enforce else "allow", self._enforce, action, True)

    async def check(self, name: str, args: Mapping[str, Any] | None, *, channel: str) -> Answer:
        if not self._on:
            return ALLOW_OFF
        action = classify(name, args)
        ask_id = secrets.token_hex(8)
        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._waiting[ask_id] = future
        try:
            self._send({"id": ask_id, "action": action, "channel": channel, "tool": str(name)[:80]})
            reply = await asyncio.wait_for(future, timeout=self._timeout)
        except (TimeoutError, asyncio.TimeoutError):
            logger.warning(f"Identity: no answer from the app for {name} ({action})")
            return self._no_answer(action)
        except Exception as error:  # noqa: BLE001
            logger.warning(f"Identity: the question for {name} failed ({type(error).__name__})")
            return self._no_answer(action)
        finally:
            self._waiting.pop(ask_id, None)
        effect = reply.get("effect")
        if effect not in EFFECTS:
            effect = "deny"
        return Answer(effect, reply.get("mode") == "enforce", action, True)

    def resolve(self, ask_id: Any, effect: Any, mode: Any) -> bool:
        """The app's answer. False = that question is no longer waiting."""
        future = self._waiting.get(ask_id) if isinstance(ask_id, str) else None
        if future is None or future.done():
            return False
        reply = {"effect": effect, "mode": mode}

        def settle() -> None:
            if not future.done():
                future.set_result(reply)

        future.get_loop().call_soon_threadsafe(settle)
        return True


GATE = Gate()
