/**
 * Files attached to a typed message.
 *
 * The engine takes them as a block of paths at the end of the message, which the brain opens with
 * its Read tool (jarvis-voice/jarvis_voice/gemini_relay.py reads the same block). Pictures are
 * copied into the app's own attachments folder first (voice-beta:stage-files), because a Gemini
 * brain is given only pictures from there; other files are named by their own path.
 */
import type { IpcClient } from './ipc';

export const MAX_ATTACHMENTS = 5;

export interface Attachment {
  name: string;
  /** Where the brain can open it. */
  path: string;
}

const HEAD = '[Attached from the chat box — open with your Read tool:';
const BLOCK = /\n*\[Attached from the chat box[^\n]*open with your Read tool:\n((?:- [^\n]+\n?)+)\]\s*$/;

/** The message as the engine gets it. */
export function withAttachments(text: string, files: readonly Attachment[]): string {
  const clean = text.trim();
  if (!files.length) return clean;
  return `${clean}${clean ? '\n\n' : ''}${HEAD}\n${files.map((f) => `- ${f.path}`).join('\n')}]`;
}

/** A sent message split back into its words and the names of its files (for showing it). */
export function splitAttachments(text: string): { text: string; names: string[] } {
  const m = BLOCK.exec(text);
  if (!m) return { text, names: [] };
  const names = m[1]
    .split('\n')
    .map((line) => line.replace(/^- /, '').trim())
    .filter(Boolean)
    .map((p) => p.split(/[\\/]/).pop() || p);
  return { text: text.slice(0, m.index).trimEnd(), names };
}

const isPicture = (mime: string) => /^image\/(jpeg|png|webp|gif)$/i.test(mime);

type Result = { ok: true; files: Attachment[] } | { ok: false; code: string };

/** Copy pictures into the app's attachments folder; answers where each one now is. */
export async function stagePictures(ipc: IpcClient, pictures: { name: string; data: string; mimeType: string }[]): Promise<Result> {
  if (!pictures.length) return { ok: true, files: [] };
  const res = await ipc.invoke('voice-beta:stage-files', { files: pictures });
  if (res && res.ok === true && Array.isArray(res.paths) && res.paths.length === pictures.length) {
    return { ok: true, files: res.paths.map((path, i) => ({ name: pictures[i].name, path })) };
  }
  return { ok: false, code: (res && 'code' in res && typeof res.code === 'string' && res.code) || 'stage_failed' };
}

/** The system's file chooser. Pictures are staged; other files keep their own path. */
export async function pickAttachments(ipc: IpcClient, room: number): Promise<Result> {
  const picked = await ipc.invoke('pick-and-read-files', { anyType: false });
  if (!Array.isArray(picked)) return { ok: false, code: 'pick_failed' };
  const chosen = picked.filter((f) => f && typeof f.path === 'string' && typeof f.name === 'string').slice(0, Math.max(0, room));
  const pictures = chosen.filter((f) => isPicture(String(f.mimeType)));
  const staged = await stagePictures(ipc, pictures.map((f) => ({ name: f.name, data: f.data, mimeType: f.mimeType })));
  if (!staged.ok) return staged;
  let next = 0;
  return { ok: true, files: chosen.map((f) => (isPicture(String(f.mimeType)) ? staged.files[next++] : { name: f.name, path: f.path })) };
}

/** Pictures pasted into the box (they exist on no disk yet). */
export async function pastedPictures(ipc: IpcClient, items: readonly File[]): Promise<Result> {
  const pictures = await Promise.all(
    items.map(
      (file) =>
        new Promise<{ name: string; data: string; mimeType: string }>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve({ name: file.name || 'pasted.png', data: String(reader.result || ''), mimeType: file.type });
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        }),
    ),
  ).catch(() => null);
  if (!pictures) return { ok: false, code: 'unreadable' };
  return stagePictures(ipc, pictures);
}
