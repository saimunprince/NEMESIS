// The cockpit page: picks the backend, hands it to the settings page, follows the saved sound settings and starts the App.
import { Inside } from './inside';
import { themePage } from './theme/css';
import { App } from './app';
import { chooseBackend } from './backend';
import { useBackend, openSettings, settingsStore, type SettingsHandle } from './settings';
import { applySettings, prepare as prepareSounds, isMuted, onSoundChange } from './sound';
import { S } from './strings';
import { applyLook, lessMotion, textSize, Keys } from './prefs';
import { getName, onLanguage } from './i18n';
import { guardCanvas, wasBack } from './recover';
import { onThemeChange, Theme } from './theme/theme';
import * as A11y from './a11y';
import { IX } from './interact/strings';

if (!window.cockpit) document.body.classList.add('browser');

const backend = chooseBackend();
useBackend(backend as any);
applySettings(settingsStore.all());
settingsStore.subscribe(() => applySettings(settingsStore.all()));
// Renders the sound set (the start-up first) while fonts and graphics load, so the boot is heard from its first tick.
void prepareSounds();

// The settings page opens over the cockpit, in its own layer that takes the mouse while it is open.
let setAt: [number, number] | null = null;   // where the owner put the settings window, until the cockpit closes
let open: { el: HTMLElement; h: SettingsHandle } | null = null;
function showSettings(section?: string) {
  if (Inside) { app.CoreSettings(section); return; }   // the core has its own, and only those change anything
  if (open) { if (section) void open.h.go(section); return; }
  const el = document.createElement('div'); el.className = 'settings-overlay'; document.body.appendChild(el);
  window.cockpit?.setClickThrough(false); window.cockpit?.focus(true); document.dispatchEvent(new PointerEvent('pointerleave'));   // no tooltip of what is now underneath
  const frame = document.createElement('div'), head = document.createElement('div'), body = document.createElement('div'), x = document.createElement('button'), title = document.createElement('span');
  frame.className = 'set-frame'; head.className = 'set-head'; body.className = 'set-body'; x.textContent = '×'; const words = () => { title.textContent = `${getName()} · ${IX.frame}`; x.setAttribute('aria-label', IX.closeFrame); }; words(); const unhear = onLanguage(words);
  head.append(title, x); frame.append(head, body); el.appendChild(frame);
  const place = (l: number, t: number) => { const r = frame.getBoundingClientRect(); frame.style.animation = 'none'; frame.style.transform = 'none'; frame.style.left = `${Math.round(Math.min(innerWidth - 120, Math.max(120 - r.width, l)))}px`; frame.style.top = `${Math.round(Math.min(innerHeight - 50, Math.max(0, t)))}px`; };
  head.addEventListener('pointerdown', ev => { if (ev.target === x || ev.button !== 0) return; const r = frame.getBoundingClientRect(), dx = ev.clientX - r.left, dy = ev.clientY - r.top; head.setPointerCapture(ev.pointerId); const mv = (e: PointerEvent) => place(e.clientX - dx, e.clientY - dy); head.addEventListener('pointermove', mv); head.addEventListener('lostpointercapture', () => { head.removeEventListener('pointermove', mv); const q = frame.getBoundingClientRect(); setAt = [q.left, q.top]; }, { once: true }); });
  if (setAt) place(setAt[0], setAt[1]);
  const h = openSettings(body, section, { onWindow: id => { open?.h.close(); app.OpenWindow(id); }, onClose: () => { unhear(); open = null; frame.classList.add('out'); window.cockpit?.focus(false); setTimeout(() => el.remove(), 150); } });
  x.addEventListener('click', () => h.close()); open = { el, h };
}

// Esc closes the settings page; inside a text box it only leaves the box, so nothing half-typed is lost by surprise.
addEventListener('keydown', ev => {
  if (ev.key !== 'Escape' || !open) return; ev.preventDefault(); ev.stopPropagation();
  const a = document.activeElement as HTMLElement | null; if (a && open.el.contains(a) && a.matches('input, textarea')) { a.blur(); return; }
  open.h.close();
}, true);

if (Inside) document.documentElement.style.setProperty('--ix-font', `Inter, 'Segoe UI Variable Text', 'Segoe UI', 'Anek Bangla', system-ui, sans-serif`);   // the core's own face
const q = new URLSearchParams(location.search);
const canvas = document.getElementById('stage') as HTMLCanvasElement;
const back = wasBack(); guardCanvas(canvas, () => app.InCockpit, () => { const d = document.createElement('div'); d.className = 'fatal'; d.textContent = S.graphicsLost; document.body.appendChild(d); });
const app = new App(canvas, backend, { quietStart: q.has('quiet') || !!back, rest: back ? !back.hud : q.has('rest'), mute: q.has('mute'), openSettings: showSettings });
// A change made on the settings page is confirmed with the cockpit's toast line.
let savedTimer = 0;
settingsStore.subscribe(() => { if (!open) return; clearTimeout(savedTimer); savedTimer = window.setTimeout(() => app.Toast(IX.toast.settingsSaved, 'good'), 450); });

// Looks and reach: accent, language, text size, contrast and less motion follow the store, wherever they were changed.
const look = new Set<string>(Object.values(Keys));
settingsStore.subscribe(key => {
  if (!look.has(key)) return; void applyLook();
  if (key === Keys.still) app.SetStill(lessMotion());
  if (key === Keys.size) app.SetZoom(textSize() / 100);
});
// the palette, tooltip and toast (DOM) take the accent too
themePage();
onThemeChange(() => { app.Poke(); app.Recoloured(); });
onLanguage(() => { app.Restyle(); A11y.relabel(); });
// the tray menu speaks the interface language and shows what is on
const tray = () => { document.title = getName(); window.cockpit?.tray?.({ words: { ...IX.tray, name: getName() }, muted: isMuted() }); }; onLanguage(tray); onSoundChange(tray); tray();
app.SetZoom(textSize() / 100);
applyLook().then(() => app.start()).then(() => A11y.relabel()).catch(e => {
  console.error(e);
  const d = document.createElement('div'); d.className = 'fatal'; d.textContent = S.graphicsFailed + ' (' + (e?.message ?? e) + ')'; document.body.appendChild(d);
});
