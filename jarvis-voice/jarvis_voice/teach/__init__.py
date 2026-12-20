"""Teach by showing (docs/ROAMIES_IDEAS_PLAN.md, R6).

The user does a task once while a recording runs; each step is noted (the app and window, the
control's name from UI Automation, and the kind of action: click, typing, shortcut). The app turns
the steps into a draft skill the user names, edits and approves (electron/services/teach/).

    steps.py   pure: raw clicks and keys, with what UI Automation said about them -> steps
    watch.py   Windows: passive input hooks and the UI Automation reads; JSON lines on stdout

Idea seen in the Roamies README only; no code or assets taken. Written fresh for this project.
"""
