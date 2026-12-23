import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../../services/ipc';
import { fakeBridge } from '../../../test/fakes';
import type { TaskSummary, WorkspacePanel } from '../../../types/ipc';
import type { PanelContext } from '../registry';
import { lockText, tasksPanel } from './TasksPanel';

const WS = 'w_0000000000000001';
const TAB = 't_00000000000000a1';

const task = (over: Partial<TaskSummary>): TaskSummary => ({ id: 't-00000001', agent: 'workflow', goal: 'A job', status: 'running', progress: '', question: '', result: '', ...over });

function renderPanel(tasks: TaskSummary[], extra: Record<string, unknown> = {}) {
  const fake = fakeBridge({
    'voice-beta:tasks': (a?: unknown) => {
      const action = (a as { action?: string } | undefined)?.action;
      if (action === 'list') return { ok: true, tasks };
      const id = (a as { id: string }).id;
      return { ok: true, task: { ...tasks.find((x) => x.id === id)!, status: 'queued' } };
    },
    'workspaces:tasks': {
      ok: true,
      revision: 1,
      tasks: [
        { id: 'k_0000000000000001', engineTaskId: 't-00000003', workspaceId: WS, title: 'Fill the form', role: 'browser', status: 'interrupted', createdAt: 1, updatedAt: 2, checkpoint: { done: 1, total: 3, step: 2, text: 'Click Submit', stepStatus: 'needs_verify', status: 'interrupted', at: 2 } },
      ],
    },
    ...extra,
  });
  const ipc = createIpcClient(fake.bridge);
  const ctx = { ipc, workspaceId: WS } as unknown as PanelContext;
  const Panel = tasksPanel.component;
  const panel = { id: 'p_0000000000000001', workspaceId: WS, type: 'tasks', title: 'Tasks', position: 0, state: {} } as unknown as WorkspacePanel;
  render(<Panel panel={panel} state={{ show: 'all' }} save={() => {}} active ctx={ctx} />);
  return fake;
}

describe('tasks panel (Phase G / H)', () => {
  it('shows role, dependencies, the lock held, why it waits and the history', async () => {
    renderPanel([
      task({ id: 't-00000001', goal: 'Find the shops', role: 'research', status: 'done', workspaceId: WS }),
      task({
        id: 't-00000002', goal: 'Click through the list', role: 'browser', workspaceId: WS, dependsOn: ['t-00000001'], locks: [`tab:${TAB}`],
        steps: [{ text: 'Open', status: 'done' }, { text: 'Click', status: 'started' }],
        history: [{ at: 1_700_000_000, from: 'queued', to: 'running', reason: '' }],
      }),
      task({ id: 't-00000004', goal: 'Mark it on the map', role: 'map', status: 'running', waiting: `browser tab ${TAB} is in use by workflow t-00000002 (browser role)` }),
    ]);
    const row = await screen.findByText('Click through the list');
    const item = row.closest('li')!;
    expect(within(item).getByText('Browser')).toBeTruthy();
    expect(within(item).getByText('This workspace')).toBeTruthy();
    expect(within(item).getByText('Waits for: Find the shops')).toBeTruthy();
    expect(within(item).getByText(`Holds: browser tab ${TAB}`)).toBeTruthy();
    expect(within(item).getByText('1 of 2 steps done')).toBeTruthy();
    expect(within(item).getByText('History')).toBeTruthy();
    expect(item.textContent).toContain('queued → running');
    const waiting = screen.getByText('Mark it on the map').closest('li')!;
    expect(within(waiting).getByText(/is in use by workflow t-00000002/)).toBeTruthy();
    expect(within(waiting).getByText('Map')).toBeTruthy();
  });

  it('offers an interrupted task for resume, with where it stopped, and never resumes it by itself', async () => {
    const fake = renderPanel([task({ id: 't-00000003', goal: 'Fill the form', role: 'browser', status: 'interrupted', workspaceId: WS })]);
    expect(await screen.findByText(/1 task\(s\) stopped when Jarvis closed/)).toBeTruthy();
    const item = screen.getByText('Fill the form').closest('li')!;
    expect(within(item).getByText('interrupted')).toBeTruthy();
    await waitFor(() => expect(within(item).getByText('Stopped at step 2 of 3: Click Submit')).toBeTruthy());
    expect(fake.invoke.mock.calls.filter(([ch, a]) => ch === 'voice-beta:tasks' && (a as { action: string }).action === 'resume')).toHaveLength(0);
    await userEvent.click(within(item).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('voice-beta:tasks', { action: 'resume', id: 't-00000003' }));
    expect(within(item).getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('works without the workspace links (old app or locked store)', async () => {
    renderPanel([task({ goal: 'Plain task', agent: 'research' })], { 'workspaces:tasks': { ok: false, code: 'locked' } });
    expect(await screen.findByText('Plain task')).toBeTruthy();
    expect(screen.queryByText(/stopped when Jarvis closed/)).toBeNull();
  });

  it('engine idle or not started: the drawer\'s "No background work running", not "Jarvis Voice is not running"', async () => {
    renderPanel([], { 'voice-beta:tasks': { ok: true, tasks: [], offline: true } });
    expect(await screen.findByText('No background work running.')).toBeTruthy();
    expect(screen.queryByText(/is not running/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('engine off answered as a code: the same calm words; a real failure is still an error', async () => {
    renderPanel([], { 'voice-beta:tasks': { ok: false, code: 'engine_off' } });
    expect(await screen.findByText('No background work running.')).toBeTruthy();
  });

  it('a real failure to read the list says so', async () => {
    renderPanel([], { 'voice-beta:tasks': { ok: false, code: 'ipc_failed' } });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('The task list could not be read.')).toBeTruthy();
  });

  it('names locks in plain words', () => {
    expect(lockText('tab:active')).toBe('the active browser tab');
    expect(lockText(`workspace:${WS}`)).toBe(`workspace ${WS}`);
  });
});
