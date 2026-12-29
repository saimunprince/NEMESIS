/**
 * settings.html: the settings window on its own page (the cockpit starts it as its own program, CockpitSettings.exe, with
 * the first page as its argument). Open it as settings.html?section=Voice or settings.html#Voice.
 */
import { openSettings } from './index';
import { S } from './strings';
import { chooseBackend } from '../backend';
import { applyLook, Keys } from '../prefs';
import { settingsStore } from './store';
import { onLanguage } from '../i18n';

const q = new URLSearchParams(location.search);
const section = q.get('section') ?? (decodeURIComponent(location.hash.replace(/^#/, '')) || undefined);
document.title = S.title;
// The same looks as the cockpit: language, accent and contrast follow the shared store.
void applyLook();
const look = new Set<string>(Object.values(Keys));
settingsStore.subscribe((k) => { if (look.has(k)) void applyLook(); });
onLanguage(() => { document.title = S.title; });

const host = document.getElementById('settings') ?? document.body;
// The same backend choice as the cockpit (?backend=ws&url=..., or the saved one). While it isn't online, the
// stand-in answers; when it comes online the open page is drawn again from the real core.
const backend = chooseBackend();
backend.connect();
const handle = openSettings(host, section, { backend, onClose: () => window.close() });
backend.onStatus((online) => { if (online) void handle.go(handle.window.current || section || 'AI'); });
