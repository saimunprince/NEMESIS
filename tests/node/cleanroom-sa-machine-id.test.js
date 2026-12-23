'use strict';
// Clean-room black-box tests for electron/services/machine-id.js (docs/cleanroom/services-a.md, section 5).
// The id is a server-side device slot: these tests pin the exact derivation.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getMachineId, pickDisk, hardwareId, FILE } = require('../../electron/services/machine-id');

const sha32 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cr-mid-'));
const CPU = { brand: 'Intel(R) Core(TM) i7-9700K', manufacturer: 'Intel' };
const fallback = () => sha32(os.hostname() + (os.cpus()[0] && os.cpus()[0].model));

test('file name', () => { assert.equal(FILE, 'machine-id.json'); });

test('hardwareId: sha256 of "<brand>-<manufacturer>-<serial>", first 32 hex', () => {
  const r = hardwareId({ cpu: CPU, disks: [{ device: '\\\\.\\PHYSICALDRIVE0', serialNum: 'S3EVNX0K123456', interfaceType: 'SCSI' }] });
  assert.deepEqual(r, { id: sha32('Intel(R) Core(TM) i7-9700K-Intel-S3EVNX0K123456'), reliable: true });
  const none = hardwareId({ cpu: CPU, disks: [] });
  assert.deepEqual(none, { id: sha32('Intel(R) Core(TM) i7-9700K-Intel-nodisk'), reliable: false });
  // A chosen disk without a serial: "nodisk", not reliable.
  const blank = hardwareId({ cpu: CPU, disks: [{ device: 'disk0', serialNum: '' }] });
  assert.deepEqual(blank, { id: sha32('Intel(R) Core(TM) i7-9700K-Intel-nodisk'), reliable: false });
  // The serial is used as given (not trimmed).
  const padded = hardwareId({ cpu: CPU, disks: [{ device: 'disk0', serialNum: ' ABCD ' }] });
  assert.equal(padded.id, sha32('Intel(R) Core(TM) i7-9700K-Intel- ABCD '));
});

test('pickDisk: internal with a usable serial and the lowest drive number wins over list order', () => {
  const usb = { device: '\\\\.\\PHYSICALDRIVE0', serialNum: '0123456789AB', interfaceType: 'USB' };
  const sd = { device: '\\\\.\\PHYSICALDRIVE1', serialNum: 'SDCARD0001', interfaceType: 'SD' };
  const junk = { device: '\\\\.\\PHYSICALDRIVE2', serialNum: '[', interfaceType: 'SCSI' };
  const ssd = { device: '\\\\.\\PHYSICALDRIVE4', serialNum: 'SSD-A', interfaceType: 'SCSI' };
  const hdd = { device: '\\\\.\\PHYSICALDRIVE3', serialNum: 'HDD-B', interfaceType: 'IDE' };
  assert.equal(pickDisk([usb, sd, junk, ssd, hdd]), hdd);
  assert.equal(pickDisk([ssd, usb]), ssd);
  for (const it of ['usb', 'USBSTOR', '1394', 'SD', 'MMC']) {
    assert.equal(pickDisk([{ device: 'disk0', serialNum: 'REMOVABLE', interfaceType: it }, { device: 'disk5', serialNum: 'FIXED1' }]).serialNum, 'FIXED1', it);
  }
  // A drive with no number sorts last.
  assert.equal(pickDisk([{ device: 'nvme', serialNum: 'NONUM' }, { device: '/dev/sda2', serialNum: 'NUM2' }]).serialNum, 'NUM2');
});

test('pickDisk: then any disk with a serial, then the first in the list; nothing for an empty list', () => {
  const usbA = { device: 'disk3', serialNum: 'USB-AAAA', interfaceType: 'USB' };
  const usbB = { device: 'disk1', serialNum: 'USB-BBBB', interfaceType: 'USB' };
  assert.equal(pickDisk([usbA, usbB]), usbB);
  const a = { device: 'disk2', serialNum: '' };
  const b = { device: 'disk1', serialNum: 'ab' };
  assert.equal(pickDisk([a, b]), a, 'no usable serial anywhere: the first entry as listed');
  assert.equal(pickDisk([]), null);
  assert.equal(pickDisk(null), null);
  assert.equal(pickDisk([null, undefined]), null);
});

test('getMachineId: a reliable hardware id is written once and then read back without asking the hardware', async () => {
  const dir = tmp();
  let asked = 0;
  const si = { cpu: async () => { asked += 1; return CPU; }, diskLayout: async () => [{ device: 'disk0', serialNum: 'SERIAL-1' }] };
  const id = await getMachineId({ userDataDir: dir, si });
  assert.equal(id, sha32('Intel(R) Core(TM) i7-9700K-Intel-SERIAL-1'));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  assert.equal(saved.id, id);
  assert.ok(!Number.isNaN(Date.parse(saved.createdAt)));
  const again = await getMachineId({ userDataDir: dir, si: { cpu: () => { throw new Error('must not ask'); }, diskLayout: () => [] } });
  assert.equal(again, id);
  assert.equal(asked, 1);
});

test('getMachineId: a cached file wins only when it holds 32 lowercase hex', async () => {
  const dir = tmp();
  const si = { cpu: async () => CPU, diskLayout: async () => [] };
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ id: 'ABCDEF0123456789ABCDEF0123456789' }));
  const id = await getMachineId({ userDataDir: dir, si });
  assert.equal(id, sha32('Intel(R) Core(TM) i7-9700K-Intel-nodisk'));
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ id: 'abcdef0123456789abcdef0123456789' }));
  assert.equal(await getMachineId({ userDataDir: dir, si }), 'abcdef0123456789abcdef0123456789');
});

test('getMachineId: an unreliable id (no disk serial) is returned but never cached', async () => {
  const dir = tmp();
  const id = await getMachineId({ userDataDir: dir, si: { cpu: async () => CPU, diskLayout: async () => [] } });
  assert.equal(id, sha32('Intel(R) Core(TM) i7-9700K-Intel-nodisk'));
  assert.equal(fs.existsSync(path.join(dir, FILE)), false);
});

test('getMachineId: a hardware read that fails gives the hostname fallback, uncached', async () => {
  const dir = tmp();
  const id = await getMachineId({ userDataDir: dir, si: { cpu: async () => { throw new Error('wmi'); }, diskLayout: async () => [] } });
  assert.equal(id, fallback());
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(fs.existsSync(path.join(dir, FILE)), false);
});

test('getMachineId as main.js calls it (si given as a function): the hostname fallback, every launch the same', async () => {
  const dir = tmp();
  const si = () => ({ cpu: async () => CPU, diskLayout: async () => [{ device: 'disk0', serialNum: 'SERIAL-1' }] });
  const a = await getMachineId({ userDataDir: dir, si });
  const b = await getMachineId({ userDataDir: dir, si });
  assert.equal(a, fallback());
  assert.equal(b, a);
  assert.equal(fs.existsSync(path.join(dir, FILE)), false);
});

test('getMachineId without a profile folder: computed, nothing written', async () => {
  const id = await getMachineId({ userDataDir: '', si: { cpu: async () => CPU, diskLayout: async () => [{ device: 'disk0', serialNum: 'SERIAL-1' }] } });
  assert.equal(id, sha32('Intel(R) Core(TM) i7-9700K-Intel-SERIAL-1'));
});
