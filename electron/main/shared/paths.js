const path = require('path');

function createPaths(app) {
  return {
    getUserProfilePath: () => path.join(app.getPath('userData'), 'user_profile.json'),
    getFolderConfigPath: () => path.join(app.getPath('userData'), 'imported_folders.json'),
    getSecretKeyPath: () => path.join(app.getPath('userData'), 'secret_key.json'),
    getGroqKeyPath: () => path.join(app.getPath('userData'), 'groq_key.json'),
    getOpenAIKeyPath: () => path.join(app.getPath('userData'), 'openai_key.json'),
    getOpenRouterKeyPath: () => path.join(app.getPath('userData'), 'openrouter_key.json'),
    getChatsPath: () => path.join(app.getPath('userData'), 'chats.json'),
    getWhatsAppSettingsPath: () => path.join(app.getPath('userData'), 'whatsapp_settings.json'),
    getGoogleAuthPath: () => path.join(app.getPath('userData'), 'google_oauth.json'),
  };
}

module.exports = { createPaths };
