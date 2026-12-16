const { registerSkillsHandlers } = require('./skills-handlers');
const { registerSystemHandlers } = require('./system-handlers');
const { registerAwarenessHandlers } = require('./awareness-handlers');
const { registerMemoryHandlers } = require('./memory-handlers');
const { registerFaceLockHandlers } = require('./facelock-handlers');
const { registerVoiceBetaHandlers } = require('./voice-beta-handlers');
const { registerFileMemoryHandlers } = require('./file-memory-handlers');
const { registerVisualMemoryHandlers } = require('./visual-memory-handlers');
const { registerWorldFeedHandlers } = require('./world-feed-handlers');
const { registerWeatherHandlers } = require('./weather-handlers');
const { registerIdentityHandlers } = require('./identity-handlers');

// Shared state for cross-module access (set by main.js after window creation)
let _mainWindow = null;
let _awarenessManager = null;
let _memoryService = null;
let _faceLockManager = null;
let _voiceBetaManager = null;
let _fileMemoryService = null;
let _visualMemoryService = null;
let _identityService = null;
// People, each person's own memory (services/identity/memory-scope.js). Until main.js sets it, and
// while its switch is off, the two memory getters below hand back the app's own services untouched.
let _memoryScope = null;

function registerDomainHandlers() {
  registerSystemHandlers();
  registerSkillsHandlers();
  // Awareness (Proactive Presence ki aankhein). Managers getter se aate hain, seedhi value
  // se nahi: ye handlers window banne se PEHLE register hote hain, aur managers
  // us waqt mojood hi nahi hote — main.js unhe baad mein set karta hai.
  registerAwarenessHandlers({
    getAwarenessManager: () => _awarenessManager,
  });
  // Memory Core (Jarvis ki apni yaadash). Getter, same reason as above.
  registerMemoryHandlers({
    getMemoryService: () => (_memoryScope ? _memoryScope.memory() : _memoryService),
  });
  // Face Lock (Settings → Profile ka taala). Getter, same reason as above.
  registerFaceLockHandlers({
    getFaceLockManager: () => _faceLockManager,
  });
  // Jarvis Voice (Beta): doosra, alag voice assistant — user ki apni API keys par.
  // Getter, same reason as above.
  registerVoiceBetaHandlers({
    getVoiceBetaManager: () => _voiceBetaManager,
  });
  // Nayi yaadash — ek folder (%APPDATA%\Jarvis\Memory). Getter, same reason as above.
  registerFileMemoryHandlers({
    getFileMemoryService: () => (_memoryScope ? _memoryScope.fileMemory() : _fileMemoryService),
  });
  // Tasveer wali yaadein + chehre ki pehchan (sab isi PC par). Getter, same reason as above.
  registerVisualMemoryHandlers({
    getVisualMemoryService: () => _visualMemoryService,
    getMainWindow: () => _mainWindow,
  });
  // People and identity (several people, one Jarvis). Getter, same reason as above.
  registerIdentityHandlers({
    getIdentityService: () => _identityService,
    getMainWindow: () => _mainWindow,
    // The voice engine makes the speaker prints (voice-beta-manager `speakerPrint`).
    getSpeakerEngine: () => _voiceBetaManager,
  });
  // World Feed: apni khabrein (khule zariye se), main process mein cache.
  registerWorldFeedHandlers();
  // Mausam ("Around you"): MET Norway, main process mein cache.
  registerWeatherHandlers();
}

function setMainWindow(win) { _mainWindow = win; }
function getMainWindow() { return _mainWindow; }
function getAwarenessManager() { return _awarenessManager; }
function setAwarenessManager(mgr) { _awarenessManager = mgr; }
function getMemoryService() { return _memoryService; }
function setMemoryService(svc) { _memoryService = svc; }
function getFaceLockManager() { return _faceLockManager; }
function setFaceLockManager(mgr) { _faceLockManager = mgr; }
function getVoiceBetaManager() { return _voiceBetaManager; }
function setVoiceBetaManager(mgr) { _voiceBetaManager = mgr; }
function getFileMemoryService() { return _fileMemoryService; }
function setFileMemoryService(svc) { _fileMemoryService = svc; }
function getVisualMemoryService() { return _visualMemoryService; }
function setVisualMemoryService(svc) { _visualMemoryService = svc; }

function getIdentityService() { return _identityService; }
function setIdentityService(service) { _identityService = service; }
function setMemoryScope(scope) { _memoryScope = scope || null; }

module.exports = {
  getIdentityService,
  setIdentityService,
  setMemoryScope,
  registerDomainHandlers,
  setMainWindow,
  getMainWindow,
  getAwarenessManager,
  setAwarenessManager,
  getMemoryService,
  setMemoryService,
  getFaceLockManager,
  setFaceLockManager,
  getVoiceBetaManager,
  setVoiceBetaManager,
  getFileMemoryService,
  setFileMemoryService,
  getVisualMemoryService,
  setVisualMemoryService,
};
