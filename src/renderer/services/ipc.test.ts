import { describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { createEngineClient } from './engine';

describe('IPC client', () => {
  it('reports no bridge outside the app', async () => {
    const client = createIpcClient(undefined);
    expect(client.available).toBe(false);
    expect(await client.invoke('voice-beta:status')).toMatchObject({ ok: false, code: 'no_bridge' });
    expect(typeof client.on('voice-beta:state', () => {})).toBe('function');
  });

  it('passes channel and argument through and returns the answer', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, url: 'http://127.0.0.1:1', token: 't', agent: false, clip: false });
    const client = createIpcClient({ invoke, on: vi.fn() });
    const args = { character: { id: 'male_jarvis', name: 'Jarvis', gender: 'male' as const, prompt: 'p' } };
    const result = await client.invoke('voice-beta:start', args);
    expect(invoke).toHaveBeenCalledWith('voice-beta:start', args);
    expect(result).toMatchObject({ ok: true, token: 't' });
  });

  it('turns a refused channel into not_allowed and a thrown handler into ipc_failed', async () => {
    const refused = createIpcClient({ invoke: vi.fn().mockRejectedValue(new Error("No handler registered for 'voice-beta:status' (blocked by preload allowlist, invoke)")), on: vi.fn() });
    expect(await refused.invoke('voice-beta:status')).toMatchObject({ ok: false, code: 'not_allowed' });
    const broken = createIpcClient({ invoke: vi.fn().mockRejectedValue(new Error('boom')), on: vi.fn() });
    expect(await broken.invoke('voice-beta:hangup')).toMatchObject({ ok: false, code: 'ipc_failed', message: 'boom' });
  });

  it('an empty answer is a failure', async () => {
    const client = createIpcClient({ invoke: vi.fn().mockResolvedValue(undefined), on: vi.fn() });
    expect(await client.invoke('voice-beta:status')).toMatchObject({ ok: false, code: 'empty' });
  });

  it('subscribes, filters non-object payloads and unsubscribes', () => {
    let handler: ((payload: unknown) => void) | null = null;
    const off = vi.fn();
    const on = vi.fn((_channel: string, cb: (payload: unknown) => void) => {
      handler = cb;
      return off;
    });
    const client = createIpcClient({ invoke: vi.fn(), on });
    const seen: unknown[] = [];
    const unsubscribe = client.on('voice-beta:state', (p) => seen.push(p));
    handler!({ state: 'ready', error: null });
    handler!('nonsense');
    expect(seen).toEqual([{ state: 'ready', error: null }]);
    unsubscribe();
    expect(off).toHaveBeenCalled();
  });
});

describe('engine client', () => {
  it('posts to the engine with the token header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, stopped: true })));
    const engine = createEngineClient({ url: 'http://127.0.0.1:9', token: 'secret' }, fetchImpl);
    expect(await engine.interrupt()).toEqual({ ok: true, stopped: true });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:9/beta/interrupt');
    expect(init.method).toBe('POST');
    expect(init.headers['x-jarvis-voice-token']).toBe('secret');
    await engine.toolResult('abc', false, 'no');
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ id: 'abc', ok: false, text: 'no' });
    await engine.turn('start');
    expect(fetchImpl.mock.calls[2][0]).toBe('http://127.0.0.1:9/beta/turn');
    // Verified completion: a request only handed on carries checked:false; otherwise nothing is added.
    await engine.toolResult('def', true, 'Handed it to their browser.', undefined, false);
    expect(JSON.parse(fetchImpl.mock.calls[3][1].body)).toEqual({ id: 'def', ok: true, text: 'Handed it to their browser.', checked: false });
    await engine.toolResult('ghi', true, 'Saved.', undefined, true);
    expect(JSON.parse(fetchImpl.mock.calls[4][1].body)).toEqual({ id: 'ghi', ok: true, text: 'Saved.' });
  });

  it('returns null when the engine cannot be reached', async () => {
    const engine = createEngineClient({ url: 'http://127.0.0.1:9', token: 't' }, vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    expect(await engine.interrupt()).toBeNull();
  });
});
