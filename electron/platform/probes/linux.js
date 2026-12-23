'use strict';
// Linux backend probes (docs/PLATFORM_ARCHITECTURE.md section 6): each asks the machine whether a
// backend really answers, never the distribution or desktop name. Every probe answers with the
// platform contract's result (contract.js ok() / fail()) and never throws.
//
//   portals         which xdg-desktop-portal interfaces answer on the session bus, with versions
//   gi              PyGObject and the Gio / GLib / Atspi typelibs on the system Python the helpers use
//   a11y            the accessibility bus (org.a11y.Bus) and whether accessibility is switched on
//   audio           PipeWire or PulseAudio answering, monitor sources, recorders on PATH
//   secretService   a Secret Service or KWallet provider owning its name on the session bus
//   input           native input routes: RemoteDesktop portal, uinput (ydotool), X11 XTEST
//   shortcuts       global shortcuts: X11 key grabs, or the GlobalShortcuts portal on Wayland
//   capture         screen capture: Screenshot / ScreenCast portals, X11 fallback tools
//   tray            a StatusNotifier host (org.kde.StatusNotifierWatcher) to show the tray icon
//
// A probe is a question, so a success carries verificationStatus 'not-applicable'. A probe result
// is evidence for the capability rules; it never makes anything "Verified". A failure may carry an
// extra `details` field (what was found) beside the contract's fields.
//
// Facts are injected: { desc, run, which, exists, writable, env }. `run` is probes/run.js's shape.

const { ok, fail } = require('../contract');
const { PORTAL_DEST, PORTAL_PATH, ASK, busTool, parsePortalIntrospection, classifyBusError } = require('./dbus');

// The helpers (linux-desktop.js, wayland-robot.js, the engine's linux_screen_helper.py) start this exact interpreter today.
const HELPER_PYTHON = '/usr/bin/python3';

const FIX = {
  gdbus: 'Install gdbus (package libglib2.0-bin on Ubuntu, glib2 on Arch) so Jarvis can ask the desktop what it offers.',
  portal: 'Install xdg-desktop-portal and the backend for this desktop (xdg-desktop-portal-gnome, -kde, -hyprland or -wlr), then sign out and in again.',
  noBus: 'Run Jarvis inside a desktop session (start it from the desktop, not over SSH or from a TTY), so a session bus answers.',
  gi: 'Install PyGObject for the system Python: python3-gi on Ubuntu, python-gobject on Arch.',
  python: 'Install the system Python 3 at /usr/bin/python3 (python3 on Ubuntu, python on Arch) and PyGObject (python3-gi / python-gobject).',
  a11y: 'Install at-spi2-core (Ubuntu and Arch), then sign out and in again so the accessibility bus starts.',
  audio: 'Install and start a sound server: PipeWire with its PulseAudio service (pipewire, pipewire-pulse; Ubuntu ships both), or PulseAudio.',
  keyring: 'Install and start a desktop keyring (GNOME Keyring or KWallet), then restart Jarvis.',
  tray: 'On GNOME, install and switch on the AppIndicator extension (gnome-shell-extension-appindicator; Ubuntu has it on already); on a wlroots desktop, add a bar with a tray (waybar\'s tray module). Elsewhere the desktop\'s own panel shows it.',
};

const PROBE_IDS = Object.freeze(['portals', 'gi', 'a11y', 'audio', 'secretService', 'input', 'shortcuts', 'capture', 'tray']);

function who(id, desc, method) {
  return { capability: `probe.${id}`, platform: desc.environment, executionMethod: method };
}

function notLinux(id, desc) {
  return fail({ ...who(id, desc, 'none'), errorCode: 'UNSUPPORTED_CAPABILITY', errorMessage: `The ${id} probe asks Linux desktop services; it does not apply on this system.` });
}

// A failure's `details.cause` says whether the backend was found missing ('absent') or the
// question did not get through ('timeout', 'no-bus', 'denied', 'no-tool'). Only 'absent' is
// evidence that the backend is not there.
function busFailure(id, desc, method, r, notProvidedMessage) {
  const failed = (cause, x) => ({ ...fail({ ...who(id, desc, method), ...x }), details: { cause } });
  if (r.timedOut) return failed('timeout', { errorCode: 'TIMED_OUT', errorMessage: `${method} gave no answer in time; the session bus may be busy. Run the check again.` });
  const kind = classifyBusError(r.stderr);
  if (kind === 'no-bus') return failed('no-bus', { errorCode: 'DEPENDENCY_MISSING', errorMessage: `No session bus answers. ${FIX.noBus}` });
  if (kind === 'denied') return failed('denied', { errorCode: 'PERMISSION_DENIED', errorMessage: `The session bus refused the question (sandbox or policy). Allow Jarvis to talk to the session bus.` });
  return failed('absent', { errorCode: 'DEPENDENCY_MISSING', errorMessage: notProvidedMessage });
}

/**
 * A failed probe whose question did not get through (a timeout, a refusal, no session bus, no bus
 * tool), so it says nothing about whether the backend itself is there.
 */
function unasked(r) {
  if (!r || r.success) return false;
  if (r.errorCode === 'TIMED_OUT' || r.errorCode === 'PERMISSION_DENIED') return true;
  return ['no-bus', 'no-tool', 'timeout', 'denied'].includes(r.details?.cause);
}

/**
 * The failure of a probe that depends on one that could not ask: its code and message are passed
 * on, never turned into "install X". The first portal question D-Bus-starts xdg-desktop-portal,
 * which can take longer than the runner's limit, so a timeout here is expected on a first run.
 */
function passOn(id, desc, what, r, details = {}) {
  const cause = r.details?.cause || (r.errorCode === 'TIMED_OUT' ? 'timeout' : r.errorCode === 'PERMISSION_DENIED' ? 'denied' : 'unasked');
  return {
    ...fail({ ...who(id, desc, `${r.executionMethod || what} (not answered)`), errorCode: r.errorCode, errorMessage: `${what} could not be asked, so this was not checked. ${r.errorMessage}` }),
    details: { ...details, cause, from: what },
  };
}

// ── portals ──────────────────────────────────────────────────────────────────

async function probePortals(f) {
  const { desc, run, which } = f;
  if (desc.os !== 'linux') return notLinux('portals', desc);
  const tool = busTool(which);
  if (!tool) return { ...fail({ ...who('portals', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `Neither gdbus nor busctl is on PATH. ${FIX.gdbus}` }), details: { cause: 'no-tool' } };
  const method = `${tool} introspect ${PORTAL_DEST}`;
  const r = await run(tool, ASK[tool].introspect(PORTAL_DEST, PORTAL_PATH));
  if (r.code !== 0) return busFailure('portals', desc, method, r, `No desktop portal answers on the session bus. ${FIX.portal}`);
  const interfaces = parsePortalIntrospection(r.stdout);
  if (!Object.keys(interfaces).length) return { ...fail({ ...who('portals', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `The portal answered with no interfaces. ${FIX.portal}` }), details: { cause: 'absent' } };
  return ok({ ...who('portals', desc, method), result: { interfaces }, verificationStatus: 'not-applicable' });
}

// ── GI modules on the helpers' Python ────────────────────────────────────────

const GI_SCRIPT = [
  'import json',
  'out = {"gi": False, "version": "", "typelibs": {}}',
  'try:',
  '    import gi',
  '    out["gi"] = True',
  '    out["version"] = getattr(gi, "__version__", "")',
  '    import importlib',
  '    for name, ver in (("GLib", "2.0"), ("Gio", "2.0"), ("Atspi", "2.0")):',
  '        try:',
  '            gi.require_version(name, ver)',
  '            importlib.import_module("gi.repository." + name)',
  '            out["typelibs"][name] = True',
  '        except Exception:',
  '            out["typelibs"][name] = False',
  'except Exception:',
  '    pass',
  'print(json.dumps(out))',
].join('\n');

async function probeGi(f) {
  const { desc, run, which, exists } = f;
  if (desc.os !== 'linux') return notLinux('gi', desc);
  const helperPython = exists(HELPER_PYTHON);
  const pathPython = which('python3');
  const python = helperPython ? HELPER_PYTHON : pathPython;
  if (!python) return fail({ ...who('gi', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `No system Python 3 was found. ${FIX.python}` });
  const method = `${python} -I -c (import gi)`;
  const r = await run(python, ['-I', '-c', GI_SCRIPT]);
  if (r.timedOut) return fail({ ...who('gi', desc, method), errorCode: 'TIMED_OUT', errorMessage: 'The system Python gave no answer in time. Run the check again.' });
  let parsed = null;
  try { parsed = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop()); } catch { parsed = null; }
  if (r.code !== 0 || !parsed) return fail({ ...who('gi', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `The system Python at ${python} did not run the check. ${FIX.python}` });
  const result = { python, helperPython, gi: Boolean(parsed.gi), version: String(parsed.version || ''), typelibs: { GLib: false, Gio: false, Atspi: false, ...(parsed.typelibs || {}) } };
  if (!helperPython) {
    // The helpers start /usr/bin/python3 by its fixed path (PY-02, EL-09): a Python elsewhere does not help them.
    return fail({ ...who('gi', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `The portal helpers start ${HELPER_PYTHON}, which is missing (a Python was found at ${python}). ${FIX.python}` });
  }
  if (!result.gi || !result.typelibs.Gio || !result.typelibs.GLib) {
    return fail({ ...who('gi', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `PyGObject with Gio and GLib does not import on ${python}. ${FIX.gi}` });
  }
  return ok({ ...who('gi', desc, method), result, verificationStatus: 'not-applicable' });
}

// ── accessibility bus ────────────────────────────────────────────────────────

async function probeA11y(f) {
  const { desc, run, which } = f;
  if (desc.os !== 'linux') return notLinux('a11y', desc);
  const tool = busTool(which);
  if (!tool) return fail({ ...who('a11y', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `Neither gdbus nor busctl is on PATH. ${FIX.gdbus}` });
  const method = `${tool} NameHasOwner org.a11y.Bus`;
  const owned = await run(tool, ASK[tool].hasOwner('org.a11y.Bus'));
  if (owned.code !== 0) return busFailure('a11y', desc, method, owned, `The accessibility bus could not be asked. ${FIX.a11y}`);
  const has = ASK[tool].parseBool(owned.stdout);
  if (has !== true) {
    // org.a11y.Bus is usually started on demand; NameHasOwner is false until something asks for it.
    const activatable = await run(tool, tool === 'gdbus'
      ? ['call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus', '--method', 'org.a11y.Bus.GetAddress']
      : ['--user', 'call', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus', 'GetAddress']);
    if (activatable.code !== 0) return busFailure('a11y', desc, method, activatable, `No accessibility bus (org.a11y.Bus) answers. ${FIX.a11y}`);
  }
  const enabledAnswer = await run(tool, ASK[tool].getProperty('org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled'));
  const enabled = enabledAnswer.code === 0 ? ASK[tool].parseBool(enabledAnswer.stdout) : null;
  return ok({ ...who('a11y', desc, method), result: { bus: true, enabled }, verificationStatus: 'not-applicable' });
}

// ── audio server ─────────────────────────────────────────────────────────────

/** { server: 'pipewire' | 'pulseaudio' | '', version } from `pactl info` (C locale). */
function parsePactlInfo(text) {
  const t = String(text || '');
  const name = (/^Server Name:\s*(.+)$/m.exec(t) || [])[1] || '';
  const version = (/^Server Version:\s*(.+)$/m.exec(t) || [])[1] || '';
  const pw = /PipeWire\s+([\d.]+)/i.exec(name);
  if (pw) return { server: 'pipewire', version: pw[1] };
  if (/pipewire/i.test(name)) return { server: 'pipewire', version: version.trim() };
  if (/pulseaudio/i.test(name)) return { server: 'pulseaudio', version: version.trim() };
  return { server: '', version: '' };
}

/** Monitor sources from `pactl list short sources`. */
function countMonitors(text) {
  return String(text || '').split(/\r?\n/).filter((l) => /\S+\.monitor\b/.test(l)).length;
}

async function probeAudio(f) {
  const { desc, run, which } = f;
  if (desc.os !== 'linux') return notLinux('audio', desc);
  const recorders = ['pw-record', 'parecord', 'arecord'].filter((n) => which(n));
  let server = '';
  let version = '';
  let monitors = null;
  let method = 'none';
  if (which('pactl')) {
    method = 'pactl info';
    const info = await run('pactl', ['info']);
    if (info.timedOut) return fail({ ...who('audio', desc, method), errorCode: 'TIMED_OUT', errorMessage: 'The sound server gave no answer in time. Run the check again.' });
    if (info.code === 0) {
      ({ server, version } = parsePactlInfo(info.stdout));
      const sources = await run('pactl', ['list', 'short', 'sources']);
      if (sources.code === 0) monitors = countMonitors(sources.stdout);
    }
  }
  if (!server && which('pw-cli')) {
    method = 'pw-cli info 0';
    const info = await run('pw-cli', ['info', '0']);
    if (info.code === 0 && /version/i.test(info.stdout)) {
      server = 'pipewire';
      version = ((/version:\s*"?([\d.]+)"?/i.exec(info.stdout) || [])[1]) || '';
    }
  }
  if (!server) return fail({ ...who('audio', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `No sound server answers (neither PipeWire nor PulseAudio). ${FIX.audio}` });
  return ok({ ...who('audio', desc, method), result: { server, version, monitors, recorders }, verificationStatus: 'not-applicable' });
}

// ── secret service provider on the bus ───────────────────────────────────────

const KWALLET_NAMES = ['org.kde.kwalletd6', 'org.kde.kwalletd5'];

/**
 * Whether a keyring owns its name on the session bus. This is not the decision about protection:
 * that stays with probes/secrets.js (what Electron's safeStorage really selected). `secrets`, when
 * given, is that answer, and a disagreement is reported as a hint (EL-01): a keyring is running but
 * Chromium picked its fixed-password store.
 */
async function probeSecretService(f) {
  const { desc, run, which, secrets = null } = f;
  if (desc.os !== 'linux') return notLinux('secretService', desc);
  const tool = busTool(which);
  if (!tool) return fail({ ...who('secretService', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `Neither gdbus nor busctl is on PATH. ${FIX.gdbus}` });
  const method = `${tool} NameHasOwner org.freedesktop.secrets`;
  const ss = await run(tool, ASK[tool].hasOwner('org.freedesktop.secrets'));
  if (ss.code !== 0) return busFailure('secretService', desc, method, ss, `The session bus could not be asked for a keyring. ${FIX.keyring}`);
  const secretService = ASK[tool].parseBool(ss.stdout) === true;
  let kwallet = '';
  for (const name of KWALLET_NAMES) {
    const r = await run(tool, ASK[tool].hasOwner(name));
    if (r.code === 0 && ASK[tool].parseBool(r.stdout) === true) { kwallet = name; break; }
  }
  const safeStorage = secrets ? { available: Boolean(secrets.available), backend: String(secrets.backend || ''), protected: Boolean(secrets.protected) } : null;
  const hint = (secretService || kwallet) && safeStorage && !safeStorage.protected
    ? `A keyring is running, but Electron selected the "${safeStorage.backend || 'unknown'}" store. Start Jarvis with --password-store=${kwallet ? (kwallet.endsWith('6') ? 'kwallet6' : 'kwallet5') : 'gnome-libsecret'} (EL-01).`
    : '';
  if (!secretService && !kwallet) {
    return fail({ ...who('secretService', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `No keyring (Secret Service or KWallet) owns its name on the session bus. ${FIX.keyring}` });
  }
  return ok({ ...who('secretService', desc, method), result: { secretService, kwallet, safeStorage, hint }, verificationStatus: 'not-applicable' });
}

// ── tray host ────────────────────────────────────────────────────────────────

const TRAY_WATCHER = 'org.kde.StatusNotifierWatcher';

/**
 * Whether a StatusNotifier host is there to show the tray icon (main.js createLinuxTray): Electron's
 * Linux tray is a StatusNotifierItem, and it shows only where org.kde.StatusNotifierWatcher owns its
 * name on the session bus (KDE, most wlroots bars with a tray module, GNOME only with the AppIndicator
 * extension switched on). Read-only: NameHasOwner.
 */
async function probeTray(f) {
  const { desc, run, which } = f;
  if (desc.os !== 'linux') return notLinux('tray', desc);
  const tool = busTool(which);
  if (!tool) return { ...fail({ ...who('tray', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `Neither gdbus nor busctl is on PATH. ${FIX.gdbus}` }), details: { cause: 'no-tool' } };
  const method = `${tool} NameHasOwner ${TRAY_WATCHER}`;
  const r = await run(tool, ASK[tool].hasOwner(TRAY_WATCHER));
  if (r.code !== 0) return busFailure('tray', desc, method, r, `The session bus could not be asked for a tray host. ${FIX.tray}`);
  if (ASK[tool].parseBool(r.stdout) !== true) {
    return { ...fail({ ...who('tray', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: `No tray host (${TRAY_WATCHER}) is on the session bus, so the tray icon is not shown. ${FIX.tray}` }), details: { cause: 'absent' } };
  }
  return ok({ ...who('tray', desc, method), result: { watcher: TRAY_WATCHER }, verificationStatus: 'not-applicable' });
}

// ── native input ─────────────────────────────────────────────────────────────

/** The X socket for a local display such as ':0' or ':1.0'; '' for a remote or unreadable one. */
function x11Socket(display) {
  const m = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(String(display || '').trim());
  return m ? `/tmp/.X11-unix/X${m[1]}` : '';
}

function ydotoolSocket(env) {
  if (env.YDOTOOL_SOCKET) return [env.YDOTOOL_SOCKET];
  const out = [];
  if (env.XDG_RUNTIME_DIR) out.push(`${env.XDG_RUNTIME_DIR}/.ydotool_socket`);
  out.push('/tmp/.ydotool_socket');
  return out;
}

/**
 * Input routes, best first. `implemented` says whether Jarvis has code for the route today:
 * the RemoteDesktop portal (wayland-robot.js) and XTEST (robotjs) do; uinput / ydotool does not
 * yet (the wlroots row of the plan). The probe only reports what the machine offers.
 */
async function probeInput(f, { portals, gi }) {
  const { desc, exists, writable = () => false, which, env = {} } = f;
  if (desc.os !== 'linux') return notLinux('input', desc);
  const interfaces = portals?.success ? portals.result.interfaces : null;
  const giOk = Boolean(gi?.success);
  const routes = [];

  const rd = interfaces ? interfaces.RemoteDesktop : undefined;
  routes.push({
    id: 'portal-remote-desktop',
    implemented: true,
    available: desc.sessionType === 'wayland' && rd !== undefined && giOk,
    detail: interfaces === null ? 'portal not asked' : rd === undefined ? 'no RemoteDesktop interface' : `RemoteDesktop version ${rd ?? '?'}${giOk ? '' : '; the helper Python has no PyGObject'}`,
  });

  const uinput = exists('/dev/uinput');
  const uinputWritable = uinput && writable('/dev/uinput');
  const ydotool = which('ydotool');
  const daemon = ydotoolSocket(env).find((p) => exists(p)) || '';
  routes.push({
    id: 'uinput-ydotool',
    implemented: false,
    available: Boolean(ydotool) && (Boolean(daemon) || uinputWritable),
    detail: `/dev/uinput ${uinput ? (uinputWritable ? 'writable' : 'not writable by this user') : 'missing'}; ydotool ${ydotool ? 'on PATH' : 'not on PATH'}; ydotoold socket ${daemon ? 'found' : 'not found'}`,
  });

  const sock = x11Socket(env.DISPLAY);
  const xReachable = Boolean(env.DISPLAY) && (sock ? exists(sock) : true);
  routes.push({
    id: 'x11-xtest',
    implemented: true,
    available: xReachable,
    detail: !env.DISPLAY ? 'no DISPLAY' : desc.sessionType === 'wayland' ? 'XWayland: reaches X11 windows only (EL-06)' : sock ? (exists(sock) ? `X socket ${sock}` : `X socket ${sock} missing`) : 'remote display, not checked',
  });

  const usable = routes.find((r) => r.available && r.implemented && (desc.sessionType !== 'wayland' || r.id !== 'x11-xtest')) || null;
  const method = 'portal interfaces, /dev/uinput, DISPLAY socket';
  if (!usable) {
    if (desc.sessionType === 'wayland') {
      if (unasked(portals)) return passOn('input', desc, 'The desktop portal', portals, { routes });
      if (rd !== undefined && unasked(gi)) return passOn('input', desc, 'The helper Python', gi, { routes });
    }
    const fix = desc.sessionType === 'wayland'
      ? `No input route for native Wayland windows. ${rd === undefined ? FIX.portal : giOk ? 'Allow remote control when the desktop asks.' : FIX.gi}`
      : `No X display answers for input. ${FIX.noBus}`;
    // `details` is extra to the contract's fields: what was found, for the diagnostics report.
    return { ...fail({ ...who('input', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: fix }), details: { routes } };
  }
  return ok({ ...who('input', desc, method), result: { routes, usable: usable.id }, verificationStatus: 'not-applicable' });
}

// ── global shortcuts ─────────────────────────────────────────────────────────

async function probeShortcuts(f, { portals }) {
  const { desc } = f;
  if (desc.os !== 'linux') return notLinux('shortcuts', desc);
  if (desc.sessionType === 'x11') {
    return ok({ ...who('shortcuts', desc, 'X11 key grab (Electron globalShortcut)'), result: { via: 'x11', version: null, consent: false }, verificationStatus: 'not-applicable' });
  }
  if (desc.sessionType !== 'wayland') return fail({ ...who('shortcuts', desc, 'none'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `No graphical session was found. ${FIX.noBus}` });
  if (unasked(portals)) return passOn('shortcuts', desc, 'The desktop portal', portals);
  if (!portals?.success) return fail({ ...who('shortcuts', desc, 'portal'), errorCode: 'DEPENDENCY_MISSING', errorMessage: `The desktop portal could not be asked, so global shortcuts cannot be bound on Wayland. ${FIX.portal}` });
  const v = portals.result.interfaces.GlobalShortcuts;
  if (v === undefined) {
    return fail({ ...who('shortcuts', desc, 'GlobalShortcuts portal'), errorCode: 'DEPENDENCY_MISSING', errorMessage: 'This desktop\'s portal backend has no GlobalShortcuts interface, so the stop key and push-to-talk cannot be bound (xdg-desktop-portal-wlr has none). Install a portal backend that offers it (GNOME, KDE or Hyprland), or stop tasks from the Jarvis window.' });
  }
  return ok({ ...who('shortcuts', desc, 'GlobalShortcuts portal'), result: { via: 'portal', version: v, consent: true }, verificationStatus: 'not-applicable' });
}

// ── screen capture ───────────────────────────────────────────────────────────

async function probeCapture(f, { portals, gi }) {
  const { desc, which } = f;
  if (desc.os !== 'linux') return notLinux('capture', desc);
  const interfaces = portals?.success ? portals.result.interfaces : {};
  const screenshot = interfaces.Screenshot;
  const screencast = interfaces.ScreenCast;
  const giOk = Boolean(gi?.success);
  const x11Tools = desc.sessionType === 'x11' ? ['scrot', 'gnome-screenshot', 'import', 'xrandr'].filter((n) => which(n)) : [];
  const result = {
    screenshotPortal: screenshot === undefined ? null : (screenshot ?? 0),
    screencastPortal: screencast === undefined ? null : (screencast ?? 0),
    helperReady: giOk,
    x11Tools,
    route: '',
  };
  if (screenshot !== undefined && giOk) result.route = 'screenshot-portal';
  else if (x11Tools.includes('scrot') || x11Tools.includes('gnome-screenshot') || (x11Tools.includes('import') && x11Tools.includes('xrandr'))) result.route = 'x11-tool';
  const method = 'Screenshot portal through the helper Python';
  if (!result.route) {
    if (screenshot === undefined && unasked(portals)) return passOn('capture', desc, 'The desktop portal', portals, result);
    if (screenshot !== undefined && unasked(gi)) return passOn('capture', desc, 'The helper Python', gi, result);
    const why = screenshot === undefined ? `No Screenshot portal answers. ${FIX.portal}` : `The Screenshot portal answers but the helper Python cannot use it. ${FIX.gi}`;
    return { ...fail({ ...who('capture', desc, method), errorCode: 'DEPENDENCY_MISSING', errorMessage: why }), details: result };
  }
  return ok({ ...who('capture', desc, method), result, verificationStatus: 'not-applicable' });
}

/**
 * Every Linux probe, the independent ones side by side. Returns { id: result } in PROBE_IDS order.
 * Off Linux each answers UNSUPPORTED_CAPABILITY without starting anything.
 */
async function probeLinux(facts) {
  const [portals, gi, a11y, audio, secretService] = await Promise.all([
    probePortals(facts), probeGi(facts), probeA11y(facts), probeAudio(facts), probeSecretService(facts),
  ]);
  const shared = { portals, gi };
  const [input, shortcuts, capture, tray] = await Promise.all([probeInput(facts, shared), probeShortcuts(facts, shared), probeCapture(facts, shared), probeTray(facts)]);
  return { portals, gi, a11y, audio, secretService, input, shortcuts, capture, tray };
}

module.exports = {
  PROBE_IDS,
  HELPER_PYTHON,
  FIX,
  probeLinux,
  probePortals,
  probeGi,
  probeA11y,
  probeAudio,
  probeSecretService,
  probeInput,
  probeShortcuts,
  probeCapture,
  probeTray,
  unasked,
  parsePactlInfo,
  countMonitors,
  x11Socket,
};
