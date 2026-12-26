"""Written from docs/cleanroom/agent-parts.md (clean-room, 24 Dec 2026).

Where every brain module gets its Claude Agent SDK names.

Importing this module first scrubs the engine's own environment so that nothing the user set up for
their personal Claude Code (another endpoint, a key, a cloud route) can leak into Jarvis's brain
process. All the brain needs is passed on explicitly through `AgentConfig.env`. The bundled CLI is
used, so the SDK's version probe is switched off as well.
"""

from __future__ import annotations

import importlib
import os

_FOREIGN_PREFIXES = ("ANTHROPIC_", "CLAUDE_", "CLAUDECODE")


def _scrub_environment() -> None:
    doomed = [key for key in os.environ if key.startswith(_FOREIGN_PREFIXES)]
    for key in doomed:
        del os.environ[key]
    os.environ["CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK"] = "1"


_scrub_environment()

# The SDK is loaded only now, after the scrub (it reads the environment when it starts the CLI).
_sdk = importlib.import_module("claude_agent_sdk")

# Clients, options and hooks.
ClaudeSDKClient = _sdk.ClaudeSDKClient
ClaudeAgentOptions = _sdk.ClaudeAgentOptions
HookMatcher = _sdk.HookMatcher
PermissionResultDeny = _sdk.PermissionResultDeny
PermissionResultAllow = _sdk.PermissionResultAllow
# In-process tools.
tool = _sdk.tool
create_sdk_mcp_server = _sdk.create_sdk_mcp_server
# What the client sends back.
StreamEvent = _sdk.StreamEvent
UserMessage = _sdk.UserMessage
AssistantMessage = _sdk.AssistantMessage
ToolResultBlock = _sdk.ToolResultBlock
ResultMessage = _sdk.ResultMessage
SystemMessage = _sdk.SystemMessage
TaskStartedMessage = _sdk.TaskStartedMessage
TaskUpdatedMessage = _sdk.TaskUpdatedMessage
TaskNotificationMessage = _sdk.TaskNotificationMessage
