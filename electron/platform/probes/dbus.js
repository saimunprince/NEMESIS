'use strict';
// Session-bus questions for the Linux backend probes, asked with the command-line tools that come
// with GLib (gdbus) or systemd (busctl). Parsers are pure over the tools' text, so they are tested
// with recorded output on any OS. No method that changes a setting or starts a session is called:
// introspection, NameHasOwner and property reads here, plus org.a11y.Bus.GetAddress in the
// accessibility probe (linux.js). Asking can still start a service on demand: the first portal
// introspection D-Bus-activates xdg-desktop-portal, and GetAddress starts at-spi-bus-launcher,
// as it would for any program that asks them.

const PORTAL_DEST = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const PORTAL_PREFIX = 'org.freedesktop.portal.';

/**
 * Interfaces and their `version` property from `gdbus introspect` or `busctl introspect` output.
 * Returns { Screenshot: 2, ScreenCast: 5, RemoteDesktop: null, ... } (null: no version shown).
 */
function parsePortalIntrospection(text) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  let current = '';
  for (const raw of lines) {
    const line = raw.trim();
    // gdbus: `interface org.freedesktop.portal.Screenshot {`
    let m = /^interface\s+([\w.]+)\s*\{/.exec(line);
    if (m) {
      current = m[1].startsWith(PORTAL_PREFIX) ? m[1].slice(PORTAL_PREFIX.length) : '';
      if (current) out[current] = null;
      continue;
    }
    // busctl: `org.freedesktop.portal.Screenshot   interface -   -   -`
    m = /^([\w.]+)\s+interface\b/.exec(line);
    if (m) {
      current = m[1].startsWith(PORTAL_PREFIX) ? m[1].slice(PORTAL_PREFIX.length) : '';
      if (current) out[current] = null;
      continue;
    }
    if (!current) continue;
    // gdbus: `readonly u version = 4;`
    m = /^(?:@\S+\s+)*readonly\s+u\s+version\s*=\s*(\d+)\s*;/.exec(line);
    if (m) { out[current] = Number(m[1]); continue; }
    // busctl: `.version   property  u   4   emits-change`
    m = /^\.version\s+property\s+u\s+(\d+)\b/.exec(line);
    if (m) { out[current] = Number(m[1]); }
  }
  return out;
}

/** `(true,)` / `(false,)` / `(<true>,)` from gdbus call; null when the text is neither. */
function parseGdbusBool(text) {
  const m = /\(\s*<?\s*(true|false)\s*>?\s*,?\s*\)/.exec(String(text || ''));
  return m ? m[1] === 'true' : null;
}

/** `b true` / `b false` from `busctl get-property` or `busctl call`; null otherwise. */
function parseBusctlBool(text) {
  const m = /^\s*b\s+(true|false)\s*$/m.exec(String(text || ''));
  return m ? m[1] === 'true' : null;
}

/** Why a bus call failed, from its error text: 'no-bus' | 'not-provided' | 'denied' | 'other'. */
function classifyBusError(stderr) {
  const t = String(stderr || '');
  if (/ServiceUnknown|was not provided by any \.service files|NameHasNoOwner|name is not activatable|Unknown name|No such name/i.test(t)) return 'not-provided';
  if (/Cannot autolaunch D-Bus|Could not connect|Failed to connect to bus|Failed to open connection|No such file or directory.*bus|DBUS_SESSION_BUS_ADDRESS|Transport endpoint/i.test(t)) return 'no-bus';
  if (/AccessDenied|Access denied|Permission denied/i.test(t)) return 'denied';
  return 'other';
}

/**
 * The tool to ask the session bus with, and the argument lists for each question.
 * `tool` is 'gdbus' or 'busctl'; both are read-only uses.
 */
const ASK = {
  gdbus: {
    introspect: (dest, objPath) => ['introspect', '--session', '--dest', dest, '--object-path', objPath],
    hasOwner: (name) => ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', name],
    getProperty: (dest, objPath, iface, prop) => ['call', '--session', '--dest', dest, '--object-path', objPath, '--method', 'org.freedesktop.DBus.Properties.Get', iface, prop],
    parseBool: parseGdbusBool,
  },
  busctl: {
    introspect: (dest, objPath) => ['--user', 'introspect', dest, objPath],
    hasOwner: (name) => ['--user', 'call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', name],
    getProperty: (dest, objPath, iface, prop) => ['--user', 'get-property', dest, objPath, iface, prop],
    parseBool: parseBusctlBool,
  },
};

/** 'gdbus' | 'busctl' | '' from an injected which(). */
function busTool(which) {
  if (which('gdbus')) return 'gdbus';
  if (which('busctl')) return 'busctl';
  return '';
}

module.exports = {
  PORTAL_DEST,
  PORTAL_PATH,
  ASK,
  busTool,
  parsePortalIntrospection,
  parseGdbusBool,
  parseBusctlBool,
  classifyBusError,
};
