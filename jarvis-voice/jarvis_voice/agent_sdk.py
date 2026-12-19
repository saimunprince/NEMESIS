"""The Claude Agent SDK, imported once the engine's environment is clean.

Every module of the brain (agent.py and the parts split out of it) takes SDK names from here, so the
cleanup below always runs before the SDK loads, whichever module is imported first.
"""

from __future__ import annotations

import os

# SDK ka process is engine ka mahaul (environment) wirse mein leta hai. User ki
# machine par us ke apne Claude Code ki settings ho sakti hain (kisi aur server
# ka pata, koi aur key, Bedrock/Vertex ka raasta) — wo Jarvis ke dimagh ko ghalat
# jagah bhej deti. Engine ko in mein se kisi ki zaroorat nahi; jo chahiye wo
# `AgentConfig.env` mein saaf likha jata hai.
for _name in list(os.environ):
    if _name.startswith(("ANTHROPIC_", "CLAUDE_", "CLAUDECODE")):
        os.environ.pop(_name, None)

# SDK har connect par pehle `claude -v` alag process chala kar version jaanchta
# hai — phir asli process. Hamara CLI SDK ke andar hi bundled hai (SDK pehle wohi
# chunta hai, `_find_bundled_cli`), is liye ye jaanch hamesha paas hoti hai aur
# sirf ek izafi 245 MB exe ka uthna hai: thande / antivirus wale PC par seconds.
# SDK ka apna sarkari switch; sirf engine ke apne process mein (upar wali safai ke baad).
os.environ["CLAUDE_AGENT_SDK_SKIP_VERSION_CHECK"] = "1"

from claude_agent_sdk import (  # noqa: E402
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    HookMatcher,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TaskNotificationMessage,
    TaskStartedMessage,
    TaskUpdatedMessage,
    ToolResultBlock,
    UserMessage,
    create_sdk_mcp_server,
    tool,
)
