const { contextBridge, ipcRenderer, webFrame } = require('electron');

// ── SECURITY: renderer -> main ka darwaza ab allowlisted hai ────────────────
//
// Pehle `invoke(channel)` har channel ko seedha main process tak pohncha deta
// tha. Renderer mein Node integration bhi ON tha. Yani page ke JS mein ek bug
// (koi injected HTML, koi ghalat link) = user ke PC par poora control.
//
// Ab:
//   1. Renderer mein Node nahi (main.js: nodeIntegration false, sandbox default).
//   2. Sirf neeche wale channels invoke/send ho sakte hain — wohi jo main
//      process asal mein handle karta hai. Anjaan channel par saaf error
//      (wohi shakl jo Electron "No handler registered" par deta hai), taake
//      purane call-sites ka catch waise hi chale.
//
// Ye list HAATH SE MAT LIKHO. `npm run ipc:allowlist` electron/ ko scan kar ke
// (ipcMain.handle / ipcMain.on / refuseKeyWrite) block dobara banata hai, aur
// `npm run ipc:check` batata hai ke renderer koi aisa channel to nahi bula
// raha jo list mein nahi. Build (build-production.js) check khud chalata hai.
//
// Renderer -> main ke `on()` (main -> renderer events) par pehra nahi hai:
// sunna koi ikhtiyar nahi deta.

// @generated-ipc-allowlist:start
const INVOKE_CHANNELS = new Set([
    'access-check',
    'access-get-envelope',
    'auth-delete',
    'auth-get-profile',
    'auth-get-stored',
    'auth-logout-device',
    'auth-save',
    'auth-start-callback-server',
    'auth-stop-callback-server',
    'awareness:configure',
    'awareness:log',
    'awareness:screenshot',
    'awareness:snapshot',
    'check-for-updates',
    'clear-history',
    'clipboard-read',
    'clipboard-write',
    'close-info-panel',
    'close-window',
    'computer:configure',
    'computer:result',
    'computer:run',
    'computer:status',
    'computer:stop',
    'desktop-get-active-window',
    'desktop-get-screen-size',
    'desktop-list-windows',
    'desktop-mouse-click',
    'desktop-mouse-drag',
    'desktop-mouse-move',
    'desktop-mouse-toggle',
    'desktop-open-application',
    'desktop-screenshot',
    'desktop-scroll',
    'download-update',
    'facelock:change-pin',
    'facelock:disable',
    'facelock:enroll',
    'facelock:lock-now',
    'facelock:status',
    'facelock:verify-face',
    'facelock:verify-pin',
    'fetch-dashboard-data',
    'file-memory:agent',
    'file-memory:card',
    'file-memory:delete',
    'file-memory:grep',
    'file-memory:list',
    'file-memory:open-folder',
    'file-memory:read',
    'file-memory:save',
    'file-memory:status',
    'file-memory:tool',
    'found-us:config',
    'found-us:save',
    'gesture:get-state',
    'gesture:hud',
    'gesture:hud-init',
    'gesture:set-prefs',
    'gesture:start',
    'gesture:stop',
    'get-app-version',
    'get-auto-update-enabled',
    'get-custom-models',
    'get-detailed-system-info',
    'get-documents-path',
    'get-gemini-token',
    'get-gemini-token-backup',
    'get-groq-token',
    'get-info-panel-data',
    'get-notes-path',
    'get-openai-token',
    'get-openrouter-models',
    'get-openrouter-token',
    'get-prefer-direct-gemini',
    'get-processes',
    'get-jarvis-data-path',
    'get-stored-user',
    'get-sub-agent-config',
    'get-voice-assistant-mode',
    'get-voice-provider',
    'get-wake-word-enabled',
    'http-fetch',
    'initialize-vault',
    'install-update',
    'keyboard-press',
    'keyboard-type',
    'kill-process',
    'license-passed',
    'load-chats',
    'load-contacts',
    'load-dashboard-settings',
    'load-history',
    'load-history-settings',
    'load-imported-folders',
    'load-memories',
    'load-notes',
    'load-tasks',
    'load-user-profile',
    'mcp-add',
    'mcp-list',
    'mcp-remove',
    'mcp-test',
    'media:control',
    'media:play',
    'memory:append-turns',
    'memory:backup',
    'memory:character-event',
    'memory:character-events',
    'memory:context',
    'memory:detail',
    'memory:due',
    'memory:export',
    'memory:follow-up',
    'memory:forget',
    'memory:forget-query',
    'memory:intention-add',
    'memory:intention-resolve',
    'memory:intentions',
    'memory:list',
    'memory:llm-ready',
    'memory:llm-reply',
    'memory:pin',
    'memory:recall',
    'memory:recall-finish',
    'memory:recall-pack',
    'memory:recall-usage',
    'memory:remember',
    'memory:session-ended',
    'memory:session-turns',
    'memory:sessions',
    'memory:set-busy',
    'memory:set-digest',
    'memory:set-paused',
    'memory:status',
    'memory:update',
    'minimize-window',
    'onboarding:machine-scan',
    'onboarding:step',
    'open-external-link',
    'open-info-panel',
    'open-neural-browser',
    'open-vault-folder',
    'payment-claim-status',
    'payment-claim-submit',
    'pick-and-read-files',
    'pick-folder',
    'plan-menu',
    'play-youtube-video',
    'polar-checkout',
    'presence:command',
    'presence:frame',
    'presence:get-state',
    'presence:go-desktop',
    'presence:hit',
    'presence:host-ready',
    'presence:open-main',
    'presence:overlay-ready',
    'presence:set-prefs',
    'presence:snapshot',
    'presence:wallpaper-ready',
    'ptt:get-state',
    'ptt:recording',
    'ptt:set-prefs',
    'read-bootstrap-files',
    'read-file-content',
    'register-vertex-token',
    'report-character',
    'save-auto-update-enabled',
    'save-chats',
    'save-contacts',
    'save-custom-models',
    'save-dashboard-settings',
    'save-gemini-token',
    'save-gemini-token-backup',
    'save-groq-token',
    'save-history',
    'save-history-settings',
    'save-image',
    'save-imported-folders',
    'save-lead',
    'save-memories',
    'save-notes',
    'save-openai-token',
    'save-openrouter-token',
    'save-prefer-direct-gemini',
    'save-sub-agent-config',
    'save-tasks',
    'save-user-profile',
    'save-voice-assistant-mode',
    'save-voice-provider',
    'search-files-content',
    'send-notification',
    'set-wake-word-enabled',
    'set-wake-word-name',
    'skills-delete',
    'skills-get-all',
    'skills-load-content',
    'skills-open-folder',
    'skills-save',
    'skills-toggle',
    'startup:get-launch',
    'startup:get-state',
    'startup:set-enabled',
    'startup:used',
    'jarvis-cloud-device-key-clear',
    'jarvis-cloud-device-key-get',
    'jarvis-cloud-device-key-save',
    'jarvis-cloud-supabase-config',
    'jarvis-cloud-token',
    'subscription-portal',
    'support-contact',
    'system-cancel-command',
    'system-exec-command',
    'system-fs-op',
    'system-open',
    'tutorial-video:info',
    'tutorial-video:open-external',
    'visual-hub-capture',
    'visual-hub-capture-page',
    'visual-memory:face-enroll',
    'visual-memory:face-forget',
    'visual-memory:face-identify',
    'visual-memory:face-photo',
    'visual-memory:face-rename',
    'visual-memory:face-status',
    'visual-memory:forget',
    'visual-memory:open',
    'visual-memory:photos',
    'visual-memory:save',
    'visual-memory:status',
    'visual-memory:thumb',
    'visual-memory:update',
    'voice-beta:check-provider',
    'voice-beta:forget-session',
    'voice-beta:get-config',
    'voice-beta:hangup',
    'voice-beta:leave',
    'voice-beta:reminders',
    'voice-beta:save-config',
    'voice-beta:soul-stop',
    'voice-beta:soul-think',
    'voice-beta:stage-files',
    'voice-beta:start',
    'voice-beta:status',
    'voice-beta:visual-run',
    'voice-beta:visual-stop',
    'voice-beta:visual-warm',
    'voice-beta:web-search',
    'voice-beta:work-close',
    'voice-beta:work-idle',
    'voice-beta:work-status',
    'voice-beta:work-stop',
    'voice-beta:work-task',
    'voice-beta:work-warm',
    'voice-beta:world-run',
    'voice-beta:world-stop',
    'weather:get',
    'web-search',
    'window-control',
    'world-feed:get',
    'world-feed:open',
    'write-bootstrap-file',
]);
// @generated-ipc-allowlist:end

const isAllowed = (channel) => typeof channel === 'string' && INVOKE_CHANNELS.has(channel);
const blocked = (kind, channel) => {
    const err = new Error(`No handler registered for '${String(channel)}' (blocked by preload allowlist, ${kind})`);
    console.warn('[Jarvis][ipc]', err.message);
    return err;
};

contextBridge.exposeInMainWorld('electronAPI', {
    // ... existing apis ...
    onUpdateLog: (callback) => ipcRenderer.on('update-log', (_event, value) => callback(value)),
    // ... existing apis ...
    setZoomFactor: (factor) => webFrame.setZoomFactor(factor),
    getZoomFactor: () => webFrame.getZoomFactor(),
    // Start with Windows: ye window PC start par chupchaap uthi (main.js RENDERER_QUIET_ARG).
    // Sync chahiye — boot ki awaaz pehle hi render par bajti hai. Baad ki halat 'startup:launch' event se.
    launch: { quiet: (() => { try { return process.argv.includes('--jarvis-quiet-launch'); } catch { return false; } })() },
    invoke: (channel, ...args) =>
        isAllowed(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(blocked('invoke', channel)),
    send: (channel, ...args) => {
        if (isAllowed(channel)) ipcRenderer.send(channel, ...args);
        else blocked('send', channel);
    },
    on: (channel, callback) => {
        if (typeof channel !== 'string' || typeof callback !== 'function') return () => {};
        const subscription = (_event, ...args) => callback(...args);
        ipcRenderer.on(channel, subscription);
        return () => ipcRenderer.removeListener(channel, subscription);
    },
    // Auto-update APIs
    onUpdateStatus: (callback) => {
        const subscription = (_event, data) => callback(data);
        ipcRenderer.on('update-status', subscription);
        return () => ipcRenderer.removeListener('update-status', subscription);
    },
    installUpdate: () => ipcRenderer.invoke('install-update'),
    checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
});

// ---- Product rules: controls that must never be shown -----------------------------------------
// Jarvis has no billing, no subscription, no hosted cloud and no vendor support/feedback channels.
// Header and Settings entries are hidden by attribute. tools/patch-bundle.js replaces the labels of
// every other such control with an invisible marker: MARK alone hides the enclosing button/link,
// MARK followed by n LIFT characters hides the n-th ancestor of the text's element (a whole card).
(() => {
    const MARK = '⁣⁣';
    const LIFT = '⁤';
    const CSS = [
        '[data-tour="billing"]', '[data-tour="feedback"]', '[data-tour="support"]',
        '[data-tour="settings-tab-subscription"]', '[data-tour="settings-tab-support"]',
        '[data-tour="settings-tab-demo_video"]', '[data-tour="settings-tab-whatsapp"]', '.ob-wa', '[data-jv-hidden]',
    ].join(',') + '{display:none!important}';
    const hide = (el) => { if (el && !el.hasAttribute('data-jv-hidden')) el.setAttribute('data-jv-hidden', ''); };
    const sweep = (root) => {
        try {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                const text = n.nodeValue || '';
                const at = text.indexOf(MARK);
                if (at < 0 || !n.parentElement) continue;
                let lift = 0;
                while (text[at + MARK.length + lift] === LIFT) lift++;
                let host = n.parentElement;
                if (lift) { for (let i = 0; i < lift && host.parentElement; i++) host = host.parentElement; }
                else host = host.closest('button, a, [role="button"]') || host;
                hide(host);
            }
        } catch { /* never break the page */ }
    };
    const start = () => {
        try {
            const style = document.createElement('style');
            style.textContent = CSS;
            (document.head || document.documentElement).appendChild(style);
            sweep(document.body || document.documentElement);
            new MutationObserver((records) => {
                for (const r of records) {
                    if (r.type === 'characterData') { if (r.target.parentElement) sweep(r.target.parentElement); continue; }
                    r.addedNodes.forEach((node) => { if (node.nodeType === 1) sweep(node); else if (node.nodeType === 3 && node.parentElement) sweep(node.parentElement); });
                }
            }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
