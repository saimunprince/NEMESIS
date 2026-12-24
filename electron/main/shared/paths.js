'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// Fixed file names inside the app's userData folder. These names are a data contract: files
// written by earlier versions must still be found, so none of them may change.

const path = require('path');

const FILES = Object.freeze({
  getUserProfilePath: 'user_profile.json',
  getFolderConfigPath: 'imported_folders.json',
  getSecretKeyPath: 'secret_key.json',
  getGroqKeyPath: 'groq_key.json',
  getOpenAIKeyPath: 'openai_key.json',
  getOpenRouterKeyPath: 'openrouter_key.json',
  getChatsPath: 'chats.json',
  getWhatsAppSettingsPath: 'whatsapp_settings.json',
  getGoogleAuthPath: 'google_oauth.json',
});

// userData is asked for on every call: main.js may move it (test profile) after this is made.
function createPaths(app) {
  const getters = {};
  for (const [getter, fileName] of Object.entries(FILES)) {
    getters[getter] = () => path.join(app.getPath('userData'), fileName);
  }
  return getters;
}

module.exports = { createPaths };
