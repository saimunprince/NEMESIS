# Jarvis Skills Developer Guide

A skill is a folder with a `SKILL.md` file: a short settings block at the top and plain-language
steps below. Jarvis gives the assistant the skill's name and description every turn; when the
assistant decides the skill fits, it opens the file and follows the steps. You do not need to
change any Jarvis code to write, test or install a skill.

Skills use the same format as Claude Code / Agent Skills, with three extra Jarvis settings:
`version`, `permissions` and `requires`.

## Quick start

```
node tools/skill-dev/index.js new my-skill --description "What it does and when." --permissions memory
#   edit my-skill/SKILL.md
node tools/skill-dev/index.js validate my-skill
node tools/skill-dev/index.js inspect  my-skill
node tools/skill-dev/index.js test     my-skill
node tools/skill-dev/index.js install  my-skill --to "<your skills folder>"
```

Working examples live in `examples/skills/`:

| Example | Permissions | Shows |
|---|---|---|
| `daily-standup-notes` | `memory` | notes, to-dos and memory, no files or shell |
| `unit-converter` | none | a skill that only talks (table in the steps) |
| `project-readme-check` | `read_files` | reading files, plus an extra file (`checklist.md`) in the folder |

## Folder layout

```
my-skill/
  SKILL.md          required
  reference.md      optional: extra files the steps can tell the assistant to read
  templates/...     optional, up to 3 folders deep (the app lists up to 50 files)
```

- The **folder name is the skill name**. It must be lowercase letters, numbers and single
  hyphens, up to 64 characters (`weekly-report`, not `Weekly Report`).
- Hidden files (starting with `.`) are ignored. The app keeps the on/off switch in `.state.json`.

## Manifest reference (`SKILL.md` front matter)

```yaml
---
name: weekly-report
description: "Writes the user's weekly report from their notes and to-dos."
when_to_use: "When the user asks for a weekly report or a summary of the week."
version: 1.0.0
permissions: [memory]
requires:
  app: 1.0.0
  platforms: [windows, macos]
---

Steps the assistant should follow...
```

The block must be valid YAML between two `---` lines. Quote any text that contains `:` or `#`.

| Key | Required | Rules |
|---|---|---|
| `name` | recommended | Should equal the folder name. Jarvis uses the folder name either way. |
| `description` | **yes** | Up to 1,024 characters. This is how the assistant decides to use the skill: say what it does and when. |
| `when_to_use` | no | Up to 500 characters (the app's editor limit). Description + when_to_use are cut at 1,536 characters in the assistant's list. |
| `version` | no | Like `1.2.0` (`1`, `1.2`, `v1.2.3-beta` are accepted). A bad value is a warning and counts as `0.0.0`. |
| `permissions` | no | A list from the vocabulary below (`[web, memory]` or `web, memory`). An unknown word stops the skill from loading. |
| `requires.app` | no | Minimum Jarvis version, like `1.2.0` or `>= 1.2.0`. Older Jarvis will not load the skill and says why. |
| `requires.platforms` | no | `windows`, `macos`, `linux` (aliases: `win`, `win32`, `mac`, `darwin`, `osx`). Other computers will not load the skill. |
| `license`, `metadata`, `author`, `tags` | no | Kept, not used by Jarvis. |

Keys that stop a skill from loading (they would step outside Jarvis's safety checks or the
user's settings): `hooks`, `model`, `effort`, `context`, `agent`, and
`disable-model-invocation: true`. Saving the skill in the app's Skills card removes them.

The steps (body) must not be empty. `SKILL.md` must be under 512 KB; the app's editor refuses
steps over 200,000 characters.

## Permissions

| Word | Meaning shown to the user | Tools it allows (examples) |
|---|---|---|
| `read_files` | read your files | `Read`, `Grep`, `Glob`, undo history list |
| `write_files` | change or create files | `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, undo |
| `shell` | run commands on this PC | `Bash`, `PowerShell`, background tasks, the app's agent tasks |
| `web` | use the internet | `WebFetch`, `WebSearch`, research, the built-in browser, app web search |
| `screen` | see your screen | screenshots, camera, computer control, the Visual Hub |
| `memory` | use what it remembers about you | memory remember / recall / forget, notes, to-dos, recent chat; file tools on the memory folder |
| `messages` | read or send messages | phone messages, WhatsApp, the app's send message |
| `none` | use no tools | nothing beyond the harmless ones (opening a skill, playing media, showing a panel, a desktop notification). Use it for skills that only talk. Next to other words it is ignored. |

Run `node tools/skill-dev/index.js inspect <folder>` for the exact list of allowed and denied
tools, or add `--tool <name>` to ask about one tool. The list mirrors the engine's own map
(`jarvis-voice/jarvis_voice/skill_perms.py`); a test keeps the two in step.

How the engine enforces them while the skill runs (from the moment the assistant opens it until
the end of that turn):

- **Declared permissions**: every tool call must fit one of them. A tool that fits none is
  refused, and the assistant is told to explain this to the user.
- **Always allowed**: tools that read no user data and change nothing: opening another skill,
  the assistant's own to-do list, tool search, showing a panel, notifications, asking the user,
  playing media.
- **Fail closed**: a tool the map does not know is refused (for example the clipboard tools).
- **Nothing declared**: the skill is **not restricted**. There is currently no way to declare
  "no tools at all"; a skill that only talks (like `unit-converter`) simply leaves
  `permissions` out. `validate` prints a note about this.
- `shell` and `write_files` are treated as risky: when a user saves a skill that newly asks for
  them, the app asks for confirmation.

Declare the least the skill needs.

## How skills load

1. The user's skills folder is `Documents\Jarvis Data\skills\custom\` (one folder per skill).
2. The app reads every folder, checks it with the rules above, and gives only usable, switched-on
   skills to the assistant. A skill with a problem is shown in the Skills card with the reason.
3. The Claude brain (both voices) sees the skills as a Claude Code plugin named `jarvis`, so a
   skill appears as `jarvis:<name>` with its description. When the assistant uses the Skill tool,
   the full `SKILL.md` is read. The Gemini voice gets the same list and reads the file with
   `load_skill`.
4. The engine receives each skill's declared permissions and enforces them as described above.

Old Jarvis skills (a loose `.md` file, a folder named `My Skill`, or the old unquoted settings
block) are moved and rewritten automatically the first time the app lists skills.

## Testing

| Command | What it does | Exit code |
|---|---|---|
| `validate <folder>` | Runs the app's own loader on the folder and adds developer checks (name vs folder, lengths, old format, unknown keys). Prints PROBLEM / WARNING / NOTE with the fix. `--json` for CI, `--strict` to fail on warnings, `--app-version` and `--platform` to check `requires` against a target. The platform is only checked when `--platform` is given. | 0 ok, 1 problems, 2 bad usage |
| `inspect <folder>` | Lists the declared permissions and which engine tools are allowed or denied. `--tool <name>`, `--json`. | 0, or 1 if the skill has problems |
| `test <folder>` | Dry run: shows the list entry the assistant sees, the steps it reads when it opens the skill, other files, and a token estimate (about 4 characters per token). Warns above about 5,000 tokens and again above 15,000. `--strict` fails on warnings. | 0 ok, 1 problems |

A CI step can be as simple as:

```
node tools/skill-dev/index.js validate path/to/my-skill --strict
```

What the dry run cannot show: whether the assistant picks the skill for a given request, and how
it follows the steps. Try it in the app: install it, then ask for it in your own words.

Tips:

- Write the description for the assistant, not for a store page: what it does and the words a
  user would say.
- Keep steps short and numbered. Voice replies should be short; say so in the steps.
- Put long reference material in separate files and tell the assistant when to read them
  (needs `read_files`).
- Say in the steps what the skill must not do. The permissions enforce it; the words keep the
  assistant from trying.

## Install and remove

`install` and `remove` never touch the real skills folder on their own. Without `--to` they only
print the command to run:

```
node tools/skill-dev/index.js install my-skill --to "%USERPROFILE%\Documents\Jarvis Data\skills\custom"
node tools/skill-dev/index.js install my-skill --to "<folder>" --replace   # overwrite an older copy
node tools/skill-dev/index.js remove  my-skill --to "<folder>"
```

- `install` refuses a skill with problems (add `--force` to copy it anyway), copies everything
  except hidden files and links, and swaps the new copy in at the end.
- `remove` deletes the folder for good. The app's own Delete button uses the Recycle Bin instead.
- The app picks up changes the next time it lists skills (open Skills, or start a new session).
- If your Documents folder is redirected (OneDrive), use the folder the app's Skills card opens.

## Publishing

There is no skill store yet. To share a skill today:

- Share the folder (zip or a git repository). The receiver runs `validate`, reads `SKILL.md`
  and every other file in it, then installs it.
- Give it a `version` and bump it on each change; set `requires.app` to the oldest Jarvis you
  tested with.
- Declare only the permissions it needs and say in the description why it needs them.
- Never put keys, passwords or personal data in a skill folder.

Signing and verifying skills (so a user can tell who made one and that it was not changed) is
future work. Until then, treat a skill from someone else like a script from someone else: read
it before installing.
