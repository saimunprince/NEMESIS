/**
 * Pure helpers behind the Settings view (no I/O, unit-tested in settings.test.tsx):
 * key masking, which IPC call saves which key, the AI brain rules, and error wording.
 */
import type { BrainHealth, ConfigPatch, KeyName, KeyState, VoiceConfig } from '../../types/ipc';
import { t, type MessageKey } from '../../i18n';
import { providerRows } from '../status/logic';

/** t() for strings that are not in the typed tables yet (the one place the key is cast). */
export const tx = (key: string, vars?: Record<string, string | number>): string => t(key as MessageKey, vars);

// ── keys ────────────────────────────────────────────────────────────────────

export interface KeySlot {
  name: KeyName;
  label: string;
  hint: string;
  /** The provider's own public "create a key" page. */
  url?: string;
  /** True when the provider gives keys for free ("Get a free key"). */
  free?: boolean;
  /** How this provider's keys usually begin: only used for a gentle hint, never to refuse a key. */
  starts?: readonly string[];
  /** The provider a TYPED key is checked as (the spare Gemini key is a Gemini key). Default: `name`. */
  checkAs?: string;
}

export const KEY_SLOTS: readonly KeySlot[] = [
  { name: 'gemini', label: 'Gemini', get hint() { return t('settings.keys.gemini.hint'); }, url: 'https://aistudio.google.com/apikey', free: true, starts: ['AIza', 'AQ.'] },
  // A second key of the user's own: the live voice moves to it when the main key hits its limit
  // (engine live_keys.py). Saved in the voice settings (voice-beta:save-config keys.geminiBackup).
  {
    name: 'geminiBackup',
    get label() { return t('settings.keys.geminiBackup.label'); },
    get hint() { return t('settings.keys.geminiBackup.hint'); },
    url: 'https://aistudio.google.com/apikey',
    free: true,
    starts: ['AIza', 'AQ.'],
    checkAs: 'gemini',
  },
  { name: 'anthropic', label: 'Anthropic (Claude)', get hint() { return t('settings.keys.anthropic.hint'); }, url: 'https://console.anthropic.com/settings/keys', starts: ['sk-ant-'] },
  { name: 'openrouter', label: 'OpenRouter', get hint() { return t('settings.keys.openrouter.hint'); }, url: 'https://openrouter.ai/keys', starts: ['sk-or-'] },
  { name: 'groq', label: 'Groq', get hint() { return t('settings.keys.groq.hint'); }, url: 'https://console.groq.com/keys', free: true, starts: ['gsk_'] },
];

/** "Gemini keys usually start with AIza": shown while a typed key does not look like this provider's. */
export function formatHint(slot: KeySlot, raw: string): string {
  const key = String(raw ?? '').trim();
  if (!key || !slot.starts?.length || slot.starts.some((start) => key.startsWith(start))) return '';
  return tx('keys.format', { name: slot.label, start: slot.starts[0] });
}

/**
 * What the screen may show about a saved key: "not set", or "saved" with at most its last
 * 4 characters. The full key never reaches this page (E-10); this also never shows more than 4
 * characters of whatever hint it is given.
 */
export function maskHint(state: KeyState | undefined): string {
  if (!state || state.set !== true) return t('settings.keys.notSet');
  const tail = String(state.hint ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(-4);
  return tail ? t('settings.keys.savedTail', { tail }) : t('settings.keys.saved');
}

/** A key as typed: trimmed, one word, a sensible length. */
export function checkKey(raw: string): { ok: true; key: string } | { ok: false; error: string } {
  const key = String(raw ?? '').trim();
  if (!key) return { ok: false, error: t('settings.keys.paste') };
  if (/\s/.test(key)) return { ok: false, error: t('settings.keys.spaces') };
  if (key.length < 10) return { ok: false, error: t('settings.keys.short') };
  if (key.length > 400) return { ok: false, error: t('settings.keys.long') };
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
  get ollama() {
    return t('settings.brain.ollamaName');
  },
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
export function brainPatch(input: { main: string; url: string; model: string; ladder: string[]; picked?: Record<string, string> }): { patch: ConfigPatch } | { error: string } {
  const url = cleanServerUrl(input.url);
  const usesOllama = input.main === 'ollama' || input.ladder.includes('ollama');
  if (url === null) return { error: t('settings.brain.badUrl') };
  if (usesOllama && !url) return { error: t('settings.err.ollama_url_missing') };
  if (usesOllama && !MODEL_NAME.test(input.model)) return { error: t('settings.brain.pickModel') };
  const patch: ConfigPatch = { mode: 'custom', provider: input.main, fallback: cleanLadder(input.ladder, input.main) };
  // An empty address is a real choice (it clears the saved one) when Ollama is not in use.
  patch.ollamaUrl = url;
  if (usesOllama) patch.models = { ollama: input.model };
  // A model the user picked for a key-based brain (only the ones changed on this screen).
  for (const [name, model] of Object.entries(input.picked ?? {})) {
    if (name === 'ollama' || !BRAIN_NAMES[name]) continue;
    if (!MODEL_NAME.test(model)) return { error: tx('brain.model.bad') };
    patch.models = { ...patch.models, [name]: model };
  }
  return { patch };
}

/**
 * One line about one brain from the engine's health report: state, average answer time, failures.
 * Says so when that brain has not answered yet in this session (the report only lists brains that did).
 */
export function brainHealthLine(health: BrainHealth | null | undefined, name: string): string {
  const row = name ? providerRows(health).find((r) => r.name === name) : undefined;
  if (!row) return t('brain.healthNone' as MessageKey);
  const parts = [t('brain.health' as MessageKey, { state: row.label })];
  if (row.latency !== '—') parts.push(t('status.avg', { time: row.latency }));
  if (row.fail) parts.push(t('status.failed', { n: row.fail }), row.calls === 1 ? t('status.oneCall') : t('status.calls', { n: row.calls }));
  return parts.join(' · ');
}

// ── push-to-talk shortcut ───────────────────────────────────────────────────

export interface PttChoice {
  id: 'below-esc' | 'ctrl-space' | 'ctrl-below-esc' | 'insert';
  /** KeyboardEvent.code and modifiers, as ptt:set-prefs takes them (the main process validates). */
  code: string;
  mods: string[];
  name: string;
  hint: string;
}

/** The four shortcuts on offer. */
export const PTT_CHOICES: readonly PttChoice[] = [
  { id: 'below-esc', code: 'Backquote', mods: [], get name() { return tx('ptt.key.belowEsc'); }, get hint() { return tx('ptt.key.belowEscHint'); } },
  { id: 'ctrl-space', code: 'Space', mods: ['ctrl'], get name() { return tx('ptt.key.ctrlSpace'); }, get hint() { return tx('ptt.key.ctrlSpaceHint'); } },
  { id: 'ctrl-below-esc', code: 'Backquote', mods: ['ctrl'], get name() { return tx('ptt.key.ctrlBelowEsc'); }, get hint() { return tx('ptt.key.ctrlBelowEscHint'); } },
  { id: 'insert', code: 'Insert', mods: [], get name() { return tx('ptt.key.insert'); }, get hint() { return tx('ptt.key.insertHint'); } },
];

/** Which of the four the current shortcut is ('' = another one, or not reported). */
export function pttChoiceId(shortcut: { code?: unknown; mods?: unknown } | null | undefined): PttChoice['id'] | '' {
  const code = typeof shortcut?.code === 'string' ? shortcut.code : '';
  if (!code) return '';
  const mods = (Array.isArray(shortcut?.mods) ? shortcut.mods : []).map((m) => String(m).toLowerCase()).sort().join('+');
  return PTT_CHOICES.find((c) => c.code === code && c.mods.slice().sort().join('+') === mods)?.id ?? '';
}

/** Why the shortcut is not working (ptt state `status.error`), or '' when nothing is reported. */
export function pttProblem(status: { state?: unknown; error?: unknown } | null | undefined): string {
  if (!status || status.state !== 'error') return '';
  const code = typeof status.error === 'string' ? status.error : '';
  return ['taken', 'register', 'letter', 'helper'].includes(code) ? tx(`ptt.err.${code}`) : tx('ptt.err.other');
}

// ── wording ─────────────────────────────────────────────────────────────────

const ERRORS: Record<string, string> = {
  get ollama_bad_url() {
    return t('settings.err.ollama_bad_url');
  },
  get ollama_url_missing() {
    return t('settings.err.ollama_url_missing');
  },
  get ollama_timeout() {
    return t('settings.err.ollama_timeout');
  },
  get ollama_unreachable() {
    return t('settings.err.ollama_unreachable');
  },
  get ollama_not_ollama() {
    return t('settings.err.ollama_not_ollama');
  },
  get ollama_http() {
    return t('settings.err.ollama_http');
  },
  get bad_ollama_url() {
    return t('settings.err.bad_ollama_url');
  },
  get bad_fallback() {
    return t('settings.err.bad_fallback');
  },
  get bad_provider() {
    return t('settings.err.bad_provider');
  },
  get bad_model() {
    return t('settings.err.bad_model');
  },
  get bad_speech() {
    return t('settings.err.bad_speech');
  },
  get bad_offline_ears() {
    return t('settings.err.bad_offline_ears');
  },
  get bad_voice() {
    return t('settings.err.bad_voice');
  },
  get no_access() {
    return t('settings.err.no_access');
  },
  get save_failed() {
    return t('settings.err.save_failed');
  },
  get no_bridge() {
    return t('settings.err.no_bridge');
  },
  get not_allowed() {
    return t('settings.err.not_allowed');
  },
  get unsupported() {
    return t('settings.err.unsupported');
  },
  get system() {
    return t('settings.err.system');
  },
  // ptt:set-prefs refusing a shortcut (electron/services/push-to-talk-keys.js).
  get bad_key() {
    return tx('ptt.err.bad_key');
  },
  get needs_modifier() {
    return tx('ptt.err.bad_key');
  },
  get needs_two() {
    return tx('ptt.err.bad_key');
  },
  get blocked() {
    return tx('ptt.err.blocked');
  },
  // The key store refusing or failing a save (electron/services/key-store.js, remediation S01 / S02).
  get secure_storage_unprotected() {
    return t('settings.err.secure_storage_unprotected');
  },
  get secure_storage_unavailable() {
    return t('settings.err.secure_storage_unavailable');
  },
  get key_file_unreadable() {
    return t('settings.err.key_file_unreadable');
  },
  get encrypt_failed() {
    return t('settings.err.key_write_failed');
  },
  get write_failed() {
    return t('settings.err.key_write_failed');
  },
};

/**
 * People's rules refused a channel (electron/services/identity/ipc-gate.js): its words, or ''.
 * `not_allowed` is also what the preload answers for a channel it blocks: that one is a plain
 * failure, not a rule (savedKey.tsx reads it the same way).
 */
export function peopleRefusal(result: unknown): string {
  const r = (result && typeof result === 'object' ? result : {}) as { code?: string; message?: string; error?: string };
  const text = String(r.message || r.error || '');
  if (r.code === 'prove_first') return t('settings.err.people_prove_first');
  if (r.code === 'store_fault') return t('settings.err.people_store_fault');
  if (r.code === 'confirm_needed') return t('settings.err.people_confirm_needed');
  if (r.code === 'not_allowed' && !/allowlist|No handler/i.test(text)) return t('settings.err.people_not_allowed');
  return '';
}

export function errorText(result: unknown): string {
  const r = (result && typeof result === 'object' ? result : {}) as { code?: string; message?: string; error?: string; sessionOnly?: boolean };
  // No keyring: the key was not written, but it works until Jarvis closes (key-store.js sessionOnly).
  if (r.code === 'secure_storage_unprotected' && r.sessionOnly === true) return t('settings.err.key_session_only');
  if (r.code && ERRORS[r.code]) return ERRORS[r.code];
  const people = peopleRefusal(result);
  if (people) return people;
  const text = r.message || r.error;
  return text ? String(text).slice(0, 200) : t('settings.wrong');
}

/**
 * The wake word was switched on and saved, but main could not start the listener (main.js `wake.paused`):
 * the line shown beside the switch. Empty when it is listening or off.
 */
export function wakePausedText(paused: unknown): string {
  if (paused !== 'no_pack' && paused !== 'local_only' && paused !== 'runtime') return '';
  return t('wake.savedPaused', { reason: t(`doctor.reason.${paused}` as MessageKey) });
}

/** Engine settings are read when a conversation starts: say so. */
export function savedNote(conversationLive: boolean): string {
  return conversationLive
    ? t('settings.savedLive')
    : t('settings.savedNext');
}
