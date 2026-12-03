import { t } from '../../i18n';
import type { FaceLockReply, FaceLockStatusRaw } from '../../types/ipc';

/**
 * Face Lock as this interface sees it. The main process makes every decision (facelock-manager.js):
 * this page only reads the status, sends a PIN and shows the answer. The PIN itself is never kept,
 * shown or logged here: it lives in the input until it is sent, then the input is emptied.
 *
 * Face unlock needs the camera, a face-mesh model and a face-print model running in the page. That
 * part is not in this interface yet, so unlocking here is by PIN only.
 */
export interface FaceLockStatus {
  supported: boolean;
  enabled: boolean;
  locked: boolean;
  templateCount: number;
  attemptsLeft: number;
  maxAttempts: number;
  lockoutMs: number;
  pinLength: number;
}

const num = (v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** Any answer → a full status. Missing or broken answers read as "off" (never as locked-forever). */
export function readStatus(raw: FaceLockStatusRaw | null | undefined): FaceLockStatus {
  const r = raw && typeof raw === 'object' ? raw : {};
  const enabled = r.enabled === true;
  return {
    supported: r.supported === true,
    enabled,
    locked: enabled && r.locked === true,
    templateCount: num(r.templateCount, 0, 0, 100),
    attemptsLeft: num(r.attemptsLeft, 5, 0, 100),
    maxAttempts: num(r.maxAttempts, 5, 1, 100),
    lockoutMs: num(r.lockoutMs, 0, 0, 24 * 3600_000),
    pinLength: num(r.pinLength, 6, 4, 12),
  };
}

/** Only digits, at most the PIN's length. */
export function cleanPin(value: string, length: number): string {
  return value.replace(/\D+/g, '').slice(0, length);
}

/** A lockout as words: "45 seconds", "3 minutes". */
export function waitText(ms: number): string {
  const secs = Math.max(1, Math.ceil(ms / 1000));
  if (secs < 60) return secs === 1 ? t('lock.oneSecond') : t('lock.seconds', { n: secs });
  const mins = Math.ceil(secs / 60);
  return mins === 1 ? t('lock.oneMinute') : t('lock.minutes', { n: mins });
}

/** The line under the PIN box: tries left, or how long to wait. '' when there is nothing to say. */
export function attemptsText(status: FaceLockStatus): string {
  if (status.lockoutMs > 0) return t('lock.wait', { time: waitText(status.lockoutMs) });
  if (status.attemptsLeft < status.maxAttempts) {
    return status.attemptsLeft === 1 ? t('lock.oneTryLeft') : t('lock.triesLeft', { n: status.attemptsLeft });
  }
  return '';
}

/** A failed answer → what to tell the user. Never repeats what was typed. */
export function replyMessage(reply: FaceLockReply | null | undefined): string {
  const reason = reply?.reason || '';
  switch (reason) {
    case 'wrong_pin':
    case 'no_match':
      return t('lock.wrongPin');
    case 'lockout':
      return t('lock.lockedOut');
    case 'weak_pin':
      return t('lock.weakPin');
    case 'verify_first':
      return t('lock.verifyFirst');
    case 'not_enabled':
      return t('lock.notEnabled');
    case 'forbidden':
      return t('lock.forbidden');
    case 'unavailable':
    case 'unsupported':
      return t('lock.unavailable');
    case 'save_failed':
      return t('lock.saveFailed');
    case 'bad_input':
      return t('lock.badInput');
    default:
      return t('lock.failed');
  }
}

/** Checks a new PIN before it is sent: the right number of digits, typed the same twice. */
export function newPinProblem(pin: string, again: string, length: number): string {
  if (!new RegExp(`^\\d{${length}}$`).test(pin)) return t('lock.pinDigits', { n: length });
  if (/^(\d)\1+$/.test(pin)) return t('lock.weakPin');
  if (pin !== again) return t('lock.pinMismatch');
  return '';
}
