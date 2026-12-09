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
    'chrome:add-site',
    'chrome:open-extension-folder',
    'chrome:pair',
    'chrome:remove-site',
    'chrome:set',
    'chrome:status',
    'chrome:stop',
    'chrome:unpair',
    'clear-history',
    'clipboard-actions:copy',
    'clipboard-actions:get',
    'clipboard-actions:run',
    'clipboard-actions:set',
    'clipboard-read',
    'clipboard-write',
    'close-info-panel',
    'close-window',
    'computer:configure',
    'computer:result',
    'computer:run',
    'computer:status',
    'computer:stop',
    'connectors:add',
    'connectors:busy',
    'connectors:list',
    'connectors:preview',
    'connectors:remove',
    'connectors:set',
    'connectors:test',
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
    'diagnostics:export',
    'docindex:add-folder',
    'docindex:reindex',
    'docindex:remove-folder',
    'docindex:search',
    'docindex:set',
    'docindex:status',
    'docs:copy-image',
    'docs:open',
    'docs:preview',
    'docs:reveal',
    'docs:stat',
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
    'get-info-panel-data',
    'get-notes-path',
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
    'home:action',
    'home:forget',
    'home:set-allow',
    'home:set-connection',
    'home:state',
    'home:status',
    'home:test',
    'http-fetch',
    'initialize-vault',
    'install-update',
    'keyboard-press',
    'keyboard-type',
    'keys:copy-saved',
    'keys:show-saved',
    'kill-process',
    'lessons:clear',
    'lessons:list',
    'lessons:set',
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
    'mail-calendar:add-event',
    'mail-calendar:calendar',
    'mail-calendar:connect',
    'mail-calendar:disconnect',
    'mail-calendar:draft',
    'mail-calendar:follow-up',
    'mail-calendar:ics-add',
    'mail-calendar:ics-add-file',
    'mail-calendar:ics-list',
    'mail-calendar:ics-refresh',
    'mail-calendar:ics-remove',
    'mail-calendar:read',
    'mail-calendar:search',
    'mail-calendar:send',
    'mail-calendar:set-client',
    'mail-calendar:snooze',
    'mail-calendar:status',
    'mail-calendar:watch',
    'mail-calendar:watch-cancel',
    'mail-calendar:watch-set',
    'mcp-add',
    'mcp-list',
    'mcp-remove',
    'mcp-test',
    'media:control',
    'media:play',
    'memory:append-turns',
    'memory:backup',
    'meeting:close',
    'meeting:finish',
    'meeting:piece',
    'meeting:reveal',
    'meeting:settings-set',
    'meeting:start',
    'meeting:status',
    'meeting:stop',
    'memory:character-event',
    'memory:character-events',
    'memory:context',
    'memory:detail',
    'memory:entities',
    'memory:entity',
    'memory:due',
    'memory:export',
    'memory:import',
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
    'memory:embed-model',
    'memory:embed-reindex',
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
    'notif-reader:apps',
    'notif-reader:set',
    'notif-reader:status',
    'notif-reader:summary',
    'notify:get-settings',
    'notify:set-settings',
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
    'context-reminders:add',
    'context-reminders:delete',
    'context-reminders:list',
    'report-character',
    'routines:create',
    'routines:delete',
    'routines:list',
    'proactive:allow',
    'proactive:dismiss',
    'proactive:follow-ups',
    'proactive:quiet',
    'proactive:state',
    'routines:run-now',
    'routines:set-settings',
    'routines:update',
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
    'notify:recent',
    'phone:devices',
    'phone:revoke',
    'security:recent',
    'security:verify',
    'sidecars:status',
    'skills-toggle',
    'startup:get-launch',
    'startup:get-state',
    'startup:set-enabled',
    'startup:used',
    'cloud-account:google',
    'cloud-account:sign-in',
    'cloud-account:sign-out',
    'cloud-account:sign-up',
    'app-config:get',
    'language:get',
    'language:set',
    'ui:get',
    'ui:set',
    'app-config:sync',
    'cloud-account:status',
    'phone-link:info',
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
    'system:metrics',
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
    'voice-beta:approve-answer',
    'voice-beta:check-provider',
    'voice-beta:forget-session',
    'voice-beta:get-config',
    'voice-beta:hangup',
    'voice-beta:leave',
    'voice-beta:ollama-models',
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
    'voice-beta:tasks',
    'voice-beta:usage',
    'voice-beta:work-stop',
    'voice-beta:work-task',
    'voice-beta:work-warm',
    'voice-beta:world-run',
    'voice-beta:world-stop',
    'weather:get',
    'web-safety:get',
    'web-safety:set',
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

// Settings the owner keeps on the server (services/app-config.js), read once before the page's
// code runs: the page uses some of them while it loads.
const JARVIS_CONFIG = (() => { try { return ipcRenderer.sendSync('app-config:sync') || {}; } catch { return {}; } })();
contextBridge.exposeInMainWorld('jarvisConfig', Object.freeze({ ...JARVIS_CONFIG }));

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
        // Billing shows once the owner has set up payment (app_config "payment").
        ...(JARVIS_CONFIG.hasPayment ? [] : ['[data-tour="billing"]', '[data-tour="settings-tab-subscription"]']),
        // Support shows once the owner has set a contact (app_config "support").
        ...(JARVIS_CONFIG.hasSupport ? [] : ['[data-tour="support"]', '[data-tour="settings-tab-support"]']),
        '[data-tour="settings-tab-demo_video"]', '[data-jv-hidden]',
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

// ---- Jarvis account card ---------------------------------------------------------------------
// The profile menu (top right) gets one extra block: sign in, create an account, or sign out.
// Signed in, notes and to-dos sync and the phone can reach this PC; signed out, everything stays
// on this PC as before. It is drawn here, outside the app's own bundle, so it needs no patching.
(() => {
    const CARD_ID = 'jv-account-card';
    const css = `
#${CARD_ID}{margin:10px 12px 12px;padding:12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.45 Inter,"Segoe UI",system-ui,sans-serif;color:#dbeafe;white-space:normal;text-align:left;overflow-wrap:anywhere}
#${CARD_ID} h4{margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc}
#${CARD_ID} p{margin:0 0 9px;color:rgba(219,234,254,.62);font-size:12px}
#${CARD_ID} input{display:block;width:100%;box-sizing:border-box;margin:0 0 7px;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.45);color:#fff;font:inherit;outline:none}
#${CARD_ID} input:focus{border-color:rgba(56,189,248,.7)}
#${CARD_ID} .jv-row{display:flex;gap:7px}
#${CARD_ID} button{flex:1;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer}
#${CARD_ID} button.jv-main{background:#22d3ee;border-color:#22d3ee;color:#04222b}
#${CARD_ID} button:disabled{opacity:.5;cursor:default}
#${CARD_ID} .jv-note{margin:8px 0 0;min-height:16px;font-size:12px;color:#fca5a5}
#${CARD_ID} .jv-note.jv-good{color:#86efac}
#${CARD_ID} b{color:#fff;font-weight:600;word-break:break-all}
#${CARD_ID} .jv-phone{margin-top:12px;padding-top:11px;border-top:1px solid rgba(255,255,255,.08)}
#${CARD_ID} .jv-qr{display:block;width:150px;height:150px;margin:2px auto 8px;border-radius:10px}
#${CARD_ID} .jv-url{font:500 11.5px/1.5 "JetBrains Mono",Consolas,monospace;color:#7dd3fc;text-align:center;user-select:text}`;
    const el = (tag, props = {}, kids = []) => {
        const node = document.createElement(tag);
        Object.assign(node, props);
        for (const kid of kids) node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
        return node;
    };
    const call = (channel, args) => ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) }));

    async function draw(card) {
        const state = await call('cloud-account:status');
        card.textContent = '';
        card.appendChild(el('h4', { textContent: 'Jarvis account' }));
        if (!state || !state.configured) { card.appendChild(el('p', { textContent: 'Accounts are not set up in this build.' })); return; }
        const note = el('div', { className: 'jv-note' });
        const say = (text, good) => { note.textContent = text || ''; note.className = 'jv-note' + (good ? ' jv-good' : ''); };
        if (state.signedIn) {
            card.appendChild(el('p', {}, ['Signed in as ', el('b', { textContent: state.email }), '. Notes and to-dos sync, and your phone can reach this PC.']));
            const out = el('button', { textContent: 'Sign out' });
            out.addEventListener('click', async () => { out.disabled = true; say('Signing out…', true); await call('cloud-account:sign-out'); });
            card.appendChild(el('div', { className: 'jv-row' }, [out]));
            card.appendChild(note);
            // Jarvis on the phone: the address to open, as a code to scan.
            const phone = el('div', { className: 'jv-phone' });
            card.appendChild(phone);
            call('phone-link:info').then((info) => {
                if (!info?.urls?.length) { phone.appendChild(el('p', { textContent: 'To use Jarvis from your phone, connect this PC to Wi-Fi.' })); return; }
                phone.appendChild(el('h4', { textContent: 'Jarvis on your phone' }));
                phone.appendChild(el('p', { textContent: info.hosted ? 'Scan with your phone and sign in with this account.' : 'On the same Wi-Fi: scan with your phone, accept the one-time security warning, and sign in with this account.' }));
                if (info.qr) phone.appendChild(el('img', { src: info.qr, alt: 'QR code', className: 'jv-qr' }));
                for (const url of info.urls) phone.appendChild(el('div', { className: 'jv-url', textContent: url }));
            });
            return;
        }
        card.appendChild(el('p', { textContent: 'Sign in to sync notes and to-dos and to use Jarvis from your phone. Without an account everything stays on this PC.' }));
        const email = el('input', { type: 'email', placeholder: 'Email', autocomplete: 'username', spellcheck: false });
        const password = el('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
        const signIn = el('button', { textContent: 'Sign in', className: 'jv-main' });
        const signUp = el('button', { textContent: 'Create account' });
        const go = async (channel) => {
            signIn.disabled = signUp.disabled = true;
            say(channel.endsWith('sign-up') ? 'Creating your account…' : 'Signing in…', true);
            const result = await call(channel, { email: email.value, password: password.value });
            signIn.disabled = signUp.disabled = false;
            if (!result?.ok) return say(result?.message || 'That did not work. Try again.');
            if (result.needsConfirmation) { password.value = ''; return say(result.message, true); }
            say('Done — reloading…', true);
        };
        signIn.addEventListener('click', () => go('cloud-account:sign-in'));
        signUp.addEventListener('click', () => go('cloud-account:sign-up'));
        // Typing here must not trigger the app's own keyboard shortcuts.
        for (const field of [email, password]) {
            for (const type of ['keydown', 'keyup', 'keypress']) field.addEventListener(type, (event) => event.stopPropagation());
            field.addEventListener('keydown', (event) => { if (event.key === 'Enter') go('cloud-account:sign-in'); });
        }
        const google = el('button', { textContent: 'Continue with Google' });
        google.addEventListener('click', async () => {
            google.disabled = signIn.disabled = signUp.disabled = true;
            say('Finish signing in in your browser…', true);
            const result = await call('cloud-account:google');
            google.disabled = signIn.disabled = signUp.disabled = false;
            if (!result?.ok) return say(result?.message || 'Google sign-in did not work.');
            say('Done — reloading…', true);
        });
        card.append(el('div', { className: 'jv-row' }, [google]), el('p', { textContent: 'or with email', style: 'margin:8px 0 6px;text-align:center' }), email, password, el('div', { className: 'jv-row' }, [signIn, signUp]), note);
    }

    // Language switch: which language Jarvis answers in. Changing it starts a new conversation.
    function languageCard() {
        const box = el('div', { id: 'jv-lang-card' });
        box.style.cssText = 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left';
        box.addEventListener('mousedown', (event) => event.stopPropagation());
        box.addEventListener('click', (event) => event.stopPropagation());
        box.appendChild(el('h4', { textContent: 'Language', style: 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc' }));
        const hint = el('p', { style: 'margin:0 0 8px;color:rgba(219,234,254,.62);font-size:12px' });
        const row = el('div', { style: 'display:flex;gap:6px' });
        const options = [['auto', 'Auto'], ['en', 'English'], ['bn', 'বাংলা']];
        const hints = { auto: 'English first; Bangla when you speak Bangla.', en: 'Always English.', bn: 'Always Bangla.' };
        const buttons = {};
        const show = (mode) => {
            for (const [key, button] of Object.entries(buttons)) {
                const on = key === mode;
                button.style.background = on ? '#22d3ee' : 'rgba(255,255,255,.06)';
                button.style.color = on ? '#04222b' : '#e0f2fe';
                button.style.borderColor = on ? '#22d3ee' : 'rgba(255,255,255,.14)';
            }
            hint.textContent = hints[mode] || '';
        };
        for (const [mode, label] of options) {
            const button = el('button', { textContent: label, type: 'button' });
            button.style.cssText = 'flex:1;padding:7px 6px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
            button.addEventListener('click', async () => {
                show(mode);
                const result = await call('language:set', { mode });
                if (result?.changed) hint.textContent = 'Saved — starting a new conversation…';
            });
            buttons[mode] = button;
            row.appendChild(button);
        }
        box.append(hint, row);
        call('language:get').then((state) => show(state?.mode || 'auto'));
        return box;
    }

    // The menu is the smallest box that holds both of these labels.
    function findMenu() {
        const label = [...document.querySelectorAll('div,span,h3,h4,p')].find((node) => node.children.length <= 1 && /^\s*identity details\s*$/i.test(node.textContent || ''));
        let box = label;
        while (box && box !== document.body) {
            if (/profession/i.test(box.textContent || '') && box.querySelector('input')) return box;
            box = box.parentElement;
        }
        return null;
    }
    // The licence screen (shown when the owner requires a licence) covers the whole app, menu
    // included: sending a payment needs the account, so the card floats on that screen too.
    function findLockScreen() {
        const ask = [...document.querySelectorAll('div,span,p,h3,h4')].find((node) => node.children.length === 0 && /^\s*how do you want to pay\?\s*$/i.test(node.textContent || ''));
        return ask || null;
    }
    function place() {
        let menu = findMenu();
        const floating = !menu && findLockScreen();
        if (floating) menu = floating;
        if (!menu) { const stray = document.getElementById(CARD_ID); if (stray && stray.dataset.floating) stray.remove(); return; }
        if (!floating && !menu.querySelector('#jv-lang-card')) menu.appendChild(languageCard());
        if (menu.querySelector('#' + CARD_ID)) return;
        if (floating) {
            // On the payment screen: just above "How do you want to pay?", only while signed out.
            if (document.getElementById(CARD_ID)) return;
            const card = el('div', { id: CARD_ID });
            card.dataset.floating = '1';
            card.style.cssText = 'margin:0 0 16px';
            card.addEventListener('mousedown', (event) => event.stopPropagation());
            card.addEventListener('click', (event) => event.stopPropagation());
            ipcRenderer.invoke('cloud-account:status').then((state) => {
                if (state?.signedIn || !floating.isConnected) return;
                floating.parentElement.insertBefore(card, floating);
                draw(card).then(() => { const p = card.querySelector('p'); if (p) p.textContent = 'Sign in first — the payment is linked to your Jarvis account, so it unlocks Jarvis on your PCs.'; });
            }).catch(() => {});
            return;
        }
        const card = el('div', { id: CARD_ID });
        card.addEventListener('mousedown', (event) => event.stopPropagation());
        card.addEventListener('click', (event) => event.stopPropagation());
        menu.appendChild(card);
        draw(card);
    }
    const start = () => {
        try {
            (document.head || document.documentElement).appendChild(el('style', { textContent: css }));
            let queued = false;
            new MutationObserver(() => { if (queued) return; queued = true; setTimeout(() => { queued = false; try { place(); } catch { /* never break the page */ } }, 120); })
                .observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Settings → Jarvis Remote: this project's own phone link -----------------------------------
// The panel's "Get the app" card was drawn for the previous hosted page (a fixed QR picture and
// address). Its picture and address are replaced with the ones for this PC and this account, or
// with a pointer to the account card when nobody is signed in.
(() => {
    const DONE = 'data-jv-phone';
    async function fix(section) {
        if (section.hasAttribute(DONE)) return;
        const scan = [...section.querySelectorAll('div,span,p,h3,h4')].find((node) => node.children.length === 0 && /^\s*scan this code\s*$/i.test(node.textContent || ''));
        if (!scan) return;
        // The card: the nearest box around "Scan this code" that also holds the QR picture.
        let card = scan.parentElement;
        while (card && card !== section && !card.querySelector('svg path[d]')) card = card.parentElement;
        const picture = card && card !== section ? [...card.querySelectorAll('svg')].sort((x, y) => y.getBoundingClientRect().width - x.getBoundingClientRect().width)[0] : null;
        if (!picture) return;
        section.setAttribute(DONE, '');
        const [info, account] = await Promise.all([
            ipcRenderer.invoke('phone-link:info').catch(() => null),
            ipcRenderer.invoke('cloud-account:status').catch(() => null),
        ]);
        const holder = picture.parentElement;
        const address = holder.parentElement ? [...holder.parentElement.querySelectorAll('div,span,p,a')].find((node) => node.children.length === 0 && /jarvis\.local|https?:\/\//i.test(node.textContent || '')) : null;
        const box = document.createElement('div');
        box.style.cssText = 'display:grid;place-items:center;width:100%;min-height:150px;text-align:center;font:13px/1.5 Inter,"Segoe UI",sans-serif;color:rgba(219,234,254,.75);padding:6px';
        if (info?.qr) {
            const img = document.createElement('img');
            img.src = info.qr; img.alt = 'QR code'; img.style.cssText = 'width:168px;height:168px;border-radius:10px';
            box.appendChild(img);
        } else {
            box.textContent = account?.signedIn ? 'Connect this PC to Wi-Fi to get the code.' : 'Sign in first: open the profile menu (top right) → Jarvis account.';
            // The code's frame is white (for the QR); without a code the words must still be readable.
            holder.style.background = 'rgba(255,255,255,.03)';
            holder.style.border = '1px dashed rgba(125,211,252,.28)';
        }
        picture.replaceWith(box);
        if (address) address.textContent = info?.urls?.[0] || '';
        if (!account?.signedIn) {
            const banner = document.createElement('div');
            banner.textContent = 'Your phone connects through your Jarvis account. Sign in first: profile menu (top right) → Jarvis account.';
            banner.style.cssText = 'margin:0 0 14px;padding:11px 13px;border-radius:11px;border:1px solid rgba(251,191,36,.35);background:rgba(251,191,36,.08);color:#fde68a;font:13px/1.5 Inter,"Segoe UI",sans-serif';
            section.prepend(banner);
        }
        // Signed out, nothing can call this PC: do not say it is ready.
        if (!account?.signedIn) for (const node of section.querySelectorAll('span,div')) if (node.children.length === 0 && /^\s*ready for calls\s*$/i.test(node.textContent || '')) node.textContent = 'Sign in to connect your phone';
        // Signed out, "Can't connect … reinstall Jarvis" blames the internet; the banner above says what to do.
        if (!account?.signedIn) {
            for (const node of section.querySelectorAll('span,div,p,button')) {
                // The pill is an icon plus a bare text node, so look at the element's own text only.
                const own = [...node.childNodes].filter((n) => n.nodeType === 3);
                const text = own.map((n) => n.nodeValue).join('').trim();
                if (/^can.t connect$/i.test(text)) own.forEach((n, i) => { n.nodeValue = i ? '' : 'Not signed in'; });
                else if (!node.children.length && /^check your internet connection, then restart jarvis/i.test(text)) node.style.display = 'none';
            }
        }
        // "Use <email>": the account's email, not the local profile name.
        // Signed out there is no account email yet: a local-only "name@local" is not one to use.
        for (const node of section.querySelectorAll('span')) if (node.children.length === 0 && /@local$/i.test((node.textContent || '').trim())) node.textContent = account?.signedIn ? account.email : 'your Jarvis account';
    }
    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => { queued = false; const section = document.querySelector('[data-tour="remote-section"]'); if (section) fix(section).catch(() => {}); }, 150);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Ask before irreversible actions (W9) ------------------------------------------------------
// Optional and OFF by default. The profile menu gets a small switch under the Language card; while
// it is on, the voice engine asks before shutdown / restart / sign-out, deleting a folder or many
// files, emptying the Recycle Bin, uninstalling an app or turning off the network. The question
// arrives here as `voice-beta:approve` and is answered with Approve / Deny. No answer in time = Deny.
(() => {
    // The new interface (/next/) draws its own version of this panel.
    if (location.pathname.startsWith('/next/')) return;
    const BAR_ID = 'jv-approve-bar';
    const SWITCH_ID = 'jv-approve-switch';
    const el = (tag, props = {}, kids = []) => {
        const node = document.createElement(tag);
        Object.assign(node, props);
        for (const kid of kids) node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
        return node;
    };
    const call = (channel, args) => ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) }));
    const BUTTON = 'flex:1;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.16);font:600 13px Inter,"Segoe UI",sans-serif;cursor:pointer';

    // One banner per question, stacked at the top of the window.
    function holder() {
        let box = document.getElementById(BAR_ID);
        if (!box) {
            box = el('div', { id: BAR_ID });
            box.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483646;display:flex;flex-direction:column;gap:8px;width:min(460px,calc(100vw - 32px))';
            (document.body || document.documentElement).appendChild(box);
        }
        return box;
    }
    function close(id) {
        const box = document.getElementById(BAR_ID);
        if (!box) return;
        for (const card of [...box.children]) if (id === null || card.dataset.id === id) { clearInterval(Number(card.dataset.timer)); card.remove(); }
        if (!box.children.length) box.remove();
    }
    function show(ask) {
        if (!ask || typeof ask.id !== 'string' || !ask.summary) return;
        close(ask.id);
        const card = el('div');
        card.dataset.id = ask.id;
        card.setAttribute('role', 'alertdialog');
        card.style.cssText = 'padding:13px 14px;border-radius:12px;border:1px solid rgba(251,191,36,.55);background:rgba(28,20,6,.96);box-shadow:0 10px 30px rgba(0,0,0,.5);font:13px/1.45 Inter,"Segoe UI",sans-serif;color:#fef3c7;text-align:left;white-space:normal;overflow-wrap:anywhere';
        const left = el('span', { style: 'float:right;color:rgba(254,243,199,.6);font-size:12px' });
        const title = el('div', { style: 'margin:0 0 4px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:#fbbf24' }, ['Jarvis asks first', left]);
        const text = el('div', { textContent: ask.summary, style: 'margin:0 0 10px' });
        const approve = el('button', { type: 'button', textContent: 'Approve' });
        const deny = el('button', { type: 'button', textContent: 'Deny' });
        approve.style.cssText = BUTTON + ';background:#fbbf24;border-color:#fbbf24;color:#231703';
        deny.style.cssText = BUTTON + ';background:rgba(255,255,255,.06);color:#fef3c7';
        const answer = (approved) => { approve.disabled = deny.disabled = true; close(ask.id); call('voice-beta:approve-answer', { id: ask.id, approved }); };
        approve.addEventListener('click', () => answer(true));
        deny.addEventListener('click', () => answer(false));
        for (const type of ['mousedown', 'click', 'keydown']) card.addEventListener(type, (event) => event.stopPropagation());
        card.append(title, text, el('div', { style: 'display:flex;gap:8px' }, [deny, approve]));
        const endsAt = Date.now() + (Number(ask.timeoutSecs) > 0 ? Number(ask.timeoutSecs) : 90) * 1000;
        const tick = () => {
            const secs = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
            left.textContent = `${secs}s`;
            if (secs <= 0) answer(false); // no answer in time = Deny
        };
        tick();
        card.dataset.timer = String(setInterval(tick, 1000));
        holder().appendChild(card);
        deny.focus();
    }
    ipcRenderer.on('voice-beta:approve', (_event, ask) => { try { show(ask); } catch { /* never break the page */ } });
    ipcRenderer.on('voice-beta:approve-closed', (_event, info) => { try { close(typeof info?.id === 'string' ? info.id : null); } catch { /* ignore */ } });

    // The switch, under the Language card in the profile menu. Saved with the voice settings.
    function switchCard() {
        const box = el('div', { id: SWITCH_ID });
        box.style.cssText = 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left';
        box.addEventListener('mousedown', (event) => event.stopPropagation());
        box.addEventListener('click', (event) => event.stopPropagation());
        box.appendChild(el('h4', { textContent: 'Ask before irreversible actions', style: 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc' }));
        const hint = el('p', { style: 'margin:0 0 8px;color:rgba(219,234,254,.62);font-size:12px' });
        const row = el('div', { style: 'display:flex;gap:6px' });
        const buttons = {};
        const paint = (on) => {
            for (const [key, button] of Object.entries(buttons)) {
                const active = (key === 'on') === on;
                button.style.background = active ? '#22d3ee' : 'rgba(255,255,255,.06)';
                button.style.color = active ? '#04222b' : '#e0f2fe';
                button.style.borderColor = active ? '#22d3ee' : 'rgba(255,255,255,.14)';
            }
            hint.textContent = on
                ? 'Jarvis asks on screen before shutting down, deleting folders or many files, uninstalling or turning off the network.'
                : 'Off: clear commands run right away.';
        };
        for (const [key, label] of [['off', 'Off'], ['on', 'On']]) {
            const button = el('button', { textContent: label, type: 'button' });
            button.style.cssText = 'flex:1;padding:7px 6px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
            button.addEventListener('click', async () => {
                paint(key === 'on');
                const result = await call('voice-beta:save-config', { askBeforeIrreversible: key === 'on' });
                if (!result?.ok) { hint.textContent = 'Could not save — try again.'; return; }
                paint(result.askBeforeIrreversible === true);
                if (key === 'on') hint.textContent += ' Takes effect from the next conversation.';
            });
            buttons[key] = button;
            row.appendChild(button);
        }
        box.append(hint, row);
        call('voice-beta:get-config').then((config) => paint(config?.askBeforeIrreversible === true));
        return box;
    }
    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const lang = document.getElementById('jv-lang-card');
                        if (lang && !document.getElementById(SWITCH_ID)) lang.after(switchCard());
                    } catch { /* never break the page */ }
                }, 150);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Clipboard quick actions (W10, opt-in) ----------------------------------------------------
// Two pieces, both drawn here outside the app's bundle:
//   1. A switch in the profile menu, under the Language card (off by default).
//   2. A small panel at the bottom right. Main offers new copied text (only while the setting is
//      on and this window is visible); the panel shows Summarise / Translate / Explain / Fix
//      writing. The text is held in memory only, and goes to the user's model only on a click.
//      Untouched, the panel hides itself after 12 s.
(() => {
    // The new interface (/next/) draws its own version of this panel.
    if (location.pathname.startsWith('/next/')) return;
    const PANEL_ID = 'jv-clip-panel';
    const TOGGLE_ID = 'jv-clip-toggle';
    const AUTO_HIDE_MS = 12000;
    const ACTIONS = [['summarise', 'Summarise'], ['translate', 'Translate'], ['explain', 'Explain'], ['fix', 'Fix writing']];
    const css = `
#${PANEL_ID}{position:fixed;right:18px;bottom:18px;z-index:2147483000;width:340px;max-width:calc(100vw - 36px);box-sizing:border-box;padding:12px 12px 11px;border:1px solid rgba(34,211,238,.35);border-radius:12px;background:rgba(4,14,20,.94);box-shadow:0 0 0 1px rgba(34,211,238,.08),0 12px 40px rgba(0,0,0,.55),0 0 24px rgba(34,211,238,.12);font:13px/1.45 Inter,"Segoe UI",system-ui,sans-serif;color:#dbeafe;text-align:left;backdrop-filter:blur(8px);animation:jv-clip-in .18s ease-out}
@keyframes jv-clip-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
#${PANEL_ID} .jv-clip-head{display:flex;align-items:center;gap:8px;margin:0 0 6px}
#${PANEL_ID} h4{flex:1;margin:0;font:600 10.5px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.16em;text-transform:uppercase;color:#7dd3fc}
#${PANEL_ID} .jv-clip-x{flex:none;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:rgba(219,234,254,.6);font:16px/24px sans-serif;cursor:pointer}
#${PANEL_ID} .jv-clip-x:hover{background:rgba(255,255,255,.08);color:#fff}
#${PANEL_ID} .jv-clip-peek{margin:0 0 9px;padding:7px 9px;border-left:2px solid rgba(34,211,238,.5);background:rgba(255,255,255,.03);color:rgba(219,234,254,.7);font-size:12px;max-height:3.2em;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
#${PANEL_ID} .jv-clip-row{display:flex;flex-wrap:wrap;gap:6px}
#${PANEL_ID} .jv-clip-row button{flex:1 1 auto;padding:7px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12px Inter,"Segoe UI",sans-serif;cursor:pointer}
#${PANEL_ID} .jv-clip-row button:hover{border-color:rgba(34,211,238,.6)}
#${PANEL_ID} .jv-clip-row button.jv-main{background:#22d3ee;border-color:#22d3ee;color:#04222b}
#${PANEL_ID} .jv-clip-out{margin:0 0 9px;max-height:260px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:#f0f9ff;user-select:text}
#${PANEL_ID} .jv-clip-wait{margin:0 0 4px;color:#7dd3fc;font:500 12px "JetBrains Mono",Consolas,monospace}
#${PANEL_ID} .jv-clip-err{margin:0 0 9px;color:#fca5a5}`;
    const el = (tag, props = {}, kids = []) => {
        const node = document.createElement(tag);
        Object.assign(node, props);
        for (const kid of kids) node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
        return node;
    };
    const call = (channel, args) => ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) }));
    const keepInside = (node) => {
        // Clicks and typing here must not reach the app's own handlers and shortcuts.
        for (const type of ['mousedown', 'click', 'keydown', 'keyup', 'keypress']) node.addEventListener(type, (event) => event.stopPropagation());
    };

    let styled = false;
    let panel = null;
    let hideTimer = null;
    let busy = 0; // bumps on every new offer/close so late answers for an old text are dropped

    function ensureStyle() {
        if (styled) return;
        (document.head || document.documentElement).appendChild(el('style', { textContent: css }));
        styled = true;
    }
    function close() {
        busy++;
        clearTimeout(hideTimer);
        hideTimer = null;
        if (panel) panel.remove();
        panel = null;
    }
    function touched() { clearTimeout(hideTimer); hideTimer = null; }
    function frame(title) {
        ensureStyle();
        if (panel) panel.remove();
        panel = el('div', { id: PANEL_ID, role: 'dialog' });
        panel.setAttribute('aria-label', 'Clipboard quick actions');
        keepInside(panel);
        panel.addEventListener('mouseenter', touched);
        panel.addEventListener('focusin', touched);
        panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
        const x = el('button', { className: 'jv-clip-x', type: 'button', textContent: '×', title: 'Close' });
        x.addEventListener('click', close);
        panel.appendChild(el('div', { className: 'jv-clip-head' }, [el('h4', { textContent: title }), x]));
        document.body.appendChild(panel);
        return panel;
    }

    function offer(text) {
        close();
        const ticket = busy;
        const box = frame('Copied text');
        box.appendChild(el('div', { className: 'jv-clip-peek', textContent: text.length > 160 ? `${text.slice(0, 160)}…` : text }));
        const row = el('div', { className: 'jv-clip-row' });
        for (const [action, label] of ACTIONS) {
            const button = el('button', { type: 'button', textContent: label });
            button.addEventListener('click', () => run(action, label, text));
            row.appendChild(button);
        }
        box.appendChild(row);
        hideTimer = setTimeout(() => { if (ticket === busy) close(); }, AUTO_HIDE_MS);
    }

    async function run(action, label, text) {
        touched();
        busy++;
        const ticket = busy;
        const box = frame(label);
        box.appendChild(el('div', { className: 'jv-clip-wait', textContent: 'Working…' }));
        const result = await call('clipboard-actions:run', { action, text });
        if (ticket !== busy || !panel) return;
        const done = frame(label);
        const row = el('div', { className: 'jv-clip-row' });
        const closeButton = el('button', { type: 'button', textContent: 'Close' });
        closeButton.addEventListener('click', close);
        if (result?.ok && result.text) {
            const title = action === 'translate' && result.direction ? `${label} · ${result.direction === 'bn-en' ? 'Bangla → English' : 'English → Bangla'}` : label;
            done.querySelector('h4').textContent = title;
            done.appendChild(el('div', { className: 'jv-clip-out', textContent: result.text }));
            const copy = el('button', { type: 'button', textContent: 'Copy', className: 'jv-main' });
            copy.addEventListener('click', async () => {
                const r = await call('clipboard-actions:copy', { text: result.text });
                copy.textContent = r?.success ? 'Copied' : 'Copy failed';
            });
            row.append(copy, closeButton);
        } else {
            done.appendChild(el('div', { className: 'jv-clip-err', textContent: result?.message || 'That did not work. Try again.' }));
            const again = el('button', { type: 'button', textContent: 'Try again', className: 'jv-main' });
            again.addEventListener('click', () => run(action, label, text));
            row.append(again, closeButton);
        }
        done.appendChild(row);
    }

    ipcRenderer.on('clipboard-actions:offer', (_event, payload) => {
        try {
            const text = typeof payload?.text === 'string' ? payload.text : '';
            if (!text || !document.body) return;
            // A running action or an answer on screen is not replaced by a new copy.
            if (panel && !hideTimer) return;
            offer(text);
        } catch { /* never break the page */ }
    });

    // The switch, under the Language card in the profile menu.
    function toggleCard() {
        const box = el('div', { id: TOGGLE_ID });
        box.style.cssText = 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left';
        keepInside(box);
        box.appendChild(el('h4', { textContent: 'Clipboard quick actions', style: 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc' }));
        const hint = el('p', { style: 'margin:0 0 8px;color:rgba(219,234,254,.62);font-size:12px', textContent: 'When you copy text while Jarvis is open, offer Summarise, Translate, Explain and Fix writing. Copied text is never saved, and is sent to your AI only when you pick an action.' });
        const button = el('button', { type: 'button' });
        button.style.cssText = 'width:100%;padding:7px 6px;border-radius:8px;border:1px solid rgba(255,255,255,.14);font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
        let on = false;
        const show = (value) => {
            on = value === true;
            button.textContent = on ? 'On' : 'Off';
            button.style.background = on ? '#22d3ee' : 'rgba(255,255,255,.06)';
            button.style.color = on ? '#04222b' : '#e0f2fe';
            button.style.borderColor = on ? '#22d3ee' : 'rgba(255,255,255,.14)';
        };
        button.addEventListener('click', async () => {
            const result = await call('clipboard-actions:set', { enabled: !on });
            if (result?.success) { show(result.enabled); if (!result.enabled) close(); }
        });
        box.append(hint, button);
        show(false);
        call('clipboard-actions:get').then((state) => show(state?.enabled === true));
        return box;
    }

    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const lang = document.getElementById('jv-lang-card');
                        if (lang && lang.parentElement && !lang.parentElement.querySelector('#' + TOGGLE_ID)) lang.after(toggleCard());
                    } catch { /* never break the page */ }
                }, 150);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Task panel (Wave C6) ----------------------------------------------------------------------
// Background tasks the brain started (jarvis_voice/tasks). A small pill shows while any task is
// open or finished recently; clicking it opens a list with status, plan steps and Pause / Resume /
// Stop, plus an answer box when a task needs input. Events: `voice-beta:task`; commands:
// `voice-beta:tasks` (VoiceBetaManager.tasksCommand).
(() => {
    // The new interface (/next/) draws its own version of this panel.
    if (location.pathname.startsWith('/next/')) return;
    const PILL_ID = 'jv-task-pill';
    const PANEL_ID = 'jv-task-panel';
    const OPEN = new Set(['queued', 'running', 'paused', 'needs_input']);
    const RECENT_MS = 30 * 60 * 1000;
    const tasks = new Map();
    const seenAt = new Map();
    let open = false;
    const el = (tag, css = '', text = '') => { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text) n.textContent = text; return n; };
    const call = (args) => ipcRenderer.invoke('voice-beta:tasks', args).catch((err) => ({ ok: false, message: String(err?.message || err) }));
    const FONT = 'font:13px/1.45 Inter,"Segoe UI",sans-serif';
    const MONO = 'font:600 10.5px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.1em;text-transform:uppercase';
    const COLORS = { running: '#22d3ee', queued: '#94a3b8', paused: '#fbbf24', needs_input: '#f472b6', done: '#4ade80', failed: '#f87171', cancelled: '#94a3b8', stopped: '#94a3b8' };
    const LABELS = { running: 'Working', queued: 'Waiting', paused: 'Paused', needs_input: 'Needs you', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', stopped: 'Stopped' };
    // Same secondary button as the app's windows (dist/jv-polish.css I2): glass with a cyan hairline.
    const BTN = 'padding:5px 10px;border-radius:7px;border:1px solid rgba(34,211,238,.26);background:rgba(34,211,238,.06);color:#e6f7fb;font:600 12px Inter,"Segoe UI",sans-serif;cursor:pointer';

    const visible = () => [...tasks.values()]
        .filter((t) => OPEN.has(t.status) || Date.now() - (seenAt.get(t.id) || 0) < RECENT_MS)
        .sort((a, b) => (OPEN.has(b.status) - OPEN.has(a.status)) || ((seenAt.get(b.id) || 0) - (seenAt.get(a.id) || 0)));

    function remember(task) {
        if (!task || typeof task.id !== 'string') return;
        tasks.set(task.id, task);
        seenAt.set(task.id, Date.now());
    }

    function draw() {
        const list = visible();
        let pill = document.getElementById(PILL_ID);
        if (!list.length) { pill?.remove(); document.getElementById(PANEL_ID)?.remove(); open = false; return; }
        if (!pill) {
            pill = el('button', 'position:fixed;left:16px;bottom:16px;z-index:2147483640;display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;border:1px solid rgba(34,211,238,.45);background:rgba(4,18,26,.92);color:#cffafe;box-shadow:0 6px 20px rgba(0,0,0,.45);cursor:pointer;' + FONT);
            pill.id = PILL_ID;
            pill.type = 'button';
            pill.addEventListener('click', (e) => { e.stopPropagation(); open = !open; if (open) refresh(); draw(); });
            (document.body || document.documentElement).appendChild(pill);
        }
        const busy = list.filter((t) => OPEN.has(t.status));
        const needs = list.some((t) => t.status === 'needs_input');
        pill.textContent = '';
        const dot = el('span', `width:8px;height:8px;border-radius:50%;background:${needs ? COLORS.needs_input : busy.length ? COLORS.running : COLORS.done};${busy.length ? 'box-shadow:0 0 8px currentColor' : ''}`);
        const running = list.filter((t) => t.status === 'running' || t.status === 'queued').length;
        const asking = list.filter((t) => t.status === 'needs_input').length;
        const label = asking ? `${asking} task${asking > 1 ? 's' : ''} need${asking > 1 ? '' : 's'} you` : running ? `${running} task${running > 1 ? 's' : ''} running` : busy.length ? `${busy.length} paused` : 'Tasks';
        pill.append(dot, el('span', '', label));
        pill.setAttribute('aria-expanded', String(open));
        drawPanel(list);
    }

    function drawPanel(list) {
        let panel = document.getElementById(PANEL_ID);
        if (!open) { panel?.remove(); return; }
        if (!panel) {
            panel = el('div', 'position:fixed;left:16px;bottom:58px;z-index:2147483641;width:min(380px,calc(100vw - 32px));max-height:min(62vh,560px);overflow:auto;padding:12px;border-radius:14px;border:1px solid rgba(34,211,238,.3);background:rgba(3,12,18,.97);box-shadow:0 14px 40px rgba(0,0,0,.55);color:#e2e8f0;text-align:left;' + FONT);
            panel.id = PANEL_ID;
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', 'Background tasks');
            for (const type of ['mousedown', 'click', 'keydown']) panel.addEventListener(type, (e) => e.stopPropagation());
            (document.body || document.documentElement).appendChild(panel);
        }
        panel.textContent = '';
        const head = el('div', 'display:flex;align-items:center;justify-content:space-between;margin:0 0 8px');
        head.append(el('div', MONO + ';color:#22d3ee', 'Background tasks'));
        const x = el('button', BTN + ';padding:2px 8px', '×');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        x.addEventListener('click', () => { open = false; draw(); });
        head.append(x);
        panel.append(head);
        for (const t of list) panel.append(card(t));
    }

    function card(t) {
        const box = el('div', 'padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.03);margin:0 0 8px;overflow-wrap:anywhere');
        const top = el('div', 'display:flex;align-items:center;gap:8px;margin:0 0 4px');
        const color = COLORS[t.status] || '#94a3b8';
        top.append(el('span', `${MONO};color:${color}`, LABELS[t.status] || t.status));
        if (t.priority === 'high') top.append(el('span', MONO + ';color:#fb923c', 'High'));
        const meta = [t.agent, t.rounds != null && t.maxRounds ? `round ${t.rounds}/${t.maxRounds}` : '', t.minutes != null ? `${t.minutes} min` : ''].filter(Boolean).join(' · ');
        top.append(el('span', 'margin-left:auto;color:#64748b;font-size:11.5px', meta));
        box.append(top, el('div', 'color:#f1f5f9;font-weight:600;margin:0 0 4px', t.goal || '(no goal)'));
        if (t.steps?.length) {
            const steps = el('div', 'margin:2px 0 6px;font-size:12px;color:#94a3b8');
            for (const s of t.steps.slice(0, 8)) {
                const mark = s.status === 'done' ? '✓' : s.status === 'started' ? '›' : s.status === 'needs_verify' ? '?' : s.status === 'failed' ? '✕' : '·';
                steps.append(el('div', s.status === 'started' ? 'color:#e2e8f0' : '', `${mark} ${s.text}`));
            }
            box.append(steps);
        }
        const line = t.status === 'needs_input' ? t.question : (OPEN.has(t.status) ? t.progress : (t.result || t.reason));
        if (line) box.append(el('div', 'font-size:12px;color:#cbd5e1;margin:0 0 6px;max-height:84px;overflow:auto;white-space:pre-wrap', line));
        const row = el('div', 'display:flex;gap:6px;flex-wrap:wrap');
        const act = (label, action, extra = {}) => {
            const b = el('button', BTN, label);
            b.type = 'button';
            b.addEventListener('click', async () => { b.disabled = true; const r = await call({ action, id: t.id, ...extra }); if (r?.task) remember(r.task); else if (!r?.ok) b.title = r?.message || 'Could not do that'; draw(); });
            row.append(b);
        };
        if (t.status === 'needs_input') {
            const input = el('input', 'flex:1 1 180px;min-width:0;padding:5px 8px;border-radius:7px;border:1px solid rgba(244,114,182,.5);background:rgba(0,0,0,.35);color:#fdf2f8;' + FONT);
            input.placeholder = 'Your answer…';
            input.setAttribute('aria-label', 'Answer for this task');
            const send = el('button', BTN + ';border-color:#f472b6;color:#fbcfe8', 'Send');
            send.type = 'button';
            const go = async () => { const note = input.value.trim(); if (!note) return; send.disabled = true; const r = await call({ action: 'steer', id: t.id, note }); if (r?.task) remember(r.task); draw(); };
            send.addEventListener('click', go);
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
            row.append(input, send);
        }
        if (t.status === 'running' || t.status === 'queued') act('Pause', 'pause');
        if (t.status === 'paused') act('Resume', 'resume');
        if (OPEN.has(t.status)) act('Stop', 'cancel');
        if (row.children.length) box.append(row);
        return box;
    }

    async function refresh() {
        const r = await call({ action: 'list' });
        if (Array.isArray(r?.tasks)) for (const t of r.tasks) { if (!tasks.has(t.id) || JSON.stringify(tasks.get(t.id)) !== JSON.stringify(t)) remember(t); }
        draw();
    }

    ipcRenderer.on('voice-beta:task', (_e, task) => { try { remember(task); draw(); } catch { /* never break the page */ } });
    // Tasks saved on disk from earlier runs show up once the engine is ready.
    ipcRenderer.on('voice-beta:state', (_e, st) => { if (st?.state === 'ready') setTimeout(() => refresh().catch(() => {}), 500); });
    const start = () => { refresh().catch(() => {}); setInterval(() => { try { draw(); } catch { /* ignore */ } }, 60 * 1000); };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Jarvis status panel (Wave F3) -------------------------------------------------------------
// One panel, opened from a small card under the Language card in the profile menu (or by the DOM
// event `jv:open-status` on document). Three tabs:
//   AI brain       provider health (`voice-beta:brain-health` events, cached here), usage totals
//                  (`voice-beta:usage`, used only once it is allowlisted) and the background
//                  processes (`sidecars:status`).
//   Notifications  quiet hours + alert switches (`notify:get-settings` / `notify:set-settings`),
//                  recent notifications (`notify:recent`, used only once it is allowlisted).
//   Security       the last 50 entries of the security log (`security:recent`), newest first.
// Any IPC failure shows "Not available"; nothing here may break the page.
(() => {
    // The new interface (/next/) draws its own version of this panel.
    if (location.pathname.startsWith('/next/')) return;
    const ENTRY_ID = 'jv-status-entry';
    const OPEN_ID = 'jv-status-open';
    const PANEL_ID = 'jv-status-panel';
    const BODY_ID = 'jv-status-body';

    // @status-helpers:start  (pure functions; tests/node/status-panel.test.js evaluates this block)
    const STATUS_HELPERS = (() => {
        const STATES = {
            closed: { label: 'OK', color: '#4ade80' },
            open: { label: 'Resting', color: '#fbbf24' },
            half_open: { label: 'Half-open', color: '#22d3ee' },
        };
        const ERRORS = { rate_limit: 'rate limit / quota', unreachable: 'unreachable', auth: 'key or sign-in problem', other: 'other error' };
        const KINDS = {
            ipc_refused: { label: 'Blocked request', color: '#f87171' },
            nav_blocked: { label: 'Blocked page', color: '#fb923c' },
            command_blocked: { label: 'Blocked command', color: '#f87171' },
            tool_denied: { label: 'Tool denied', color: '#fbbf24' },
            approval: { label: 'Approval', color: '#22d3ee' },
            sign_in: { label: 'Sign in', color: '#4ade80' },
            sign_out: { label: 'Sign out', color: '#94a3b8' },
            skill_saved: { label: 'Skill saved', color: '#a78bfa' },
            key_saved: { label: 'Key saved', color: '#a78bfa' },
        };
        const SIDECARS = { 'voice-engine': 'Voice engine', computer: 'Computer control', 'jarvis-computer': 'Computer control' };
        const SIDECAR_STATES = { running: 'Running', starting: 'Starting', stopped: 'Stopped', restarting: 'Restarting', backoff: 'Restarting', failed: 'Failed', idle: 'Idle' };
        const HIDDEN_FIELDS = new Set(['ts', 'kind', 'unknownKind', 'truncatedFields', 'cid']);
        const FIELD_NAMES = { url: 'address', summary: 'what' };

        const text = (v, max = 240) => {
            let s = '';
            if (v == null) s = '';
            else if (typeof v === 'string') s = v;
            else if (typeof v === 'number' || typeof v === 'boolean') s = String(v);
            else { try { s = JSON.stringify(v) || ''; } catch { s = ''; } }
            return s.length > max ? `${s.slice(0, max - 1)}…` : s;
        };
        const providerState = (state) => STATES[state] || { label: state ? text(state, 20) : 'Unknown', color: '#94a3b8' };
        const errorLabel = (kind) => (kind ? ERRORS[kind] || text(kind, 40) : '');
        const kindBadge = (kind) => KINDS[kind] || { label: text(kind || 'Other', 30).replace(/_/g, ' '), color: '#94a3b8' };
        const sidecarName = (name) => SIDECARS[name] || text(name || 'Process', 40);
        const sidecarState = (state) => SIDECAR_STATES[state] || text(state || 'unknown', 20);
        const num = (n) => (n != null && Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('en-US') : '—');
        const ms = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : Number(n) >= 1000 ? `${(Number(n) / 1000).toFixed(1)} s` : `${Math.round(Number(n))} ms`);
        const cost = (n) => (n == null || !Number.isFinite(Number(n)) ? 'not known' : `$${Number(n).toFixed(Number(n) < 1 ? 4 : 2)}`);
        /** Accepts ms, seconds (engine wall clock) or an ISO string. */
        const toMs = (v) => {
            if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
            const n = Number(v);
            if (v == null || !Number.isFinite(n) || n <= 0) return null;
            return n < 1e11 ? n * 1000 : n;
        };
        const ago = (v, now = Date.now()) => {
            const t = toMs(v);
            if (t == null) return '';
            const secs = Math.max(0, Math.round((now - t) / 1000));
            if (secs < 45) return 'just now';
            if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))} min ago`;
            if (secs < 86400) return `${Math.round(secs / 3600)} h ago`;
            return `${Math.round(secs / 86400)} d ago`;
        };
        const clock = (v) => {
            const t = toMs(v);
            if (t == null) return '';
            const d = new Date(t);
            const pad = (x) => String(x).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(v);
        /** One security log entry as a plain sentence of "name: value" parts (no raw JSON). */
        const securityDetails = (entry) => {
            if (!entry || typeof entry !== 'object') return '';
            const parts = [];
            for (const [key, value] of Object.entries(entry)) {
                if (HIDDEN_FIELDS.has(key) || value == null || value === '') continue;
                const name = FIELD_NAMES[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
                const shown = typeof value === 'boolean' ? (value ? 'yes' : 'no') : text(value, 160);
                parts.push(`${name}: ${shown}`);
            }
            return parts.join(' · ');
        };
        /** Newest first, at most `n`, only objects (input is oldest first). */
        const newestFirst = (entries, n = 50) => (Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : []).slice(-n).reverse();
        /** { providers: {name: {...}} } → sorted rows. */
        const providerRows = (health) => {
            const map = health && typeof health === 'object' && health.providers && typeof health.providers === 'object' ? health.providers : {};
            return Object.keys(map).sort().map((name) => {
                const p = map[name] && typeof map[name] === 'object' ? map[name] : {};
                return {
                    name: text(name, 40),
                    state: providerState(p.state),
                    latency: ms(p.avg_latency_ms != null ? p.avg_latency_ms : p.latency_ms),
                    calls: Number(p.calls) || 0,
                    fail: Number(p.fail) || 0,
                    error: errorLabel(p.last_error),
                    retryIn: p.state === 'open' && Number(p.retry_in) > 0 ? Math.round(Number(p.retry_in)) : 0,
                    lastTs: p.last_ts != null ? p.last_ts : null,
                };
            });
        };
        return { providerState, errorLabel, kindBadge, sidecarName, sidecarState, num, ms, cost, ago, clock, isTime, securityDetails, newestFirst, providerRows, text };
    })();
    // @status-helpers:end
    const H = STATUS_HELPERS;

    const FONT = 'font:13px/1.45 Inter,"Segoe UI",sans-serif';
    const MONO = 'font:600 10.5px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.12em;text-transform:uppercase';
    const BTN = 'padding:6px 11px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#e2e8f0;font:600 12px Inter,"Segoe UI",sans-serif;cursor:pointer';
    const CARD = 'padding:10px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.03);margin:0 0 8px;overflow-wrap:anywhere';
    const MUTED = 'color:#94a3b8;font-size:12px';
    const el = (tag, css = '', text = '') => { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text) n.textContent = text; return n; };
    const button = (label, css = '') => { const b = el('button', BTN + (css ? ';' + css : ''), label); b.type = 'button'; return b; };
    const badge = (label, color) => el('span', `${MONO};font-size:10px;padding:2px 7px;border-radius:999px;border:1px solid ${color};color:${color};white-space:nowrap`, label);
    const heading = (label) => el('div', MONO + ';color:#7dd3fc;margin:14px 0 7px', label);
    const notAvailable = (why) => el('div', CARD + ';' + MUTED, why ? `Not available — ${why}` : 'Not available');
    /** Allowlisted channels only; any failure becomes { ok: false }. */
    const call = (channel, args) => {
        if (!INVOKE_CHANNELS.has(channel)) return Promise.resolve({ ok: false, missing: true });
        try {
            return ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) }));
        } catch (err) {
            return Promise.resolve({ ok: false, message: String(err?.message || err) });
        }
    };

    // Brain health arrives only as events: keep the latest from page load on.
    let health = null;
    let healthAt = 0;
    let tab = 'brain';
    let lastFocus = null;
    let ticket = 0; // bumps on every render so a late answer for another tab is dropped
    const TABS = [['brain', 'AI brain'], ['notify', 'Notifications'], ['security', 'Security']];

    ipcRenderer.on('voice-beta:brain-health', (_e, payload) => {
        try {
            if (!payload || typeof payload !== 'object') return;
            health = payload;
            healthAt = Date.now();
            if (tab === 'brain' && document.getElementById(PANEL_ID)) render();
        } catch { /* never break the page */ }
    });

    function close() {
        ticket++;
        document.getElementById(PANEL_ID)?.remove();
        try { if (lastFocus && lastFocus.isConnected) lastFocus.focus(); } catch { /* ignore */ }
        lastFocus = null;
    }

    function open(which) {
        try {
            if (which && TABS.some(([key]) => key === which)) tab = which;
            if (!document.getElementById(PANEL_ID)) {
                lastFocus = document.activeElement;
                build();
            }
            render();
            document.querySelector(`#${PANEL_ID} [role="tab"][aria-selected="true"]`)?.focus();
        } catch (err) { console.warn('[Jarvis][status]', err?.message || err); }
    }

    function build() {
        const shade = el('div', 'position:fixed;inset:0;z-index:2147483644;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(0,0,0,.5);backdrop-filter:blur(3px)');
        shade.id = PANEL_ID;
        shade.addEventListener('mousedown', (e) => { e.stopPropagation(); if (e.target === shade) close(); });
        const box = el('div', 'position:relative;display:flex;flex-direction:column;width:min(660px,100%);max-height:min(82vh,720px);border-radius:14px;border:1px solid rgba(34,211,238,.32);background:rgba(3,12,18,.97);box-shadow:0 0 0 1px rgba(34,211,238,.08),0 18px 50px rgba(0,0,0,.6),0 0 30px rgba(34,211,238,.1);color:#e2e8f0;text-align:left;' + FONT);
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', 'jv-status-title');
        for (const type of ['click', 'keyup', 'keypress']) box.addEventListener(type, (e) => e.stopPropagation());
        shade.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); close(); return; }
            if (e.key === 'Tab') {
                // Keep focus inside the dialog.
                const items = [...box.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex="0"]')].filter((n) => n.offsetParent !== null);
                if (!items.length) return;
                const first = items[0];
                const last = items[items.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
        });

        const head = el('div', 'display:flex;align-items:center;gap:10px;padding:14px 16px 0');
        const title = el('h2', MONO + ';margin:0;flex:1;font-size:12px;color:#22d3ee', 'Jarvis status');
        title.id = 'jv-status-title';
        const refresh = button('Refresh');
        refresh.id = 'jv-status-refresh';
        refresh.addEventListener('click', () => render());
        const x = button('×', 'padding:2px 9px;font-size:16px;line-height:1.2');
        x.id = 'jv-status-close';
        x.setAttribute('aria-label', 'Close');
        x.addEventListener('click', close);
        head.append(title, refresh, x);

        const tabs = el('div', 'display:flex;gap:6px;padding:12px 16px 0;border-bottom:1px solid rgba(255,255,255,.08)');
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Status sections');
        for (const [key, label] of TABS) {
            const t = el('button', 'padding:8px 12px;margin:0 0 -1px;border:1px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:#94a3b8;cursor:pointer;' + MONO, label);
            t.type = 'button';
            t.id = `jv-status-tab-${key}`;
            t.dataset.tab = key;
            t.setAttribute('role', 'tab');
            t.setAttribute('aria-controls', BODY_ID);
            t.addEventListener('click', () => { tab = key; render(); });
            t.addEventListener('keydown', (e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                const i = TABS.findIndex(([k]) => k === tab);
                tab = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0];
                render();
                document.getElementById(`jv-status-tab-${tab}`)?.focus();
            });
            tabs.append(t);
        }
        // A fixed minimum height so switching tabs does not make the dialog jump.
        const body = el('div', 'flex:1 1 auto;min-height:min(56vh,480px);overflow:auto;padding:4px 16px 16px');
        body.id = BODY_ID;
        body.setAttribute('role', 'tabpanel');
        box.append(head, tabs, body);
        shade.append(box);
        (document.body || document.documentElement).appendChild(shade);
    }

    function render() {
        const body = document.getElementById(BODY_ID);
        if (!body) return;
        const mine = ++ticket;
        for (const t of document.querySelectorAll(`#${PANEL_ID} [role="tab"]`)) {
            const on = t.dataset.tab === tab;
            t.setAttribute('aria-selected', String(on));
            t.tabIndex = on ? 0 : -1;
            t.style.color = on ? '#e0f2fe' : '#94a3b8';
            t.style.background = on ? 'rgba(34,211,238,.1)' : 'transparent';
            t.style.borderColor = on ? 'rgba(34,211,238,.35)' : 'transparent';
        }
        body.setAttribute('aria-labelledby', `jv-status-tab-${tab}`);
        body.textContent = '';
        const section = el('div');
        section.id = `jv-status-section-${tab}`;
        body.append(section);
        const still = () => mine === ticket && section.isConnected;
        const draw = tab === 'brain' ? drawBrain : tab === 'notify' ? drawNotify : drawSecurity;
        Promise.resolve().then(() => draw(section, still)).catch((err) => {
            if (!still()) return;
            section.textContent = '';
            section.append(notAvailable(H.text(err?.message || err || '', 160)));
        });
    }

    // ---- AI brain ----
    async function drawBrain(section, still) {
        const providers = el('div');
        providers.id = 'jv-status-providers';
        const usageBox = el('div');
        usageBox.id = 'jv-status-usage';
        const sideBox = el('div');
        sideBox.id = 'jv-status-sidecars';
        section.append(heading('AI providers'), providers, heading('Usage · last 30 days'), usageBox, heading('Background processes'), sideBox);
        usageBox.append(el('div', MUTED, 'Loading…'));
        sideBox.append(el('div', MUTED, 'Loading…'));

        const [usage, sidecars] = await Promise.all([call('voice-beta:usage', { days: 30 }), call('sidecars:status')]);
        if (!still()) return;

        // Provider health: the engine's answer when usage gave one, else the latest event.
        const live = usage && usage.ok && usage.health && typeof usage.health === 'object' ? usage.health : health;
        const rows = H.providerRows(live);
        if (!rows.length) {
            providers.append(el('div', CARD + ';' + MUTED, live ? 'No AI calls recorded yet.' : 'No health report yet — it appears after the first AI call in this session.'));
        } else {
            for (const r of rows) {
                const card = el('div', CARD + ';display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px');
                card.dataset.provider = r.name;
                card.append(el('span', 'font-weight:600;color:#f1f5f9;min-width:90px', r.name), badge(r.state.label, r.state.color));
                const meta = [`avg ${r.latency}`, `${r.calls} call${r.calls === 1 ? '' : 's'}`, r.fail ? `${r.fail} failed` : '', r.retryIn ? `retry in ${r.retryIn} s` : '', r.lastTs ? `last ${H.ago(r.lastTs)}` : ''].filter(Boolean).join(' · ');
                card.append(el('span', 'margin-left:auto;' + MUTED, meta));
                if (r.error) card.append(el('div', 'flex-basis:100%;font-size:12px;color:#fca5a5', `Last error: ${r.error}`));
                providers.append(card);
            }
            if (live === health && healthAt) providers.append(el('div', MUTED, `Updated ${H.ago(healthAt)}.`));
        }

        usageBox.textContent = '';
        const u = usage && usage.ok ? (usage.usage && typeof usage.usage === 'object' ? usage.usage : usage) : null;
        if (!u || u.calls == null) {
            usageBox.append(notAvailable(usage?.missing ? 'usage totals are not connected yet.' : usage?.message ? H.text(usage.message, 120) : 'the voice engine is not running.'));
        } else {
            const totals = el('div', CARD + ';display:flex;flex-wrap:wrap;gap:6px 18px');
            for (const [label, value] of [['Calls', H.num(u.calls)], ['Succeeded', H.num(u.ok)], ['Tokens in', H.num(u.input_tokens)], ['Tokens out', H.num(u.output_tokens)], ['Cost', H.cost(u.cost_usd)]]) {
                const cell = el('div');
                cell.append(el('div', MONO + ';font-size:9.5px;color:#94a3b8', label), el('div', 'font-weight:600;color:#f1f5f9', value));
                totals.append(cell);
            }
            usageBox.append(totals);
            const byProvider = u.by_provider && typeof u.by_provider === 'object' ? Object.entries(u.by_provider) : [];
            byProvider.sort((a, b) => (Number(b[1]?.calls) || 0) - (Number(a[1]?.calls) || 0));
            for (const [name, b] of byProvider.slice(0, 8)) {
                usageBox.append(el('div', 'font-size:12px;color:#cbd5e1;padding:2px', `${H.text(name, 40)} — ${H.num(b?.calls)} calls · ${H.num(b?.input_tokens)} in / ${H.num(b?.output_tokens)} out tokens · cost ${H.cost(b?.cost_usd)}`));
            }
        }

        sideBox.textContent = '';
        const list = sidecars && sidecars.ok && Array.isArray(sidecars.sidecars) ? sidecars.sidecars : null;
        if (!list) sideBox.append(notAvailable());
        else if (!list.length) sideBox.append(el('div', CARD + ';' + MUTED, 'No background processes are being watched.'));
        else {
            for (const s of list) {
                if (!s || typeof s !== 'object') continue;
                const card = el('div', CARD + ';display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px');
                const state = String(s.state || '');
                const color = state === 'running' ? '#4ade80' : state === 'failed' ? '#f87171' : state === 'stopped' || state === 'idle' ? '#94a3b8' : '#fbbf24';
                card.append(el('span', 'font-weight:600;color:#f1f5f9;min-width:90px', H.sidecarName(s.name)), badge(H.sidecarState(state), color));
                const restarts = Number(s.restarts) || 0;
                const meta = [`${restarts} restart${restarts === 1 ? '' : 's'}`, s.since ? `since ${H.ago(s.since)}` : ''].filter(Boolean).join(' · ');
                card.append(el('span', 'margin-left:auto;' + MUTED, meta));
                if (s.lastError) card.append(el('div', 'flex-basis:100%;font-size:12px;color:#fca5a5', `Last error: ${H.text(s.lastError, 200)}`));
                sideBox.append(card);
            }
        }
    }

    // ---- Phones linked to this account (`phone:devices`, `phone:revoke`) ----
    async function drawPhones(box, still) {
        box.textContent = '';
        box.append(el('div', MUTED, 'Loading…'));
        const r = await call('phone:devices');
        if (!still()) return;
        box.textContent = '';
        if (!r || r.ok !== true || !Array.isArray(r.devices)) {
            if (r?.code === 'signed_out') box.append(el('div', CARD + ';' + MUTED, 'Sign in to see your phones.'));
            else box.append(notAvailable(r?.code === 'network' ? 'could not reach the server.' : ''));
            return;
        }
        const devices = r.devices.filter((d) => d && typeof d === 'object' && typeof d.id === 'string' && d.id);
        if (!devices.length) { box.append(el('div', CARD + ';' + MUTED, 'No phones linked.')); return; }
        for (const d of devices) {
            const card = el('div', CARD + ';display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px');
            card.dataset.device = d.id;
            const name = H.text(d.name || d.label || 'Phone', 60);
            card.append(el('span', 'font-weight:600;color:#f1f5f9', name));
            if (d.label && d.name && d.label !== d.name) card.append(el('span', MUTED, H.text(d.label, 60)));
            const meta = [d.addedAt ? `added ${H.clock(d.addedAt)}` : '', d.lastSeenAt ? `last seen ${H.ago(d.lastSeenAt)}` : ''].filter(Boolean).join(' · ');
            const actions = el('span', 'margin-left:auto;display:flex;align-items:center;gap:6px');
            if (meta) { card.append(el('span', 'margin-left:auto;' + MUTED, meta)); actions.style.marginLeft = '0'; }
            const msg = el('div', 'flex-basis:100%;font-size:12px;color:#fca5a5');
            msg.setAttribute('role', 'status');
            const showRemove = () => {
                actions.textContent = '';
                const remove = button('Remove', 'border-color:rgba(248,113,113,.55);color:#fecaca');
                remove.id = `jv-status-phone-remove-${d.id}`;
                remove.setAttribute('aria-label', `Remove ${name}`);
                remove.addEventListener('click', () => {
                    actions.textContent = '';
                    const yes = button('Yes', 'background:#f87171;border-color:#f87171;color:#2a0606');
                    const no = button('No');
                    yes.className = 'jv-status-phone-yes';
                    no.className = 'jv-status-phone-no';
                    no.addEventListener('click', () => { showRemove(); actions.querySelector('button')?.focus(); });
                    yes.addEventListener('click', async () => {
                        yes.disabled = no.disabled = true;
                        msg.textContent = '';
                        const res = await call('phone:revoke', d.id);
                        if (!card.isConnected) return;
                        if (res?.ok) { card.remove(); if (!box.querySelector('[data-device]')) box.append(el('div', CARD + ';' + MUTED, 'No phones linked.')); return; }
                        msg.textContent = res?.code === 'signed_out' ? 'Sign in first.' : `Could not remove${res?.code ? ` (${H.text(res.code, 40)})` : ''}. Try again.`;
                        showRemove();
                    });
                    actions.append(el('span', 'color:#fecaca;font-size:12px', 'Remove?'), yes, no);
                    no.focus();
                });
                actions.append(remove);
            };
            showRemove();
            card.append(actions, msg);
            box.append(card);
        }
    }

    // ---- Notifications & quiet hours ----
    async function drawNotify(section, still) {
        const box = el('div', CARD);
        box.id = 'jv-status-quiet';
        const recentBox = el('div');
        recentBox.id = 'jv-status-notify-recent';
        const phonesBox = el('div');
        phonesBox.id = 'jv-status-phones';
        section.append(heading('Quiet hours'), box, heading('Phones'), phonesBox, heading('Recent notifications'), recentBox);
        box.append(el('div', MUTED, 'Loading…'));
        drawPhones(phonesBox, still).catch(() => { if (still()) { phonesBox.textContent = ''; phonesBox.append(notAvailable()); } });

        const [settings, recent] = await Promise.all([call('notify:get-settings'), call('notify:recent', { limit: 30 })]);
        if (!still()) return;
        box.textContent = '';
        const q = settings && settings.quietHours && typeof settings.quietHours === 'object' ? settings.quietHours : null;
        if (!q) box.replaceWith(notAvailable('the notification centre did not answer.'));
        else {
            let current = { enabled: q.enabled === true, start: H.isTime(q.start) ? q.start : '22:00', end: H.isTime(q.end) ? q.end : '07:00' };
            let alerts = { phoneAlerts: settings.phoneAlerts === true, hardwareAlerts: settings.hardwareAlerts !== false };
            const hint = el('p', MUTED + ';margin:0 0 9px');
            const note = el('div', 'font-size:12px;color:#7dd3fc;min-height:1.4em;margin:8px 0 0');
            note.id = 'jv-status-quiet-note';
            note.setAttribute('role', 'status');
            const paintHint = () => {
                hint.textContent = current.enabled
                    ? `On: from ${current.start} to ${current.end}, normal alerts wait and arrive when quiet hours end. Urgent alerts still come through.`
                    : 'Off: alerts arrive right away.';
            };
            const save = async (partial, okText) => {
                note.style.color = '#7dd3fc';
                note.textContent = 'Saving…';
                const r = await call('notify:set-settings', partial);
                if (!section.isConnected) return false;
                if (!r || r.ok === false || !r.settings || !r.settings.quietHours) {
                    note.style.color = '#fca5a5';
                    note.textContent = r?.error ? `Could not save (${H.text(r.error, 80)}).` : 'Could not save — try again.';
                    return false;
                }
                current = { ...current, ...r.settings.quietHours };
                alerts = { phoneAlerts: r.settings.phoneAlerts === true, hardwareAlerts: r.settings.hardwareAlerts !== false };
                note.textContent = okText;
                return true;
            };
            const toggleRow = (id, label, get, set) => {
                const row = el('div', 'display:flex;align-items:center;gap:10px;margin:0 0 8px');
                const b = button('', 'min-width:62px');
                b.id = id;
                b.setAttribute('role', 'switch');
                const paint = () => {
                    const on = get();
                    b.textContent = on ? 'On' : 'Off';
                    b.setAttribute('aria-checked', String(on));
                    b.style.background = on ? '#22d3ee' : 'rgba(255,255,255,.06)';
                    b.style.color = on ? '#04222b' : '#e0f2fe';
                    b.style.borderColor = on ? '#22d3ee' : 'rgba(255,255,255,.16)';
                };
                const name = el('span', 'color:#e2e8f0', label);
                name.id = `${id}-label`;
                b.setAttribute('aria-labelledby', name.id);
                b.addEventListener('click', async () => { b.disabled = true; await set(!get()); b.disabled = false; paint(); paintHint(); });
                paint();
                row.append(b, name);
                return row;
            };
            box.append(hint, toggleRow('jv-status-quiet-switch', 'Quiet hours', () => current.enabled, (on) => save({ quietHours: { enabled: on } }, on ? 'Quiet hours on.' : 'Quiet hours off.')));

            const timeField = (id, label, value) => {
                const wrap = el('label', 'display:flex;flex-direction:column;gap:3px');
                wrap.htmlFor = id;
                const input = el('input', 'padding:5px 8px;border-radius:7px;border:1px solid rgba(34,211,238,.35);background:rgba(0,0,0,.35);color:#f0f9ff;color-scheme:dark;' + FONT);
                input.type = 'time';
                input.id = id;
                input.value = value;
                wrap.append(el('span', MONO + ';font-size:9.5px;color:#94a3b8', label), input);
                return [wrap, input];
            };
            const [startWrap, startInput] = timeField('jv-status-quiet-start', 'Start', current.start);
            const [endWrap, endInput] = timeField('jv-status-quiet-end', 'End', current.end);
            const saveTimes = button('Save times', 'border-color:#22d3ee;color:#cffafe');
            saveTimes.id = 'jv-status-quiet-save';
            saveTimes.addEventListener('click', async () => {
                const start = startInput.value;
                const end = endInput.value;
                if (!H.isTime(start) || !H.isTime(end)) { note.style.color = '#fca5a5'; note.textContent = 'Use times like 22:00 and 07:00.'; return; }
                if (start === end) { note.style.color = '#fca5a5'; note.textContent = 'Start and end must be different.'; return; }
                saveTimes.disabled = true;
                if (await save({ quietHours: { start, end } }, `Saved: ${start} to ${end}.`)) paintHint();
                saveTimes.disabled = false;
            });
            for (const input of [startInput, endInput]) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveTimes.click(); });
            const times = el('div', 'display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px;margin:0 0 4px');
            times.append(startWrap, endWrap, saveTimes);

            const more = el('div', 'margin:12px 0 0;padding:10px 0 0;border-top:1px solid rgba(255,255,255,.06)');
            more.append(
                toggleRow('jv-status-phone-alerts', 'Also send alerts to my phone', () => alerts.phoneAlerts, (on) => save({ phoneAlerts: on }, on ? 'Phone alerts on.' : 'Phone alerts off.')),
                toggleRow('jv-status-hardware-alerts', 'PC health alerts (heat, disk, memory)', () => alerts.hardwareAlerts, (on) => save({ hardwareAlerts: on }, on ? 'PC health alerts on.' : 'PC health alerts off.')),
            );
            box.append(times, more, note);
            paintHint();
        }

        const items = recent && recent.ok !== false && Array.isArray(recent.items) ? recent.items : null;
        if (!items) recentBox.append(notAvailable(recent?.missing ? 'Jarvis does not keep a list of past notifications yet.' : ''));
        else if (!items.length) recentBox.append(el('div', CARD + ';' + MUTED, 'No notifications yet.'));
        else {
            for (const n of H.newestFirst(items, 30)) {
                const card = el('div', CARD);
                const top = el('div', 'display:flex;align-items:center;gap:8px;margin:0 0 2px');
                top.append(el('span', 'font-weight:600;color:#f1f5f9', H.text(n.title, 120)));
                if (n.status) top.append(badge(n.status === 'held' ? 'Held' : n.status === 'delivered' ? 'Shown' : H.text(n.status, 20), n.status === 'held' ? '#fbbf24' : '#4ade80'));
                if (n.urgent) top.append(badge('Urgent', '#f87171'));
                top.append(el('span', 'margin-left:auto;' + MUTED, H.ago(n.ts)));
                card.append(top);
                if (n.body) card.append(el('div', 'font-size:12px;color:#cbd5e1', H.text(n.body, 300)));
                recentBox.append(card);
            }
        }
    }

    // ---- Security ----
    async function drawSecurity(section, still) {
        const list = el('div');
        list.id = 'jv-status-security-list';
        section.append(heading('Security log · last 50'), list);
        list.append(el('div', MUTED, 'Loading…'));
        const r = await call('security:recent', 50);
        if (!still()) return;
        list.textContent = '';
        const entries = r && r.ok && Array.isArray(r.entries) ? H.newestFirst(r.entries, 50) : null;
        if (!entries) { list.append(notAvailable()); return; }
        if (!entries.length) { list.append(el('div', CARD + ';' + MUTED, 'Nothing recorded yet.')); return; }
        list.setAttribute('role', 'list');
        for (const entry of entries) {
            const card = el('div', CARD + ';padding:8px 11px');
            card.setAttribute('role', 'listitem');
            const kind = H.kindBadge(entry.kind);
            const top = el('div', 'display:flex;align-items:center;gap:8px');
            top.append(badge(kind.label, kind.color), el('span', 'margin-left:auto;' + MUTED, H.clock(entry.ts)));
            card.append(top);
            const details = H.securityDetails(entry);
            if (details) card.append(el('div', 'margin:4px 0 0;font-size:12px;color:#cbd5e1', details));
            list.append(card);
        }
    }

    // ---- Entry: a small card under the Language card in the profile menu ----
    function entryCard() {
        const box = el('div', 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left');
        box.id = ENTRY_ID;
        for (const type of ['mousedown', 'click', 'keydown']) box.addEventListener(type, (e) => e.stopPropagation());
        box.append(el('h4', 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc', 'Jarvis status'));
        box.append(el('p', 'margin:0 0 8px;color:rgba(219,234,254,.62);font-size:12px', 'AI brain health, quiet hours and the security log.'));
        const b = el('button', 'width:100%;padding:7px 6px;border-radius:8px;border:1px solid rgba(34,211,238,.5);background:rgba(34,211,238,.1);color:#cffafe;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer', 'Open status');
        b.type = 'button';
        b.id = OPEN_ID;
        b.addEventListener('click', () => open());
        box.append(b);
        return box;
    }

    // Lets a smoke test (or another app-drawn piece) open it: document.dispatchEvent(new CustomEvent('jv:open-status', { detail: 'security' })).
    const start = () => {
        try {
            document.addEventListener('jv:open-status', (e) => { try { open(typeof e?.detail === 'string' ? e.detail : undefined); } catch { /* ignore */ } });
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const lang = document.getElementById('jv-lang-card');
                        if (lang && lang.parentElement && !lang.parentElement.querySelector('#' + ENTRY_ID)) lang.after(entryCard());
                    } catch { /* never break the page */ }
                }, 150);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Offline voice (Wave E3) -------------------------------------------------------------------
// A three-way choice in the profile menu, under the "Ask before irreversible actions" card:
// Cloud (default) / Auto (offline when the internet or the Gemini key is missing, or the brain is
// local) / Offline (always on this PC: Whisper ears, Piper English + Mimic3 Bangla voices).
// Saved with the voice settings (`speech`); the engine applies it from the next conversation.
(() => {
    const CARD_ID = 'jv-speech-card';
    const call = (channel, args) => ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) }));
    const HINTS = {
        cloud: 'Cloud: best quality; needs internet and the Gemini key.',
        auto: 'Auto: switches to the offline voice when the internet or the key is missing, or the brain is local.',
        offline: 'Offline: listens and speaks on this PC, no internet. Slower; Bangla listening is weak.',
    };
    function card() {
        const box = document.createElement('div');
        box.id = CARD_ID;
        box.style.cssText = 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left';
        for (const type of ['mousedown', 'click']) box.addEventListener(type, (event) => event.stopPropagation());
        const title = document.createElement('h4');
        title.textContent = 'Voice without internet';
        title.style.cssText = 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc';
        const hint = document.createElement('p');
        hint.style.cssText = 'margin:0 0 8px;color:rgba(219,234,254,.62);font-size:12px';
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:6px';
        row.setAttribute('role', 'radiogroup');
        row.setAttribute('aria-label', 'Voice without internet');
        const buttons = {};
        const paint = (mode) => {
            for (const [key, button] of Object.entries(buttons)) {
                const active = key === mode;
                button.setAttribute('aria-checked', String(active));
                button.style.background = active ? '#22d3ee' : 'rgba(255,255,255,.06)';
                button.style.color = active ? '#04222b' : '#e0f2fe';
                button.style.borderColor = active ? '#22d3ee' : 'rgba(255,255,255,.14)';
            }
            hint.textContent = HINTS[mode] || HINTS.cloud;
        };
        for (const [key, label] of [['cloud', 'Cloud'], ['auto', 'Auto'], ['offline', 'Offline']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.setAttribute('role', 'radio');
            button.style.cssText = 'flex:1;padding:7px 6px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
            button.addEventListener('click', async () => {
                paint(key);
                const result = await call('voice-beta:save-config', { speech: key });
                if (!result?.ok) { hint.textContent = 'Could not save — try again.'; return; }
                paint(result.speech || key);
                if (key !== 'cloud') hint.textContent += ' Takes effect from the next conversation.';
            });
            buttons[key] = button;
            row.appendChild(button);
        }
        // Offline ears: Whisper base (fast) or small (more accurate, about twice as slow).
        const earsLabel = document.createElement('p');
        earsLabel.textContent = 'Offline listening model';
        earsLabel.style.cssText = 'margin:10px 0 6px;color:rgba(219,234,254,.62);font-size:12px';
        const earsRow = document.createElement('div');
        earsRow.style.cssText = 'display:flex;gap:6px';
        earsRow.setAttribute('role', 'radiogroup');
        earsRow.setAttribute('aria-label', 'Offline listening model');
        const ears = {};
        const paintEars = (mode) => {
            for (const [key, button] of Object.entries(ears)) {
                const active = key === mode;
                button.setAttribute('aria-checked', String(active));
                button.style.background = active ? 'rgba(34,211,238,.18)' : 'rgba(255,255,255,.06)';
                button.style.borderColor = active ? '#22d3ee' : 'rgba(255,255,255,.14)';
            }
        };
        for (const [key, label] of [['base', 'Base · fast'], ['small', 'Small · accurate']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.setAttribute('role', 'radio');
            button.style.cssText = 'flex:1;padding:6px 6px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12px Inter,"Segoe UI",sans-serif;cursor:pointer';
            button.addEventListener('click', async () => {
                paintEars(key);
                const result = await call('voice-beta:save-config', { offlineEars: key });
                if (!result?.ok) { hint.textContent = 'Could not save — try again.'; return; }
                paintEars(result.offlineEars || key);
            });
            ears[key] = button;
            earsRow.appendChild(button);
        }
        box.append(title, hint, row, earsLabel, earsRow);
        call('voice-beta:get-config').then((config) => { paint(config?.speech || 'cloud'); paintEars(config?.offlineEars || 'base'); });
        return box;
    }
    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const anchor = document.getElementById('jv-approve-switch');
                        if (anchor && !document.getElementById(CARD_ID)) anchor.after(card());
                    } catch { /* never break the page */ }
                }, 200);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- AI brain (roadmap W1 settings) ------------------------------------------------------------
// The prebuilt Settings screen knows the key-based brains only. This card, under "Voice without
// internet" in the profile menu, picks the main brain (a provider with a key, or the owner's own
// Ollama server), the Ollama address and model ("Check" lists the server's models through
// `voice-beta:ollama-models`) and the "If it fails, try next" ladder (at most 3). Saved through
// `voice-beta:save-config` (provider, ollamaUrl, models.ollama, fallback, mode: custom). Keys are
// never shown or typed here; they stay in Settings → AI Engine.
(() => {
    const CARD_ID = 'jv-brain-card';

    // @brain-helpers:start  (pure functions; tests/node/brain-card.test.js evaluates this block)
    const BRAIN_HELPERS = (() => {
        const NAMES = { anthropic: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter (Claude)', groq: 'Groq', ollama: 'Ollama (own server)' };
        const MAX_LADDER = 3;
        const label = (name) => NAMES[name] || String(name || '');
        /** Same rules as the manager's cleanOllamaUrl: '' = empty, null = not a plain server address. */
        const cleanUrl = (value) => {
            const text = String(value == null ? '' : value).trim().slice(0, 300).replace(/\/+$/, '');
            if (!text) return '';
            let url;
            try { url = new URL(text); } catch { return null; }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
            if (url.username || url.password || text.includes('@')) return null;
            if (url.search || url.hash || !url.hostname) return null;
            const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
            return `${url.protocol}//${url.host}${pathname}`;
        };
        /** Can this brain run with what is saved? Key-based ones need their key; Ollama its address. */
        const configured = (config, name, ollamaUrl) => {
            if (name === 'ollama') return Boolean(ollamaUrl);
            const keys = config && config.keys && typeof config.keys === 'object' ? config.keys : {};
            if (!keys[name] || keys[name].set !== true) return false;
            // OpenRouter works as a brain only with a Claude model.
            if (name === 'openrouter') return /^anthropic\//i.test(String(config.models && config.models.openrouter || ''));
            return true;
        };
        /** Main brain choices: the manager's available providers that have a key, plus Ollama (always). */
        const mainChoices = (config, ollamaUrl) => {
            const available = Array.isArray(config && config.availableProviders) ? config.availableProviders : [];
            const out = available.filter((name) => name !== 'ollama' && configured(config, name, ollamaUrl));
            out.push('ollama');
            // The saved brain stays in the list even if its key went away (so the select shows the truth).
            const current = config && config.provider;
            if (current && !out.includes(current)) out.unshift(current);
            return out;
        };
        /** Spare brains that can be added: configured, not the main one, not already in the ladder. */
        const spareChoices = (config, main, ladderNow, ollamaUrl) => {
            const available = Array.isArray(config && config.availableProviders) ? config.availableProviders : [];
            return [...available.filter((name) => name !== 'ollama'), 'ollama']
                .filter((name) => name !== main && !ladderNow.includes(name) && configured(config, name, ollamaUrl));
        };
        /** The ladder as it may be saved: known names, deduped, never the main brain, at most 3. */
        const cleanLadder = (list, main) => {
            const out = [];
            for (const item of Array.isArray(list) ? list : []) {
                const name = String(item || '').toLowerCase();
                if (!NAMES[name] || name === main || out.includes(name)) continue;
                out.push(name);
            }
            return out.slice(0, MAX_LADDER);
        };
        const move = (list, index, delta) => {
            const out = list.slice();
            const to = index + delta;
            if (index < 0 || index >= out.length || to < 0 || to >= out.length) return out;
            [out[index], out[to]] = [out[to], out[index]];
            return out;
        };
        /** One line for the main brain from the cached `voice-beta:brain-health` summary. */
        const healthLine = (health, name) => {
            const p = health && health.providers && typeof health.providers === 'object' ? health.providers[name] : null;
            if (!p || typeof p !== 'object') return 'Health: no answers from it yet in this session.';
            const states = { closed: 'OK', open: 'resting after errors', half_open: 'trying again' };
            const parts = [`Health: ${states[p.state] || 'unknown'}`];
            const lat = Number(p.avg_latency_ms != null ? p.avg_latency_ms : p.latency_ms);
            if (Number.isFinite(lat) && lat > 0) parts.push(lat >= 1000 ? `${(lat / 1000).toFixed(1)} s` : `${Math.round(lat)} ms`);
            if (Number(p.fail) > 0) parts.push(`${Number(p.fail)} failed of ${Number(p.calls) || 0}`);
            return parts.join(' · ');
        };
        /** The save-config patch, or { error } when it cannot be saved as it is. */
        const buildPatch = ({ main, url, model, ladder }) => {
            const cleaned = cleanUrl(url);
            const usesOllama = main === 'ollama' || ladder.includes('ollama');
            if (cleaned === null) return { error: 'That is not a plain server address (like http://192.168.1.20:11434).' };
            if (usesOllama && !cleaned) return { error: 'Enter the Ollama server address first.' };
            if (usesOllama && !/^[A-Za-z0-9._:/@-]{1,120}$/.test(String(model || ''))) return { error: 'Pick an Ollama model (press Check).' };
            const patch = { mode: 'custom', provider: main, fallback: cleanLadder(ladder, main) };
            if (cleaned) patch.ollamaUrl = cleaned;
            if (usesOllama) patch.models = { ollama: String(model) };
            return { patch };
        };
        const ERRORS = {
            ollama_bad_url: 'That is not a plain server address.',
            ollama_url_missing: 'Enter the Ollama server address first.',
            ollama_timeout: 'No answer within 3 seconds. Is the server on and reachable from this PC?',
            ollama_unreachable: 'Could not reach that address.',
            ollama_not_ollama: 'That address did not answer like an Ollama server.',
            ollama_http: 'The server refused the request.',
            bad_ollama_url: 'That is not a plain server address.',
            bad_fallback: 'One of the spare brains cannot be used.',
            bad_provider: 'That brain cannot be chosen.',
            bad_model: 'That model name is not valid.',
            no_access: 'Jarvis is locked on this PC.',
            save_failed: 'Could not save the settings file.',
        };
        const errorText = (result) => (result && ERRORS[result.code]) || (result && result.message ? String(result.message).slice(0, 160) : 'Something went wrong — try again.');
        return { label, cleanUrl, configured, mainChoices, spareChoices, cleanLadder, move, healthLine, buildPatch, errorText, MAX_LADDER };
    })();
    // @brain-helpers:end
    const H = BRAIN_HELPERS;

    const call = (channel, args) => {
        if (!INVOKE_CHANNELS.has(channel)) return Promise.resolve({ ok: false, code: 'missing' });
        try { return ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) })); } catch (err) { return Promise.resolve({ ok: false, message: String(err?.message || err) }); }
    };
    // Brain health arrives only as events: keep the latest from page load on (the status panel keeps its own copy).
    let health = null;
    ipcRenderer.on('voice-beta:brain-health', (_e, payload) => {
        try {
            if (!payload || typeof payload !== 'object') return;
            health = payload;
            document.getElementById(CARD_ID)?.dispatchEvent(new CustomEvent('jv:brain-health'));
        } catch { /* never break the page */ }
    });

    const TITLE = 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc';
    const LABEL = 'display:block;margin:10px 0 5px;color:rgba(219,234,254,.62);font-size:12px';
    const FIELD = 'box-sizing:border-box;min-width:0;padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:12.5px Inter,"Segoe UI",sans-serif;outline-color:#22d3ee';
    const SMALL = 'padding:6px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e0f2fe;font:600 12px Inter,"Segoe UI",sans-serif;cursor:pointer;white-space:nowrap';
    const PRIMARY = 'width:100%;margin-top:12px;padding:7px 6px;border-radius:8px;border:1px solid #22d3ee;background:#22d3ee;color:#04222b;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
    const el = (tag, css = '', text = '') => { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text) n.textContent = text; return n; };
    const button = (text, css = SMALL) => { const b = el('button', css, text); b.type = 'button'; return b; };
    const fill = (select, names, chosen, labelOf = (x) => x) => {
        select.textContent = '';
        for (const name of names) {
            const option = el('option', 'background:#08141c;color:#e0f2fe', labelOf(name));
            option.value = name;
            select.appendChild(option);
        }
        if (names.includes(chosen)) select.value = chosen;
    };

    function card() {
        const box = el('div', 'margin:10px 12px 0;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left');
        box.id = CARD_ID;
        box.setAttribute('role', 'group');
        box.setAttribute('aria-labelledby', 'jv-brain-title');
        // Clicks must not close the menu; typing must not trigger the app's own shortcuts.
        for (const type of ['mousedown', 'click', 'keydown', 'keyup', 'keypress']) box.addEventListener(type, (e) => e.stopPropagation());
        const title = el('h4', TITLE, 'AI brain');
        title.id = 'jv-brain-title';
        const hint = el('p', 'margin:0;color:rgba(219,234,254,.62);font-size:12px', 'Loading…');
        const healthBox = el('p', 'margin:3px 0 0;color:rgba(219,234,254,.62);font-size:12px');
        box.append(title, hint, healthBox);

        // Main brain
        const mainLabel = el('label', LABEL, 'Main brain');
        const mainSelect = el('select', FIELD + ';width:100%');
        mainSelect.id = 'jv-brain-main';
        mainLabel.htmlFor = mainSelect.id;

        // Ollama: address + Check, model
        const ollamaBox = el('div');
        const urlLabel = el('label', LABEL, 'Ollama server');
        const urlRow = el('div', 'display:flex;gap:6px');
        const urlInput = el('input', FIELD + ';flex:1');
        urlInput.id = 'jv-brain-url';
        urlInput.type = 'text';
        urlInput.spellcheck = false;
        urlInput.placeholder = 'http://192.168.1.20:11434';
        urlInput.setAttribute('autocomplete', 'off');
        urlLabel.htmlFor = urlInput.id;
        const check = button('Check');
        check.id = 'jv-brain-check';
        urlRow.append(urlInput, check);
        const checkNote = el('p', 'margin:5px 0 0;font-size:12px;color:rgba(219,234,254,.62);overflow-wrap:anywhere');
        checkNote.setAttribute('role', 'status');
        checkNote.setAttribute('aria-live', 'polite');
        const modelLabel = el('label', LABEL, 'Ollama model');
        const modelSelect = el('select', FIELD + ';width:100%');
        modelSelect.id = 'jv-brain-model';
        modelLabel.htmlFor = modelSelect.id;
        ollamaBox.append(urlLabel, urlRow, checkNote, modelLabel, modelSelect);

        // Fallback ladder
        const ladderLabel = el('div', LABEL, 'If it fails, try next');
        ladderLabel.id = 'jv-brain-ladder-label';
        const ladderList = el('ol', 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px');
        ladderList.setAttribute('aria-labelledby', ladderLabel.id);
        const addRow = el('div', 'display:flex;gap:6px;margin-top:5px');
        const addSelect = el('select', FIELD + ';flex:1');
        addSelect.setAttribute('aria-label', 'Spare brain to add');
        const add = button('Add');
        addRow.append(addSelect, add);
        const ladderNote = el('p', 'margin:5px 0 0;font-size:12px;color:rgba(219,234,254,.5)');

        const save = button('Save brain', PRIMARY);
        save.id = 'jv-brain-save';
        const saveNote = el('p', 'margin:6px 0 0;font-size:12px;color:rgba(219,234,254,.62);overflow-wrap:anywhere');
        saveNote.setAttribute('role', 'status');
        saveNote.setAttribute('aria-live', 'polite');
        box.append(mainLabel, mainSelect, ollamaBox, ladderLabel, ladderList, addRow, ladderNote, save, saveNote);

        let config = null;
        let ladder = [];
        let serverModels = null; // names from the last successful Check

        const typedUrl = () => { const u = H.cleanUrl(urlInput.value); return u || ''; };
        const paintModels = () => {
            const saved = config?.models?.ollama || '';
            const chosen = modelSelect.value || saved;
            const names = serverModels ? serverModels.slice() : (saved ? [saved] : []);
            if (!serverModels && chosen && !names.includes(chosen)) names.unshift(chosen);
            fill(modelSelect, names, names.includes(chosen) ? chosen : names[0]);
            modelSelect.disabled = names.length === 0;
            if (!names.length) fill(modelSelect, [''], '', () => 'Press Check to list the models');
        };
        const paintLadder = () => {
            const main = mainSelect.value;
            ladder = H.cleanLadder(ladder, main);
            ladderList.textContent = '';
            ladder.forEach((name, i) => {
                const row = el('li', 'display:flex;align-items:center;gap:6px;padding:5px 6px 5px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.03)');
                row.append(el('span', 'font:600 11px "JetBrains Mono",Consolas,monospace;color:#22d3ee', `${i + 1}.`), el('span', 'flex:1;font-size:12.5px', H.label(name)));
                const up = button('↑', SMALL + ';padding:3px 8px');
                up.setAttribute('aria-label', `Move ${H.label(name)} up`);
                up.disabled = i === 0;
                up.style.opacity = i === 0 ? '.35' : '1';
                up.addEventListener('click', () => { ladder = H.move(ladder, i, -1); paintLadder(); });
                const remove = button('✕', SMALL + ';padding:3px 8px');
                remove.setAttribute('aria-label', `Remove ${H.label(name)}`);
                remove.addEventListener('click', () => { ladder = ladder.filter((x) => x !== name); paintLadder(); });
                row.append(up, remove);
                ladderList.appendChild(row);
            });
            const spare = H.spareChoices(config, main, ladder, typedUrl() || config?.ollama?.url || '');
            fill(addSelect, spare, spare[0], H.label);
            const full = ladder.length >= H.MAX_LADDER;
            addRow.style.display = !full && spare.length ? 'flex' : 'none';
            ladderNote.textContent = full ? 'At most 3 spare brains.'
                : !spare.length && !ladder.length ? 'No other brain is set up. Add keys in Settings → AI Engine.'
                    : !ladder.length ? 'None: if the main brain fails, Jarvis says so.' : '';
            ladderNote.style.display = ladderNote.textContent ? 'block' : 'none';
        };
        const paintHealth = () => { healthBox.textContent = mainSelect.value ? H.healthLine(health, mainSelect.value) : ''; };
        const paint = () => {
            const main = config.provider;
            const url = config.ollama?.url || '';
            if (!urlInput.value) urlInput.value = url;
            urlInput.title = urlInput.value;
            fill(mainSelect, H.mainChoices(config, url), main, H.label);
            ladder = Array.isArray(config.fallback) ? config.fallback.slice() : [];
            const model = config.models?.[main] || '';
            hint.textContent = config.mode === 'cloud'
                ? 'Now on Jarvis Cloud. Saving here switches Jarvis to your own keys and server.'
                : `Now: ${H.label(main)}${model ? ` · ${model}` : ''}. Keys stay in Settings → AI Engine.`;
            paintModels();
            paintLadder();
            paintHealth();
        };

        mainSelect.addEventListener('change', () => { paintLadder(); paintHealth(); saveNote.textContent = ''; });
        urlInput.addEventListener('input', () => { serverModels = null; checkNote.textContent = ''; urlInput.title = urlInput.value; });
        urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') check.click(); });
        urlInput.addEventListener('change', () => { if (config) paintLadder(); });
        check.addEventListener('click', async () => {
            const url = H.cleanUrl(urlInput.value);
            if (url === null) { checkNote.style.color = '#fca5a5'; checkNote.textContent = 'That is not a plain server address (like http://192.168.1.20:11434).'; return; }
            if (!url) { checkNote.style.color = '#fca5a5'; checkNote.textContent = 'Enter the Ollama server address first.'; return; }
            check.disabled = true;
            checkNote.style.color = 'rgba(219,234,254,.62)';
            checkNote.textContent = 'Checking…';
            const result = await call('voice-beta:ollama-models', { url });
            check.disabled = false;
            if (!box.isConnected) return;
            if (!result?.ok) { checkNote.style.color = '#fca5a5'; checkNote.textContent = H.errorText(result); return; }
            serverModels = Array.isArray(result.models) ? result.models : [];
            urlInput.value = result.url || url;
            checkNote.style.color = '#86efac';
            checkNote.textContent = serverModels.length ? `Reached. ${serverModels.length} model${serverModels.length === 1 ? '' : 's'} on this server.` : 'Reached, but the server has no models yet.';
            paintModels();
            paintLadder();
        });
        add.addEventListener('click', () => { if (addSelect.value) { ladder.push(addSelect.value); paintLadder(); } });
        save.addEventListener('click', async () => {
            if (!config) return;
            const built = H.buildPatch({ main: mainSelect.value, url: urlInput.value, model: modelSelect.value, ladder });
            saveNote.style.color = '#fca5a5';
            if (built.error) { saveNote.textContent = built.error; return; }
            save.disabled = true;
            saveNote.style.color = 'rgba(219,234,254,.62)';
            saveNote.textContent = 'Saving…';
            const result = await call('voice-beta:save-config', built.patch);
            save.disabled = false;
            if (!box.isConnected) return;
            if (!result?.ok) { saveNote.style.color = '#fca5a5'; saveNote.textContent = `Not saved: ${H.errorText(result)}`; return; }
            config = result;
            urlInput.value = result.ollama?.url || urlInput.value;
            paint();
            saveNote.style.color = '#86efac';
            saveNote.textContent = 'Saved. Takes effect from the next conversation.';
        });
        box.addEventListener('jv:brain-health', paintHealth);

        call('voice-beta:get-config').then((result) => {
            if (!result?.ok) { hint.textContent = 'Not available right now.'; save.disabled = true; return; }
            config = result;
            paint();
        });
        return box;
    }
    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const anchor = document.getElementById('jv-speech-card');
                        if (anchor && !document.getElementById(CARD_ID)) anchor.after(card());
                        // The profile menu has no scroll of its own and grows past the window bottom once
                        // the app-drawn cards are in: cap it to the window and let it scroll.
                        const menu = anchor?.closest('.absolute.top-full');
                        if (menu && menu.dataset.jvScroll !== '1') {
                            menu.dataset.jvScroll = '1';
                            menu.style.maxHeight = `calc(100vh - ${Math.max(0, Math.round(menu.getBoundingClientRect().top)) + 12}px)`;
                            menu.style.overflowY = 'auto';
                            menu.style.overscrollBehavior = 'contain';
                            menu.style.scrollbarWidth = 'thin';
                            menu.style.scrollbarColor = 'rgba(34,211,238,.35) transparent';
                        }
                    } catch { /* never break the page */ }
                }, 250);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();

// ---- Try the new interface (UI rewrite, round 1) ----------------------------------------------
// One small card under "AI brain" in the profile menu: switches the main window to the new
// interface built from src/renderer (dist/next) through `ui:set`. The new interface has its own
// "Back to classic interface" button. Shown only when this build has the new interface.
(() => {
    const CARD_ID = 'jv-next-ui-card';
    const call = (channel, args) => {
        if (!INVOKE_CHANNELS.has(channel)) return Promise.resolve({ ok: false, code: 'missing' });
        try { return ipcRenderer.invoke(channel, args).catch((err) => ({ ok: false, message: String(err?.message || err) })); } catch (err) { return Promise.resolve({ ok: false, message: String(err?.message || err) }); }
    };
    // Asked once per page: is the new interface in this build (main.js `ui:get`)?
    let available = null;
    const checkAvailable = () => {
        if (available !== null) return Promise.resolve(available);
        return call('ui:get').then((result) => { available = result?.ok === true && result.available === true; return available; });
    };

    function card() {
        const box = document.createElement('div');
        box.id = CARD_ID;
        box.setAttribute('role', 'group');
        box.setAttribute('aria-labelledby', 'jv-next-ui-title');
        box.style.cssText = 'margin:10px 12px 12px;padding:11px 12px;border:1px solid rgba(56,189,248,.22);border-radius:12px;background:rgba(8,20,28,.72);font:13px/1.4 Inter,"Segoe UI",sans-serif;color:#dbeafe;white-space:normal;text-align:left';
        for (const type of ['mousedown', 'click', 'keydown', 'keyup', 'keypress']) box.addEventListener(type, (e) => e.stopPropagation());
        const title = document.createElement('h4');
        title.id = 'jv-next-ui-title';
        title.style.cssText = 'margin:0 0 2px;font:600 11px/1.4 "JetBrains Mono",Consolas,monospace;letter-spacing:.14em;text-transform:uppercase;color:#7dd3fc';
        title.textContent = 'New interface';
        const hint = document.createElement('p');
        hint.style.cssText = 'margin:0;color:rgba(219,234,254,.62);font-size:12px';
        hint.textContent = 'A preview of the redesigned Jarvis: chat and voice. You can come back here any time.';
        const go = document.createElement('button');
        go.type = 'button';
        go.id = 'jv-next-ui-try';
        go.textContent = 'Try the new interface';
        go.style.cssText = 'width:100%;margin-top:10px;padding:7px 6px;border-radius:8px;border:1px solid #22d3ee;background:#22d3ee;color:#04222b;font:600 12.5px Inter,"Segoe UI",sans-serif;cursor:pointer';
        const note = document.createElement('p');
        note.style.cssText = 'margin:6px 0 0;font-size:12px;color:#fca5a5';
        note.setAttribute('role', 'status');
        note.setAttribute('aria-live', 'polite');
        go.addEventListener('click', async () => {
            go.disabled = true;
            go.textContent = 'Switching…';
            note.textContent = '';
            const result = await call('ui:set', { ui: 'next' });
            if (!result?.ok) {
                go.disabled = false;
                go.textContent = 'Try the new interface';
                note.textContent = `Could not switch: ${result?.message || result?.code || 'unknown error'}`;
            }
        });
        box.append(title, hint, go, note);
        return box;
    }
    const start = () => {
        try {
            let queued = false;
            new MutationObserver(() => {
                if (queued) return;
                queued = true;
                setTimeout(() => {
                    queued = false;
                    try {
                        const anchor = document.getElementById('jv-brain-card');
                        if (!anchor || document.getElementById(CARD_ID)) return;
                        checkAvailable().then((ok) => {
                            if (ok && anchor.isConnected && !document.getElementById(CARD_ID)) anchor.after(card());
                        });
                    } catch { /* never break the page */ }
                }, 300);
            }).observe(document.documentElement, { childList: true, subtree: true });
        } catch { /* ignore */ }
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
