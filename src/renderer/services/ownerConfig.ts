import type { IpcClient } from './ipc';

/**
 * What the owner of this copy of Jarvis has set up on the server (electron/services/app-config.js,
 * `forPage()`): read fresh over 'app-config:get', and from the copy the preload handed over before
 * the page started (`window.jarvisConfig`) when the app does not answer.
 *
 * Nothing here is invented: a value the app did not give is "not set up".
 */

/** One line of a payment method, as electron/services/billing.js `pageConfig` builds it. */
export interface PaymentField {
  label: string;
  value: string;
  /** Present on values worth a Copy button (the number, the reference). */
  copyId?: string;
  mono?: boolean;
}

export interface PaymentMethod {
  id: string;
  /** The method's name as the owner wrote it (bKash, Nagad …). */
  label: string;
  /** The amount to pay with this method, exactly as the owner wrote it. */
  total: string;
  fields: PaymentField[];
}

export interface PaymentConfig {
  methods: PaymentMethod[];
  notice: string;
}

export interface OwnerConfig {
  /** The owner's payment settings; null = billing is not set up on this copy. */
  payment: PaymentConfig | null;
  /** The server keeps voice notes sent with feedback (no such store exists unless the app says so). */
  feedbackVoice: boolean;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The payment settings out of whatever the app answered; null unless at least one usable method is there. */
export function paymentFrom(raw: unknown): PaymentConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { methods?: unknown; notice?: { text?: unknown } | null };
  const methods: PaymentMethod[] = [];
  for (const m of Array.isArray(o.methods) ? o.methods : []) {
    if (!m || typeof m !== 'object') continue;
    const item = m as { id?: unknown; enabled?: unknown; total?: unknown; tabLabel?: unknown; fields?: unknown };
    const id = str(item.id, 32);
    const total = str(item.total, 24);
    const fields: PaymentField[] = [];
    for (const f of Array.isArray(item.fields) ? item.fields : []) {
      const label = str((f as PaymentField)?.label, 60);
      const value = str((f as PaymentField)?.value, 120);
      if (!label || !value) continue;
      const copyId = str((f as PaymentField).copyId, 60);
      fields.push({ label, value, ...(copyId ? { copyId } : null), ...((f as PaymentField).mono ? { mono: true } : null) });
    }
    if (!id || !total || !fields.length || item.enabled === false) continue;
    methods.push({ id, label: str(item.tabLabel, 40) || id, total, fields });
  }
  if (!methods.length) return null;
  return { methods, notice: str(o.notice?.text, 200) };
}

export function ownerConfigFrom(raw: unknown): OwnerConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { hasPayment?: unknown; payment?: unknown; feedbackVoice?: unknown };
  return { payment: o.hasPayment === false ? null : paymentFrom(o.payment), feedbackVoice: o.feedbackVoice === true };
}

/** 'app-config:get' is on the preload's list but not in types/ipc.ts yet. */
const ask = (ipc: IpcClient, channel: string): Promise<unknown> => (ipc.invoke as unknown as (c: string) => Promise<unknown>)(channel);

export async function readOwnerConfig(ipc: IpcClient): Promise<OwnerConfig> {
  let fresh: unknown = null;
  try {
    fresh = await ask(ipc, 'app-config:get');
  } catch {
    fresh = null;
  }
  const answered = fresh && typeof fresh === 'object' && (fresh as { ok?: unknown }).ok !== false && 'hasPayment' in (fresh as object);
  return ownerConfigFrom(answered ? fresh : typeof window !== 'undefined' ? window.jarvisConfig : null);
}
