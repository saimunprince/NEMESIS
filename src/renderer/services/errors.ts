/**
 * Turns failures from the main process, the WebRTC client, the microphone and the engine into one
 * short sentence for the user plus an optional technical detail line.
 */
import { t } from '../i18n';
import type { Failure } from '../types/ipc';
import type { EngineErrorMessage } from '../types/engine';

export interface Problem {
  title: string;
  detail?: string;
}

const KEY_NAMES: Record<string, string> = { gemini: 'Gemini', anthropic: 'Claude', groq: 'Groq', openrouter: 'OpenRouter', ollama: 'Ollama' };

export function describeStartFailure(result: Failure): Problem {
  const detail = result.message || undefined;
  switch (result.code) {
    case 'no_bridge':
      return { title: t('error.notInApp'), detail: t('error.notInAppDetail') };
    case 'no_access':
      return { title: t('error.noAccess') };
    case 'key_missing': {
      const missing = (result.missing ?? []).map((k) => KEY_NAMES[k] || k).join(', ') || '?';
      return { title: t('error.keyMissing', { missing }), detail: t('error.keyMissingDetail') };
    }
    case 'runtime_missing':
      // The raw text names folders and a developer command; it stays in the log and Diagnostics.
      return { title: t('error.engineFailed'), detail: t('error.runtimeMissing') };
    case 'engine_unreachable':
    case 'engine_stopped':
      return { title: t('error.engineUnreachable'), detail };
    // Cloud mode (voice-beta-manager.js _openCloudSession): the gateway's answer, in words the user can act on.
    case 'cloud_signin':
      return { title: t('error.cloudSignin') };
    case 'cloud_no_plan':
      return { title: t('error.cloudNoPlan') };
    case 'cloud_not_live':
      return { title: t('error.cloudNotLive') };
    case 'cloud_limit': {
      const at = /^resets_at=(.+)$/.exec(result.message || '')?.[1];
      const when = at ? new Date(at) : null;
      return when && !Number.isNaN(when.getTime()) ? { title: t('error.cloudLimit'), detail: t('error.cloudLimitResets', { time: when.toLocaleString() }) } : { title: t('error.cloudLimit') };
    }
    case 'cloud_unavailable':
      return { title: t('error.cloudUnavailable'), detail };
    default:
      return { title: t('error.engineFailed'), detail: detail || result.code };
  }
}

/** The offer can be refused with a JSON body (`{code, missing}`, server.py `refuse`). */
export async function describeConnectError(err: unknown): Promise<Problem> {
  const cause = (err as { cause?: unknown })?.cause ?? err;
  if (typeof Response !== 'undefined' && cause instanceof Response) {
    let body: { code?: string; missing?: string[]; message?: string } = {};
    try {
      body = await cause.clone().json();
    } catch {
      /* not JSON */
    }
    if (body.code === 'key_missing') return describeStartFailure({ ok: false, code: 'key_missing', missing: body.missing });
    return { title: t('error.offerRefused', { status: cause.status }), detail: body.code || body.message || undefined };
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/timed out/i.test(message)) return { title: t('error.timeout') };
  return { title: t('error.connect'), detail: message || undefined };
}

export function describeMicError(err: unknown): Problem {
  const name = (err as { name?: string })?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return { title: t('error.micDenied'), detail: t('error.micDeniedDetail') };
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { title: t('error.micMissing') };
  if (name === 'NotReadableError') return { title: t('error.micBusy') };
  return { title: t('error.mic'), detail: err instanceof Error ? err.message : undefined };
}

export function describeEngineError(message: EngineErrorMessage): Problem {
  if (message.code === 'network') return { title: t('error.network'), detail: message.detail };
  const part = message.part === 'ears' || message.part === 'brain' || message.part === 'voice' ? message.part : 'session';
  const detail = [message.provider, message.detail].filter(Boolean).join(' · ') || message.code;
  // The engine's own codes ("gemini_key_invalid", "anthropic_rate_limit"...) say what to do; the provider's raw text stays as the detail.
  const code = String(message.code || '');
  const known = /key_invalid|auth/.test(code) ? t('error.keyRefused') : /rate_limit/.test(code) ? t('brainError.rate_limit') : /no_credit/.test(code) ? t('brainError.no_credit') : /daily_quota/.test(code) ? t('error.dailyQuota') : /ollama_unreachable/.test(code) ? t('error.ollamaUnreachable') : null;
  return { title: known ?? t(`error.part.${part}` as const), detail };
}

/**
 * The detail line for an engine state error (voice-beta:state). Known codes get a plain sentence; the
 * manager's raw message (folders, developer commands) stays in the log and the Diagnostics export.
 */
export function describeEngineState(error: { code?: string; message?: string } | null | undefined): string | null {
  if (!error) return null;
  if (error.code === 'runtime_missing') return t('error.runtimeMissing');
  return error.message || error.code || null;
}
