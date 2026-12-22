"""Intelligence plan I8: Git commands that destroy work always ask on screen.

safety.destructive_git classifies; agent.py `_review` asks through approval.APPROVALS whatever the
"Ask before irreversible actions" setting says. No Git is run: the "is this branch on a server"
check reads a repository's own files, built here in a temp folder.

Run (from jarvis-voice/):  python -m unittest discover -s tests -p "test_git_guard.py"
"""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import safety  # noqa: E402
from jarvis_voice.approval import DECLINED  # noqa: E402


def ps(command: str) -> dict[str, str]:
    return {"command": command}


def repo(root: str, branch: str = "main", *, upstream: bool = False, remote_ref: bool = False, packed: bool = False,
         detached: bool = False) -> str:
    """A repository's own files (no Git run): HEAD, config, and optionally where the branch is on a server."""
    git = os.path.join(root, ".git")
    os.makedirs(os.path.join(git, "refs", "remotes"), exist_ok=True)
    with open(os.path.join(git, "HEAD"), "w", encoding="utf-8") as handle:
        handle.write("0123456789abcdef0123456789abcdef01234567\n" if detached else f"ref: refs/heads/{branch}\n")
    config = "[core]\n\trepositoryformatversion = 0\n"
    if upstream:
        config += f'[branch "{branch}"]\n\tremote = origin\n\tmerge = refs/heads/{branch}\n'
    with open(os.path.join(git, "config"), "w", encoding="utf-8") as handle:
        handle.write(config)
    if remote_ref:
        target = os.path.join(git, "refs", "remotes", "origin", *branch.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "w", encoding="utf-8") as handle:
            handle.write("0123456789abcdef0123456789abcdef01234567\n")
    if packed:
        with open(os.path.join(git, "packed-refs"), "w", encoding="utf-8") as handle:
            handle.write(f"# pack-refs with: peeled fully-peeled sorted\n0123456789abcdef0123456789abcdef01234567 refs/remotes/origin/{branch}\n")
    return root


class Classifier(unittest.TestCase):
    def kind(self, command: str, tool: str = "PowerShell", cwd: str = "") -> str:
        return safety.destructive_git(tool, ps(command), cwd)

    def asks(self, commands, words: str, tool: str = "PowerShell") -> None:
        for command in commands:
            self.assertIn(words, self.kind(command, tool), command)

    def silent(self, commands, tool: str = "PowerShell") -> None:
        for command in commands:
            self.assertEqual(self.kind(command, tool), "", command)

    def test_reset_hard_and_clean(self):
        self.asks(("git reset --hard", "git reset --hard HEAD~3", r"git -C C:\work\proj reset --hard", "GIT.EXE reset --HARD origin/main"),
                  "uncommitted code changes")
        self.asks(("git clean -fd", "git clean -xdf", "git clean -f", "git clean --force -d", "cd repo; git clean -fdx"),
                  "Git does not track")

    def test_checkout_restore_switch_that_discard(self):
        self.asks(("git checkout -- .", "git checkout .", "git checkout -- src/app.py", "git checkout HEAD -- notes.txt",
                   "git checkout -f", "git checkout --force main", "git switch --discard-changes main", "git switch -f main",
                   "git restore .", "git restore src/app.py", "git restore --staged --worktree .", "git restore -SW .",
                   "git restore --source=HEAD~1 app.py"),
                  "uncommitted changes to files")

    def test_push_that_rewrites_or_deletes(self):
        self.asks(("git push --force", "git push -f origin main", "git push --force-with-lease", "git push origin +main",
                   "git push origin --delete old", "git push -d origin old", "git push origin :old", "git push --mirror",
                   "git push -uf origin main"),
                  "force push")

    def test_branch_delete_forced(self):
        self.asks(("git branch -D old", "git branch -D a b", "git branch --delete --force old", "git branch -f -d old",
                   "git branch -dD old", 'git branch -D "old one"'),
                  "branch")
        # -d deletes only a branch that is merged: Git itself refuses otherwise.
        self.silent(("git branch -d old", "git branch --delete old", "git branch -a", "git branch --list 'D*'", "git branch Dev"))

    def test_stash_drop_and_clear(self):
        self.asks(("git stash drop", "git stash drop stash@{1}", "git stash clear"), "stash")
        self.silent(("git stash", "git stash push -m wip", "git stash list", "git stash pop", "git stash apply"))

    def test_bash_too(self):
        self.asks(("git reset --hard && echo done", "cd /tmp/x && git checkout -- ."), "uncommitted", tool="Bash")

    def test_ordinary_git_does_not_ask(self):
        self.silent((
            "git status", "git log --oneline -5", "git diff", "git add -A", "git commit -m 'work'", "git pull --rebase",
            "git fetch --all", "git checkout main", "git checkout -b feature-f", "git switch -c topic", "git reset HEAD~1 --soft",
            "git reset --mixed", "git clean -n", "git clean --dry-run", "git restore --staged app.py", "git restore -S app.py",
            "git push", "git push origin main", "git push -u origin topic", "git push --follow-tags", "git push origin HEAD:main",
            "git merge topic", "git tag v1", "git remote -v", "git rebase --abort", "git rebase --continue", "git rebase --skip",
            "git checkout main && npm run build -- --watch",
            "Get-ChildItem . | Select-Object Name",
        ))

    def test_only_shell_tools(self):
        self.assertEqual(safety.destructive_git("Write", {"file_path": "x", "content": "git reset --hard"}), "")
        self.assertEqual(safety.destructive_git("Read", ps("git reset --hard")), "")
        self.assertEqual(safety.destructive_git("PowerShell", None), "")

    def test_summary_names_the_kind_and_the_command(self):
        self.assertEqual(safety.git_summary("PowerShell", ps("git   branch -D\n old")),
                         "Delete a Git branch that may hold work not merged anywhere: git branch -D old")
        self.assertEqual(safety.git_summary("PowerShell", ps("git status")), "")
        long = safety.git_summary("PowerShell", ps("git stash drop " + "x" * 400), limit=60)
        self.assertLessEqual(len(long.split(": ", 1)[1]), 60)
        self.assertTrue(long.endswith("…"))

    # ── review of I8: spellings that got past the ask ──

    def test_a_command_carried_over_lines_asks(self):
        # Backslash (Bash), backtick (PowerShell) and caret (cmd) before the line end join two lines into one command.
        for tool in ("Bash", "PowerShell"):
            self.asks(("git reset \\\n --hard", "git reset `\n --hard", "git reset \\\r\n    --hard HEAD~2", "git reset ^\n --hard"),
                      "uncommitted code changes", tool)
            self.asks(("git clean \\\n -fd", "git clean `\n -fd"), "Git does not track", tool)
            self.asks(("git push \\\n --force", "git push origin main `\n --force"), "force push", tool)
            self.asks(("git stash \\\n drop", "git stash `\n clear"), "stash", tool)
            self.asks(("git branch \\\n -D x", "git branch `\n -D x"), "branch", tool)
            self.asks(("git checkout \\\n -- .", "git \\\n checkout \\\n -f"), "uncommitted changes to files", tool)
        # Two commands on two lines stay two commands.
        self.silent(("git status\necho --hard", "git branch\necho -D", "git stash\necho drop"))

    def test_branch_delete_forced_with_two_flags(self):
        self.asks(("git branch -d -f x", "git branch -df x", "git branch -fd x", "git branch -d x -f", "git branch -d --force x",
                   "git branch --delete -f x", "git branch -f --delete x", "git branch -rdf origin/x"), "branch")
        self.silent(("git branch -d x", "git branch -d fix-f", "git branch -d -r origin/x", "git branch --delete merged",
                     "git branch --format=%(refname) -d x", "git branch -v", "git branch -f"))

    def test_checkout_of_a_path_without_the_dashes_asks(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "src"))
            os.makedirs(os.path.join(root, "sub", "docs"))
            for name in (os.path.join("src", "a.py"), "notes.txt", "main.py"):
                with open(os.path.join(root, name), "w", encoding="utf-8") as handle:
                    handle.write("x")
            for command in ("git checkout src/a.py", "git checkout src", "git checkout notes.txt", "git checkout HEAD src/",
                            "git checkout HEAD ./", "git checkout HEAD~1 notes.txt", "git checkout 'notes.txt'", "git checkout *.txt",
                            "git checkout --ours notes.txt", "git -C sub checkout docs", "cd sub; git checkout docs",
                            "git checkout \\\n src/a.py", "git checkout stash@{0} notes.txt"):
                for tool in ("Bash", "PowerShell"):
                    self.assertIn("uncommitted changes to files", self.kind(command, tool, root), command)
            # A branch, a tag or a commit: nothing of that name is in the folder.
            for command in ("git checkout main", "git checkout feature/x", "git checkout origin/main", "git checkout v1.2",
                            "git checkout -b src", "git checkout -B notes.txt origin/main", "git checkout -t origin/topic",
                            "git checkout --detach HEAD~1", "git checkout docs", "git checkout *.md", "git checkout",
                            "git checkout main && cat notes.txt", "git checkout main 2>err.log"):
                self.assertEqual(self.kind(command, "PowerShell", root), "", command)

    def test_checkout_never_looks_up_a_network_path(self):
        seen = []
        real = os.path.lexists
        os.path.lexists = lambda path: seen.append(path) or real(path)
        try:
            self.assertIn("uncommitted", self.kind(r"git checkout \\server\share\a.py", "PowerShell", ""))
            self.kind("git checkout topic", "PowerShell", r"\\server\share\repo")
            self.kind(r"git -C \\server\share\repo checkout topic", "PowerShell", "")
        finally:
            os.path.lexists = real
        self.assertEqual([path for path in seen if path.startswith(("\\\\", "//"))], [])

    def test_checkout_after_an_earlier_cd(self):
        with tempfile.TemporaryDirectory() as root:
            # The shell may be in another folder now: a word written like a file asks, a branch name does not.
            for command in ("git checkout src/a.py", "git checkout ./lib", "git checkout lib/", "git checkout README.md"):
                self.assertIn("uncommitted", safety.destructive_git("Bash", ps(command), root, True), command)
            for command in ("git checkout main", "git checkout feature/x", "git checkout -b topic"):
                self.assertEqual(safety.destructive_git("Bash", ps(command), root, True), "", command)


class Rebase(unittest.TestCase):
    """A rebase asks when the branch is on a server already, or when that cannot be told."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def folder(self, name: str) -> str:
        path = os.path.join(self.tmp.name, name)
        os.makedirs(path)
        return path

    def test_local_only_branch_does_not_ask(self):
        cwd = repo(self.folder("local"), "topic")
        self.assertIs(safety.git_branch_published(cwd), False)
        self.assertEqual(safety.destructive_git("PowerShell", ps("git rebase main"), cwd), "")
        self.assertEqual(safety.destructive_git("PowerShell", ps("git rebase -i HEAD~3"), cwd), "")

    def test_branch_with_an_upstream_asks(self):
        cwd = repo(self.folder("up"), "topic", upstream=True)
        self.assertIs(safety.git_branch_published(cwd), True)
        self.assertIn("rebase", safety.destructive_git("PowerShell", ps("git rebase main"), cwd))

    def test_branch_with_a_remote_tracking_ref_asks(self):
        loose = repo(self.folder("loose"), "feature/x", remote_ref=True)
        self.assertIs(safety.git_branch_published(loose), True)
        packed = repo(self.folder("packed"), "topic", packed=True)
        self.assertIs(safety.git_branch_published(packed), True)
        self.assertIn("rebase", safety.destructive_git("Bash", ps("git rebase origin/main"), packed))

    def test_a_subfolder_finds_its_repository(self):
        cwd = repo(self.folder("deep"), "topic", upstream=True)
        inner = os.path.join(cwd, "src", "pkg")
        os.makedirs(inner)
        self.assertIs(safety.git_branch_published(inner), True)

    def test_a_worktree_reads_the_shared_config(self):
        main = repo(self.folder("main"), "main")
        admin = os.path.join(main, ".git", "worktrees", "wt")
        os.makedirs(admin)
        with open(os.path.join(admin, "HEAD"), "w", encoding="utf-8") as handle:
            handle.write("ref: refs/heads/topic\n")
        with open(os.path.join(admin, "commondir"), "w", encoding="utf-8") as handle:
            handle.write("../..\n")
        with open(os.path.join(main, ".git", "config"), "a", encoding="utf-8") as handle:
            handle.write('[branch "topic"]\n\tremote = origin\n\tmerge = refs/heads/topic\n')
        tree = self.folder("wt")
        with open(os.path.join(tree, ".git"), "w", encoding="utf-8") as handle:
            handle.write(f"gitdir: {admin}\n")
        self.assertIs(safety.git_branch_published(tree), True)

    def test_cannot_tell_asks(self):
        nowhere = self.folder("plain")                       # not a repository
        self.assertIsNone(safety.git_branch_published(nowhere))
        self.assertIn("rebase", safety.destructive_git("PowerShell", ps("git rebase main"), nowhere))
        self.assertIn("rebase", safety.destructive_git("PowerShell", ps("git rebase main"), ""))   # no working folder known
        detached = repo(self.folder("detached"), detached=True)
        self.assertIsNone(safety.git_branch_published(detached))
        self.assertIn("rebase", safety.destructive_git("PowerShell", ps("git rebase main"), detached))

    def test_a_command_that_names_another_folder_asks(self):
        local = repo(self.folder("here"), "topic")
        for command in (r"git -C C:\other\repo rebase main", "cd ..\\other; git rebase main", "Set-Location x; git rebase main",
                        "git --git-dir=x/.git rebase main"):
            self.assertIn("rebase", safety.destructive_git("PowerShell", ps(command), local), command)

    def test_git_dir_set_in_the_command_asks(self):
        local = repo(self.folder("env"), "topic")
        other = repo(self.folder("other"), "topic", upstream=True)
        self.assertEqual(safety.destructive_git("Bash", ps("git rebase -i HEAD~3"), local), "")
        for tool, command in (("Bash", f"GIT_DIR={other}/.git git rebase -i HEAD~3"),
                              ("Bash", f"export GIT_WORK_TREE={other}; git rebase main"),
                              ("Bash", f"env GIT_COMMON_DIR={other}/.git git rebase main"),
                              ("PowerShell", f"$env:GIT_DIR='{other}/.git'; git rebase -i HEAD~3"),
                              ("PowerShell", f"$env:GIT_WORK_TREE = '{other}'; git rebase main")):
            self.assertIn("rebase", safety.destructive_git(tool, ps(command), local), command)

    def test_after_an_earlier_cd_a_rebase_asks(self):
        local = repo(self.folder("moved"), "topic")
        self.assertEqual(safety.destructive_git("Bash", ps("git rebase main"), local), "")
        self.assertIn("rebase", safety.destructive_git("Bash", ps("git rebase main"), local, True))
        self.assertEqual(safety.destructive_git("Bash", ps("git rebase --continue"), local, True), "")
        self.assertIn("rebase", safety.git_summary("Bash", ps("git rebase main"), local, moved=True))
        for tool, command in (("Bash", "cd ../other && ls"), ("PowerShell", "Set-Location ..\\other"), ("PowerShell", "pushd x"),
                              ("Bash", "popd")):
            self.assertTrue(safety.shell_moves(tool, ps(command)), command)
        for tool, command in (("Bash", "git status"), ("PowerShell", "Get-ChildItem ."), ("Write", "cd x"), ("Bash", "")):
            self.assertFalse(safety.shell_moves(tool, ps(command)), command)

    def test_steps_of_a_running_rebase_do_not_ask(self):
        cwd = repo(self.folder("mid"), "topic", upstream=True)
        for command in ("git rebase --abort", "git rebase --continue", "git rebase --skip", "git rebase --quit"):
            self.assertEqual(safety.destructive_git("PowerShell", ps(command), cwd), "", command)


class FakeChannel:
    def __init__(self):
        self.sent = []

    def __call__(self, message):
        self.sent.append(message)
        return True


class BrainAsks(unittest.TestCase):
    """agent.py's PreToolUse decision: a destructive Git command asks with the irreversible setting OFF."""

    def setUp(self):
        try:
            from jarvis_voice import agent
        except ImportError as error:  # pragma: no cover: runtime without the SDK
            self.skipTest(f"Claude Agent SDK missing: {error}")
        from jarvis_voice import approval

        self.agent, self.approval = agent, approval
        self.saved = (approval.APPROVALS._send, approval.APPROVALS._timeout)
        self.channel = FakeChannel()
        approval.APPROVALS._send, approval.APPROVALS._timeout = self.channel, 0.05
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def tearDown(self):
        if hasattr(self, "saved"):
            self.approval.APPROVALS._send, self.approval.APPROVALS._timeout = self.saved

    def brain(self, cwd: str = ".", on: bool = False):
        async def listener(*_args, **_kwargs):
            return None

        config = self.agent.AgentConfig(model="m", system_prompt="s", env={}, cwd=cwd, voice=False, approve_irreversible=on)
        return self.agent.AgentBrain(config, listener=listener)

    def test_setting_off_still_asks_and_no_answer_refuses(self):
        for command in ("git reset --hard", "git clean -fd", "git checkout -- .", "git branch -D old", "git stash clear"):
            self.channel.sent.clear()
            allowed, message = asyncio.run(self.brain()._review("PowerShell", ps(command)))
            self.assertFalse(allowed, command)
            self.assertEqual(message, DECLINED)
            self.assertEqual(len(self.channel.sent), 1, command)
            self.assertIn(command, self.channel.sent[0]["summary"])

    def test_force_push_is_asked_once_as_a_git_question(self):
        allowed, _message = asyncio.run(self.brain()._review("PowerShell", ps("git push --force origin main")))
        self.assertFalse(allowed)
        self.assertEqual(len(self.channel.sent), 1)                       # not once for Git and once for the send
        self.assertIn("force push", self.channel.sent[0]["summary"])

    def test_approved_runs(self):
        brain = self.brain()

        async def scenario():
            ask = asyncio.ensure_future(brain._review("PowerShell", ps("git reset --hard")))
            for _ in range(50):
                await asyncio.sleep(0.001)
                if self.channel.sent:
                    break
            self.approval.APPROVALS.resolve(self.channel.sent[0]["id"], True)
            return await ask

        self.assertEqual(asyncio.run(scenario()), (True, ""))

    def test_ordinary_git_runs_without_asking(self):
        brain = self.brain()
        for command in ("git status", "git commit -m 'work'", "git checkout main", "git stash", "git branch -d merged"):
            self.assertEqual(asyncio.run(brain._review("PowerShell", ps(command))), (True, ""), command)
        self.assertEqual(self.channel.sent, [])

    def test_rebase_of_a_pushed_branch_asks_and_of_a_local_branch_does_not(self):
        local = os.path.join(self.tmp.name, "local")
        pushed = os.path.join(self.tmp.name, "pushed")
        os.makedirs(local)
        os.makedirs(pushed)
        repo(local, "topic")
        repo(pushed, "topic", upstream=True)
        self.assertEqual(asyncio.run(self.brain(local)._review("PowerShell", ps("git rebase main"))), (True, ""))
        self.assertEqual(self.channel.sent, [])
        allowed, _message = asyncio.run(self.brain(pushed)._review("PowerShell", ps("git rebase main")))
        self.assertFalse(allowed)
        self.assertIn("rebase", self.channel.sent[0]["summary"])

    def test_spellings_from_the_review_ask(self):
        for command in ("git reset \\\n --hard", "git branch -d -f old", "git branch -df old", "git push `\n --force"):
            self.channel.sent.clear()
            allowed, _message = asyncio.run(self.brain()._review("PowerShell", ps(command)))
            self.assertFalse(allowed, command)
            self.assertEqual(len(self.channel.sent), 1, command)

    def test_a_cd_in_an_earlier_command_makes_a_later_rebase_ask(self):
        local = os.path.join(self.tmp.name, "local")
        os.makedirs(local)
        repo(local, "topic")
        brain = self.brain(local)
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("git rebase main"))), (True, ""))
        self.assertEqual(asyncio.run(brain._review("PowerShell", ps("cd ..; Get-ChildItem"))), (True, ""))
        self.assertEqual(self.channel.sent, [])
        allowed, _message = asyncio.run(brain._review("PowerShell", ps("git rebase main")))
        self.assertFalse(allowed)
        self.assertIn("rebase", self.channel.sent[0]["summary"])


if __name__ == "__main__":
    unittest.main()
