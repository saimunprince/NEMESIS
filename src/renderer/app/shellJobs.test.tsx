import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createIpcClient, resetIpcForTests } from '../services/ipc';
import { resetAwarenessForTests } from '../services/awareness';
import { fakeBridge, fakeRtc } from '../test/fakes';
import { SessionDepsContext } from '../hooks/useJarvis';

// Wave 0 R13: the awareness loop, Jarvis's voice player and the meeting recorder belong to the app
// shell. They keep running when the parts that used to hold them (the Awareness menu, the chat
// panel, the privacy strip) are not on screen, and there is one of each when those parts are.
const state = vi.hoisted(() => ({ parts: true, meetingHosts: 0 }));

vi.mock('../features/awareness/AwarenessMenu', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/awareness/AwarenessMenu')>();
  return { ...real, AwarenessMenu: (props: Parameters<typeof real.AwarenessMenu>[0]) => (state.parts ? real.AwarenessMenu(props) : null) };
});

vi.mock('../features/chat/ChatPanel', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/chat/ChatPanel')>();
  return { ...real, ChatPanel: (props: Parameters<typeof real.ChatPanel>[0]) => (state.parts ? real.ChatPanel(props) : null) };
});

vi.mock('../features/command/PrivacyStrip', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/command/PrivacyStrip')>();
  return { ...real, PrivacyStrip: (props: Parameters<typeof real.PrivacyStrip>[0]) => (state.parts ? real.PrivacyStrip(props) : null) };
});

vi.mock('../features/meeting/MeetingNotes', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/meeting/MeetingNotes')>();
  return {
    ...real,
    MeetingHost: (props: Parameters<typeof real.MeetingHost>[0]) => {
      state.meetingHosts += 1;
      return real.MeetingHost(props);
    },
  };
});

const { App } = await import('./App');

async function renderApp() {
  const fake = fakeBridge({
    'facelock:status': { ok: true, enabled: false, locked: false },
    'awareness:configure': (args: unknown) => ({ ok: true, running: (args as { enabled?: boolean }).enabled === true, focusWatcher: true }),
    'meeting:status': { ok: true, session: null, settings: { offer: true, keepAudio: false, summary: true }, route: 'google', brain: 'anthropic' },
  });
  // The meeting recorder uses the page-wide client, as in the app.
  window.electronAPI = fake.bridge;
  resetIpcForTests();
  resetAwarenessForTests();
  const view = render(
    <SessionDepsContext.Provider value={{ ipc: createIpcClient(fake.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
      <App />
    </SessionDepsContext.Provider>,
  );
  expect(await screen.findByRole('button', { name: 'Settings' }, { timeout: 8000 })).toBeTruthy();
  await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('awareness:configure', expect.anything()));
  const calls = (channel: string) => fake.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);
  return { ...fake, ...view, calls };
}

describe.each([
  ['without the Awareness menu, the chat panel and the privacy strip', false],
  ['with them on screen', true],
])('shell background jobs, %s', (_name, parts) => {
  beforeEach(() => {
    state.parts = parts;
    state.meetingHosts = 0;
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    localStorage.setItem('jarvis_awareness_consent', 'true');
  });
  afterEach(() => {
    resetIpcForTests();
    state.parts = true;
  });

  it('the awareness loop is started once, from the saved setting, and stops with the app', async () => {
    const { calls, emit, unmount } = await renderApp();
    expect(screen.queryByRole('button', { name: 'Awareness' }) !== null).toBe(parts);
    await act(async () => {});
    expect(calls('awareness:configure')).toEqual([{ enabled: true }]);
    expect(await screen.findByText('Awareness on')).toBeTruthy();
    // One listener: a moment makes one thought, not two.
    await act(async () => {
      emit('awareness:event', { type: 'tick', away: false, locked: false, micInCallBy: null });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(calls('awareness:snapshot')).toHaveLength(1);
    unmount();
    await act(async () => {
      emit('awareness:event', { type: 'tick', away: false, locked: false, micInCallBy: null });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(calls('awareness:snapshot')).toHaveLength(1);
  }, 20000);

  it('awareness stays off when the saved setting is off', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'false');
    const { calls } = await renderApp();
    await act(async () => {});
    expect(calls('awareness:configure')).toEqual([{ enabled: false }]);
    expect(screen.queryByText('Awareness on')).toBeNull();
  }, 20000);

  it("there is exactly one player for Jarvis's voice, outside the chat panel", async () => {
    const { container, unmount } = await renderApp();
    expect(container.querySelector('#nx-main') !== null).toBe(parts);
    const players = document.querySelectorAll('audio');
    expect(players).toHaveLength(1);
    expect(players[0].autoplay).toBe(true);
    expect(players[0].closest('#nx-main, #nx-drawer')).toBeNull();
    unmount();
    expect(document.querySelectorAll('audio')).toHaveLength(0);
  }, 20000);

  it('there is exactly one meeting recorder, and it hears a call start', async () => {
    const { calls, emit } = await renderApp();
    expect(document.querySelector('.nx-privacy') !== null).toBe(parts);
    expect(state.meetingHosts).toBeGreaterThan(0);
    await act(async () => {
      emit('awareness:event', { type: 'tick', away: false, locked: false, micInCallBy: 'Zoom' });
      await new Promise((r) => setTimeout(r, 50));
    });
    // One recorder asked whether to offer notes; a second one would have asked again.
    expect(calls('meeting:status')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Take notes' }) !== null).toBe(parts);
  }, 20000);
});
