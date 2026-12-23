import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { VisualHub } from '../../services/visual/hub';
import { WorkspaceStore } from '../../services/workspaces/store';
import type { Workspace, WorkspacePanel } from '../../types/ipc';
import { WorkspaceHub } from './WorkspaceHub';
import { VisualRouter } from './visualRouter';
import { panelDefinition, registerPanel } from './registry';
import { MAX_SAVED_CHARS, restoreVisual, serializeVisual } from './panels/VisualPanel';
import { researchPanel, restoreResearch, researchCue, type ResearchPanelState } from './panels/ResearchPanel';
import type { ChatLine, PanelContext } from './registry';
import { metricValue } from './panels/MonitoringPanel';
import { requestPanel } from './panelRequests';

const PAGE = '<!DOCTYPE html><html><head><title>Moon</title></head><body>moon page</body></html>';

/** A small stand-in for the Workspace Controller: the same answers and one event per change. */
function fakeController(opts: { fail?: boolean; recovered?: boolean; refuse?: string } = {}) {
  let n = 0;
  const id = (p: string) => `${p}_${String(++n).padStart(16, '0')}`;
  let revision = 0;
  let activeId: string | null = null;
  const open: Workspace[] = [];
  const closed: Workspace[] = [];
  const panels = new Map<string, WorkspacePanel[]>();
  let emit: (type: string, extra?: Record<string, unknown>) => void = () => {};
  const moves: { panelId: string; from: string; to: string }[] = [];
  const bump = (type: string, extra: Record<string, unknown> = {}) => {
    revision += 1;
    emit(type, { revision, ...extra });
    return revision;
  };
  const make = (title: string, template = 'general'): Workspace => ({ id: id('w'), title, position: open.length, pinned: false, state: 'open', template: template as Workspace['template'], layout: {}, activePanelId: null, createdAt: 1, updatedAt: 1, closedAt: null });
  const withPanels = (w: Workspace) => ({ ...w, panels: panels.get(w.id) ?? [] });
  const find = (wid: string) => open.find((w) => w.id === wid);
  const ok = <T,>(v: T) => ({ ok: true, revision, ...v });
  const sortPinned = () => open.sort((a, b) => Number(b.pinned) - Number(a.pinned));

  const answers: Record<string, (a?: unknown) => unknown> = {
    'workspaces:restore': () => {
      if (opts.fail) return { ok: false, code: 'unavailable', message: 'no file' };
      if (opts.refuse) return { ok: false, code: opts.refuse };
      if (!open.length) {
        const w = make('General');
        open.push(w);
      }
      activeId = activeId ?? open[0].id;
      bump('restored');
      return ok({ activeId, recovered: Boolean(opts.recovered), healthy: true, problems: [], migrated: null, workspaces: open.map(withPanels), closed: [] });
    },
    'workspaces:list': () => ok({ activeId, workspaces: open.map((w) => ({ ...w, panelCount: (panels.get(w.id) ?? []).length })), closed: closed.map((w) => ({ id: w.id, title: w.title, closedAt: 1 })) }),
    'workspaces:get': (a) => {
      const w = find((a as { id: string }).id) ?? closed.find((x) => x.id === (a as { id: string }).id);
      return w ? ok({ workspace: withPanels(w) }) : { ok: false, code: 'not_found' };
    },
    'workspaces:create': (a) => {
      const { title, template } = (a ?? {}) as { title?: string; template?: string };
      const w = make(title || 'New workspace', template);
      open.push(w);
      activeId = w.id;
      bump('created', { workspaceId: w.id });
      return ok({ workspace: w, activeId });
    },
    'workspaces:rename': (a) => {
      const { id: wid, title } = a as { id: string; title: string };
      find(wid)!.title = title;
      bump('renamed', { workspaceId: wid });
      return ok({ workspace: find(wid) });
    },
    'workspaces:close': (a) => {
      const wid = (a as { id: string }).id;
      const at = open.findIndex((w) => w.id === wid);
      const [w] = open.splice(at, 1);
      closed.unshift(w);
      if (activeId === wid) activeId = open[Math.min(at, open.length - 1)]?.id ?? null;
      bump('closed', { workspaceId: wid });
      return ok({ activeId, pruned: [] });
    },
    'workspaces:reopen': () => {
      const w = closed.shift();
      if (!w) return { ok: false, code: 'not_found' };
      open.push(w);
      activeId = w.id;
      bump('reopened');
      return ok({ workspace: withPanels(w), activeId });
    },
    'workspaces:duplicate': (a) => {
      const src = find((a as { id: string }).id)!;
      const w = { ...make(`${src.title} (copy)`), layout: src.layout };
      open.splice(open.indexOf(src) + 1, 0, w);
      activeId = w.id;
      bump('duplicated');
      return ok({ workspace: w, activeId });
    },
    'workspaces:reorder': (a) => {
      const ids = (a as { ids: string[] }).ids;
      const copy = ids.map((x) => find(x)!);
      open.splice(0, open.length, ...copy);
      sortPinned();
      bump('reordered');
      return ok({ order: open.map((w) => w.id) });
    },
    'workspaces:pin': (a) => {
      const { id: wid, pinned } = a as { id: string; pinned: boolean };
      find(wid)!.pinned = pinned;
      sortPinned();
      bump('pinned');
      return ok({ order: open.map((w) => w.id) });
    },
    'workspaces:switch': (a) => {
      activeId = (a as { id: string }).id;
      bump('switched', { activeId });
      return ok({ activeId });
    },
    'workspaces:open-panel': (a) => {
      const { workspaceId, type, state } = a as { workspaceId: string; type: string; state?: Record<string, unknown> };
      const list = panels.get(workspaceId) ?? [];
      const p: WorkspacePanel = { id: id('p'), workspaceId, type, title: '', position: list.length, state: state ?? {}, createdAt: 1, updatedAt: 1 };
      panels.set(workspaceId, [...list, p]);
      find(workspaceId)!.activePanelId = p.id;
      bump('panel-opened', { workspaceId, panelId: p.id });
      return ok({ panel: p });
    },
    'workspaces:close-panel': (a) => {
      const pid = (a as { panelId: string }).panelId;
      for (const [wid, list] of panels) {
        if (list.some((p) => p.id === pid)) {
          panels.set(wid, list.filter((p) => p.id !== pid));
          bump('panel-closed', { workspaceId: wid, panelId: pid });
          return ok({ workspaceId: wid });
        }
      }
      return { ok: false, code: 'not_found' };
    },
    'workspaces:move-panel': (a) => {
      const { panelId, workspaceId } = a as { panelId: string; workspaceId?: string };
      for (const [wid, list] of panels) {
        const p = list.find((x) => x.id === panelId);
        if (!p) continue;
        const to = workspaceId ?? wid;
        const target = panels.get(to) ?? [];
        if (to !== wid && p.type === 'browser' && target.some((x) => x.type === 'browser')) return { ok: false, code: 'limit' };
        panels.set(wid, list.filter((x) => x.id !== panelId));
        const moved = { ...p, workspaceId: to };
        panels.set(to, [...(to === wid ? panels.get(wid)! : target), moved]);
        moves.push({ panelId, from: wid, to });
        bump('panel-moved', { panelId, from: wid, to });
        return ok({ panel: moved });
      }
      return { ok: false, code: 'not_found' };
    },
    'workspaces:save': (a) => {
      const s = a as { workspaceId: string; layout?: Record<string, unknown>; activePanelId?: string | null; panels?: { id: string; state?: Record<string, unknown> }[] };
      const w = find(s.workspaceId);
      if (!w) return { ok: false, code: 'not_open' };
      if (s.layout) w.layout = JSON.parse(JSON.stringify(s.layout));
      if (s.activePanelId !== undefined) w.activePanelId = s.activePanelId;
      for (const item of s.panels ?? []) {
        const p = (panels.get(w.id) ?? []).find((x) => x.id === item.id);
        if (p && item.state) p.state = JSON.parse(JSON.stringify(item.state));
      }
      bump('saved', { workspaceId: w.id });
      return ok({ workspace: withPanels(w) });
    },
  };
  return {
    answers,
    attach: (e: (channel: string, payload: unknown) => void) => {
      emit = (type, extra) => e('workspaces:event', { type, at: 1, ...extra });
    },
    open,
    panels,
    moves,
    get activeId() {
      return activeId;
    },
  };
}

function setup(opts: { fail?: boolean; recovered?: boolean; refuse?: string } = {}) {
  const ctl = fakeController(opts);
  const fake = fakeBridge({
    ...ctl.answers,
    'voice-beta:visual-run': { ok: true, run: 'x' },
    'voice-beta:visual-stop': { ok: true },
    'voice-beta:tasks': { ok: true, tasks: [{ id: 't1', agent: 'research', goal: 'Find flights', status: 'running', progress: 'Step 2 of 4', question: '', result: '' }] },
  });
  ctl.attach(fake.emit);
  const ipc = createIpcClient(fake.bridge);
  let r = 0;
  const hub = new VisualHub({ ipc, newId: () => `run-${++r}` });
  const store = new WorkspaceStore(ipc);
  const router = new VisualRouter();
  const view = render(<WorkspaceHub hub={hub} ipc={ipc} store={store} router={router} onClose={() => {}} />);
  return { ctl, fake, ipc, hub, store, router, view };
}

const tabs = () => screen.getAllByRole('tab');

describe('workspace tab strip', () => {
  it('restores, then creates a workspace from a template with its panels laid out', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['General']));
    expect(screen.getByText('This workspace has no panels yet.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'New workspace' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Research' }));
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['General', 'Research']));
    await waitFor(() => expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Research', 'Visual'])));
    const w = ctl.open[1];
    expect(w.layout).toMatchObject({ root: { type: 'split', dir: 'row', sizes: [0.4, 0.6] } });
    expect(screen.getByRole('tab', { name: 'Research' }).getAttribute('aria-selected')).toBe('true');
  });

  it('switches, renames, pins, duplicates and closes through the controller', async () => {
    const { ctl, fake } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    // Rename with a double-click.
    await userEvent.dblClick(screen.getByRole('tab', { name: 'General' }));
    const box = screen.getByLabelText('Workspace name');
    await userEvent.clear(box);
    await userEvent.type(box, 'Trip{Enter}');
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['Trip']));
    // Duplicate and pin from the tab's menu.
    await userEvent.click(screen.getByRole('button', { name: 'More for Trip' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['Trip', 'Trip (copy)']));
    await userEvent.click(screen.getByRole('button', { name: 'More for Trip (copy)' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['Trip (copy)', 'Trip']));
    expect(fake.invoke).toHaveBeenCalledWith('workspaces:pin', { id: ctl.open[0].id, pinned: true });
    // Switch, then close the unpinned one.
    await userEvent.click(screen.getByRole('tab', { name: 'Trip' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Trip' }).getAttribute('aria-selected')).toBe('true'));
    await userEvent.click(screen.getByRole('button', { name: 'Close Trip' }));
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['Trip (copy)']));
    // And bring it back.
    await userEvent.click(screen.getByRole('button', { name: 'Reopen closed' }));
    await waitFor(() => expect(tabs()).toHaveLength(2));
  });

  it('reorders by drag and drop and from the keyboard', async () => {
    const { fake } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'New workspace' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Coding' }));
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['General', 'Coding']));
    const [first, second] = tabs().map((x) => x.closest('.nx-ws-tab')!);
    fireEvent.dragStart(second);
    fireEvent.dragOver(first);
    fireEvent.drop(first);
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['Coding', 'General']));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Coding' }), { key: 'ArrowRight', altKey: true, shiftKey: true });
    await waitFor(() => expect(tabs().map((x) => x.textContent)).toEqual(['General', 'Coding']));
    expect(fake.invoke.mock.calls.filter(([c]) => c === 'workspaces:reorder')).toHaveLength(2);
  });

  it('answers the keyboard shortcuts', async () => {
    setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    const hubEl = screen.getByTestId('workspace-hub');
    fireEvent.keyDown(hubEl, { key: 't', code: 'KeyT', ctrlKey: true, altKey: true });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Monitoring' }));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    fireEvent.keyDown(hubEl, { key: '1', code: 'Digit1', ctrlKey: true, altKey: true });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(hubEl, { key: 'Tab', ctrlKey: true });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Monitoring' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('shows the plain hub with a note when the workspaces cannot be read', async () => {
    setup({ fail: true });
    expect(await screen.findByText(/Workspaces could not be opened/)).toBeTruthy();
    expect(screen.getByTestId('visual-hub')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says why when refused: signed out is not Face Lock, and neither offers Try again', async () => {
    setup({ refuse: 'signed_out' });
    expect(await screen.findByText(/You are signed out\. Sign in to see your workspaces/)).toBeTruthy();
    expect(screen.queryByText(/Face Lock/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('Face Lock says Face Lock', async () => {
    setup({ refuse: 'locked' });
    expect(await screen.findByText(/Face Lock is on\. Unlock Jarvis to see your workspaces/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('Phase H: recovery shown to the user', () => {
  it('after an unexpected close: a short notice, dismissed with OK', async () => {
    setup({ recovered: true });
    const note = await screen.findByText(/did not close properly last time/);
    expect(note.closest('[role="status"]')).toBeTruthy();
    await userEvent.click(within(note.closest('p')!).getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(screen.queryByText(/did not close properly last time/)).toBeNull());
  });

  it('no notice after a clean close', async () => {
    setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    expect(screen.queryByText(/did not close properly last time/)).toBeNull();
  });

  it('a restore-failed event later is shown as an alert with Try again, never hidden', async () => {
    const { fake } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    act(() => fake.emit('workspaces:event', { type: 'restore-failed', revision: 0, at: 1, code: 'unavailable' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('panels', () => {
  it('adds, maximises, restores and closes panels; the layout is saved', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Add panel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Tasks/ }));
    await waitFor(() => expect(screen.getByText('Find flights')).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: 'Add panel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Research/ }));
    await waitFor(() => expect(screen.getAllByRole('separator')).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Maximise Tasks' }));
    await waitFor(() => expect(screen.queryByRole('separator')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Research' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Restore Tasks' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Research' })).toBeTruthy());
    // A divider moved from the keyboard is saved as new sizes.
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    await waitFor(() => expect((ctl.open[0].layout as { root: { sizes: number[] } }).root.sizes).toEqual([0.55, 0.45]));
    await userEvent.click(screen.getByRole('button', { name: 'Close Tasks' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull());
    expect((ctl.open[0].layout as { root: { type: string } }).root.type).toBe('panel');
  });

  it('the launcher asks for a panel: asked before the hub is there it waits, then is added once; asked again it is focused, not doubled', async () => {
    requestPanel('tasks');
    setup();
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1));
    act(() => requestPanel('tasks'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1);
    act(() => requestPanel('research'));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Research' })).toBeTruthy());
  });

  it('a template pressed twice, or a panel asked twice at once, still opens one Map panel', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(screen.getByText('This workspace has no panels yet.')).toBeTruthy());
    const chip = screen.getByRole('group', { name: 'Set up as' }).querySelectorAll('button');
    const mapChip = [...chip].find((b) => b.textContent === 'Map')!;
    act(() => { mapChip.click(); mapChip.click(); });
    await waitFor(() => expect(screen.getAllByRole('region').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    const types = (ctl.panels.get(ctl.open[0].id) ?? []).map((p) => p.type);
    expect(types.filter((x) => x === 'map')).toHaveLength(1);
    expect(types.filter((x) => x === 'research')).toHaveLength(1);
    act(() => { requestPanel('tasks'); requestPanel('tasks'); });
    await new Promise((r) => setTimeout(r, 50));
    expect((ctl.panels.get(ctl.open[0].id) ?? []).filter((p) => p.type === 'tasks')).toHaveLength(1);
  });

  it('moves a panel by dragging its header onto another panel', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    for (const name of [/Tasks/, /Research/]) {
      await userEvent.click(screen.getByRole('button', { name: 'Add panel' }));
      await userEvent.click(screen.getByRole('menuitem', { name }));
    }
    await waitFor(() => expect(screen.getAllByRole('separator')).toHaveLength(1));
    const tasksHead = screen.getByRole('region', { name: 'Tasks' }).querySelector('header')!;
    fireEvent.dragStart(tasksHead);
    const zone = screen.getByRole('region', { name: 'Research' }).querySelector('[data-side="bottom"]')!;
    fireEvent.dragOver(zone);
    fireEvent.drop(zone);
    await waitFor(() => expect((ctl.open[0].layout as { root: { dir: string } }).root.dir).toBe('column'));
  });

  it('moves a panel to another workspace from its header menu; the layout here drops it', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    for (const name of [/Tasks/, /Research/]) {
      await userEvent.click(screen.getByRole('button', { name: 'Add panel' }));
      await userEvent.click(screen.getByRole('menuitem', { name }));
    }
    await waitFor(() => expect(screen.getAllByRole('separator')).toHaveLength(1));
    const home = ctl.open[0].id;
    // Only one workspace: the menu says there is nowhere to go.
    await userEvent.click(screen.getByRole('button', { name: 'Move Research to another workspace' }));
    expect(screen.getByText('There is no other open workspace.')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Move to another workspace' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Move to another workspace' })).toBeNull());
    expect(screen.getByTestId('workspace-hub')).toBeTruthy();
    // A second workspace, then back to the first.
    ctl.answers['workspaces:create']({ title: 'Second' });
    ctl.answers['workspaces:switch']({ id: home });
    await waitFor(() => expect(tabs()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true'));
    await userEvent.click(screen.getByRole('button', { name: 'Move Research to another workspace' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Second' }));
    await waitFor(() => expect(ctl.moves).toHaveLength(1));
    expect(ctl.moves[0].to).toBe(ctl.open[1].id);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Research' })).toBeNull());
    expect(await screen.findByText(/Research moved to Second/)).toBeTruthy();
    await waitFor(() => expect((ctl.open[0].layout as { root: { type: string } }).root.type).toBe('panel'));
  });

  it('a browser panel cannot be moved into a workspace that already has one', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    const home = ctl.open[0].id;
    ctl.answers['workspaces:open-panel']({ workspaceId: home, type: 'browser' });
    ctl.answers['workspaces:create']({ title: 'Has browser' });
    ctl.answers['workspaces:open-panel']({ workspaceId: ctl.open[1].id, type: 'browser' });
    ctl.answers['workspaces:create']({ title: 'Empty one' });
    ctl.answers['workspaces:switch']({ id: home });
    await waitFor(() => expect(tabs()).toHaveLength(3));
    const button = await screen.findByRole('button', { name: /^Move .* to another workspace$/ });
    await userEvent.click(button);
    await waitFor(() => expect((screen.getByRole('menuitem', { name: /Has browser/ }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByRole('menuitem', { name: /Has browser/ }).textContent).toMatch(/already has a browser/);
    expect((screen.getByRole('menuitem', { name: 'Empty one' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Ctrl+Alt+arrow moves the focused panel to that side of the area', async () => {
    const { ctl } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    for (const name of [/Tasks/, /Research/]) {
      await userEvent.click(screen.getByRole('button', { name: 'Add panel' }));
      await userEvent.click(screen.getByRole('menuitem', { name }));
    }
    await waitFor(() => expect(screen.getAllByRole('separator')).toHaveLength(1));
    const [tasksId, researchId] = (ctl.panels.get(ctl.open[0].id) ?? []).map((x) => x.id);
    const hubEl = screen.getByTestId('workspace-hub');
    // Research (the newest) has the focus: put it on the left, then on top.
    fireEvent.keyDown(hubEl, { key: 'ArrowLeft', ctrlKey: true, altKey: true });
    await waitFor(() => expect((ctl.open[0].layout as { root: { children: { id: string }[] } }).root.children.map((c) => c.id)).toEqual([researchId, tasksId]));
    fireEvent.keyDown(hubEl, { key: 'ArrowUp', ctrlKey: true, altKey: true });
    await waitFor(() => expect((ctl.open[0].layout as { root: { dir: string; children: { id: string }[] } }).root).toMatchObject({ dir: 'column', children: [{ id: researchId }, { id: tasksId }] }));
    // A divider with the focus ignores Ctrl+Alt+arrow (that is the panel's key).
    const before = JSON.stringify(ctl.open[0].layout);
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowDown', ctrlKey: true, altKey: true });
    await waitFor(() => expect((ctl.open[0].layout as { root: { children: { id: string }[] } }).root.children.map((c) => c.id)).toEqual([tasksId, researchId]));
    expect(JSON.stringify(ctl.open[0].layout)).not.toBe(before);
  });

  it('keeps a saved layout that names a panel that no longer exists usable', async () => {
    const { ctl, store } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    const w = ctl.open[0];
    await act(async () => {
      await store.openPanel(w.id, 'research');
    });
    w.layout = { v: 1, root: { type: 'split', dir: 'row', sizes: [0.5, 0.5], children: [{ type: 'panel', id: 'p_ffffffffffffffff' }, { type: 'panel', id: ctl.panels.get(w.id)![0].id }] }, maximized: 'p_ffffffffffffffff' };
    await act(async () => {
      await store.refresh();
    });
    expect(screen.getByRole('region', { name: 'Research' })).toBeTruthy();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('shows an unknown type as such, and a type registered again opens in the new component', async () => {
    const real = panelDefinition('map')!;
    const keep = { ...real, serialize: (s: unknown) => s as Record<string, unknown>, restore: (raw: unknown) => raw };
    act(() => registerPanel({ ...keep, component: () => <p>first map</p> }));
    const { ctl, store } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    const w = ctl.open[0];
    await act(async () => {
      await store.openPanel(w.id, 'weather');
      await store.openPanel(w.id, 'map', { state: { center: [1, 2] } });
    });
    expect(await screen.findByText(/This panel \(weather\) is not part of this version/)).toBeTruthy();
    expect(screen.getByText('first map')).toBeTruthy();
    act(() => registerPanel({ ...keep, component: ({ state }) => <p>real map at {JSON.stringify((state as { center: unknown }).center)}</p> }));
    expect(await screen.findByText('real map at [1,2]')).toBeTruthy();
    act(() => registerPanel(real));
  });

  it('a drawing asked by the brain opens a visual panel in the active workspace and is saved there', async () => {
    const { ctl, fake, hub } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    await act(async () => {
      await hub.request({ brief: 'the moon', title: 'Moon', origin: 'brain' });
    });
    await waitFor(() => expect(screen.getByRole('region', { name: 'Visual' })).toBeTruthy());
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE }));
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' }));
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts'));
    const panel = ctl.panels.get(ctl.open[0].id)![0];
    await waitFor(() => expect((panel.state as { pages: { title: string }[] }).pages?.[0]?.title).toBe('Moon'));
    expect((panel.state as { pages: { html: string }[] }).pages[0].html).toContain('moon page');
  });

  it('after a restart a visual panel shows its saved page in the same sandboxed frame', async () => {
    const { ctl, store } = setup();
    await waitFor(() => expect(tabs()).toHaveLength(1));
    await act(async () => {
      await store.openPanel(ctl.open[0].id, 'visual', { state: { pages: [{ id: 'old', title: 'Saved moon', brief: 'moon', html: PAGE, savedAt: 1 }], shownId: 'old' } });
    });
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('srcdoc')).toContain('moon page'));
    expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(screen.getByText('Saved moon')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Visual' })).getByRole('button', { name: /Zoom in/i })).toBeTruthy();
  });
});

describe('panel states', () => {
  it('visual: keeps the newest pages within the size the controller accepts', () => {
    const big = 'x'.repeat(100_000);
    const s = { pages: [1, 2, 3].map((i) => ({ id: `v${i}`, title: `T${i}`, brief: '', html: big, savedAt: i })), shownId: 'v1' };
    const out = serializeVisual(s) as { pages: { html: string }[] };
    expect(out.pages.map((p) => p.html.length)).toEqual([100_000, 0, 0]);
    expect(JSON.stringify(out).length).toBeLessThan(200_000);
    expect(MAX_SAVED_CHARS).toBeLessThan(200_000);
    expect(restoreVisual({ pages: [{ id: 'a', html: 1 }, 'junk'], shownId: 'zzz' })).toEqual({ pages: [{ id: 'a', title: '', brief: '', html: '', savedAt: 0 }], shownId: 'a' });
    expect(restoreVisual(null)).toEqual({ pages: [], shownId: null });
  });

  it('research: restores defensively and builds a cue from the question', () => {
    const s = restoreResearch({ question: 'EV batteries', notes: 'cost?', sources: [{ url: 'https://a.example' }, { url: '' }, 7] });
    expect(s.sources).toEqual([{ url: 'https://a.example', note: '' }]);
    const cue = researchCue(s);
    expect(cue).toContain('"EV batteries"');
    expect(cue).toContain('https://a.example');
  });

  it('research: "Ask Jarvis" shows the reply to that ask in the panel too, streaming, then keeps it', async () => {
    const Panel = researchPanel.component;
    const save = vi.fn();
    const cue = vi.fn(async () => true);
    const old: ChatLine[] = [{ id: 'm1', role: 'assistant', text: 'An older answer' }];
    const ctxOf = (messages: ChatLine[]) => ({ cue, messages }) as unknown as PanelContext;
    const state: ResearchPanelState = { question: 'EV batteries', notes: '', sources: [], answer: '' };
    const panel = { id: 'p_1', workspaceId: 'w_1', type: 'research', title: '', position: 0, state: {}, createdAt: 1, updatedAt: 1 };
    const view = render(<Panel panel={panel} state={state} save={save} active ctx={ctxOf(old)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask Jarvis' }));
    expect(cue).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Jarvis is on it. The answer shows here and in the conversation.')).toBeTruthy();
    expect(screen.queryByText('An older answer')).toBeNull();
    view.rerender(<Panel panel={panel} state={state} save={save} active ctx={ctxOf([...old, { id: 'm2', role: 'assistant', text: 'Lithium prices', live: true }])} />);
    expect(screen.getByText('Lithium prices')).toBeTruthy();
    expect(screen.getByText('Jarvis is answering…')).toBeTruthy();
    view.rerender(<Panel panel={panel} state={state} save={save} active ctx={ctxOf([...old, { id: 'm2', role: 'assistant', text: 'Lithium prices fell 20% this year.' }])} />);
    expect(screen.getByText('Lithium prices fell 20% this year.')).toBeTruthy();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ answer: 'Lithium prices fell 20% this year.' }));
    // A later message is not taken as the answer again.
    view.rerender(<Panel panel={panel} state={state} save={save} active ctx={ctxOf([...old, { id: 'm2', role: 'assistant', text: 'Lithium prices fell 20% this year.' }, { id: 'm3', role: 'assistant', text: 'Something else' }])} />);
    expect(screen.queryByText('Something else')).toBeNull();
    expect(restoreResearch(researchPanel.serialize({ ...state, answer: 'kept' })).answer).toBe('kept');
  });

  it('research: a cue the brain did not take waits for no reply', async () => {
    const Panel = researchPanel.component;
    const ctxOf = (messages: ChatLine[]) => ({ cue: async () => false, messages }) as unknown as PanelContext;
    const state: ResearchPanelState = { question: 'Q', notes: '', sources: [], answer: '' };
    const panel = { id: 'p_1', workspaceId: 'w_1', type: 'research', title: '', position: 0, state: {}, createdAt: 1, updatedAt: 1 };
    const view = render(<Panel panel={panel} state={state} save={() => {}} active ctx={ctxOf([])} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask Jarvis' }));
    view.rerender(<Panel panel={panel} state={state} save={() => {}} active ctx={ctxOf([{ id: 'x', role: 'assistant', text: 'Unrelated' }])} />);
    expect(screen.queryByText('Unrelated')).toBeNull();
  });

  it('monitoring: says "not measured" rather than zero', () => {
    const m = { ok: true as const, at: 1, cpu: { percent: null, cores: 8 }, memory: { totalBytes: 8 * 1024 ** 3, usedBytes: 2 * 1024 ** 3 }, disk: null, battery: null, gpu: null, network: { online: true }, app: null, activeApp: null };
    expect(metricValue(m, 'cpu')).toBeNull();
    expect(metricValue(m, 'memory')).toEqual(['2.0 GB / 8.0 GB', 25]);
    expect(metricValue(m, 'network')).toEqual(['Online', null]);
  });
});
