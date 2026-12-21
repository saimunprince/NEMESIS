import { describe, expect, it } from 'vitest';
import { argsLine, consoleAsText, createConsoleStore, filterLines, MAX_CONSOLE, shorten } from './consoleLog';
import type { ProblemItem } from '../types/ipc';

const problem = (over: Partial<ProblemItem> = {}): ProblemItem => ({
  id: 1,
  kind: 'error',
  source: 'engine',
  title: 'Gemini 429 RESOURCE_EXHAUSTED',
  detail: '',
  where: 'jarvis_voice/brain.py:12',
  why: 'The AI provider refused: the free quota or rate limit is used up.',
  fix: '',
  asks: [],
  count: 1,
  firstAt: 5000,
  lastAt: 5000,
  ...over,
});

describe('console store', () => {
  it('keeps a bounded ring of the newest lines', () => {
    const store = createConsoleStore(3, () => 0);
    for (let i = 1; i <= 5; i += 1) store.add({ level: 'info', kind: 'note', text: `line ${i}`, at: i });
    expect(store.entries().map((l) => l.text)).toEqual(['line 3', 'line 4', 'line 5']);
    expect(MAX_CONSOLE).toBe(500);
    store.clear();
    expect(store.entries()).toHaveLength(0);
  });

  it('masks every text it is given', () => {
    const store = createConsoleStore(10, () => 0);
    store.add({ level: 'error', kind: 'note', text: 'failed for someone@example.com', args: 'path=/home/prince/x.txt', detail: 'key=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', at: 1 });
    const [line] = store.entries();
    expect(line.text).toBe('failed for <email>');
    expect(line.args).toBe('path=/home/<user>/x.txt');
    expect(line.detail).not.toContain('AbCdEfGh');
  });

  it('turns a tool call into a start line with its arguments and an end line with its result', () => {
    const store = createConsoleStore(10, () => 0);
    store.recordAction({ type: 'tool-start', id: 't1', label: 'Running a command', tool: 'run_command', args: 'command=ls -la', at: 10 });
    store.recordAction({ type: 'tool-start', id: 't1', label: 'Running a command', tool: 'run_command', at: 11 });
    store.recordAction({ type: 'tool-done', id: 't1', ok: true, ms: 1500, result: 'total 8' }, 12);
    store.recordAction({ type: 'tool-start', id: 't2', label: 'Opening', tool: 'open_app', at: 13 });
    store.recordAction({ type: 'tool-done', id: 't2', ok: false, result: 'No such app' }, 14);
    const lines = store.entries();
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({ level: 'info', kind: 'tool', text: '▶ Running a command · run_command', args: 'command=ls -la' });
    expect(lines[1]).toMatchObject({ level: 'ok', text: '✓ Running a command · run_command (1.5 s)', detail: 'total 8', excerpt: true });
    expect(lines[3]).toMatchObject({ level: 'error', text: '✗ Opening · open_app', detail: 'No such app' });
    expect(lines[3].excerpt).toBeFalsy();
  });

  it('reports an app tool once: its summary line, not a second end line for the same call', () => {
    const store = createConsoleStore(10, () => 0);
    store.recordAction({ type: 'tool-start', id: 'e1', label: 'Noting a follow-up', tool: 'follow_up', at: 1 });
    store.recordAction({ type: 'tool-summary', id: 'p1', tool: 'follow_up', label: 'Noting a follow-up', ok: false, summary: '', reason: 'Memory is paused', at: 2 });
    store.recordAction({ type: 'tool-done', id: 'e1', ok: false, ms: 31, result: 'Memory is paused' }, 3);
    const lines = store.entries();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ level: 'error', text: '✗ Noting a follow-up · follow_up', detail: 'Memory is paused' });
  });

  it('records turns, engine changes and errors such as a 429, without what was said', () => {
    const store = createConsoleStore(20, () => 0);
    store.recordAction({ type: 'engine', state: 'ready' }, 1);
    store.recordAction({ type: 'engine', state: 'ready' }, 2);
    store.recordAction({ type: 'user-typed', id: 'u', text: 'my secret plan', at: 3 });
    store.recordAction({ type: 'thinking', text: 'Hmm' }, 4);
    store.recordAction({ type: 'thinking', text: 'more' }, 5);
    store.recordAction({ type: 'error', id: 'e', text: 'The brain refused', detail: 'gemini · 429 rate limit', at: 6 });
    store.recordAction({ type: 'turn-idle' }, 7);
    const texts = store.entries().map((l) => l.text);
    expect(texts).toEqual(['Engine: ready', 'Turn started (typed message)', 'Brain is thinking', 'The brain refused', 'Turn finished']);
    expect(JSON.stringify(store.entries())).not.toContain('secret plan');
    expect(store.entries()[3]).toMatchObject({ level: 'error', detail: 'gemini · 429 rate limit' });
  });

  it('adds problems once, again when counted again, in time order, and skips tool failures', () => {
    let clock = 1000;
    const store = createConsoleStore(20, () => clock);
    clock = 9000;
    store.add({ level: 'info', kind: 'note', text: 'later line', at: 8000 });
    store.recordProblem(problem());
    store.recordProblem(problem());
    store.recordProblem(problem({ id: 2, source: 'tool', title: 'open_app failed' }));
    store.recordProblem(problem({ id: 3, lastAt: 500 }));
    expect(store.entries().map((l) => l.text)).toEqual(['Problem [engine]: Gemini 429 RESOURCE_EXHAUSTED', 'later line']);
    expect(store.entries()[0].detail).toMatch(/rate limit is used up\. · jarvis_voice\/brain\.py:12$/);
    store.recordProblem(problem({ count: 2, lastAt: 8500 }));
    expect(store.entries()[2].text).toBe('Problem [engine]: Gemini 429 RESOURCE_EXHAUSTED (×2)');
  });

  it('records approvals', () => {
    const store = createConsoleStore(10, () => 0);
    store.recordApproval('Delete 3 files in /home/prince/tmp', 1);
    store.recordApprovalClosed(2);
    expect(store.entries()[0]).toMatchObject({ kind: 'approval', text: 'Asked for your approval', detail: 'Delete 3 files in /home/<user>/tmp' });
    expect(store.entries()[1].text).toBe('Approval question closed');
  });

  it('filters and copies as plain text', () => {
    const store = createConsoleStore(10, () => 0);
    store.add({ level: 'info', kind: 'turn', text: 'Turn started', at: 1 });
    store.add({ level: 'ok', kind: 'tool', text: '✓ Search', args: 'query=weather', detail: 'Sunny', excerpt: true, at: 2 });
    store.add({ level: 'warn', kind: 'link', text: 'Disconnected', at: 3 });
    expect(filterLines(store.entries(), 'tools').map((l) => l.text)).toEqual(['✓ Search']);
    expect(filterLines(store.entries(), 'errors').map((l) => l.text)).toEqual(['Disconnected']);
    const text = consoleAsText(filterLines(store.entries(), 'tools'));
    expect(text).toMatch(/OK {4}✓ Search\n {4}\$ query=weather\n {4}excerpt: Sunny$/);
  });
});

describe('argument lines', () => {
  it('lists arguments, hiding secrets and typed text', () => {
    expect(argsLine('run_command', { command: 'git status', cwd: '/home/prince/app' })).toBe('command=git status cwd=/home/<user>/app');
    expect(argsLine('login', { user: 'me', password: 'hunter2' })).toBe('user=me password=<hidden>');
    expect(argsLine('save_note', { title: 'Shop', text: 'buy milk' })).toBe('title=Shop text=8 chars');
    expect(argsLine('fetch', { url: 'https://example.com/a/b?token=zzz' })).toBe('url=example.com/a/b');
  });

  it('uses the action-trail line for screen and browser steps (typed text by its length only)', () => {
    expect(argsLine('type', { text: 'secret123' })).toBe('9 characters');
    expect(argsLine('left_click', { target: 'Save button' })).toBe('Save button');
  });

  it('cuts long arguments and handles odd input', () => {
    expect(argsLine('x', undefined)).toBe('');
    expect(argsLine('x', 'plain words')).toBe('plain words');
    expect(argsLine('x', { q: 'a'.repeat(300) }).length).toBeLessThanOrEqual(120);
    expect(shorten({ a: 1 }, 50)).toBe('{"a":1}');
  });
});
