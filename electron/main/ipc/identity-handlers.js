const { ipcMain } = require('electron');
const {
  objectArg, stringArg, enumArg, boolArg, vectorListArg, arrayArg, guard,
} = require('./validate');

// IPC surface for People and identity (services/identity/service.js).
//
// The page does the seeing (camera, face mesh, the 128-number face print); every decision is made
// in the service. Stored prints, PIN records and match scores never leave the main process.
//
// Only the MAIN window may call the channels that change or prove anything: the player, info and
// browser sub-windows share the preload, and none of them is a place to enrol a face or type a PIN.
//
// A malformed payload is answered `{ ok:false, reason:'bad_input' }` and never counts as a PIN try.

const ID_MAX = 32;
const PIN_MAX = 32;
const ROLES = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];
const MODALITIES = ['face', 'voice', 'memory'];
const EFFECTS = ['allow', 'confirm', 'prove', 'deny', ''];
const MAX_TEMPLATES = 12;
const MAX_FACES = 8;
const MAX_PROBES = 8;

const idArg = (value, field = 'profileId') => stringArg(value, { field, max: ID_MAX, pattern: /^[a-f0-9]{8,32}$/ });
const text = (value, field, max) => stringArg(value, { field, max, optional: true }) || '';

const cleanSetEnabled = (raw) => {
  const a = objectArg(raw);
  return { enabled: boolArg(a.enabled, { field: 'enabled', optional: false }), ownerName: text(a.ownerName, 'ownerName', 80), pin: text(a.pin, 'pin', PIN_MAX) };
};
const cleanBiometrics = (raw) => ({ on: boolArg(objectArg(raw).on, { field: 'on', optional: false }) });
const cleanProfile = (raw) => {
  const a = objectArg(raw);
  return {
    id: a.id == null || a.id === '' ? undefined : idArg(a.id, 'id'),
    name: stringArg(a.name, { field: 'name', max: 80 }),
    nickname: text(a.nickname, 'nickname', 60),
    relationship: text(a.relationship, 'relationship', 60),
    role: enumArg(a.role, ROLES, { field: 'role', optional: true }),
    language: text(a.language, 'language', 24),
    style: text(a.style, 'style', 300),
    enabled: boolArg(a.enabled, { field: 'enabled' }),
    pin: text(a.pin, 'pin', PIN_MAX),
  };
};
const cleanId = (raw) => ({ id: idArg(objectArg(raw).id, 'id') });
const cleanPermission = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), action: stringArg(a.action, { field: 'action', max: 40, pattern: /^[a-z_]{2,40}$/ }), effect: enumArg(a.effect ?? '', EFFECTS, { field: 'effect' }) };
};
const cleanConsent = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), modality: enumArg(a.modality, MODALITIES, { field: 'modality' }), granted: boolArg(a.granted, { field: 'granted', optional: false }), textVersion: text(a.textVersion, 'textVersion', 24) };
};
const cleanEnrollFace = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), templates: vectorListArg(a.templates, { field: 'templates', max: MAX_TEMPLATES }), condition: text(a.condition, 'condition', 40) };
};
const cleanClear = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), modality: enumArg(a.modality, ['face', 'voice'], { field: 'modality' }) };
};
const cleanPin = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), pin: stringArg(a.pin, { field: 'pin', max: PIN_MAX }) };
};
const cleanObserve = (raw) => {
  const faces = arrayArg(objectArg(raw).faces, { field: 'faces', max: MAX_FACES });
  return { faces: faces.map((probes, i) => vectorListArg(probes, { field: `faces[${i}]`, max: MAX_PROBES })) };
};

function registerIdentityHandlers({ getIdentityService, getMainWindow }) {
  const off = () => ({ ok: false, reason: 'unavailable' });

  const fromMain = (event) => {
    const win = getMainWindow();
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
  };

  /** A channel only the main window may use. */
  const mainOnly = (fn, clean) => async (event, raw) => {
    const service = getIdentityService();
    if (!service) return off();
    if (!fromMain(event)) return { ok: false, reason: 'forbidden' };
    return guard(
      () => fn(service, clean ? clean(raw) : {}),
      () => ({ ok: false, reason: 'bad_input' }),
      () => ({ ok: false, reason: 'error' }),
    )();
  };

  // Read-only, and every window needs it to show who Jarvis is dealing with.
  ipcMain.handle('identity:status', () => {
    const service = getIdentityService();
    if (!service) return { supported: false, available: false, enabled: false, hasOwner: false };
    try { return service.status(); } catch { return { supported: false, available: false, enabled: false, hasOwner: false }; }
  });

  ipcMain.handle('identity:profiles', mainOnly((s) => s.listProfiles()));
  ipcMain.handle('identity:set-enabled', mainOnly((s, a) => s.setEnabled(a), cleanSetEnabled));
  ipcMain.handle('identity:set-biometrics', mainOnly((s, a) => s.setBiometrics(a), cleanBiometrics));
  ipcMain.handle('identity:profile-save', mainOnly((s, a) => s.saveProfile(a), cleanProfile));
  ipcMain.handle('identity:profile-delete', mainOnly((s, a) => s.deleteProfile(a), cleanId));
  ipcMain.handle('identity:permission-set', mainOnly((s, a) => s.setPermission(a), cleanPermission));
  ipcMain.handle('identity:consent-set', mainOnly((s, a) => s.setConsent(a), cleanConsent));
  ipcMain.handle('identity:face-enroll', mainOnly((s, a) => s.enrollFace(a), cleanEnrollFace));
  ipcMain.handle('identity:biometric-clear', mainOnly((s, a) => s.clearBiometric(a), cleanClear));
  ipcMain.handle('identity:pin-set', mainOnly((s, a) => s.setPin(a), cleanPin));
  ipcMain.handle('identity:authenticate', mainOnly((s, a) => s.authenticate(a), cleanPin));
  ipcMain.handle('identity:end-proof', mainOnly((s) => s.endProof()));
  ipcMain.handle('identity:observe-faces', mainOnly((s, a) => s.observeFaces(a), cleanObserve));
  ipcMain.handle('identity:camera-off', mainOnly((s) => { s.cameraOff(); return { ok: true }; }));
}

module.exports = {
  registerIdentityHandlers,
  cleanSetEnabled, cleanProfile, cleanPermission, cleanConsent, cleanEnrollFace, cleanClear, cleanPin, cleanObserve, cleanId,
};
