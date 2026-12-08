import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { createLogStore } from '../../services/logs';
import { fakeBridge } from '../../test/fakes';
import { LogsView } from './LogsView';

function setup(answers: Record<string, unknown> = { 'clipboard-write': { success: true } }) {
  const bridge = fakeBridge(answers);
  const store = createLogStore();
  store.add('info', 'Engine: ready', undefined, 1000);
  store.add('error', 'The brain did not answer', { detail: 'timeout after 60 s' }, 2000);
  const user = userEvent.setup();
  render(<LogsView ipc={createIpcClient(bridge.bridge)} store={store} />);
  return { bridge, store, user };
}

describe('logs view', () => {
  it('lists every line with its level and details, and counts them', () => {
    setup();
    const rows = within(screen.getByRole('list', { name: 'Log of this window' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText('The brain did not answer')).toBeTruthy();
    expect(within(rows[1]).getByText('timeout after 60 s')).toBeTruthy();
    expect(screen.getByText('2 events')).toBeTruthy();
  });

  it('filters by level', async () => {
    const { user } = setup();
    await user.selectOptions(screen.getByLabelText('Level'), 'error');
    expect(screen.queryByText('Engine: ready')).toBeNull();
    expect(screen.getByText('The brain did not answer')).toBeTruthy();
    expect(screen.getByText('1 of 2 events')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Level'), 'tool');
    expect(screen.getByText('No lines at this level.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('copies the lines shown through the app', async () => {
    const { bridge, user } = setup();
    await user.selectOptions(screen.getByLabelText('Level'), 'error');
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    const call = bridge.invoke.mock.calls.find(([channel]) => channel === 'clipboard-write')!;
    expect((call[1] as { text: string }).text).toMatch(/ERROR The brain did not answer\n {4}detail: timeout after 60 s$/);
    expect((call[1] as { text: string }).text).not.toContain('Engine: ready');
  });

  it('says so when the copy did not work', async () => {
    const { user } = setup({ 'clipboard-write': { error: 'denied' } });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not copy'));
  });

  it('shows a new line as it is added', async () => {
    const { store } = setup();
    store.add('success', 'Connected', undefined, 3000);
    await waitFor(() => expect(screen.getByText('Connected')).toBeTruthy());
    expect(screen.getByText('3 events')).toBeTruthy();
  });
});
