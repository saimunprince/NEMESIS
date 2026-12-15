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
import { Explore, tx as exploreText } from './explore/Explore';
import { EXPLORE_STEPS } from './explore/script';
import type { ClipPlayer } from './explore/narrator';
import { BillingPanel } from './billing/BillingPanel';
import { EnrolDialog } from './facelock/EnrolDialog';
import { ClipboardOffer } from './clipboard/ClipboardOffer';
import { ApprovalBanner } from './approval/ApprovalBanner';
import { WallpaperPage } from './presence/WallpaperPage';
import { Ring } from './gesture/GestureHud';
import { PageShell } from '../components/PageShell';
import { t, type MessageKey } from '../i18n';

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

describe('the last surfaces (plan D14, last pass)', () => {
  const stillClip: ClipPlayer = { play() {}, pause() {}, resume: () => false, stop() {} };

  it('Explore: a named dialog with the focus inside; Pause going away on the last stop does not drop the focus', async () => {
    const onClose = vi.fn();
    const ipc = createIpcClient(fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: 'male_jarvis' } }).bridge);
    render(<Explore ipc={ipc} onClose={onClose} autoPlay={false} player={stillClip} steps={EXPLORE_STEPS.slice(0, 2)} />);
    await settle();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(unnamed()).toEqual([]);
    const play = screen.getByRole('button', { name: exploreText('explore.play') });
    play.focus();
    fireEvent.keyDown(play, { key: 'ArrowRight' });
    await settle();
    expect(screen.queryByRole('button', { name: exploreText('explore.play') })).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /** Made-up payment details, as electron/services/billing.js hands them to the page. */
  const billing = {
    'app-config:get': {
      supportEmail: '',
      hasSupport: false,
      channelUrl: '',
      hasPayment: true,
      payment: { whatsappNumber: '', card: { enabled: false }, notice: { text: '', tone: 'info' }, methods: [{ id: 'alpha', iconId: 'wallet', enabled: true, total: 'T-111', tabLabel: 'Alpha Pay', fields: [{ label: 'Alpha Pay number', value: '000-ALPHA', copyId: 'alpha-number', mono: true }] }] },
    },
    'access-check': { success: true, approved: true, authoritative: false, source: 'local', email: '', license: { byok: true, lifetime: true, kind: 'lifetime' } },
    'payment-claim-status': { success: true, claim: null },
  };

  it('Billing: a named dialog, every control named, Tab stays inside, Escape closes; "Copied" is said', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    const onClose = vi.fn();
    render(<BillingPanel ipc={createIpcClient(fakeBridge(billing).bridge)} onClose={onClose} />);
    await screen.findByText('T-111');
    const dialog = screen.getByRole('dialog', { name: 'Licence and payment' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(unnamed()).toEqual([]);
    const stops = tabStops(dialog);
    stops[stops.length - 1].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Alpha Pay number' }));
    await settle();
    // Words inside a named button are not read out; the news is said by a status beside it.
    const said = screen.getAllByRole('status').filter((s) => s.textContent === 'Copied');
    expect(said).toHaveLength(1);
    expect(said[0].closest('button')).toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Billing opened from Settings: Tab stays in the Billing window, Escape closes only it', async () => {
    const onClose = vi.fn();
    render(<SettingsView ipc={createIpcClient(fakeBridge({ 'voice-beta:get-config': { ok: true }, ...billing }).bridge)} open onClose={onClose} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="billing" />);
    await settle();
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Billing' }));
    await screen.findByText('T-111');
    const dialog = screen.getByRole('dialog', { name: 'Licence and payment' });
    const stops = tabStops(dialog);
    stops[stops.length - 1].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    stops[0].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Licence and payment' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Face Lock set-up window: a named dialog, every control named, Tab stays inside, Escape closes', async () => {
    const onClose = vi.fn();
    render(<EnrolDialog ipc={createIpcClient(fakeBridge({}).bridge)} pinLength={6} rescan={false} onStatus={() => {}} onClose={onClose} />);
    await settle();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(unnamed()).toEqual([]);
    const stops = tabStops(dialog);
    stops[stops.length - 1].focus();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clipboard offer: never takes the focus by itself; an action pressed by keyboard keeps it, and the answer is read', async () => {
    const fake = fakeBridge({ 'clipboard-actions:run': { ok: true, text: 'A short summary.' } });
    render(<ClipboardOffer ipc={createIpcClient(fake.bridge)} />);
    act(() => fake.emit('clipboard-actions:offer', { text: 'Some text that was copied.' }));
    const card = screen.getByRole('dialog', { name: t('clip.label') });
    expect(card.contains(document.activeElement)).toBe(false);
    expect(unnamed()).toEqual([]);
    const summarise = screen.getByRole('button', { name: t('clip.summarise') });
    summarise.focus();
    fireEvent.click(summarise);
    await screen.findByText('A short summary.');
    await settle();
    expect(document.activeElement?.textContent).toBe('A short summary.');
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('approval banner: read out at once, Approve and Deny named and reachable, Escape answers Deny, the focus goes back', async () => {
    const fake = fakeBridge({ 'voice-beta:approve-answer': { ok: true, delivered: true } });
    render(<ApprovalBanner ipc={createIpcClient(fake.bridge)} />);
    const opener = document.createElement('button');
    opener.textContent = 'Chat';
    document.body.appendChild(opener);
    opener.focus();
    act(() => fake.emit('voice-beta:approve', { id: 'q1', summary: 'Delete the folder Old photos', timeoutSecs: 60 }));
    // An alert dialog that takes the focus is read out by its name and description.
    const card = screen.getByRole('alertdialog', { name: t('approve.title') });
    expect(document.getElementById(card.getAttribute('aria-describedby')!)?.textContent).toBe('Delete the folder Old photos');
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: t('approve.deny') }));
    expect(within(card).getByRole('button', { name: t('approve.approve') })).toBeTruthy();
    expect(within(card).getByText(t('approve.leftLabel', { n: 60 }))).toBeTruthy();
    expect(unnamed()).toEqual([]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:approve-answer', { id: 'q1', approved: false });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(opener);

    // Two at once: answering the first hands the focus to the next.
    act(() => {
      fake.emit('voice-beta:approve', { id: 'q2', summary: 'One' });
      fake.emit('voice-beta:approve', { id: 'q3', summary: 'Two' });
    });
    fireEvent.click(document.activeElement as Element);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: t('approve.approve') }));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('approval banner over a page: Tab goes from the page to the question and back, never to the app behind', async () => {
    const fake = fakeBridge({});
    render(
      <>
        <PageShell id="pg" title="A page" icon="close" onClose={() => {}}>
          <button type="button">Inside</button>
        </PageShell>
        <ApprovalBanner ipc={createIpcClient(fake.bridge)} />
      </>,
    );
    act(() => fake.emit('voice-beta:approve', { id: 'q1', summary: 'Restart the PC' }));
    const page = screen.getByRole('dialog');
    const deny = screen.getByRole('button', { name: t('approve.deny') });
    const approve = screen.getByRole('button', { name: t('approve.approve') });
    const inside = screen.getByRole('button', { name: 'Inside' });
    inside.focus();
    fireEvent.keyDown(inside, { key: 'Tab' });
    expect(document.activeElement).toBe(deny);
    approve.focus();
    fireEvent.keyDown(approve, { key: 'Tab' });
    expect(document.activeElement).toBe(tabStops(page)[0]);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(approve);
    deny.focus();
    fireEvent.keyDown(deny, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(inside);
  });

  it('approval banner during the tour: Escape on the question answers Deny and leaves the tour open', async () => {
    const fake = fakeBridge({ 'voice-beta:approve-answer': { ok: true, delivered: true } });
    const onClose = vi.fn();
    render(
      <>
        <Tour onClose={onClose} />
        <ApprovalBanner ipc={createIpcClient(fake.bridge)} />
      </>,
    );
    act(() => fake.emit('voice-beta:approve', { id: 'q1', summary: 'Restart the PC' }));
    const deny = screen.getByRole('button', { name: t('approve.deny') });
    expect(document.activeElement).toBe(deny);
    fireEvent.keyDown(deny, { key: 'Escape' });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:approve-answer', { id: 'q1', approved: false });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Visual Hub: Escape from a section in the Explain list closes the list and hands the focus to its button', async () => {
    const onClose = vi.fn();
    const fake = fakeBridge({ 'voice-beta:visual-run': { ok: true, run: 'x' } });
    const ipc = createIpcClient(fake.bridge);
    const hub = new VisualHub({ ipc, newId: () => 'run-1' });
    render(<VisualHubView hub={hub} ipc={ipc} onClose={onClose} onExplain={async () => true} />);
    await act(async () => {
      await hub.request({ brief: 'jet engine', title: 'Jet engine', origin: 'user' });
    });
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: '<html><body><h1>Jet engine</h1><section><h2>Turbine</h2><p>Hot gas spins it.</p></section></body></html>' }));
    act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' }));
    const button = await screen.findByRole('button', { name: t('vtools.explain' as MessageKey) });
    fireEvent.click(button);
    const section = screen.getByRole('button', { name: `${t('vtools.explainThis' as MessageKey)}: Turbine` });
    expect(unnamed()).toEqual([]);
    section.focus();
    fireEvent.keyDown(section, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: `${t('vtools.explainThis' as MessageKey)}: Turbine` })).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(onClose).not.toHaveBeenCalled();
    hub.dispose();
  });

  it('living wallpaper and gesture HUD: nothing to press or reach by Tab, and nothing a screen reader would call unnamed', async () => {
    const realContext = window.HTMLCanvasElement.prototype.getContext;
    window.HTMLCanvasElement.prototype.getContext = (() => null) as never;
    window.electronAPI = { invoke: vi.fn() as never, send: () => {}, on: () => () => {} };
    try {
      const { container } = render(<WallpaperPage ipc={{ available: true, invoke: vi.fn(), on: () => () => {} } as never} />);
      await settle();
      expect(screen.getAllByRole('img', { name: t('pres.wallpaper') }).length).toBeGreaterThan(0);
      expect(tabStops(container)).toEqual([]);
      expect(unnamed()).toEqual([]);
      cleanup();
      const hud = render(<Ring view={{ mode: 'wheel', pinch: 0, arming: 0, wheel: 2, action: '', actionAt: 0 }} />);
      expect(tabStops(hud.container)).toEqual([]);
      expect(hud.container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(unnamed()).toEqual([]);
    } finally {
      window.HTMLCanvasElement.prototype.getContext = realContext;
      delete window.electronAPI;
    }
  });
});
