"""Background tasks: long jobs that run in their own Claude Agent SDK session.

    store.py   task.json + transcript.jsonl per task (Documents/Jarvis Data/tasks/<id>/)
    agents.py  Markdown agent definitions (shipped + user overrides)
    guard.py   what a task agent may touch (read-only + web, confined to its folder)
    runner.py  scheduler: budgets, stop / finish-early / steering, resume after a restart
    tools.py   the brain's tools: start_task, task_status, stop_task, steer_task

Kept free of heavy imports at package level so tests and the engine boot stay light.
"""
