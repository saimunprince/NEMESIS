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
import { NotesPage } from './notes/NotesPage';
import { TodosPage } from './todos/TodosPage';
import { WorldPage } from './world/WorldPage';
import { PastChatView } from './history/PastChatView';
import { normalizeChats } from './history/pastChats';
import { ThoughtsPage } from './awareness/ThoughtsPage';
import { VisualHubView } from './visual/VisualHub';
import { VisualHub } from '../services/visual/hub';
import { Onboarding } from './onboarding/Onboarding';
import { LockScreen } from './facelock/LockScreen';
import { readStatus } from './facelock/logic';
import { Launcher } from './launcher/Launcher';
import { Tour } from './tour/Tour';
import { LogsView } from './logs/LogsView';
import { PresenceOverlay } from './presence/PresenceOverlay';
import { DesktopMenu } from './presence/DesktopMenu';
import { MeetingNotes } from './meeting/MeetingNotes';
import { MemoriesChip } from './assist/MemoriesChip';
import { InfoPanelWindow } from './windows/InfoPanelWindow';
import { BrowserWindowPage } from './windows/BrowserWindowPage';
import { tabStops } from '../components/focusTrap';
import { addThought } from '../services/awareness';
import { MailSection } from './mail/MailSection';
import { HomeSection } from './smarthome/HomeSection';
import { SignInScreen } from './signin/SignInScreen';
import { WhatsNewDialog } from './whatsnew/WhatsNew';
import { FeedbackDialog } from './feedback/FeedbackDialog';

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

/** Notes and to-dos live in the shared store (PostgREST): a small stand-in with one row each, that deletes too. */
const STORE = { 'jarvis-cloud-supabase-config': { url: 'http://127.0.0.1:5555', anonKey: 'anon' }, 'jarvis-cloud-token': { success: false } };
function fakeStore() {
  const tables: Record<string, Record<string, unknown>[]> = {
    notes: [{ id: 'note-000001', title: 'Groceries', body: 'milk, eggs', pinned: false, updated_at: '2026-12-01T10:00:00Z' }],
    tasks: [{ id: 'task-000001', title: 'Call the bank', status: 'open', due_at: null, all_day: false, updated_at: '2026-12-01T10:00:00Z' }],
  };
  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const table = u.pathname.split('/').pop()!;
    const id = u.searchParams.get('id')?.replace(/^eq\./, '');
    const hit = tables[table].filter((r) => !id || r.id === id);
    if (init?.method === 'DELETE') tables[table] = tables[table].filter((r) => !hit.includes(r));
    return new Response(JSON.stringify(hit));
  });
}
const feed = { ok: true, items: [{ id: 'h1', title: 'Storm reaches the coast', url: 'https://news.example/storm', source: 'Example News', publishedAt: 1 }], fetchedAt: 2, stale: false, refreshing: false };
const pastChat = normalizeChats([{ id: 'a', title: 'What can you do?', messages: [{ role: 'user', text: 'What can you do?', timestamp: 100 }, { role: 'assistant', text: 'Lots.', timestamp: 200 }] }])[0];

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
  ['Notes', (ipc, onClose) => <NotesPage ipc={ipc} fetchImpl={fakeStore()} onClose={onClose} />, STORE],
  ['To-dos', (ipc, onClose) => <TodosPage ipc={ipc} fetchImpl={fakeStore()} onClose={onClose} />, STORE],
  ['Your world', (ipc, onClose) => <WorldPage ipc={ipc} onClose={onClose} onTalk={() => {}} onAsk={() => {}} />, { 'world-feed:get': feed, 'memory:status': memoryStatus }],
  ['A past chat', (ipc, onClose) => <PastChatView ipc={ipc} chat={pastChat} onClose={onClose} onDeleted={() => {}} />, {}],
  ['Thoughts', (ipc, onClose) => {
    addThought('male_jarvis', { t: Date.now(), kind: 'said', text: 'long stretch', say: 'Stretch?', topic: 'break' });
    return <ThoughtsPage ipc={ipc} onClose={onClose} fallbackName="Jarvis" />;
  }, { 'voice-beta:get-config': { ok: true, characterId: null } }],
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

describe('the other pages, panels and windows (plan D14, second pass)', () => {
  it('Settings, Phone, signed in with a link: every control named, "Copied" is said', async () => {
    const bridge = fakeBridge({ 'voice-beta:get-config': { ok: true }, 'phone-link:info': { signedIn: true, hosted: true, urls: ['https://phone.example/app'], qr: 'data:image/png;base64,AAAA' }, 'clipboard-write': { success: true } });
    render(<SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="phone" />);
    await settle();
    expect(screen.getByRole('img', { name: /scan with your phone/ })).toBeTruthy();
    expect(unnamed()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    await settle();
    expect(screen.getAllByRole('status').some((s) => s.textContent === 'Copied')).toBe(true);
  });

  /** [name, the panel, a text it shows when drawn with its data (so an error screen does not pass)] */
  const PANELS: [string, () => JSX.Element, string?][] = [
    ['Visual Hub', () => {
      const ipc = createIpcClient(fakeBridge({}).bridge);
      return <VisualHubView hub={new VisualHub({ ipc, newId: () => 'r' })} ipc={ipc} onClose={() => {}} />;
    }],
    ['First setup', () => <Onboarding ipc={createIpcClient(fakeBridge({ 'language:get': { mode: 'en' }, 'load-user-profile': {}, 'voice-beta:get-config': { ok: true }, 'memory:status': { ok: true } }).bridge)} rerun={false} onDone={() => {}} onOpenSettings={() => {}} />],
    ['Sign-in screen', () => <SignInScreen ipc={createIpcClient(fakeBridge({}).bridge)} mode="signin" onSignedIn={() => {}} onLocalOnly={() => {}} />],
    ["What's new", () => <WhatsNewDialog version="1.0.0" onClose={() => {}} />],
    ['Feedback', () => <FeedbackDialog ipc={createIpcClient(fakeBridge({}).bridge)} onClose={() => {}} />],
    ['Lock screen', () => <LockScreen ipc={createIpcClient(fakeBridge({}).bridge)} status={readStatus({ ok: true, enabled: true, locked: true, pinLength: 4, attemptsLeft: 5, lockoutMs: 0 } as never)} onStatus={() => {}} />],
    ['Launcher', () => <Launcher commands={[{ id: 'memory', label: 'Open memory', run: () => {} } as never]} onClose={() => {}} />],
    ['Tour', () => <Tour onClose={() => {}} />],
    ['Logs', () => <LogsView ipc={createIpcClient(fakeBridge({}).bridge)} />],
    ['Mail and calendar, one connected', () => {
      const provider = (id: 'google' | 'microsoft', extra: object) => ({ id, name: id, clientId: 'client-id', hasSecret: true, needsSecret: id === 'google', connected: false, address: '', error: '', connecting: false, redirectUri: '', revokes: id === 'google', ...extra });
      const status = { ok: true, locked: false, secure: true, busy: { mail: false, calendar: false }, providers: [provider('google', { connected: true, address: 'me@example.com' }), provider('microsoft', {})] };
      return <MailSection ipc={createIpcClient(fakeBridge({ 'mail-calendar:status': status }).bridge)} />;
    }, 'me@example.com'],
    ['Smart home, connected', () => {
      const status = { ok: true, locked: false, secure: true, busy: false, configured: true, url: 'http://192.168.1.20:8123', hasToken: true, urlWarning: false, https: false, allow: { domains: { light: 'control', lock: 'off' }, areas: [], entities: [] }, domains: { light: { risk: 'control', modes: ['off', 'read', 'control'] }, lock: { risk: 'approve', modes: ['off', 'read', 'approve'] } } };
      return <HomeSection ipc={createIpcClient(fakeBridge({ 'home:status': status }).bridge)} />;
    }, 'Locks'],
    ['Info panel window', () => <InfoPanelWindow ipc={createIpcClient(fakeBridge({ 'get-info-panel-data': { panelId: 'p', title: 'Dal', content: '[More](https://example.com)' } }).bridge)} panelId="p" />],
    ['Browser window', () => <BrowserWindowPage ipc={createIpcClient(fakeBridge({}).bridge)} url="https://example.com/news" />],
    ['Floating window', () => {
      window.electronAPI = { invoke: vi.fn() as never, send: () => {}, on: () => () => {} };
      return <PresenceOverlay ipc={{ available: true, invoke: vi.fn(async () => ({})), on: () => () => {} } as never} />;
    }],
  ];

  it.each(PANELS)('%s: every control is named', async (_name, panel, sign) => {
    render(panel());
    await settle();
    if (sign) expect(screen.getAllByText(new RegExp(sign)).length).toBeGreaterThan(0);
    expect(unnamed()).toEqual([]);
    delete window.electronAPI;
  });

  it('Notes: after a delete the focus stays in the page, so Escape still closes it', async () => {
    const onClose = vi.fn();
    render(<NotesPage ipc={createIpcClient(fakeBridge(STORE).bridge)} fetchImpl={fakeStore()} onClose={onClose} />);
    await settle();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await screen.findByRole('button', { name: /Groceries/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete this note?' })).getByRole('button', { name: 'Delete' }));
    await screen.findByText('Note deleted.');
    await settle();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('setup: Tab stays inside; Escape closes it when run again from Settings, never on the first run', async () => {
    const answers = { 'language:get': { mode: 'en' }, 'load-user-profile': {}, 'voice-beta:get-config': { ok: true }, 'memory:status': { ok: true } };
    const first = vi.fn();
    render(<Onboarding ipc={createIpcClient(fakeBridge(answers).bridge)} rerun={false} onDone={first} onOpenSettings={() => {}} />);
    await settle();
    const dialog = screen.getByRole('dialog');
    const stops = tabStops(dialog);
    stops[stops.length - 1].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);
    stops[0].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(stops[stops.length - 1]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    cleanup();

    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const again = vi.fn();
    const { unmount } = render(<Onboarding ipc={createIpcClient(fakeBridge(answers).bridge)} rerun onDone={again} onOpenSettings={() => {}} />);
    await settle();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(again).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('setup run again from Settings: Escape closes it and the focus goes back to the Settings button', async () => {
    const ipc = fakeBridge({ 'cloud-account:status': { configured: true, signedIn: true, email: 'me@example.com', userId: 'u1', phoneUrl: '' } });
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('{"ok":true}')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    await screen.findByLabelText('Message to Jarvis');
    const settings = screen.getByRole('button', { name: 'Settings' });
    settings.focus();
    fireEvent.click(settings);
    fireEvent.click(screen.getByRole('button', { name: /^Interface/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run the setup again' }));
    await settle();
    const setup = screen.getByRole('dialog');
    expect(setup.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(settings);
  });

  it('meeting notes: the focus follows the card from "Take notes" to the start panel, and Escape closes it', async () => {
    const fake = fakeBridge({
      'facelock:status': { ok: true, enabled: false, locked: false },
      'meeting:status': { ok: true, session: null, settings: { offer: true, keepAudio: false, summary: true }, route: 'google', brain: 'anthropic' },
    });
    render(<MeetingNotes ipc={createIpcClient(fake.bridge)} />);
    await settle();
    act(() => fake.emit('awareness:event', { type: 'tick', micInCallBy: 'Zoom' }));
    const take = await screen.findByRole('button', { name: 'Take notes' });
    expect(document.activeElement).not.toBe(take); // the offer comes by itself: it does not take the focus
    take.focus();
    fireEvent.click(take);
    await screen.findByRole('button', { name: 'Start recording' });
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    expect(unnamed()).toEqual([]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
  });

  it('menus on the home screen: Escape from inside hands the focus back to their button', async () => {
    const state = { prefs: { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true }, supported: { overlay: true, wallpaper: true }, overlay: true, wallpaper: { status: 'off', error: null } };
    render(<DesktopMenu ipc={createIpcClient(fakeBridge({ 'presence:get-state': state }).bridge)} />);
    const button = screen.getByRole('button', { name: 'Jarvis on the desktop' });
    fireEvent.click(button);
    await settle();
    const inside = within(screen.getByRole('dialog')).getAllByRole('checkbox')[0];
    inside.focus();
    fireEvent.keyDown(inside, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    cleanup();

    render(<MemoriesChip memories={[{ id: 1, text: 'Prefers tea over coffee' }]} />);
    const chip = screen.getByRole('button', { name: 'Used 1 memory' });
    fireEvent.click(chip);
    within(screen.getByRole('dialog')).getAllByRole('button')[0].focus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('Visual Hub: Escape closes it', async () => {
    const onClose = vi.fn();
    const ipc = createIpcClient(fakeBridge({}).bridge);
    render(<VisualHubView hub={new VisualHub({ ipc, newId: () => 'r' })} ipc={ipc} onClose={onClose} />);
    const box = screen.getByLabelText('Describe a page to draw');
    box.focus();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
