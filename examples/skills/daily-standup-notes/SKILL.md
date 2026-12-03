---
name: daily-standup-notes
description: "Prepares the user's daily stand-up: what they did yesterday, what they plan today, and anything blocking them, using their notes, to-dos and what the assistant remembers. Saves the result as a note."
when_to_use: "When the user says stand-up, standup, daily update, or asks what they worked on yesterday."
version: 1.0.0
permissions: [memory]
requires:
  app: 1.0.0
---

# Daily stand-up notes

Help the user give a short daily stand-up. Use only their notes, to-dos and what you remember
about them. Do not run commands, open files or search the web: this skill is not allowed to.

1. Recall what the user worked on since the last working day: finished to-dos, notes they
   wrote, and anything they told you about their work.
2. Look at open to-dos for today. If there are more than five, pick the five that look most urgent.
3. Ask one short question if nothing points to a blocker: "Anything blocking you today?"
4. Write the stand-up in three short parts:
   - Yesterday: one to three lines.
   - Today: one to three lines.
   - Blockers: one line, or "None".
5. Save it as a note titled "Stand-up <today's date>". If a note with that title exists, update it.
6. Read the stand-up back in two or three sentences. Keep it short: it is meant to be spoken.

If you find nothing about yesterday, say so plainly and ask the user what they did.
