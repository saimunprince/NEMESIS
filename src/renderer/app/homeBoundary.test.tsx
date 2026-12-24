import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../services/ipc';
import { fakeBridge, fakeRtc } from '../test/fakes';
import { SessionDepsContext } from '../hooks/useJarvis';
import { SEEN_KEY } from '../features/onboarding/logic';

// A11 / A7 (production readiness): a throw in the home screen's parts (orb Stage, chat drawer, TopBar)
// must stop at that part, never blank the window.
const state = vi.hoisted(() => ({ stageBroken: true, chatBroken: false }));

vi.mock('../features/stage/Stage', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/stage/Stage')>();
  return {
    ...real,
    Stage: (props: Parameters<typeof real.Stage>[0]) => {
      if (state.stageBroken) throw new TypeError('stage exploded');
      return real.Stage(props);
    },
  };
});

vi.mock('../features/chat/ChatPanel', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/chat/ChatPanel')>();
  return {
    ...real,
    ChatPanel: (props: Parameters<typeof real.ChatPanel>[0]) => {
      if (state.chatBroken) throw new TypeError('chat exploded');
      return real.ChatPanel(props);
    },
  };
});

const { App } = await import('./App');

const quiet = (event: ErrorEvent) => event.preventDefault();

function renderApp() {
  const ipc = fakeBridge({});
  render(
    <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
      <App />
    </SessionDepsContext.Provider>,
  );
}

describe('home screen error boundaries', () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    localStorage.setItem(SEEN_KEY, 'true');
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.addEventListener('error', quiet);
  });
  afterEach(() => {
    window.removeEventListener('error', quiet);
    logged.mockRestore();
    state.stageBroken = true;
    state.chatBroken = false;
    localStorage.clear();
  });

  it('a Stage that throws shows a small recoverable panel; the TopBar stays usable; retry brings it back', async () => {
    renderApp();
    expect(await screen.findByRole('button', { name: 'Settings' }, { timeout: 8000 })).toBeTruthy();
    const alert = await screen.findByText('This part failed', undefined, { timeout: 8000 });
    expect(alert).toBeTruthy();
    // The whole-window fallback did not take over.
    expect(document.querySelector('[data-failed="window"]')).toBeNull();
    expect(logged.mock.calls.some((c: unknown[]) => String(c[0]).includes('scope=home:stage'))).toBe(true);
    state.stageBroken = false;
    await userEvent.click(screen.getByRole('button', { name: 'Load it again' }));
    expect(screen.queryByText('This part failed')).toBeNull();
  }, 20000);

  it('a chat panel that throws is fenced off in the drawer; the Stage and TopBar stay', async () => {
    state.stageBroken = false;
    state.chatBroken = true;
    renderApp();
    expect(await screen.findByRole('button', { name: 'Settings' }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByText('This part failed', undefined, { timeout: 8000 })).toBeTruthy();
    expect(document.querySelector('[data-failed="window"]')).toBeNull();
    expect(logged.mock.calls.some((c: unknown[]) => String(c[0]).includes('scope=home:chat'))).toBe(true);
  }, 20000);
});
