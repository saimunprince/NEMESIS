import { language, t, type MessageKey } from '../../i18n';
import type { BrainHealth, EmergencyStopStatus, SecurityEntry } from '../../types/ipc';

/** Pure helpers for the Jarvis status page: brain health, usage, background processes, the security log. */

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'dim';

const clip = (v: unknown, max = 240): string => {
  let s = '';
  if (typeof v === 'string') s = v;
  else if (typeof v === 'number' || typeof v === 'boolean') s = String(v);
  else if (v && typeof v === 'object') {
    try {
      s = JSON.stringify(v) ?? '';
    } catch {
      s = '';
    }
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
export { clip };

/** ms, seconds (the engine's clock) or an ISO date → ms; null when it is none of those. */
export function toMs(v: unknown): number | null {
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v)) {
    const at = Date.parse(v);
    return Number.isFinite(at) ? at : null;
  }
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0) return null;
  return n < 1e11 ? n * 1000 : n;
}

export function ago(v: unknown, now = Date.now()): string {
  const at = toMs(v);
  if (at === null) return '';
  const secs = Math.max(0, Math.round((now - at) / 1000));
  if (secs < 45) return t('status.justNow');
  if (secs < 3600) return t('status.minAgo', { n: Math.max(1, Math.round(secs / 60)) });
  if (secs < 86400) return t('status.hoursAgo', { n: Math.round(secs / 3600) });
  return t('status.daysAgo', { n: Math.round(secs / 86400) });
}

export function clock(v: unknown): string {
  const at = toMs(v);
  if (at === null) return '';
  const d = new Date(at);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function count(n: unknown): string {
  const v = Number(n);
  if (n === null || n === undefined || !Number.isFinite(v)) return '—';
  return Math.round(v).toLocaleString(language() === 'bn' ? 'bn-BD' : 'en-US');
}

export function duration(n: unknown): string {
  const v = Number(n);
  if (n === null || n === undefined || !Number.isFinite(v)) return '—';
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}

export function money(n: unknown): string {
  const v = Number(n);
  if (n === null || n === undefined || !Number.isFinite(v)) return t('status.costUnknown');
  return `$${v.toFixed(v < 1 ? 4 : 2)}`;
}

const PROVIDER_STATES: Record<string, { key: MessageKey; tone: Tone }> = {
  closed: { key: 'status.provider.ok', tone: 'good' },
  open: { key: 'status.provider.resting', tone: 'warn' },
  half_open: { key: 'status.provider.trying', tone: 'info' },
};

const PROVIDER_ERRORS: Record<string, MessageKey> = {
  rate_limit: 'status.err.rateLimit',
  unreachable: 'status.err.unreachable',
  auth: 'status.err.auth',
  other: 'status.err.other',
};

export interface ProviderRow {
  name: string;
  label: string;
  tone: Tone;
  latency: string;
  calls: number;
  fail: number;
  error: string;
  retryIn: number;
  last: unknown;
}

/** `{ providers: { name: {...} } }` → rows sorted by name. */
export function providerRows(health: BrainHealth | null | undefined): ProviderRow[] {
  const map = health && typeof health === 'object' && health.providers && typeof health.providers === 'object' ? health.providers : {};
  return Object.keys(map)
    .sort()
    .map((name) => {
      const p = map[name] && typeof map[name] === 'object' ? map[name] : {};
      const known = p.state ? PROVIDER_STATES[p.state] : undefined;
      const err = p.last_error ? PROVIDER_ERRORS[p.last_error] : undefined;
      return {
        name: clip(name, 40),
        label: known ? t(known.key) : p.state ? clip(p.state, 20) : t('status.unknownState'),
        tone: known ? known.tone : 'dim',
        latency: duration(p.avg_latency_ms ?? p.latency_ms),
        calls: Number(p.calls) || 0,
        fail: Number(p.fail) || 0,
        error: err ? t(err) : p.last_error ? clip(p.last_error, 40) : '',
        retryIn: p.state === 'open' && Number(p.retry_in) > 0 ? Math.round(Number(p.retry_in)) : 0,
        last: p.last_ts ?? null,
      };
    });
}

const SIDECARS: Record<string, MessageKey> = { 'voice-engine': 'status.sidecar.voice', computer: 'status.sidecar.computer', 'computer-agent': 'status.sidecar.computer', 'jarvis-computer': 'status.sidecar.computer' };
const SIDECAR_STATES: Record<string, { key: MessageKey; tone: Tone }> = {
  running: { key: 'status.proc.running', tone: 'good' },
  starting: { key: 'status.proc.starting', tone: 'warn' },
  stopped: { key: 'status.proc.stopped', tone: 'dim' },
  restarting: { key: 'status.proc.restarting', tone: 'warn' },
  backoff: { key: 'status.proc.restarting', tone: 'warn' },
  failed: { key: 'status.proc.failed', tone: 'bad' },
  idle: { key: 'status.proc.idle', tone: 'dim' },
};

export function sidecarName(name: unknown): string {
  const key = typeof name === 'string' ? SIDECARS[name] : undefined;
  return key ? t(key) : clip(name || t('status.process'), 40);
}

export function sidecarState(state: unknown): { label: string; tone: Tone } {
  const s = typeof state === 'string' ? SIDECAR_STATES[state] : undefined;
  return s ? { label: t(s.key), tone: s.tone } : { label: clip(state || t('status.unknownState'), 20), tone: 'warn' };
}

// ── The emergency stop key (electron/services/emergency-stop.js `status()`, plan I9) ──

const STOP_HOLDERS: Record<string, MessageKey> = { 'engine-screen': 'stopKey.holder.screen', sidecar: 'stopKey.holder.sidecar', teach: 'stopKey.holder.teach' };

/** How often the open Status page reads the stop key again (and on every emergency stop). A first value, not measured. */
export const STOP_KEY_REFRESH_MS = 5000;

/** "Control+Alt+Escape" as people say it. */
const keysText = (accelerator: unknown): string => clip(typeof accelerator === 'string' && accelerator ? accelerator : 'Ctrl+Alt+Esc', 40).replace(/\bControl\b/g, 'Ctrl').replace(/\bEscape\b/g, 'Esc');

export interface StopKeyView {
  state: 'registered' | 'taken' | 'idle';
  tone: Tone;
  label: string;
  detail: string;
  /** Who holds the key now ("Held for: screen control"), '' when nobody does. */
  heldFor: string;
  /** "Last emergency stop 5 min ago": any emergency stop (the key, a Stop button, voice), not only the key. '' when there was none in this run. */
  last: string;
  /** How many parts did not confirm the last stop. */
  failed: number;
}

/**
 * What the Status page says about the stop key: registered (it works), taken (the app wants it and
 * the system refused it: the stop itself still works by button), or idle (nothing needs it now).
 * Null when the main process sent no status: the page then says "Not available", never a guess.
 */
export function stopKeyView(status: EmergencyStopStatus | null | undefined, now = Date.now()): StopKeyView | null {
  const shortcut = status && typeof status === 'object' ? status.shortcut : null;
  if (!shortcut || typeof shortcut !== 'object') return null;
  const keys = keysText(shortcut.accelerator);
  const state: StopKeyView['state'] = shortcut.registered === true ? 'registered' : shortcut.wanted === true ? 'taken' : 'idle';
  const who = (Array.isArray(shortcut.holders) ? shortcut.holders : [])
    .map((holder) => STOP_HOLDERS[String(holder)])
    .filter(Boolean)
    .map((key) => t(key));
  const lastStop = status?.lastStop && typeof status.lastStop === 'object' ? status.lastStop : null;
  const when = lastStop ? ago(lastStop.at, now) : '';
  return {
    state,
    tone: state === 'registered' ? 'good' : state === 'taken' ? 'bad' : 'dim',
    label: t(state === 'registered' ? 'stopKey.ready' : state === 'taken' ? 'stopKey.taken' : 'stopKey.idle'),
    detail: t(state === 'registered' ? 'stopKey.readyDetail' : state === 'taken' ? 'stopKey.takenDetail' : 'stopKey.idleDetail', { keys }),
    heldFor: state !== 'idle' && who.length ? t('stopKey.heldFor', { who: who.join(', ') }) : '',
    last: when ? t('stopKey.last', { when }) : '',
    failed: lastStop && Array.isArray(lastStop.failed) ? lastStop.failed.length : 0,
  };
}

const KINDS: Record<string, { key: MessageKey; tone: Tone }> = {
  ipc_refused: { key: 'status.kind.ipcRefused', tone: 'bad' },
  nav_blocked: { key: 'status.kind.navBlocked', tone: 'warn' },
  command_blocked: { key: 'status.kind.commandBlocked', tone: 'bad' },
  tool_denied: { key: 'status.kind.toolDenied', tone: 'warn' },
  approval: { key: 'status.kind.approval', tone: 'info' },
  sign_in: { key: 'status.kind.signIn', tone: 'good' },
  sign_out: { key: 'status.kind.signOut', tone: 'dim' },
  skill_saved: { key: 'status.kind.skillSaved', tone: 'info' },
  key_saved: { key: 'status.kind.keySaved', tone: 'info' },
};

export function kindBadge(kind: unknown): { label: string; tone: Tone } {
  const k = typeof kind === 'string' ? KINDS[kind] : undefined;
  return k ? { label: t(k.key), tone: k.tone } : { label: clip(kind || t('status.other'), 30).replace(/_/g, ' '), tone: 'dim' };
}

const HIDDEN = new Set(['ts', 'kind', 'unknownKind', 'truncatedFields', 'cid']);

/** One security log entry as "name: value" parts — never raw JSON. */
export function securityDetails(entry: SecurityEntry | null | undefined): string {
  if (!entry || typeof entry !== 'object') return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(entry)) {
    if (HIDDEN.has(key) || value === null || value === undefined || value === '') continue;
    const name = key === 'url' ? 'address' : key === 'summary' ? 'what' : key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
    const shown = typeof value === 'boolean' ? (value ? t('status.yes') : t('status.no')) : clip(value, 160);
    parts.push(`${name}: ${shown}`);
  }
  return parts.join(' · ');
}

/** Input is oldest first: newest first, at most n, objects only. */
export function newestFirst<T>(entries: unknown, n = 50): T[] {
  return (Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : []).slice(-n).reverse() as T[];
}
