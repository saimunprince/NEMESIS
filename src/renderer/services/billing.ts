import type { IpcClient } from './ipc';

/**
 * The licence and the manual-payment flow, as the main process has them
 * (electron/services/billing.js):
 *
 *   'access-check'          the licence state of this PC and account
 *   'payment-claim-status'  the latest payment claim of the signed-in account
 *   'payment-claim-submit'  send the payment screenshot (stored in the owner's Supabase)
 *
 * The owner checks the screenshot by hand and approves or rejects it; nothing in the app takes
 * money and no card details are asked for. Prices and payment numbers are only ever the owner's own
 * (services/ownerConfig.ts). This file invents no state: an answer it cannot read is "unknown".
 */

/** These channels are on the preload's list but not in types/ipc.ts yet. */
const ask = (ipc: IpcClient, channel: string, arg?: unknown): Promise<unknown> => {
  const invoke = ipc.invoke as unknown as (c: string, a?: unknown) => Promise<unknown>;
  return arg === undefined ? invoke(channel) : invoke(channel, arg);
};

export type Licence =
  /** A licence bought on the signed-in account (the server said so). */
  | { kind: 'bought'; licenceKind: string; email: string; devices: { used: number; max: number } | null }
  /** A licence exists but every PC slot is taken and the owner requires one. */
  | { kind: 'device-limit'; email: string; devices: { used: number; max: number } | null }
  /** The owner requires a licence and this account has none. */
  | { kind: 'needed'; email: string }
  /** No licence is required on this copy (and none was found on the account). */
  | { kind: 'free' }
  | { kind: 'unknown' };

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

export function licenceFrom(raw: unknown): Licence {
  if (!raw || typeof raw !== 'object') return { kind: 'unknown' };
  const o = raw as { ok?: unknown; success?: unknown; approved?: unknown; source?: unknown; authoritative?: unknown; reason?: unknown; email?: unknown; license?: { kind?: unknown } | null; devices?: { used?: unknown; max?: unknown } | null };
  if (o.ok === false || o.success !== true) return { kind: 'unknown' };
  const email = typeof o.email === 'string' ? o.email.slice(0, 200) : '';
  const used = count(o.devices?.used);
  const max = count(o.devices?.max);
  const devices = used !== null && max !== null && max > 0 ? { used, max } : null;
  const fromServer = o.source === 'server' && o.authoritative === true;
  if (o.approved === false) {
    if (o.reason === 'device_limit') return { kind: 'device-limit', email, devices };
    if (o.reason === 'no_subscription') return { kind: 'needed', email };
    return { kind: 'unknown' };
  }
  // The local envelope also carries a "license" block (a placeholder): only the server's counts.
  if (fromServer && o.license) return { kind: 'bought', licenceKind: typeof o.license.kind === 'string' ? o.license.kind.slice(0, 40) : '', email, devices };
  return o.approved === true ? { kind: 'free' } : { kind: 'unknown' };
}

export async function readLicence(ipc: IpcClient): Promise<Licence> {
  try {
    return licenceFrom(await ask(ipc, 'access-check'));
  } catch {
    return { kind: 'unknown' };
  }
}

export interface Claim {
  ref: string;
  status: 'pending' | 'approved' | 'rejected';
  methodLabel: string;
  /** ISO times from the server; '' when it gave none. */
  submittedAt: string;
  reviewedAt: string;
  /** The owner's note (shown with a rejection). */
  message: string;
}

export function claimFrom(raw: unknown): Claim | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { ref?: unknown; status?: unknown; method?: unknown; methodLabel?: unknown; submittedAt?: unknown; reviewedAt?: unknown; message?: unknown };
  if (typeof o.ref !== 'string' || !o.ref) return null;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    ref: o.ref.slice(0, 40),
    status: o.status === 'approved' || o.status === 'rejected' ? o.status : 'pending',
    methodLabel: text(o.methodLabel, 40) || text(o.method, 40),
    submittedAt: text(o.submittedAt, 40),
    reviewedAt: text(o.reviewedAt, 40),
    message: text(o.message, 400),
  };
}

export type ClaimStatus =
  | { kind: 'ready'; claim: Claim | null }
  /** No account is signed in: claims belong to an account. */
  | { kind: 'sign-in' }
  | { kind: 'failed'; reason: string };

function failureOf(raw: unknown): { code: string; reason: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { code?: unknown; error?: unknown; message?: unknown };
  const reason = typeof o.error === 'string' && o.error ? o.error : typeof o.message === 'string' ? o.message : '';
  return { code: typeof o.code === 'string' ? o.code : '', reason: reason.slice(0, 300) };
}

export async function readClaim(ipc: IpcClient): Promise<ClaimStatus> {
  let raw: unknown;
  try {
    raw = await ask(ipc, 'payment-claim-status');
  } catch {
    return { kind: 'failed', reason: '' };
  }
  if (raw && typeof raw === 'object' && (raw as { success?: unknown }).success === true) return { kind: 'ready', claim: claimFrom((raw as { claim?: unknown }).claim) };
  const f = failureOf(raw);
  return f.code === 'sign_in_required' ? { kind: 'sign-in' } : { kind: 'failed', reason: f.code === 'network' ? '' : f.reason };
}

export interface ProofImage {
  /** base64, no "data:" prefix. */
  data: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export type SubmitResult =
  /** `existing`: a claim was already waiting, so this screenshot was not sent (send again with replace). */
  | { kind: 'sent'; claim: Claim; existing: boolean }
  | { kind: 'sign-in' }
  /** `code`: main's failure code, which the panel says in the user's language; `reason` is main's own (English) sentence. */
  | { kind: 'failed'; reason: string; code?: string };

export async function submitClaim(ipc: IpcClient, arg: { method: string; image: ProofImage; replace: boolean }): Promise<SubmitResult> {
  let raw: unknown;
  try {
    raw = await ask(ipc, 'payment-claim-submit', { order: { kind: 'lifetime' }, method: arg.method, image: { data: arg.image.data, mediaType: arg.image.mediaType }, replace: arg.replace });
  } catch {
    return { kind: 'failed', reason: '' };
  }
  const o = (raw && typeof raw === 'object' ? raw : {}) as { success?: unknown; claim?: unknown; existing?: unknown };
  const claim = o.success === true ? claimFrom(o.claim) : null;
  if (claim) return { kind: 'sent', claim, existing: o.existing === true };
  const f = failureOf(raw);
  return f.code === 'sign_in_required' ? { kind: 'sign-in' } : { kind: 'failed', reason: f.reason, code: f.code };
}

/** The main process refuses a screenshot over 4 MB. */
export const MAX_PROOF_BYTES = 4 * 1024 * 1024;
const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const MAX_SIDE = 1400;

const readBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });

/** Draw the picture no larger than 1400 px as a JPEG. Null where the page cannot draw. */
function shrink(file: Blob): Promise<ProofImage | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return resolve(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (result: ProofImage | null) => {
      URL.revokeObjectURL(url);
      resolve(result);
    };
    img.onload = () => {
      try {
        const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return done(null);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.82).split(',')[1] || '';
        done(data ? { data, mediaType: 'image/jpeg' } : null);
      } catch {
        done(null);
      }
    };
    img.onerror = () => done(null);
    img.src = url;
  });
}

export type ProofResult = { ok: true; image: ProofImage } | { ok: false; why: 'not-image' | 'too-large' | 'unreadable' };

/** A chosen file → the picture to send: made smaller when the page can, else as it is (JPEG, PNG or WebP under 4 MB). */
export async function prepareProof(file: File | Blob, shrinker: (file: Blob) => Promise<ProofImage | null> = shrink): Promise<ProofResult> {
  if (!String(file.type || '').startsWith('image/')) return { ok: false, why: 'not-image' };
  const small = await shrinker(file).catch(() => null);
  if (small) return small.data.length * 0.75 > MAX_PROOF_BYTES ? { ok: false, why: 'too-large' } : { ok: true, image: small };
  const type = PROOF_TYPES.find((x) => x === file.type);
  if (!type) return { ok: false, why: 'not-image' };
  if (file.size > MAX_PROOF_BYTES) return { ok: false, why: 'too-large' };
  try {
    const data = await readBase64(file);
    return data ? { ok: true, image: { data, mediaType: type } } : { ok: false, why: 'unreadable' };
  } catch {
    return { ok: false, why: 'unreadable' };
  }
}
