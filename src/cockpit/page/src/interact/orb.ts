// The resting eye as something to touch: a glance card when the pointer rests on it, and a ring of quick actions on right-click.
// The App owns where the eye is and what a press or drag does; this file is only the two DOM parts beside it.
import { themeCss } from '../theme/css';
import { drawIcon } from '../engine/icons';
import { getLang } from '../i18n';
import { IX } from './strings';

export interface OrbHost {
  /** The eye's middle and radius, in CSS pixels. */
  at(): { x: number; y: number; r: number };
  act(id: string): void;
  lit(id: string): boolean;
  glance(): Promise<{ cpu: number; ram: number } | null>;
  /** What the timer shows, or null. */
  timer(): string | null;
  still(): boolean;
}

/** Ring order: id, icon. The words are IX.orb.items. */
const Items: [string, string][] = [['hud', '\uE7B3'], ['show.chat', '\uE8BD'], ['type', '\uE765'], ['talk', '\uE720'], ['show.today', '\uE787'], ['show.timer', '\uE916'], ['settings', '\uE713'], ['mute', '\uE767'], ['hide', '\uE711']];

let styled = false;
function style() {
  if (styled) return; styled = true; const st = document.createElement('style'); st.dataset.ix = 'orb'; st.textContent = themeCss(`
.ix-orb { position: fixed; inset: 0; z-index: 18; pointer-events: none; }
.ix-orb button { position: fixed; pointer-events: auto; width: calc(46px * var(--ix-k)); height: calc(46px * var(--ix-k)); margin: calc(-23px * var(--ix-k)) 0 0 calc(-23px * var(--ix-k)); padding: 0; border-radius: 50%; cursor: pointer;
  border: 1.4px solid rgba(117,209,255,.55); background: radial-gradient(circle at 50% 30%, rgba(22,66,124,.96), rgba(4,14,34,.97)); outline: none;
  box-shadow: inset 0 1px 0 rgba(220,240,255,.22), 0 0 calc(16px * var(--ix-k)) rgba(20,110,255,.30); display: grid; place-items: center;
  transition: transform .30s cubic-bezier(.2,1.35,.35,1), opacity .18s ease-out, border-color .12s, box-shadow .12s; }
.ix-orb button canvas { width: calc(21px * var(--ix-k)); height: calc(21px * var(--ix-k)); }
.ix-orb.ix-shut button { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(.3); transition-timing-function: ease-in; transition-duration: .16s; pointer-events: none; }
.ix-orb button:hover, .ix-orb button:focus-visible { border-color: #fff; transform: scale(1.13); box-shadow: inset 0 1px 0 rgba(220,240,255,.3), 0 0 calc(24px * var(--ix-k)) var(--ix-cyan); }
.ix-orb button.ix-lit { border-color: var(--ix-ink); box-shadow: 0 0 calc(18px * var(--ix-k)) var(--ix-cyan), inset 0 0 calc(12px * var(--ix-k)) rgba(36,148,255,.5); }
.ix-orb .ix-name { position: fixed; padding: calc(4px * var(--ix-k)) calc(12px * var(--ix-k)); font-size: calc(14px * var(--ix-k)); white-space: nowrap; opacity: 0; transition: opacity .12s; pointer-events: none; }
.ix-orb .ix-name.ix-on { opacity: 1; }
.ix-glance { z-index: 17; pointer-events: none; width: calc(214px * var(--ix-k)); padding: calc(12px * var(--ix-k)) calc(16px * var(--ix-k)); opacity: 0; visibility: hidden; transform: scale(.94); transition: opacity .16s ease-out, transform .22s cubic-bezier(.2,1.2,.4,1), visibility 0s linear .22s; }
.ix-glance.ix-on { opacity: 1; visibility: visible; transform: none; transition: opacity .16s ease-out, transform .22s cubic-bezier(.2,1.2,.4,1), visibility 0s; }
.ix-glance b { display: block; font-size: calc(27px * var(--ix-k)); font-weight: 500; line-height: 1.15; }
.ix-glance i { display: block; font-style: normal; color: var(--ix-faint); font-size: calc(13.5px * var(--ix-k)); margin-bottom: calc(8px * var(--ix-k)); }
.ix-glance p { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: calc(9px * var(--ix-k)); margin: calc(4px * var(--ix-k)) 0; font-size: calc(13px * var(--ix-k)); }
.ix-glance p s { height: calc(4px * var(--ix-k)); border-radius: 2px; background: rgba(117,209,255,.16); overflow: hidden; } .ix-glance p u { display: block; height: 100%; background: var(--ix-cyan); box-shadow: 0 0 6px var(--ix-cyan); }
.ix-glance p.ix-hot u { background: rgb(255,199,92); box-shadow: 0 0 6px rgb(255,199,92); }
.ix-glance em { display: block; font-style: normal; color: var(--ix-faint); font-size: calc(12px * var(--ix-k)); margin-top: calc(9px * var(--ix-k)); }
@media (prefers-reduced-motion: reduce) { .ix-orb button, .ix-glance, .ix-glance.ix-on { transition: opacity .12s; } }`); document.head.appendChild(st);
}

const Mute = 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z M15.5 9a4.5 4.5 0 0 1 0 6 M18 6.5a8 8 0 0 1 0 11';
function icon(ch: string): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = c.height = 84; const g = c.getContext('2d')!; g.strokeStyle = g.fillStyle = '#eaf6ff';
  if (ch === '\uE767') { g.scale(3.5, 3.5); g.lineWidth = 1.6; g.lineCap = g.lineJoin = 'round'; g.stroke(new Path2D(Mute)); } else drawIcon(g, ch, 0, 0, 84); return c;
}

export class Orb {
  private ring: HTMLDivElement | null = null; private card: HTMLDivElement; private timer = 0; private clock = 0;
  constructor(private host: OrbHost) { style(); this.card = document.createElement('div'); this.card.className = 'ix-glass ix-glance'; this.card.setAttribute('role', 'status'); document.body.appendChild(this.card); }

  get Open() { return this.ring != null; }

  // ---- the glance card ----
  private wanted = false;
  hover(on: boolean) {
    this.wanted = on;
    clearTimeout(this.timer); clearInterval(this.clock); if (!on || this.ring) { this.card.classList.remove('ix-on'); return; }
    this.timer = window.setTimeout(() => { void this.fill(); this.clock = window.setInterval(() => void this.fill(), 1500); }, 260);
  }
  private async fill() {
    const g = await this.host.glance().catch(() => null); if (this.ring || !this.wanted) return; const now = new Date(), loc = getLang() === 'bn' ? 'bn-BD' : 'en-US', W = IX.orb, W0 = IX.timer;
    const row = (name: string, v: number) => `<p class="${v > .9 ? 'ix-hot' : ''}"><span>${name}</span><s><u style="width:${Math.round(v * 100)}%"></u></s><span>${Math.round(v * 100).toLocaleString(loc)}%</span></p>`;
    this.card.innerHTML = `<b>${now.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' })}</b>${this.host.timer() ? `<i style="color:rgb(117,245,204)">${W0.name.charAt(0) + W0.name.slice(1).toLowerCase()} · ${this.host.timer()} ${W0.left}</i>` : ''}<i>${now.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' })}</i>${g ? row(W.cpu, g.cpu) + row(W.ram, g.ram) : ''}<em>${W.hint}</em>`;
    const { x, y, r } = this.host.at(), b = this.card, w = b.offsetWidth, h = b.offsetHeight, gap = r + 18;
    const left = x > innerWidth / 2 ? x - gap - w : x + gap, top = Math.min(innerHeight - h - 10, Math.max(10, y - h / 2)); b.style.left = `${Math.round(left)}px`; b.style.top = `${Math.round(top)}px`; b.classList.add('ix-on');
  }

  // ---- the ring ----
  toggle() { if (this.ring) this.close(); else this.open(); }
  private open() {
    this.hover(false); const { x, y, r } = this.host.at(), k = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ix-k')) || 1, n = Items.length, edge = 28 * k;
    // The ring opens toward the middle of the screen, and grows until every button has room inside it.
    const mid = Math.atan2(innerHeight / 2 - y, innerWidth / 2 - x), inside = (a: number, R: number) => { const px = x + Math.cos(a) * R, py = y + Math.sin(a) * R; return px > edge && py > edge && px < innerWidth - edge && py < innerHeight - edge; };
    let R = Math.max(r + 46 * k, 92 * k), lo = mid, hi = mid; const need = (n - 1) * 56 * k;
    for (; R < 420 * k; R += 10 * k) { lo = hi = mid; while (mid - lo < Math.PI * .9 && inside(lo - .03, R)) lo -= .03; while (hi - mid < Math.PI * .9 && inside(hi + .03, R)) hi += .03; if ((hi - lo) * R >= need) break; }
    const step = Math.min((hi - lo) / (n - 1), 62 * k / R), c = Math.min(hi - step * (n - 1) / 2, Math.max(lo + step * (n - 1) / 2, mid));
    const el = document.createElement('div'); el.className = 'ix-orb ix-shut'; el.setAttribute('role', 'menu'); const name = document.createElement('div'); name.className = 'ix-glass ix-name';
    Items.forEach(([id, ch], i) => {
      const a = c + (i - (n - 1) / 2) * step, px = x + Math.cos(a) * R, py = y + Math.sin(a) * R; const b = document.createElement('button'); const w = (IX.orb.items as Record<string, string>)[id] ?? id;
      b.style.left = `${px}px`; b.style.top = `${py}px`; b.style.setProperty('--dx', `${x - px}px`); b.style.setProperty('--dy', `${y - py}px`); b.style.transitionDelay = this.host.still() ? '0s' : `${i * 22}ms`;
      b.setAttribute('role', 'menuitem'); b.setAttribute('aria-label', w); b.dataset.id = id; b.classList.toggle('ix-lit', this.host.lit(id)); b.appendChild(icon(ch));
      const show = () => { b.style.transitionDelay = '0s'; name.textContent = w; name.classList.add('ix-on'); const nw = name.offsetWidth, nh = name.offsetHeight; name.style.left = `${Math.min(innerWidth - nw - 6, Math.max(6, x + Math.cos(a) * (R + 40 * k) - (Math.cos(a) < -.3 ? nw : Math.cos(a) > .3 ? 0 : nw / 2)))}px`; name.style.top = `${Math.min(innerHeight - nh - 6, Math.max(6, y + Math.sin(a) * (R + 44 * k) - nh / 2))}px`; };
      b.addEventListener('pointerenter', show); b.addEventListener('focus', show); b.addEventListener('pointerleave', () => name.classList.remove('ix-on'));
      b.addEventListener('click', () => { this.close(); this.host.act(id); }); el.appendChild(b);
    });
    el.appendChild(name); document.body.appendChild(el); this.ring = el; void el.offsetWidth; el.classList.remove('ix-shut');
  }
  close() { const el = this.ring; if (!el) return; this.ring = null; el.classList.add('ix-shut'); for (const b of el.querySelectorAll('button')) (b as HTMLElement).style.transitionDelay = '0s'; el.querySelector('.ix-name')?.classList.remove('ix-on'); setTimeout(() => el.remove(), 200); }
}
