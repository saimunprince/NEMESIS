// The status flags: what the core has switched on now. They stand at the top of the screen for as long as they are true, in the
// cockpit and beside the resting orb alike, because a microphone or a camera that is on must never go unseen.
import { themeCss } from '../theme/css';
import { BX } from './strings';
export interface Flag { id: string; label: string; note: string; icon: string; tone: 'live' | 'warn' | 'good' | 'normal'; /** What a press does; without it the flag only tells. */ act: string }
const Paths: Record<string, string> = {
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4', camera: 'M4 7h11v10H4zM15 11l5-3v8l-5-3', screen: 'M3 5h18v11H3zM9 20h6M12 16v4', local: 'M6 11V8a6 6 0 0 1 12 0v3M5 11h14v9H5z', cloud: 'M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1A4.5 4.5 0 0 1 17 18z',
  record: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z', work: 'M12 4v3M12 17v3M4 12h3M17 12h3M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', safe: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z', person: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM5 20a7 7 0 0 1 14 0', home: 'M4 11l8-7 8 7v9H4z', mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
};
let styled = false;
function style() {
  if (styled) return; styled = true; const s = document.createElement('style'); s.dataset.ix = '1'; s.textContent = themeCss(`
.ix-flags { position: fixed; z-index: 12; left: 50%; top: calc(var(--ix-flags-top, 8px) * var(--ix-k)); transform: translateX(-50%); display: flex; flex-wrap: wrap; justify-content: center; gap: calc(6px * var(--ix-k)); max-width: min(calc(var(--ix-flags-max, 760px) * var(--ix-k)), calc(100vw - 24px)); pointer-events: none; }
.ix-flag { pointer-events: auto; display: inline-flex; align-items: center; gap: calc(6px * var(--ix-k)); box-sizing: border-box; height: calc(26px * var(--ix-k)); padding: 0 calc(10px * var(--ix-k)) 0 calc(8px * var(--ix-k)); border-radius: calc(13px * var(--ix-k)); border: 1px solid rgba(150,205,255,.34); background: rgba(5,17,40,.92); color: rgba(204,235,255,.92); font: 500 calc(13px * var(--ix-k)) var(--ix-font, Oxanium, 'Anek Bangla', 'Nirmala UI', sans-serif); white-space: nowrap; }
.ix-flag svg { width: calc(15px * var(--ix-k)); height: calc(15px * var(--ix-k)); fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ix-flag i { width: calc(7px * var(--ix-k)); height: calc(7px * var(--ix-k)); border-radius: 50%; background: rgb(117,209,255); }
.ix-flag[data-tone=live] { border-color: rgba(255,120,110,.7); } .ix-flag[data-tone=live] i { background: rgb(255,92,84); }
.ix-flag[data-tone=warn] { border-color: rgba(255,199,92,.65); } .ix-flag[data-tone=warn] i { background: rgb(255,199,92); }
.ix-flag[data-tone=good] i { background: rgb(117,245,204); }
button.ix-flag { cursor: pointer; } button.ix-flag b { font-weight: 600; color: rgb(117,209,255); } button.ix-flag:hover, button.ix-flag:focus-visible { border-color: rgb(117,209,255); outline: none; color: #f5fbff; }
.ix-flags.ix-tight .ix-flag > span { display: none; }
`); document.head.append(s);
}
export class Flags {
  list: Flag[] = []; private el: HTMLDivElement | null = null; private src = '';
  constructor(private press: (id: string) => void) {}
  set(l: Flag[]) {
    this.list = l; const src = JSON.stringify(l); if (src === this.src) return; this.src = src; if (!l.length) { this.el?.remove(); this.el = null; return; }
    style(); if (!this.el) { this.el = document.createElement('div'); this.el.className = 'ix-flags'; this.el.setAttribute('role', 'status'); document.body.append(this.el); } this.el.setAttribute('aria-label', BX.flags);
    this.el.replaceChildren(...l.map(f => {
      const e = document.createElement(f.act ? 'button' : 'div'), dot = document.createElement('i'), t = document.createElement('span'); e.className = 'ix-flag'; e.dataset.tone = f.tone; e.dataset.id = f.id; e.dataset.tip = [f.label, f.note, f.act].filter(Boolean).join(' · '); e.setAttribute('aria-label', e.dataset.tip); e.append(dot);
      const d = Object.hasOwn(Paths, f.icon) ? Paths[f.icon] : ''; if (d) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 24 24'); p.setAttribute('d', d); s.append(p); e.append(s); }
      t.textContent = f.label; e.append(t); if (f.act) { const b = document.createElement('b'); b.textContent = f.act; e.append(b); e.addEventListener('click', () => this.press(f.id)); } return e;
    })); this.fit();
  }
  private top = -1; private wide = 0;
  /** Where the strip stands (design pixels from the top) and how much room it has; short of room only the signs stay. */
  place(top: number, wide: number) { if (top === this.top && wide === this.wide) return; this.top = top; this.wide = wide; const s = document.documentElement.style; s.setProperty('--ix-flags-top', `${top}px`); s.setProperty('--ix-flags-max', `${wide}px`); this.fit(); }
  private fit() { const e = this.el; if (!e) return; e.classList.remove('ix-tight'); const first = e.firstElementChild as HTMLElement | null, last = e.lastElementChild as HTMLElement | null; if (first && last && last.offsetTop > first.offsetTop + 4) e.classList.add('ix-tight'); }
  hide(on: boolean) { if (this.el) this.el.style.visibility = on ? 'hidden' : ''; }
  get Rect() { return this.el?.getBoundingClientRect() ?? null; }
}
