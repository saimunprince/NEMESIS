'use strict';
// The drive list for the file policy (capability files.localDrives). Windows names its drives by
// letter and fs-policy.js reads their types itself (Win32_LogicalDisk). Linux has no letters: the
// user's drives are mount points, listed by adapters/linux/drives.js. The resolver's description
// picks the adapter, so fs-policy.js and its callers never ask which OS this is.
//
//   localMountSource() -> null (this system names drives by letter, or has no adapter)
//                       | { supported, reason, lookup() }  lookup() -> [{ mount, fsType, device }]

const fs = require('fs');
const { current } = require('./index');
const { RULES } = require('./capabilities');

const CAPABILITY = 'files.localDrives';

const ADAPTERS = Object.freeze({
  linux: () => require('./adapters/linux/drives'),
});

/**
 * @param {object} [o]
 * @param {object} [o.desc]      the resolver's description (tests pass one per OS)
 * @param {Function} [o.exists]  file exists (tests pass a fake)
 * @param {object} [o.adapters]
 * @param {object} [o.options]   handed to createAdapter (a fake /proc/mounts in tests)
 */
function localMountSource({ desc = current(), exists = (p) => fs.existsSync(p), adapters = ADAPTERS, options = {} } = {}) {
  const load = Object.prototype.hasOwnProperty.call(adapters, desc.os) ? adapters[desc.os] : null;
  if (typeof load !== 'function') return null;
  const rule = RULES[CAPABILITY]({ desc, exists });
  const supported = rule.status === 'Implemented but not manually verified';
  let adapter = null;
  return {
    capability: CAPABILITY,
    supported,
    reason: supported ? '' : `unavailable: ${rule.reason}`,
    lookup() {
      if (!supported) return [];
      if (!adapter) adapter = load().createAdapter(options);
      return adapter.list();
    },
  };
}

module.exports = { localMountSource, CAPABILITY, ADAPTERS };
