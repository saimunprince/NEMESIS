'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// Registry for the domain IPC files. main.js calls registerDomainHandlers() early, before any
// window or service exists, and fills in the services later through the setters. Each handler
// asks for its service through a getter when a request arrives, so a late service is picked up.

const slots = {
  mainWindow: null,
  awareness: null,
  memory: null,
  faceLock: null,
  voiceBeta: null,
  fileMemory: null,
  visualMemory: null,
  identity: null,
  memoryScope: null,
  // Main's own yes / no question (services/own-question.js) and the interface language, for a change that
  // must not happen on the page's word alone (voice-beta-handlers.js, R3-SEC-2).
  ownQuestion: null,
  language: null,
};

// With People's per-person memory on, the memory and file-memory channels talk to the
// person's own stores. The getters exported below still give main.js the app's own ones.
function memoryForRequest() {
  const scope = slots.memoryScope;
  return scope ? scope.memory() : slots.memory;
}

function fileMemoryForRequest() {
  const scope = slots.memoryScope;
  return scope ? scope.fileMemory() : slots.fileMemory;
}

function registerDomainHandlers() {
  require('./system-handlers').registerSystemHandlers();
  require('./skills-handlers').registerSkillsHandlers();
  require('./awareness-handlers').registerAwarenessHandlers({ getAwarenessManager: () => slots.awareness });
  require('./memory-handlers').registerMemoryHandlers({ getMemoryService: memoryForRequest });
  require('./facelock-handlers').registerFaceLockHandlers({ getFaceLockManager: () => slots.faceLock });
  require('./voice-beta-handlers').registerVoiceBetaHandlers({
    getVoiceBetaManager: () => slots.voiceBeta,
    getOwnQuestion: () => slots.ownQuestion,
    getLanguage: () => (typeof slots.language === 'function' ? slots.language() : 'en'),
  });
  require('./file-memory-handlers').registerFileMemoryHandlers({ getFileMemoryService: fileMemoryForRequest });
  require('./visual-memory-handlers').registerVisualMemoryHandlers({
    getVisualMemoryService: () => slots.visualMemory,
    getMainWindow: () => slots.mainWindow,
  });
  require('./identity-handlers').registerIdentityHandlers({
    getIdentityService: () => slots.identity,
    getMainWindow: () => slots.mainWindow,
    getSpeakerEngine: () => slots.voiceBeta,
  });
  require('./world-feed-handlers').registerWorldFeedHandlers();
  require('./weather-handlers').registerWeatherHandlers();
}

module.exports = {
  registerDomainHandlers,
  setMainWindow: (win) => { slots.mainWindow = win; },
  getMainWindow: () => slots.mainWindow,
  setAwarenessManager: (m) => { slots.awareness = m; },
  getAwarenessManager: () => slots.awareness,
  setMemoryService: (s) => { slots.memory = s; },
  getMemoryService: () => slots.memory,
  setFaceLockManager: (m) => { slots.faceLock = m; },
  getFaceLockManager: () => slots.faceLock,
  setVoiceBetaManager: (m) => { slots.voiceBeta = m; },
  getVoiceBetaManager: () => slots.voiceBeta,
  setFileMemoryService: (s) => { slots.fileMemory = s; },
  getFileMemoryService: () => slots.fileMemory,
  setVisualMemoryService: (s) => { slots.visualMemory = s; },
  getVisualMemoryService: () => slots.visualMemory,
  setIdentityService: (s) => { slots.identity = s; },
  getIdentityService: () => slots.identity,
  setMemoryScope: (scope) => { slots.memoryScope = scope || null; },
  setOwnQuestion: (ask) => { slots.ownQuestion = typeof ask === 'function' ? ask : null; },
  setLanguageReader: (read) => { slots.language = typeof read === 'function' ? read : null; },
};
