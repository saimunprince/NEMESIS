'use strict';
// The resolver (docs/PLATFORM_ARCHITECTURE.md section 3): the one place in electron/ that reads
// which operating system and session this is. Everything is a pure function over injected
// { platform, arch, env }, so every OS and session can be tested on any machine.
// Code outside electron/platform must not read process.platform (tests/node/platform-guard.test.js).

/** 'windows' | 'linux' | 'macos' | 'unknown' */
function osName(platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  if (platform === 'darwin') return 'macos';
  return 'unknown';
}

/** 'x11' | 'wayland' | 'tty' | '' (not Linux, or nothing to go by). */
function sessionType(env) {
  const declared = String(env.XDG_SESSION_TYPE || '').toLowerCase();
  if (declared === 'wayland' || declared === 'x11' || declared === 'tty') return declared;
  if (env.WAYLAND_DISPLAY) return 'wayland';
  if (env.DISPLAY) return 'x11';
  return '';
}

/**
 * The environment id of the contract. On Wayland, wlroots-style compositors are told apart by
 * their own sockets (SWAYSOCK, HYPRLAND_INSTANCE_SIGNATURE), not by a desktop name. Which portal
 * interfaces really answer is a separate, later probe: this id only picks the adapter folder.
 */
function environmentOf({ os, session, env }) {
  if (os === 'windows') return 'windows';
  if (os === 'macos') return 'macos';
  if (os !== 'linux') return 'unknown';
  if (session === 'x11') return 'linux-x11';
  if (session === 'wayland') return env.SWAYSOCK || env.HYPRLAND_INSTANCE_SIGNATURE ? 'linux-wayland-wlroots' : 'linux-wayland-portal';
  return 'unknown';
}

function describe({ platform = process.platform, arch = process.arch, env = process.env } = {}) {
  const os = osName(platform);
  const session = os === 'linux' ? sessionType(env) : '';
  return {
    os,
    arch: String(arch || ''),
    sessionType: session,
    desktop: os === 'linux' ? String(env.XDG_CURRENT_DESKTOP || '') : '',
    packageKind: env.APPIMAGE ? 'appimage' : '',
    environment: environmentOf({ os, session, env }),
  };
}

let cached = null;
/** describe() for this process, worked out once. */
function current() {
  if (!cached) cached = describe();
  return cached;
}

module.exports = { describe, current, osName, sessionType, environmentOf };
