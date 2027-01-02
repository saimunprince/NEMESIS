import { Tour } from '../features/tour/Tour';
import { CharacterSwitchFx } from '../features/character/CharacterSwitchFx';
import { useDoubleClap } from '../hooks/useDoubleClap';
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n';
import { TopBar, type PageId } from '../components/TopBar';
import { useVisualHub } from '../features/visual/VisualHub';
import { visualHubFor } from '../services/visual/hub';
import { PastChatView } from '../features/history/PastChatView';
import { loadPastChats, type PastChat } from '../features/history/pastChats';
import { setCockpitTint } from '../services/theme';
import { useCockpitHome } from '../features/cockpit/useCockpitHome';
import { SECTION_IDS } from '../features/settings/sectionIds';
import { SettingsView } from '../features/settings/LazySettings';
import { ipc as sharedIpc } from '../services/ipc';
import { DesktopMenu } from '../features/presence/DesktopMenu';
import { ProfileMenu } from '../features/profile/ProfileMenu';
import { ThemeMenu } from '../features/theme/ThemeMenu';
import { fillComposer } from '../features/world/ask';
import { watchWakeName } from '../features/settings/wakeName';
import { wakeCommandEnabled, wakeCommandOf } from '../services/wakeCommand';
import { OPEN_PAGE_EVENT } from '../features/character/CharacterRow';
import { FeedbackButton } from '../features/feedback/FeedbackButton';
import { FeedbackDialog } from '../features/feedback/FeedbackDialog';
import { BillingButton } from '../features/billing/BillingButton';
import { BillingPanel } from '../features/billing/BillingPanel';
import { AwarenessFlag, AwarenessMenu } from '../features/awareness/AwarenessMenu';
import { useAwarenessView } from '../services/awareness';
import { useAwarenessMind } from '../features/awareness/useAwarenessMind';
import { MeetingHost } from '../features/meeting/MeetingNotes';
import { Explore } from '../features/explore/Explore';
import { ExploreButton } from '../features/explore/ExploreButton';
import { cameraInUse, useGesture } from '../features/visual/gesture';
import { HistoryRail } from '../features/history/HistoryRail';
import { ChatPanel } from '../features/chat/ChatPanel';
import { Stage } from '../features/stage/Stage';
import { panelTypes } from '../features/workspaces/registry';
import { requestPanel } from '../features/workspaces/panelRequests';
import { Panel, TasksPanel, TodoPanel } from '../features/panels/Panels';
import { SessionDepsContext, useJarvis } from '../hooks/useJarvis';
import { useDashboard } from '../hooks/useDashboard';
import { useCoreState } from '../hooks/useCoreState';
import { BootScene } from '../features/boot/BootScene';
import { bootEnabled } from '../features/boot/logic';
import { reducedMotion } from '../services/motion';
import { onUiCommand, parseUiCommand, sendUiCommand, type UiCommand } from '../services/uiCommands';
import { parseQuickCommand, quickAction, quickCommandsOn } from '../services/quickCommands';
import { quickReply } from '../services/quickReply';
import { stopInterpreterIfAsked } from '../services/interpreter';
import { interpText } from '../features/assist/strings';
import { PrivacyStrip } from '../features/command/PrivacyStrip';
import { processingPlace } from '../features/command/logic';
import { getSelfState } from '../services/selfAwareness';
import { ApprovalBanner } from '../features/approval/ApprovalBanner';
import { useBrowserOverlay } from '../services/browser/overlay';
import { SafeModeBanner } from '../features/status/SafeModeBanner';
import { UploadConsent } from '../features/signin/UploadConsent';
import { MemoryRecoveryBanner } from '../features/memory/MemoryRecoveryBanner';
import { ClipboardOffer } from '../features/clipboard/ClipboardOffer';
import { LockScreen } from '../features/facelock/LockScreen';
import { useFaceLock } from '../features/facelock/useFaceLock';
import { OpenOnce } from '../features/facelock/OpenOnce';
import { useIdentity, useIdentityWatch } from '../features/people/useIdentity';
import { IdentityChip } from '../features/people/IdentityChip';
import { Onboarding } from '../features/onboarding/Onboarding';
import { QuietIndicator } from '../features/proactive/QuietIndicator';
import { AccountGate, type GateAccount } from '../features/signin/AccountGate';
import { needsOnboarding, takeSetupOutcome, type SetupOutcome } from '../features/onboarding/logic';
import { SetupOutcomeNote } from '../features/onboarding/SetupOutcomeNote';
import { watchBrainHealth } from '../services/brainHealth';
import type { SectionId } from '../features/settings/SettingsView';
import { useSystemMetrics } from '../hooks/useSystemMetrics';
import { SystemAwareness } from '../features/command/SystemAwareness';
import { IntelligenceAwareness } from '../features/command/IntelligenceAwareness';
import { ActionTrail } from '../features/command/ActionTrail';
import { ConsolePanel } from '../features/console/ConsolePanel';
import { Icon } from '../components/Icon';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { Launcher, type LauncherCommand } from '../features/launcher/Launcher';
import { VoiceDiagnostics } from '../features/status/VoiceDiagnostics';
import { SFX_EVENT, installUiSounds, setSfxEnabled, sfx, sfxEnabled, sfxForState } from '../services/sfx';
import { QUALITIES, setQualityChoice } from '../services/quality';
import { usePresenceHost } from '../features/presence/usePresenceHost';
import { usePttKey } from '../hooks/usePttKey';
import { useRemoteLink } from '../features/remote/useRemoteLink';
import { useAskRelay } from '../features/area-select/useAskRelay';
import { activityLine } from '../features/stage/Stage';
import { onScreenWork } from '../state/coreState';

// PS-06: the full pages load when first opened, not with the home screen (smaller start-up script and heap).
const MemoryPage = lazy(() => import('../features/memory/MemoryPage').then((m) => ({ default: m.MemoryPage })));
const SkillsPage = lazy(() => import('../features/skills/SkillsPage').then((m) => ({ default: m.SkillsPage })));
const CharacterPage = lazy(() => import('../features/character/CharacterPage').then((m) => ({ default: m.CharacterPage })));
const WorldPage = lazy(() => import('../features/world/WorldPage').then((m) => ({ default: m.WorldPage })));
const NotesPage = lazy(() => import('../features/notes/NotesPage').then((m) => ({ default: m.NotesPage })));
const TodosPage = lazy(() => import('../features/todos/TodosPage').then((m) => ({ default: m.TodosPage })));
const RoutinesPage = lazy(() => import('../features/routines/RoutinesPage').then((m) => ({ default: m.RoutinesPage })));
const StatusPage = lazy(() => import('../features/status/StatusPage').then((m) => ({ default: m.StatusPage })));
const SelfPage = lazy(() => import('../features/self/SelfPage').then((m) => ({ default: m.SelfPage })));

const pageStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The drawer's last state ('closed' or a tab) is kept for the next start. */
const DRAWER_KEY = 'jarvis-next:drawer';
const DRAWER_TABS = ['chat', 'system', 'work', 'console'] as const;
type DrawerTab = (typeof DRAWER_TABS)[number];
const TAB_LABEL = { chat: 'drawer.chat', system: 'drawer.system', work: 'drawer.work', console: 'drawer.console' } as const;

/**
 * The app shell:
 *   top     brand, pages (World, Notes, To-dos, Memory, Skills, Character), the privacy flags
 *   home    the orb with this PC's and Jarvis's readings round it, the words of the turn, and
 *           one bar for speech and typing — or the Visual Hub over the orb
 *   drawer  on the right, closed until asked for: the conversation, the system readouts, and
 *           the work lists (to-dos, background work, chats), and the Console (what Jarvis is doing, live)
 */
export function App() {
  const deps = useContext(SessionDepsContext);
  const ipc = deps.ipc ?? sharedIpc();
  // Signed out, none of the shell below is mounted (features/signin/AccountGate.tsx).
  // Locked at the start, the shell waits for the first unlock too (features/facelock/OpenOnce.tsx).
  return <AccountGate ipc={ipc}>{(account) => <OpenOnce ipc={ipc}><Shell account={account} /></OpenOnce>}</AccountGate>;
}

/** The pages the cockpit can show (PAGES in electron/services/cockpit-pages.js, without Settings). */
const COCKPIT_PAGES = ['visual', 'notes', 'todos', 'routines', 'memory', 'skills', 'character', 'world', 'status', 'self'] as const;
/** …and what is no page of its own: the top bar's pop-ups and the windows over the shell, as `menu.x` and `dialog.x`. */
const COCKPIT_PARTS = ['menu.aware', 'menu.desktop', 'dialog.voice', 'dialog.billing', 'dialog.feedback'] as const;

function Shell({ account }: { account: GateAccount }) {
  const deps = useContext(SessionDepsContext);
  const jarvis = useJarvis();
  const dashboard = useDashboard(jarvis.state.engine, jarvis.state.connection);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [page, setPage] = useState<PageId | null>(null);
  const [past, setPast] = useState<PastChat[] | string | null>(null);
  const [pastOpen, setPastOpen] = useState<PastChat | null>(null);
  const ipc = deps.ipc ?? sharedIpc();
  const hub = useMemo(() => visualHubFor(ipc), [ipc]);
  const hubState = useVisualHub(hub);
  // The Visual Hub is drawn over the orb when asked for.
  const [visualOpen, setVisualOpen] = useState(false);
  const [ownDrawer, setDrawerState] = useState<DrawerTab | null>(() => {
    const saved = pageStorage()?.getItem(DRAWER_KEY);
    return (DRAWER_TABS as readonly string[]).includes(saved ?? '') ? (saved as DrawerTab) : null;
  });
  // In the cockpit's frame the drawer fills the window at the tab asked for; the user's own drawer is left as it was.
  const [deskTab, setDeskTab] = useState<DrawerTab | null>(null);
  const [part, setPart] = useState<(typeof COCKPIT_PARTS)[number] | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const drawer = deskTab ?? ownDrawer;
  const deskNow = useRef(deskTab);
  deskNow.current = deskTab;
  const [lastTab, setLastTab] = useState<DrawerTab>(drawer ?? 'chat');
  const setDrawer = useCallback((next: DrawerTab | null) => {
    if (deskNow.current) { setDeskTab(next); return; }
    setDrawerState(next);
    if (next) setLastTab(next);
    try {
      pageStorage()?.setItem(DRAWER_KEY, next ?? 'closed');
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  }, []);
  const system = useSystemMetrics(ipc);
  // How many memories are stored: read as the app opens and again after the Memory page closes.
  const [memories, setMemories] = useState<number | null>(null);
  useEffect(() => {
    if (page === 'memory') return undefined;
    let live = true;
    void Promise.resolve(ipc.invoke('memory:status'))
      .then((s) => {
        if (live) setMemories(s && s.ok === true && s.enabled === true ? s.stats.memories : null);
      })
      .catch(() => live && setMemories(null));
    return () => {
      live = false;
    };
  }, [ipc, page]);
  const lock = useFaceLock(ipc);
  const [setup, setSetup] = useState<'first' | 'rerun' | null>(() => (needsOnboarding(pageStorage()) ? 'first' : null));
  const [settingsSection, setSettingsSection] = useState<SectionId>('keys');
  // Goes up at every request for a section: asking for the same one again still goes there.
  const [settingsAsk, setSettingsAsk] = useState(0);
  const [settingsRound, setSettingsRound] = useState(0);

  useEffect(() => watchBrainHealth(ipc), [ipc]);

  // The core shows real state: the chat machine, open approval questions, and the wake word event.
  // Hearing the wake word opens the microphone, as saying the name is meant to.
  const [approvals, setApprovals] = useState(0);
  // Behind the lock screen nothing opens the microphone: not the wake word, not a clap.
  const isLocked = lock.status === null || lock.status.locked;
  // People: who Jarvis is dealing with (the chip), and the short camera looks the user switched on.
  const identity = useIdentity(ipc);
  useIdentityWatch(ipc, identity.status, isLocked);
  // The Self page's button (features/self): only while self-awareness is on and the main process says this person
  // may see it (People on: the Owner or an Admin). Asked again after Settings or a page closes, and when the
  // lock or the person changes. No answer, or any refusal, means no button.
  const [selfShown, setSelfShown] = useState(false);
  const personNow = identity.status ? `${identity.status.state.profileId}:${identity.status.state.role}:${identity.status.enabled}` : '';
  useEffect(() => {
    if (isLocked) {
      setSelfShown(false);
      return undefined;
    }
    if (settingsOpen) return undefined;
    let live = true;
    void getSelfState(ipc)
      .then((res) => live && setSelfShown(res.ok === true && res.enabled === true))
      .catch(() => live && setSelfShown(false));
    return () => {
      live = false;
    };
  }, [ipc, isLocked, settingsOpen, page, personNow]);
  const wake = useCallback((message?: unknown) => {
    if (isLocked) return;
    // Plan S5 (a switch, off by default): words said after the name are the first line.
    const command = wakeCommandEnabled() ? wakeCommandOf(message) : '';
    // With a command Jarvis answers it, without a greeting first.
    if (jarvis.state.voice === 'off') jarvis.startVoice({ greet: !command, by: 'wake word' });
    if (command) jarvis.send(command);
  }, [jarvis, isLocked]);
  // Locking ends a conversation that is under way.
  const hangupRef = useRef(jarvis.hangup);
  hangupRef.current = jarvis.hangup;
  useEffect(() => {
    if (lock.status?.locked) hangupRef.current();
  }, [lock.status?.locked]);
  const { core, sub, wakeWord, wakeHeard } = useCoreState(jarvis.state, approvals, ipc, wake);
  const place = processingPlace(dashboard.brain.status === 'ready' ? dashboard.brain.value.provider : undefined);

  // Opening: once per page load rings draw themselves (features/boot/BootScene.tsx) while the home is
  // hidden, then it fades in; never over the first-time setup or with reduced motion.
  const [opening, setOpening] = useState(() => bootEnabled() && !reducedMotion() && !needsOnboarding(pageStorage()));
  const [booting, setBooting] = useState(opening);

  const openSettings = (section: SectionId = 'keys') => {
    setPage(null);
    setPastOpen(null);
    setSettingsSection(section);
    setSettingsAsk((n) => n + 1);
    setSettingsOpen(true);
  };
  const closeSettings = () => {
    setSettingsOpen(false);
    if (setup) setSettingsRound((n) => n + 1);
  };
  // Locking closes Settings, and Settings does not open while locked: a face scan, a voice
  // recording or any other camera step in it is unmounted, never left running behind the lock screen.
  const closeSettingsRef = useRef(closeSettings);
  closeSettingsRef.current = closeSettings;
  const lockedNow = lock.status?.locked === true;
  useEffect(() => {
    if (lockedNow && settingsOpen) closeSettingsRef.current();
  }, [lockedNow, settingsOpen]);

  // A new visual (asked by the brain or on the hub) brings the hub into the middle.
  useEffect(() => {
    if (hubState.requests > 0) setVisualOpen(true);
  }, [hubState.requests, setVisualOpen]);

  const refreshPast = useCallback(async () => {
    const res = await loadPastChats(ipc);
    setPast(res.ok ? res.chats : t('history.earlierError'));
  }, [ipc]);
  useEffect(() => {
    void refreshPast();
  }, [refreshPast]);

  // One page at a time over the shell: opening one closes the others. The Visual Hub is not a page:
  // it takes the middle of the shell, so the conversation stays beside it.
  const openPage = (next: PageId) => {
    setSettingsOpen(false);
    setPastOpen(null);
    if (next === 'visual') {
      setPage(null);
      setVisualOpen(true);
      return;
    }
    setPage(next);
  };
  const closePage = () => setPage(null);
  const askJarvis = (text: string) => {
    setPage(null);
    // The chat box is on the home screen: fill it once the page has closed. Nothing is sent.
    setTimeout(() => fillComposer(text), 0);
  };
  const talkToJarvis = () => {
    setPage(null);
    setTimeout(() => document.getElementById('nx-input')?.focus(), 0);
  };
  // Interface commands: from the brain's show_screen tool, or a typed line that is only a command.
  const runCommand = (command: UiCommand) => {
    if (command.screen === 'settings') return openSettings(command.part ?? 'keys');
    setSettingsOpen(false);
    setPastOpen(null);
    if (command.screen === 'home') {
      setPage(null);
      setVisualOpen(false);
    } else if (command.screen === 'visual') {
      setPage(null);
      setVisualOpen(true);
    } else setPage(command.screen);
  };
  const typedCommand = (text: string) => {
    // Typed "stop translating" ends the interpreter, as the spoken line does (plan D7).
    if (stopInterpreterIfAsked(text)) {
      jarvis.localTurn(text, interpText('interp.ended'));
      return true;
    }
    // While Jarvis works on the screen, a line steers that work: it goes to the engine, which
    // stops the hands and gives it to the brain at once, as it does with a spoken line (plan D7).
    if (onScreenWork(jarvis.state)) return false;
    const command = parseUiCommand(text);
    // "back", "close" or "home" with nothing open is not a command: it goes to Jarvis like any other line.
    if (command?.screen === 'home' && !settingsOpen && page === null && !visualOpen && pastOpen === null) return false;
    if (command) return sendUiCommand(command);
    return runQuick(text);
  };
  // A quick command (volume, media keys, the time, a known site or app) is done here, with no AI.
  const runQuick = (text: string): boolean => {
    if (!quickCommandsOn()) return false;
    const quick = parseQuickCommand(text);
    if (!quick) return false;
    void (async () => {
      const action = quickAction(quick);
      const done = action ? await ipc.invoke('quick:run', action) : { ok: true as const };
      jarvis.localTurn(text, quickReply(quick, done));
    })();
    return true;
  };
  // The floating window shows what the home shows while this window is minimised.
  usePresenceHost(ipc, jarvis, core, activityLine(jarvis.state, core, sub, wakeHeard), approvals, () => openSettings('voice'), isLocked);
  // The whole-PC push-to-talk key (Settings > Voice, push-to-talk only): hold to talk, let go to answer.
  usePttKey(ipc, jarvis, isLocked);
  // Jarvis Remote: while signed in, the phone page can find this PC and call it.
  useRemoteLink(ipc, jarvis, core, activityLine(jarvis.state, core, sub, wakeHeard), isLocked);
  // Plans R2 / R8: questions from the box beside the mouse or beside a selected area go through this chat.
  useAskRelay(ipc, jarvis, isLocked);

  // Interface sounds (on unless switched off): a tone for what Jarvis does, and for presses, switches and sending.
  const [sounds, setSounds] = useState(sfxEnabled);
  useEffect(() => installUiSounds(), []);
  // An urgent alert sounds the alarm, also when interface sounds are off.
  useEffect(() => ipc.on('notify:urgent', () => void sfx('alarm')), [ipc]);
  const cockpitCommands = useRef<() => LauncherCommand[]>(() => []);
  useCockpitHome(ipc, lock.status === null || lock.status.locked, () => void dashboard.refreshTodos(), selfShown, () => cockpitCommands.current());
  // Standing in the cockpit (electron/services/cockpit-pages.js): one page, without the top strip. Closing it there gives its place back.
  const inCockpit = useRef('');
  useEffect(() => ipc.on('cockpit:page', ({ page: next, section, colour }) => {
    const [base, sub] = (next ?? '').split('.');
    const tab = base === 'desk' ? DRAWER_TABS.find((d) => d === sub) ?? null : null;
    const over = COCKPIT_PARTS.find((p) => p === next) ?? null;
    const id = base === 'settings' ? base : COCKPIT_PAGES.find((p) => p === base);
    const kind = id === 'visual' ? 'hub' : tab ? 'desk' : id || over ? 'page' : '';
    inCockpit.current = kind && (id ?? next ?? '');
    if (kind) document.documentElement.dataset.cockpit = kind;
    else delete document.documentElement.dataset.cockpit;
    setCockpitTint(kind ? colour || null : null);
    setDeskTab(tab);
    setPart(over);
    setDiagOpen(false);
    setBillingOpen(false);
    if (id === 'settings') openSettings(SECTION_IDS.find((s) => s === (sub || section)) ?? 'interface');
    else if (id === 'self') openPage('self');
    else if (id) runCommandRef.current({ screen: id });
    else runCommandRef.current({ screen: 'home' });
    if (id === 'visual' && sub && panelTypes().some((d) => d.type === sub)) requestPanel(sub);
    // A page put away on the way here is not this one closing.
    if (over === 'dialog.voice') setDiagOpen(true);
    if (over === 'dialog.billing') setBillingOpen(true);
  }), [ipc]);
  useEffect(() => ipc.on('cockpit:tint', ({ colour }) => { if (inCockpit.current) setCockpitTint(colour); }), [ipc]);
  useEffect(() => {
    const standing = page || settingsOpen || setup || deskTab || diagOpen || billingOpen || (part && part !== 'dialog.voice' && part !== 'dialog.billing');
    if (!inCockpit.current || standing || (inCockpit.current === 'visual' && visualOpen)) return undefined;
    // A page that changes to another is closed for a moment in between.
    const timer = setTimeout(() => { if (inCockpit.current) void ipc.invoke('cockpit-ui:page-closed'); }, 150);
    return () => clearTimeout(timer);
  }, [ipc, page, settingsOpen, visualOpen, deskTab, diagOpen, billingOpen, part, setup]);
  useEffect(() => {
    const sync = () => setSounds(sfxEnabled());
    window.addEventListener(SFX_EVENT, sync);
    return () => window.removeEventListener(SFX_EVENT, sync);
  }, []);
  const coreWas = useRef(core);
  useEffect(() => {
    const kind = sfxForState(core, coreWas.current);
    coreWas.current = core;
    if (kind) sfx(kind);
  }, [core]);
  const toolsWas = useRef(0);
  useEffect(() => {
    if (sub.tools.length > toolsWas.current) sfx('tool');
    toolsWas.current = sub.tools.length;
  }, [sub.tools.length]);

  // The command launcher: Ctrl + K opens and closes it.
  const [launcher, setLauncher] = useState(false);
  // Live voice diagnostics: Ctrl + Shift + D (features/status/VoiceDiagnostics.tsx).
  const closeDiag = useCallback(() => setDiagOpen(false), []);
  const [tour, setTour] = useState(false);
  const [explore, setExplore] = useState(false);
  // Opened from the profile panel; lives here because that panel closes on a click outside it.
  // Anything the shell draws over the Visual Hub (a page, Settings, the drawer, the launcher, a tour)
  // takes the Jarvis Browser page off screen while it is there: the page is a native view on top.
  useBrowserOverlay(settingsOpen || page !== null || pastOpen !== null || drawer !== null || launcher || tour || explore || billingOpen, 'app-cover');
  // Awareness: while it looks at the screen the privacy strip shows the screen flag.
  const aware = useAwarenessView();
  // The Awareness mind runs here, not in its menu: it keeps going whatever is on screen.
  const mind = useAwarenessMind(ipc, {
    locked: isLocked,
    busy: jarvis.state.turn !== 'idle' || jarvis.state.botSpeaking || jarvis.state.userSpeaking || jarvis.state.connection === 'starting' || jarvis.state.connection === 'connecting',
    cue: jarvis.cue,
  });
  // Gesture control holds the camera while it is on: the privacy strip says so.
  const gesture = useGesture(ipc);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setLauncher((open) => !open);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDiagOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const voiceOn = jarvis.state.voice === 'on';
  const clap = useDoubleClap(!isLocked && jarvis.state.voice === 'off', () => {
    if (!isLocked && jarvis.state.voice === 'off') jarvis.startVoice({ by: 'double clap' });
  });
  // The wake word also answers to the chosen character's name.
  useEffect(() => watchWakeName(ipc), [ipc]);

  // Settings > Voice has a "Change" button for the character: it asks for the page through this event.
  useEffect(() => {
    const onOpen = (e: Event) => {
      if ((e as CustomEvent).detail === 'character') openPage('character');
      else if ((e as CustomEvent).detail === 'memory') openPage('memory');
      else if ((e as CustomEvent).detail === 'skills') openPage('skills');
      // Meeting notes: "open in Notes" after a meeting is saved.
      else if ((e as CustomEvent).detail === 'notes') openPage('notes');
    };
    window.addEventListener(OPEN_PAGE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PAGE_EVENT, onOpen);
  });

  const startTour = () => {
    runCommand({ screen: 'home' });
    setSettingsOpen(false);
    setExplore(false);
    setTour(true);
  };
  const startExplore = () => {
    runCommand({ screen: 'home' });
    setSettingsOpen(false);
    setTour(false);
    setExplore(true);
  };
  // D7: setup ended with a new language and the window loaded again. What Finish could not save is
  // said here, and the first-run tour starts after it (straight away when nothing failed).
  const [afterSetup, setAfterSetup] = useState<SetupOutcome | null>(() => {
    try {
      return takeSetupOutcome(window.sessionStorage);
    } catch {
      return null;
    }
  });
  const endAfterSetup = () => {
    const first = afterSetup?.first === true;
    setAfterSetup(null);
    if (first && !reducedMotion()) startTour();
  };
  const afterSetupRef = useRef(endAfterSetup);
  afterSetupRef.current = endAfterSetup;
  useEffect(() => {
    if (afterSetup && afterSetup.failed.length === 0) afterSetupRef.current();
  }, [afterSetup]);
  const allCommands = (): LauncherCommand[] => [
    { id: 'home', label: t('launch.home'), group: t('launch.gView'), run: () => runCommand({ screen: 'home' }) },
    ...(['visual', 'world', 'notes', 'todos', 'routines', 'memory', 'skills', 'character', 'status'] as const).map((id) => ({ id, label: t('launch.open', { name: t(`nav.${id}`) }), group: t('launch.gPage'), run: () => openPage(id) })),
    { id: 'settings', label: t('launch.open', { name: t('header.settings') }), group: t('launch.gPage'), run: () => openSettings('keys') },
    // Visual Hub panels (Map, Browser, Tasks…): the hub opens, and focuses or adds that panel.
    ...panelTypes().map((def) => ({ id: `panel-${def.type}`, label: t('launch.panel', { name: t(def.title) }), group: t('launch.gPanel'), run: () => { openPage('visual'); requestPanel(def.type); } })),
    ...DRAWER_TABS.map((id) => ({ id: `drawer-${id}`, label: t('launch.drawer', { name: t(TAB_LABEL[id]) }), group: t('launch.gDrawer'), run: () => setDrawer(id) })),
    ...(drawer ? [{ id: 'drawer-close', label: t('drawer.close'), group: t('launch.gDrawer'), run: () => setDrawer(null) }] : []),
    { id: 'voice', label: voiceOn ? t('voice.stop') : t('voice.start'), group: t('launch.gVoice'), run: () => (voiceOn ? jarvis.stopVoice() : jarvis.startVoice()) },
    { id: 'voice-diagnostics', label: t('diag.title'), group: t('launch.gVoice'), run: () => setDiagOpen(true) },
    { id: 'speak', label: jarvis.speakReplies ? t('launch.speakOff') : t('launch.speakOn'), group: t('launch.gVoice'), run: () => jarvis.setSpeakReplies(!jarvis.speakReplies) },
    {
      id: 'stop',
      label: t('stage.stop'),
      group: t('launch.gSafety'),
      run: () => {
        jarvis.stop();
        if (voiceOn) jarvis.stopVoice();
      },
    },
    { id: 'sounds', label: sounds ? t('launch.soundsOff') : t('launch.soundsOn'), group: t('launch.gPrefs'), run: () => setSfxEnabled(!sounds) },
    ...(['auto', ...QUALITIES] as const).map((q) => ({ id: `quality-${q}`, label: `${t('iface.quality')}: ${t(`iface.quality${q[0].toUpperCase()}${q.slice(1)}` as 'iface.qualityAuto')}`, group: t('launch.gPrefs'), run: () => setQualityChoice(q) })),
    { id: 'new-chat', label: t('launch.newChat'), group: t('launch.gChat'), run: () => jarvis.newChat() },
    { id: 'tour', label: t('tour.start'), group: t('launch.gView'), run: () => startTour() },
    { id: 'explore', label: t('explore.button'), group: t('launch.gView'), run: () => startExplore() },
  ];
  const commands = launcher ? allCommands() : [];
  // The cockpit gets every command that does something; what opens a page, a panel or a tour of this screen is its own to open.
  cockpitCommands.current = () => allCommands().filter((c) => ![t('launch.gView'), t('launch.gPage'), t('launch.gPanel'), t('launch.gDrawer')].includes(c.group) && c.id !== 'voice-diagnostics');
  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
  useEffect(() => onUiCommand((command) => runCommandRef.current(command)), []);

  // Session chats are also in the chat file now: list each once.
  const sessionIds = new Set(jarvis.chats.map((c) => c.id).concat(jarvis.activeChatId));
  const earlier = Array.isArray(past) ? past.filter((c) => !sessionIds.has(c.id)) : past;

  const locked = lock.status === null || lock.status.locked;

  return (
    // Meeting notes record from here, not from the privacy strip (which only shows them).
    <MeetingHost>
    {/* The bot's voice (remote WebRTC track): played from the shell, whether or not the conversation is on screen. */}
    <audio ref={jarvis.audioRef} autoPlay hidden />
    <CharacterSwitchFx />
    {lock.status?.locked && <LockScreen ipc={ipc} status={lock.status} onStatus={lock.apply} />}
    <div className="nx-app" hidden={locked} aria-hidden={locked || undefined} data-booting={booting && !locked ? 'true' : undefined}>
      <div className="nx-backdrop" aria-hidden="true" />
      {/* Once the home can be seen (after the lock screen, if any), with the power-up sound. */}
      {opening && !locked && <BootScene onReveal={() => { if (booting) { setBooting(false); sfx('boot'); } }} onEnd={() => setOpening(false)} />}
      <a className="nx-skip" href="#nx-input">
        {t('app.skip')}
      </a>
      {/* Production readiness A7: each home-screen part has its own boundary, so one throw never blanks the window. */}
      <ErrorBoundary scope="home:topbar" part>
      <TopBar
        onSettings={() => openSettings('keys')}
        page={settingsOpen ? null : page}
        onPage={openPage}
        selfPage={selfShown}
        status={<><PrivacyStrip sub={aware.phase === 'looking' ? { ...sub, vision: true } : sub} place={place} onMute={jarvis.stopVoice} clap={clap} wake={wakeWord === true} camera={cameraInUse(gesture.state)} /><IdentityChip status={identity.status} onOpen={() => openSettings('people')} /><AwarenessFlag /><QuietIndicator ipc={ipc} /></>}
        extra={
          <>
          <FeedbackButton ipc={ipc} />
          <ExploreButton onOpen={startExplore} open={explore} />
          <DesktopMenu ipc={ipc} lent={part === 'menu.desktop'} onLent={() => setPart(null)} />
          <AwarenessMenu ipc={ipc} mind={mind} lent={part === 'menu.aware'} onLent={() => setPart(null)} onOpenKeys={() => openSettings('keys')} />
          <button type="button" className="nx-icon-btn" data-tour="launcher" aria-label={t('launch.button')} title={t('launch.button')} aria-haspopup="dialog" onClick={() => setLauncher(true)}>
            <Icon name="search" />
          </button>
          <button type="button" className="nx-icon-btn" aria-label={t('drawer.toggle')} title={t('drawer.toggle')} aria-expanded={drawer !== null} aria-controls="nx-drawer" onClick={() => setDrawer(drawer ? null : lastTab)}>
            <Icon name="chat" />
          </button>
          <ThemeMenu />
          <ProfileMenu
            ipc={ipc}
            onSettings={(section) => openSettings(section)}
            onStatus={() => openPage('status')}
            conversationLive={jarvis.state.connection === 'online'}
            settingsOpen={settingsOpen}
            billing={<BillingButton ipc={ipc} onOpen={() => setBillingOpen(true)} />}
          />
          </>
        }
      />
      </ErrorBoundary>
      <div className="nx-body">
        <ErrorBoundary scope="home:stage" part>
        <Stage
          jarvis={jarvis}
          ipc={ipc}
          core={core}
          sub={sub}
          wakeHeard={wakeHeard}
          metrics={system.metrics}
          metricsError={system.error}
          memories={memories}
          hub={hub}
          hubOpen={visualOpen}
          onHubClose={() => setVisualOpen(false)}
          onCommand={typedCommand}
          onDetails={() => setDrawer('chat')}
          drawerOpen={drawer !== null}
          covered={settingsOpen || page !== null || pastOpen !== null}
        />
        </ErrorBoundary>
        {/* Closed, the drawer is off the screen and out of reach of the keyboard; its parts stay mounted. */}
        <aside id="nx-drawer" className="nx-drawer" data-open={drawer ? 'true' : undefined} aria-label={t('drawer.label')} {...(drawer ? {} : ({ inert: '' } as object))}>
          <div className="nx-drawer-head">
            <div className="nx-drawer-tabs" role="tablist" aria-label={t('drawer.label')}>
              {DRAWER_TABS.map((id) => (
                <button key={id} type="button" role="tab" id={`nx-drawer-tab-${id}`} className="nx-drawer-tab" aria-selected={drawer === id} aria-controls={`nx-drawer-${id}`} onClick={() => setDrawer(id)}>
                  {t(TAB_LABEL[id])}
                </button>
              ))}
            </div>
            <button type="button" className="nx-icon-btn" aria-label={t('drawer.close')} title={t('drawer.close')} onClick={() => setDrawer(null)}>
              <Icon name="close" size={16} />
            </button>
          </div>
          <div id="nx-drawer-chat" className="nx-drawer-pane" role="tabpanel" aria-labelledby="nx-drawer-tab-chat" data-active={drawer === 'chat' ? 'true' : undefined}>
            <ErrorBoundary scope="home:chat" part>
              <ChatPanel jarvis={jarvis} onCommand={typedCommand} dock={false} onSettings={() => openSettings('keys')} />
            </ErrorBoundary>
          </div>
          <div id="nx-drawer-system" className="nx-drawer-pane" role="tabpanel" aria-labelledby="nx-drawer-tab-system" data-active={drawer === 'system' ? 'true' : undefined}>
            <ErrorBoundary scope="home:system" part>
            <SystemAwareness metrics={system.metrics} error={system.error} />
            <IntelligenceAwareness sub={sub} brain={dashboard.brain} tasks={dashboard.tasks} wakeWord={wakeWord} />
            <ActionTrail steps={jarvis.state.steps} />
            </ErrorBoundary>
          </div>
          <div id="nx-drawer-work" className="nx-drawer-pane nx-left" role="tabpanel" aria-labelledby="nx-drawer-tab-work" data-active={drawer === 'work' ? 'true' : undefined}>
            <ErrorBoundary scope="home:work" part>
            <TodoPanel todos={dashboard.todos} total={dashboard.todoTotal} onRefresh={() => void dashboard.refreshTodos()} onComplete={(id) => void dashboard.completeTodo(id)} error={dashboard.todoError} onOpen={() => openPage('todos')} />
            <TasksPanel tasks={dashboard.tasks} ipc={ipc} onTask={dashboard.applyTask} />
            <Panel id="nx-history-title" title={t('history.panel')}>
              <HistoryRail
                chats={jarvis.chats}
                activeChatId={jarvis.activeChatId}
                currentMessages={jarvis.state.messages}
                onOpen={jarvis.openChat}
                past={earlier}
                saveError={jarvis.saveError}
                onOpenPast={(chat) => {
                  setPage(null);
                  setSettingsOpen(false);
                  setPastOpen(chat);
                }}
              />
            </Panel>
            </ErrorBoundary>
          </div>
          <div id="nx-drawer-console" className="nx-drawer-pane nx-left" role="tabpanel" aria-labelledby="nx-drawer-tab-console" data-active={drawer === 'console' ? 'true' : undefined}>
            <ErrorBoundary scope="home:console" part>
              <ConsolePanel ipc={ipc} active={drawer === 'console'} />
            </ErrorBoundary>
          </div>
        </aside>
      </div>
      {/* Plan I9: a throw while a page draws shows a small "this page failed" panel, not a blank window. */}
      <ErrorBoundary scope="page:settings" onClose={closeSettings} hidden={!settingsOpen}>
        <SettingsView
          ipc={ipc}
          open={settingsOpen}
          conversationLive={jarvis.state.connection === 'online'}
          onListenMode={(mode) => {
            // An open conversation keeps the way it listens; the next one reads it again.
            if (jarvis.state.connection !== 'online') jarvis.setListenMode(mode);
          }}
          onClose={closeSettings}
          initialSection={settingsSection}
          sectionAsk={settingsAsk}
          onRerunSetup={() => {
            setSettingsOpen(false);
            setSetup('rerun');
          }}
          // The tour points at this home screen, which the cockpit stands in for.
          onTour={inCockpit.current ? undefined : startTour}
          speakReplies={jarvis.speakReplies}
          onSpeakReplies={jarvis.setSpeakReplies}
        />
      </ErrorBoundary>
      {tour && <Tour onClose={() => setTour(false)} />}
      {billingOpen && <BillingPanel ipc={ipc} onClose={() => setBillingOpen(false)} onAccount={() => { setBillingOpen(false); openSettings('account'); }} />}
      {explore && <Explore ipc={ipc} onClose={() => setExplore(false)} />}
      {page && (
        <ErrorBoundary key={page} scope={`page:${page}`} onClose={closePage}>
          <Suspense fallback={null}>
          {page === 'world' && <WorldPage ipc={ipc} onClose={closePage} onTalk={talkToJarvis} onAsk={askJarvis} />}
          {page === 'notes' && <NotesPage ipc={ipc} fetchImpl={deps.fetchImpl} onClose={closePage} />}
          {page === 'todos' && <TodosPage ipc={ipc} fetchImpl={deps.fetchImpl} onClose={closePage} onChanged={() => void dashboard.refreshTodos()} />}
          {page === 'routines' && <RoutinesPage ipc={ipc} onClose={closePage} />}
          {page === 'memory' && <MemoryPage ipc={ipc} onClose={() => setPage(null)} />}
          {page === 'skills' && <SkillsPage ipc={ipc} onClose={() => setPage(null)} />}
          {page === 'status' && <StatusPage ipc={ipc} onClose={closePage} onOpenSettings={(section) => openSettings(section)} />}
          {page === 'self' && <SelfPage ipc={ipc} onClose={closePage} />}
          {page === 'character' && <CharacterPage ipc={ipc} conversationLive={jarvis.state.connection === 'online'} onClose={() => setPage(null)} />}
          </Suspense>
        </ErrorBoundary>
      )}
      {pastOpen && (
        <ErrorBoundary key={pastOpen.id} scope="page:past-chat" onClose={() => setPastOpen(null)}>
          <PastChatView
            ipc={ipc}
            chat={pastOpen}
            onClose={() => setPastOpen(null)}
            onDeleted={() => {
              // Taken off the list here: the file is written in the background, so reading it back now could still show it.
              const goneId = pastOpen.id;
              setPast((list) => (Array.isArray(list) ? list.filter((c) => c.id !== goneId) : list));
              // Also out of this session's chats, or its next save would put it back in the file.
              jarvis.forgetChat(goneId);
              setPastOpen(null);
            }}
          />
        </ErrorBoundary>
      )}
      {setup && (
        <ErrorBoundary scope="home:onboarding" part>
        <Onboarding hidden={settingsOpen} ipc={ipc} rerun={setup === 'rerun'} settingsRound={settingsRound} suggestedName={account.name} onDone={() => {
          const first = setup === 'first';
          setSetup(null);
          // A new user does not know where the tour lives yet: it starts once, straight after setup.
          if (first && !reducedMotion()) startTour();
        }} onOpenSettings={(section) => openSettings(section)} />
        </ErrorBoundary>
      )}
      {launcher && <Launcher commands={commands} onClose={() => setLauncher(false)} />}
      {part === 'dialog.feedback' && <FeedbackDialog ipc={ipc} onClose={() => setPart(null)} />}
      {diagOpen && <VoiceDiagnostics read={jarvis.diagnostics} onClose={closeDiag} />}
      <ApprovalBanner ipc={ipc} onCount={setApprovals} />
      <SafeModeBanner ipc={ipc} onOpenStatus={() => openPage('status')} />
      <UploadConsent ipc={ipc} />
      <MemoryRecoveryBanner ipc={ipc} />
      {afterSetup && <SetupOutcomeNote failed={afterSetup.failed} onClose={endAfterSetup} />}
      <ClipboardOffer ipc={ipc} />
    </div>
    </MeetingHost>
  );
}
