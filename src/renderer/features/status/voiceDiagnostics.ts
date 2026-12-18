import type { VoiceDiagnostics } from '../../services/voiceSession';

/**
 * The two verdicts of the live voice diagnostics panel, said outright instead of left to be read
 * from the numbers: does Jarvis hear you, and does Jarvis make sound. Each names the first link
 * of the loop that is not working, which is the question "it doesn't work" really asks.
 *
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/ui/Diagnostics.tsx.
 */

export type Ears = 'off' | 'no-engine' | 'no-sound' | 'no-words' | 'ok';
export type Mouth = 'not-yet' | 'no-track' | 'no-sound' | 'ok';

/** Sound or words this long ago no longer count as "now". */
export const STALE_MS = 15_000;

export function ears(d: VoiceDiagnostics, now: number): Ears {
  if (!d.micOpen) return 'off';
  if (!d.online) return 'no-engine';
  // Words recognised once in this call prove the whole listening half works.
  if (d.heard > 0 || d.interimAt > 0) return 'ok';
  // The mic is open but has carried nothing above a whisper since it opened (or for a while).
  if (!d.micSoundAt || now - d.micSoundAt > STALE_MS) return 'no-sound';
  return 'no-words';
}

export function mouth(d: VoiceDiagnostics): Mouth {
  if (d.botStarts === 0 && !d.botSoundAt) return 'not-yet';
  if (!d.botTrack) return 'no-track';
  if (!d.botSoundAt) return 'no-sound';
  return 'ok';
}

/** "3.2 s ago", or '' for never. */
export function ago(at: number, now: number): string {
  if (!at) return '';
  const secs = Math.max(0, (now - at) / 1000);
  return secs < 60 ? `${secs.toFixed(1)} s` : `${Math.round(secs / 60)} min`;
}
