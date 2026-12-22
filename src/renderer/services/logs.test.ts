import { describe, expect, it } from 'vitest';
import { createLogStore, logsAsText, redact } from './logs';

describe('log redaction', () => {
  it('hides keys, tokens, mail addresses and the user folder name', () => {
    expect(redact('key sk-abcdefgh12345678 failed')).not.toContain('abcdefgh');
    expect(redact('AIzaSyA1234567890abcdefghij')).toBe('<google-key>');
    expect(redact('Authorization: Bearer abc.def.ghi-123456')).not.toContain('abc.def');
    expect(redact('GET /v1?api_key=topsecretvalue&x=1')).toBe('GET /v1?api_key=<redacted>&x=1');
    expect(redact('password="hunter2secret"')).not.toContain('hunter2');
    expect(redact('token 0123456789abcdef0123456789abcdef0123 end')).toBe('token <redacted> end');
    expect(redact('cookie=abcdef123456; session_id: zzzz9999')).toBe('cookie=<redacted>; session_id: <redacted>');
    expect(redact('mail me@example.com now')).toBe('mail <email> now');
    expect(redact('C:\\Users\\alex\\AppData\\x.json')).toBe('C:\\Users\\<user>\\AppData\\x.json');
    expect(redact('/home/alex/.config/x')).toBe('/home/<user>/.config/x');
    expect(redact('The engine did not start.')).toBe('The engine did not start.');
  });

  it('cuts very long text', () => {
    expect(redact('word '.repeat(400)).length).toBeLessThanOrEqual(400);
  });
});

describe('log store', () => {
  it('keeps only the newest lines', () => {
    const store = createLogStore(3);
    for (let i = 1; i <= 5; i += 1) store.add('info', `line ${i}`, undefined, i);
    expect(store.entries().map((e) => e.text)).toEqual(['line 3', 'line 4', 'line 5']);
  });

  it('tells listeners, and stops after unsubscribe', () => {
    const store = createLogStore();
    let calls = 0;
    const off = store.subscribe(() => (calls += 1));
    store.add('info', 'one');
    off();
    store.add('info', 'two');
    expect(calls).toBe(1);
  });

  it('never records what was typed or spoken, only its length', () => {
    const store = createLogStore();
    store.recordAction({ type: 'user-typed', id: 'u1', text: 'my card number is 4111', at: 5 });
    store.recordAction({ type: 'user-transcript', id: 'u2', text: 'secret plan', at: 6 });
    store.recordAction({ type: 'reply-text', id: 'a1', text: 'the answer is private', at: 7 });
    const text = logsAsText(store.entries());
    expect(text).not.toContain('4111');
    expect(text).not.toContain('secret plan');
    expect(text).not.toContain('private');
    expect(store.entries()).toHaveLength(2);
    expect(store.entries()[0].meta).toEqual({ characters: '22' });
  });

  it('logs a tool by its label, without its target or result', () => {
    const store = createLogStore();
    store.recordAction({ type: 'tool-start', id: 't1', label: 'Reading a file', tool: 'read_file', target: 'C:\\secret\\passwords.txt', at: 1 });
    store.recordAction({ type: 'tool-done', id: 't1', ok: true, ms: 420 });
    store.recordAction({ type: 'tool-summary', id: 's1', tool: 'remember', label: 'Saving to memory', ok: true, summary: 'Saved: PIN is 9911', at: 3 });
    const [start, done, summary] = store.entries();
    expect(start).toMatchObject({ level: 'tool', text: 'Started: Reading a file', meta: { tool: 'read_file' } });
    expect(done).toMatchObject({ level: 'success', text: 'Finished: Reading a file', meta: { ms: '420' } });
    expect(summary).toMatchObject({ level: 'success', text: 'Finished: Saving to memory' });
    const text = logsAsText(store.entries());
    expect(text).not.toContain('passwords');
    expect(text).not.toContain('9911');
  });

  it('redacts error details and skips a repeated engine state', () => {
    const store = createLogStore();
    store.recordAction({ type: 'engine', state: 'ready' });
    store.recordAction({ type: 'engine', state: 'ready' });
    store.recordAction({ type: 'error', id: 'e', text: 'The brain refused the key', detail: 'HTTP 401 for key=sk-live-abcdefgh1234', at: 9 });
    expect(store.entries()).toHaveLength(2);
    expect(store.entries()[1]).toMatchObject({ level: 'error', meta: { detail: 'HTTP 401 for key=<openai-key>' } });
  });

  it('writes lines as time, level, text and indented details', () => {
    const store = createLogStore();
    store.add('warning', 'Disconnected', { reason: 'idle' }, new Date(2026, 11, 8, 9, 5, 7).getTime());
    expect(logsAsText(store.entries())).toBe('[09:05:07] WARNING Disconnected\n    reason: idle');
  });
});
