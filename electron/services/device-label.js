'use strict';
/**
 * The name this PC goes by in the account's licence-device list (`licence_devices.name`).
 * Never the hostname (a hostname often carries a person's or a company's name): the kind of
 * system plus four characters of a salted hash of the device id, e.g. "Windows PC · 3f9a", so two
 * PCs of one account can still be told apart. The device id itself is what slots are matched on.
 */

const crypto = require('crypto');

const KIND = Object.freeze({ windows: 'Windows PC', macos: 'Mac', linux: 'Linux PC' });
const SALT = 'jarvis-device-label-v1:';

function deviceLabel({ os, id } = {}) {
  const kind = KIND[os] || 'Computer';
  const key = String(id || '').trim();
  if (!key) return kind;
  const tag = crypto.createHash('sha256').update(SALT + key).digest('hex').slice(0, 4);
  return `${kind} · ${tag}`;
}

module.exports = { deviceLabel };
