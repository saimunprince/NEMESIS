/**
 * Your own notes folder as a second brain (electron/services/notes-folder.js, plan R19):
 * Settings > Memory. The folder is chosen only through the main-process folder picker: this page
 * never sends a path to use. Read-only folders and the write folder are names inside the notes
 * folder ("_raw", "Archive/Old"); main checks them again.
 */
import type { IpcClient } from './ipc';

/** The shared setting, in the shape the engine gets too. */
export interface NotesConfig {
  enabled: boolean;
  folder: string | null;
  readOnly: string[];
  writeFolder: string | null;
}

export interface NotesIndexState {
  files: number;
  chunks: number;
  running: boolean;
  mode: 'meaning' | 'words';
  lastRun: { at: number } | null;
}

export interface NotesStatus extends NotesConfig {
  ok: true;
  /** Why the saved folder cannot be used now ('' = it can): missing, not_folder, refused… */
  folderProblem: string;
  /** The folders at the top of the notes folder, for the read-only and write folder lists. */
  subfolders: string[];
  /** People is on: the folder is the Owner's only. */
  people: boolean;
  index: NotesIndexState | null;
}

export type NotesFail = { ok: false; code: string; message?: string };
export type NotesEvent = { type: 'changed' } | { type: 'index'; index?: string };
export type NotesPatch = { enabled?: boolean; readOnly?: string[]; writeFolder?: string | null };

export const DEFAULT_READ_ONLY = ['_raw'];
export const DEFAULT_WRITE_FOLDER = '_jarvis';

function asFail(res: unknown): NotesFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed', ...(typeof r.message === 'string' ? { message: r.message } : null) };
}

function asStatus(res: unknown): NotesStatus | NotesFail {
  if (!res || typeof res !== 'object' || (res as { ok?: unknown }).ok !== true) return asFail(res);
  const r = res as Partial<NotesStatus>;
  return {
    ok: true,
    enabled: r.enabled === true,
    folder: typeof r.folder === 'string' && r.folder ? r.folder : null,
    readOnly: Array.isArray(r.readOnly) ? r.readOnly.filter((s): s is string => typeof s === 'string') : [],
    writeFolder: typeof r.writeFolder === 'string' && r.writeFolder ? r.writeFolder : null,
    folderProblem: typeof r.folderProblem === 'string' ? r.folderProblem : '',
    subfolders: Array.isArray(r.subfolders) ? r.subfolders.filter((s): s is string => typeof s === 'string') : [],
    people: r.people === true,
    index: r.index && typeof r.index === 'object' ? r.index : null,
  };
}

export const notesStatus = async (ipc: IpcClient) => asStatus(await ipc.invoke('notes:status'));
export const setNotes = async (ipc: IpcClient, patch: NotesPatch) => asStatus(await ipc.invoke('notes:set', patch));
export const pickNotesFolder = async (ipc: IpcClient) => asStatus(await ipc.invoke('notes:pick-folder'));
export const removeNotes = async (ipc: IpcClient) => asStatus(await ipc.invoke('notes:remove'));

export function onNotesEvent(ipc: IpcClient, cb: (e: NotesEvent) => void): () => void {
  return ipc.on('notes:event', (e) => {
    if (e && (e.type === 'changed' || e.type === 'index')) cb(e);
  });
}
