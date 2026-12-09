import type { IpcClient } from './ipc';

/**
 * Word / Excel / PowerPoint files Jarvis made (engine jarvis_voice/documents.py, feature B5).
 * The engine tells the chat with a `jarvis-document` message; the card opens the file, shows it in
 * its folder or checks it is still there through electron/main/ipc/docs-handlers.js. The main
 * process accepts only files inside Documents\Jarvis.
 */
/** png = a picture Jarvis made (engine jarvis_voice/images.py, feature B6), in Documents\Jarvis\Images. */
export type DocKind = 'docx' | 'xlsx' | 'pptx' | 'png';

export interface MadeFile {
  kind: DocKind;
  /** File name with extension, e.g. "Weekly report.docx". */
  name: string;
  /** Full path on this PC (inside Documents\Jarvis). */
  path: string;
  /** Bytes when it was saved. */
  size: number;
  /** made = a new file · edited = changed in place · copied = saved as a new copy. */
  action: 'made' | 'edited' | 'copied';
}

const KINDS: readonly DocKind[] = ['docx', 'xlsx', 'pptx', 'png'];
const ACTIONS: readonly MadeFile['action'][] = ['made', 'edited', 'copied'];

/** The engine's document message as a MadeFile, or null when it is not a usable one. */
export function asMadeFile(raw: unknown): MadeFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const kind = String(r.kind ?? '') as DocKind;
  const path = typeof r.path === 'string' ? r.path.trim() : '';
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : path.split(/[\\/]/).pop() || '';
  if (!KINDS.includes(kind) || !path || path.length > 1024 || !name) return null;
  if (!name.toLowerCase().endsWith(`.${kind}`)) return null;
  const size = Number(r.size);
  const action = ACTIONS.includes(r.action as MadeFile['action']) ? (r.action as MadeFile['action']) : 'made';
  return { kind, name: name.slice(0, 200), path, size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0, action };
}

/** "12 KB", "1.4 MB" (no "0 KB": a tiny file is "1 KB"). */
export function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type DocResult = { ok: true } | { ok: false; code: string };

// The channels are new: until types/ipc.ts carries them, they are called through this untyped door.
type LooseInvoke = (channel: string, args?: unknown) => Promise<unknown>;
const call = (ipc: IpcClient, channel: string, args?: unknown) => (ipc.invoke as unknown as LooseInvoke)(channel, args);

function result(raw: unknown): DocResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { ok?: unknown; code?: unknown };
  if (r.ok === true) return { ok: true };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed' };
}

export async function openDoc(ipc: IpcClient, path: string): Promise<DocResult> {
  return result(await call(ipc, 'docs:open', { path }));
}

export async function revealDoc(ipc: IpcClient, path: string): Promise<DocResult> {
  return result(await call(ipc, 'docs:reveal', { path }));
}

/** A picture's preview (a data: URL of the PNG, from the main process). */
export async function previewDoc(ipc: IpcClient, path: string): Promise<{ ok: true; dataUrl: string } | { ok: false; code: string }> {
  const raw = (await call(ipc, 'docs:preview', { path })) as { ok?: unknown; dataUrl?: unknown } | null;
  if (raw && raw.ok === true && typeof raw.dataUrl === 'string' && raw.dataUrl.startsWith('data:image/png;base64,')) return { ok: true, dataUrl: raw.dataUrl };
  const r = result(raw);
  return r.ok ? { ok: false, code: 'not_picture' } : r;
}

/** The picture itself onto the clipboard. */
export async function copyImageDoc(ipc: IpcClient, path: string): Promise<DocResult> {
  return result(await call(ipc, 'docs:copy-image', { path }));
}

/** Is the file still there? null = cannot tell (not connected, refused). */
export async function docExists(ipc: IpcClient, path: string): Promise<boolean | null> {
  const raw = (await call(ipc, 'docs:stat', { path })) as { ok?: unknown; exists?: unknown } | null;
  if (!raw || raw.ok !== true) return null;
  return raw.exists === true;
}
