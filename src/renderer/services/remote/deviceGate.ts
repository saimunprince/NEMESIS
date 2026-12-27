/**
 * The trusted-device gate on the channel (S03 / S04, docs/DEVICE_PROTOCOL.md).
 *
 * Every message a phone sends arrives here first. Enrolment requests go to the main process
 * (devices:enrol-begin), which answers with the PC's nonce; signed requests go to the main
 * process (devices:verify), which checks device, signature, counter, time, session and permission
 * before anything happens. Only a request that passed is handed to the call code (remoteLink.ts),
 * together with the device it came from. Anything else is handed over without a device, and the
 * call code acts on none of it (an old phone page's offer is told to link again).
 *
 * The main process's own events (enrolled, refused, revoked, permissions changed) are passed on to
 * the phone here too, and end a call when its device was revoked or lost `talk`.
 */
import type { IpcClient } from '../ipc';
import type { DeviceDataChange, DevicePermission } from '../../types/ipc';
import { EVENT, type DeviceInfo } from './remoteLink';

export const DEVICE_EVENT = {
  enrol: 'device-enrol',
  request: 'device-request',
  enrolReply: 'device-enrol-reply',
  enrolled: 'device-enrolled',
  enrolRefused: 'device-enrol-refused',
  session: 'device-session',
  refused: 'device-refused',
  revoked: 'device-revoked',
  permissions: 'device-permissions',
  approveResult: 'device-approve-result',
  dataResult: 'device-data-result',
} as const;

/** A checked request's kind, as the call code names the message. */
const KIND_EVENT: Record<string, string> = {
  offer: EVENT.offer,
  ice: EVENT.ice,
  hangup: EVENT.hangup,
  chat: EVENT.session,
  character: EVENT.settings,
};

export interface GateDeps {
  /** This PC's id on the channel. */
  self: string;
  ipc: Pick<IpcClient, 'invoke'>;
  send: (event: string, payload: unknown) => boolean;
  /** The call code (RemoteLink.handle). */
  handle: (event: string, payload: unknown, device?: DeviceInfo) => Promise<void>;
  /** Writes one checked to-do or note change from a linked phone. Left out: such a request is answered `not_supported`. */
  change?: (change: DeviceDataChange) => Promise<boolean>;
}

const field = (v: unknown, key: string): unknown => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined);

/** One message from the channel. */
export async function routeMessage(event: string, payload: unknown, deps: GateDeps): Promise<void> {
  const { self, ipc, send, handle } = deps;
  if (event === DEVICE_EVENT.enrol) {
    const r = await ipc.invoke('devices:enrol-begin', { request: payload, target: self });
    if (r.ok && 'reply' in r) {
      send(DEVICE_EVENT.enrolReply, r.reply);
      return;
    }
    const code = String(field(r, 'code') || 'failed');
    const deviceId = field(r, 'deviceId');
    // For another PC, or not readable at all: nothing goes back.
    if (code !== 'wrong_target' && typeof deviceId === 'string') send(DEVICE_EVENT.enrolRefused, { deviceId, target: self, code });
    return;
  }
  if (event === DEVICE_EVENT.request) {
    const r = await ipc.invoke('devices:verify', { envelope: payload, target: self });
    if (!r.ok) {
      const code = String(field(r, 'code') || 'failed');
      const deviceId = field(r, 'deviceId');
      if (code !== 'wrong_target' && typeof deviceId === 'string') {
        send(DEVICE_EVENT.refused, { deviceId, target: self, code, kind: field(r, 'kind') ?? null, counter: field(r, 'counter') ?? null });
      }
      return;
    }
    if (r.kind === 'session') {
      send(DEVICE_EVENT.session, { deviceId: r.deviceId, target: self, sessionId: r.session.id, expiresAt: r.session.expiresAt, permissions: r.permissions });
      return;
    }
    if (r.kind === 'approve') {
      send(DEVICE_EVENT.approveResult, { deviceId: r.deviceId, target: self, approvalId: r.approvalId, ok: r.answer.ok, code: r.answer.code });
      return;
    }
    if ('change' in r) {
      // Only what the main process checked (device, signature, session, permission, shape) is written.
      const done = deps.change ? await deps.change(r.change).catch(() => false) : false;
      send(DEVICE_EVENT.dataResult, { deviceId: r.deviceId, target: self, reqId: r.change.reqId, ok: done, code: done ? '' : deps.change ? 'failed' : 'not_supported' });
      return;
    }
    const mapped = KIND_EVENT[r.kind];
    if (mapped) await handle(mapped, r.body, { id: r.deviceId, permissions: r.permissions });
    return;
  }
  // Not a device message: handed over without a device, so nothing is acted on.
  await handle(event, payload);
}

export interface DeviceEventDeps {
  self: () => string;
  send: (event: string, payload: unknown) => boolean;
  revoked: (deviceId: string) => void;
  permissionsChanged: (deviceId: string, permissions: DevicePermission[]) => void;
  /** After a call may have ended. */
  changed?: () => void;
}

/** Passes the main process's device events on to the phone. Returns the unsubscribe. */
export function wireDeviceEvents(ipc: Pick<IpcClient, 'on'>, deps: DeviceEventDeps): () => void {
  const offs = [
    ipc.on('devices:enrolled', (p) => void deps.send(DEVICE_EVENT.enrolled, { deviceId: p.deviceId, target: deps.self(), permissions: p.permissions })),
    ipc.on('devices:enrol-refused', (p) => void deps.send(DEVICE_EVENT.enrolRefused, { deviceId: p.deviceId, target: deps.self(), code: p.code })),
    ipc.on('devices:revoked', (p) => {
      deps.revoked(p.deviceId);
      deps.send(DEVICE_EVENT.revoked, { deviceId: p.deviceId, target: deps.self() });
      deps.changed?.();
    }),
    ipc.on('devices:permissions', (p) => {
      deps.permissionsChanged(p.deviceId, p.permissions);
      deps.send(DEVICE_EVENT.permissions, { deviceId: p.deviceId, target: deps.self(), permissions: p.permissions });
      deps.changed?.();
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
