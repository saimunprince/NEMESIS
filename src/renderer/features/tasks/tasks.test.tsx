import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { setLanguage } from '../../i18n';
import { fakeBridge } from '../../test/fakes';
import { TasksPanel } from '../panels/Panels';
import type { TaskSummary } from '../../types/ipc';
import { actionsFor, runTaskCommand, stepMark, taskLine } from './logic';

const task = (patch: Partial<TaskSummary>): TaskSummary => ({ id: 't1', agent: 'researcher', goal: 'Compare laptops', status: 'running', progress: 'step 2 of 5', question: '', result: '', ...patch });

describe('task logic', () => {
  it('offers the right buttons per state', () => {
    expect(actionsFor({ status: 'running' })).toEqual(['pause', 'cancel']);
    expect(actionsFor({ status: 'paused' })).toEqual(['resume', 'cancel']);
    expect(actionsFor({ status: 'needs_input' })).toEqual(['cancel']);
    expect(actionsFor({ status: 'done' })).toEqual([]);
  });

  it('picks the line and step marks', () => {
    expect(taskLine(task({ status: 'needs_input', question: 'Which budget?' }))).toBe('Which budget?');
    expect(taskLine(task({ status: 'done', result: 'Found 3' }))).toBe('Found 3');
    expect(stepMark('started')).toBe('now');
    expect(stepMark('whatever')).toBe('todo');
  });

  it('says why a task paused at its own token or cost limit, in English and Bangla (plan I13)', () => {
    expect(taskLine(task({ status: 'paused', reason: 'budget_tokens' }))).toBe('Paused at its token limit. Its progress is kept; Resume gives it the same amount again.');
    expect(taskLine(task({ status: 'paused', reason: 'budget_cost' }))).toMatch(/^Paused at its cost limit\./);
    // A pause the user asked for keeps showing the progress.
    expect(taskLine(task({ status: 'paused', reason: '' }))).toBe('step 2 of 5');
    setLanguage('bn');
    try {
      expect(taskLine(task({ status: 'paused', reason: 'budget_tokens' }))).toMatch(/^টোকেনের সীমায় পৌঁছে থেমেছে/);
    } finally {
      setLanguage('en');
    }
  });

  it('sends commands and reports failures; an empty reply is not sent', async () => {
    const ipc = fakeBridge({ 'voice-beta:tasks': { ok: false, code: 'engine_off' } });
    const client = createIpcClient(ipc.bridge);
    expect(await runTaskCommand(client, { action: 'steer', id: 't1', note: '  ' })).toEqual({ ok: false, error: 'empty' });
    expect(ipc.invoke).not.toHaveBeenCalled();
    expect(await runTaskCommand(client, { action: 'pause', id: 't1' })).toMatchObject({ ok: false, error: 'engine_off' });
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:tasks', { action: 'pause', id: 't1' });
  });
});

describe('task panel', () => {
  it('Pause sends the command and hands the updated task back', async () => {
    const user = userEvent.setup();
    const paused = task({ status: 'paused' });
    const ipc = fakeBridge({ 'voice-beta:tasks': { ok: true, task: paused } });
    const onTask = vi.fn();
    render(<TasksPanel tasks={{ status: 'ready', value: [task({ steps: [{ text: 'Search shops', status: 'done' }] })] }} ipc={createIpcClient(ipc.bridge)} onTask={onTask} />);
    await user.click(screen.getByRole('button', { name: /Compare laptops/ }));
    expect(screen.getByText('Search shops')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:tasks', { action: 'pause', id: 't1' });
    expect(onTask).toHaveBeenCalledWith(paused);
  });

  it('a task that needs you opens with an answer box', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'voice-beta:tasks': { ok: true, task: task({ status: 'running' }) } });
    render(<TasksPanel tasks={{ status: 'ready', value: [task({ status: 'needs_input', question: 'Which budget?' })] }} ipc={createIpcClient(ipc.bridge)} />);
    expect(screen.getByText('Which budget?')).toBeTruthy();
    await user.type(screen.getByLabelText('Your answer for this task'), 'Under 80k');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:tasks', { action: 'steer', id: 't1', note: 'Under 80k' });
  });

  it('Stop on an engine that is off says so', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'voice-beta:tasks': { ok: false, code: 'engine_off' } });
    render(<TasksPanel tasks={{ status: 'ready', value: [task({})] }} ipc={createIpcClient(ipc.bridge)} />);
    await user.click(screen.getByRole('button', { name: /Compare laptops/ }));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('The voice engine is not running.')).toBeTruthy();
  });
});
