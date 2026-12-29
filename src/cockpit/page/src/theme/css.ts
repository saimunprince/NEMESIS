// The colours of the DOM parts (chat, palette, menus, tooltips, the settings frame) follow the accent and the eye by themselves.
// Styles are written in the cockpit's own blues; every blue in them becomes a CSS variable here, and the variables are worked out
// again whenever the accent or the eye's colour changes. So no part has its own list of themes and none can be forgotten.
import { mapThrough, onThemeChange } from './theme';

const used = new Map<string, [number, number, number]>();
let eye: '' | 'red' | 'gold' = '';
/** Blues only: white, black, greys and the colours with a meaning (warning, good) stay as they are. */
const blue = (r: number, g: number, b: number) => b > r + 6 && b >= g && b - Math.min(r, g) > 8;
function slot(r: number, g: number, b: number) { const k = `--tc-${r}-${g}-${b}`; if (!used.has(k)) { used.set(k, [r, g, b]); paintOne(k, [r, g, b]); } return `var(${k},${r},${g},${b})`; }
function paintOne(k: string, c: [number, number, number]) { document.documentElement.style.setProperty(k, mapThrough(c, eye).join(',')); }
function paint() { for (const [k, c] of used) paintOne(k, c); }
onThemeChange(paint);

/** Turns every blue of a style sheet into one that follows the theme. */
export function themeCss(css: string): string {
  return css
    .replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/g, (all, r, g, b, a) => blue(+r, +g, +b) ? `rgba(${slot(+r, +g, +b)},${a ?? 1})` : all)
    .replace(/#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})\b/gi, (all, r, g, b) => { const [x, y, z] = [r, g, b].map((h: string) => parseInt(h, 16)); return blue(x, y, z) ? `rgb(${slot(x, y, z)})` : all; });
}
/** The eye's colour comes before the accent while deep focus (or the gold original) is on. */
export function eyeHue(h: '' | 'red' | 'gold') { if (h !== eye) { eye = h; paint(); } }
/** For styles that are already in the page (index.html). */
export function themePage() { for (const s of document.querySelectorAll<HTMLStyleElement>('style:not([data-ix])')) s.textContent = themeCss(s.textContent ?? ''); }
