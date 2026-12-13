"""A stand-in for PyGObject (`gi`), for the portal helpers' tests.

No D-Bus, no desktop, no real time. `World` holds a scripted session bus and a
main loop with its own clock (milliseconds): portal answers, timers, signals
and stdin events are run in time order by `MainLoop.run()`.

    world = World()
    world.answers["Screenshot"] = (0, {"uri": "file:///home/someone/x.png"})
    with world.installed():
        portal_screenshot._capture(15)

An answer is `(code, results)` (sent as the Request's Response signal), `None`
(the desktop stays silent) or an exception (the D-Bus call itself fails). A
list of answers is used one per call.
"""

import heapq
import sys
import types
from contextlib import contextmanager
from unittest import mock

PORTAL_PATH = "/org/freedesktop/portal/desktop"


class Variant:
    def __init__(self, signature, value):
        self.signature = signature
        self.value = value

    def unpack(self):
        return unpack(self.value)


def unpack(value):
    if isinstance(value, Variant):
        return unpack(value.value)
    if isinstance(value, dict):
        return {k: unpack(v) for k, v in value.items()}
    if isinstance(value, tuple):
        return tuple(unpack(v) for v in value)
    if isinstance(value, list):
        return [unpack(v) for v in value]
    return value


class Call:
    def __init__(self, path, iface, method, args):
        self.path, self.iface, self.method, self.args = path, iface, method, args

    def __repr__(self):
        return f"Call({self.method}, {self.args!r})"


class World:
    def __init__(self, unique_name=":1.42"):
        self.unique_name = unique_name
        self.now = 0.0
        self.answers = {}
        self.calls = []
        self.bus_error = None
        self.required = []
        self.stdin_events = []            # (at_ms, condition, line)
        self._queue = []
        self._seq = 0
        self._cancelled = set()
        self._subs = {}
        world = self

        class MainLoop:
            def __init__(self):
                self._quit = False

            def run(self):
                self._quit = False
                while not self._quit:
                    if not world._queue:
                        raise AssertionError("the main loop would wait for ever: nothing is scheduled")
                    at, _seq, ident, fn = heapq.heappop(world._queue)
                    if ident in world._cancelled:
                        continue
                    world.now = max(world.now, at)
                    fn()

            def quit(self):
                self._quit = True

        class IOChannel:
            def __init__(self, fd):
                self.fd = fd
                self.line = ""

            @staticmethod
            def unix_new(fd):
                return IOChannel(fd)

            def readline(self):
                return self.line

        class Bus:
            def get_unique_name(self):
                return world.unique_name

            def signal_subscribe(self, _sender, iface, member, path, _arg0, _flags, callback, _data):
                world._seq += 1
                world._subs[world._seq] = (iface, member, path, callback)
                return world._seq

            def signal_unsubscribe(self, ident):
                world._subs.pop(ident, None)

            def call_sync(self, _dest, path, iface, method, params, _reply, _flags, _timeout, _cancel):
                args = unpack(params) if params is not None else None
                world.calls.append(Call(path, iface, method, args))
                answer = world._next_answer(method)
                if isinstance(answer, BaseException):
                    raise answer
                options = args[-1] if isinstance(args, tuple) and args and isinstance(args[-1], dict) else {}
                token = options.get("handle_token")
                if token is not None and answer is not None:
                    request = f"{PORTAL_PATH}/request/{world.unique_name[1:].replace('.', '_')}/{token}"
                    world.at(world.now, lambda: world.emit("org.freedesktop.portal.Request", "Response", request, Variant("(ua{sv})", tuple(answer))))
                return None

        self.bus = Bus()
        self.GLib = types.SimpleNamespace(
            Variant=Variant, MainLoop=MainLoop, IOChannel=IOChannel,
            IO_IN=1, IO_ERR=8, IO_HUP=16, PRIORITY_DEFAULT=0,
            timeout_add=self._timeout_add,
            timeout_add_seconds=lambda seconds, fn: self._timeout_add(seconds * 1000, fn),
            source_remove=self._cancelled.add,
            random_int_range=lambda low, high: low + 6,
            io_add_watch=self._io_add_watch,
        )
        self.Gio = types.SimpleNamespace(
            BusType=types.SimpleNamespace(SESSION="session"),
            DBusSignalFlags=types.SimpleNamespace(NONE=0),
            DBusCallFlags=types.SimpleNamespace(NONE=0),
            bus_get_sync=self._bus_get_sync,
        )

    # -- scripting --
    def at(self, when_ms, fn, ident=None):
        """Run fn at that time on the fake clock."""
        self._seq += 1
        heapq.heappush(self._queue, (float(when_ms), self._seq, ident if ident is not None else -self._seq, fn))

    def emit(self, iface, member, path, params):
        for sub_iface, sub_member, sub_path, callback in list(self._subs.values()):
            if sub_iface == iface and sub_member == member and sub_path in (None, path):
                callback(self.bus, "org.freedesktop.portal.Desktop", path, iface, member, params, None)

    def named(self, method):
        return [c for c in self.calls if c.method == method]

    # -- internals --
    def _next_answer(self, method):
        answer = self.answers.get(method)
        if isinstance(answer, list):
            return answer.pop(0) if answer else None
        return answer

    def _bus_get_sync(self, _kind, _cancel):
        if self.bus_error is not None:
            raise self.bus_error
        return self.bus

    def _timeout_add(self, ms, fn):
        self._seq += 1
        ident = self._seq

        def fire():
            if fn():
                self.at(self.now + ms, fire, ident)

        self.at(self.now + ms, fire, ident)
        return ident

    def _io_add_watch(self, channel, _priority, _condition, callback):
        state = {"on": True}

        def deliver(condition, line):
            if state["on"]:
                channel.line = line
                state["on"] = bool(callback(channel, condition))

        for when, condition, line in self.stdin_events:
            self.at(when, lambda c=condition, l=line: deliver(c, l))
        return 1

    @contextmanager
    def installed(self, **more):
        with fake_gi(Gio=self.Gio, GLib=self.GLib, required=self.required, **more):
            yield self


@contextmanager
def fake_gi(required=None, **repository):
    """Put a `gi` with these `gi.repository` names in sys.modules."""
    seen = required if required is not None else []
    gi = types.ModuleType("gi")
    gi.require_version = lambda name, version: seen.append((name, version))
    repo = types.ModuleType("gi.repository")
    for name, value in repository.items():
        setattr(repo, name, value)
    gi.repository = repo
    with mock.patch.dict(sys.modules, {"gi": gi, "gi.repository": repo}):
        yield


@contextmanager
def no_gi():
    """`import gi` fails, as on a machine without PyGObject."""
    with mock.patch.dict(sys.modules, {"gi": None, "gi.repository": None}):
        yield
