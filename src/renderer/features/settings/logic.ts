/**
 * Pure helpers behind the Settings view (no I/O, unit-tested in settings.test.tsx):
 * key masking, which IPC call saves which key, the AI brain rules, and error wording.
 */
import type { ConfigPatch, KeyName, KeyState, VoiceConfig } from '../../types/ipc';

// ── keys ────────────────────────────────────────────────────────────────────

export interface KeySlot {
  name: KeyName;
  label: string;
  hint: string;
}

export const KEY_SLOTS: readonly KeySlot[] = [
  { name: 'gemini', label: 'Gemini', hint: 'Ears, voice and the Gemini brain. A free key works.' },
  { name: 'geminiBackup', label: 'Gemini (backup)', hint: 'Used when the main Gemini key hits its limit.' },
  { name: 'anthropic', label: 'Anthropic (Claude)', hint: 'The Claude brain on your own key.' },
  { name: 'openrouter', label: 'OpenRouter', hint: 'Claude models through OpenRouter.' },
  { name: 'groq', label: 'Groq', hint: 'Optional.' },
];

/**
 * What the screen may show about a saved key: "not set", or "saved" with at most its last
 * 4 characters. The full key never reaches this page (E-10); this also never shows more than 4
 * characters of whatever hint it is given.
 */
export function maskHint(state: KeyState | undefined): string {
  if (!state || state.set !== true) return 'Not set';
  const tail = String(state.hint ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(-4);
  return tail ? `Saved · ends in ${tail}` : 'Saved';
}

/** A key as typed: trimmed, one word, a sensible length. */
export function checkKey(raw: string): { ok: true; key: string } | { ok: false; error: string } {
  const key = String(raw ?? '').trim();
  if (!key) return { ok: false, error: 'Paste the key first.' };
  if (/\s/.test(key)) return { ok: false, error: 'A key has no spaces in it.' };
  if (key.length < 10) return { ok: false, error: 'That is too short to be a key.' };
  if (key.length > 400) return { ok: false, error: 'That is too long to be a key.' };
  return { ok: true, key };
}

export type KeyCall =
  | { channel: 'save-gemini-token' | 'save-openrouter-token'; arg: string }
  | { channel: 'voice-beta:save-config'; arg: ConfigPatch };

/**
 * The IPC calls that save (or, with '', remove) one key. Gemini and OpenRouter live in the app's
 * key store (which wins over the voice settings); removing one also clears an older copy in the
 * voice settings, or the screen would still say "saved".
 */
export function keyCalls(name: KeyName, value: string): KeyCall[] {
  if (name === 'gemini' || name === 'openrouter') {
    const channel = name === 'gemini' ? 'save-gemini-token' : 'save-openrouter-token';
    return value ? [{ channel, arg: value }] : [{ channel, arg: '' }, { channel: 'voice-beta:save-config', arg: { keys: { [name]: '' } } }];
  }
  return [{ channel: 'voice-beta:save-config', arg: { keys: { [name]: value } } }];
}

// ── AI brain ────────────────────────────────────────────────────────────────

export const BRAIN_NAMES: Record<string, string> = {
  anthropic: 'Claude',
  gemini: 'Gemini',
  openrouter: 'OpenRouter (Claude)',
  groq: 'Groq',
  ollama: 'Ollama (own server)',
};
export const MAX_LADDER = 3;
export const MODEL_NAME = /^[A-Za-z0-9._:/@-]{1,120}$/;

export const brainLabel = (name: string) => BRAIN_NAMES[name] || name;

/** The same rules as the main process: '' = empty, null = not a plain server address. */
export function cleanServerUrl(value: string): string | null {
  const text = String(value ?? '').trim().slice(0, 300).replace(/\/+$/, '');
  if (!text) return '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || text.includes('@')) return null;
  if (url.search || url.hash || !url.hostname) return null;
  const pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

/** Can this brain run with what is saved? Key brains need their key; Ollama its address. */
export function brainReady(config: VoiceConfig, name: string, ollamaUrl: string): boolean {
  if (name === 'ollama') return Boolean(ollamaUrl);
  const key = config.keys?.[name as KeyName];
  if (!key || key.set !== true) return false;
  if (name === 'openrouter') return /^anthropic\//i.test(String(config.models?.openrouter || ''));
  return true;
}

/** Main brain choices: providers with a key, plus Ollama; the saved one always stays listed. */
export function mainChoices(config: VoiceConfig, ollamaUrl: string): string[] {
  const available = (config.availableProviders ?? []).filter((n) => n !== 'ollama');
  const out = available.filter((n) => brainReady(config, n, ollamaUrl));
  out.push('ollama');
  if (config.provider && !out.includes(config.provider)) out.unshift(config.provider);
  return out;
}

/** Spare brains that can still be added to the ladder. */
export function spareChoices(config: VoiceConfig, main: string, ladder: string[], ollamaUrl: string): string[] {
  const available = (config.availableProviders ?? []).filter((n) => n !== 'ollama');
  return [...available, 'ollama'].filter((n) => n !== main && !ladder.includes(n) && brainReady(config, n, ollamaUrl));
}

export function cleanLadder(list: string[], main: string): string[] {
  const out: string[] = [];
  for (const item of list) {
    const name = String(item || '').toLowerCase();
    if (!BRAIN_NAMES[name] || name === main || out.includes(name)) continue;
    out.push(name);
  }
  return out.slice(0, MAX_LADDER);
}

export function moveItem<T>(list: T[], index: number, delta: number): T[] {
  const out = list.slice();
  const to = index + delta;
  if (index < 0 || index >= out.length || to < 0 || to >= out.length) return out;
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

/** The save-config patch for the AI brain, or the reason it cannot be saved yet. */
export function brainPatch(input: { main: string; url: string; model: string; ladder: string[] }): { patch: ConfigPatch } | { error: string } {
  const url = cleanServerUrl(input.url);
  const usesOllama = input.main === 'ollama' || input.ladder.includes('ollama');
  if (url === null) return { error: 'That is not a plain server address (like http://192.168.1.20:11434).' };
  if (usesOllama && !url) return { error: 'Enter the Ollama server address first.' };
  if (usesOllama && !MODEL_NAME.test(input.model)) return { error: 'Pick an Ollama model (press Check).' };
  const patch: ConfigPatch = { mode: 'custom', provider: input.main, fallback: cleanLadder(input.ladder, input.main) };
  if (url) patch.ollamaUrl = url;
  if (usesOllama) patch.models = { ollama: input.model };
  return { patch };
}

// ── wording ─────────────────────────────────────────────────────────────────

const ERRORS: Record<string, string> = {
  ollama_bad_url: 'That is not a plain server address.',
  ollama_url_missing: 'Enter the Ollama server address first.',
  ollama_timeout: 'No answer within 3 seconds. Is the server on and reachable from this PC?',
  ollama_unreachable: 'Could not reach that address.',
  ollama_not_ollama: 'That address did not answer like an Ollama server.',
  ollama_http: 'The server refused the request.',
  bad_ollama_url: 'That is not a plain server address.',
  bad_fallback: 'One of the spare brains cannot be used.',
  bad_provider: 'That brain cannot be chosen.',
  bad_model: 'That model name is not valid.',
  bad_speech: 'That speech mode is not known.',
  bad_offline_ears: 'That listening model is not known.',
  bad_voice: 'That voice is not known.',
  no_access: 'Jarvis is locked on this PC.',
  save_failed: 'Could not save the settings file.',
  no_bridge: 'This page is not running inside the Jarvis app.',
  not_allowed: 'This setting cannot be changed from here.',
  unsupported: 'Not supported on this system.',
  system: 'Windows did not accept the change.',
};

export function errorText(result: unknown): string {
  const r = (result && typeof result === 'object' ? result : {}) as { code?: string; message?: string; error?: string };
  if (r.code && ERRORS[r.code]) return ERRORS[r.code];
  const text = r.message || r.error;
  return text ? String(text).slice(0, 200) : 'Something went wrong. Try again.';
}

/** Engine settings are read when a conversation starts: say so. */
export function savedNote(conversationLive: boolean): string {
  return conversationLive
    ? 'Saved. The conversation that is open now keeps the old setting; it applies from the next conversation.'
    : 'Saved. It applies from the next conversation.';
}
