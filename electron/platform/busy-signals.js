'use strict';
// "In a call / busy" for the main process (capability session.busy): which other apps use the
// microphone, and whether an app keeps the screen awake. Awareness uses it to see a call (the
// meeting-notes offer, the floating window keeping out of the way) and a video (not "away").
//
// Windows reads these signals inside its focus watcher (awareness-focus-watch.js), so it needs no
// adapter here. Linux has its own adapter (adapters/linux/busy-signals.js). The resolver's
// description picks it, so a caller never asks which OS this is.
//
//   createBusySignals() -> { supported, reason, read() }
//   read() -> Promise<{ mic: string[], display: boolean, sources }>; never rejects.

const { current } = require('./index');
const { RULES } = require('./capabilities');
const { which } = require('./probes/tools');

const CAPABILITY = 'session.busy';
const OFFERED = new Set(['Implemented but not manually verified', 'Partially supported']);

const ADAPTERS = Object.freeze({
  linux: () => require('./adapters/linux/busy-signals'),
});

/**
 * @param {object} [o]
 * @param {object} [o.desc]      the resolver's description (tests pass one per OS)
 * @param {Function} [o.which]   PATH lookup (tests pass a fake)
 * @param {object} [o.adapters]  { os: () => module with createAdapter }
 * @param {object} [o.options]   handed to createAdapter (a fake runner in tests)
 */
function createBusySignals({ desc = current(), which: onPath = null, adapters = ADAPTERS, options = {} } = {}) {
  const lookup = onPath || ((name) => which(name, { os: desc.os }));
  const rule = RULES[CAPABILITY]({ desc, which: lookup });
  const load = Object.prototype.hasOwnProperty.call(adapters, desc.os) ? adapters[desc.os] : null;
  const supported = OFFERED.has(rule.status) && typeof load === 'function';
  let adapter = null;
  return {
    capability: CAPABILITY,
    supported,
    reason: supported ? '' : `unavailable: ${rule.reason}`,
    async read() {
      if (!supported) return { mic: [], display: false, sources: { mic: `unavailable: ${rule.reason}`, display: `unavailable: ${rule.reason}` } };
      try {
        if (!adapter) adapter = load().createAdapter({ which: lookup, ...options });
        const r = await adapter.read();
        return {
          mic: Array.isArray(r?.mic) ? r.mic.filter((x) => typeof x === 'string') : [],
          display: r?.display === true,
          sources: r?.sources || {},
        };
      } catch (err) {
        const why = `unavailable: ${String(err?.message || err).slice(0, 200)}`;
        return { mic: [], display: false, sources: { mic: why, display: why } };
      }
    },
  };
}

module.exports = { createBusySignals, CAPABILITY, ADAPTERS };
