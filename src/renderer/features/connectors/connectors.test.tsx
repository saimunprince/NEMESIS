import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { splitArgs, type Connector, type ConnectorList } from '../../services/connectors';
import { ConnectorsSection } from './ConnectorsSection';
import { ConnectorFlag } from './ConnectorFlag';
import { CONN_BN, CONN_EN, connError, cx } from './strings';

const client = (answers: Record<string, unknown>) => {
  const fake = fakeBridge(answers);
  return { ipc: createIpcClient(fake.bridge), invoke: fake.invoke, emit: fake.emit };
};

const connector = (over: Partial<Connector> = {}): Connector => ({
  id: 'a1b2c3',
  name: 'Notes',
  kind: 'remote',
  url: 'https://mcp.example.test/mcp',
  host: 'mcp.example.test',
  hasToken: true,
  tokenHeader: '',
  remote: true,
  policy: 'ask',
  enabled: true,
  tools: [
    { name: 'search', description: 'Search notes', readOnly: true },
    { name: 'add_note', description: 'Add a note', readOnly: false },
  ],
  status: { state: 'connected', toolCount: 2, at: Date.UTC(2026, 11, 9, 10, 0) },
  addedAt: 1,
  ...over,
});

const list = (connectors: Connector[] = [], over: Partial<ConnectorList> = {}): ConnectorList => ({ ok: true, connectors, max: 20, secureStorage: true, ...over });

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(CONN_BN).sort()).toEqual(Object.keys(CONN_EN).sort());
    for (const value of Object.values(CONN_BN)) expect(value).toMatch(/[ঀ-৿]/);
  });

  it('error text: own codes are worded here, main’s message is shown otherwise', () => {
    expect(connError({ code: 'locked', message: 'x' })).toBe(CONN_EN['conn.err.locked']);
    expect(connError({ code: 'refused', message: 'cmd is a shell' })).toBe('cmd is a shell');
    expect(connError(null)).toBe(CONN_EN['conn.err.failed']);
  });
});

describe('splitArgs', () => {
  it('splits on spaces and keeps quoted parts together', () => {
    expect(splitArgs('-y @scope/server "C:\\My Files" --flag')).toEqual(['-y', '@scope/server', 'C:\\My Files', '--flag']);
    expect(splitArgs('   ')).toEqual([]);
    expect(splitArgs('""')).toEqual(['']);
  });
});

describe('ConnectorsSection', () => {
  it('none until the user adds one; says which brain uses them', async () => {
    const { ipc } = client({ 'connectors:list': list() });
    render(<ConnectorsSection ipc={ipc} />);
    expect(await screen.findByText(cx('conn.none'))).toBeTruthy();
    expect(screen.getByText(cx('conn.brainNote'))).toBeTruthy();
  });

  it('locked: shows nothing of the connectors', async () => {
    const { ipc } = client({ 'connectors:list': { ok: false, code: 'locked' } });
    render(<ConnectorsSection ipc={ipc} />);
    expect(await screen.findByText(cx('conn.locked'))).toBeTruthy();
    expect(screen.queryByText(cx('conn.add'))).toBeNull();
  });

  it('a connector shows where it runs, its status, permission and tools; switches and Test work', async () => {
    const { ipc, invoke } = client({
      'connectors:list': list([connector()]),
      'connectors:set': (a: { policy?: string; enabled?: boolean }) => ({ ok: true, connector: connector({ ...(a.policy ? { policy: a.policy as Connector['policy'] } : null), ...(a.enabled !== undefined ? { enabled: a.enabled } : null) }) }),
      'connectors:test': { ok: true, status: { state: 'connected', toolCount: 3, at: 2 }, tools: [{ name: 'search', description: '', readOnly: true }, { name: 'x', description: '', readOnly: false }, { name: 'y', description: '', readOnly: true }] },
    });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    const item = await screen.findByRole('listitem', { name: 'Notes' });
    expect(within(item).getByText(cx('conn.remoteBadge', { host: 'mcp.example.test' }))).toBeTruthy();
    expect(within(item).getByText(cx('conn.status.connected', { n: 2 }))).toBeTruthy();
    expect(within(item).getByText(/token saved/)).toBeTruthy();
    expect(within(item).getByRole('radio', { name: cx('conn.policy.ask') })).toHaveProperty('checked', true);
    await user.click(within(item).getByRole('radio', { name: cx('conn.policy.reads') }));
    expect(invoke).toHaveBeenCalledWith('connectors:set', { id: 'a1b2c3', policy: 'reads' });
    await user.click(within(item).getByRole('checkbox', { name: cx('conn.enabled') }));
    expect(invoke).toHaveBeenCalledWith('connectors:set', { id: 'a1b2c3', enabled: false });
    await user.click(within(item).getByRole('button', { name: cx('conn.test') }));
    expect(invoke).toHaveBeenCalledWith('connectors:test', { id: 'a1b2c3' });
    await waitFor(() => expect(within(item).getByText(`${cx('conn.tools')} (3)`)).toBeTruthy());
  });

  it('an error status is shown in words, never hidden', async () => {
    const { ipc } = client({ 'connectors:list': list([connector({ status: { state: 'error', error: 'The server refused the token.', at: 1 } })]) });
    render(<ConnectorsSection ipc={ipc} />);
    expect(await screen.findByText(cx('conn.status.error', { error: 'The server refused the token.' }))).toBeTruthy();
  });

  it('remove asks first, then removes', async () => {
    const { ipc, invoke } = client({ 'connectors:list': list([connector()]), 'connectors:remove': { ok: true } });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    const item = await screen.findByRole('listitem', { name: 'Notes' });
    await user.click(within(item).getByRole('button', { name: cx('conn.remove') }));
    expect(invoke).not.toHaveBeenCalledWith('connectors:remove', expect.anything());
    expect(within(item).getByText(cx('conn.removeConfirm', { name: 'Notes' }))).toBeTruthy();
    await user.click(within(item).getByRole('button', { name: cx('conn.removeYes') }));
    expect(invoke).toHaveBeenCalledWith('connectors:remove', { id: 'a1b2c3' });
  });

  it('adding a local program shows the exact command line and adds only that confirmed line', async () => {
    const line = 'npx -y @example/server "C:\\My Files"';
    const { ipc, invoke } = client({
      'connectors:list': list(),
      'connectors:preview': { ok: true, kind: 'local', commandLine: line, resolved: 'C:\\Program Files\\nodejs\\npx.cmd', found: true, launcher: 'cmd', envNames: ['API_KEY'] },
      'connectors:add': { ok: true, connector: connector({ kind: 'local', remote: false }), test: { ok: true, status: { state: 'connected', toolCount: 4, at: 1 }, tools: [] } },
    });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: cx('conn.add') }));
    await user.type(screen.getByLabelText(cx('conn.name')), 'Files');
    await user.type(screen.getByLabelText(cx('conn.command')), 'npx');
    await user.type(screen.getByLabelText(cx('conn.args')), '-y @example/server "C:\\My Files"');
    await user.click(screen.getByRole('button', { name: cx('conn.envAdd') }));
    await user.type(screen.getByLabelText(cx('conn.envName')), 'API_KEY');
    await user.type(screen.getByLabelText(cx('conn.envValue')), 'k-123');
    expect(screen.getByLabelText(cx('conn.envValue')).getAttribute('type')).toBe('password');
    await user.click(screen.getByRole('button', { name: cx('conn.check') }));
    const draft = { kind: 'local', name: 'Files', command: 'npx', args: ['-y', '@example/server', 'C:\\My Files'], env: [{ name: 'API_KEY', value: 'k-123', secret: true }], policy: 'ask' };
    expect(invoke).toHaveBeenCalledWith('connectors:preview', { draft });
    expect((await screen.findByTestId('conn-command-line')).textContent).toBe(line);
    expect(screen.getByText(cx('conn.confirmLocalCmd'))).toBeTruthy();
    expect(screen.getByText(cx('conn.confirmLocalWarn'))).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('connectors:add', expect.anything());
    await user.click(screen.getByRole('button', { name: cx('conn.confirmAdd') }));
    expect(invoke).toHaveBeenCalledWith('connectors:add', { draft, confirmLine: line });
    expect(await screen.findByText(cx('conn.added', { result: cx('conn.status.connected', { n: 0 }) }))).toBeTruthy();
  });

  it('editing after Check drops the confirm panel (only the line seen can be confirmed)', async () => {
    const { ipc } = client({
      'connectors:list': list(),
      'connectors:preview': { ok: true, kind: 'local', commandLine: 'node server.js', resolved: '', found: false, launcher: '', envNames: [] },
    });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: cx('conn.add') }));
    await user.type(screen.getByLabelText(cx('conn.name')), 'S');
    await user.type(screen.getByLabelText(cx('conn.command')), 'node');
    await user.click(screen.getByRole('button', { name: cx('conn.check') }));
    expect(await screen.findByText(cx('conn.confirmLocalMissing'))).toBeTruthy();
    await user.type(screen.getByLabelText(cx('conn.args')), 'x.js');
    expect(screen.queryByRole('button', { name: cx('conn.confirmAdd') })).toBeNull();
  });

  it('a refused command shows main’s reason and adds nothing', async () => {
    const { ipc, invoke } = client({ 'connectors:list': list(), 'connectors:preview': { ok: false, code: 'refused', message: 'cmd is a shell or system tool.' } });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: cx('conn.add') }));
    await user.type(screen.getByLabelText(cx('conn.name')), 'Bad');
    await user.type(screen.getByLabelText(cx('conn.command')), 'cmd');
    await user.click(screen.getByRole('button', { name: cx('conn.check') }));
    expect(await screen.findByText('cmd is a shell or system tool.')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('connectors:add', expect.anything());
  });

  it('a remote server warns that data leaves the PC; the token goes to main once', async () => {
    const { ipc, invoke } = client({
      'connectors:list': list([], { secureStorage: false }),
      'connectors:preview': { ok: true, kind: 'remote', url: 'https://mcp.example.test/mcp', host: 'mcp.example.test', remote: true, hasToken: true },
      'connectors:add': { ok: true, connector: connector(), test: { ok: false, code: 'test_failed', message: 'The server refused the token.' } },
    });
    const user = userEvent.setup();
    render(<ConnectorsSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: cx('conn.add') }));
    await user.click(screen.getByRole('radio', { name: cx('conn.kindRemote') }));
    await user.type(screen.getByLabelText(cx('conn.name')), 'Notes');
    await user.type(screen.getByLabelText(cx('conn.url')), 'https://mcp.example.test/mcp');
    await user.type(screen.getByLabelText(cx('conn.token')), 'tok-1');
    expect(screen.getByLabelText(cx('conn.token')).getAttribute('type')).toBe('password');
    expect(screen.getByText(cx('conn.noSecure'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: cx('conn.check') }));
    expect(await screen.findByText(cx('conn.confirmRemoteWarn', { host: 'mcp.example.test' }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: cx('conn.confirmAdd') }));
    expect(invoke).toHaveBeenCalledWith('connectors:add', { draft: { kind: 'remote', name: 'Notes', url: 'https://mcp.example.test/mcp', token: 'tok-1', tokenHeader: '', policy: 'ask' } });
    expect(await screen.findByText(cx('conn.added', { result: cx('conn.status.error', { error: 'The server refused the token.' }) }))).toBeTruthy();
    // The form is gone and the token is not on screen any more.
    expect(screen.queryByDisplayValue('tok-1')).toBeNull();
  });
});

describe('ConnectorFlag', () => {
  it('shows "Using <name>" only while a remote connector works', async () => {
    const { ipc, emit } = client({ 'connectors:busy': { ok: true, busy: [] } });
    render(<ConnectorFlag ipc={ipc} />);
    expect(screen.queryByText(/Using/)).toBeNull();
    act(() => emit('connectors:event', { type: 'busy', id: 'aaaaaa', name: 'Local tool', remote: false, host: '', running: true }));
    expect(screen.queryByText(/Using/)).toBeNull();
    act(() => emit('connectors:event', { type: 'busy', id: 'a1b2c3', name: 'Notes', remote: true, host: 'mcp.example.test', running: true }));
    const flag = screen.getByText(cx('conn.flag', { name: 'Notes' }));
    expect(flag.getAttribute('title')).toBe(cx('conn.flagHint', { name: 'Notes', host: 'mcp.example.test' }));
    act(() => emit('connectors:event', { type: 'busy', id: 'a1b2c3', name: 'Notes', remote: true, host: 'mcp.example.test', running: false }));
    expect(screen.queryByText(cx('conn.flag', { name: 'Notes' }))).toBeNull();
  });

  it('picks up a call that was already running when the strip appeared', async () => {
    const { ipc } = client({ 'connectors:busy': { ok: true, busy: [{ id: 'a1b2c3', name: 'Notes', remote: true, host: 'h' }] } });
    render(<ConnectorFlag ipc={ipc} />);
    expect(await screen.findByText(cx('conn.flag', { name: 'Notes' }))).toBeTruthy();
  });
});

describe('leftover tokens (a remove whose token delete did not reach the disk)', () => {
  it('the section says so while main reports leftovers, and not otherwise', async () => {
    const { ipc } = client({ 'connectors:list': list([], { leftoverTokens: 1 }) });
    render(<ConnectorsSection ipc={ipc} />);
    expect(await screen.findByText(cx('conn.leftover', { n: 1 }))).toBeTruthy();
  });

  it('no leftovers (or an older main without the field): no notice', async () => {
    const { ipc } = client({ 'connectors:list': list([connector()]) });
    render(<ConnectorsSection ipc={ipc} />);
    await screen.findByRole('listitem', { name: 'Notes' });
    expect(screen.queryByText(cx('conn.leftover', { n: 1 }))).toBeNull();
  });

  it('secret_not_removed is worded here (English and Bangla), not main’s English message', () => {
    expect(connError({ code: 'secret_not_removed', message: 'English from main' })).toBe(CONN_EN['conn.err.secret_not_removed']);
  });
});
