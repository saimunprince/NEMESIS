'use strict';
// Backend probes for this machine, gathered in one answer (docs/PLATFORM_ARCHITECTURE.md
// section 6). Linux: the eight probes of probes/linux.js. macOS: the privacy permissions of
// probes/macos.js. Windows: nothing is probed here (its capabilities rest on Windows APIs that are
// always present). Pure over injected facts; live.js passes the real ones.

const { probeLinux, PROBE_IDS } = require('./probes/linux');
const { probeMacPermissions, permissionOnboardingText } = require('./probes/macos');

/**
 * @param {object} f
 * @param {object} f.desc              the resolver's description
 * @param {Function} [f.run]           probes/run.js runner
 * @param {Function} [f.which]         PATH lookup
 * @param {Function} [f.exists]        file exists
 * @param {Function} [f.writable]      file writable by this user
 * @param {object} [f.env]             environment variables
 * @param {object} [f.secrets]         probes/secrets.js answer (Electron's safeStorage), when known
 * @param {object} [f.systemPreferences] Electron systemPreferences (macOS)
 * @returns {Promise<{ environment, probes: Record<string, object>, onboarding?: string[] }>}
 */
async function probeBackends(f) {
  const { desc } = f;
  const facts = {
    run: async () => ({ code: -1, stdout: '', stderr: 'no runner', timedOut: false, missing: true }),
    which: () => '',
    exists: () => false,
    writable: () => false,
    env: {},
    ...f,
  };
  if (desc.os === 'linux') return { environment: desc.environment, probes: await probeLinux(facts) };
  if (desc.os === 'macos') {
    const macPermissions = probeMacPermissions(facts);
    return { environment: desc.environment, probes: { macPermissions }, onboarding: permissionOnboardingText(macPermissions.result) };
  }
  return { environment: desc.environment, probes: {} };
}

module.exports = { probeBackends, LINUX_PROBES: PROBE_IDS };
