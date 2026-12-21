"""The installed apps on this PC: one list and one way of finding an app by the name a person says.

Every part of the engine that finds or opens an app reads it here: lean mode's `open` tool
(lean.py), the window tools' `launch_app` (windows_tools.py) and the Linux window tools
(linux_windows.py). What the list is depends on the OS; how a name is matched does not.

  - Windows   Start menu shortcuts (all users, then the user's own), Store apps from the registry,
              and Windows' own apps that have no shortcut of their own name (BUILTINS, system_apps).
  - Linux     the desktop's launcher entries (.desktop files: the user's, the system's, Flatpak and
              Snap), as the app grid shows them, with the names in the person's language, the kind
              (GenericName), the keywords, the file id and the program as other names.
  - macOS     the .app bundles in /Applications, /System/Applications and ~/Applications.

pick_app() is the one matcher: the app's own name said exactly, then another name of an app said
exactly, then a whole word of a name, then any part of one. Each catalog also says why an app is
not started (its refusal): command shells, terminals, script hosts and uninstallers.
"""

from __future__ import annotations

import configparser
import os
import re
import shlex
import time
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Protocol

from jarvis_voice import hostos

KEEP_SECS = 60.0       # the app list is read again after this long
MAX_NAME_CHARS = 80    # a longer "name" is not an app's name
_WALK_DEPTH = 3        # launcher folders may hold sub-folders (kde4/, wine/); not deeper than this


# ── Names ────────────────────────────────────────────────────────────────────


def leaf(path: str) -> str:
    """The last part of a path written either way (C:\\x\\a.exe or /usr/bin/a)."""
    return re.split(r"[\\/]", str(path or ""))[-1]


def stem(path: str) -> str:
    """A program's name without folder and without ".exe", lower case."""
    name = leaf(path).lower()
    return name[:-4] if name.endswith(".exe") else name


def normalise(text: Any) -> str:
    """Lower case, letters and digits only, single spaces: "Google  Chrome!" -> "google chrome"."""
    return " ".join(re.sub(r"[^\w]+", " ", str(text or "").casefold()).replace("_", " ").split())


@dataclass(frozen=True)
class App:
    name: str            # what it is called in the Start menu / app grid / Applications folder
    kind: str            # "shortcut" | "store" | "system" | "builtin" | "path" | "desktop" | "mac"
    target: str          # what is started: the .lnk, "shell:AppsFolder\\<id>", the .exe, the .desktop file, the .app
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class Shortcut:
    target: str          # the program it starts ("" when the file does not say)
    arguments: str
    advertised: bool     # an installer-managed (Windows Installer "advertised") shortcut


# ── The matcher ──────────────────────────────────────────────────────────────


def pick_app(apps: Iterable[App], query: Any) -> tuple[App | None, list[App]]:
    """(the one app the name means, or None; the candidates when it is not one)."""
    wanted = normalise(query)
    if not wanted:
        return None, []
    tiers: dict[int, list[App]] = {4: [], 3: [], 2: [], 1: []}
    for app in apps:
        best = 0
        for name in (app.name, *app.aliases):
            text = normalise(name)
            if not text:
                continue
            if text == wanted:
                # The app's own name beats another app's alias ("Text Editor" vs an editor whose kind is "Text Editor").
                best = max(best, 4 if name == app.name else 3)
            elif f" {wanted} " in f" {text} ":
                best = max(best, 2)
            elif wanted in text:
                best = max(best, 1)
        if best:
            tiers[best].append(app)
    for score in (4, 3, 2, 1):
        found = tiers[score]
        if found:
            # One name in two places (the all-users and the user's Start menu): the first one.
            unique: dict[str, App] = {}
            for app in found:
                unique.setdefault(normalise(app.name), app)
            choices = list(unique.values())
            return (choices[0], choices) if len(choices) == 1 else (None, choices)
    return None, []


def best_app(apps: Iterable[App], query: Any) -> App | None:
    """The app a name means, choosing when several fit: the shortest name of the best tier.

    For callers that cannot ask back (lean mode's `open`); launch_app lists the candidates instead.
    """
    if len(" ".join(str(query or "").split())) > MAX_NAME_CHARS:
        return None
    app, candidates = pick_app(apps, query)
    if app is not None or not candidates:
        return app
    return min(candidates, key=lambda one: len(one.name))


# ── What is never started ────────────────────────────────────────────────────

# Programs that are never started as an app: command shells, script hosts, installers and registry
# editors. They run whatever command line they are given; the brain has the reviewed shell tool
# for that. A first list, not exhaustive.
SHELL_PROGRAMS = frozenset({
    "cmd", "powershell", "powershell_ise", "pwsh", "wt", "windowsterminal", "openconsole", "conhost",
    "bash", "sh", "wsl", "wslhost", "ubuntu", "debian", "kali", "python", "pythonw", "py", "pyw", "node",
    "wscript", "cscript", "mshta", "rundll32", "regsvr32", "msiexec", "regedit", "reg", "schtasks", "certutil",
    "bitsadmin", "forfiles", "hh", "msbuild", "installutil", "cmstp",
    # Terminals and shells that come with other software (Git for Windows, Cygwin / MSYS2, ConEmu …).
    "git-bash", "git-cmd", "mintty", "conemu", "conemu64", "cmder", "alacritty", "wezterm", "wezterm-gui", "kitty",
    "tabby", "hyper", "fluentterminal", "far", "busybox", "zsh", "fish", "nu", "tcc", "tcmd", "clink",
    # Remote shells and database command lines: a window that runs what is typed into it.
    "ssh", "putty", "kitty_portable", "plink", "telnet", "mysql", "mysqlsh", "psql", "sqlite3", "sqlcmd", "mongo", "mongosh",
    "redis-cli",
    # Script and language hosts that open a prompt when started bare.
    "perl", "ruby", "irb", "php", "lua", "deno", "bun", "jshell", "rterm", "rscript", "ipython", "jupyter",
})
# Program-name patterns of the same kinds (versions and variants: python3.12, pythonw3, pwsh-preview,
# powershell_ise, git-bash, msys2-cmd, node18 …). A first list, not exhaustive.
_SHELL_STEM = re.compile(
    r"^(?:pythonw?\d*(?:\.\d+)*w?|pwsh(?:-preview)?|powershell.*|node\d*|perl\d*(?:\.\d+)*|ruby\d*|php\d*|"
    r"lua\d*(?:\.\d+)*|bash|.*-bash|.*-cmd|.*-shell|.*-terminal)$"
)
# Words in an app's own name that mark a shell, terminal or command line ("Git Bash", "Git CMD",
# "MySQL 8.4 Command Line Client", "Developer Command Prompt", "Ubuntu on Windows Terminal").
_SHELL_NAME = re.compile(r"\b(?:cmd|bash|shell|powershell|terminal|console|command (?:line|prompt))\b")
# Store packages that are shells or script hosts (matched in the package name). A first list.
SHELL_PACKAGES = ("windowsterminal", "powershell", "python", "ubuntu", "debian", "kali", "opensuse", "wsl", "nodejs")


def is_shell_program(program: str) -> bool:
    """A command shell, terminal, remote shell or script host, by its program file's name."""
    name = stem(program)
    return name in SHELL_PROGRAMS or bool(_SHELL_STEM.match(name))


def shell_by_name(name: str) -> bool:
    """An app whose own name says it is a shell, terminal or command line."""
    return bool(_SHELL_NAME.search(" ".join(str(name or "").casefold().replace("_", " ").replace("-", " ").split())))


def is_uninstaller(name: str, program: str = "") -> bool:
    words = normalise(name)
    name_of_program = stem(program)
    return "uninstall" in words.replace(" ", "") or name_of_program.startswith("unins") or name_of_program.startswith("uninstall")


def inside(path: str, folders: Iterable[str]) -> bool:
    """`path` is inside one of `folders`, by its name and by where it really leads (links followed)."""
    if not path:
        return False
    for folder in folders:
        if not folder:
            continue
        try:
            ok = True
            for resolve in (os.path.abspath, os.path.realpath):
                target, root = os.path.normcase(resolve(path)), os.path.normcase(resolve(folder))
                if os.path.commonpath([target, root]) != root:
                    ok = False
                    break
            if ok:
                return True
        except (ValueError, OSError):
            continue
    return False


_DOWNLOADS = re.compile(r"[\\/](?:downloads|inetcache|temporary internet files|content\.outlook)(?:[\\/]|$)", re.I)


def from_risky_folder(path: str) -> bool:
    """A program in Downloads, a browser / mail cache or the temp folder: not an installed app."""
    temp = os.environ.get("TEMP", "") or os.environ.get("TMP", "")
    return bool(_DOWNLOADS.search(str(path or ""))) or (bool(temp) and inside(path, [temp]))


def shortcut_refusal(app: App, shortcut: Shortcut | None) -> str:
    """Why a Start menu shortcut is not started — "" when it may be."""
    if shortcut is None:
        return f'"{app.name}" is not a shortcut Jarvis can read'
    if shell_by_name(app.name):
        return f'"{app.name}" is a command shell, terminal or command line by its name; launch_app does not start those'
    target = shortcut.target
    if not target:
        if shortcut.advertised:
            return ""  # installer-managed (Office and the like): Windows itself finds the program
        return f'Jarvis cannot tell what the shortcut "{app.name}" starts'
    if is_shell_program(target):
        return f'"{app.name}" starts {leaf(target)}, a command shell or script host; launch_app does not start those'
    if is_uninstaller(app.name, target):
        return "launch_app does not start uninstallers"
    if not target.lower().endswith(".exe"):
        return f'"{app.name}" does not start a program (it opens {leaf(target) or "something else"})'
    if from_risky_folder(target):
        return f'"{app.name}" starts a program from a download or temporary folder'
    return ""


def store_refusal(app: App) -> str:
    folded = app.target.casefold()
    if any(word in folded for word in SHELL_PACKAGES) or shell_by_name(app.name) or any(shell_by_name(a) for a in app.aliases):
        return f'"{app.name}" is a command shell or script host; launch_app does not start those'
    return ""


def app_refusal(app: App, catalog: "Catalog | None") -> str:
    """Why an app found in the list is not started — "" when it may be. The one refusal that
    launch_app (windows_tools.py) and lean mode's `open` (lean.py) both use, on every OS."""
    if is_uninstaller(app.name):
        return "launch_app does not start uninstallers"
    if app.kind == "shortcut":
        return shortcut_refusal(app, catalog.shortcut(app.target) if catalog is not None else None)
    if app.kind == "store":
        return store_refusal(app)
    if app.kind in ("desktop", "mac"):   # a Linux launcher entry / a macOS app bundle
        if catalog is None:
            return f'Jarvis cannot check what "{app.name}" starts'
        return catalog.refusal(app)
    return ""   # "builtin" / "system": the fixed lists in this file


class Catalog(Protocol):
    def apps(self) -> list[App]: ...
    def shortcut(self, path: str) -> Shortcut | None: ...
    def exists(self, path: str) -> bool: ...
    def refusal(self, app: App) -> str: ...


class _Kept:
    """The app list read from disk once, and again after `keep_secs`."""

    def __init__(self, keep_secs: float = KEEP_SECS, clock: Callable[[], float] = time.monotonic) -> None:
        self._keep = keep_secs
        self._clock = clock
        self._cached: list[App] = []
        self._at = -1.0

    def apps(self) -> list[App]:
        now = self._clock()
        if self._at < 0 or now - self._at > self._keep:
            self._cached = self._load()
            self._at = now
        return list(self._cached)

    def _load(self) -> list[App]:
        raise NotImplementedError

    def shortcut(self, path: str) -> Shortcut | None:
        return None

    def exists(self, path: str) -> bool:
        return os.path.isfile(path)


# ── Windows ──────────────────────────────────────────────────────────────────

# Windows' own apps that have no Start menu shortcut of their own name: what to start for each name.
BUILTINS = {
    "notepad": "notepad.exe", "calculator": "calc.exe", "calc": "calc.exe", "paint": "mspaint.exe",
    "file explorer": "explorer.exe", "explorer": "explorer.exe", "files": "explorer.exe",
    "task manager": "taskmgr.exe", "settings": "ms-settings:", "windows settings": "ms-settings:",
    "snipping tool": "ms-screenclip:", "camera": "microsoft.windows.camera:", "clock": "ms-clock:",
}


def builtin_app(name: Any) -> App | None:
    """One of Windows' own apps by a name people say for it ("calc", "file explorer"), or None."""
    key = " ".join(str(name or "").lower().split())
    target = BUILTINS.get(key)
    return App(name=" ".join(str(name).split()), kind="builtin", target=target) if target else None


def start_menu_dirs() -> list[str]:
    """The all-users Start menu first, then the user's own."""
    out = []
    for base in (os.environ.get("ProgramData", ""), os.environ.get("APPDATA", "")):
        if base:
            out.append(os.path.join(base, "Microsoft", "Windows", "Start Menu", "Programs"))
    return out


def program_dirs() -> list[str]:
    """Program Files (both) — the Windows apps folder (WindowsApps) lies inside it."""
    found: list[str] = []
    for key in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"):
        value = os.environ.get(key, "")
        if value and os.path.normcase(value) not in {os.path.normcase(v) for v in found}:
            found.append(value)
    return found


def windows_apps_dirs() -> list[str]:
    return [os.path.join(folder, "WindowsApps") for folder in program_dirs()]


def start_menu_shortcuts(dirs: list[str] | None = None) -> list[App]:
    """Every Start menu shortcut (.lnk) under `dirs` (default: the Start menu), uninstallers left out."""
    found: list[App] = []
    for root in start_menu_dirs() if dirs is None else dirs:
        for folder, _subdirs, files in os.walk(root):
            for name in sorted(files):
                if not name.lower().endswith(".lnk"):
                    continue
                title = name[:-4]
                if is_uninstaller(title):
                    continue
                found.append(App(name=title, kind="shortcut", target=os.path.join(folder, name)))
    return found


def system_apps() -> list[App]:
    """Windows' own apps whose Start menu entry names no program file (a shell item): a fixed list."""
    windir = os.environ.get("WINDIR") or os.environ.get("SystemRoot") or ""
    if not windir:
        return []
    return [App(name="File Explorer", kind="system", target=os.path.join(windir, "explorer.exe"), aliases=("Explorer",))]


def _camel_words(text: str) -> str:
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text)


class WindowsApps(_Kept):
    """The installed apps: Start menu shortcuts and Store apps. Read from disk and the registry; kept a minute."""

    _PACKAGES = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages"

    def _load(self) -> list[App]:
        return [*system_apps(), *start_menu_shortcuts(), *self._store()]

    def shortcut(self, path: str) -> Shortcut | None:
        from jarvis_voice.windows_tools import read_shortcut  # the .lnk reader lives with the Win32 layer

        return read_shortcut(path)

    def refusal(self, app: App) -> str:
        if app.kind == "shortcut":
            return shortcut_refusal(app, self.shortcut(app.target))
        if app.kind == "store":
            return store_refusal(app)
        return ""

    @staticmethod
    def _shortcuts() -> list[App]:
        return start_menu_shortcuts()

    def _store(self) -> list[App]:
        if not hostos.on_windows():
            return []
        import winreg

        found: dict[str, App] = {}
        allowed = windows_apps_dirs()
        try:
            packages = winreg.OpenKey(winreg.HKEY_CURRENT_USER, self._PACKAGES)
        except OSError:
            return []
        with packages:
            for index in range(winreg.QueryInfoKey(packages)[0]):
                try:
                    full = winreg.EnumKey(packages, index)
                    with winreg.OpenKey(packages, full) as package:
                        app_ids = [winreg.EnumKey(package, i) for i in range(winreg.QueryInfoKey(package)[0])]
                        if not app_ids:
                            continue
                        root = str(winreg.QueryValueEx(package, "PackageRootFolder")[0])
                        try:
                            shown = str(winreg.QueryValueEx(package, "DisplayName")[0])
                        except OSError:
                            shown = ""
                except OSError:
                    continue
                if not inside(root, allowed):
                    continue
                parts = full.split("_")
                if len(parts) < 2:
                    continue
                family = f"{parts[0]}_{parts[-1]}"
                app_id = "App" if "App" in app_ids else app_ids[0]
                words = _camel_words(parts[0].split(".")[-1])
                plain = "" if shown.startswith(("ms-resource:", "@")) else shown
                name = plain or words
                found.setdefault(family, App(
                    name=name, kind="store", target=f"shell:AppsFolder\\{family}!{app_id}",
                    aliases=tuple(dict.fromkeys(a for a in (words, words.removeprefix("Windows ").strip()) if a and a != name)),
                ))
        return list(found.values())


# ── Linux: the desktop's launcher entries ────────────────────────────────────


def application_dirs() -> list[str]:
    """Where launcher entries live, the user's first (they hide or replace the system's)."""
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    dirs = [data_home] + [d for d in (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":") if d]
    extra = ["/var/lib/flatpak/exports/share", os.path.join(data_home, "flatpak", "exports", "share"), "/var/lib/snapd/desktop"]
    out: list[str] = []
    for base in dirs + extra:
        path = os.path.join(base, "applications")
        if path not in out:
            out.append(path)
    return out


def read_entry(path: str) -> dict[str, str] | None:
    """The [Desktop Entry] group of a launcher file, or None when it is not one."""
    parser = configparser.RawConfigParser(interpolation=None, strict=False)
    parser.optionxform = str  # type: ignore[assignment,method-assign]  # keys are case-sensitive (Name[bn])
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            parser.read_string(handle.read(200_000))
    except (OSError, configparser.Error, UnicodeDecodeError):
        return None
    if not parser.has_section("Desktop Entry"):
        return None
    return dict(parser.items("Desktop Entry"))


def shown_entry(entry: dict[str, str] | None) -> bool:
    """An app the app grid shows: an Application with a name, not hidden."""
    if not entry or entry.get("Type", "Application") != "Application" or not entry.get("Name", "").strip():
        return False
    return entry.get("NoDisplay", "").lower() != "true" and entry.get("Hidden", "").lower() != "true"


def exec_program(exec_line: str) -> str:
    """The program a launcher's Exec line starts (env and flatpak/snap wrappers looked through)."""
    try:
        words = shlex.split(exec_line.replace("%%", "%"))
    except ValueError:
        return ""
    words = [w for w in words if not (w.startswith("%") and len(w) == 2)]
    while words and (words[0] == "env" or "=" in words[0].split("/")[-1]):
        words = words[1:]
    if not words:
        return ""
    program = os.path.basename(words[0])
    if program == "flatpak" and "run" in words:
        rest = [w for w in words[words.index("run") + 1:] if not w.startswith("-")]
        return rest[0] if rest else program
    return program


_FIELD_CODE = re.compile(r"%[a-zA-Z]")


def desktop_command(path: str) -> list[str]:
    """The program and arguments of a launcher entry's Exec line, field codes (%U, %f…) removed. [] = none."""
    entry = read_entry(path)
    if not shown_entry(entry) or not (entry or {}).get("Exec"):
        return []
    try:
        parts = shlex.split(str((entry or {})["Exec"]).replace("%%", "\x00"))
    except ValueError:
        return []
    argv = [part.replace("\x00", "%") for part in parts if not _FIELD_CODE.fullmatch(part)]
    return [_FIELD_CODE.sub("", part) for part in argv]


def entry_refusal(name: str, entry: dict[str, str]) -> str:
    """Why a launcher entry is not started — "" when it may be."""
    if shell_by_name(name):
        return f'"{name}" is a command shell, terminal or command line by its name; launch_app does not start those'
    if entry.get("Terminal", "").strip().lower() == "true":
        return f'"{name}" runs in a terminal; launch_app does not start those'
    categories = entry.get("Categories", "")
    if "TerminalEmulator" in categories.split(";"):
        return f'"{name}" is a terminal; launch_app does not start those'
    program = exec_program(entry.get("Exec", ""))
    if not program:
        return f'Jarvis cannot tell what "{name}" starts'
    if is_shell_program(program):
        return f'"{name}" starts {program}, a command shell or script host; launch_app does not start those'
    if is_uninstaller(name, program):
        return "launch_app does not start uninstallers"
    return ""


class LinuxApps(_Kept):
    """The installed apps, as the desktop's app grid lists them. Read from disk; kept a minute."""

    def __init__(self, dirs: list[str] | None = None, keep_secs: float = KEEP_SECS, clock: Callable[[], float] = time.monotonic) -> None:
        super().__init__(keep_secs, clock)
        self._dirs = dirs
        self._entries: dict[str, dict[str, str]] = {}

    def _files(self) -> list[tuple[str, str]]:
        """(file name, path) of every launcher entry; the first folder wins: the user's copy hides the system's."""
        seen: set[str] = set()
        out: list[tuple[str, str]] = []
        for root in self._dirs if self._dirs is not None else application_dirs():
            for folder, subdirs, files in os.walk(root):
                depth = os.path.relpath(folder, root).count(os.sep) + (folder != root)
                if depth >= _WALK_DEPTH:
                    subdirs[:] = []
                subdirs.sort()
                for file_name in sorted(files):
                    if file_name.endswith(".desktop") and file_name not in seen:
                        seen.add(file_name)
                        out.append((file_name, os.path.join(folder, file_name)))
        return out

    def _load(self) -> list[App]:
        apps: list[App] = []
        entries: dict[str, dict[str, str]] = {}
        language = (os.environ.get("LANG") or "").split(".")[0]
        for file_name, path in self._files():
            entry = read_entry(path)
            if not shown_entry(entry):
                continue
            assert entry is not None
            name = entry["Name"].strip()
            file_id = file_name[: -len(".desktop")]
            aliases = [entry.get(f"Name[{language}]", ""), entry.get(f"Name[{language.split('_')[0]}]", ""),
                       entry.get("GenericName", ""), *entry.get("Keywords", "").split(";"),
                       file_id.split(".")[-1], exec_program(entry.get("Exec", "")), file_id]
            apps.append(App(name=name, kind="desktop", target=path,
                            aliases=tuple(dict.fromkeys(a.strip() for a in aliases if a and a.strip() and a.strip() != name))))
            entries[path] = entry
        self._entries = entries
        return apps

    def entry(self, path: str) -> dict[str, str] | None:
        if path not in self._entries:
            got = read_entry(path)
            if got is not None:
                self._entries[path] = got
        return self._entries.get(path)

    def refusal(self, app: App) -> str:
        entry = self.entry(app.target)
        if entry is None:
            return f'"{app.name}" is not a launcher entry Jarvis can read'
        return entry_refusal(app.name, entry)


# ── macOS: application bundles ───────────────────────────────────────────────


def mac_dirs() -> list[str]:
    home = os.path.expanduser("~")
    return ["/Applications", "/System/Applications", os.path.join(home, "Applications")]


class MacApps(_Kept):
    """The .app bundles in the Applications folders (one level of sub-folder: Utilities). Kept a minute."""

    def __init__(self, dirs: list[str] | None = None, keep_secs: float = KEEP_SECS, clock: Callable[[], float] = time.monotonic) -> None:
        super().__init__(keep_secs, clock)
        self._dirs = dirs

    def _load(self) -> list[App]:
        seen: set[str] = set()
        apps: list[App] = []

        def add(folder: str, depth: int) -> None:
            try:
                names = sorted(os.listdir(folder))
            except OSError:
                return
            for name in names:
                path = os.path.join(folder, name)
                if name.endswith(".app"):
                    title = name[:-4]
                    if title.casefold() not in seen and not is_uninstaller(title):
                        seen.add(title.casefold())
                        apps.append(App(name=title, kind="mac", target=path))
                elif depth == 0 and not name.startswith(".") and os.path.isdir(path):
                    add(path, 1)

        for root in self._dirs if self._dirs is not None else mac_dirs():
            add(root, 0)
        return apps

    def exists(self, path: str) -> bool:
        return os.path.isdir(path)

    def refusal(self, app: App) -> str:
        if shell_by_name(app.name):
            return f'"{app.name}" is a command shell, terminal or command line by its name; launch_app does not start those'
        if is_uninstaller(app.name):
            return "launch_app does not start uninstallers"
        return ""


# ── This PC ──────────────────────────────────────────────────────────────────

_THIS_PC: Catalog | None = None


def catalog() -> Catalog | None:
    """The app list of the OS the engine runs on (one, shared); None on an OS without one."""
    global _THIS_PC
    if _THIS_PC is None:
        if hostos.on_windows():
            _THIS_PC = WindowsApps()
        elif hostos.on_linux():
            _THIS_PC = LinuxApps()
        elif hostos.on_mac():
            _THIS_PC = MacApps()
    return _THIS_PC
