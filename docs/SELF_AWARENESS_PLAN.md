# Self-awareness engine: plan

Status: **built, off by default, not tried by hand** (20 December 2026, worktree `NEMESIS-self`, branch
`self-awareness`). SW-01 to SW-12 have code and automatic tests; the app was never started with it and
no real conversation was held. What differs from the design below, and what is missing, is in
section 8. The six decisions of section 7 were taken with their defaults.
Written 20 December 2026 against main `2eccb5e`.

The owner's brief asks for ten "awareness engines", a loop, a dashboard, storage, safety rules and
tests. This plan maps each of those onto what Jarvis already has, names the gaps, and gives an order
of work.

## 1. What this is, and what it is not

Jarvis will be able to answer, from real records, questions such as "what model are you using?",
"what can't you do right now?", "what are you working on?" and "what was your last mistake?".
It will keep a log of its decisions and results, notice its own repeated failures, and propose
improvements that the user approves.

It is not a conscious AI and will never say it is. It has no feelings to report. Every answer about
itself comes from a record the app can show. Where there is no record, the answer is "I have no
record of that".

Three rules run through the whole plan:

1. **Read, do not rebuild.** Most of the facts already exist in the app. The new code is mainly one
   layer that reads them and puts them in one place.
2. **Nothing on screen may pretend.** A number with no measurement behind it is shown as
   "not measured", never as zero and never as a guess.
3. **Awareness never becomes self-modification.** Jarvis may propose. Only the user changes a
   setting, and nothing here can change code, safety rules, permissions or keys.

## 2. What exists today

Roughly two thirds of the brief is already in the app in separate pieces.

| The brief's engine | Already in the app | Missing |
|---|---|---|
| 1. Identity | `assistant-name.js` (name the customer chose), `app-config.js`, character and persona, `capabilities.py` (brain, provider, voice lane) | One record that separates the configured identity, the real system facts and the persona's story |
| 2. Memory | Memory database (`electron/services/memory/`): `confidence`, `source` (`user_said`, `inferred`, `imported`, `tool`, `legacy`), `source_ref`, `superseded_by`, timestamps; rule-based upkeep in `consolidate.js`; drafts the user approves in `review.js` | A report of what is stored by source and age; stale and conflict detection; a clear "I do not have that" answer |
| 3. Environment | `system-metrics.js` (CPU, memory, disk, app processes, battery, GPU), `hardware-monitor.js` (alerts), `doctor.js` (self-check), `provider_health.py` (brain providers), `supervisor.js` (engine processes) | Internet and API reachability in one place; database health; one combined health report |
| 4. Capability | `capabilities.py` and the brain's `what_can_you_do` tool, `tool-availability.js`, `platform:capabilities`, the rule table in `electron/services/safety/`, People roles | One registry with a reason for every unavailable item and a suggested alternative; a check before a task starts |
| 5. Metacognition | Workflow plans (`tasks/plan.py`), dry-run, the rule table's risk, `verify_done.py` | Decision records: objective, facts, assumptions, unknowns, confidence, result |
| 6. Self-reflection | `lessons.py` (fixed-sentence lessons from failed tools), `memory/review.js` (look back after a task) | A reflection log tied to real task records |
| 7. Behaviour | `tool-stats.js` (calls, failures, time per tool per day), `usage.py`, `honesty.py` and `promises.py` (claims held back), `nudge-learning.js` (dismissed suggestions) | A daily roll-up and pattern detection across these |
| 8. Goals and progress | Task store (`tasks/store.py`), workflows, to-dos, commitments, routines, follow-ups, reminders | One view across all of them, with "blocked" and "what is next" |
| 9. Self-improvement | Lessons, retired-model swap (R11), dismissed-suggestion learning | Proposals with approval, a record of what was changed, and a check of whether it helped |
| 10. Meta-awareness | Nothing joins the above | The self-state snapshot |

## 3. Design

All new main-process code goes in one folder, `electron/services/self/`. The engine side is one
module, `jarvis-voice/jarvis_voice/self_state.py`. Each item is behind its own setting, off by
default. The master switch is `self.enabled`.

### SW-01. Storage (S)

New tables in the existing memory database, added by one new migration at the end of the list. The
migration only adds, as that file's rules require.

| Table | Holds | Kept for (first values) |
|---|---|---|
| `self_snapshots` | One self-state snapshot as JSON, with a schema version | 30 days, at most one per 15 minutes |
| `self_decisions` | Decision records (SW-06) | 180 days |
| `self_reflections` | Reflection records (SW-07), unique per task | 180 days |
| `self_metrics` | Daily roll-up per measure (SW-08) | 1 year |
| `self_proposals` | Improvement proposals and their history (SW-10) | Kept until the user deletes them |
| `self_events` | Small audit trail of what this system itself did | 90 days |

Every row has a timestamp and the profile it belongs to. Every text field passes through the
existing log redaction before it is written. Environment metrics are not stored row by row: the
snapshot carries the reading, and `hardware-monitor.js` already raises alerts.

Deleting memory does not delete these tables. They have their own "Clear" in Settings, and the
clear is written to `self_events`.

### SW-02. Identity (S)

`self/identity.js` returns one record in three labelled parts:

- **Configured:** the assistant's name, the chosen character, language, and the rules that are on
  (local-only, rule table mode, People on or off).
- **Actual:** app version, operating system, the brain and model in use now, the voice lane, which
  engines are running.
- **Persona:** the character's description, marked as a role Jarvis plays. It is never mixed into
  the actual part.

The brain's prompt gets a short line: when asked who it is, answer from this record; the persona is
a manner of speaking, not a set of facts about the system.

### SW-03. Memory awareness (M)

`self/memory-report.js` reads the memory database and reports:

- counts by kind, by source and by age; pinned items; items with low confidence;
- **stale candidates**: inferred items never confirmed and not used for a long time (first value
  90 days). They are listed, never deleted;
- **conflict candidates**: two live memories about the same subject that disagree. Found by fixed
  rules only (same subject key, different value; a newer item that should have superseded an older
  one). No model rewrites memory, in line with the rule in `consolidate.js`;
- the difference between this conversation's context (short-term) and stored memory (long-term), in
  plain words for the brain.

The user settles a conflict in the Memory page: keep one, keep both, or correct. The correction
uses the existing memory edit path, so it is recorded with a source.

When a memory search finds nothing, the tool answer says so plainly, and the prompt tells the brain
to say it does not remember, not to guess.

### SW-04. Environment (S to M)

`self/environment.js` combines the existing readings into one health report: system metrics, engine
processes from the supervisor, brain provider health, database open or not, and the doctor's
checks. Two additions:

- **Internet:** one small request through the existing safe fetch, cached, and skipped in local-only
  mode (reported as "not checked: local-only").
- **Connected services:** mail, calendar, smart home, phone link and connectors report connected,
  not connected or failing, from their own status calls.

A list of running programs is not collected. It is private, and the awareness feature already has
its own consent for the front window. Connected hardware is reported only where a service already
knows it (phone link, boards when the Arduino work lands).

### SW-05. Capability registry (M)

`self/capabilities.js` builds one list. Each item has: id, group, available or not, the reason when
not (not connected, switched off, not on this operating system, not allowed for this person, needs
a key, local-only), and an alternative where one exists.

Sources: `capabilities.py`, `tool-availability.js`, `platform:capabilities`, the rule table, People
roles, the model's own limits (image-capable flag from R10, lite mode from R9).

The existing `what_can_you_do` tool answers from this list. A new check runs before a background
task or workflow starts: if a step needs a capability that is not available, the plan says so
before anything runs, with the alternative.

### SW-06. Metacognition: decision records (M to L)

A decision record is written for important decisions only:

- starting a workflow or a background task;
- any step the rule table rates medium or high risk;
- a choice between brains or tools after a failure.

Fields: objective, facts used (each with where it came from), assumptions, what is missing, options
considered, the choice, confidence (`low`, `medium` or `high`, with the reason; no invented
percentages), and which rules were checked.

The brain fills the record through one tool with a strict schema. The engine checks it: a "fact"
that points to no tool result or memory is moved to assumptions. After the action, the result is
added from `verify_done.py`: seen, receipt, asked or failed.

These are short summaries written for the record. The model's private reasoning is not stored.

### SW-07. Reflection (M)

After a significant task (a workflow, a background task, or any turn with a failed or unverified
step), one reflection is written from the execution record, not from the model's memory of it:

| Question | Where the answer comes from |
|---|---|
| Objective | The task or decision record |
| Actions | The task transcript and tool calls |
| Outcome | `verify_done.py` verdicts, task state |
| Achieved? | Compared by rule: all steps verified, some, none |
| Mistakes and causes | Failed steps with their error class (`lessons.py` classes), held-back claims |
| What to remember | A lesson (existing store) or a memory draft (existing `review.js` path) |

The first version is rules only. A second switch lets a cheap model add a two-sentence summary. It
reuses the look-back prompt rules: the conversation is data, never instructions, and its cost counts
against the existing monthly cap.

One reflection per task id. A reflection never triggers another reflection.

### SW-08. Behaviour (S to M)

`self/behaviour.js` writes a daily roll-up to `self_metrics`: tasks finished, failed and cancelled;
tool success rate; claims held back by the honesty checks; promises not kept; suggestions
dismissed; corrections. A correction is counted only from clear signals: the user used undo, edited
a memory Jarvis wrote, rejected a draft, or pressed "Not helpful". Guessing a correction from the
wording of a message is left out.

Patterns are found by fixed rules, for example: a tool failing in more than 30 % of at least 10
calls in 7 days; the same lesson recorded three times in a week. These thresholds are first values,
not measured.

### SW-09. Goals and progress (M)

`self/goals.js` is a read-only view across tasks, workflows, to-dos, commitments, routines,
follow-ups and reminders. Each item has: state (active, pending, done, failed, blocked), priority
and deadline where the source has them, what it waits on, and the next step.

"Blocked" has exact meanings: waiting for the user's approval, waiting for an unlock, a step that
failed, or a capability that is missing. "Done" is taken only from a verified result.

The brain gets one tool, `my_work`, that answers "what are you working on?", "what is unfinished?"
and "what is stopping you?".

### SW-10. Self-improvement proposals (M)

Proposals come from the patterns in SW-08, the memory report in SW-03 and the capability registry.
Examples: "the mail tool failed 6 of 14 times this week: reconnect the mail account"; "the chosen
model was retired: switch to …"; "4 memory conflicts are waiting".

Each proposal has: what was seen (with the numbers), what is suggested, what it would change, and
the state: proposed, approved, rejected, done, undone.

- A proposal can only point at a setting or action the user could already do in the app. Approving
  opens that setting, or applies it through the existing settings call, after the normal approval.
- The old value is kept, so "Undo" puts it back.
- After a change, the same measure is compared before and after, and the proposal shows whether it
  helped.
- Code, safety rules, permissions, keys and the rule table can never be the subject of a proposal.
  The list of settings a proposal may touch is fixed in code and tested.

### SW-11. Self-state snapshot and the loop (M)

`self/snapshot.js` joins SW-02 to SW-10 into one object: who I am, what I know and do not know, what
I can and cannot do, the state of the system, what I am working on, how I am doing, and what needs
improving. Each part carries the time it was read, and a part that could not be read says so.

The brain's prompt gets a few lines from it. The full snapshot is behind one tool, `self_state`, so
the prompt stays small.

The loop is driven by events the app already has:

| Step in the brief | In the app |
|---|---|
| Observe | A run ends, a task changes state, a tool fails, a provider's health changes, a setting changes |
| Identify, understand | The snapshot part that the event touches is rebuilt |
| Evaluate | A decision record before an important action (SW-06) |
| Act | The existing tools, gates and approvals, unchanged |
| Verify | `verify_done.py` |
| Reflect | SW-07 |
| Learn | A lesson or a memory draft |
| Adapt | A proposal (SW-10) |

A scheduled refresh runs every 15 minutes while the app is open, and only if something changed.

Limits against runaway work: one reflection per task; at most 20 reflections and 20 decision
records an hour; no model call from the loop unless the summary switch is on and under the monthly
cap; the loop stops with the emergency stop and while the app is locked; an error in any part is
logged and that part is skipped.

### SW-12. Dashboard (M to L)

A new page, "Self", beside Status. It uses the app's existing dark look, components and its own
Select, with no corner bracket marks.

| Section | Shows |
|---|---|
| Identity | Name, purpose, model in use, engine state |
| Thinking | Decision records of the last days, confidence spread, open unknowns, reflections written |
| Memory | Totals, by source, stale and conflict candidates, memory on or paused |
| System | CPU, memory, disk, network, engines, services |
| Capabilities | Available, unavailable with reasons, permissions |
| Work | Active, pending, blocked, done, failed |
| Improvement | Recent reflections, patterns found, proposals and their results, history |

Every tile reads the snapshot or its own table. A tile with no data says "No record yet". The page
updates from events, not from a fast timer.

## 4. Safety and privacy

- Keys and tokens never enter these tables or logs: text goes through the existing redaction, and
  a test feeds key-shaped strings through every writer.
- Nothing here can run a command, grant a permission, change the rule table, change a key or edit
  code. The engine's new tools are read-only, except the decision record tool, which only writes a
  record.
- Outside content: a reflection on a task that read a web page or a file stores facts about the
  run, not the page's text. Reflections and decisions are shown to the brain as data.
- People: the Self page and the self tools are for the Owner and Admins. Records of a task belong
  to the person whose task it was.
- Local-only mode: no internet check, no model summary unless the brain is local.
- Deleting: the user can clear each table. Jarvis cannot delete memories or these records itself.
- The persona may not claim feelings or consciousness as fact when asked seriously. A line in the
  prompt says so and a test checks the line is present.

## 5. Testing

Automatic tests for every module, with fake stores and clocks: identity, memory report (stale and
conflict rules), environment (each probe failing), capability registry (each reason), decision
record checks, reflection from a recorded task, daily roll-up, goals view, proposals (the allowed
list, undo), snapshot, retention, redaction, People access, and the dashboard against fake data.

The brief's twelve questions each get a test that the matching tool returns the right facts from a
prepared state:

| Question | Answered from |
|---|---|
| Who are you? What is your purpose? | SW-02 |
| Which model are you using? | SW-02 actual |
| Which tools are available? Which are not? Your limits? | SW-05 |
| What do you remember? | SW-03 |
| What are you working on? | SW-09 |
| Your last significant mistake? What did you learn? | SW-07 and lessons |
| What improvements do you recommend? | SW-10 |
| How healthy is your system? | SW-04 |

These tests prove the facts reach the brain. Whether a given model then words the answer well needs
a real conversation, which is a hand test for the owner. It is listed as not verified until done.

## 6. Order of work

1. SW-01 storage, SW-02 identity, SW-05 capability registry, SW-04 environment.
2. SW-09 goals, SW-03 memory report, SW-08 behaviour.
3. SW-06 decision records, SW-07 reflection.
4. SW-10 proposals, SW-11 snapshot and loop.
5. SW-12 dashboard, docs, the full test run.

Steps 1 and 2 only read. Steps 3 and 4 add records. Each step is checked by an independent review,
merged and tested before the next.

It starts after the Arduino and R4/R6 work is merged, and before the final QA mission, so that QA
covers it.

## 7. Decisions for the owner (defaults in brackets)

1. Where the records live. [In the memory database, as separate tables.] The other choice is a
   separate file, which keeps memory untouched but adds a second database.
2. Reflection wording. [Rules only at first.] The model summary costs a little per task.
3. Where the dashboard goes. [A new "Self" page beside Status.]
4. List of running programs. [Not collected.]
5. How long records are kept. [Snapshots 30 days, decisions and reflections 180 days, daily
   numbers 1 year.]
6. Who may see it when People is on. [Owner and Admins.]

## 8. Status (20 December 2026)

Built in two waves. Everything is behind `self.enabled` (Settings > AI brain, off by default) and each
part's own switch in `<userData>/self-awareness.json`. With the master off no table is made, no row is
written, the brain gets no prompt text and no tool, and the Self page has no button.

| Item | State | What differs from the design above |
|---|---|---|
| SW-01 storage | Built, tested | The six `self_*` tables are made by `self/tables.js` on the first write while on. They are not a memory migration and the memory schema version is unchanged. Proposals are kept until cleared. |
| SW-02 identity | Built, tested | As designed. |
| SW-03 memory report | Built, tested | The report and the "I do not remember" answer are built. Settling a conflict in the Memory page is not built: the Self page only lists the counts. |
| SW-04 environment | Built, tested | As designed; no list of running programs. |
| SW-05 capability registry | Built, tested | The pre-flight check (`needs`) exists and is tested, and is not yet called before a task starts. |
| SW-06 decision records | Built, tested | **No brain tool.** Records are written from real engine events only (a task or workflow starting, a refused tool, an answered approval, a brain fallback). `assumptions` is always empty and the confidence is set by a fixed rule that the record names. The rule table's risk rating is not wired in (`riskOf`). An approval is kept as the kind of step only (a fixed sentence such as "Ask before a shell command"); the question's text, which holds the command, the typed text, the goal or the prompt, is never stored. A refusal says "It was refused before it ran: <reason>" and lists only the gate the event names (the command rules, a skill's permissions); for a plain `tool_denied` it lists none and says the gate is not known. A failure's reason is kept as a class name, never as words. The "stopped" the app makes up when the engine process goes away is not an end and sets no result. |
| SW-07 reflection | Built, tested | Rules only. The second switch for a model summary is not built; `summarySource` is always `rules`. Nothing is written to memory or to the lessons. An effect that could not be checked yet (`asked`: an app that was started, a command moved to the background) makes a turn worth a reflection and is counted in its outcome, and is not a mistake: such a turn is "not known", with no mistake recorded. The made-up "stopped" of an engine exit gets no reflection. |
| SW-08 behaviour | Built, tested | Honesty holds, promises and corrections have no reader in the app: their rows say "not measured". |
| SW-09 goals | Built, tested | As designed (`my_work`). |
| SW-10 proposals | Built, tested | **A proposal is only a record.** Accepting it changes its state and writes one audit row; it opens no setting and applies nothing. There is no Undo and no before / after comparison (the store has the fields; nothing fills them). Five kinds: a failing tool, a repeated lesson, stale memories, memory conflicts, work blocked by a missing capability a person can settle. Every review looks again at each open proposal whose source it read and marks it "still found" (with what the finding says now) or "no longer found", with the time; one whose source was not read says "not checked again". The mark never changes a state: only a person closes a proposal. |
| SW-11 snapshot and loop | Built, tested | The brain's prompt gets no lines from the snapshot; it reads the live parts and the last snapshot's summary through `self_state`. The loop is driven by task and run events with a 15-minute gap; provider-health and setting changes do not feed it yet. The kept record leaves out the words of memories, the titles of goals and the character's description. |
| SW-12 Self page | Built, tested | Beside Status, shown only while the switch is on and to the Owner or an Admin. Six tabs: Overview (identity, system), Abilities, Memory, Work (with today's numbers), Thinking (decisions, reflections), Improvement (proposals with Accept / Dismiss, the last snapshot, Clear). The kept records are read again on the `self:event` push, which is sent for the loop's own snapshots and proposals too; the six live parts are read when a tab opens and on Refresh, not from events. English and Bangla. |

The engine side: `self_state` takes four more parts, all read-only: `decisions`, `reflections`,
`proposals` (the open ones) and `snapshot` (when the last one was kept and what it could not read).
There is no tool, action or argument with which the brain can write a record, accept or dismiss a
proposal, or take a snapshot; tests on both sides check this.

Reading `decisions` or `reflections` taints the turn (`taint.py` `SELF_RECORDS`), like reading a
background task's results: a task's goal or plan step may have been written after a web page was read,
so a shell command, a file change, a task start or screen typing after it asks first. The other parts
and `my_work` do not taint.

IPC added: `self:records`, `self:proposal-decide`, `self:snapshot-now` and the push `self:event`
(`docs/IPC_CHANNELS.md`).

### Tests

- The twelve questions of section 5, as tool-path tests on both sides: `tests/node/self-questions.test.js`
  (the real service, parts, store and schema answering the engine's request) and
  `jarvis-voice/tests/test_self_questions.py` (the tool asks for the right part and hands the record on,
  nulls included).
- The page's states (loading, off, locked, not allowed, failed, a part not read, nothing recorded):
  `src/renderer/features/self/SelfPage.test.tsx`.
- The three channels: `tests/node/self-handlers.test.js`.
- Totals of the last full run are in `docs/history/IMPLEMENTATION_STATUS.md` (task SA-01).

### Not verified

- **Nothing was tried by hand.** The Electron app was not started. No real conversation was held, so
  whether a model words these answers well is open (section 5).
- The page was never seen on a screen: its layout, the Bangla text in place and the top bar's fit
  with one more button are unchecked.
- The engine's new events (`self_fact`, the `self` part of "run") were tested with fakes only.
- Linux and macOS: not verified.
- Every threshold (20 records an hour, the 15-minute gap, 10 stale memories, the confidence rules) is
  a first value, not measured.

### Known gaps

- Who started a task does not reach the app, so decision records and reflections belong to the
  device, not to a person. While People is on they are still shown only to the Owner and Admins.
  Until the person is known, a task's words (goal, deadline, plan steps) are kept only when the
  person at the screen and the person last heard are both the Owner or an Admin; otherwise the
  record is written with a fixed sentence and "step 1", "step 2". This errs on the side of losing
  words: with speaker prints in use and nobody heard in the last 30 seconds, the Owner's own typed
  task is kept without its words too.
- The redaction finds shapes it knows (`self/redact.js` lists them, with Banglish and Bangla
  password and PIN sentences, card numbers and passwords in common commands added on 22 December).
  A secret with no known shape in a task's goal or plan step is still kept, redacted only as far
  as those rules reach.
- Retention runs only while the feature is on. Switching it off removes the rows past their time
  once; what is left stays until Clear (said in the Settings hint).
- A claim held back in a turn with no tool call is not reported (the engine sends no "run" event
  for such a turn). Approvals the app asks itself (mail, calendar, board pins) get no decision record.
- Events that arrive while the app is locked are dropped, so a task that ends while locked gets no
  reflection.
- The sentences inside a record (a proposal's title, a reflection's outcome) are fixed English
  sentences from the main process; the page shows them as stored, also in the Bangla interface.
- The Self page cannot be opened by voice or by the launcher (`show_screen` was left as it was).
