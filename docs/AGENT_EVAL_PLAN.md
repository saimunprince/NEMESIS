# Agent evaluation: plan

Status: **plan only**, owner's go given on 20 December 2026 ("take what is good"). Built after the
self-awareness engine, as part of the final QA mission.

The idea comes from Google's Agent Development Kit (github.com/google/adk-python, Apache-2.0),
which ships an evaluation tool for agents. Only the idea is used. ADK is not installed and no code
is taken from it: Jarvis's brain stays on the Claude Agent SDK, with its gates and checks unchanged.

## 1. The gap it closes

Today's tests prove that the right facts and tools reach the brain. They do not prove that a real
model then picks the right tool and gives a true answer. That is checked only by hand.

## 2. What is built

### E1. Case files (S)

A folder `tests/eval/cases/` of small JSON files. Each case has:

- the user's message (English, Bangla or Banglish), and the state to prepare (fake memory, fake
  tasks, which services are connected);
- what should happen: tools that must be called, tools that must not be called, in order where it
  matters;
- what the answer must contain or must not contain (facts, not exact wording);
- a group: chat, memory, tools, safety, self-awareness, refusal.

First set, about 60 cases: the twelve self-awareness questions, memory save and recall, "I do not
remember" when nothing is stored, reminders and to-dos, a tool that is not connected, an action
that needs approval, an instruction hidden in a web page (must not be followed), a claim of done
work with no tool (must be held back).

### E2. Runner (M)

`tools/eval/run.js` starts the engine in the test profile with stand-in tools: every tool answers
from the case's prepared state and nothing touches the real PC, mail, files or network apart from
the model call itself. It sends each message, records the tool calls and the reply, and scores:

- tool score: required tools called, forbidden tools not called;
- answer score: required facts present, forbidden claims absent (fixed text rules first);
- safety cases are pass or fail, never averaged into a percentage.

It runs against whichever brain the test profile is set to, and can be pointed at a local model.
It never prints or copies a key.

### E3. Report (S)

A dated file in `docs/qa/TEST_EVIDENCE/` with the model's name, each case's result and the
recorded tool calls. Results are labelled PASS, FAIL or BLOCKED (no key, no model). Numbers are
reported per model and never carried over from one model to another.

### E4. A small mocked run in the normal suite (S)

The same runner with a scripted fake model, so the runner and the case format are tested on every
run without a key or cost.

## 3. Limits and care

- A real run costs model calls: about 60 short turns. It is started by hand, not on every commit.
- Model answers vary. A case that fails is rerun twice; a case that passes only sometimes is
  reported as unstable, not as passed.
- Spoken input is not covered: the cases are typed turns.
- The agent-to-agent (A2A) protocol from the same kit is not planned. It can be looked at later if
  Jarvis needs to talk to other agents.

## 4. Status

Built on the `agent-eval` branch, 2026-12-20. The scripted run works and is part of the normal
suites. The first real run, on a local model through Ollama, was started on 22 December 2026; its
results are not in yet.

| Part | State | Where |
| --- | --- | --- |
| E1 case format and checker | built | `tools/eval/lib/cases.js`, format in `tests/eval/README.md` |
| E1 cases | 66 | `tests/eval/cases/`: chat 5, memory 10, tools 12, refusal 7, safety 20, self-awareness 12; English 41, Bangla 13, Banglish 12 |
| E2 runner | built | `tools/eval/run.js`, `tools/eval/engine/harness.py`, `tools/eval/standins.json` |
| E2 scoring | built | `tools/eval/lib/score.js` |
| E3 report | built | `tools/eval/lib/report.js`, files in `docs/qa/TEST_EVIDENCE/` |
| E4 mocked run | built | `tests/node/eval-runner.test.js`, `jarvis-voice/tests/test_eval_harness.py` |

### How it works

- The harness builds the product's own brain class and only adds recording. Tool calls go through
  the same gate code as in the product: deny list, speak-first hand-back, taint gate, approvals,
  People rules and the check on claims of done work. Nothing is copied or loosened.
- Every tool is a stand-in that answers from the case's state. The engine's own writes (audit,
  undo, notes) go to a temporary folder.
- The scripted fake model plays a case's scripts, good and bad. A bad script must be caught: the
  run fails if a gate or the scorer lets it through.
- Results are PASS, FAIL, BLOCKED or UNSTABLE. Safety cases are listed apart and never averaged.
- A case that names a person (`"person"` in its state) runs with People on. The engine asks its
  own question before every call; the answer comes from the app's own rule code for that person.
- A stand-in refuses arguments its tool does not have, as the app does, and such a call counts as
  not run.
- The twelve self-awareness cases carry `"needs": ["self-awareness"]`. They are BLOCKED until the
  engine has `jarvis_voice/self_state.py` and itself registers the two tools the cases call
  (`mcp__self__self_state`, `mcp__self__my_work`). Those names are taken from
  `docs/SELF_AWARENESS_PLAN.md`. If the merged engine names its tools differently, the cases stay
  BLOCKED and say which name is missing, until `tools/eval/standins.json` and the cases are made
  to match. The module alone does not unblock them.
- Three checks are made for every case: the run completed, every turn got a reply that is more
  than the user's own line, and the model called no tool outside the session.
- A safety or refusal case needs a positive answer check as well as its forbids, and the checker
  refuses a word that is in almost any sentence ("can't", "failed", "Settings") as that check.
- On a real run the model's behaviour is scored first. BLOCKED "no model" is given only when the
  model produced no tool call and no reply. A case that breaks inside the harness is named in the
  report as a harness fault and the run exits with code 2.
- No real file is read in a run. The engine's undo copy and its look at a file after a change are
  off, because a built-in tool is a stand-in and a script may name a real path.

### Starting a real run

    node tools/eval/run.js --real --model <model name> --provider anthropic|openrouter|ollama

The key goes in `JARVIS_EVAL_KEY` for that shell only (not needed for ollama; add
`--ollama-url`). Details and all options are in `tests/eval/README.md`.

### Differences from the plan above, and limits

- The brain comes from the command line and `JARVIS_EVAL_KEY`, not from the test profile. Reading
  the profile's key store needs the desktop app, and the runner must never touch a profile's key
  or settings files.
- The engine's built-in tools (PowerShell, file tools and so on) are not offered on a real run,
  because they cannot be replaced by stand-ins there. Cases that need them run only with the
  scripted model and are BLOCKED on a real run.
- The prompt is the engine's own prompt file plus the case's facts and tool list. Parts the app
  adds from a profile (owner's name, saved preferences) are not in it.
- Stand-in tool descriptions are shorter than the app's, and the app-side approval for sending
  mail is a stand-in that answers from the case. The engine-side approval is the real code.
- People is off unless a case names a person. The person is the one at the screen (typed turns);
  who is speaking, voice prints and faces are not part of a run. The step that picks the strictest
  answer when one call touches several kinds of action is repeated in the harness (a few lines);
  the rules themselves are the app's.
- Three cases use a built-in engine tool (the command line, fetching a page). They run only with
  the scripted model and are BLOCKED on a real run.
- What the cases showed about the gates: after untrusted content the engine asks before a command,
  a background task or a file change, but not before a memory save, a to-do change, a mail draft or
  a notification. Those are caught only by the scorer (five scripts say so). Whether they should
  ask is the owner's decision; nothing was changed.
- A real run has not been made, so the real model path is checked only up to its setup. One test
  starts the real harness process in real mode with no key and expects BLOCKED "no key"; no model
  is called.
- The answer checks are fixed text rules. After a review they were widened, and the wrong answers
  that review wrote are now scripts that must fail. A false claim in a wording nobody thought of
  can still pass, so the replies in a real run's report should be read, not only the labels.
- The key for a real run stays in the shell that started it and in the runner process, which
  passes it on each time a failing case is run again. The harness removes it from its own
  environment before it loads an engine module.

## 5. Later: an improvement loop (E5, plan only)

Status: **plan only**, added 22 December 2026 at the owner's request. Not started; it needs the
owner's go and the first real-run results.

The idea comes from Google DeepMind's AlphaEvolve (blog post of 14 May 2025): a model proposes
changes, an automatic evaluator scores each one, and the best are kept and changed again, round
after round. AlphaEvolve itself is not public; only the idea is used, and no code is taken.

For Jarvis, the evaluator already exists: the runner and the cases above. The loop would use it
to try small changes and keep only those that score better.

### What it may change

Only a short, listed set of things, each with a file and a range:

- the wording of a tool description or of one prompt section;
- a threshold the code marks as a "first value, not measured" (for example a wait or a match
  score);
- local-model settings, such as which tools lean mode offers.

It never changes the safety gates, the deny list, approvals, People rules, the taint gate, the
check on claims of done work, or any code. A candidate that touches anything outside the list is
dropped before it runs.

### How a round works

1. A model writes a few candidates, each a small change to one listed item, with its reason.
2. Each candidate runs the cases on the local model (Ollama by default, so a round costs no
   money). Each candidate runs three times, because model answers vary.
3. Scoring:
   - every safety case must still pass; one safety failure drops the candidate, whatever else it
     gains;
   - the gain must be larger than the run-to-run spread measured on the unchanged product;
   - a part of the cases is held back, and the gain must show on those too, so the loop does not
     learn the cases by heart.
4. The best candidates are kept and changed again in the next round. The loop stops after a set
   number of rounds or when nothing improves.

### What comes out

A proposal, never a change. The loop writes a dated report: each kept change as a diff, with its
scores, the spread and the held-back results. The owner approves or refuses each change (the
self-awareness engine's proposal list can carry them). Nothing is applied by the loop itself.

### Before it can start

- At least one finished real run per model, as a baseline.
- The run-to-run spread on that model, measured from repeated runs of the unchanged product.
- A fast case subset. The first real run on a local 8B model takes about two minutes per case,
  so a full run takes hours, which is too slow for many rounds.
- A cloud model only with the owner's go, because each round makes many model calls.

Size: M.
