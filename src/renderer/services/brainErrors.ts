/**
 * What a failed Visual Hub page or world brief means, in plain words. The codes come from
 * voice-beta-manager (route and start) and the engine (visual.py / world.py `classify`).
 */
import { t, type MessageKey } from '../i18n';
const CODES = new Set(['brain_not_claude', 'cloud_no_agent', 'no_access', 'auth', 'no_credit', 'rate_limit', 'blocked', 'upstream', 'engine_stopped', 'engine_failed', 'engine_unreachable', 'timeout', 'bad_request', 'not_allowed', 'no_bridge', 'busy', 'empty']);

export function brainErrorText(code: string | undefined, message?: string): string {
  const key = String(code || '');
  if (CODES.has(key)) return t(`brainError.${key}` as MessageKey);
  const missing = /^(\w+)_key_missing$/.exec(key);
  if (missing) return t('brainError.keyMissing', { name: missing[1] === 'anthropic' ? 'Claude' : missing[1][0].toUpperCase() + missing[1].slice(1) });
  const detail = String(message || '').trim();
  if (detail) return t('brainError.detail', { detail: detail.slice(0, 200) });
  return key ? t('brainError.code', { code: key }) : t('brainError.plain');
}
