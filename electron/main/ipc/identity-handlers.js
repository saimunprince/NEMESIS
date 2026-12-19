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
  // lockPin: the Face Lock PIN, asked before the first Owner is made when Face Lock is set up.
  return { enabled: boolArg(a.enabled, { field: 'enabled', optional: false }), ownerName: text(a.ownerName, 'ownerName', 80), pin: text(a.pin, 'pin', PIN_MAX), lockPin: text(a.lockPin, 'lockPin', PIN_MAX) };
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
    // Their memory may be used while others are around. Left out: the stored choice stays.
    privateWithOthers: boolArg(a.privateWithOthers, { field: 'privateWithOthers' }),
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
  // currentPin: one's own PIN typed again to change it (identity:pin-set); not read by authenticate.
  return { profileId: idArg(a.profileId), pin: stringArg(a.pin, { field: 'pin', max: PIN_MAX }), currentPin: text(a.currentPin, 'currentPin', PIN_MAX) };
};
// Start again after the keys were lost: only an explicit `confirm: true` is read.
const cleanReset = (raw) => ({ confirm: boolArg(objectArg(raw).confirm, { field: 'confirm', optional: false }) });
// Each person's own memory: a switch, and whose memory is meant. Never a path, never content.
const cleanPersonMemory = (raw) => ({ on: boolArg(objectArg(raw).on, { field: 'on', optional: false }) });
const cleanMemoryOf = (raw) => ({ profileId: idArg(objectArg(raw).profileId) });
const cleanMemoryPause = (raw) => {
  const a = objectArg(raw);
  return { profileId: idArg(a.profileId), paused: boolArg(a.paused, { field: 'paused', optional: false }) };
};
// One voice recording: 16-bit mono PCM as base64, at most 30 s at 16 kHz (the engine's own limit).
const VOICE_SAMPLE_MAX_B64 = 1_400_000;
const VOICE_RATES = [16000, 24000, 48000];
const cleanVoiceSample = (raw) => {
  const a = objectArg(raw);
  return {
    profileId: idArg(a.profileId),
    pcm: stringArg(a.pcm, { field: 'pcm', max: VOICE_SAMPLE_MAX_B64, min: 1000, pattern: /^[A-Za-z0-9+/]+={0,2}$/ }),
    sampleRate: enumArg(a.sampleRate, VOICE_RATES, { field: 'sampleRate' }),
  };
};
const cleanProfileId = (raw) => ({ profileId: idArg(objectArg(raw).profileId) });
// The switch for proof by the system's own prompt: the one thing those channels take from the page.
const cleanOsProof = (raw) => ({ on: boolArg(objectArg(raw).on, { field: 'on', optional: false }) });

const cleanObserve = (raw) => {
  const faces = arrayArg(objectArg(raw).faces, { field: 'faces', max: MAX_FACES });
  return { faces: faces.map((probes, i) => vectorListArg(probes, { field: `faces[${i}]`, max: MAX_PROBES })) };
};

/** Why a recording gave no print, as the page may be told. Anything else is "the engine is not there". */
const VOICE_REASONS = new Set(['too_short', 'too_quiet', 'too_loud', 'no_print', 'no_model']);
/** The sound checks of a recording, numbers only. */
function quality(q) {
  if (!q || typeof q !== 'object') return undefined;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return { secs: n(q.secs), speechSecs: n(q.speech_secs), levelDb: n(q.level_db), clipped: q.clipped === true };
}

function registerIdentityHandlers({ getIdentityService, getMainWindow, getSpeakerEngine = () => null, pickSaveFile = null }) {
  const off = () => ({ ok: false, reason: 'unavailable' });

  /** Where a memory export is written: a save dialog of the main process, over the main window. */
  const askSaveFile = async (name) => {
    if (typeof pickSaveFile === 'function') return pickSaveFile(name);
    const { dialog } = require('electron');
    const win = getMainWindow();
    const options = { title: 'Export memory', defaultPath: name, filters: [{ name: 'JSON', extensions: ['json'] }] };
    const picked = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    return picked && !picked.canceled && picked.filePath ? picked.filePath : '';
  };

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
  ipcMain.handle('identity:set-policy-mode', mainOnly((s, a) => s.setPolicyMode(a), (raw) => ({ mode: enumArg(objectArg(raw).mode, ['log', 'enforce'], { field: 'mode' }) })));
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
  // Voice enrolment: the page records, the engine turns one recording into a print, the service
  // keeps the prints until the person finishes. The recording is not kept anywhere and the print
  // never comes back to the page: only the sound checks and the count do.
  ipcMain.handle('identity:voice-sample', mainOnly(async (s, a) => {
    const may = s.mayRecordVoice({ profileId: a.profileId });
    if (!may.ok) return may;
    const engine = getSpeakerEngine();
    if (!engine) return { ok: false, reason: 'engine_off' };
    // No enrolment recording while a voice conversation runs (before the print and after it).
    const live = () => { try { return typeof engine.inConversation === 'function' && engine.inConversation() === true; } catch { return true; } };
    if (live()) return { ok: false, reason: 'conversation_live' };
    const made = await engine.speakerPrint({ pcm: a.pcm, sampleRate: a.sampleRate });
    if (!made.ok) return { ok: false, reason: VOICE_REASONS.has(made.code) ? made.code : 'engine_off', quality: quality(made.quality) };
    if (live()) return { ok: false, reason: 'conversation_live' };
    const kept = s.addVoiceSample({ profileId: a.profileId, probes: made.probes, model: made.model });
    return { ...kept, quality: quality(made.quality) };
  }, cleanVoiceSample));
  ipcMain.handle('identity:voice-finish', mainOnly((s, a) => s.finishVoice(a), cleanProfileId));
  ipcMain.handle('identity:voice-cancel', mainOnly((s, a) => s.cancelVoice(a), cleanProfileId));

  ipcMain.handle('identity:camera-off', mainOnly((s) => { s.cameraOff(); return { ok: true }; }));
  // Start again, only while the keys are lost for good (service.keysLost): removes every person.
  ipcMain.handle('identity:reset', mainOnly((s, a) => s.resetAll(a), cleanReset));
  // The camera watch, per account: on needs what managing people needs, off needs nothing (service.setWatch).
  ipcMain.handle('identity:set-watch', mainOnly((s, a) => s.setWatch(a), (raw) => { const a = objectArg(raw); return { camera: boolArg(a.camera, { field: 'camera' }), everySec: enumArg(a.everySec, [10, 15, 20], { field: 'everySec', optional: true }) }; }));

  // Each person's own memory (services/identity/memory-scope.js). Who may do what is decided in the
  // main process from the person at the screen; the profile id only says WHOSE memory is meant.
  // Counts and the paused state may come back, never a word of anybody's memory.
  ipcMain.handle('identity:set-person-memory', mainOnly((s, a) => s.setPersonMemory(a), cleanPersonMemory));
  ipcMain.handle('identity:memory-info', mainOnly((s, a) => s.memoryInfo(a), cleanMemoryOf));
  ipcMain.handle('identity:memory-pause', mainOnly((s, a) => s.pauseMemory(a), cleanMemoryPause));
  ipcMain.handle('identity:memory-delete', mainOnly((s, a) => s.deleteMemory(a), cleanMemoryOf));
  // The file is chosen in a save dialog opened here, after the service said this person may export.
  // Nothing the page sends is used as a path.
  ipcMain.handle('identity:memory-export', mainOnly(async (s, a) => {
    const may = s.mayExportMemory(a);
    if (!may || may.ok !== true) return may || off();
    const file = await askSaveFile(`jarvis-memory-${new Date().toISOString().slice(0, 10)}.json`);
    if (typeof file !== 'string' || !file) return { ok: false, reason: 'cancelled' };
    return s.exportMemory(a, file);
  }, cleanMemoryOf));

  // Proof by the system's own prompt (services/identity/os-proof.js): off by default, and it can
  // only ever prove the Owner. The prompt takes nothing from the page: no name, no reason, no id.
  ipcMain.handle('identity:os-proof-status', mainOnly((s) => s.osProofStatus()));
  ipcMain.handle('identity:set-os-proof', mainOnly((s, a) => s.setOsProof(a), cleanOsProof));
  ipcMain.handle('identity:prove-os', mainOnly((s) => s.proveByOs()));
}

module.exports = {
  registerIdentityHandlers,
  cleanVoiceSample, cleanProfileId,
  cleanSetEnabled, cleanProfile, cleanPermission, cleanConsent, cleanEnrollFace, cleanClear, cleanPin, cleanObserve, cleanId, cleanReset,
};
