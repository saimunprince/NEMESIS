// A board of light to draw on, over everything else. What is drawn stays on this computer, board by board.
import { digits } from '../i18n';
import { chatStyle } from '../chat/style';
import { iconButton } from '../chat/window';
import { saveFile } from '../live/editor';
import { NX } from './strings';

/** `p`: x and y in turn, on a board of 1600 by 900, whatever the screen. */
export interface Stroke { c: number; w: number; p: number[] }
export const W = 1600, H = 900;
const Colours = ['#75d1ff', '#ffffff', '#ffc75c', '#ff5470', '#4dffb8'], Widths = [3, 7, 16], Key = 'cockpit.features.sketch', Most = 12;

/** Distance from a point to the line a-b. */
const far = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => { const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0; return Math.hypot(x - ax - t * dx, y - ay - t * dy); };
/** Whether the eraser at x, y touches a stroke. */
export function hits(s: Stroke, x: number, y: number, r = 12): boolean { const p = s.p; for (let i = 0; i < p.length; i += 2) if (far(x, y, p[i], p[i + 1], p[i + 2] ?? p[i], p[i + 3] ?? p[i + 1]) <= r + s.w / 2) return true; return false; }
/** Only what a board may hold comes out of the store. */
export function clean(v: unknown): Stroke[][] {
  if (!Array.isArray(v)) return [[]]; const l = v.slice(0, Most).map(b => (Array.isArray(b) ? b : []).filter(s => s && Number.isInteger(s.c) && s.c >= 0 && s.c < Colours.length && s.w > 0 && s.w <= 40 && Array.isArray(s.p) && s.p.length >= 2 && s.p.length % 2 === 0 && s.p.every(Number.isFinite)) as Stroke[]); return l.length ? l : [[]];
}

function paint(g: CanvasRenderingContext2D, l: Stroke[], k: number) {
  g.setTransform(k, 0, 0, k, 0, 0); g.lineCap = g.lineJoin = 'round'; g.globalCompositeOperation = 'lighter';
  for (const s of l) {
    const p = s.p, way = new Path2D(); way.moveTo(p[0], p[1]); if (p.length === 2) way.lineTo(p[0] + .1, p[1]);
    for (let i = 2; i < p.length - 2; i += 2) way.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2); if (p.length > 2) way.lineTo(p[p.length - 2], p[p.length - 1]);
    g.strokeStyle = Colours[s.c]; for (const [w, a] of [[s.w * 4 + 8, .07], [s.w * 2 + 3, .16], [s.w, .95]]) { g.lineWidth = w; g.globalAlpha = a; g.stroke(way); }
  }
  g.globalAlpha = 1;
}

class Sketch {
  private root: HTMLDivElement | null = null; private under!: HTMLCanvasElement; private over!: HTMLCanvasElement; private bar!: HTMLDivElement; private hint!: HTMLElement;
  private boards: Stroke[][] = [[]]; private at = 0; private colour = 0; private width = 1; private rub = false; private now: Stroke | null = null; private raf = 0;
  /** What the board was before each change, and what was undone. */
  private back: Stroke[][] = []; private forth: Stroke[][] = []; toast: (t: string, tone: 'good' | 'warn') => void = () => {};
  private get l() { return this.boards[this.at]; }

  get isOpen() { return this.root != null; }
  toggle() { if (this.root) this.close(); else this.open(); }
  open() {
    if (this.root) return; chatStyle(); try { this.boards = clean(JSON.parse(localStorage.getItem(Key) ?? 'null')); } catch { /* a new one */ } this.at = Math.min(this.at, this.boards.length - 1); this.back = []; this.forth = [];
    const r = this.root = document.createElement('div'), head = document.createElement('div'), page = document.createElement('div'), title = document.createElement('b'), frame = document.createElement('div'); r.className = 'ix-glass ix-edge ix-chat sk'; r.setAttribute('role', 'dialog'); r.setAttribute('aria-label', NX.f.sketch); r.tabIndex = -1;
    head.className = 'cx-head'; head.style.cursor = 'default'; title.textContent = NX.f.sketch; this.bar = document.createElement('div'); page.className = 'sk-page'; frame.className = 'cx-frame'; this.under = document.createElement('canvas'); this.over = document.createElement('canvas'); this.over.style.touchAction = 'none'; this.hint = document.createElement('div'); this.hint.className = 'cx-empty'; page.append(this.under, this.hint, this.over);
    Object.assign(r.style, { left: '50%', top: '50%', transform: 'translate(-50%, -52%)', animation: 'none', width: 'min(72vw, 118vh)', minWidth: '0', minHeight: '0', outline: 'none' }); page.style.cssText = `position:relative;aspect-ratio:${W}/${H};margin:0 1px 1px;overflow:hidden;--c:calc(20px * var(--ix-k));clip-path:polygon(0 0,100% 0,100% calc(100% - var(--c)),calc(100% - var(--c)) 100%,var(--c) 100%,0 calc(100% - var(--c)));background:radial-gradient(circle at 50% 45%,rgba(20,80,170,.20),transparent 70%),repeating-linear-gradient(0deg,rgba(117,209,255,.05) 0 1px,transparent 1px 40px),repeating-linear-gradient(90deg,rgba(117,209,255,.05) 0 1px,transparent 1px 40px)`;
    for (const c of [this.under, this.over]) c.style.cssText += ';position:absolute;inset:0;width:100%;height:100%'; this.bar.style.cssText = 'display:flex;gap:2px;align-items:center'; head.append(title, document.createElement('i'), this.bar); r.append(frame, head, page); document.body.append(r);
    const k = Math.min(2, page.clientWidth * devicePixelRatio / W); for (const c of [this.under, this.over]) { c.width = Math.round(W * k); c.height = Math.round(H * k); }
    this.over.addEventListener('pointerdown', ev => { if (ev.button) return; this.over.setPointerCapture(ev.pointerId); if (this.rub) { this.mark(); this.erase(ev); } else this.now = { c: this.colour, w: Widths[this.width], p: this.point(ev) }; this.hint.textContent = ''; this.soon(); });
    this.over.addEventListener('pointermove', ev => { if (!(ev.buttons & 1)) return; if (this.rub) { this.erase(ev); return; } const s = this.now; if (!s) return; if (ev.shiftKey) s.p = [...s.p.slice(0, 2), ...this.point(ev)]; else for (const e of ev.getCoalescedEvents?.() ?? [ev]) { const [x, y] = this.point(e), n = s.p.length; if (Math.hypot(x - s.p[n - 2], y - s.p[n - 1]) >= 2.5) s.p.push(x, y); } this.soon(); });
    const end = () => { if (this.now) { this.mark(); this.boards[this.at] = [...this.l, this.now]; this.now = null; this.done(); } else if (this.rub) { if (this.back.at(-1) === this.l) this.back.pop(); else this.done(); } }; this.over.addEventListener('pointerup', end); this.over.addEventListener('pointercancel', end);
    r.addEventListener('pointerdown', () => window.cockpit?.focus(true)); r.addEventListener('keydown', ev => { const z = ev.ctrlKey && ev.key.toLowerCase(); if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.close(); } else if (z === 'z' && !ev.shiftKey) { ev.preventDefault(); this.undo(); } else if (z === 'y' || z === 'z') { ev.preventDefault(); this.redo(); } });
    window.cockpit?.setClickThrough(false); window.cockpit?.focus(true); r.focus(); this.show();
  }
  close() { const r = this.root; if (!r) return; this.root = null; this.now = null; cancelAnimationFrame(this.raf); this.raf = 0; r.remove(); window.cockpit?.focus(false); }

  private point(ev: PointerEvent): number[] { const b = this.over.getBoundingClientRect(), n = (v: number, hi: number) => Math.round(Math.max(0, Math.min(hi, v)) * 10) / 10; return [n((ev.clientX - b.x) / b.width * W, W), n((ev.clientY - b.y) / b.height * H, H)]; }
  private mark() { this.back = [...this.back, this.l].slice(-60); this.forth = []; }
  private undo() { const b = this.back.pop(); if (b) { this.forth.push(this.l); this.boards[this.at] = b; this.done(); } }
  private redo() { const b = this.forth.pop(); if (b) { this.back.push(this.l); this.boards[this.at] = b; this.done(); } }
  private erase(ev: PointerEvent) { const [x, y] = this.point(ev), left = this.l.filter(s => !hits(s, x, y)); if (left.length !== this.l.length) { this.boards[this.at] = left; this.base(); } }
  private done() { try { localStorage.setItem(Key, JSON.stringify(this.boards)); } catch { this.toast(NX.notKept, 'warn'); } this.show(); }
  private turn(to: number) { this.at = to; this.back = []; this.forth = []; this.show(); }

  /** The finished strokes are painted once; only the one being drawn is painted again and again. */
  private base() { const g = this.under.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, this.under.width, this.under.height); paint(g, this.l, this.under.width / W); }
  private soon() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; const g = this.over.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, this.over.width, this.over.height); if (this.now) paint(g, [this.now], this.over.width / W); }); }
  private show() {
    if (!this.root) return; const F = NX.f, had = (document.activeElement as HTMLElement | null)?.dataset?.tip; this.base(); this.soon(); this.hint.textContent = this.l.length || this.now ? '' : F.sketchHow; this.over.style.cursor = this.rub ? 'cell' : 'crosshair';
    const b = (d: string, label: string, press: () => void, on = false, off = false) => { const x = iconButton(d, label, press); x.disabled = off; if (on) { x.style.color = '#fff'; x.style.background = 'rgba(36,148,255,.34)'; x.style.borderColor = 'rgba(150,205,255,.6)'; } x.setAttribute('aria-pressed', String(on)); return x; }, gap = () => { const s = document.createElement('span'); s.style.cssText = 'width:10px;flex:none'; return s; };
    const n = this.boards.length, page = document.createElement('span'); page.textContent = digits(`${this.at + 1} / ${n}`); page.style.cssText = 'color:var(--ix-faint);padding:0 4px;white-space:nowrap';
    this.bar.replaceChildren(
      ...Colours.map((c, i) => { const x = b('M12 6a6 6 0 1 1 0 12 6 6 0 0 1 0-12z', F.inks[i], () => { this.colour = i; this.rub = false; this.show(); }, !this.rub && i === this.colour), s = x.querySelector('svg')!; s.style.fill = s.style.stroke = c; return x; }), gap(),
      b(['M5 19L19 5', 'M4 20L20 4', 'M4 20L20 4'][this.width], F.line, () => { this.width = (this.width + 1) % Widths.length; this.show(); }), b('M8.5 19.5h11M4.5 14.5l9-10 6 5.5-8.5 9.5H8.5z', F.rubber, () => { this.rub = !this.rub; this.show(); }, this.rub), gap(),
      b('M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6', F.undo, () => this.undo(), false, !this.back.length), b('M15 7l5 5-5 5M20 12H10a6 6 0 0 0-6 6', F.redo, () => this.redo(), false, !this.forth.length), gap(),
      b('M15 6l-6 6 6 6', F.before, () => this.turn(this.at - 1), false, !this.at), page, b('M9 6l6 6-6 6', F.after, () => this.turn(this.at + 1), false, this.at === n - 1),
      b('M12 5v14M5 12h14', F.newBoard, () => { this.boards.push([]); this.turn(n); }, false, n >= Most || !this.l.length), b('M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7', F.wipe, () => { if (this.l.length) { this.mark(); this.boards[this.at] = []; this.done(); } else if (n > 1) { this.boards.splice(this.at, 1); this.at = Math.min(this.at, n - 2); this.back = []; this.forth = []; this.done(); } }, false, !this.l.length && n === 1),
      b('M12 4v11M7 11l5 5 5-5M5 20h14', F.savePicture, () => void this.save(), false, !this.l.length), b('M6 6l12 12M18 6L6 18', NX.f.shut, () => this.close()));
    ((had && [...this.bar.querySelectorAll('button')].find(x => x.dataset.tip === had && !x.disabled)) || this.root).focus({ preventScroll: true });
    const line = this.bar.querySelectorAll('svg')[Colours.length]; line.style.strokeWidth = String([1.4, 3, 5.5][this.width]);
  }
  private async save() {
    const c = document.createElement('canvas'), g = c.getContext('2d')!; c.width = W; c.height = H; g.fillStyle = '#020a18'; g.fillRect(0, 0, W, H); paint(g, this.l, 1);
    const ok = await saveFile(`${NX.f.sketch}-${this.at + 1}.png`, 'image/png', '.png', () => new Promise<Blob>((res, no) => c.toBlob(b => b ? res(b) : no(new Error('picture')), 'image/png'))); if (ok != null) this.toast(ok ? NX.f.pictureMade : NX.f.pictureNot, ok ? 'good' : 'warn');
  }
}
export const sketch = new Sketch();
