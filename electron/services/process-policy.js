'use strict';
/**
 * Which processes `kill-process` may end (E-24).
 *
 * Refused: PID 0 (System Idle) and 4 (System), this app's own processes (main, its parent,
 * renderers / GPU / utility helpers), and processes Windows or macOS needs to stay up or that
 * protect the machine. explorer.exe is refused too: killing it takes the taskbar and desktop
 * away, and nothing in the app needs it. Everything else (a stuck browser, a game, an editor)
 * can still be ended.
 */
const PROTECTED_NAMES = new Set([
  'system', 'system idle process', 'idle', 'registry', 'memory compression', 'secure system',
  'smss', 'csrss', 'wininit', 'winlogon', 'lsass', 'lsaiso', 'services', 'svchost', 'explorer',
  'dwm', 'fontdrvhost', 'sihost', 'ctfmon', 'spoolsv', 'audiodg', 'wudfhost', 'conhost',
  'msmpeng', 'nissrv', 'mpdefendercoreservice', 'securityhealthservice', 'securityhealthsystray',
  'sgrmbroker', 'mssense', 'smartscreen',
  // macOS / Linux
  'launchd', 'kernel_task', 'windowserver', 'loginwindow', 'systemd', 'init', 'kthreadd',
  // Linux: the session itself. Ending any of these logs the user out or takes sound / the
  // network / the screen away (gnome-shell IS the display server on Wayland).
  'gnome-shell', 'gnome-session-binary', 'gnome-session-b', 'gnome-session-ctl', 'gdm', 'gdm3', 'gdm-session-worker', 'gdm-wayland-session', 'gdm-x-session',
  'xwayland', 'xorg', 'x', 'mutter', 'kwin_wayland', 'kwin_x11', 'plasmashell', 'sddm', 'lightdm', 'sway', 'hyprland',
  'systemd-logind', 'systemd-journald', 'systemd-udevd', 'systemd-resolved', 'systemd-oomd', 'systemd-timesyncd',
  'dbus-daemon', 'dbus-broker', 'dbus-broker-launch', 'polkitd', 'networkmanager', 'wpa_supplicant', 'udisksd', 'upowerd',
  'pipewire', 'pipewire-pulse', 'wireplumber', 'pulseaudio', 'gnome-keyring-daemon', 'gnome-keyring-d', 'kwalletd5', 'kwalletd6',
  'xdg-desktop-portal', 'xdg-desktop-portal-gnome', 'xdg-desktop-portal-gtk', 'at-spi2-registryd', 'at-spi-bus-launcher',
  'snapd', 'sshd', 'cron', 'auditd', 'ufw', 'apparmor',
]);

function baseName(name) {
  return String(name || '').trim().toLowerCase().replace(/\.exe$/, '');
}

/**
 * @param {unknown} pid
 * @param {{ name?: string|null, protectedPids?: number[], appExeNames?: string[] }} ctx
 * @returns {{ ok: true, pid: number } | { ok: false, error: string }}
 */
function checkKill(pid, ctx = {}) {
  const n = typeof pid === 'string' && /^\d+$/.test(pid.trim()) ? Number(pid) : pid;
  if (!Number.isInteger(n) || n <= 0 || n > 0x7fffffff) return { ok: false, error: 'invalid_pid' };
  if (n === 4) return { ok: false, error: 'system_process_refused' };
  if ((ctx.protectedPids || []).includes(n)) return { ok: false, error: 'own_process_refused' };
  if (ctx.name === null || ctx.name === undefined) return { ok: false, error: 'process_not_found' };
  const name = baseName(ctx.name);
  if (PROTECTED_NAMES.has(name)) return { ok: false, error: 'system_process_refused' };
  if ((ctx.appExeNames || []).map(baseName).includes(name)) return { ok: false, error: 'own_process_refused' };
  return { ok: true, pid: n };
}

module.exports = { checkKill, PROTECTED_NAMES };
