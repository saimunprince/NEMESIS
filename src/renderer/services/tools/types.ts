/**
 * App tools: things the brain asks this app to do (remember something, add a note, search the web…).
 *
 *   engine ──"jarvis-tool-call" {id, name, args}──> this page (WebRTC data channel)
 *   this page ──POST /beta/tool-result {id, ok, text, image?, checked?}──> engine
 *
 * The list of tools (name, description, JSON Schema) is handed to the engine with every session
 * (`voice-beta:start` → agent.tools). Every tool here is backed by an existing main-process IPC
 * channel; none of them throws — failures come back as `{ ok: false, text }` the brain can read.
 */
import type { IpcClient } from '../ipc';
import type { FetchLike } from '../engine';

/** The JSON Schema subset these tools use (and `validate.ts` checks). */
export interface PropSchema {
  type: 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  enum?: readonly string[];
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface ObjectSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
  required?: readonly string[];
}

export interface ToolResult {
  ok: boolean;
  /** What the brain reads. */
  text: string;
  /** One picture for the brain (screenshots). */
  image?: { data: string; mimeType: string };
  /** A short line for the chat (never the full text, never secrets). */
  summary?: string;
  /** Saved memories this result handed to the brain (`recall`): the chat's "Used N memories" chip. */
  memories?: { id: number; text: string }[];
  /**
   * false = the request was taken but its effect was not seen (a link handed to the browser).
   * The engine then says a claim of done work as asked, not done (verify_done.py). Left out = as before.
   */
  checked?: boolean;
}

export interface ToolContext {
  ipc: IpcClient;
  fetchImpl: FetchLike;
  now: () => number;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: ObjectSchema;
  /** false = known, answered honestly, but not offered to the brain (needs UI this interface lacks). */
  offered?: boolean;
  /** Longer than the registry's usual wait (a question on the approval banner first). The engine waits 90 s. */
  timeoutMs?: number;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** What goes to the engine in `agent.tools`. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ObjectSchema;
}

export const ok = (text: string, summary?: string): ToolResult => ({ ok: true, text, ...(summary ? { summary } : null) });
export const fail = (text: string, summary?: string): ToolResult => ({ ok: false, text, ...(summary ? { summary } : null) });

/** A short, single-line version of any text for the chat. */
export function brief(text: string, max = 80): string {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The message a main-process answer carries, whatever its shape. */
export function messageOf(result: unknown, fallback: string): string {
  if (!result || typeof result !== 'object') return fallback;
  const r = result as Record<string, unknown>;
  for (const key of ['message', 'error', 'text', 'result']) {
    if (typeof r[key] === 'string' && (r[key] as string).trim()) return (r[key] as string).trim();
  }
  return fallback;
}
