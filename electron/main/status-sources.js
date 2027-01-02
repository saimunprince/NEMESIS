'use strict';
/**
 * What the smoke run prints and the diagnostics export collects: the services' status probes and the
 * export's sources. Moved out of main.js as they stood (version 1 split, no behaviour change).
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change while the app runs.
 */

/** Service status, side-effect free: printed by the smoke run and put in the diagnostics export. */
function statusProbes(ctx) {
  const {
    keyStore, keys, paths, services,
  } = ctx;
  return {
    'voice-beta': () => services.voiceBeta.getStatus(),
    memory: () => services.memory.status(),
    'file-memory': () => services.fileMemory.status(),
    'visual-memory': () => services.visualMemory.status(),
    awareness: () => services.awareness.status(),
    facelock: () => services.faceLock.status(),
    ptt: () => ({ mode: services.ptt.mode(), status: services.ptt.status }),
    gesture: () => services.gesture.getState(),
    keys: () => ({ gemini: Boolean(keys.gemini()), geminiBackup: Boolean(keys.geminiBackup()), openrouter: Boolean(keys.openrouter()), anthropic: false }),
    'key-file-fields': () => {
      const o = keyStore.readObject(paths.getSecretKeyPath());
      return o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? `str(${v.length})` : typeof v])) : null;
    },
  };
}

/** Everything the diagnostics export collects (services/diagnostics.js redacts all of it). */
function diagnosticSources(ctx) {
  const {
    APP_NAME, BRIDGE_TOKEN, LOG_DIR, app, keys, os, path, services, settingsFile, statusProbes,
  } = ctx;
  const engine = (() => { try { return services.voiceBeta?.engineAuth?.() || {}; } catch { return {}; } })();
  return {
    versions: {
      app: app.getVersion(), name: APP_NAME, packaged: app.isPackaged,
      electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
      os: `${os.type()} ${os.release()}`, platform: process.platform, arch: process.arch, locale: app.getLocale(),
    },
    // Plain settings files only. Never: secret_key.json, auth.json, chats, memories, contacts, notes.
    settingsFiles: Object.fromEntries(['app-config.json', 'wake_word_settings.json', 'push-to-talk.json', 'desktop-presence.json']
      .map((name) => [name, settingsFile(name)])),
    settingsLive: { 'voice-beta (config)': () => services.voiceBeta?.getConfig?.() ?? null },
    logFiles: { app: path.join(LOG_DIR, 'axe-main.log'), engine: path.join(LOG_DIR, 'voice-beta.log'), security: path.join(LOG_DIR, 'security.log') },
    engineHealth: () => services.voiceBeta?.health?.() ?? null,
    // What this machine can do, and what would fix what it cannot (electron/platform): facts only.
    probes: {
      ...statusProbes(),
      platform: () => require('../platform/live').liveCapabilities(),
      // Backend probes (portals, GI, accessibility bus, audio, keyring, input, shortcuts, capture), read-only.
      'platform-backends': () => require('../platform/live').liveBackends(),
      // Times, kinds and fixed reason words only (services/crash-records.js), and the self-check's codes.
      crashes: () => ({ safeMode: ctx.safeMode, recent: ctx.crashRecords?.recent() ?? null, list: ctx.crashRecords?.list() ?? [] }),
      'self-check': () => ctx.doctor?.run() ?? null,
      update: () => ctx.updateGuard?.status() ?? null,
    },
    knownSecrets: [...Object.values(keys).map((read) => { try { return read(); } catch { return null; } }), engine.token, BRIDGE_TOKEN],
    home: os.homedir(),
  };
}

module.exports = { statusProbes, diagnosticSources };
