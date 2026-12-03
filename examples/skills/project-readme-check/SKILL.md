---
name: project-readme-check
description: "Reads a project's README and checks it against a short list: what the project is, how to install, how to run, how to test, and the licence. Reports what is missing; changes nothing."
when_to_use: "When the user asks to check, review or improve a README, or asks whether a project is documented well enough."
version: 1.0.0
permissions: [read_files]
requires:
  app: 1.0.0
---

# Project README check

You may only read files. Do not edit, create or delete anything, and do not run commands:
this skill is not allowed to. If the user wants the README changed, give them the text to add.

1. Ask which project folder to check if the user has not said.
2. Find the README in that folder (README.md, README.rst, README.txt or README, any case).
   If there is none, say so and stop.
3. Read it, and the files listed in checklist.md next to this file.
4. Check each item in checklist.md. For each one, note "present", "thin" or "missing".
5. Glance at the project folder for hints the README should mention: package.json scripts,
   requirements.txt or pyproject.toml, a tests folder, a LICENSE file.
6. Reply with:
   - one sentence on the overall state,
   - the missing or thin items, most important first, each with one line of suggested text.

Keep the spoken part to three sentences; put the full list in a panel if the app offers one.
