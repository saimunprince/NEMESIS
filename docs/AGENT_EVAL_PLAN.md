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
