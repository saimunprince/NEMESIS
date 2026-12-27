import { describe, expect, it, vi } from 'vitest';
import { DEVICE_EVENT, routeMessage, wireDeviceEvents } from './deviceGate';
import { EVENT } from './remoteLink';

// The trusted-device gate on the channel (S03 / S04): nothing reaches the call code without the
// main process's check, and what main says goes back to the phone.

function rig(answers: Record<string, unknown>) {
  const sent: [string, unknown][] = [];
  const handled: [string, unknown, unknown][] = [];
  const invoke = vi.fn(async (channel: string) => answers[channel]);
  const deps = {
    self: 'pc-1',
    ipc: { invoke } as never,
    send: (event: string, payload: unknown) => {
      sent.push([event, payload]);
      return true;
    },
    handle: async (event: string, payload: unknown, device?: unknown) => {
      handled.push([event, payload, device]);
    },
  };
  return { deps, sent, handled, invoke };
}

describe('signed requests', () => {
  it('a request that passed is handed over with its device; the body is the checked one', async () => {
    const r = rig({ 'devices:verify': { ok: true, deviceId: 'dev-1', kind: 'offer', body: { target: 'pc-1', callId: 'c1', sdp: 'v=0' }, permissions: ['talk', 'progress'] } });
    await routeMessage(DEVICE_EVENT.request, { anything: 1 }, r.deps);
    expect(r.invoke).toHaveBeenCalledWith('devices:verify', { envelope: { anything: 1 }, target: 'pc-1' });
    expect(r.handled).toEqual([[EVENT.offer, { target: 'pc-1', callId: 'c1', sdp: 'v=0' }, { id: 'dev-1', permissions: ['talk', 'progress'] }]]);
    expect(r.sent).toEqual([]);
  });

  it('a refused request reaches nothing, and the phone is told why', async () => {
    const r = rig({ 'devices:verify': { ok: false, code: 'replayed', deviceId: 'dev-1', kind: 'ice', counter: 7 } });
    await routeMessage(DEVICE_EVENT.request, {}, r.deps);
    expect(r.handled).toEqual([]);
    expect(r.sent).toEqual([[DEVICE_EVENT.refused, { deviceId: 'dev-1', target: 'pc-1', code: 'replayed', kind: 'ice', counter: 7 }]]);
  });

  it('a request for another PC is not answered', async () => {
    const r = rig({ 'devices:verify': { ok: false, code: 'wrong_target' } });
    await routeMessage(DEVICE_EVENT.request, {}, r.deps);
    expect(r.sent).toEqual([]);
    expect(r.handled).toEqual([]);
  });

  it('a session start is answered with the session; an approval with its result', async () => {
    const r = rig({ 'devices:verify': { ok: true, deviceId: 'dev-1', kind: 'session', body: { target: 'pc-1' }, permissions: ['talk'], session: { id: 'S'.repeat(22), expiresAt: 99 } } });
    await routeMessage(DEVICE_EVENT.request, {}, r.deps);
    expect(r.sent).toEqual([[DEVICE_EVENT.session, { deviceId: 'dev-1', target: 'pc-1', sessionId: 'S'.repeat(22), expiresAt: 99, permissions: ['talk'] }]]);
    const a = rig({ 'devices:verify': { ok: true, deviceId: 'dev-1', kind: 'approve', approvalId: 'a'.repeat(32), answer: { ok: false, code: 'unknown_approval' } } });
    await routeMessage(DEVICE_EVENT.request, {}, a.deps);
    expect(a.sent).toEqual([[DEVICE_EVENT.approveResult, { deviceId: 'dev-1', target: 'pc-1', approvalId: 'a'.repeat(32), ok: false, code: 'unknown_approval' }]]);
    expect(a.handled).toEqual([]);
  });

  it('conversation and character requests map onto the call code\'s messages', async () => {
    const chat = rig({ 'devices:verify': { ok: true, deviceId: 'd', kind: 'chat', body: { target: 'pc-1', action: 'new' }, permissions: ['talk'] } });
    await routeMessage(DEVICE_EVENT.request, {}, chat.deps);
    const character = rig({ 'devices:verify': { ok: true, deviceId: 'd', kind: 'character', body: { target: 'pc-1', characterId: 'x' }, permissions: ['settings'] } });
    await routeMessage(DEVICE_EVENT.request, {}, character.deps);
    expect(chat.handled[0][0]).toBe(EVENT.session);
    expect(character.handled[0][0]).toBe(EVENT.settings);
  });

  it('an unsigned message is handed over without a device (so nothing is acted on)', async () => {
    const r = rig({});
    await routeMessage(EVENT.offer, { callId: 'c1' }, r.deps);
    expect(r.invoke).not.toHaveBeenCalled();
    expect(r.handled).toEqual([[EVENT.offer, { callId: 'c1' }, undefined]]);
  });
});

describe('enrolment', () => {
  it('the PC nonce goes back to the phone', async () => {
    const r = rig({ 'devices:enrol-begin': { ok: true, reply: { deviceId: 'dev-1', target: 'pc-1', nonce: 'N'.repeat(22) }, code: '123456' } });
    await routeMessage(DEVICE_EVENT.enrol, { type: 'enrol' }, r.deps);
    expect(r.invoke).toHaveBeenCalledWith('devices:enrol-begin', { request: { type: 'enrol' }, target: 'pc-1' });
    // The code itself never goes on the channel: the user reads it on each screen.
    expect(r.sent).toEqual([[DEVICE_EVENT.enrolReply, { deviceId: 'dev-1', target: 'pc-1', nonce: 'N'.repeat(22) }]]);
  });

  it('a refusal (locked, signed out) is told to the phone; another PC\'s enrolment is not answered', async () => {
    const locked = rig({ 'devices:enrol-begin': { ok: false, code: 'locked', deviceId: 'dev-1' } });
    await routeMessage(DEVICE_EVENT.enrol, {}, locked.deps);
    expect(locked.sent).toEqual([[DEVICE_EVENT.enrolRefused, { deviceId: 'dev-1', target: 'pc-1', code: 'locked' }]]);
    const other = rig({ 'devices:enrol-begin': { ok: false, code: 'wrong_target' } });
    await routeMessage(DEVICE_EVENT.enrol, {}, other.deps);
    expect(other.sent).toEqual([]);
  });
});

describe("main's device events", () => {
  it('are passed on to the phone; revoke and a lost talk permission reach the call', () => {
    const listeners: Record<string, (p: unknown) => void> = {};
    const ipc = { on: (channel: string, cb: (p: unknown) => void) => ((listeners[channel] = cb), () => delete listeners[channel]) } as never;
    const sent: [string, unknown][] = [];
    const revoked = vi.fn();
    const permissionsChanged = vi.fn();
    const off = wireDeviceEvents(ipc, { self: () => 'pc-1', send: (e, p) => (sent.push([e, p]), true), revoked, permissionsChanged });
    listeners['devices:enrolled']({ deviceId: 'd', target: 'pc-1', permissions: ['talk', 'progress'] });
    listeners['devices:enrol-refused']({ deviceId: 'd', target: 'pc-1', code: 'rejected' });
    listeners['devices:revoked']({ deviceId: 'd' });
    listeners['devices:permissions']({ deviceId: 'd', permissions: ['progress'] });
    expect(revoked).toHaveBeenCalledWith('d');
    expect(permissionsChanged).toHaveBeenCalledWith('d', ['progress']);
    expect(sent.map(([e]) => e)).toEqual([DEVICE_EVENT.enrolled, DEVICE_EVENT.enrolRefused, DEVICE_EVENT.revoked, DEVICE_EVENT.permissions]);
    off();
    expect(Object.keys(listeners)).toEqual([]);
  });
});

describe('to-dos and notes from a linked phone (R14)', () => {
  const change = { kind: 'todo', reqId: 'r-1', op: 'add', title: 'Buy milk' } as const;
  const verified = { 'devices:verify': { ok: true, deviceId: 'dev-1', kind: 'todo', permissions: ['talk'], change } };

  it('only the change the main process checked is written, and the phone is told how it went', async () => {
    const written: unknown[] = [];
    const r = rig(verified);
    await routeMessage(DEVICE_EVENT.request, { anything: 1 }, { ...r.deps, change: async (c) => { written.push(c); return true; } });
    expect(written).toEqual([change]);
    expect(r.sent).toEqual([[DEVICE_EVENT.dataResult, { deviceId: 'dev-1', target: 'pc-1', reqId: 'r-1', ok: true, code: '' }]]);
    expect(r.handled).toEqual([]);
  });

  it('a write that fails or throws is answered as failed; without a writer nothing is written', async () => {
    for (const writer of [async () => false, async () => { throw new Error('store down'); }]) {
      const r = rig(verified);
      await routeMessage(DEVICE_EVENT.request, {}, { ...r.deps, change: writer });
      expect(r.sent).toEqual([[DEVICE_EVENT.dataResult, { deviceId: 'dev-1', target: 'pc-1', reqId: 'r-1', ok: false, code: 'failed' }]]);
    }
    const none = rig(verified);
    await routeMessage(DEVICE_EVENT.request, {}, none.deps);
    expect(none.sent).toEqual([[DEVICE_EVENT.dataResult, { deviceId: 'dev-1', target: 'pc-1', reqId: 'r-1', ok: false, code: 'not_supported' }]]);
  });

  it('a request the gate refused writes nothing', async () => {
    const written: unknown[] = [];
    for (const code of ['unknown_device', 'bad_signature', 'revoked', 'not_permitted', 'replayed', 'bad_request']) {
      const r = rig({ 'devices:verify': { ok: false, code, deviceId: 'dev-1', kind: 'todo', counter: 3 } });
      await routeMessage(DEVICE_EVENT.request, { kind: 'todo', body: { op: 'add', title: 'x' } }, { ...r.deps, change: async (c) => { written.push(c); return true; } });
      expect(r.sent).toEqual([[DEVICE_EVENT.refused, { deviceId: 'dev-1', target: 'pc-1', code, kind: 'todo', counter: 3 }]]);
    }
    // A to-do sent as a plain channel message (no signed request) never reaches the writer.
    const plain = rig({});
    await routeMessage('device-data', { op: 'add', title: 'x' }, { ...plain.deps, change: async (c) => { written.push(c); return true; } });
    expect(written).toEqual([]);
  });
});
