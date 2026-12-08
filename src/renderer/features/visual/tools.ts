import type { IpcClient } from '../../services/ipc';
import { extractHtml, guardHtml } from '../../services/visual/html';

/**
 * The Visual Hub's tools for a drawn page: zoom steps, where the view may be moved to, saving the
 * page as a picture (the main process takes the picture and writes it to Downloads), and the
 * page's headed sections for "explain this section".
 */

// ── zoom ───────────────────────────────────────────────────────────────────

/** The zoom steps, as in a browser. 1 = 100%. */
export const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
export const ZOOM_MIN = ZOOM_STEPS[0];
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/** One step in (+1) or out (-1) from the step nearest to `zoom`; stays inside the list. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  let nearest = 0;
  ZOOM_STEPS.forEach((step, i) => {
    if (Math.abs(step - zoom) < Math.abs(ZOOM_STEPS[nearest] - zoom)) nearest = i;
  });
  return ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, nearest + dir))];
}

export const zoomPercent = (zoom: number) => `${Math.round(zoom * 100)}%`;

export interface Pan {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}

/** Above 100% the page is larger than its box: it may be moved until an edge meets the box's edge. */
export function clampPan(pan: Pan, zoom: number, view: Size): Pan {
  if (zoom <= 1) return { x: 0, y: 0 };
  const minX = -(zoom - 1) * view.width;
  const minY = -(zoom - 1) * view.height;
  // `|| 0` turns -0 into 0.
  return { x: Math.min(0, Math.max(minX, pan.x)) || 0, y: Math.min(0, Math.max(minY, pan.y)) || 0 };
}

/** Where the view sits after a zoom change: the point in the middle of the box stays in the middle. */
export function panForZoom(pan: Pan, from: number, to: number, view: Size): Pan {
  if (to <= 1) return { x: 0, y: 0 };
  const base = from > 1 ? from : 1;
  const cx = view.width / 2;
  const cy = view.height / 2;
  const ratio = to / base;
  return clampPan({ x: cx - (cx - (from > 1 ? pan.x : 0)) * ratio, y: cy - (cy - (from > 1 ? pan.y : 0)) * ratio }, to, view);
}

/**
 * The frame's box for a zoom. Below 100% the page is laid out wider and shrunk, so more of it
 * fits; above 100% it is magnified and moved by `pan`.
 */
export function frameStyle(zoom: number, pan: Pan): { width: string; height: string; transform?: string; transformOrigin?: string } {
  if (zoom === 1) return { width: '100%', height: '100%' };
  if (zoom < 1) return { width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: '0 0' };
  return { width: '100%', height: '100%', transform: `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px) scale(${zoom})`, transformOrigin: '0 0' };
}

// ── saving as a picture ────────────────────────────────────────────────────

/** What a save came to: the file the main process wrote, or its own reason for not writing one. */
export type SaveResult = { ok: true; path: string } | { ok: false; why: string };

interface CaptureAnswer {
  success?: boolean;
  path?: string;
  error?: string;
  ok?: boolean;
  code?: string;
  message?: string;
}
/** The two capture channels are not in types/ipc.ts yet (request to its keeper is in the report). */
type CaptureIpc = { invoke(channel: 'visual-hub-capture' | 'visual-hub-capture-page', payload: unknown): Promise<CaptureAnswer | null | undefined> };
const capture = (ipc: IpcClient) => ipc as unknown as CaptureIpc;

function saveResult(answer: CaptureAnswer | null | undefined): SaveResult {
  if (answer && answer.success === true && typeof answer.path === 'string' && answer.path) return { ok: true, path: answer.path };
  const why = (answer && (answer.error || answer.message || answer.code)) || '';
  return { ok: false, why: String(why).slice(0, 200) };
}

/** The part of the page on screen (`rect` in CSS px of the window) → a PNG in Downloads. */
export async function saveVisible(ipc: IpcClient, rect: { left: number; top: number; width: number; height: number }): Promise<SaveResult> {
  if (!(rect.width > 0 && rect.height > 0)) return { ok: false, why: 'invalid_area' };
  return saveResult(await capture(ipc).invoke('visual-hub-capture', { x: rect.left, y: rect.top, width: rect.width, height: rect.height }));
}

/**
 * The whole page, top to bottom → a PNG in Downloads. The main process lays the page out again in
 * a hidden, network-less window (services/visual-page-capture.js), at the width it has here. The
 * page goes with the same strict policy the frame gives it.
 */
export async function saveFullPage(ipc: IpcClient, raw: string, title: string, view: Size): Promise<SaveResult> {
  const html = guardHtml(extractHtml(raw));
  if (!html) return { ok: false, why: 'empty_page' };
  return saveResult(await capture(ipc).invoke('visual-hub-capture-page', { html, width: Math.round(view.width) || undefined, height: Math.round(view.height) || undefined, title: title.slice(0, 200) }));
}

// ── sections ───────────────────────────────────────────────────────────────

export interface PageSection {
  level: number;
  heading: string;
  /** The section's own words, up to the next heading of the same or a higher level. */
  text: string;
}

export const MAX_SECTIONS = 40;
const MAX_HEADING = 120;
const MAX_SECTION_TEXT = 700;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The headed sections of a drawn page. The page is only parsed here (DOMParser never runs its
 * script or loads anything); the words come from the page the brain wrote, nothing is added.
 */
export function pageSections(raw: string): PageSection[] {
  const html = extractHtml(raw);
  if (!html || typeof DOMParser === 'undefined') return [];
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return [];
  }
  const body = doc.body;
  if (!body) return [];
  body.querySelectorAll('script,style,template,noscript,svg').forEach((n) => n.remove());

  // The page in reading order: each heading, and the text between headings.
  type Part = { level: number; heading: string } | { text: string };
  const parts: Part[] = [];
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        const text = squash(child.textContent ?? '');
        if (text) parts.push({ text });
      } else if (child.nodeType === 1) {
        const m = /^H([1-4])$/.exec((child as Element).tagName);
        if (m) {
          const heading = squash(child.textContent ?? '').slice(0, MAX_HEADING);
          if (heading) parts.push({ level: Number(m[1]), heading });
        } else walk(child);
      }
    });
  };
  walk(body);

  const out: PageSection[] = [];
  parts.forEach((part, i) => {
    if (!('heading' in part) || out.length >= MAX_SECTIONS) return;
    let text = '';
    for (let j = i + 1; j < parts.length && text.length < MAX_SECTION_TEXT; j += 1) {
      const next = parts[j];
      if ('heading' in next) {
        if (next.level <= part.level) break;
        text += `${text ? ' ' : ''}${next.heading}.`;
      } else text += `${text ? ' ' : ''}${next.text}`;
    }
    out.push({ level: part.level, heading: part.heading, text: text.slice(0, MAX_SECTION_TEXT) });
  });
  return out;
}

/**
 * What the brain is told when the user asks for a section to be explained. It goes as a cue, not
 * as a message from the user: nothing appears in the conversation as something they typed.
 */
export function explainCue(pageTitle: string, section: PageSection): string {
  return [
    `[VISUAL HUB] The user picked the section ${JSON.stringify(section.heading)} of the visual ${JSON.stringify(pageTitle)} that is on screen right now.`,
    section.text ? `Section text: ${JSON.stringify(section.text)}.` : '',
    'Explain this section to them now in a few spoken sentences, in their language. Do not call any tool.',
  ]
    .filter(Boolean)
    .join(' ');
}
