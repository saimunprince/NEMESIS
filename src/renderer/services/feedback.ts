import type { IpcClient } from './ipc';

/**
 * Feedback to the makers of this copy of Jarvis.
 *
 * One request, to the app's own page server: POST /__api/submit-feedback
 * (electron/services/api-bridge.js). The main process writes one row in the owner's Supabase table
 * `feedback` (rating, category, message, email, name, source, app_version, platform; the signed-in
 * account's id is added there). Nothing else leaves the PC and nothing is sent before Send.
 *
 * A voice note travels in the same request (`audio`, `audio_mime`, `audio_seconds`, as the classic
 * page sends it). The main process keeps it only when the owner switched voice notes on
 * (supabase/feedback-voice.sql + app_config "feedback_voice"): the sound goes to a private bucket
 * and the row carries its path. It counts as delivered only when the answer says
 * `voiceStored: true`. Without that the result says the note was not kept, and why
 * (`voiceReason`, e.g. 'bucket_missing' when supabase/feedback-voice.sql was not run).
 */

export type FeedbackFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export const FEEDBACK_ROUTE = '/__api/submit-feedback';
export const MAX_MESSAGE = 2000;
/** The longest voice note, in seconds. */
export const MAX_VOICE_SECONDS = 120;

export interface VoiceNote {
  blob: Blob;
  mime: string;
  seconds: number;
}

export interface FeedbackInput {
  rating: number;
  message: string;
  /** The saved profile name; '' sends none. */
  name: string;
  /** The signed-in account's email; '' sends none. */
  email: string;
  appVersion: string;
  voice?: VoiceNote | null;
}

/** Why a voice note was not kept (electron/services/api-bridge.js). */
export type VoiceReason = 'voice_off' | 'signed_out' | 'bucket_missing' | 'upload_failed' | 'voice_columns_missing' | 'voice_refused' | 'unknown';
const VOICE_REASONS: readonly VoiceReason[] = ['voice_off', 'signed_out', 'bucket_missing', 'upload_failed', 'voice_columns_missing', 'voice_refused'];

export type FeedbackResult =
  /** `voice`: 'none' = no note was attached; 'stored' = the server kept it; 'dropped' = the words went, the note did not (`voiceReason` says why). */
  | { ok: true; voice: 'none' | 'stored' | 'dropped'; voiceReason?: VoiceReason }
  | { ok: false; reason: string };

/** A blob as base64 (no "data:" prefix). */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

/** The request body, exactly what leaves the page. */
export async function feedbackBody(input: FeedbackInput): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    rating: Math.max(0, Math.min(5, Math.round(input.rating))),
    category: 'general',
    message: input.message.trim().slice(0, MAX_MESSAGE),
    email: input.email,
    name: input.name,
    app_version: input.appVersion,
    source: 'desktop_app_next',
  };
  if (input.voice) {
    body.audio = await blobToBase64(input.voice.blob);
    body.audio_mime = input.voice.mime.split(';')[0] || 'audio/webm';
    body.audio_seconds = Math.round(input.voice.seconds * 10) / 10;
  }
  return body;
}

export async function submitFeedback(input: FeedbackInput, fetchImpl: FeedbackFetch): Promise<FeedbackResult> {
  let body: Record<string, unknown>;
  try {
    body = await feedbackBody(input);
  } catch {
    return { ok: false, reason: 'voice_unreadable' };
  }
  try {
    const res = await fetchImpl(FEEDBACK_ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => null)) as { success?: unknown; error?: unknown; voiceStored?: unknown; voiceReason?: unknown } | null;
    if (res.ok && answer && answer.success === true) {
      if (!input.voice) return { ok: true, voice: 'none' };
      if (answer.voiceStored === true) return { ok: true, voice: 'stored' };
      const reason = VOICE_REASONS.find((r) => r === answer.voiceReason) ?? 'unknown';
      return { ok: true, voice: 'dropped', voiceReason: reason };
    }
    return { ok: false, reason: typeof answer?.error === 'string' ? answer.error.slice(0, 300) : '' };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

export interface Sender {
  /** The name saved in the profile on this PC ('' when none). */
  name: string;
  /** The signed-in Jarvis account ('' when signed out). */
  email: string;
  /** false = this copy has no server to send feedback to; null = the app did not say. */
  destination: boolean | null;
  appVersion: string;
}

/** Who the feedback goes out as, and whether there is anywhere to send it. Read when the dialog opens. */
export async function readSender(ipc: IpcClient): Promise<Sender> {
  const [profile, account, version] = await Promise.all([
    ipc.invoke('load-user-profile').catch(() => null),
    ipc.invoke('cloud-account:status').catch(() => null),
    ipc.invoke('get-app-version').catch(() => null),
  ]);
  const p = (profile && typeof profile === 'object' ? profile : {}) as { name?: unknown; ok?: unknown };
  const a = (account && typeof account === 'object' ? account : {}) as { configured?: unknown; signedIn?: unknown; email?: unknown };
  return {
    name: p.ok !== false && typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim().slice(0, 120) : '',
    email: a.signedIn === true && typeof a.email === 'string' ? a.email.trim().slice(0, 200) : '',
    destination: typeof a.configured === 'boolean' ? a.configured : null,
    appVersion: typeof version === 'string' ? version.slice(0, 30) : '',
  };
}
