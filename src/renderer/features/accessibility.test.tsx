import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createIpcClient } from '../services/ipc';
import { fakeBridge, fakeRtc } from '../test/fakes';
import { App } from '../app/App';
import { SessionDepsContext } from '../hooks/useJarvis';
import { SettingsView, SECTIONS } from './settings/SettingsView';
import { MemoryPage } from './memory/MemoryPage';
import { SkillsPage } from './skills/SkillsPage';
import { RoutinesPage } from './routines/RoutinesPage';
import { CharacterPage } from './character/CharacterPage';
import { StatusPage } from './status/StatusPage';

/**
 * Plan D14: the main pages for someone who cannot use a mouse, or uses a screen reader.
 * Every control has a name a screen reader can say, each page is a named dialog that takes the
 * focus, and Escape closes it. (Tab staying inside: pageShell.test.tsx and settings.test.tsx.)
 */
const ROLES = ['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'slider', 'spinbutton', 'tab', 'menuitem', 'option'] as const;

/** The controls a screen reader could only call "button" or "edit", with nothing to tell them apart. */
function unnamed(root: HTMLElement = document.body): string[] {
  return ROLES.flatMap((role) => within(root).queryAllByRole(role, { name: (name) => name.trim() === '' }).map((el) => `${role}: ${el.outerHTML.slice(0, 160)}`));
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

const memoryRow = { id: 1, uid: 'm_1', type: 'preference', text_original: 'Prefers tea over coffee', origin: 'stated', source: 'user_said', confidence: 1, status: 'active', pinned: 0, recorded_at: 1, updated_at: 2, superseded_by: null };
const memoryStatus = {
  ok: true,
  enabled: true,
  ready: true,
  paused: false,
  stats: { memories: 1, candidates: 0, pinned: 0, sessions: 1, turns: 3, openIntentions: 0 },
  pinned: { count: 0, chars: 0, max: 12, maxChars: 1200 },
  embeddings: { enabled: true, state: 'ready', model: 'embed', indexed: 1, total: 1, lastError: '' },
};
const routine = {
  id: 'r-1',
  name: 'Morning',
  kind: 'prompt',
  prompt: 'Weather today',
  schedule: { type: 'daily', time: '08:00' },
  delivery: { desktop: true, chat: true, phone: false },
  paused: false,
  done: false,
  createdAt: 1,
  nextAt: 2,
  lastRunAt: 1,
  lastStatus: 'ok',
  lastResult: 'Sunny.',
  lastError: '',
  waiting: null,
  history: [],
};

const PAGES: [string, (ipc: ReturnType<typeof createIpcClient>, onClose: () => void) => JSX.Element, Record<string, unknown>][] = [
  ['Memory', (ipc, onClose) => <MemoryPage ipc={ipc} onClose={onClose} />, { 'memory:status': memoryStatus, 'memory:list': { ok: true, items: [memoryRow] } }],
  [
    'Skills',
    (ipc, onClose) => <SkillsPage ipc={ipc} onClose={onClose} />,
    { 'skills-get-all': { success: true, skills: [{ name: 'weekly-report', description: 'Writes my weekly report', enabled: true, usable: true, problems: [], warnings: [], version: '1.0.0', permissions: [] }] } },
  ],
  ['Routines', (ipc, onClose) => <RoutinesPage ipc={ipc} onClose={onClose} />, { 'routines:list': { ok: true, routines: [routine], settings: { maxRunsPerDay: 12 }, today: { runs: 0, max: 12 }, running: null, locked: false } }],
  ['Character', (ipc, onClose) => <CharacterPage ipc={ipc} onClose={onClose} conversationLive={false} storage={window.localStorage} />, { 'voice-beta:get-config': { ok: true, characterId: null } }],
  ['Status', (ipc, onClose) => <StatusPage ipc={ipc} onClose={onClose} />, { 'sidecars:status': { ok: true, sidecars: [{ name: 'voice-engine', state: 'running', restarts: 0 }] } }],
];

describe('the main pages, for keyboard and screen-reader users', () => {
  it.each(PAGES)('%s: a named dialog with the focus inside, every control named, Escape closes it', async (_name, page, answers) => {
    const onClose = vi.fn();
    render(page(createIpcClient(fakeBridge(answers).bridge), onClose));
    await settle();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getAllByRole('button').length).toBeGreaterThan(1);
    expect(unnamed()).toEqual([]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Settings: every section has only named controls', async () => {
    const config = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], keys: { gemini: { set: true, hint: '…9f3k' } }, availableProviders: ['gemini'], voice: 'live', speech: 'cloud', fallback: [] };
    // Phone needs a signed-in account and its own answers; it is covered by its own tests.
    for (const section of SECTIONS.filter((s) => s.id !== 'phone')) {
      const bridge = fakeBridge({ 'voice-beta:get-config': config, 'voice-beta:reminders': { ok: true, items: [] } });
      render(<SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section.id} />);
      await settle();
      expect(screen.getByRole('dialog', { name: 'Settings' }).contains(document.activeElement)).toBe(true);
      expect({ section: section.id, unnamed: unnamed() }).toEqual({ section: section.id, unnamed: [] });
      cleanup();
    }
  }, 60_000);

  it('Home: every control is named, and the conversation is a live log', async () => {
    const ipc = fakeBridge({ 'cloud-account:status': { configured: true, signedIn: true, email: 'me@example.com', userId: 'u1', phoneUrl: '' } });
    const rtc = fakeRtc();
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: rtc.factory, fetchImpl: vi.fn(async () => new Response('{"ok":true}')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    await screen.findByLabelText('Message to Jarvis');
    await settle();
    expect(unnamed()).toEqual([]);
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('polite');
  });
});
