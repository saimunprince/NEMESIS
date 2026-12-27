import { describe, expect, it } from 'vitest';
import { makeSignedSend } from './signedSend';

// R14: what this PC tells a phone is signed by the main process before it goes on the channel.

function rig(sign: (args: { event: string; payload: Record<string, unknown>; pc: string }) => Promise<unknown>) {
  const sent: [string, unknown][] = [];
  const asked: unknown[] = [];
  let joined = true;
  const send = makeSignedSend({
    ipc: { invoke: (async (_channel: string, args: never) => { asked.push(args); return sign(args); }) as never },
    self: () => 'pc-1',
    send: (event, payload) => { sent.push([event, payload]); return true; },
    ready: () => joined,
  });
  return { send, sent, asked, setJoined: (v: boolean) => { joined = v; } };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('makeSignedSend', () => {
  it('sends the signed payload the main process returned, for this PC', async () => {
    const r = rig(async ({ payload }) => ({ ok: true, payload: { ...payload, pcSig: { v: 1 } } }));
    expect(r.send('earbud-answer', { callId: 'c1', sdp: 'v=0' })).toBe(true);
    await settle();
    expect(r.asked).toEqual([{ event: 'earbud-answer', payload: { callId: 'c1', sdp: 'v=0' }, pc: 'pc-1' }]);
    expect(r.sent).toEqual([['earbud-answer', { callId: 'c1', sdp: 'v=0', pcSig: { v: 1 } }]]);
  });

  it('keeps the order even when an earlier signature takes longer', async () => {
    const r = rig(async ({ event, payload }) => {
      await new Promise((resolve) => setTimeout(resolve, event === 'earbud-answer' ? 10 : 0));
      return { ok: true, payload: { ...payload, pcSig: {} } };
    });
    r.send('earbud-answer', { n: 1 });
    r.send('earbud-ice', { n: 2 });
    r.send('earbud-state', { n: 3 });
    await settle();
    expect(r.sent.map(([event]) => event)).toEqual(['earbud-answer', 'earbud-ice', 'earbud-state']);
  });

  it('a channel that is not joined sends nothing and asks for no signature', async () => {
    const r = rig(async () => ({ ok: true, payload: {} }));
    r.setJoined(false);
    expect(r.send('earbud-state', { phase: 'idle' })).toBe(false);
    await settle();
    expect(r.asked).toEqual([]);
    expect(r.sent).toEqual([]);
  });

  it('when the main process cannot sign, the message goes out as it is (a phone that holds the key ignores it)', async () => {
    for (const answer of [{ ok: false, code: 'secure_storage_unprotected' }, null, { ok: true }, { ok: true, payload: 'x' }]) {
      const r = rig(async () => answer);
      r.send('device-revoked', { deviceId: 'd', target: 'pc-1' });
      await settle();
      expect(r.sent).toEqual([['device-revoked', { deviceId: 'd', target: 'pc-1' }]]);
    }
    const thrown = rig(async () => { throw new Error('no bridge'); });
    thrown.send('device-revoked', { deviceId: 'd' });
    thrown.send('earbud-hangup', { callId: 'c' });
    await settle();
    expect(thrown.sent.map(([event]) => event)).toEqual(['device-revoked', 'earbud-hangup']);
  });
});
