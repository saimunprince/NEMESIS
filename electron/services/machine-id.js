'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// A stable id for this computer: the server's device slot, the cloud device key and the usage
// device id all hang on it. Ids already issued must never change, so the derivation below is a
// contract. Only the 32-hex hash ever leaves this module.
//
// Note: electron/main.js passes `si` as a function, so the hardware read fails there and every
// install gets the hostname fallback. That is the id servers know; keep it that way (owner call).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeAtomic } = require('./atomic-write');

const FILE = 'machine-id.json';
const ID_SHAPE = /^[0-9a-f]{32}$/;
const REMOVABLE_EXACT = new Set(['1394', 'SD', 'MMC']);

function shortHash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32);
}

function driveNumber(device) {
  const m = /(\d+)\s*$/.exec(String(device == null ? '' : device));
  return m ? Number(m[1]) : Infinity;
}

function isRemovable(disk) {
  const kind = String(disk.interfaceType == null ? '' : disk.interfaceType).toUpperCase();
  return kind.includes('USB') || REMOVABLE_EXACT.has(kind);
}

function hasUsableSerial(disk) {
  return String(disk.serialNum == null ? '' : disk.serialNum).trim().length >= 4;
}

function pickDisk(disks) {
  if (!Array.isArray(disks)) return null;
  const listed = disks.filter(Boolean);
  if (listed.length === 0) return null;
  // Array.prototype.sort is stable, so disks with the same number keep their list order.
  const byNumber = listed
    .map((disk, index) => ({ disk, index, n: driveNumber(disk.device) }))
    .sort((a, b) => (a.n === b.n ? a.index - b.index : a.n < b.n ? -1 : 1))
    .map((entry) => entry.disk);
  const internal = byNumber.find((d) => !isRemovable(d) && hasUsableSerial(d));
  if (internal) return internal;
  const anySerial = byNumber.find(hasUsableSerial);
  return anySerial || listed[0];
}

function hardwareId({ cpu, disks }) {
  const disk = pickDisk(disks);
  const serial = disk && disk.serialNum ? disk.serialNum : 'nodisk';
  return {
    id: shortHash(`${cpu.brand}-${cpu.manufacturer}-${serial}`),
    reliable: Boolean(disk && disk.serialNum),
  };
}

function fallbackId() {
  const first = os.cpus()[0];
  return shortHash(`${os.hostname()}${first ? first.model : undefined}`);
}

function readSaved(userDataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(userDataDir, FILE), 'utf8'));
    return parsed && typeof parsed.id === 'string' && ID_SHAPE.test(parsed.id) ? parsed.id : null;
  } catch {
    return null;
  }
}

function save(userDataDir, id) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    writeAtomic(path.join(userDataDir, FILE), JSON.stringify({ id, createdAt: new Date().toISOString() }));
  } catch {
    /* a read-only profile just means we compute it again next time */
  }
}

async function getMachineId({ userDataDir, si } = {}) {
  if (userDataDir) {
    const saved = readSaved(userDataDir);
    if (saved) return saved;
  }
  let cpu;
  let disks;
  try {
    [cpu, disks] = await Promise.all([si.cpu(), si.diskLayout()]);
  } catch {
    return fallbackId();
  }
  let result;
  try {
    result = hardwareId({ cpu, disks });
  } catch {
    return fallbackId();
  }
  // Only ids backed by a real disk serial are stable enough to keep.
  if (result.reliable && userDataDir) save(userDataDir, result.id);
  return result.id;
}

module.exports = { getMachineId, pickDisk, hardwareId, FILE };
