// What a screen reader hears. The cockpit is drawn on a canvas, so nothing on it is readable by itself: this hidden live
// region repeats the captions (yours and the cockpit's) and the words of each window as it opens. It is visually hidden, costs
// nothing per frame (text is only written when it changes, and at most a few times a second) and never takes the mouse.
import { S } from './strings';
import { digits, getLang } from './i18n';

let region: HTMLElement | null = null;
function el(): HTMLElement {
  if (region) return region;
  region = document.createElement('div');
  region.id = 'cockpit-live'; region.setAttribute('role', 'status'); region.setAttribute('aria-live', 'polite'); region.setAttribute('aria-atomic', 'true');
  region.setAttribute('aria-label', S.a11y.region);
  region.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;pointer-events:none';
  document.body.appendChild(region); return region;
}

let queue: string[] = []; let timer = 0;
/** Says `text` soon. Several things said within a moment are read as one, in order. */
export function announce(text: string) {
  const t = digits(text.replace(/\s+/g, ' ').trim()); if (!t) return; queue.push(t);
  if (!timer) timer = setTimeout(flush, 450) as unknown as number;
}
function flush() {
  timer = 0; const t = queue.join(' ').slice(0, 900); queue = [];
  const r = el(); r.textContent = ''; setTimeout(() => { r.textContent = t; }, 60);   // emptied first, so the same words are read again
}

let heard = '', said = '', capTimer = 0, sayYou = false, sayIt = false;
/** Called with the current caption lines; announces them once they stop growing (captions arrive in pieces while spoken). */
export function caption(you: string, cockpit: string) {
  if (you === heard && cockpit === said) return;
  sayYou = sayYou || (you !== heard && you.length > 0); sayIt = sayIt || (cockpit !== said && cockpit.length > 0); heard = you; said = cockpit;
  if (!sayYou && !sayIt) return;
  clearTimeout(capTimer);
  capTimer = setTimeout(() => {
    const parts: string[] = []; if (sayYou && heard) parts.push(`${S.a11y.you}: ${heard}`); if (sayIt && said) parts.push(`${S.a11y.cockpit}: ${said}`); sayYou = sayIt = false; announce(sentences(parts));
  }, 700) as unknown as number;
}

/** A window opened (or its contents changed): its name and the words on it. */
export function panel(name: string, words: string[]) { announce(sentences([S.a11y.opened(name), ...words])); }
/** Joins pieces into sentences without doubling the full stop (or the Bangla dari) a piece already ends with. */
const sentences = (a: string[]) => a.map(s => s.trim()).filter(s => s.length > 0).map(s => /[.!?।:…]$/.test(s) ? s : s + (getLang() === 'bn' ? '।' : '.')).join(' ');

/** Keeps the page's own labels in the interface language (the type box, the region). */
export function relabel() {
  if (region) region.setAttribute('aria-label', S.a11y.region);
  document.getElementById('typer')?.setAttribute('aria-label', S.typeLabel);
}
