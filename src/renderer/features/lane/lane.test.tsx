import { describe, expect, it } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../app/App';
import type { ReactNode } from 'react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { SessionDepsContext, useJarvis } from '../../hooks/useJarvis';
import { useDashboard } from '../../hooks/useDashboard';
import { LANE_KEY, saveLane } from '../../services/lane';
import { deskFor } from '../../services/workDesk';
import { initialChatState } from '../../state/chatMachine';
import { subsystemsOf } from '../../state/coreState';
import { ApprovalBanner } from '../approval/ApprovalBanner';
import { Composer } from '../chat/Composer';
import { PrivacyStrip } from '../command/PrivacyStrip';
import { actionsFor, runTaskCommand } from '../tasks/logic';
import { LaneSwitch } from './LaneSwitch';
import { LaneSettings, brainLine } from './LaneSettings';
import { deskError } from './strings';

function world(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({
    'voice-beta:work-task': (args: unknown) => ({ ok: true, task: (args as { task: string }).task, joined: false }),
    'voice-beta:work-stop': { ok: true, stopped: true },
    'voice-beta:work-warm': { ok: true, warmed: true },
    'voice-beta:work-idle': { ok: true },
    'voice-beta:work-status': { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] },
    'voice-beta:tasks': { ok: true, tasks: [] },
    'voice-beta:approve-answer': { ok: true, delivered: true },
    'load-user-profile': { name: 'Sam' },
    ...answers,
  });
  const ipc = createIpcClient(fake.bridge);
  const rtc = fakeRtc();
  const wrapper = ({ children }: { children: ReactNode }) => <SessionDepsContext.Provider value={{ ipc, createClient: rtc.factory }}>{children}</SessionDepsContext.Provider>;
  const calls = (channel: string) => fake.invoke.mock.calls.filter((c) => c[0] === channel);
  return { ...fake, ipc, rtc, wrapper, calls, desk: deskFor(ipc) };
}

describe('the lane switch', () => {
  it('shows the saved lane and saves a new choice where classic reads it', () => {
    render(<LaneSwitch />);
    const group = screen.getByRole('radiogroup', { name: 'Voice assistant' });
    expect(group.getAttribute('data-lane')).toBe('new');
    expect(screen.getByRole('radio', { name: 'new' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'new' }).title).toMatch(/talks with you and does the work itself/);
    expect(screen.getByRole('radio', { name: 'classic' }).title).toMatch(/bigger jobs on your PC in the background/);
    act(() => screen.getByRole('radio', { name: 'classic' }).click());
    expect(localStorage.getItem(LANE_KEY)).toBe('standard');
    expect(screen.getByRole('radio', { name: 'classic' }).getAttribute('aria-checked')).toBe('true');
    act(() => screen.getByRole('radio', { name: 'new' }).click());
    expect(localStorage.getItem(LANE_KEY)).toBe('beta');
  });

  it('starts on the lane the classic interface saved', () => {
    localStorage.setItem(LANE_KEY, 'standard');
    render(<LaneSwitch />);
    expect(screen.getByRole('radio', { name: 'classic' }).getAttribute('aria-checked')).toBe('true');
  });

  it('the text box says who gets the message', () => {
    render(<Composer state={initialChatState} onSend={() => {}} onStop={() => {}} />);
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe('Type to Jarvis Voice…');
    act(() => void saveLane('classic'));
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe('Type a job for Classic voice…');
  });
});

describe('the classic lane in the conversation', () => {
  it('a typed job goes to the work desk, not to the voice line, and its report comes back as a reply', async () => {
    saveLane('classic');
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Sort my Downloads folder'));
    await waitFor(() => expect(w.calls('voice-beta:work-task')).toHaveLength(1));
    expect(w.calls('voice-beta:work-task')[0][1]).toMatchObject({ text: 'Sort my Downloads folder', userName: 'Sam', intent: 'task', desk: w.desk.deskId });
    expect(w.calls('voice-beta:start')).toHaveLength(0);
    await waitFor(() => expect(result.current.state.turn).toBe('idle'));
    expect(result.current.state.messages.map((m) => m.role)).toEqual(['user', 'notice']);
    expect(w.desk.jobs()).toHaveLength(1);

    const task = w.desk.jobs()[0].id;
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task, kind: 'done', origin: 'task', status: 'completed', report: 'Sorted 42 files into 5 folders.', steps: 6, jobs: [] }));
    const last = result.current.state.messages[result.current.state.messages.length - 1];
    expect(last).toMatchObject({ role: 'assistant', text: 'Sorted 42 files into 5 folders.' });
    expect(w.desk.jobs()).toEqual([]);
  });

  it('in the new lane the same message goes to Jarvis Voice', async () => {
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Hello'));
    await waitFor(() => expect(w.calls('voice-beta:start')).toHaveLength(1));
    expect(w.calls('voice-beta:work-task')).toHaveLength(0);
  });

  it('starts nothing while Jarvis is locked, and says so', async () => {
    saveLane('classic');
    const w = world({ 'facelock:status': { supported: true, enabled: true, locked: true } });
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Delete the old backups'));
    await waitFor(() => expect(result.current.state.messages.some((m) => m.role === 'error')).toBe(true));
    expect(w.calls('voice-beta:work-task')).toHaveLength(0);
    expect(result.current.state.messages.find((m) => m.role === 'error')?.text).toBe(deskError('locked'));
    expect(result.current.state.turn).toBe('idle');
  });

  it('a refused job shows the reason in plain words', async () => {
    saveLane('classic');
    const w = world({ 'voice-beta:work-task': { ok: false, code: 'brain_not_claude' } });
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Do it'));
    await waitFor(() => expect(result.current.state.messages.some((m) => m.role === 'error')).toBe(true));
    expect(result.current.state.messages.find((m) => m.role === 'error')?.text).toMatch(/cannot do PC jobs/);
    expect(w.desk.jobs()).toEqual([]);
  });

  it('a stopped job and a failed job each say how they ended', async () => {
    saveLane('classic');
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Job one'));
    await waitFor(() => expect(w.desk.jobs()).toHaveLength(1));
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task: w.desk.jobs()[0].id, kind: 'done', status: 'stopped', report: '', steps: 0 }));
    expect(result.current.state.messages[result.current.state.messages.length - 1]).toMatchObject({ role: 'notice', text: 'Stopped before it started. Nothing was done on the PC.' });
    act(() => result.current.send('Job two'));
    await waitFor(() => expect(w.desk.jobs()).toHaveLength(1));
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task: w.desk.jobs()[0].id, kind: 'done', status: 'failed', report: '', steps: 2, error: 'The engine stopped before the work finished.' }));
    expect(result.current.state.messages[result.current.state.messages.length - 1]).toMatchObject({ role: 'notice', text: 'The job did not finish', detail: 'The engine stopped before the work finished.' });
  });

  it('opens no microphone in the classic lane and says why once', async () => {
    saveLane('classic');
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.startVoice());
    act(() => result.current.startVoice());
    expect(w.calls('voice-beta:start')).toHaveLength(0);
    expect(result.current.state.voice).toBe('off');
    expect(result.current.state.messages.filter((m) => m.role === 'notice')).toHaveLength(1);
    expect(await result.current.cue('Say hello')).toBe(false);
  });

  it('leaves the safety setting alone: no lane action writes the voice settings', async () => {
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => void saveLane('classic'));
    act(() => result.current.send('Tidy the Desktop'));
    await waitFor(() => expect(w.calls('voice-beta:work-task')).toHaveLength(1));
    act(() => void saveLane('new'));
    await waitFor(() => expect(w.calls('voice-beta:work-idle')).toHaveLength(1));
    expect(w.calls('voice-beta:save-config')).toHaveLength(0);
    // The job is handed over as typed: no setting, key or model travels with it from this page.
    expect(Object.keys(w.calls('voice-beta:work-task')[0][1] as object).sort()).toEqual(['desk', 'intent', 'task', 'text', 'userName']);
  });

  it('choosing classic ends the Jarvis Voice call and readies the desk; choosing new lets the engine rest', async () => {
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.send('Hello'));
    await waitFor(() => expect(result.current.state.connection).not.toBe('offline'));
    expect(w.calls('voice-beta:work-warm')).toHaveLength(0);
    act(() => void saveLane('classic'));
    await waitFor(() => expect(w.calls('voice-beta:work-warm')).toHaveLength(1));
    expect(w.calls('voice-beta:hangup').length).toBeGreaterThan(0);
    expect(result.current.state.connection).toBe('offline');
    await waitFor(() => expect(w.desk.readiness()).toEqual({ state: 'ready' }));
    act(() => void saveLane('new'));
    await waitFor(() => expect(w.calls('voice-beta:work-idle')).toHaveLength(1));
  });

  it('does not start the engine just because the page opened in the classic lane', async () => {
    saveLane('classic');
    const w = world();
    renderHook(() => useJarvis(), { wrapper: w.wrapper });
    await act(async () => {});
    expect(w.calls('voice-beta:work-warm')).toHaveLength(0);
    expect(w.calls('voice-beta:start')).toHaveLength(0);
  });
});

describe('a work-desk job in the task list', () => {
  it('shows with real status and steps, and Stop goes to the desk', async () => {
    const w = world();
    const { result } = renderHook(() => useDashboard('stopped'), { wrapper: w.wrapper });
    await waitFor(() => expect(result.current.tasks.status).toBe('ready'));
    await act(async () => void (await w.desk.start('Clean the Desktop')));
    const tasks = result.current.tasks.status === 'ready' ? result.current.tasks.value : [];
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ goal: 'Clean the Desktop', status: 'running', agent: 'Classic work desk' });
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task: tasks[0].id, kind: 'step', step: 1, label: 'Reading the Desktop' }));
    const now = result.current.tasks.status === 'ready' ? result.current.tasks.value[0] : null;
    expect(now?.progress).toBe('Reading the Desktop');
    expect(now?.steps).toEqual([{ text: 'Reading the Desktop', status: 'started' }]);
    // Only Stop is offered: the desk cannot pause.
    expect(actionsFor(now!)).toEqual(['cancel']);

    expect(await runTaskCommand(w.ipc, { action: 'cancel', id: tasks[0].id })).toEqual({ ok: true });
    expect(w.calls('voice-beta:work-stop')).toHaveLength(1);
    expect(w.calls('voice-beta:tasks').every((c) => (c[1] as { action: string }).action === 'list')).toBe(true);
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task: tasks[0].id, kind: 'done', status: 'stopped', report: '', steps: 1 }));
    expect(result.current.tasks.status === 'ready' ? result.current.tasks.value : null).toEqual([]);
  });

  it('shows even when the engine task list cannot be read', async () => {
    const w = world({ 'voice-beta:tasks': { ok: false, code: 'not_ready' } });
    const { result } = renderHook(() => useDashboard('stopped'), { wrapper: w.wrapper });
    await waitFor(() => expect(result.current.tasks.status).toBe('unavailable'));
    await act(async () => void (await w.desk.start('Job')));
    expect(result.current.tasks.status === 'ready' ? result.current.tasks.value.length : 0).toBe(1);
  });

  it('other tasks still go through the task list', async () => {
    const w = world({ 'voice-beta:tasks': { ok: true, task: { id: 't1', agent: 'a', goal: 'g', status: 'paused', progress: '', question: '', result: '' } } });
    await runTaskCommand(w.ipc, { action: 'pause', id: 't1' });
    expect(w.calls('voice-beta:tasks')[0][1]).toEqual({ action: 'pause', id: 't1' });
    expect(w.calls('voice-beta:work-stop')).toHaveLength(0);
    expect(actionsFor({ status: 'running' })).toEqual(['pause', 'cancel']);
  });
});

describe('safety in the classic lane', () => {
  it('an approval question during a work-desk job shows the same banner; Deny is sent', async () => {
    saveLane('classic');
    const w = world();
    render(<ApprovalBanner ipc={w.ipc} />);
    await act(async () => void (await w.desk.start('Empty the recycle bin')));
    act(() => w.emit('voice-beta:approve', { id: 'q7', summary: 'Empty the recycle bin', timeoutSecs: 60 }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Deny' }).click());
    expect(w.invoke).toHaveBeenCalledWith('voice-beta:approve-answer', { id: 'q7', approved: false });
  });

  it('the privacy strip shows a flag for as long as a job runs', async () => {
    const w = world();
    const sub = subsystemsOf(initialChatState, 0);
    render(<PrivacyStrip sub={sub} place="local" onMute={() => {}} />, { wrapper: w.wrapper });
    expect(screen.queryByText('PC job running')).toBeNull();
    let task = '';
    await act(async () => {
      const res = await w.desk.start('Tidy up');
      task = res.ok ? res.task : '';
    });
    expect(screen.getByText('PC job running')).toBeTruthy();
    expect(screen.getByText('Mic off')).toBeTruthy();
    // A step that names a screen tool turns the screen flag on.
    expect(screen.getByText('Screen not read')).toBeTruthy();
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task, kind: 'step', step: 1, label: 'Clicking', tool: 'mcp__computer__click' }));
    expect(screen.queryByText('Screen not read')).toBeNull();
    act(() => w.emit('voice-beta:work', { desk: w.desk.deskId, task, kind: 'done', status: 'completed', report: 'ok', steps: 1 }));
    expect(screen.queryByText('PC job running')).toBeNull();
    expect(screen.getByText('Screen not read')).toBeTruthy();
  });
});

describe('the lane in Settings', () => {
  it('says what each lane does here, where jobs run, and opens the classic interface', async () => {
    const w = world();
    render(<LaneSettings ipc={w.ipc} config={{ mode: 'custom', provider: 'anthropic', models: { anthropic: 'model-from-config' } }} />, { wrapper: w.wrapper });
    expect(screen.getByText(/Talking with the classic voice needs the classic interface/)).toBeTruthy();
    expect(screen.getByText('Claude · model-from-config')).toBeTruthy();
    act(() => screen.getByRole('radio', { name: 'classic' }).click());
    expect(localStorage.getItem(LANE_KEY)).toBe('standard');
    await act(async () => screen.getByRole('button', { name: 'Open the classic interface' }).click());
    expect(w.invoke).toHaveBeenCalledWith('ui:set', { ui: 'classic' });
  });

  it('shows Unavailable when the settings do not say where jobs run', () => {
    const w = world();
    render(<LaneSettings ipc={w.ipc} config={null} />, { wrapper: w.wrapper });
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(brainLine({ mode: 'cloud' })).toBe('Jarvis Cloud');
    expect(brainLine({ mode: 'custom', provider: 'gemini' })).toBe('Gemini');
  });

  it('says why the desk cannot run', async () => {
    saveLane('classic');
    const w = world({ 'voice-beta:work-warm': { ok: true, warmed: false, code: 'anthropic_key_missing' } });
    render(<LaneSettings ipc={w.ipc} config={null} />, { wrapper: w.wrapper });
    await act(async () => void (await w.desk.warm()));
    expect(screen.getByRole('status').textContent).toMatch(/PC jobs cannot run yet: .*no Claude \(Anthropic\) key is saved/);
  });
});

describe('the whole home screen in the classic lane', () => {
  it('types a job to the desk, keeps the microphone closed with the reason, and Stop stops the job', async () => {
    saveLane('classic');
    const w = world();
    const user = userEvent.setup();
    render(<App />, { wrapper: w.wrapper });
    await waitFor(() => expect(screen.getAllByRole('radiogroup', { name: 'Voice assistant' }).length).toBeGreaterThan(0));
    // What the lane does here is on the screen, with the way to the classic interface.
    expect(screen.getByText(/Classic work desk: type a job and it runs in the background/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open the classic interface' })).toBeTruthy();
    const mic = document.querySelector('.nx-rb-mic') as HTMLButtonElement;
    expect(mic.getAttribute('aria-disabled')).toBe('true');
    expect(mic.title).toMatch(/classic voice cannot talk in this interface/);
    await user.click(mic);
    expect(w.calls('voice-beta:start')).toHaveLength(0);

    const box = screen.getByLabelText('Message to Jarvis');
    expect(box.getAttribute('placeholder')).toBe('Type a job for Classic voice…');
    await user.type(box, 'Sort my Downloads folder{Enter}');
    await waitFor(() => expect(w.calls('voice-beta:work-task')).toHaveLength(1));
    expect(w.calls('voice-beta:start')).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByText('PC job running').length).toBeGreaterThan(0));

    const stop = await screen.findByRole('button', { name: 'Stop the job' });
    await user.click(stop);
    await waitFor(() => expect(w.calls('voice-beta:work-stop')).toHaveLength(1));
  });
});
