/**
 * What this PC tells a phone goes out signed (docs/DEVICE_PROTOCOL.md section 9).
 *
 * The main process holds this PC's key (devices:sign) and adds `pcSig` to the message; a phone
 * that holds the PC's public key acts only on signed messages. Messages leave one at a time, in
 * the order they were handed over (an answer before its candidates). When the main process cannot
 * sign (no protected storage, signed out), the message goes out as it is: a phone that never got a
 * key from this PC still takes it, a phone that holds one does not.
 */
import type { IpcClient } from '../ipc';

export interface SignedSendDeps {
  ipc: Pick<IpcClient, 'invoke'>;
  /** This PC's id on the channel. */
  self: () => string;
  /** The channel's own send. False when the channel is not joined. */
  send: (event: string, payload: unknown) => boolean;
  /** Whether the channel can send now (the answer `send` would give). */
  ready: () => boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** A `send` with the same answer as the channel's, whose messages are signed first. */
export function makeSignedSend(deps: SignedSendDeps): (event: string, payload: unknown) => boolean {
  let queue: Promise<void> = Promise.resolve();
  return (event, payload) => {
    if (!deps.ready()) return false;
    queue = queue.then(async () => {
      let out = payload;
      if (isRecord(payload)) {
        try {
          const signed = await deps.ipc.invoke('devices:sign', { event, payload, pc: deps.self() });
          if (signed && signed.ok && 'payload' in signed && isRecord(signed.payload)) out = signed.payload;
        } catch {
          /* sent as it is */
        }
      }
      deps.send(event, out);
    });
    return true;
  };
}
