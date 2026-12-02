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
    'cloud-account:google',
    'cloud-account:sign-in',
    'cloud-account:sign-out',
    'cloud-account:sign-up',
    'app-config:get',
    'language:get',
    'language:set',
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
        // "Use <email>": the account's email, not the local profile name.
        if (account?.signedIn) for (const node of section.querySelectorAll('span')) if (node.children.length === 0 && /@local$/i.test((node.textContent || '').trim())) node.textContent = account.email;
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
