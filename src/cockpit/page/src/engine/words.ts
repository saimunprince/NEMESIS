// Ported from Words.cs: sets words into textures at twice the size they appear, so they stay crisp on a plane that leans.
// Canvas 2D stands in for DirectWrite: the same faces (Oxanium, Anek), the same weights, tracking, uniform line spacing,
// word wrapping, trimming with an ellipsis, and centre or right alignment.
import type { Engine } from './engine';
import { drawIcon } from './icons';
import { getLang, loadBanglaFont, banglaFontUrl, bnDigits, unmark } from '../i18n';
import oxaniumUrl from '../fonts/Oxanium.ttf?url';
import orbitronUrl from '../fonts/Orbitron.woff2?url';
import { Inside } from '../inside';

export enum Role { Display, Title, Body, Label, Numeral, Icon, /** the wide capitals round and under the orb */ Wide, /** its figures */ Figure }
export enum Type { Futuristic, Cinematic, Optical, /** The faces of the app the cockpit is part of. */ Core }
export interface Block { /** made when it is first drawn, so a window's words are not all set in its first picture */ readonly tex: WebGLTexture; Made: WebGLTexture | null; W: number; H: number; TexW: number; TexH: number; Lines: number; /** the picture it was last drawn in */ Seen: number }

export const Pad = 14, Super = 2;

/** Breaks a word after a hyphen or dash that sits between letters, as DirectWrite's line breaker (UAX #14) does: "b-roll" may wrap after "b-", "10-12" may not. */
const DASH = /(?<=\p{L}[-\u2010\u2013\u2014]+)(?=[^\s\d\-\u2010\u2013\u2014])/u;

interface Spec { family: string; weight: number; stretch: string; track: number; line: number; caps: boolean; /** Its size beside the others': some faces are drawn larger or wider. */ k?: number }

/** Loads the bundled faces. Call once before the first frame. */
export async function loadFonts() {
  const faces = [new FontFace('Oxanium', `url(${oxaniumUrl})`, { weight: '200 800' }), ...(Inside ? [new FontFace('Orbitron', `url(${orbitronUrl})`, { weight: '500 700' })] : []), new FontFace('Anek', `url(${banglaFontUrl})`, { weight: '100 800', stretch: '75% 125%' })];
  await Promise.all(faces.map(async f => { try { document.fonts.add(await f.load()); } catch (e) { console.warn('font', e); } }));
  if (getLang() === 'bn') await loadBanglaFont();
}

export class Words {
  Type: Type = Inside ? Type.Core : Type.Futuristic;
  private cache = new Map<string, Map<string, Block>>(); private blocks = 0; private room = 260; private pics = new Map<string, WebGLTexture | null>();
  private cv = document.createElement('canvas'); private dc: CanvasRenderingContext2D;
  private measure: CanvasRenderingContext2D;
  /** Windows' own icon face when the computer has it; otherwise Jarvis draws the same symbols itself (Linux). */
  readonly iconFace: string | null;
  private bahnschrift: boolean;
  /** Texture pixels per stage pixel: twice the size by default, like Jarvis, and more on screens that show a stage pixel larger than that (5K, 8K). */
  private sup = Super;

  constructor(private e: Engine) {
    this.dc = this.cv.getContext('2d', { willReadFrequently: false })!;
    this.measure = document.createElement('canvas').getContext('2d')!;
    this.iconFace = this.has('"Segoe Fluent Icons"', '\uE720') ? 'Segoe Fluent Icons' : this.has('"Segoe MDL2 Assets"', '\uE720') ? 'Segoe MDL2 Assets' : null;
    this.bahnschrift = this.has('"Bahnschrift"', 'Wg');
  }
  /** The screen's device pixels per stage pixel. Text is set again, sharper, when that rises past what the textures hold. */
  setScale(devicePerStage: number) {
    const s = Math.min(4, Math.max(Super, Math.ceil(devicePerStage * 2) / 2)); if (s === this.sup) return;
    this.sup = s; for (const m of this.cache.values()) for (const x of m.values()) if (x.Made) this.e.deleteTexture(x.Made); this.cache.clear(); this.blocks = 0;
  }
  private has(face: string, probe: string) {
    const m = this.measure; m.font = `40px ${face}, monospace`; const a = m.measureText(probe).width; m.font = '40px monospace'; const b = m.measureText(probe).width;
    m.font = `40px ${face}, serif`; const c = m.measureText(probe).width; m.font = '40px serif'; const d = m.measureText(probe).width; return a !== b || c !== d;
  }

  private spec(r: Role): Spec {
    const ox = 'Oxanium', bahn = this.bahnschrift ? 'Bahnschrift' : 'Oxanium';
    const S = (family: string, weight: number, stretch: string, track: number, line: number, caps = false): Spec => ({ family, weight, stretch, track, line, caps });
    if (r === Role.Icon) return S('icon', 400, 'normal', 0, 1);
    if (getLang() === 'bn') return this.bangla(r, S);
    switch (this.Type) {
      case Type.Futuristic:
        if (r === Role.Display) return S(ox, 500, 'normal', -.005, 1.10); if (r === Role.Title) return S(ox, 600, 'normal', .002, 1.25);
        if (r === Role.Label) return S(ox, 500, 'normal', .02, 1.3); if (r === Role.Numeral) return S(ox, 500, 'normal', 0, 1.2); break;
      case Type.Cinematic:
        if (r === Role.Display) return S(bahn, 300, 'semi-condensed', .015, 1.06, true); if (r === Role.Title) return S(bahn, 600, 'semi-condensed', .008, 1.24);
        if (r === Role.Label) return S(bahn, 600, 'normal', .03, 1.3); if (r === Role.Numeral) return S(bahn, 300, 'semi-condensed', .01, 1.2); break;
      case Type.Optical:
        if (r === Role.Display) return S(ox, 200, 'normal', .035, 1.12); if (r === Role.Title) return S(ox, 400, 'normal', .012, 1.28);
        if (r === Role.Label) return S(ox, 700, 'normal', .05, 1.3); if (r === Role.Numeral) return S(ox, 200, 'normal', .03, 1.2);
        return S(ox, 400, 'normal', .004, 1.42);
      case Type.Core: {
        const text = 'Inter, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif', mono = '"JetBrains Mono", "Cascadia Mono", Consolas, monospace', at = (s: Spec, k: number) => ({ ...s, k });
        if (r === Role.Wide) return S('Orbitron', 700, 'normal', .24, 1.2, true); if (r === Role.Figure) return S(mono, 500, 'normal', 0, 1.3);
        if (r === Role.Display) return at(S('Orbitron', 600, 'normal', .10, 1.2, true), .82); if (r === Role.Title) return at(S(text, 600, 'normal', 0, 1.3), .97);
        if (r === Role.Label) return at(S(text, 500, 'normal', .005, 1.35), .96); if (r === Role.Numeral) return at(S(mono, 600, 'normal', -.01, 1.2), .92); return at(S(text, 400, 'normal', 0, 1.4), .95);
      }
    }
    if (r === Role.Wide) return S(ox, 700, 'normal', .24, 1.2, true); if (r === Role.Figure) return S(ox, 500, 'normal', 0, 1.3);
    return S('Anek', 400, 'normal', .004, 1.38);
  }

  /**
   * Bangla has no capitals and its conjuncts break apart when letters are spaced, so the wide-spaced capital labels become
   * unspaced Anek Bangla with weight doing the work instead; lines are 1.55 apart so vowel signs above and below never touch
   * the next line. The three typographies keep their character through weight and width.
   */
  private bangla(r: Role, S: (family: string, weight: number, stretch: string, track: number, line: number, caps?: boolean) => Spec): Spec {
    const B = 'Anek Bangla', t = this.Type, cond = t === Type.Cinematic ? 'semi-condensed' : 'normal', light = t === Type.Optical;
    switch (r) {
      case Role.Display: return S(B, light ? 300 : t === Type.Cinematic ? 400 : 600, cond, 0, 1.45);
      case Role.Title: return S(B, light ? 500 : 600, cond, 0, 1.5);
      case Role.Wide: return S(B, 600, 'normal', 0, 1.45);
      case Role.Label: case Role.Figure: return S(B, light ? 600 : 500, 'normal', 0, 1.55);
      case Role.Numeral: return S(B, light ? 300 : 500, cond, 0, 1.4);
      default: return S(B, 400, 'normal', 0, 1.55);
    }
  }

  private font(s: Spec, sz: number) {
    // Hindi goes to Anek, whatever the direction: neither display face has Devanagari. Bangla goes to Anek Bangla.
    const fam = s.family === 'Anek' ? '"Anek", "Anek Bangla"' : s.family === 'Anek Bangla' ? '"Anek Bangla", "Anek", "Nirmala UI"' : s.family.includes(',') ? `${s.family.replace(/, [a-z-]+(?:, [a-z-]+)?$/, '')}, "Anek", "Anek Bangla", ${/mono/i.test(s.family) ? 'monospace' : 'sans-serif'}` : `"${s.family}", "Anek", "Anek Bangla"`;
    return `${s.stretch === 'normal' ? '' : s.stretch + ' '}${s.weight} ${sz}px ${fam}`;
  }

  /** Lays text out the way DirectWrite does with uniform spacing; returns the lines, each with its width without and with trailing spaces. */
  private lay(text: string, role: Role, size: number, width: number, lines: number) {
    const s = this.spec(role); if (s.caps) text = text.toUpperCase(); text = s.family === 'Anek Bangla' ? bnDigits(text) : unmark(text); const sz = size * this.sup * (s.k ?? 1), maxW = width * this.sup; const m = this.measure;
    const icon = role === Role.Icon;
    if (!icon) { m.font = this.font(s, sz); (m as any).letterSpacing = `${s.track * sz}px`; m.fontKerning = 'normal'; } else { m.font = `${sz}px "${this.iconFace ?? 'monospace'}"`; (m as any).letterSpacing = '0px'; }
    const W = (t: string) => icon && !this.iconFace ? sz * [...t].length : m.measureText(t).width;
    const out: { t: string; w: number; ww: number }[] = [];
    for (const para of (text.length === 0 ? ' ' : text).split('\n')) {
      const whole = W(para.replace(/\s+$/, '')); if (whole <= maxW) { out.push({ t: para, w: whole, ww: /\s$/.test(para) ? W(para) : whole }); continue; }   // most lines fit as they are: no need to try them word by word
      const words = (para.match(/\S+\s*|\s+/g) ?? ['']).flatMap(w => icon ? [w] : w.split(DASH));
      let cur = '';
      const push = (t: string) => out.push({ t, w: W(t.replace(/\s+$/, '')), ww: W(t) });
      for (const wd of words) {
        if (cur.length === 0 || W((cur + wd).replace(/\s+$/, '')) <= maxW) { cur += wd; }
        else { push(cur); cur = wd; }
        // A word longer than the line is broken where it must be.
        while (W(cur.replace(/\s+$/, '')) > maxW && [...cur].length > 1) {
          const ch = [...cur]; let k = ch.length - 1; while (k > 1 && W(ch.slice(0, k).join('')) > maxW) k--;
          push(ch.slice(0, k).join('')); cur = ch.slice(k).join('');
        }
      }
      push(cur);
    }
    let shown = out;
    if (lines > 0 && out.length > lines) {
      // Trimmed at a word, with an ellipsis, like DirectWrite's word trimming.
      shown = out.slice(0, lines); const lastL = shown[lines - 1]; let t = lastL.t.replace(/\s+$/, '');
      while (t.length > 0 && W(t + '…') > maxW) { const cut = t.replace(/\s*\S+$/, ''); t = cut.length < t.length ? cut : t.slice(0, -1); }
      if (W(t + '…') > maxW || t.length === 0) t = lastL.t.replace(/\s+$/, '');
      shown[lines - 1] = { t: t + '…', w: W(t + '…'), ww: W(t + '…') };
    }
    return { s, sz, shown, total: out.length, line: s.line };
  }

  /** Lets go of words not drawn lately (old readings, closed windows). Never of all at once: setting a whole screen of words again takes several frames. */
  private Sweep() {
    for (const [t, m] of this.cache) { for (const [k, x] of m) if (x.Seen < this.e.Frame - 120) { if (x.Made) this.e.deleteTexture(x.Made); m.delete(k); this.blocks--; } if (m.size === 0) this.cache.delete(t); }
    this.room = Math.max(260, this.blocks + 130);
  }
  /** Sets text into a texture (cached). Sizes in the result are in stage pixels. */
  Set(text: string, role: Role, size: number, width = 900, lines = 0, center = false, right = false): Block {
    // Looked up by the text itself first: the same string comes back every frame and its hash is already known, so only a short
    // key of the layout numbers is built, never one that copies the whole text.
    let byText = this.cache.get(text); const key = `${getLang()}|${this.sup}|${this.Type}|${role}|${size}|${width}|${lines}|${center ? 1 : 0}${right ? 1 : 0}`;
    const hit = byText?.get(key); if (hit) { hit.Seen = this.e.Frame; return hit; }
    if (this.blocks > this.room) { this.Sweep(); byText = this.cache.get(text); }
    const L = this.lay(text, role, size, width, lines); const lh = L.sz * L.line;
    const fullW = Math.max(0, ...L.shown.map(l => l.ww));
    const Super = this.sup; const tw = center || right ? width * Super : fullW, th = L.shown.length * lh;
    const pw = Math.ceil(tw + Pad * 2 * Super), ph = Math.ceil(th + Pad * 2 * Super);
    const paint = () => {
      const cv = this.cv, dc = this.dc; cv.width = Math.max(1, pw); cv.height = Math.max(1, ph);
      dc.clearRect(0, 0, cv.width, cv.height); dc.fillStyle = '#fff'; dc.strokeStyle = '#fff'; dc.textBaseline = 'alphabetic'; dc.textAlign = 'left';
      const icon = role === Role.Icon;
      if (!icon) { dc.font = this.font(L.s, L.sz); (dc as any).letterSpacing = `${L.s.track * L.sz}px`; dc.fontKerning = 'normal'; (dc as any).textRendering = 'optimizeLegibility'; } else { dc.font = `${L.sz}px "${this.iconFace ?? 'monospace'}"`; (dc as any).letterSpacing = '0px'; }
      const base = L.sz * (L.line * .5 + .32);
      L.shown.forEach((l, i) => {
        const x = Pad * Super + (center ? (width * Super - l.w) / 2 : right ? width * Super - l.w : 0), top = Pad * Super + i * lh;
        if (icon && !this.iconFace) { let cx = x; for (const ch of l.t) { drawIcon(dc, ch, cx, top, L.sz); cx += L.sz; } }
        else dc.fillText(l.t, x, top + base);
      });
      return this.e.texture(cv, true, true);
    };
    const b: Block = { get tex() { return this.Made ??= paint(); }, Made: null, W: tw / Super, H: th / Super, TexW: pw / Super, TexH: ph / Super, Lines: L.total, Seen: this.e.Frame };
    if (!byText) { byText = new Map(); this.cache.set(text, byText); } byText.set(key, b); this.blocks++; return b;
  }

  private fits = new Map<string, number>();
  /** The size at which a reading stands whole on one line of that width: its own, or down to 70 % of it. */
  Fit(text: string, role: Role, size: number, width: number): number {
    const key = `${getLang()}|${this.sup}|${this.Type}|${role}|${size}|${Math.round(width)}|${text}`, had = this.fits.get(key); if (had) return had;
    const w = Math.max(...this.lay(text, role, size, 1e5, 0).shown.map(l => l.w)) / this.sup, to = w <= width ? size : Math.max(size * .7, Math.floor(size * width / w * 10 - .5) / 10);
    if (this.fits.size > 600) this.fits.clear(); this.fits.set(key, to); return to;
  }
  /** The lines a text breaks into, and how high one is. Nothing is drawn. */
  Lines(text: string, role: Role, size: number, width: number): { lines: string[]; high: number } { const L = this.lay(text, role, size, width, 0); return { lines: L.shown.map(l => l.t), high: L.sz * L.line / this.sup }; }

  /** Where the caret stands before the character at `at`, in the same block Set would draw. */
  Caret(text: string, at: number, role: Role, size: number, width: number): { X: number; Y: number } {
    const L = this.lay(text, role, size, width, 0); const lh = L.sz * L.line; let n = Math.max(0, Math.min(at, text.length));
    for (let i = 0; i < L.shown.length; i++) {
      const t = L.shown[i].t; if (n <= t.length && (n < t.length || i === L.shown.length - 1)) { const m = this.measure; const x = n === 0 ? 0 : m.measureText(t.slice(0, n)).width; return { X: x / this.sup, Y: i * lh / this.sup }; }
      n -= t.length;
    }
    const last = L.shown[L.shown.length - 1]; return { X: (last ? last.ww : 0) / this.sup, Y: (L.shown.length - 1) * lh / this.sup };
  }

  /** A picture cropped to fill the given shape. Faces sit high in portraits, so the crop favours the top. Loads in the background; null until ready. */
  Picture(url: string, w: number, h: number, focus = .16): WebGLTexture | null {
    const sup = this.sup, key = `${url}|${w}|${h}|${sup}`; if (this.pics.has(key)) return this.pics.get(key)!;
    this.pics.set(key, null); const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = Math.round(w * sup); c.height = Math.round(h * sup); const g = c.getContext('2d')!;
      const s = Math.max(c.width / img.width, c.height / img.height), dw = img.width * s, dh = img.height * s; g.imageSmoothingQuality = 'high';
      g.drawImage(img, (c.width - dw) / 2, (c.height - dh) * focus, dw, dh); this.pics.set(key, this.e.texture(c));
    };
    img.onerror = () => console.warn('picture', url); img.src = url; return null;
  }
}
