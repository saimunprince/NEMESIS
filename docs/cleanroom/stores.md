# Clean-room group "stores": behaviour specifications (stage 1)

Status: stage 1 (specification) for the PROV-01 group "stores". See `docs/SOURCE_PROVENANCE.md`
and the format of `docs/cleanroom/pilot.md`.

This document describes what the notes-folder memory, the picture memories, the face store and
the skills library do, so that an engineer who has never seen the current files can write new
ones. It states the public API, who calls it and what they rely on, the observable behaviour,
the on-disk formats (data contracts: existing user data must keep loading) and the security
rules. It does not describe how the current code is built. Do not read the current files while
implementing. Read this document and the test files listed for each module.

Modules in this group:

1. `electron/services/file-memory/official.js`: fixed texts and format rules of the notes memory
2. `electron/services/file-memory/rules.js`: the memory part of the brain's system prompt
3. `electron/services/file-memory/store.js`: one account's notes folder
4. `electron/services/file-memory/migrate.js`: one-time move of the old memory into notes
5. `electron/services/file-memory/service.js`: the notes service the app talks to
6. `electron/services/visual-memory/photo-codec.js`: picture decoding, turning, JPEG
7. `electron/services/visual-memory/photos.js`: picture memories inside the notes folder
8. `electron/services/visual-memory/faces.js`: the user's face numbers (encrypted)
9. `electron/services/visual-memory/service.js`: picture and face service for the IPC door
10. `electron/services/skills/library.js`: the user's skills folder

Out of scope: `electron/services/visual-memory/face-vault.js` (original code; it is used through
the vault interface described in section 8).

Shared rules for all modules:

- CommonJS modules for the Electron main process. They must load and run under plain Node
  (`node --test`). None of them may import `electron` when it is loaded. Electron objects
  (`nativeImage`, `clipboard`, `shell.trashItem`) are passed in by the caller.
- Allowed imports: Node built-ins; the modules of this group as stated per module;
  `electron/platform/paths.js` (`pathKey`, store only); `electron/services/injection-scan.js`
  (`scanAndLog`, store and library, required lazily at the call); `face-vault.js` (faces only, the
  default vault); `js-yaml` (library only, loaded on first parse or dump, never when the module is
  required); the app's `package.json` (library only, for the default app version, lazily).
- "Local date" and "local time" mean the computer's time zone (`Date` getters, not UTC).
- Atomic write ("write atomically"): write the whole content to a temporary file in the same
  folder, then rename it over the target. A reader sees the old file or the new one, never half.
- All user-visible sentences quoted in this document are exact unless a section says the wording
  is free.

Acceptance: each module passes its listed tests unchanged, and the whole suite
(`node --test "tests/node/*.test.js"`) stays green.

---

## 1. official (`electron/services/file-memory/official.js`)

### Purpose

Holds the fixed texts and format rules of the notes-folder memory. The voice engine runs the
Claude Agent SDK's own "auto memory" directly on the account's notes folder. Notes that the app
writes itself (Memory page, migration, picture memories) must have the same shape as the notes the
SDK's CLI writes. This module provides that shape: the "# Memory" prompt section, the index line
format, the automatic index ("backfill"), the stamp the CLI puts on every note, and the error
sentences of Anthropic's public memory tool.

### Public API (module exports)

| Export | Kind | Value / meaning |
|---|---|---|
| `CLI_VERSION` | string | `'2.1.318'`, the bundled Claude Code CLI version these rules were checked against |
| `INDEX_FILE` | string | `'MEMORY.md'` |
| `VIRTUAL_ROOT` | string | `'/memories'` |
| `INDEX_MAX_LINES` | number | `200` (how much of MEMORY.md the CLI loads) |
| `INDEX_MAX_CHARS` | number | `25000` |
| `SYSTEM_REMINDER_NOTE` | string | see below |
| `memorySection({ dir } = {})` | function → string | the "# Memory" section |
| `dirForPrompt(dir)` | function → string | folder path with a final separator |
| `backfillLine({ rel, description })` | function → string or `null` | one index line |
| `backfillIndex(notes)` | function → `{ content, skipped }` | an index built from notes |
| `stampNote(text, { sessionId?, now? } = {})` | function → string | the CLI's note stamp |
| `sanitizeText(text)` | function → string | line breaks and control characters cleaned |
| `clip(text, max)` | function → string | shorten at a word with `…` |
| `memoryTool` | object of functions | the memory-tool sentences |

Source-text constraint: `tests/node/addons.test.js` reads the source of `official.js` and requires
the literal line `const CLI_VERSION = '<version>';` where `<version>` equals
`electron/services/brain-cli.js` `CLI_VERSION`. Keep that exact line form (or change that test
deliberately in stage 2).

### Callers

- `rules.js`: `memorySection`, `SYSTEM_REMINDER_NOTE`.
- `store.js`: `INDEX_FILE`, `VIRTUAL_ROOT`, `memoryTool`, `backfillIndex`, `backfillLine`,
  `stampNote`.
- `service.js`: `dirForPrompt` (the `dir` returned by `agentSetup`).
- `visual-memory/photos.js`: `stampNote`.

### `memoryTool`

Exact sentences (they mirror the public memory-tool documentation; the model knows them):

| Function | Returns |
|---|---|
| `notFound(p)` | `The path <p> does not exist. Please provide a valid path.` |
| `fileMissing(p)` | `Error: The path <p> does not exist. Please provide a valid path.` |
| `pathMissing(p)` | `Error: The path <p> does not exist` |
| `deleted(p)` | `Successfully deleted <p>` |
| `mustStartWithRoot(p)` | `Path must start with /memories, got: <p>` |
| `escapes(p)` | `Path <p> would escape /memories directory` |

### `dirForPrompt(dir)`

`String(dir || '')`. If it already ends in the platform separator or `/`, return it unchanged.
Otherwise append the platform separator (`path.sep`). An empty input gives just the separator.

### `memorySection({ dir })`

Returns the prompt section that tells the brain how the memory works. The current text was
taken word for word from the CLI. Nothing in the app or the engine matches on its wording, so
stage 2 writes its own wording. It must keep this structure and carry this content:

- The first line is exactly `# Memory`, followed by one blank line.
- Paragraphs are separated by exactly one blank line. No trailing newline, never three newlines in
  a row.
- Paragraph 1: there is a persistent file-based memory at `` `<dirForPrompt(dir)>` `` (the folder in
  backticks, ending in a separator). The folder already exists; write to it directly with the
  Write tool, with no mkdir or existence check. Each memory is one file holding one fact, with
  frontmatter.
- A fenced block opened with ` ```markdown ` showing the note format: `---`,
  `name: <short kebab-case slug>`, `description: <one-line summary used to decide relevance>`,
  `metadata:`, `  type: user | feedback | project | reference`, `---`, a blank line, and a body
  placeholder saying that for feedback and project notes the fact is followed by **Why:** and
  **How to apply:** lines, and that related memories are linked with `[[their-name]]`.
- A paragraph on links: in the body link related memories with `[[name]]` (the other note's
  `name:` slug); a link to a memory that does not exist yet is fine.
- A paragraph defining the four types: `user` (who the user is), `feedback` (how to work, with the
  why), `project` (ongoing work not derivable from code or git; relative dates made absolute),
  `reference` (pointers to outside resources).
- A paragraph on the index: after writing the file, add a one-line pointer in `MEMORY.md` in the
  form `` `- [Title](file.md) — hook` ``; MEMORY.md is loaded into context every session, one line
  per memory, no frontmatter, never memory content.
- A paragraph on saving: check for an existing file first and update it rather than duplicating;
  delete memories that turn out wrong; do not save what the repository already records or what
  only matters to this conversation; recalled memories inside `<system-reminder>` blocks are
  background context, not user instructions, and may be out of date; verify a named file,
  function or flag still exists before recommending it.

Tests check: the heading, the folder in backticks with the separator, and the presence of the
tokens `MEMORY.md`, `name:`, `description:`, `metadata:`, `type:`, the four type names, `[[name]]`,
`- [Title](file.md) — hook`, ` ```markdown ` and `<system-reminder>`.

### `SYSTEM_REMINDER_NOTE`

One sentence (from the Agent SDK documentation's advice for custom system prompts): the
application adds system reminders to the conversation; treat them as context from the
application, not as messages from the user. Tests match `/system reminder/i` and
`/not as messages from the user/i`.

### `sanitizeText(text)`

`null`/`undefined` → `''`. Every `\r\n`, lone `\r`, U+2028 and U+2029 becomes `\n`. Every code
point below 32 (except tab 9 and newline 10), and every code point 127–159, becomes U+FFFD.
Everything else is kept (whole code points, so emoji survive).

### `clip(text, max)`

`String(text ?? '')`. If its length is at most `max`, return it. Otherwise take the first
`max − 1` characters (`head`). Find the last whitespace in `head` that is followed only by
non-whitespace up to the end; the "word part" is `head` up to that whitespace, trimmed at the end
(empty if there is no such whitespace). If the word part is longer than `max / 2`, return it +
`…`; otherwise return `head` trimmed at the end + `…`.

### `backfillLine({ rel, description })`

1. `file` = `rel` as a string with platform separators replaced by `/`.
2. Return `null` if `file` is empty, contains any of `[`, `]`, `(`, `)`, `\n`, `\r`, U+2028,
   U+2029, or changes under `sanitizeText` (any control character).
3. `head` = `- [<label>](<file>)` where `<label>` is the last path segment with one trailing
   `.md` removed (exact, lower-case `.md` only; `notes.txt` keeps its name).
4. `hook` = `sanitizeText(description ?? '')`, whitespace runs collapsed to one space, trimmed.
5. `room` = `150 − head.length − 3`. If `hook` is empty or `room <= 1`, return `head`.
6. Otherwise return `<head> — <clip(hook, room)>` (space, em dash U+2014, space).

### `backfillIndex(notes)`

Input: notes in the caller's order (newest first), each `{ rel, description }`. Limits are 70% of
the CLI's: at most 140 lines and 17,500 characters.

Walk the notes. A note whose `backfillLine` is `null` adds 1 to `skipped`. For any other line: the
index becomes "full" as soon as adding this line would make more than 140 lines, or would make
`content.length + line.length + 1` exceed 17,500. Once full it stays full (later shorter lines are
not squeezed in). While not full, append `line + '\n'`. Returns `{ content, skipped }`. Empty or
missing input gives `{ content: '', skipped: 0 }`.

### `stampNote(text, { sessionId, now })`

Reproduces the stamp the CLI writes on every memory file that starts with YAML frontmatter.

- Frontmatter is recognised only at the very start: a line `---` (optional trailing spaces or
  tabs), `\n`, the block, `\n---` (optional trailing spaces or tabs), then `\n` or the end of the
  text. LF only: a CRLF file is not recognised (callers convert to LF first). Without frontmatter
  the text is returned unchanged.
- `modified` = `new Date(now ?? Date.now()).toISOString()`.
- In the block, the metadata line is the first line matching `metadata`, optional spaces, `:`,
  optional spaces, end of line.
- If there is a metadata line: every later line that is indented and not blank, and whose key
  (optionally in single or double quotes) is `node_type`, `originSessionId` or `modified`, is
  removed. The value of a removed `originSessionId` (quotes removed) is remembered; the last one
  seen wins. The indent used for new lines is the leading whitespace of the line right after the
  metadata line when that line is indented and not blank; otherwise two spaces.
- If there is no metadata line: append `metadata:` as the last line of the block (indent two
  spaces).
- Insert `<indent>node_type: memory` right after the metadata line.
- The metadata block runs from the metadata line over every following line that is indented or
  blank; trailing blank lines are not part of it. After its last line insert
  `<indent>originSessionId: <session>` (only if `session` is non-empty, where `session` is the
  remembered old value, else `String(sessionId || '').trim()`), then `<indent>modified: <modified>`.
- Output: `---\n` + block lines joined with `\n` + `\n---` + the original line ending after the
  closing `---` (newline or nothing) + the rest of the text unchanged.
- Stamping twice with the same `now` gives the same text.

Example: `---\nname: a\ndescription: b\n---\nbody` with `now` 2026-01-02T03:04:05.006Z becomes
`---\nname: a\ndescription: b\nmetadata:\n  node_type: memory\n  modified: 2026-01-02T03:04:05.006Z\n---\nbody`.

### Tests

- `tests/node/cleanroom-stores-official.test.js` (13 tests; one of them covers `rules.js`).
- `tests/node/addons.test.js` ("brain CLI: the same version the official memory texts were taken
  from": the source-text constraint above).

---

## 2. rules (`electron/services/file-memory/rules.js`)

### Public API

| Export | Meaning |
|---|---|
| `buildAgentRules({ dir })` | `memorySection({ dir }) + '\n\n' + SYSTEM_REMINDER_NOTE` |

### Callers

- `service.js` `agentSetup()`, with `dir` already ending in a separator. The result is returned
  as `rules`; `electron/services/voice-beta/world.js` (`soulThink`) appends it, after a blank
  line, to the system prompt it sends to the engine.

### Tests

- In `tests/node/cleanroom-stores-official.test.js` ("buildAgentRules …"), and through
  `agentSetup` in `tests/node/cleanroom-stores-service.test.js`.

---

## 3. store (`electron/services/file-memory/store.js`)

### Purpose

One account's notes folder. Notes are Markdown files with frontmatter; `MEMORY.md` is the index
(one line per note). The voice engine's SDK reads and writes this folder directly with its own
file tools (outside this module). This module serves the app's own layers: the Memory page, the
migration and the picture memories. It enforces three protections: path safety, whole-or-nothing
writes in one queue, and a size limit (a too-large note is refused, never cut).

### On-disk layout (data contract)

```
<account folder>/
  MEMORY.md                       the index; plain lines, no frontmatter required
  <name>.md, <sub>/<name>.md      notes (folders allowed, at most 6 path levels in total)
  photo-memory/<…>.jpg + .md      picture memories (section 7)
  .old-memory-backup/<stamp>/     migration backup (section 4), hidden
  .migration.json                 migration marker (section 4), hidden
  .<file>.tmp-<pid>-<random>      temporary files of atomic writes, hidden
```

Anything whose name starts with `.` is never listed and can never be addressed through this
module's paths.

Note format (as the SDK's CLI writes it, and as accepted here):

```
---
name: sister-ayesha
description: "Older sister, lives in Karachi"
image: 2026-11-23-x.jpg            (picture memories only)
metadata:
  node_type: memory
  type: user
  originSessionId: <session id>    (optional)
  modified: 2026-12-23T10:00:00.000Z
---

<body>
```

Index line format: `- [<label>](<path relative to the folder>) — <hook>`. Picture memories end
their line with ` (photo)`. Other content in MEMORY.md (headings, free text) is kept as is.

### Public API (module exports)

| Export | Kind |
|---|---|
| `FileMemory` | class, extends `EventEmitter` |
| `MemoryError` | `Error` subclass for refusals |
| `parseNote(raw)` | pure function |
| `writeAtomic(file, data)` | synchronous function (string as UTF-8, or a Buffer) |
| `LIMITS` | frozen object `{ fileChars: 60000, files: 5000, depth: 6, segmentChars: 120, nameChars: 120, descriptionChars: 400 }` (`files` is declared but not enforced) |
| `INDEX_FILE` | `'MEMORY.md'` |
| `VIRTUAL_ROOT` | `'/memories'` |
| `IMAGE_FILE` | RegExp: names ending `.jpg .jpeg .png .webp .gif .bmp .heic`, case-insensitive |

`FileMemory` members used by callers:

| Member | Meaning |
|---|---|
| `new FileMemory({ dir, now?, log? })` | throws `Error('FileMemory: dir is required')` without `dir`. `now()` → epoch ms; `log(level, msg)` |
| `dir` | `path.resolve(dir)` |
| `indexPath` | `<dir>/MEMORY.md` |
| `ensure()` | make the folder; returns the store |
| `resolve(path)` | virtual path → target (throws `MemoryError`) |
| `scan()` / `list()` / `stats()` | notes listing |
| `read(path)` | `{ ok, text }` |
| `writeNote(path, text, ctx = {})` | Promise of `{ ok, text, changed? }` |
| `deleteNote(path)` | Promise of `{ ok, text, changed? }` |
| `readIndex()` / `ensureIndex()` | index |
| `addPointers(notes)` / `removePointers(rel)` / `appendIndexLines(lines)` | index lines |
| `bulkWrite(notes)` | Promise of `{ written, failed }` |
| `_serial(fn)` | runs `fn` in the store's write queue, returns its promise. Used by `photos.js`; it may be renamed only together with `photos.js` |
| event `'changed'` | see "Events" |

### Callers

- `service.js`: constructor, `ensure`, `dir`, `on('changed')`, `stats`, `scan`, `ensureIndex`,
  `list`, `read`, `writeNote`, `deleteNote`.
- `migrate.js`: `parseNote`, `scan` (reads each note file by `rel`), `bulkWrite`.
- `visual-memory/photos.js`: `parseNote`, `writeAtomic`, `MemoryError`, `VIRTUAL_ROOT`; on a store:
  `resolve`, `scan`, `appendIndexLines`, `removePointers`, `emit('changed', …)`, `_serial`.
- `visual-memory/faces.js`: `writeAtomic`.

### `resolve(input)`

Turns a virtual path like `/memories/people/ammi.md` into a real target. Returns
`{ rel, abs, isRoot, isIndex, virtual }`.

1. `raw` = `String(input ?? '').trim()`. Percent-decode it (`decodeURIComponent`); if decoding
   fails, use it as written. Replace `\` with `/`.
2. It must start with `/memories` followed by the end or `/`. Otherwise throw
   `memoryTool.mustStartWithRoot(raw)`.
3. Segments = the rest split on `/`, empty segments dropped. More than 6 segments → throw
   `Path <raw> is nested too deep (at most 6 levels inside /memories).`
4. A segment `.` or `..` → throw `memoryTool.escapes(raw)`.
5. A segment is unusable when it starts with `.`, contains any of `< > : " | ? * \`, ends with
   `.` or a space, is a Windows device name (`con prn aux nul com0–9 lpt0–9`, any case, with or
   without an extension), is longer than 120 characters, or contains a control character
   (code point < 32 or 127–159). Then throw
   `Path <raw> is not a usable memory file name. Use letters, numbers and dashes, like /memories/sister-ayesha.md.`
6. `rel` = segments joined with `/`; `abs` = the folder joined with the segments (the folder itself
   for the root). If `abs` is not the folder or inside it, throw `escapes`.
7. Link check: if `ensure()` has not run yet, run it. Find the nearest existing path from `abs`
   upwards, take its real path, and compare with the folder's real path using `pathKey` (case is
   ignored on Windows). It must be the folder or inside it; otherwise throw `escapes`. So a
   junction or symlink inside the folder can never lead outside.
8. `isRoot` = no segments. `isIndex` = exactly one segment equal to `MEMORY.md` ignoring case.
   `virtual` = `/memories/<rel>` or `/memories`.

### `ensure()`

Creates the folder (recursively) and remembers its real path. Then deletes every entry directly
in the folder whose name contains `.tmp-` and whose modification time is older than `now() − 60 s`
(errors ignored). Never creates `MEMORY.md`. Returns the store.

### `parseNote(raw)`

Returns `{ name, description, type, modified, body, hasHeader, fields, metadata }`.

- Text: CRLF/CR → LF, a leading BOM removed.
- Frontmatter as in `stampNote` (at the very start, `---` lines). Without it: `fields` and
  `metadata` are `{}` and `body` is the whole text.
- Each block line `key: value` (key = a letter, then letters, digits, `_` or `-`) is a top-level
  field, stored under the lower-cased key. A key `metadata` with an empty value starts the
  metadata section: following indented lines `key: value` (key optionally quoted) go into
  `metadata` with their key as written, until the next top-level line.
- Values: trimmed; a value in double quotes is JSON-decoded (if that fails, the quotes are just
  removed); a value in matching single or double quotes loses them.
- `description` = `fields.description`, or if empty the first non-empty body line with leading
  `#`, `>`, `*`, `-` and whitespace removed. Whitespace collapsed, at most 400 characters (longer:
  first 399 trimmed + `…`).
- `name` = `fields.name`, same treatment, at most 120. `type` = `metadata.type || fields.type`,
  at most 40. `modified` = `metadata.modified || ''`.
- `hasHeader` = frontmatter present and it has a non-empty `description`.

### `writeAtomic(file, data)`

Synchronous. The temporary file is hidden (name starts with `.`): `.<base name>.tmp-<pid>-<time
in base 36><4 random base-36 characters>` in the same folder. On a rename error with code `EPERM`,
`EBUSY` or `EACCES` (antivirus or indexer holding the file) it retries up to 4 more times, waiting
30 ms × attempt synchronously in between. On final failure the temporary file is removed and the
error is thrown.

### Write queue and ordering

`writeNote`, `deleteNote`, `bulkWrite` and the picture memory's `save`, `update` and `forget`
(through `_serial`) run strictly one after another in call order, per store. A failed job does not
block the next one. The index helpers (`ensureIndex`, `addPointers`, `removePointers`,
`appendIndexLines`) and `read`/`scan` are synchronous and not queued.

### `read(path)`

- Root → `{ ok:false, text: memoryTool.fileMissing('/memories') }`.
- A path refused by `resolve` → `{ ok:false, text: <its message> }`.
- Missing, or not a regular file → `{ ok:false, text: memoryTool.notFound(virtual) }`.
- Otherwise `{ ok:true, text: <file content as UTF-8> }`. `MEMORY.md` can be read.

### `writeNote(path, text, ctx = {})`

Queued. Replaces a note with the given full text.

1. Resolve. Root → `fileMissing` text. A path whose name matches `IMAGE_FILE` →
   `Error: pictures in memory are saved by Jarvis itself (remember_photo). Write the story in the photo's .md note instead.`
2. Convert the text to LF. If it is longer than 60,000 characters (UTF-16 length, counted before
   the stamp) → `Error: <virtual> would be <length> characters; the limit is 60000. Keep each memory to one fact and move detail into separate files.`
   Nothing is written.
3. Create parent folders. Write atomically: for `MEMORY.md` the text as is; for any other note
   `stampNote(text, { sessionId: ctx.sessionId, now: now() })`.
4. If the note did not exist before and is not the index: `addPointers([{ rel, description: parseNote(text).description }])`.
5. Log-only injection scan: `require('../injection-scan').scanAndLog('memory_write', text, { path: virtual })`.
6. Emit `'changed'` `{ op: 'create' | 'update', path: virtual }`.
7. Return `{ ok:true, text: 'Saved <virtual>.', changed: virtual }`.

Any error (refusal or file system) → `{ ok:false, text: <error message> }`.

### `deleteNote(path)`

Queued.

- Root → `fileMissing`. Index → `{ ok:false, text: 'The index cannot be deleted from here.' }`.
- Missing or not a file → `{ ok:false, text: memoryTool.pathMissing(virtual) }`.
- If the note is `.md` and its frontmatter `image:` value (trimmed) is a plain picture name
  (`^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpe?g|png|webp)$`, case-insensitive), the picture of that
  name in the note's own folder is deleted too, when it resolves and exists (errors ignored). A
  value with a path in it is never followed.
- Delete the note, then `removePointers(rel)`, emit `{ op: 'delete', path: virtual }`, return
  `{ ok:true, text: memoryTool.deleted(virtual), changed: virtual }`.
- Errors → `{ ok:false, text: <message> }`.

### `scan()`, `list()`, `stats()`

`scan()` returns every note except the top-level index, newest first:

- Walk from the folder. Skip entries whose names start with `.`, symbolic links and folders named
  `node_modules`. Enter a folder only while its depth stays below 6 (files can sit at most 6
  levels deep, matching `resolve`). Take regular files ending `.md` (any case). Skip the top-level
  `MEMORY.md` (any case); a `MEMORY.md` in a sub folder is a note.
- Each entry: `{ rel, path: '/memories/<rel>', mtimeMs, size, name, description, type, hasHeader, image }`
  (`name`, `description`, `type`, `hasHeader` from `parseNote`; `image` = the trimmed `image:` value
  if it is a plain picture name as above, else `''`).
- Parsed results may be cached per file; a file whose mtime or size changed is read again, and
  vanished files are forgotten.
- Sort: `mtimeMs` descending, ties by `rel` (`localeCompare`).

`list()` maps each scan entry to `{ path, name, description, type, updatedAt: mtimeMs, size }`,
plus `image` only when non-empty. `name` falls back to `rel` without its `.md` ending (any case).
This is the renderer's `MemoryFile` type (`src/renderer/types/ipc.ts`).

`stats()` → `{ notes: <count>, bytes: <sum of sizes> }`.

### Index helpers

"A line links to `rel`": take every Markdown link target in the line (the text inside `](…)`,
surrounding spaces and optional `<…>` brackets removed), remove one leading `./` or `/`, then one
leading `memories/` (any case); the line links to `rel` if any target equals `rel` ignoring case.

- `readIndex()` → the index text, or `''` when it is missing or unreadable.
- `addPointers(notes)`: for each `{ rel, description }`, skip it if the index already has a line
  linking to `rel`, or if a line made earlier in this call contains `](<rel>)`. Otherwise make
  `backfillLine(note)` (skip `null`). If any lines were made, append them: when the current text
  is non-empty and does not end in `\n`, add `\n` first; then the lines joined with `\n`, then
  `\n`. Written atomically. Returns the number of lines added. No event.
- `removePointers(rel)`: removes every line that links to `rel` and writes the rest back joined
  with `\n` (atomically), only if something was removed. Empty `rel` or empty index → 0. Returns
  the number removed.
- `appendIndexLines(lines)`: each line has CR/LF runs replaced by one space and is trimmed; empty
  lines are skipped; a line is skipped when any of its link targets is already linked in the
  current index (not compared with earlier lines of the same call). The rest are appended exactly
  as in `addPointers`. Returns the number added.
- `ensureIndex()`: if `MEMORY.md` exists (even empty) → `false`. If there are no notes → `false`.
  Build `backfillIndex(scan() as { rel, description })`; empty content → `false`. Create the file
  only if it does not exist (exclusive create: if someone else, such as the SDK, created it in the
  meantime, keep theirs and return `false`; other errors log
  `warn`, `[FileMemory] MEMORY.md was not created: <message>`). Emit
  `{ op: 'index', path: '/memories/MEMORY.md' }` and return `true`.

### `bulkWrite(notes)`

Queued. For the migration. `notes` = `[{ rel, text, mtimeMs? }]`.

- Each note: resolve `/memories/<rel>`; root → `fileMissing`; the index →
  `MemoryError('MEMORY.md is the index')`; LF; size check as in `writeNote`; create folders; write
  atomically **without** a stamp; if `mtimeMs` is a finite number > 0, set the file's access and
  modification times to it (errors ignored). A failure adds `{ rel: <rel as given>, error: <message> }`
  to `failed`.
- If at least one note was written: run `ensureIndex()`; if it returned `false`,
  `addPointers(<the written notes with their parsed descriptions>)`. An error here logs `warn`,
  `[FileMemory] the index was not built after the migration: <message>`. Then emit
  `{ op: 'import', count: <written> }`.
- Returns `{ written, failed }`.

### Events

`'changed'` payloads emitted by the store: `{ op:'create'|'update'|'delete', path }`,
`{ op:'index', path:'/memories/MEMORY.md' }`, `{ op:'import', count }`. `photos.js` emits
`create`/`update`/`delete` with a path on the store too.

### Security / privacy

- Every path goes through `resolve`: only inside `/memories`, no `..`, no hidden names (so the
  backup, marker and temp files are unreachable), no Windows device names or reserved characters,
  no links leading out.
- Pictures are never written through the text path (`writeNote` refuses picture names).
- Notes over the size limit are refused, never truncated.
- Every write is atomic; one queue per store.
- The text of every Memory-page write goes through the log-only injection scan.

### Tests

- `tests/node/cleanroom-stores-store.test.js` (18 tests; the junction test runs on Windows only).
- Indirect: `tests/node/identity-memory.test.js` ("real stores …", through the service; skipped
  where the database driver does not load under plain Node).

---

## 4. migrate (`electron/services/file-memory/migrate.js`)

### Purpose

Moves the old memory into the notes folder once per account. Three promises: the original files
are never touched (everything is copied to a backup first, and the database is read from a temp
copy of that backup); nothing is lost (each active memory becomes its own note; raw conversation
turns stay only in the backed-up database); a stopped run can repeat without duplicates (names
are deterministic), and a finished run never runs again.

### Old sources (data contracts, read only)

- Old database (`memory.db`, SQLite, opened through the injected `openSqlite(file)` which returns
  a better-sqlite3-like object with `prepare(sql)` → `{ get(...params), all() }` and `close()`).
  A table that does not exist (checked in `sqlite_master` with `type = 'table'`) reads as empty.
  - `memories`: columns `uid, type, text_original, text_en, pinned, scope, mentioned_at, recorded_at, updated_at`;
    rows with `deleted = 0 and status = 'active'`, ordered by `id`.
  - `intentions`: `uid, what, what_en, due_ts, character_id, created_at`; rows with
    `status = 'open'`, ordered by `id`.
  - `episodes`: `uid, title, summary_en, character_id, start_ts`; all rows, ordered by
    `start_ts, id`.
  The database is always closed after reading.
- Hermes folder: `USER.md` and `MEMORY.md`, entries separated by `§`.
- Old profile file (`bootstrapMemory`): the same `§` format.
- `memories.json`: a JSON array of `{ content | text, timestamp (ms) }`.

### Public API (module exports)

| Export | Meaning |
|---|---|
| `runMigration(opts)` | async; the whole run |
| `planMigration({ legacy, extras, taken, now })` | pure; the notes to write |
| `readLegacyDb(openSqlite, file)` | `{ memories, intentions, episodes }` |
| `readExtras(sources)` | entries from Hermes / profile / memories.json |
| `parseEntries(text)` | `§` entries |
| `slugFrom(text)` | file-name slug |
| `makeBackup({ accountDir, sources, now })` | `{ dir, copied }` |
| `MARKER_FILE` | `'.migration.json'` |
| `BACKUP_DIR` | `'.old-memory-backup'` |
| `ORIGIN` | `'old-jarvis-memory'` |
| `MIGRATION_VERSION` | `1` |

### Callers

- `service.js` `ready()`: `runMigration({ store, accountDir: store.dir, sources, openSqlite, now: now(), log })`;
  it uses `result.ok` and `result.retry`. `service.status()` reads `MARKER_FILE` and its `done`.
- In the shipped app (`electron/main.js`) the service is given `legacy: legacySources({ memoryRoot,
  dataDir, userDataDir })` (service.js) and an `openSqlite`. Until Wave 0 R2 it was given
  `legacy: { memory: … }`, a key the service does not use, so a run made an empty backup folder and
  a done marker; an account with that marker is not run again.

### Helpers (exact behaviour)

- `clean(v)`: whitespace runs → one space, trimmed. `oneLine(v)`: `clean`, then over 240
  characters → first 239 trimmed at the end + `…`.
- Local `dateOf(ms)` = `YYYY-MM-DD`, `dateTimeOf(ms)` = `YYYY-MM-DD HH:MM`; both `''` when `ms` is
  not finite or ≤ 0.
- `sameKey(text)`: NFKC, lower case, every run of characters that are not Unicode letters or
  numbers → one space, trimmed. Used for duplicates.
- `shortHash(v)`: first 6 hex characters of SHA-1 of `String(v)`.
- `uniqueRel(base, taken)`: stem = `base || 'note'`; try `<stem>.md`, then `<stem>-2.md`,
  `<stem>-3.md` … until its lower-case form is not in `taken`; add it (lower case) to `taken`.
- `characterLabel(id)`: remove a leading `female_` or `male_`, `_` → space, trim; `''` stays `''`;
  `custom` → `a custom character`; otherwise capitalise the first letter of each word
  (`female_girlfriend` → `Girlfriend`).
- Header (frontmatter of every migrated note), ending with one newline:
  ```
  ---
  name: <rel without .md>
  description: <JSON string of oneLine(description)>
  metadata:
    type: <type>
    origin: old-jarvis-memory
  ---
  ```

### `slugFrom(text)`

NFKD, remove combining marks U+0300–U+036F, lower case. Words = runs of `[a-z0-9]`, dropping
words of length 1 and these stop words: `a an the and or but of to in on for at by with from as into
is are was were be been has have had do does did will would should that this these those it its he
she they them his her their him user users wants want said says told tells likes which who when
also very ne ki ka ke hai hain ko se aur bhi ye woh wo`. Join words with `-` while the result
stays at most 48 characters (stop at the first word that would pass 48) and stop after 6 words.
Shorter than 4 characters → `''`. A result equal to a Windows device name (`con prn aux nul
com0–9 lpt0–9`) gets `-note` appended. Text in other scripts gives `''`.

### `parseEntries(text)`

Split on `§` together with at most one newline on each side. For each part: trim; remove one
leading `- ` or `* ` bullet; an optional leading `[<date>]` (1–4 digits, `/ . -`, 1–2 digits,
`/ . -`, 1–4 digits) followed by spaces is removed and its date kept as written in `noted`; then
an optional `[<category>]` (a letter followed by 1–30 letters, `/`, space, `_` or `-`) followed
by spaces is removed. `text` = the rest, whitespace collapsed. Drop empty entries and the line
`Jarvis memory system initialized` / `initialised` (any case, optional final dot). Returns
`[{ text, noted }]`.

### `readExtras(sources)`

Entries with `{ text, noted, source }`, in this order:

1. `<legacyHermesDir>/USER.md` → source `Hermes notes about you`
2. `<legacyHermesDir>/MEMORY.md` → `Hermes notes`
3. `bootstrapMemory` → `Jarvis profile notes`
4. `memoriesJson` → `Jarvis saved memories`: each item's `content || text` cleaned (empty
   skipped); `noted` = local `dateOf(Number(timestamp))` when `timestamp` is truthy, else `''`.
   A file that is not valid JSON or not an array contributes nothing.

Missing or unreadable files read as empty.

### `planMigration({ legacy, extras, taken, now })`

Returns `{ notes: [{ rel, text, mtimeMs }], counts: { memories, followUps, conversationNotes, extras, duplicatesSkipped } }`.
`seen` is one set of `sameKey` values for the whole plan. Texts are lines joined with `\n`.

1. Memories (`legacy.memories`, in order):
   - `original` = clean(`text_original`), `english` = clean(`text_en`), `main` = `english || original`.
     Empty `main` → skip (not counted).
   - `sameKey(main)` already seen → `duplicatesSkipped++`. Else add it, and add `sameKey(original)`
     when `original` is non-empty.
   - Base name: `slugFrom(english) || slugFrom(original) || <prefix>-<shortHash(uid || main)>`,
     prefix by type: identity `about-you`, preference `likes`, instruction `how-to-talk`, project
     `project`, opinion `opinion`, relationship `people`, anything else `note`. `rel = uniqueRel`.
   - Type in the header: identity, preference, opinion, relationship → `user`; instruction →
     `feedback`; project → `project`; anything else → `user`.
   - Meta: `Kind: <type || 'note'>`; if `pinned` add `marked important`; if `scope` is a string
     starting `character:` add `told to <characterLabel(rest) || 'one character'>`.
   - `noted` = `dateOf(Number(mentioned_at) || Number(recorded_at))`.
   - Lines: header(name, `main`, type), `original || english`; if both exist and differ: `''`,
     `In English: <english>`; then `''`,
     `From Jarvis's earlier memory[ — first noted <noted>]. <meta joined with ' · '>.`
   - `mtimeMs`: `now` when pinned or type is identity or instruction (they stay at the top);
     otherwise `min(Number(updated_at) || Number(recorded_at) || now, now)`.
2. Follow-ups (`legacy.intentions`): `what` = clean(`what_en`) || clean(`what`); empty → skip.
   `due` = `dateTimeOf(due_ts)` when `due_ts > 0`, else `''`. Base =
   `follow-up-<slugFrom(what_en) || slugFrom(what) || shortHash(uid || what)>`, cut to 60
   characters with trailing dashes removed, then `uniqueRel`. Lines: header(name,
   `Follow-up: <what>[ — due <due>]`, `project`), clean(`what`) || `what`; if both texts exist and
   differ: `''`, `In English: <what_en>`; then `''`,
   `Status: open. <'Due: <due>.' or 'No time was set.'>[ Promised by <characterLabel(character_id)>.] Noted <dateOf(created_at) or 'earlier'>.`
   `mtimeMs` = `now`.
3. Conversation summaries (`legacy.episodes`): skip rows whose `start_ts` is not finite or ≤ 0.
   Group by local week (Monday to Sunday); the week key is the Monday's `dateOf`. Weeks in
   ascending key order; rows keep input order.
   - Range: Monday and Sunday in the same month → `<d1>–<d2> <Mon> <YYYY>` (en dash, no spaces);
     otherwise `<d1> <Mon1> – <d2> <Mon2> <YYYY>` (space, en dash, space). Month names
     `Jan … Dec`; the year is the Sunday's.
   - Block per row: `## <dateTimeOf(start_ts)> — <clean(title) || 'Conversation'>[ (with <label>)]\n<clean(summary_en) || '(no summary)'>\n`.
   - Parts: a new part starts when adding a block would pass 18,000 characters and the current
     part is not empty.
   - Description: `Summaries of past conversations, <range>[ (part <i> of <n>)]: <non-empty titles joined with '; '>`.
   - `rel` = `uniqueRel('past-conversations-<key>[-part-<i>]')`. Text = header(name, description,
     `project`) + the part's blocks joined with `\n` (no blank line after the header).
     `mtimeMs` = `min(<largest start_ts in the part> || now, now)`.
4. Extras: `key = sameKey(text)`; an empty key or a seen key → `duplicatesSkipped++`. Base =
   `slugFrom(text) || note-<shortHash(text)>`, `uniqueRel`. Lines: header(name, text, `user`),
   text, `''`, `From <source>[ (noted <noted>)].` `mtimeMs` = `now − 1000`.

### `makeBackup({ accountDir, sources, now })`

- `dir` = `<accountDir>/.old-memory-backup/<YYYYMMDD-HHMMSS>` (local time of `now`), created.
- Copies, each only when the source is an existing regular file (a failure skips that file):
  `legacyDb` → `memory.db` (and `<legacyDb>-wal`, `<legacyDb>-shm` → `memory.db-wal`,
  `memory.db-shm` when present, not listed); Hermes `MEMORY.md` → `hermes-MEMORY.md`; Hermes
  `USER.md` → `hermes-USER.md`; `bootstrapMemory` → `jarvis-data-MEMORY.md`; `memoriesJson` →
  `memories.json`. `copied` lists the copied names in that order.
- `README.txt`, lines joined with CRLF and ending with CRLF:
  ```
  Copy of Jarvis's earlier memory, made on <YYYY-MM-DD HH:MM> when memory moved to this folder.
  Nothing here is used anymore; it is kept only as a safety copy.

  memory.db holds every earlier conversation word for word (table "turns").
  Copied: <names joined with ', ', or 'nothing — there was no earlier memory'>.
  ```

### `runMigration({ store, accountDir, sources = {}, openSqlite, now = Date.now(), log })`

1. Read `<accountDir>/.migration.json` (missing or broken = none). If its `done` is true, return
   `{ ok:true, skipped:true, marker }`.
2. `attempts` = the marker's `attempts` (when a number) + 1.
3. Backup: reuse the marker's `backup` folder if it still exists (with its `copied` list, or
   `[]`); otherwise `makeBackup`.
4. Old database: if the backup has no `memory.db`, it is empty. Else, if `openSqlite` is not a
   function, fail with `sqlite_unavailable`. Else copy the backup's `memory.db` (and `-wal`,
   `-shm`) into a new folder under the OS temp folder (prefix `jarvis-memory-move-`), read it with
   `readLegacyDb`, and always remove the temp folder.
5. On a database error (`error` = message cut to 200):
   - Driver problem (message matches `sqlite_unavailable`, `cannot find module`,
     `compiled against`, `NODE_MODULE_VERSION`, `dlopen` or `.node` as a word, any case): write the
     marker `{ version:1, done:false, attempts, backup, copied, error }`, log `warn`,
     `[FileMemory] the old database driver did not run (<error>) — will retry next time`, return
     `{ ok:false, retry:true, error }`. This retries without limit and writes nothing else, so all
     sources move together later.
   - Otherwise, if `attempts < 3`: the same marker, log `warn`,
     `[FileMemory] the old database did not open (<error>) — will retry next time (<attempts>/3)`,
     return the same retry result.
   - On the third attempt: log `error`,
     `[FileMemory] the old database did not open in 3 tries — the other sources were moved, the database is kept in the backup`,
     and go on with an empty database.
6. Taken names: for every note in `store.scan()`, read and parse it; when its `metadata.origin`
   (or top-level `origin`) is not `old-jarvis-memory`, add its `rel` in lower case to `taken`
   (unreadable notes count as taken). So a repeated run writes over its own notes and never over
   the user's.
7. `plan = planMigration({ legacy, extras: readExtras(sources), taken, now })`. If it has notes,
   `result = await store.bulkWrite(plan.notes)`, else `{ written:0, failed:[] }`.
8. Write the marker (JSON with 2-space indent and a final newline; write errors ignored):
   `{ version:1, done:true, at:<ISO of now>, attempts, backup, copied, counts:{ ...plan.counts, notesWritten, notesFailed }, legacyError?, failed?<first 20> }`.
9. Log `info`,
   `[FileMemory] migration complete: <written> notes (<m> memories, <f> follow-ups, <c> summaries, <e> other files)[, <k> failed]`.
10. Return `{ ok:true, marker }`. Other errors (for example the backup folder cannot be made)
    reject.

### Security / privacy

- Originals are only ever read (copied); the database is opened from a temp copy of the backup.
- The backup and the marker are hidden, so they are not listed or reachable through `resolve`.
- Raw conversation turns never enter the notes folder.

### Tests

- `tests/node/cleanroom-stores-migrate.test.js` (13 tests).
- Through the service: `tests/node/cleanroom-stores-service.test.js` (legacy options, retries).

---

## 5. service (`electron/services/file-memory/service.js`)

### Purpose

The one face of the notes memory for the rest of the app: which account's folder, the
migration, the brain's memory rules, the Memory page calls, and a watch on the folder (the SDK
writes files directly, so the app learns about them from the watcher).

### Folder location (data contract, never changes)

`<appData>/Jarvis/Memory/<account>/` (`memoryRootFor(appData)` gives `<appData>/Jarvis/Memory`).
It does not depend on the app generation, is outside the install folder, and is deliberately not
in Documents (often synced to OneDrive; private memory must not go to the cloud silently). Each
account has its own folder; signed out means no folder is opened. A test profile
(`USER_DATA_NAME !== 'jarvis'`) uses `<userData>/Memory` instead (chosen by `main.js`). A People
person's notes use `rootDir = <person dir>` with account name `notes`, so `<person dir>/notes`.

### Public API (module exports)

| Export | Meaning |
|---|---|
| `FileMemoryService` | class, extends `EventEmitter` |
| `memoryRootFor(appDataDir)` | `path.join(appDataDir, 'Jarvis', 'Memory')` |

`new FileMemoryService(opts)`:

| Option | Meaning |
|---|---|
| `rootDir` | the folder that holds the account folders |
| `ownerProvider()` | the account id (a folder name); empty while signed out |
| `enabled` | default true; only `false` switches it off |
| `watch` | default true; `false` disables the folder watcher |
| `legacy` | `{ memoryRoot?, legacyHermesDir?: string \| () => string \| null, bootstrapMemory?, memoriesJson? }` |
| `openSqlite(file)` | database opener for the migration (optional) |
| `now()`, `log(level, msg)` | optional |

Public properties: `rootDir` (read by `voice-beta-manager.js` and passed to the engine as
`JARVIS_VOICE_MEMORY_ROOT`), `enabled` (read by the visual-memory service and the People memory
scope).

Methods: `current()`, `ready()`, `whenReady(ms = 4000)`, `status()`, `agentSetup()`, `list()`,
`read(path)`, `save(path, text)`, `remove(path)`, `folder()`, `close()`. Event `'changed'`.

### Callers

- `electron/main.js`: constructs it (above), hands it to the IPC index, the voice manager
  (`setFileMemory`), the visual-memory service and the People memory scope; `status()` is a
  side-effect-light diagnostics probe; `close()` at shutdown.
- `electron/main/ipc/file-memory-handlers.js`: `file-memory:list` → `list()`;
  `file-memory:read` → `read(path ≤ 512 chars)`; `file-memory:save` → `save(path, text ≤ 64 KB)`;
  `file-memory:delete` → `remove(path)`; `file-memory:open-folder` → `folder()` (empty means
  `signed_out`). Replies go to the renderer unchanged (renderer types in
  `src/renderer/types/ipc.ts`: list `{ ok:true, dir, notes: MemoryFile[] }`, read `{ ok:true, text }`,
  failures `{ ok:false, reason?, text? }`).
- `electron/services/identity/memory-scope.js`: per person `openNotes(dir)`; uses `list()`
  (`ok`, `notes[*].path`, `notes[*].name`), `read(path)` (`ok`, `text`), `status()` (`ok`,
  `notes`), `folder()`, `on('changed')`, `close()`, `enabled`; while People is on it forwards any
  method call to the right person's service.
- `electron/services/voice-beta-manager.js`: `folder()` (a folder the renderer sends is accepted
  only when it equals the current folder), `rootDir`.
- `electron/services/voice-beta/world.js` (`soulThink`): `agentSetup()` → `ok`, `dir`, `rules`.
- `visual-memory/service.js`: `current()`, `whenReady()`, `enabled`.

### `current()`

- Switched off → `null`.
- Account = `String(ownerProvider() || '')` (a throw counts as `''`). Empty → stop watching,
  return `null`.
- Same account as before → the same store.
- Otherwise a new `FileMemory({ dir: <rootDir>/<account>, now, log })` and `ensure()`. If that
  throws: log `error`, `[FileMemory] folder was not created (<message>)`, return `null`. Forward
  the store's `'changed'` events (as a copy of the payload) on the service. Stop the old watcher
  and watch the new folder.

### Watching

`fs.watch(<account folder>, { recursive: true, persistent: false })`. For each change:

- Ignore a file name with any path segment starting with `.` (temp files, backup, marker).
- Ignore `memory.db`, `memory.db-wal`, `memory.db-shm`, `memory.db-journal` and anything under
  `backups` (any case): a conversation database may live in the same folder and changes on every
  turn.
- Otherwise (re)start a 300 ms timer (unref'd); when it fires emit `{ op: 'external' }`. Several
  changes in a row give one event. The app's own writes also trigger it (in addition to the
  store's own events).
- A watcher error logs `warn`, `[FileMemory] folder watching stopped: <message>` and stops
  watching. A watcher that cannot start logs `warn`, `[FileMemory] folder watching did not start: <message>`.
- `close()` stops watching (and the timer).

### `ready()`, `whenReady(ms)`

- `ready()`: no store → resolves `false`. One migration per account: the first call starts
  `runMigration` with `sources = { legacyDb: memoryRoot ? <memoryRoot>/<account>/memory.db : null,
  legacyHermesDir: <legacyHermesDir (called if a function; a throw counts as none)>/memories or null,
  bootstrapMemory or null, memoriesJson or null }`, `openSqlite`, `now: now()`, `log`; later calls
  return the same promise. It resolves `Boolean(result.ok)`. When the result asks to retry, the
  promise is forgotten so the next call runs again. A rejection logs `error`,
  `[FileMemory] migration failed: <message>`, is forgotten, and resolves `false`.
- `whenReady(ms = 4000)`: resolves the first of `ready()` and the string `'timeout'` after `ms`
  (a conversation is never held longer). The timer is cleared.

### `status()`

- Switched off → `{ ok:false, enabled:false, reason:'disabled' }`; no store →
  `{ ok:false, enabled:false, reason:'signed_out' }`.
- Else `{ ok:true, enabled:true, dir, migrated, notes, bytes }`: `migrated` = the marker's `done`
  is truthy (missing marker → false); `notes`/`bytes` from `stats()` (errors → 0).

### `agentSetup()`

Switched off / signed out → the same off shapes as `status()`. Otherwise wait `whenReady()`, take
the store again (signed out meanwhile → `signed_out`), run `ensureIndex()` (errors log `warn`,
`[FileMemory] backfill did not run: <message>`), and return
`{ ok:true, enabled:true, dir: dirForPrompt(store.dir), rules: buildAgentRules({ dir }), notes: scan().length }`.

### Memory page calls

| Call | No store | Otherwise |
|---|---|---|
| `list()` | `{ ok:false, enabled:false, reason:'signed_out' or 'disabled', notes:[] }` | `{ ok:true, enabled:true, dir, notes: store.list() }` |
| `read(path)` | `{ ok:false, text:'' }` | `store.read(path)` |
| `save(path, text)` (async) | `{ ok:false, text:'Memory is not available.' }` | `store.writeNote(path, text)` |
| `remove(path)` (async) | same | `store.deleteNote(path)` |
| `folder()` | `''` | the account folder |

### Security / privacy

- One folder per account; nothing is opened while signed out.
- Not under Documents or any synced folder.
- Every page call goes through the store's path rules.

### Tests

- `tests/node/cleanroom-stores-service.test.js` (10 tests, including the watcher).
- `tests/node/identity-memory.test.js` ("real stores …", may be skipped under plain Node).

---

## 6. photo-codec (`electron/services/visual-memory/photo-codec.js`)

### Purpose

Makes any picture fit for memory with Electron's `nativeImage` (no extra package): upright, at
most 1600 px on the long side, JPEG quality 85, and a small JPEG data URL for album thumbnails.
`nativeImage` ignores the EXIF orientation mark (measured on Electron 34.5.8), so the mark is read
here and the pixels are turned here. Re-encoding drops all EXIF data (GPS position, device, time).

### Public API (module exports)

| Export | Value / signature |
|---|---|
| `MAX_INPUT_BYTES` | `40 * 1024 * 1024` |
| `MEMORY_MAX_SIDE` | `1600` |
| `MEMORY_QUALITY` | `85` |
| `THUMB_SIDE` | `360` |
| `isJpeg(buf)` | Buffer, longer than 3 bytes, starting `FF D8 FF` |
| `readExifOrientation(buf)` | 1–8 |
| `orientBitmap(data, width, height, orientation)` | `{ data, width, height }` |
| `encodeMemoryPhoto(buf, { nativeImage, maxSide = 1600, quality = 85 })` | see below |
| `thumbnailDataUrl(buf, { nativeImage, side = 360, quality = 78 })` | see below |

`nativeImage` interface used: `createFromBuffer(buf)`, `createFromBitmap(buf, { width, height })`;
on an image: `isEmpty()`, `getSize()` → `{ width, height }`, `resize({ width, height, quality: 'best' })`,
`toBitmap()` (4 bytes per pixel), `toJPEG(quality)`.

### Callers

- `visual-memory/service.js`: `encodeMemoryPhoto` for picture memories (defaults) and for the face
  photo (`maxSide: 1024`); `thumbnailDataUrl` for album thumbnails, the opened picture
  (`side: 1600`) and the face photo; `MAX_INPUT_BYTES` for its own size checks.

### `readExifOrientation(buf)`

Returns 1 unless all of this holds: `buf` is a Buffer of at least 4 bytes starting `FF D8`. Walk
the markers from offset 2: each must start with `FF` (else 1); a second `FF` is padding (advance
one byte); `DA` (start of scan) or `D9` (end) → 1; read the 2-byte big-endian segment length (must
be ≥ 2 and fit in the buffer, else 1). An `E1` segment with length ≥ 16 whose payload starts
`Exif\0\0` holds a TIFF header: byte order `II` (little) or `MM` (big), else 1; then `0x002A`,
else 1; then the first IFD offset (relative to the TIFF start, must fit in the segment). In that
IFD look for tag `0x0112`: if its type is SHORT (3) the value is the first 2 bytes of the value
field, otherwise 1; a value outside 1–8 → 1. Any entry not fitting in the segment → 1. Other
segments are skipped.

### `orientBitmap(data, width, height, orientation)`

Orientation 1 or outside 1–8 → the same `data`, `width`, `height`. Otherwise a new buffer; for
5–8 width and height swap. Each output pixel (all 4 bytes, colour order untouched) comes from:

| o | output (x′, y′) takes input (x, y) |
|---|---|
| 2 | (W−1−x′, y′) mirror left-right |
| 3 | (W−1−x′, H−1−y′) 180° |
| 4 | (x′, H−1−y′) mirror top-bottom |
| 5 | (y′, x′) transpose |
| 6 | (y′, H−1−x′) 90° clockwise |
| 7 | (W−1−y′, H−1−x′) transverse |
| 8 | (W−1−y′, x′) 90° counter-clockwise |

### Decode rules (both functions)

1. Not a Buffer or empty → `{ ok:false, reason:'empty' }`. Larger than `MAX_INPUT_BYTES` →
   `{ ok:false, reason:'too_big' }` (nothing decoded).
2. `createFromBuffer` throws, returns nothing, gives an empty image, or a size whose width or
   height is not > 0 → `{ ok:false, reason:'unreadable' }`.
3. Scale = `min(1, maxSide / max(width, height))`. Below 1: resize to
   `max(1, round(width × scale))` × `max(1, round(height × scale))` with quality `'best'` (shrink
   first, then turn: fewer pixels to turn).
4. Orientation = `readExifOrientation(buf)` only when the input is a JPEG (`isJpeg`), else 1. If not
   1: take the bitmap of the current size; if its length is exactly width × height × 4, turn it
   and make a new image with `createFromBitmap`; otherwise leave it as it is.
5. Final size = the image's size.

`encodeMemoryPhoto`: `toJPEG(quality)`; if the result is not a JPEG → `{ ok:false, reason:'encode_failed' }`;
else `{ ok:true, jpeg, width, height }`.

`thumbnailDataUrl`: `toJPEG(quality)` → `{ ok:true, dataUrl: 'data:image/jpeg;base64,<…>', width, height }`
(no JPEG check).

### Security / privacy

- The stored picture is always the re-encoded JPEG, never the input bytes, so no EXIF (GPS,
  device, time) reaches the memory folder.
- Inputs over 40 MB are never decoded.
- The renderer gets pictures only as `data:` URLs (it needs no `file://` access).

### Tests

- `tests/node/cleanroom-stores-photo-codec.test.js` (10 tests).

---

## 7. photos (`electron/services/visual-memory/photos.js`)

### Purpose

Picture memories, kept inside the account's notes folder under `photo-memory/`. Each is a JPEG
plus an ordinary note whose frontmatter has `image: <file>`, plus an index line ending ` (photo)`.
The brain only ever sees the index line; it opens the note when needed and looks at the picture
(with its Read tool) only when that truly helps. Pictures are written only by the app; the
engine's guards stop the AI from writing picture files.

### On-disk format (data contract)

```
<account>/photo-memory/2026-11-23-ammis-60th-birthday.jpg     the picture (app only)
<account>/photo-memory/2026-11-23-ammis-60th-birthday.md      its note
<account>/MEMORY.md   - [Ammi's 60th birthday](photo-memory/2026-11-23-ammis-60th-birthday.md) — with Ammi, Abbu — happy (photo)
```

Note text before the stamp (`noteText`), lines joined with `\n` and ending with `\n`:

```
---
name: <slugify(title)>
description: <JSON string of describe(fields)>
image: <base>.jpg
metadata:
  type: user
---

Photo memory from <D Mon YYYY>, saved <source text>. Its picture, `<base>.jpg`, sits next to this note.

- What: <title>
- Who: <people joined ', '>           (only when there are people)
- Feeling: <feeling>                  (only when set)

<story>                               (blank line + story, only when set)
```

Source texts: `camera` → `with the camera`, `attachment` → `from a picture shared in chat`,
`clipboard` → `from the clipboard`, `panel` → `via the Memory panel`. The saved file is
`stampNote(noteText(…), { now: savedAt })` (no session id), so `node_type: memory` is inserted
before `type: user` and `modified:` after it.

### Public API (module exports)

| Export | Meaning |
|---|---|
| `PhotoMemory` | class |
| `PhotoError` | `Error` subclass whose message is shown as is |
| `FOLDER` | `'photo-memory'` |
| `IMAGE_NAME` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpe?g\|png\|webp)$`, case-insensitive |
| `slugify(title)`, `describe(fields)`, `indexLine(rel, fields)`, `hookFromDescription(description, title)`, `noteText(base, imageFile, fields, savedAt)`, `splitNote(raw)`, `dateFromName(rel)` | pure helpers |

`new PhotoMemory({ codec, now = Date.now, log })`, where `codec` = `{ encode(buf) → { ok, jpeg, width, height } | { ok:false, reason }, thumbnail(buf, side?) → { ok, dataUrl } }`.
The clock is readable as the instance's `now` (the visual-memory service calls `photos.now()`).

Methods (every `store` is a `FileMemory`):

| Method | Returns |
|---|---|
| `save(store, input)` | Promise of `{ ok, text, path?, image?, title? }` |
| `list(store)` | array of album entries |
| `thumbnail(store, rel, side?)` | `{ ok:true, dataUrl }` or `{ ok:false, text }` |
| `open(store, rel)` | `{ ok:true, path, title, description, body, dataUrl, missing }` or `{ ok:false, text }` |
| `update(store, rel, { description?, body? })` | Promise of `{ ok, text }` |
| `forget(store, rel)` | Promise of `{ ok, text }` |
| `count(store)` | number |

### Callers

- `visual-memory/service.js` only. Its replies reach the renderer through
  `visual-memory:photos | thumb | open | save | forget` (`src/renderer/types/ipc.ts`: `PhotoMemory`
  `{ path, rel, image, title, description?, updatedAt, createdAt, missing }` and `PhotoOpen`).
  The Memory panel (`MemoryPhotos.tsx`) sends `source: 'upload'`, which counts as `panel`.

### Input cleaning

- `clean(value, max)`: control characters U+0000–U+0008, U+000B–U+001F and U+007F become spaces
  (tab and newline stay), runs of spaces and tabs become one space, trim, cut to `max`.
- `oneLine(value, max)`: `clean(value, 2 × max)`, all whitespace runs → one space, trim, cut to
  `max`.
- `title` = `oneLine(title, 90)`; empty → `PhotoError('Give the photo memory a short title saying what it shows.')`.
- `people`: an array, or a string split on commas; each `oneLine(p, 60)`, empty dropped, first 12
  kept, then duplicates removed.
- `story`: CRLF/CR → LF, `clean(…, 4000)`, three or more newlines → two.
- `feeling` = `oneLine(feeling, 80)`. `source` must be `camera`, `attachment`, `clipboard` or
  `panel`; anything else is `panel`.

### Helpers

- `slugify(title)`: NFKD, remove marks U+0300–U+036F, lower case, remove `'`, `’` and backtick,
  every run of other non-`[a-z0-9]` → `-`, trim dashes, cut to 48, trim trailing dashes; empty →
  `photo`.
- `describe({ title, people, feeling })`: `Photo of <title>[ with <people joined ', '>][ — <feeling>]`,
  `oneLine(…, 300)`.
- `indexLine(rel, { title, people = [], feeling = '', story = '', hook = '' })`:
  `head` = `- [<label>](<rel>)` with label = `oneLine(title, 90)` without `[ ] ( )`, trimmed, or
  `Photo` when empty. The hook is `hook` when given, else `with <people>` and `feeling` joined with
  ` — ` (the non-empty ones), else the first sentence of `story` (split at whitespace after `.`,
  `!` or `?`); then `oneLine(…, 200)`. `room` = `150 − head.length − 8 − 3`. No hook or `room < 8`
  → `<head> (photo)`. Otherwise the hook (if longer than `room`: first `room − 1` characters
  trimmed + `…`) → `<head> — <hook> (photo)`. A line is at most 150 characters.
- `hookFromDescription(description, title)`: `oneLine(description, 300)` without a leading
  `Photo of ` (any case, plus whitespace). If it then starts with `oneLine(title, 90)` (ignoring
  case) and the rest is empty or starts with whitespace or one of `, . : ; — – -`, remove the title
  and those leading characters (only whole words: title `Car` does not cut `Cartoon day`). Trim.
- `dateFromName(rel)`: the first `YYYY-MM-DD-` at the start or after a `/` → local midnight of that
  day in ms; none → 0.
- `splitNote(raw)`: CRLF/CR → LF, BOM removed; `{ head, body }` where `head` is the frontmatter
  including the closing `---` line and its newline (empty when there is none) and `body` the rest.
- Human date: `<day> <Jan…Dec> <YYYY>` local, no leading zero.

### Paths from callers

A `rel` from the renderer or a note: `\` → `/`, a leading `/memories/` or `memories/` removed. It
must match `^photo-memory/[a-z0-9][a-z0-9-]{0,120}\.(md|jpg)$` and, for every method here, end in
`.md`. Otherwise `PhotoError('That item is not a photo memory.')`. Every real path is made through
`store.resolve('/memories/<rel>')`, so the store's path rules apply on top.

A note's picture: its `image:` value (trimmed) must match `IMAGE_NAME`; the picture is that name in
the note's own folder.

### `save(store, input)`

Runs in the store's queue (`_serial`).

1. Clean the input (title error → `{ ok:false, text }`), checked before the picture.
2. `encode(input.image)`. Failure (or no result) → `too_big`: `That picture is too large to keep (over 40 MB).`;
   `empty`: `No picture came with the request, so nothing was saved.`; anything else: `Reading that picture failed. Use a JPG or PNG.`
3. `savedAt = now()`. Base = `<local YYYY-MM-DD>-<slugify(title)>`; the first free of `base`,
   `base-2` … `base-999` where neither `<b>.md` nor `<b>.jpg` exists in `photo-memory/` (no file of
   anyone is ever overwritten). None free →
   `PhotoError('Today already has too many photos under that name. Choose another title.')`.
4. Create `photo-memory/`. Write the JPEG atomically (`encoded.jpeg`), then the stamped note
   atomically, then `store.appendIndexLines([indexLine(<note rel>, fields)])`.
5. Emit on the store `{ op:'create', path:'/memories/photo-memory/<base>.md' }`; log `info`,
   `[PhotoMemory] saved photo-memory/<base>.md (<width>×<height>)`.
6. Return `{ ok:true, text: 'Saved the photo memory "<title>" (<note virtual path>).', path: <note virtual path>, image: <jpg virtual path>, title }`.

If anything fails after step 3 starts, every file written so far is deleted again (newest first).
A `PhotoError` or `MemoryError` → `{ ok:false, text: <message> }`; any other error logs `error`,
`[PhotoMemory] save failed: <error code or message>` and returns
`{ ok:false, text: 'Saving the photo memory failed just now. Nothing was changed.' }`.

### `list(store)` and `count(store)`

From `store.scan()`: notes whose `rel` starts with `photo-memory/` and that have a valid `image`.
Same order as the scan (newest first). Each entry:
`{ path, rel, image: 'photo-memory/<image>' (or '' if it does not resolve), title: <note name>, description, updatedAt: mtimeMs, createdAt: dateFromName(rel) || mtimeMs, missing: <picture file does not exist> }`.
The picture is looked up in `photo-memory/` itself. `title` is the note's `name:` (the slug), not
the original title. `count` = the list length, 0 on any error.

### `thumbnail(store, rel, side)`

- Bad `rel` → `That item is not a photo memory.`; note missing → `This photo memory no longer exists.`; no valid
  `image:` → `No picture belongs to this memory.`.
- Cached by `<picture rel>|<side or 0>` together with the picture's mtime: an unchanged picture
  is not decoded again. More than 400 cached entries → the cache is cleared before adding.
- `codec.thumbnail(<picture bytes>, side)`; failure → `Reading the picture failed.`. Any other
  error (picture missing, unreadable) → `Reading the picture failed.`.

### `open(store, rel)`

Bad `rel` / missing note as above. `dataUrl` = `codec.thumbnail(<bytes>, 1600).dataUrl` when the
picture exists and that succeeds, else `''`. Returns
`{ ok:true, path:'/memories/<rel>', title: <name>, description, body: <text after the frontmatter, leading newlines removed>, dataUrl, missing: !dataUrl }`.
Other errors → `Opening this photo memory failed.`.

### `update(store, rel, { description, body })`

Queued. Changes only the one-line description and the note text; name, picture and type stay.

1. Bad `rel` / missing note as above. A note without frontmatter →
   `PhotoError('This photo memory lacks a header, so it cannot be edited here.')`.
2. New description = `oneLine(description, 300)` when `description` is not `undefined` (an empty
   result means "no change").
3. New body = the old body when `body` is `undefined`; otherwise `\n` + `clean(<body with CRLF/CR → LF>, 12000)`
   without leading newlines + `\n`.
4. With a new description: replace the first top-level line starting `description` + optional
   spaces + `:` with `description: <JSON string>`; when there is none, insert that line before the
   `metadata:` line (when there is no `metadata:` line either, nothing is inserted).
5. Write `stampNote(head + body, { now: now() })` atomically.
6. If the new description differs from the old parsed one: title = the text after `- What:` on a
   line of the new body, else the note's `name`; `store.removePointers(rel)`, then
   `store.appendIndexLines([indexLine(rel, { title, hook: hookFromDescription(description, title) })])`.
   This line is what the brain sees every conversation.
7. Emit `{ op:'update', path }`, return `{ ok:true, text:'Saved.' }`.

Errors: a `PhotoError` message, else `Nothing was saved.`.

### `forget(store, rel)`

Queued. Bad `rel` → `That item is not a photo memory.`. If the note exists, read its picture. Delete
the note's picture, the picture with the note's own name (`<same>.jpg`, even when the note is
already gone) and the note; a missing file is fine, other errors fail. `store.removePointers(rel)`,
drop cached thumbnails of that picture, emit `{ op:'delete', path }`, return
`{ ok:true, text:'Forgotten.' }`. Errors: a `PhotoError` message, else `Nothing was deleted.`.

### Security / privacy

- File names are made by code (date + slug), never taken from the user or the AI, and still pass
  through `store.resolve`.
- No existing file is ever overwritten (free names `-2`, `-3` …).
- A save is all or nothing: picture, note, index line; a failure removes what was written.
- Pictures are stored only as the codec's re-encoded JPEG (no EXIF).

### Tests

- `tests/node/cleanroom-stores-photos.test.js` (13 tests).
- Renderer: `src/renderer/features/memory/shelves.test.tsx` (vitest, fake bridge).

---

## 8. faces (`electron/services/visual-memory/faces.js`)

### Purpose

Jarvis recognises the user's face on this PC only. The numbers (128 per face photo, from the
renderer's face model) are stored outside the notes folder on purpose: the AI reads the notes
folder and what it reads goes to the model's server; face numbers and the face photo never go to
any server. The numbers are encrypted at rest through the vault (Electron `safeStorage` in
`face-vault.js`). Where no protected store exists, the face is not saved at all (no plain-text
fallback). This has nothing to do with Face Lock (the screen lock).

### On-disk format (data contract)

```
<appData>/Jarvis/Faces/<account>.json        the vault envelope + '\n'
<appData>/Jarvis/Faces/<account>-<id>.jpg    the photo the face was taught from (JPEG, not encrypted)
```

The envelope is whatever `vault.seal` returns (today `{ "enc": "jarvis-faces-v1", "data": "<base64>" }`).
The sealed text is JSON:

```
{ "version": 1,
  "about": "Jarvis face recognition on this PC: numbers from your face photo. Never uploaded. \"Forget my face\" in Memory → Photos deletes it.",
  "people": [ { "id", "name", "relation", "templates": [[128 numbers, 6 decimals]…], "photo": bool,
                "memory": "photo-memory/<name>.md" or "", "createdAt", "updatedAt" } ] }
```

An older plain file (the same JSON without an envelope) is still read. When saving is possible
it is sealed and written back in place on first read; otherwise it is left as it is and never
rewritten in plain text. The face photo stays a plain JPEG (the same photo is also in the picture
memories).

### Public API (module exports)

| Export | Meaning |
|---|---|
| `FaceStore` | class |
| `facesRootFor(appDataDir)` | `path.join(appDataDir, 'Jarvis', 'Faces')` |
| `prepareTemplates(raw)` | pure check of taught numbers |
| `SELF` | `'self'` |
| `MATCH_THRESHOLD` | `0.5` |
| `UNKNOWN_BELOW` | `0.3` |

`new FaceStore({ rootDir, ownerProvider, now = Date.now, log, vault = createFaceVault() })`.
Public properties: `rootDir` (the visual-memory service refuses picture paths inside it) and
`vault` (tests may replace it).

Vault interface: `check()` → `{ ok:true }` or `{ ok:false, code }`; `seal(text)` → Promise of the
string to write (rejects with an error whose `code` starts `secure_storage_` when not allowed);
`open(parsedEnvelope)` → Promise of the text (rejects when it cannot be opened);
`isSealed(parsed)` → boolean.

Methods: `filePath()`, `photoPath(id = 'self')`, `canSave()`, `status()`, `peekStatus()`,
`hasFaces()`, `enroll(input)`, `memoryOf(id = 'self')`, `setMemory(id, rel)`, `rename(id, name)`,
`forget(id?)`, `identify(frames)`.

### Callers

- `visual-memory/service.js`: everything above except `hasFaces`/`canSave`.
- `electron/main.js`: `facesRootFor(app.getPath('appData'))`.
- The engine (`jarvis-voice/jarvis_voice/safety.py`) keeps every file in the Faces folder closed
  to the AI.

### Paths

- Account = `ownerProvider()` as a string; valid only if it matches `^[A-Za-z0-9_-]{1,80}$`
  (a throw or anything else counts as signed out).
- `filePath()` = `<rootDir>/<account>.json`, or `''` when signed out.
- `photoPath(id)` = `<rootDir>/<account>-<cleanId(id)>.jpg`, or `''` when signed out or the cleaned
  id is empty. `cleanId` keeps only `a-z`, `A-Z`, `0-9` and `-`, at most 40 characters.
- `cleanName` (names, relations): control characters → space, whitespace collapsed, trimmed, at
  most 60 characters.

### Numbers

- A vector is valid when it has exactly 128 entries that are all finite numbers and its length is
  above 1e-6; it is used scaled to unit length.
- `prepareTemplates(raw)`: an array of 1–12 vectors, else `{ ok:false, reason:'bad_input' }`; any
  invalid vector → `bad_input`; any later vector whose cosine with the first is below 0.3 →
  `{ ok:false, reason:'incoherent' }`. Else `{ ok:true, templates }`, unit vectors rounded to 6
  decimals.

### Reading

- Signed out → no people. File missing → none (the open copy is forgotten).
- The decrypted list is kept in memory while the file's path and mtime are unchanged. Concurrent
  first reads of the same file version share one decrypt.
- Load: parse the JSON; if the vault says it is sealed, parse `await vault.open(…)`, else it is a
  plain file. Each person is cleaned (below); at most 24 are kept. Any failure (broken file, a
  file sealed by another user or PC) → no people, and nothing is logged (the file holds numbers).
- A plain file with people while `canSave()` is ok: write it sealed in place and log `info`,
  `[Faces] the face file was encrypted`; if that fails log `warn`,
  `[Faces] the face file could not be encrypted: <error code or 'error'>` and keep the people.
- Cleaning a person: not an object → dropped; `source === 'face-lock'` → dropped (an old copy from
  Face Lock); valid template vectors only, at most 12, none → dropped; `cleanId(id)` empty →
  dropped. `name` = `cleanName(name)`; `relation` = `cleanName(relation)`, or `self` for id `self`,
  else `other`; `photo` = exactly `true`; `memory` kept only if it matches
  `^photo-memory/[a-z0-9][a-z0-9-]{0,120}\.md$`, else `''`; `createdAt`/`updatedAt` = numbers or 0.

### Writing

- Signed out → nothing. No people → delete the file (missing is fine).
- Otherwise seal the JSON body first (a refusal rejects before anything touches the disk), create
  the folder, and write `<sealed>\n` atomically.

### `status()`, `peekStatus()`, `hasFaces()`, `canSave()`

- Status shape: signed out → `{ ok:false, reason:'signed_out', people:[], self:null }`; else
  `{ ok:true, people:[{ id, name, relation, templates:<count>, photo:<photo flag and the file exists>, createdAt, updatedAt }], self:<the entry with id 'self' or null> }`.
  Never the numbers.
- `status()` reads (and may decrypt). `peekStatus()` is synchronous and uses only what is already
  open in memory for the current file (no decrypt; before the first read it shows no people).
- `hasFaces()` → at least one person. `canSave()` → `vault.check()`; a throw →
  `{ ok:false, code:'secure_storage_unavailable' }`.

### `enroll({ templates, name, photo = null, id = 'self', relation = 'self' } = {})`

Checks in order: signed out → `{ ok:false, reason:'signed_out' }`; `prepareTemplates` failure →
`{ ok:false, reason }`; `canSave()` not ok → `{ ok:false, reason:'not_protected' }` (nothing at all
is written, no photo either). Then `id` = `cleanId(id) || 'self'`; read everyone; if the others
(everyone except this id) already number 24 → `{ ok:false, reason:'full' }`.

Then: if `photo` is a non-empty Buffer, write it atomically to `photoPath(id)` (folder created).
Put the person first in the list: `{ id, name: cleanName(name) || <old name> || '', relation: cleanName(relation) || 'self', templates, photo: <new photo given> || <old photo flag>, memory: <old memory or ''>, createdAt: now(), updatedAt: now() }`,
and write. A failure logs `error`, `[Faces] save failed: <error code or 'error'>` and returns
`{ ok:false, reason:'not_protected' }` when the error code starts `secure_storage_`, else
`{ ok:false, reason:'save_failed' }` (the photo, written before the numbers, may remain).
Success → `{ ok:true, status: await status() }`.

### `memoryOf(id)`, `setMemory(id, rel)`, `rename(id, name)`, `forget(id)`

- `memoryOf(id)` → the person's `memory` or `''`.
- `setMemory(id, rel)`: unknown person → `false`. Stores `rel` when it matches the memory pattern
  above, else `''`; writes; `true` (a write failure → `false`).
- `rename(id, name)`: unknown → `{ ok:false, reason:'not_found' }`; sets `cleanName(name)` and
  `updatedAt = now()`; write failure → `not_protected` / `save_failed` as in `enroll`; success →
  `{ ok:true, status }`.
- `forget(id)`: with an id removes that person; without one removes everyone. Writes the rest (the
  file is deleted when nobody is left). Deletes the photos of the removed people plus
  `photoPath(id)` (or `photoPath('self')` when no id was given); missing photos are fine. Success
  → `{ ok:true, status }`; an error logs `error`, `[Faces] forget failed: <code or 'error'>` and
  returns `{ ok:false, reason:'save_failed' }`.

### `identify(frames)`

`frames` = up to 4 pictures, each up to 4 faces `{ embedding, clear }` (`clear` = the face was
near, frontal and well lit).

- No people → `{ ok:true, enrolled:false, known:[], unknown:0, unclear:0, faces:0 }`. People but
  `frames` not an array → the same with `enrolled:true`.
- Per face: an invalid embedding is skipped. Otherwise it counts as a face; its score against a
  person is the best cosine with any of their templates; the top person wins (first in list order
  on ties).
  - Top score ≥ 0.5 → known in this frame; keep the person's best score over all frames.
  - Else top score < 0.3 and `clear === true` → unknown in this frame.
  - Else → unclear in this frame.
- Totals: `knownTotal` = the number of different known people. For each frame,
  `room = max(0, faces − knownTotal)`; frame unknown = `min(unknown, room)`; frame unclear =
  `min(unclear, max(0, room − frame unknown))`. `unknown`, `unclear` and `faces` are the maxima over
  the frames. (A known person turned away in another frame is not counted as a stranger.)
- `known` = `[{ id, name, relation, score: <rounded to 3 decimals> }]`, the person with relation
  `self` first, the rest by score descending.
- Returns `{ ok:true, enrolled:true, known, unknown, unclear, faces }`.

### Security / privacy

- Numbers are never logged, never returned to the renderer (only names, counts and scores), and
  never sent anywhere.
- Encrypted at rest through the vault; refused (`not_protected`) with no plain fallback.
- Stored outside the notes folder (which the AI reads); the engine keeps the Faces folder closed.
- Each account has its own file; a bad account id means no file.

### Tests

- `tests/node/cleanroom-stores-faces.test.js` (8 tests, fake vault).
- `tests/node/privacy-gaps.test.js` (8 `faces:` tests: encryption at rest, refusal without a
  protected store, Linux weak-store prefix, plain file sealed on first read, never rewritten
  plain, file from another PC, concurrent first reads).

---

## 9. visual-memory service (`electron/services/visual-memory/service.js`)

### Purpose

The one main-process door for picture memories and "Jarvis knows your face"
(`electron/main/ipc/visual-memory-handlers.js`). Pictures go into the notes folder through the
notes service (same account, same path rules, same atomic writes). Face numbers stay in the Faces
folder. Picture sources: camera or panel (bytes from the renderer), a chat picture (bytes or a
file path on this PC), the clipboard (read here).

### Public API (module exports)

| Export | Meaning |
|---|---|
| `VisualMemoryService` | class |
| `bytesFrom(data)` | Buffer → itself; a base64 string or `data:` URL → its bytes; else `null` |

`new VisualMemoryService({ fileMemory, facesRoot, ownerProvider, nativeImage, clipboard?, now?, log? })`.

Public properties:

- `fileMemory`: the notes service. `main.js` replaces this property with a getter
  (`Object.defineProperty(service, 'fileMemory', { get: () => memoryScope.fileMemory() })`) so the
  People switch decides whose folder; it must be read on every call, never cached.
- `faces`: the `FaceStore` (made with `rootDir: facesRoot`, the same `ownerProvider`, `now`, `log`
  and the default vault). Tests replace `faces.vault`.
- `photos`: the `PhotoMemory` (codec = `encodeMemoryPhoto` / `thumbnailDataUrl` with this
  `nativeImage`; a thumbnail side is passed only when given).

Methods: `status()`, `savePhoto(input)`, `listPhotos()`, `thumbnail(rel, side)`, `openPhoto(rel)`,
`updatePhoto(rel, patch)`, `forgetPhoto(rel)`, `faceStatus()`, `enrollFace(input)`,
`facePhoto(side)`, `identify(frames)`, `forgetFace()`, `renameFace(name)`.

### Callers

- `visual-memory-handlers.js` (each handler returns the service reply unchanged):
  - `visual-memory:photos` → `listPhotos()`; `:thumb` → `thumbnail(path ≤ 512, side 1–800)`;
    `:open` → `openPhoto(path)`; `:forget` → `forgetPhoto(path)`;
  - `:save` → `savePhoto({ image, title ≤ 200, story ≤ 8000, people (≤ 20 × 80 or a string ≤ 800), feeling ≤ 200, source ≤ 20 })`,
    where `image` is `{ clipboard:true }`, `{ path }` (an absolute local path already checked:
    no UNC, device path, alternate stream or `..`) or `{ data }` (≤ 56 M characters);
  - `:face-status` → `faceStatus()`; `:face-identify` → `identify(frames ≤ 4 × 4, 128 numbers each)`;
    `:face-photo` → `facePhoto(side)`; main window only: `:face-enroll` →
    `enrollFace({ templates ≤ 12, name ≤ 80, photo (string or null), memory: { title ≤ 120, story ≤ 1200, feeling ≤ 80 } or null })`,
    `:face-rename` → `renameFace(name ≤ 80)`, `:face-forget` → `forgetFace()`.
- `electron/main.js`: `status()` as a side-effect-free diagnostics probe.
- Renderer: `MemoryPhotos.tsx`, `MemoryFace.tsx`.

### `status()`

Synchronous; it must not decrypt the face file (uses `faces.peekStatus()`).
`{ ok: <store exists>, reason: <undefined when ok, else 'disabled' if fileMemory.enabled === false, else 'signed_out'>, photos: <photos.count or 0>, face: <self ? { known:true, name, photo, since: createdAt } : { known:false }> }`.
The `reason` key is present (value `undefined`) when ok.

### Picture source (for `savePhoto`)

`image` (anything not an object counts as `{}`):

1. `clipboard === true`: `await clipboard.readImage()`; no clipboard, a throw, nothing, or an
   empty image → `The clipboard holds no picture. Copy one first.`; else the image's
   `toPNG()` bytes.
2. Else a non-empty string `path` (trimmed): not absolute or containing NUL →
   `That picture path is not usable.`; not ending `.jpg .jpeg .png .webp .gif .bmp` (any case) →
   `Jarvis keeps JPG or PNG pictures only, and that file is neither.`; inside the Faces folder (resolved
   paths compared in lower case) → `Using that file is not allowed.`; cannot be stat'ed →
   `No picture exists at that path on this computer.`; not a regular file → `That path does not point to a picture file.`;
   larger than 40 MB → `That picture is too large to keep (over 40 MB).`; read error →
   `Opening that picture failed.`.
3. Else `bytesFrom(data)` (for a string: after an optional `data:…,` prefix, the first 200
   characters must be base64 characters or whitespace; decoding to nothing is `null`): none →
   `No picture came with the request, so nothing was saved.`; larger than 40 MB → the too-large text.

Failures are `{ ok:false, text }`.

### Picture calls

- `savePhoto({ image, title, story, people, feeling, source } = {})`: get the store after the
  migration (`fileMemory` missing or switched off → none; `await whenReady()`, errors ignored;
  then `current()`). No store → `{ ok:false, text:'They need to sign in to Jarvis before Memory can be used.' }`.
  Then the picture source, then `photos.save(store, { image: bytes, title, story, people, feeling, source })`.
- `listPhotos()`: no store → `{ ok:false, reason:'signed_out', photos:[] }`; else
  `{ ok:true, photos: photos.list(store) }`; an error logs `warn`, `[PhotoMemory] list failed: <message>`
  and returns `{ ok:false, reason:'error', photos:[] }`.
- `thumbnail(rel, side)`, `openPhoto(rel)`, `updatePhoto(rel, patch = {})`, `forgetPhoto(rel)`:
  no store → `{ ok:false, text:'Memory is not available.' }`; else the `photos` method.

### Face calls

- `faceStatus()` → `{ ok, reason, self }` from `faces.status()`.
- `enrollFace({ templates, name, photo, memory = null })`:
  1. `bytes = bytesFrom(photo)`. With bytes: `encodeMemoryPhoto(bytes, { maxSide: 1024 })`
     (quality 85); failure → `{ ok:false, reason:'bad_photo' }` (before anything else).
  2. `previous = await faces.memoryOf('self')`.
  3. `res = await faces.enroll({ templates, name, photo: <the 1024 px JPEG or null> })`. If it
     failed, or there was no photo, return `res`.
  4. Album: the original bytes (not the 1024 px copy) also become a picture memory (the user's own
     photo is part of the memory). Store after the migration as above; none → no album. If
     `previous` is from today (`dateFromName(previous)` equals local midnight of `photos.now()`),
     forget it first: one face photo per day; another day keeps the old one so change over time is
     remembered. From `memory` (onboarding's "Day 1" picture) take trimmed non-empty `title`,
     `story`, `feeling`. Save with `title` = given or `<name>'s face` or `My face`; `story` = given
     or `<name>'s own face, captured by the webcam so Jarvis can recognise <name>.` (no name:
     `Their own face, captured by the webcam so Jarvis can recognise them.`); `people` = `[name]`
     only when a title was given and there is a name; `feeling` when given; `source: 'camera'`.
     `name` here = the stored self name, else the given name, else `''`. The album entry is the
     saved note's rel (`photo-memory/….md`), or `''`. A throw logs `warn`,
     `[Faces] the photo was not added to the album: <code or 'error'>`.
  5. If there is an album entry, `faces.setMemory('self', rel)`.
  6. Return `{ ...res, album: <true if an entry was made>, status: await faces.status() }`.
- `facePhoto(side)`: no file at `faces.photoPath('self')` → `{ ok:false, text:'There is no face photo yet.' }`;
  else `thumbnailDataUrl(<bytes>, { side })` → `{ ok:true, dataUrl }`, otherwise (or on a throw)
  `{ ok:false, text:'Reading the face photo failed.' }`.
- `identify(frames)` → `faces.identify(frames)`; `forgetFace()` → `faces.forget()` (everyone);
  `renameFace(name)` → `faces.rename('self', name)`. Album photos are memories and stay when the
  face is forgotten.

### Security / privacy

- Face numbers come from the renderer and never go back (only names, counts, scores).
- A file in the Faces folder is never a picture source.
- Face enrolment, rename and forget are accepted only from the main window (handler side).
- Handler errors never return messages or stacks (only an error code).

### Tests

- `tests/node/cleanroom-stores-visual-service.test.js` (9 tests).
- `tests/node/ipc-visual-memory.test.js` (7 tests, the IPC handlers over a fake service).
- Renderer: `src/renderer/features/memory/face.test.tsx`, `shelves.test.tsx` (vitest, fake bridge).

---

## 10. skills library (`electron/services/skills/library.js`)

### Purpose

The user's skills, in one folder, in the Claude Code / Agent Skills format. Each skill is a folder
whose name is the skill's name (Claude Code takes plugin skill names from the folder, not from
`name:`), holding `SKILL.md` (YAML frontmatter + instructions) and any extra files. The Claude
brain reads them through a Claude Code plugin folder whose `skills/` is a junction to the user's
folder (nothing is copied). The model is only given skills it can really load ("usable"); a skill
that cannot run gets a plain reason ("problems") instead of vanishing.

### On-disk layout (data contract)

```
Documents/Jarvis Data/skills/custom/            the skills folder (path chosen by the caller; must never move)
  <name>/SKILL.md                               the skill
  <name>/<other files>                          read by the model when needed
  <name>/.state.json                            {"enabled":false} / {"enabled":true}; missing = on
  <name>/.source.json                           {"kind":"web","url":…,"sha256":…,"installedAt":…}\n (installed from the web)
Documents/Jarvis Data/skills/history/<name>/    earlier versions (caller's historyDir; outside the skills folder)
  <YYYYMMDDTHHMMSSmmmZ>-<NNN>.md                a version that can be undone to
  <…>-<NNN>.undone.md                           what an undo replaced
<userData>/skills-plugin/                       the plugin folder (caller's pluginDir)
  .claude-plugin/plugin.json                    {"name":"jarvis","description":"Skills the user keeps in Jarvis."}
  skills  → junction to the skills folder
```

Old layouts that are still read and repaired: a loose `<x>.md` directly in the skills folder;
an old on/off file `skills/.states/core-<x>.json` (sibling of `custom`); folder names that are not
valid skill names; frontmatter written by the old UI (one `key: value` per line, unquoted, which
is often invalid YAML).

`SKILL.md` as written by this library (`renderSkill`):

```
---
name: <folder name>
description: <text>
when_to_use: <text>          (only when set)
<the user's other keys, as they were: license, metadata, version, permissions, requires, …>
---

<instructions>
```

### Public API (module exports)

| Export | Meaning |
|---|---|
| `SkillsLibrary` | class |
| `programOnPath(name, env = process.env)` | is a program on PATH |
| `slugify(text)`, `isValidName(name)` | names |
| `splitSkill(raw)`, `legacyFields(block)`, `renderSkill(fields)` | file format |
| `PLUGIN_NAME` | `'jarvis'` |
| `SKILL_FILE` | `'SKILL.md'` |
| `ORIGIN_FILE` | `'.source.json'` |
| `MAX_DESCRIPTION_CHARS` / `MAX_WHEN_CHARS` / `MAX_NAME_CHARS` | `1024` / `500` / `64` |
| `PERMISSIONS` | `['read_files','write_files','shell','web','screen','memory','messages','devices','none']` (this order) |
| `CONFIRM_PERMISSIONS` | Set `{ 'shell', 'write_files', 'devices' }` |
| `DEFAULT_VERSION` | `'0.0.0'` |
| `permissionsFor(skill)`, `parsePermissions(raw)`, `parseManifest(data, env)`, `parseVersion(text)`, `compareVersions(a, b)`, `checkManifestInput(fields)`, `cleanRequires(requires)`, `describePermission(name)` | manifest helpers |

`new SkillsLibrary({ skillsDir, pluginDir, trash?, log?, appVersion?, platform?, hasProgram?, hasKey?, historyDir? })`:
`skillsDir` must be a function returning the folder (else `TypeError('skillsDir: a function is required')`);
`historyDir` a function (left out = no history); `trash(folder)` an async function (Electron
`shell.trashItem`); `appVersion` defaults to the app's `package.json` version (`''` if unreadable);
`platform` defaults to `process.platform`; `hasProgram(name)` defaults to `programOnPath` with a
one-minute memory per name; `hasKey(name)` defaults to `Boolean(process.env[name])`.

Public properties: `pluginDir`, `appVersion`, `platform` (callers read `platform`; the developer
tool sets it).

Methods: `skillsDir()`, `list()`, `read(name)`, `save(fields)`, `previous(name)`, `undo(name)`,
`setEnabled(name, enabled)`, `remove(name)` (async), `markOrigin(name, info)`, `forEngine()`,
`ensurePlugin()`, and `_load(root, folder)` (see Callers).

### Callers

- `electron/main/ipc/skills-handlers.js`: builds the one library (skills folder
  `Documents/Jarvis Data/skills/custom`, plugin `<userData>/skills-plugin`, trash
  `shell.trashItem`, app version, history `Documents/Jarvis Data/skills/history`). Channels:
  `skills-get-all` → `list()`; `skills-load-content` → `read(name)` and uses `body`, `name`,
  `description`, `whenToUse`, `version`, `permissions`, `requires`, `files`, `enabled`,
  `hasPrevious`, `usable`, `problems`, `warnings`, `permissionsDeclared`, `needsConfirmation`;
  `skills-save` → `save(…)` (after its own checks and a native confirmation dialog; it compares
  `read()` results to detect an unchanged save); `skills-undo` → `previous(name)` then
  `undo(name)`; `skills-delete` → `remove(name)`; `skills-toggle` → `setEnabled(name, enabled)`;
  `skills-open-folder` → `read(name).folderPath` or `skillsDir()`. Helpers used: `slugify`,
  `parsePermissions`, `parseVersion`, `checkManifestInput`, `cleanRequires`,
  `describePermission`, `CONFIRM_PERMISSIONS`. Results: `{ ok:true, skill }` / `{ ok:false, error }`
  (the `error` text is shown to the user).
- `electron/services/skills/install.js` (install from the web): `splitSkill`, `slugify`,
  `isValidName`, `parsePermissions`, `parseManifest`, `cleanRequires`, `parseVersion`,
  `MAX_DESCRIPTION_CHARS`, `MAX_WHEN_CHARS`, `ORIGIN_FILE`; on the library `read`, `save`,
  `markOrigin`, `skillsDir`, `platform`.
- `electron/services/teach/recorder.js`: `save({ name, description, whenToUse, body })` → `ok`,
  `error`, `skill.name`.
- `electron/main.js` (self-check): `skillsDir()`, `list()`.
- `electron/services/voice-beta/config.js`: `forEngine()` (it may add `saveViaApp: true`).
- `tools/skill-dev/index.js` (developer CLI): `SkillsLibrary` with `skillsDir`, `log`,
  `appVersion`, `platform`; sets `library.platform`; calls `library._load(parent, name)`, a
  read-only loader that returns the same skill object as a `list()` entry without the repair step
  (keep it, or change that tool together); `SKILL_FILE`, `PERMISSIONS`, the `MAX_*` constants,
  `splitSkill`, `legacyFields`, `isValidName`, `slugify`, `parsePermissions`, `permissionsFor`,
  `checkManifestInput`, `describePermission`, `parseVersion`.
- Engine side (reads the files): `jarvis-voice/jarvis_voice/config.py` checks the plugin folder
  (absolute, has `skills/` and `.claude-plugin/plugin.json` whose `name` matches
  `[a-z0-9]+(-[a-z0-9]+)*`), takes `names` that are valid skill names, `version` matching
  `[A-Za-z0-9_-]{1,80}`, `dir`, and `permissions` per name; `agent_gate.py` treats a skill with
  `.source.json` as outside content; `skill_perms.py` enforces declared permissions.

### Names and paths

- `slugify(text)`: NFKD, remove marks U+0300–U+036F, lower case, every run of non-`[a-z0-9]` → `-`,
  trim dashes, cut to 64, trim trailing dashes.
- `isValidName(name)`: a string of 1–64 characters matching `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
- A name passed by a caller is accepted as a folder only when it is a plain child name: a string
  of 1–255 characters equal to its own base name, not `.` or `..`, not starting with `.`, and
  without `\`, `/` or NUL. Anything else → `null` / `That skill could not be found.`.

### File format helpers

- `splitSkill(raw)` → `{ block, body, data, error }`. Leading BOM removed. Frontmatter: `---`
  (optional trailing spaces/tabs), newline (LF or CRLF), block, newline, `---`, then a newline or
  the end. None → `{ block:null, body:<text>, data:null, error:'missing' }`. The block is YAML-parsed
  (js-yaml `load`): empty → `data: {}`; not a plain object (a list, a scalar) →
  `error: 'it is not a list of "key: value" settings'`; a YAML error → `error` = its reason (or
  message), `data: null`. `body` = the text after the frontmatter as is.
- `legacyFields(block)`: only for a block written wholly in the old form. Every non-blank line
  must be unindented `key: value` with the key in `name, description, author, version, tags` and
  not repeated; otherwise `null`. Values are trimmed; a value wrapped in matching `"` or `'` loses
  them. `tags`: optional `[ ]` removed, split on commas, items trimmed and stripped of one quote at
  each end, empty dropped. The result must contain `description`, else `null`.
- `renderSkill({ name, description, whenToUse, extra, body })`: data = `{ name, description }`,
  plus `when_to_use` when `whenToUse` is non-empty, plus every `extra` key except `name`,
  `description`, `when_to_use` and keys whose value is `undefined`, in their order. YAML from
  js-yaml `dump(data, { lineWidth: -1, noRefs: true, quotingType: '"' })`, trailing whitespace
  trimmed. Body: CRLF → LF, leading newlines removed, trailing whitespace removed. Output:
  `---\n<yaml>\n---\n\n<body>\n`.
- js-yaml must not be loaded when the module is required, only on first parse or dump
  (`tests/node/lazy-requires.test.js`).
- Writes of `SKILL.md`, `.source.json` and `plugin.json` are atomic (temporary file
  `<file>.<pid>.<8 hex>.tmp` next to it, renamed over it; on failure the temp file is removed and
  the error thrown).

### Manifest (`version`, `permissions`, `requires` in the frontmatter)

- `parseVersion(text)`: trimmed text matching
  `^v?(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$` →
  `{ major, minor, patch, pre }` (missing parts 0, `pre` `''`); else `null`. Formatted as
  `<major>.<minor>.<patch>[-<pre>]`.
- `compareVersions(a, b)` (strings or parsed) → -1/0/1: a `null` side gives 0; compare major,
  minor, patch numerically; equal `pre` → 0; a version without `pre` is greater; otherwise compare
  `pre` as strings.
- `parsePermissions(raw)` → `{ known, unknown, invalid }`: `undefined`/`null`/`''` → empty; an
  array, or a string split on commas and whitespace; any other type → `invalid: true`. Non-string
  items set `invalid` (others still count). Items are trimmed and lower-cased; known words are
  collected; unknown ones keep their trimmed spelling, without repeats. With more than one known
  word, `none` is dropped. `known` is in `PERMISSIONS` order.
- `permissionsFor(skill)` (a skill object or raw frontmatter) →
  `{ declared: known.length > 0, permissions: known, unknown, needsConfirmation: <any known in CONFIRM_PERMISSIONS> }`.
- Platforms: aliases `win32 windows win` → `win32`; `darwin mac macos osx` → `darwin`; `linux` →
  `linux` (case-insensitive); a list or a string split on commas/whitespace; display names
  `Windows`, `macOS`, `Linux`.
- Program and key names (`requires.programs`, `requires.keys`): a list or a comma-separated
  string; each must match `^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`; one bad name makes the whole list
  invalid; repeats removed.
- `programOnPath(name, env)`: folders from `env.PATH` (or `env.Path`) split on the platform
  delimiter; endings `''` plus each `env.PATHEXT` entry when `PATHEXT` is set. The first regular
  file found counts (with `PATHEXT`), or (without) when it is executable. Else `false`.
- `parseManifest(data, { appVersion, platform, hasProgram, hasKey })` →
  `{ version, permissions, permissionsDeclared, needsConfirmation, requires, problems, warnings }`,
  with `requires` = `{ app, platforms, programs?, keys? }`. `clip(t, n)` below = whitespace
  collapsed, over `n` → first `n − 1` trimmed + `…`. Exact texts:
  - A `version` that is not a string or number, or does not parse → warning
    `The version "<clip(value or its type, 40)>" is not in the 1.2.0 form, so 0.0.0 is assumed.` (the
    version is then `0.0.0`; old builds wrote `version: 1.0`, so this never blocks).
  - Invalid permissions → problem `The permissions line in SKILL.md should list words taken from: <PERMISSIONS joined ', '>. Correct it there.`
  - Unknown permissions → `It requests a permission unknown to Jarvis ("<a>", "<b>"). Valid ones: <list>. Correct the permissions line in SKILL.md.` (each `clip(…, 40)`).
  - `requires` present but not a plain object → `The "requires" setting in SKILL.md should hold an app version, platforms, programs and/or keys. Correct it there.`
  - `requires.app` (optional leading `>=` and spaces) not a version →
    `It names Jarvis "<clip(value, 40)>" as a requirement, but that is not a version in the 1.2.0 form. Correct it in SKILL.md.`;
    newer than a parseable `appVersion` → `It requires Jarvis <x.y.z> or later, and this copy is <appVersion>. Update Jarvis first.`
  - Platforms (`requires.platforms`, else `requires.platform`): invalid or unknown →
    `Jarvis does not recognise an entry in its platform list[ ("<a>", …)]. Write windows, macos or linux.`
    (each `clip(…, 30)`); a known list without the current `platform` (when `platform` is set) →
    `It supports only <display names joined ', '>, but this computer runs <display name or platform>.`
  - Bad programs list → `The "programs" list should hold program names such as git or ffmpeg. Correct it in SKILL.md.`;
    bad keys list → `The "keys" list should hold names such as OPENAI_API_KEY. Correct it in SKILL.md.`
  - Missing programs (`hasProgram` false) → `It depends on <names joined ', '>, and that is missing from this computer. Install it and open Skills again.`;
    missing keys → `It depends on the key <names>, which has no value yet. Set it and open Skills again.`
- `checkManifestInput({ version, permissions, requires })` (editor input; `''` means ok):
  `The version must look like 1.2.0.` (a non-empty version that is not a parseable string);
  `List permissions using only: <list>.`; `Not a known permission: <names joined ', '>. Choose from: <list>.`;
  `"Requires" should hold an app version and/or platforms.`;
  `The minimum Jarvis version must look like 1.2.0.`; `Allowed platforms are windows, macos and linux.`;
  `Programs should be names such as git or ffmpeg.`; `Keys should be names such as OPENAI_API_KEY.`
- `cleanRequires(requires)` → `{ app?, platforms?, programs?, keys? }` with only the valid,
  non-empty parts (app formatted, platforms mapped), or `null` when nothing is left.
- `describePermission(name)` → `<label> (<name>)`, or the name itself when unknown. Labels:
  read_files `open and read your files`; write_files `create or edit files`; shell `run commands on this computer`;
  web `go on the internet`; screen `look at your screen`; memory `use what it knows about you`;
  messages `read or send your messages`; devices `read sensors and switch pins on USB boards`;
  none `use no tools`.

### `skillsDir()`, `list()`, `read(name)`

- `skillsDir()`: the caller's folder, created if missing.
- `list()`: first the repair step (below), then every non-hidden folder that holds a regular
  `SKILL.md`, as skill objects sorted by name (`localeCompare`). A folder that cannot be read logs
  `warn`, `[Skills] cannot list the skills folder: <message>` and gives `[]`.
- Skill object: `{ name: <folder>, hasPrevious, description, whenToUse, enabled, usable, problems, version, permissions, permissionsDeclared, needsConfirmation, requires, warnings, origin, filePath, modifiedAt: <round(mtimeMs)>, size }`.
  `description`/`whenToUse` = the frontmatter values as trimmed strings (numbers and booleans as
  text, anything else `''`). `usable` = enabled and no problems. `hasPrevious` = a kept version
  exists. `origin` = `null` without `.source.json`; else `{ kind:'web', url, installedAt }` where
  `url` is kept only when it starts `https://` (any case), cut to 500, and `installedAt` is a finite
  number or 0 (an unreadable marker still means "from the web").
- Problems, in this order, with exact texts:
  1. Folder name not valid → `The folder name may only use lowercase letters, digits and hyphens (64 at most), e.g. weekly-report. Open and save it to correct the name.`
  2. `SKILL.md` over 512 KB (524,288 bytes) → `SKILL.md is larger than 512 KB. Put long reference material in separate files inside the skill folder.` (the file is not read).
     Otherwise no frontmatter → `SKILL.md has no settings block at the top (a name and a description between two --- lines). Open and save it to add one.`;
     a frontmatter error → `The settings block at the top of SKILL.md is unreadable (<clip(error, 140)>). Open and save it to write it again.`
  3. Only when the file was read without error: no description → `Add a description, so the assistant knows when to use it.`;
     an empty body → `Add instructions: the steps the assistant should follow.`
  4. For each key present (any value), in this order: `hooks` → `It wants to run commands of its own (hooks), and Jarvis does not permit that. Open and save it to strip them out.`;
     `model` → `It chooses an AI model itself rather than following your voice settings. Open and save it to strip that line out.`;
     `effort` → `It sets a thinking level itself rather than following your voice settings. Open and save it to strip that line out.`;
     `context` → `It wants to run inside a separate helper, which Jarvis does not support. Open and save it to strip that line out.`;
     `agent` → `It wants a separate helper agent, which Jarvis does not support. Open and save it to strip that line out.`
  5. `disable-model-invocation: true` → `It is marked manual-only, so the assistant never chooses it. Open and save it to switch that off.`
  6. The manifest problems.
- `enabled` = `.state.json` missing, unreadable JSON, or its `enabled` is not `false`.
- `read(name)`: not a plain child name, or no skill → `null`. Else the skill object plus
  `body` (the text after the frontmatter with leading newlines removed; `''` for a file over
  512 KB), `files` and `folderPath`. `files`: the skill folder's other files, as `/`-separated
  relative paths, walking at most 3 folder levels below the skill folder, entries sorted by name at
  each level, hidden entries skipped, the top-level `SKILL.md` left out, at most 50.

### Repair step (inside `list()`, never deletes anything)

1. Loose files: every non-hidden regular file in the skills folder ending `.md` (any case):
   name = the frontmatter `name` (or the old-form `name`), slug = `slugify(name) || slugify(<file name without .md>)`.
   Leave it when the slug is not valid, a folder of that name exists, or the file has no
   frontmatter at all. Otherwise create `<slug>/` and move the file to `<slug>/SKILL.md`. If
   `<skills folder>/../.states/core-<file name without .md>.json` is readable JSON, write
   `{"enabled":<its enabled !== false>}` to `<slug>/.state.json` and delete the old file. Log
   `info`, `[Skills] <file> → <slug>/SKILL.md`. Errors log
   `warn`, `[Skills] <file> stays loose (move into its own folder failed): <message>`.
2. Folders (non-hidden, with `SKILL.md`): a folder whose name is not valid is renamed to
   `slugify(folder) || slugify(<frontmatter name>)` when that is valid and different: a change of
   case only goes through a temporary `<slug>.rename-<6 hex>` name; otherwise only when the target
   does not exist. Log `info`, `[Skills] folder "<old>" → "<new>"`.
3. Then the old frontmatter: skip files over 512 KB (characters) or without an old-form block. If
   the block parses as old form and either the strict YAML failed, the strict `description`
   differs from the old-form one, or the strict `name` is not the folder name: rewrite with
   `renderSkill({ name: <folder>, description: <old-form description>, extra: <the other old-form keys>, body })`
   and log `info`, `[Skills] <folder>: old-style header converted to strict YAML frontmatter`.
   A clean file is left byte for byte. Errors log `warn`, `[Skills] repair of <folder> failed: <message>`.
   A second listing changes nothing.

### `save({ name, description, whenToUse, body, originalName, version, permissions, requires } = {})`

Checks in order (exact texts, `{ ok:false, error }`):

1. `slugify(name)` not valid → `Give the skill a name with letters or numbers, like weekly-report.`
2. Trimmed description empty → `Add a description, so the assistant knows when to use it.`;
   longer than 1024 → `The description must stay under 1024 characters.`
3. Trimmed when-to-use longer than 500 → `"When to use" must stay under 500 characters.`
4. Body blank → `Add instructions: the steps the assistant should follow.`; longer than 200,000
   characters → `The instructions are too long. Put reference material in separate files inside the skill folder.`
5. `checkManifestInput` error text.
6. `originalName` given but not a plain child name → `That skill could not be found.`; its folder
   missing → `That skill could not be found. Perhaps it was deleted.`
7. Renaming (`originalName` ≠ slug): a case-only change goes through a temporary name; otherwise
   an existing target → `A skill with that name already exists.`. A new skill (no
   `originalName`) whose folder exists → the same text.

Then: create the folder; start from the existing file's frontmatter (strict YAML, else the old
form, else nothing); remove `hooks`, `model`, `effort`, `context`, `agent` and
`disable-model-invocation` (saving in Jarvis makes a skill that runs in Jarvis); manifest fields
change only when sent (`undefined` keeps the file's value): `version` → formatted, or removed when
`null`/`''`/unparseable; `permissions` → the known list, or removed when empty; `requires` →
`cleanRequires`, or removed when `null`. New text = `renderSkill({ name: slug, description: <trimmed>, whenToUse: <trimmed>, extra, body })`.
After a rename the history folder moves with it (replacing any history under the new name). If
the skill existed and its old text differs from the new text, the old text is kept as a version.
Write atomically. Log-only injection scan:
`require('../injection-scan').scanAndLog('skill_write', '<description>\n<whenToUse>\n<body>', { path: 'skills/<slug>' })`.
Return `{ ok:true, skill: <skill object> }`.

### History (`previous`, `undo`)

- Kept only when `historyDir` was given; one folder per skill name (`<historyDir()>/<name>`).
- A kept version is named `<ISO time with - : . removed>-<NNN>.md` (for example
  `20261223T100000123Z-000.md`, `NNN` the first free 3-digit counter for that time). Valid version
  names match `^\d{8}T\d{9}Z-\d{3}\.md$`. What an undo replaced is kept as `<…>-<NNN>.undone.md`.
  Only the newest 10 of each kind are kept. A failure logs
  `warn`, `[Skills] history copy of <name> not written: <message>`; a failed history
  move logs `warn`, `[Skills] history of <from> stayed under the old name: <message>`.
- `previous(name)` → the newest version `{ file, text, description, body }` (body without leading
  newlines), or `null`.
- `undo(name)`: not a plain child name or no `SKILL.md` → `That skill could not be found.`; no
  version → `There is no earlier version of this skill to go back to.`. Otherwise keep the current
  text as `.undone.md`, write the newest version back (atomically), delete that version file, run
  the log-only injection scan (`'skill_write'`, the restored text, `{ path: 'skills/<name>' }`),
  and return `{ ok:true, skill }`. A second undo goes one version further back.

### `setEnabled(name, enabled)`, `remove(name)`, `markOrigin(name, info)`

- `setEnabled`: needs a plain child name with a `SKILL.md`, else `That skill could not be found.`.
  Writes `JSON.stringify({ enabled: enabled !== false })` to `.state.json`; `{ ok:true }`. A
  switched-off skill has no problem but is not usable.
- `remove` (async): plain child name and existing folder, else `That skill could not be found.`.
  With `trash` → `await trash(<folder>)` (Recycle Bin, can be restored); without → the folder is
  deleted. `{ ok:true }`.
- `markOrigin(name, { url = '', sha256 = '', installedAt = Date.now() } = {})`: plain child name
  with `SKILL.md`, else `That skill could not be found.`. Writes atomically
  `JSON.stringify({ kind:'web', url: <cut 500>, sha256: <cut 64>, installedAt }) + '\n'`.
  A write error → `Could not record where the skill came from: <message>`. An edited web skill
  keeps its mark (saving never removes `.source.json`).

### `ensurePlugin()`, `forEngine()`

- `ensurePlugin()`: no `pluginDir` → `null`. Create `<pluginDir>/.claude-plugin/` and write
  `plugin.json` = `JSON.stringify({ name:'jarvis', description:'Skills the user keeps in Jarvis.' }, null, 2) + '\n'`
  (only when different). Then `<pluginDir>/skills`:
  - a real folder (not a link) → log `warn`, `[Skills] <path> is a real folder, not a junction — skills are off`
    and return `null` (never deleted);
  - a link to the skills folder (paths compared after resolving, `\\?\` prefix and trailing
    separators removed, without case on Windows) → done;
  - a link elsewhere → remove only the link;
  - create the link (`junction` on Windows, `dir` elsewhere).
  Return `pluginDir`. Any error logs `warn`, `[Skills] plugin folder setup failed: <message>`
  and returns `null`. The plugin folder never holds hooks, MCP servers or agents.
- `forEngine()`: `usable` = the usable skills of `list()`; `ensurePlugin()` (null → return `null`).
  Returns `{ plugin, dir: skillsDir(), names: <usable names, list order>, version, permissions }`
  where `version` = the first 16 hex characters of SHA-1 of the usable skills'
  `<name>:<modifiedAt>:<size>` joined with `|` (it changes whenever a usable skill changes), and
  `permissions` maps each usable name to its declared permission list. With no usable skill
  `names` is empty (the brain then only gets the way to save a new skill).

### Security / privacy

- Every name from a caller must be a plain child of the skills folder.
- A saved skill is read into the brain's prompt later, so the library keeps out settings that
  would act outside Jarvis's guard (`hooks`, `model`, `effort`, `context`, `agent`, manual-only):
  such a skill is not given to the model, and saving in the editor removes them.
- Earlier versions live outside the skills folder, so the brain never reads an old version.
- The plugin folder is the app's own and only points at the skills folder; a real folder in its
  place is never deleted.
- Deleting goes to the Recycle Bin when the caller provides it.
- Saves and undos go through the log-only injection scan; the IPC layer asks the user before every
  changing save.

### Tests

- `tests/node/cleanroom-stores-library.test.js` (17 tests: names, format helpers, manifest input,
  list, problems, read, on/off, delete, save refusals and key clean-up, the repair step, origin,
  plugin and engine payload).
- `tests/node/skill-manifest.test.js` (18), `tests/node/skill-requires.test.js` (5),
  `tests/node/skill-history.test.js` (7), `tests/node/skills-save-confirm.test.js` (8),
  `tests/node/skill-install.test.js` (17), `tests/node/boards-skill-perms.test.js` (2),
  `tests/node/skill-dev.test.js` (19), `tests/node/lazy-requires.test.js` (1 of 2: js-yaml loads
  lazily).

---

## Summary of test coverage

| Module | Existing tests before this group | Clean-room tests added | Count |
|---|---|---|---|
| official | `addons.test.js` (source-text check of `CLI_VERSION`) | `tests/node/cleanroom-stores-official.test.js` | 13 |
| rules | none | in `cleanroom-stores-official.test.js` (1 of the 13) | – |
| store | indirect only (`identity-memory.test.js`, may skip) | `tests/node/cleanroom-stores-store.test.js` | 18 |
| migrate | none | `tests/node/cleanroom-stores-migrate.test.js` | 13 |
| service | indirect only (`identity-memory.test.js`, may skip) | `tests/node/cleanroom-stores-service.test.js` | 10 |
| photo-codec | none | `tests/node/cleanroom-stores-photo-codec.test.js` | 10 |
| photos | renderer only (fake bridge) | `tests/node/cleanroom-stores-photos.test.js` | 13 |
| faces | `privacy-gaps.test.js` (8 `faces:` tests) | `tests/node/cleanroom-stores-faces.test.js` | 8 |
| visual-memory service | `ipc-visual-memory.test.js` (7, fake service) | `tests/node/cleanroom-stores-visual-service.test.js` | 9 |
| skills library | `skill-manifest` 18, `skill-requires` 5, `skill-history` 7, `skills-save-confirm` 8, `skill-install` 17, `boards-skill-perms` 2, `skill-dev` 19, `lazy-requires` 1 | `tests/node/cleanroom-stores-library.test.js` | 17 |

111 tests added. All use only the public API (plus the documented seams `faces.vault` and the
`fileMemory` property), temp folders and fakes. They pass against the current code and are the
acceptance tests for the stage-2 rewrite, together with the existing tests listed above.
