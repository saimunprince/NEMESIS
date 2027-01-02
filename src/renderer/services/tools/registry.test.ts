import { describe, expect, it, vi } from 'vitest';
import { createIpcClient } from '../ipc';
import { fakeBridge } from '../../test/fakes';
import { ALL_TOOLS, createToolRegistry } from './registry';
import { validateArgs } from './validate';
import { tokenSubject } from './dataStore';
import { parseDue } from './todos';
import type { ToolSpec } from './types';

function make(answers: Record<string, unknown> = {}, fetchImpl = vi.fn(async () => new Response('[]'))) {
  const ipc = fakeBridge(answers);
  const registry = createToolRegistry({ ipc: createIpcClient(ipc.bridge), fetchImpl, now: () => 1 });
  return { ipc, registry, fetchImpl };
}

const STORE = {
  'jarvis-cloud-supabase-config': { url: 'http://127.0.0.1:5555', anonKey: 'anon' },
  // A local, unsigned token whose `sub` is user-1.
  'jarvis-cloud-token': { success: true, token: `x.${btoa(JSON.stringify({ sub: 'user-1' }))}.local`, local: true },
};

describe('argument validation', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      text: { type: 'string' as const, maxLength: 5 },
      mode: { type: 'string' as const, enum: ['a', 'b'] },
      n: { type: 'integer' as const, minimum: 1, maximum: 3 },
      flag: { type: 'boolean' as const },
    },
    required: ['text'],
  };

  it('accepts good arguments, trims text and reads whole-number strings', () => {
    expect(validateArgs(schema, { text: ' hi ', n: '2', flag: true })).toEqual({ ok: true, args: { text: 'hi', n: 2, flag: true } });
  });

  it('refuses missing, unknown, mistyped, out-of-range and non-object arguments', () => {
    expect(validateArgs(schema, {})).toMatchObject({ ok: false, error: '"text" is required.' });
    expect(validateArgs(schema, { text: '   ' })).toMatchObject({ ok: false, error: '"text" is required.' });
    expect(validateArgs(schema, { text: 'a', extra: 1 })).toMatchObject({ ok: false, error: 'Unknown argument "extra".' });
    expect(validateArgs(schema, { text: 5 })).toMatchObject({ ok: false, error: '"text" must be text.' });
    expect(validateArgs(schema, { text: 'toolong' })).toMatchObject({ ok: false });
    expect(validateArgs(schema, { text: 'a', mode: 'c' })).toMatchObject({ ok: false, error: '"mode" must be one of: a, b.' });
    expect(validateArgs(schema, { text: 'a', n: 1.5 })).toMatchObject({ ok: false, error: '"n" must be a whole number.' });
    expect(validateArgs(schema, { text: 'a', n: 9 })).toMatchObject({ ok: false, error: '"n" must be at most 3.' });
    expect(validateArgs(schema, { text: 'a', flag: 'yes' })).toMatchObject({ ok: false, error: '"flag" must be true or false.' });
    expect(validateArgs(schema, [1])).toMatchObject({ ok: false, error: 'Arguments must be an object.' });
  });
});

describe('tool registry', () => {
  it('offers every working tool to the engine (Visual Hub and info panel included), with valid names and object schemas', () => {
    const { registry } = make();
    const defs = registry.definitions();
    const names = defs.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(['remember', 'recall', 'forget', 'follow_up', 'manage_notes', 'manage_tasks', 'web_search', 'take_screenshot', 'clipboard_read', 'clipboard_write', 'send_notification', 'play_media', 'media_control']));
    expect(names).toContain('show_visual');
    expect(names).toContain('open_info_panel');
    expect(names).toContain('show_screen');
    // The engine takes at most 48 (jarvis_voice/config.py MAX_TOOLS); more would be cut off.
    expect(defs.length).toBeLessThanOrEqual(48);
    for (const def of defs) {
      expect(def.name).toMatch(/^[a-z][a-z0-9_]{1,48}$/);
      expect(def.description.length).toBeGreaterThan(10);
      expect(def.description.length).toBeLessThanOrEqual(2000);
      expect(def.parameters.type).toBe('object');
    }
    expect(new Set(ALL_TOOLS.map((t) => t.name)).size).toBe(ALL_TOOLS.length);
  });

  it('remember: sends the fact to memory:remember and reports a short summary', async () => {
    const { ipc, registry } = make({ 'memory:remember': { ok: true, id: 7, message: 'Saved.' } });
    const result = await registry.run('remember', { text: 'Their favourite colour is teal.' });
    expect(ipc.invoke).toHaveBeenCalledWith('memory:remember', { text: 'Their favourite colour is teal.', source: 'voice' });
    expect(result).toMatchObject({ ok: true, text: 'Saved.', summary: 'Saved: Their favourite colour is teal.' });
  });

  it('remember: a refusal from memory comes back as a failure with its reason', async () => {
    const { registry } = make({ 'memory:remember': { ok: false, reason: 'secret_only', message: 'That looks like a password or code, which is never stored.' } });
    const result = await registry.run('remember', { text: 'hunter2' });
    expect(result).toMatchObject({ ok: false, text: 'That looks like a password or code, which is never stored.' });
  });

  it('recall: returns the memory text, or says plainly that nothing matched', async () => {
    const found = make({ 'memory:recall': { ok: true, status: 'FOUND', items: [{ id: 1 }], text: 'Favourite colour: teal.' } });
    expect(await found.registry.run('recall', { query: 'favourite colour' })).toMatchObject({ ok: true, text: 'Favourite colour: teal.', summary: 'Found 1 match for "favourite colour"' });
    expect(found.ipc.invoke).toHaveBeenCalledWith('memory:recall', { query: 'favourite colour', mind: 'voice', purpose: 'answer' });
    const none = make({ 'memory:recall': { ok: true, status: 'NONE', items: [], text: '' } });
    expect(await none.registry.run('recall', { query: 'boat' })).toMatchObject({ ok: true, text: 'Nothing in memory matches "boat".' });
  });

  it('forget: uses memory:forget-query', async () => {
    const { ipc, registry } = make({ 'memory:forget-query': { ok: true, id: 3, forgotten: 'Favourite colour is teal', message: 'Forgotten.' } });
    expect(await registry.run('forget', { query: 'favourite colour' })).toMatchObject({ ok: true, summary: 'Forgot: Favourite colour is teal' });
    expect(ipc.invoke).toHaveBeenCalledWith('memory:forget-query', { query: 'favourite colour', mind: 'voice' });
  });

  it('correct_memory: goes to memory:remember with the old memory named, and reports a refusal plainly (plan I2)', async () => {
    const done = make({ 'memory:remember': { ok: true, id: 9, message: 'Corrected. The older memory "Their favourite colour is teal" is replaced by "Their favourite colour is blue" and kept as history.' } });
    expect(await done.registry.run('correct_memory', { old: 'favourite colour teal', text: 'Their favourite colour is blue' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('kept as history'),
      summary: 'Corrected: Their favourite colour is blue',
    });
    expect(done.ipc.invoke).toHaveBeenCalledWith('memory:remember', { text: 'Their favourite colour is blue', source: 'voice', corrects: 'favourite colour teal' });
    const none = make({ 'memory:remember': { ok: false, reason: 'not_found', message: 'No clear match for the memory to correct, so nothing was changed.' } });
    expect(await none.registry.run('correct_memory', { old: 'boat', text: 'They own a boat' })).toMatchObject({ ok: false, text: expect.stringContaining('nothing was changed'), summary: 'Nothing was corrected' });
    const bad = make();
    expect(await bad.registry.run('correct_memory', { text: 'They own a boat' })).toMatchObject({ ok: false, summary: 'Bad arguments' });
    expect(bad.ipc.invoke).not.toHaveBeenCalled();
  });

  it('bad arguments never reach the main process', async () => {
    const { ipc, registry } = make();
    const result = await registry.run('remember', { text: 42 });
    expect(result).toMatchObject({ ok: false, text: 'remember was called with bad arguments: "text" must be text.' });
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it('an unknown tool and bad Visual Hub arguments get honest answers at once', async () => {
    const { registry } = make();
    expect(await registry.run('remember_face', {})).toMatchObject({ ok: false, text: expect.stringContaining('not available in this interface yet') });
    expect(await registry.run('show_visual', { anything: 1 })).toMatchObject({ ok: false, text: expect.stringContaining('Unknown argument "anything"') });
    expect(await registry.run('../../etc', {})).toMatchObject({ ok: false });
  });

  it('a tool that throws or hangs still answers', async () => {
    const boom: ToolSpec = { name: 'boom', description: 'Throws.', parameters: { type: 'object', properties: {} }, run: async () => { throw new Error('kaput'); } };
    const hang: ToolSpec = { name: 'hang', description: 'Never ends.', parameters: { type: 'object', properties: {} }, run: () => new Promise(() => {}) };
    const ipc = fakeBridge();
    const registry = createToolRegistry({ ipc: createIpcClient(ipc.bridge), tools: [boom, hang], timeoutMs: 20 });
    expect(await registry.run('boom', {})).toMatchObject({ ok: false, text: 'boom did not work: kaput' });
    expect(await registry.run('hang', {})).toMatchObject({ ok: false, text: expect.stringContaining('did not finish in time') });
  });

  it('a missing bridge is a clear failure, not a crash', async () => {
    const registry = createToolRegistry({ ipc: createIpcClient(undefined) });
    expect(await registry.run('remember', { text: 'x' })).toMatchObject({ ok: false, text: 'This page is not running inside the Jarvis app.' });
  });

  it('manage_notes add: posts to the notes table with the user id and returns the new id', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify([{ id: 'abc-123-def', title: 'Shopping' }]), { status: 201 }));
    const { registry } = make(STORE, fetchImpl as never);
    const result = await registry.run('manage_notes', { action: 'add', title: 'Shopping', body: 'milk, eggs' });
    expect(result).toMatchObject({ ok: true, summary: 'Note added: Shopping' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:5555/rest/v1/notes?select=id,title');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ title: 'Shopping', body: 'milk, eggs', user_id: 'user-1' });
    expect((init?.headers as Record<string, string>).apikey).toBe('anon');
  });

  it('manage_notes: refuses an id that is not one, before any request', async () => {
    const fetchImpl = vi.fn();
    const { registry } = make(STORE, fetchImpl as never);
    expect(await registry.run('manage_notes', { action: 'delete', id: 'x&id=neq.0' })).toMatchObject({ ok: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('manage_notes: says so when the store is not running', async () => {
    const { registry } = make({ 'jarvis-cloud-supabase-config': { url: null, anonKey: null } });
    expect(await registry.run('manage_notes', { action: 'list' })).toMatchObject({ ok: false, text: 'The notes and to-do store is not running.' });
  });

  it('manage_tasks complete: patches status and completed_at', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ id: 'task-0001', title: 'Call mum' }])));
    const { registry } = make(STORE, fetchImpl as never);
    expect(await registry.run('manage_tasks', { action: 'complete', id: 'task-0001' })).toMatchObject({ ok: true, text: 'Done: "Call mum".' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/rest/v1/tasks?id=eq.task-0001');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toMatchObject({ status: 'done', completed_at: expect.any(String) });
  });

  it('manage_tasks list: due dates are the user\'s own day and time, not UTC', async () => {
    vi.stubEnv('TZ', 'Asia/Dhaka');
    try {
      const day = parseDue('2027-01-05');
      expect(day).toEqual({ dueAt: '2027-01-04T18:00:00.000Z', allDay: true });
      const rows = [
        { id: 'task-0001', title: 'Pay rent', due_at: day?.dueAt, all_day: true, status: 'open' },
        { id: 'task-0002', title: 'Call mum', due_at: '2027-01-05T12:30:00.000Z', all_day: false, status: 'open' },
        { id: 'task-0003', title: 'Read', due_at: null, all_day: false, status: 'open' },
      ];
      const { registry } = make(STORE, vi.fn(async () => new Response(JSON.stringify(rows))) as never);
      const { text } = await registry.run('manage_tasks', { action: 'list' });
      expect(text).toContain('Pay rent (due 2027-01-05)');
      expect(text).toContain('Call mum (due 2027-01-05 18:30)');
      expect(text).toMatch(/Read$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('manage_tasks: a store error is reported', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: 'boom' }), { status: 500 }));
    const { registry } = make(STORE, fetchImpl as never);
    expect(await registry.run('manage_tasks', { action: 'list' })).toMatchObject({ ok: false, text: 'To-dos could not be read: 500: boom' });
  });

  it('take_screenshot: passes the picture through for the brain', async () => {
    const { registry } = make({ 'desktop-screenshot': { success: true, data: 'AAAA', mimeType: 'image/jpeg', resolution: { width: 1280, height: 720 } } });
    expect(await registry.run('take_screenshot', {})).toMatchObject({ ok: true, image: { data: 'AAAA', mimeType: 'image/jpeg' } });
  });

  it('web_search and media failures carry the main process message', async () => {
    const { registry } = make({ 'voice-beta:web-search': { ok: false, code: 'search_key', text: 'No key for search.' }, 'media:play': { ok: false, code: 'LOCKED', error: 'Jarvis is locked right now.' } });
    expect(await registry.run('web_search', { query: 'weather' })).toMatchObject({ ok: false, text: 'No key for search.' });
    expect(await registry.run('play_media', { query: 'lofi' })).toMatchObject({ ok: false, text: 'Jarvis is locked right now.' });
    expect(await registry.run('play_media', {})).toMatchObject({ ok: false, text: 'Give a "query" (what to play) or a "url".' });
  });

  it('play_media: a link handed to the browser is marked as not checked (said as asked, not done)', async () => {
    const { registry } = make({ 'media:play': { ok: true, playing: { title: 'Lofi', platform: 'YouTube' } } });
    const result = await registry.run('play_media', { query: 'lofi' });
    expect(result).toMatchObject({ ok: true, checked: false, text: 'Handed "Lofi" on YouTube to their browser to open.' });
  });

  it('helpers: token subject and due dates', () => {
    expect(tokenSubject(`a.${btoa(JSON.stringify({ sub: 'u9' }))}.b`)).toBe('u9');
    expect(tokenSubject('garbage')).toBeNull();
    expect(parseDue('2026-12-24')).toMatchObject({ allDay: true });
    expect(parseDue('not a date')).toBeNull();
    expect(parseDue('2026-02-31')).toBeNull();
  });
});
