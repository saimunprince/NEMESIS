import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n';
import { TopBar, type PageId } from '../components/TopBar';
import { MemoryPage } from '../features/memory/MemoryPage';
import { SkillsPage } from '../features/skills/SkillsPage';
import { CharacterPage } from '../features/character/CharacterPage';
import { WorldPage } from '../features/world/WorldPage';
import { NotesPage } from '../features/notes/NotesPage';
import { TodosPage } from '../features/todos/TodosPage';
import { VisualHubView, useVisualHub } from '../features/visual/VisualHub';
import { visualHubFor } from '../services/visual/hub';
import { PastChatView } from '../features/history/PastChatView';
import { loadPastChats, type PastChat } from '../features/history/pastChats';
import { SettingsView } from '../features/settings/SettingsView';
import { ipc as sharedIpc } from '../services/ipc';
import { HistoryRail } from '../features/history/HistoryRail';
import { ChatPanel } from '../features/chat/ChatPanel';
import { Stage } from '../features/stage/Stage';
import { Panel, TasksPanel, TodoPanel } from '../features/panels/Panels';
import { SessionDepsContext, useJarvis } from '../hooks/useJarvis';
import { useDashboard } from '../hooks/useDashboard';
import { useUiSwitch } from '../hooks/useUiSwitch';
import { useCoreState } from '../hooks/useCoreState';
import { BootSequence } from '../features/boot/BootSequence';
import { bootEnabled } from '../features/boot/logic';
import { reducedMotion } from '../services/motion';
import { onUiCommand, parseUiCommand, sendUiCommand, type UiCommand } from '../services/uiCommands';
import { providerName } from '../hooks/useDashboard';
import { PrivacyStrip } from '../features/command/PrivacyStrip';
import { processingPlace } from '../features/command/logic';
import { StatusPage } from '../features/status/StatusPage';
import { ApprovalBanner } from '../features/approval/ApprovalBanner';
import { ClipboardOffer } from '../features/clipboard/ClipboardOffer';
import { LockScreen } from '../features/facelock/LockScreen';
import { useFaceLock } from '../features/facelock/useFaceLock';
import { Onboarding } from '../features/onboarding/Onboarding';
import { needsOnboarding } from '../features/onboarding/logic';
import { watchBrainHealth } from '../services/brainHealth';
import type { SectionId } from '../features/settings/SettingsView';

const pageStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/**
 * The app shell, three zones:
 *   left    real data: open to-dos, background work, this session's and earlier chats
 *   top     pages over the shell: World, Notes, To-dos, Memory, Skills, Character (and Settings)
 *   centre  the command centre: the core, this PC's numbers, what the intelligence is doing,
 *           voice controls and the live audio — or the Visual Hub
 *   right   the conversation
 */
export function App() {
  const deps = useContext(SessionDepsContext);
  const jarvis = useJarvis();
  const dashboard = useDashboard(jarvis.state.engine, jarvis.state.connection);
  const ui = useUiSwitch(deps.ipc);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [page, setPage] = useState<PageId | null>(null);
  const [past, setPast] = useState<PastChat[] | string | null>(null);
  const [pastOpen, setPastOpen] = useState<PastChat | null>(null);
  const toClassic = () => void ui.switchTo('classic');
  const ipc = deps.ipc ?? sharedIpc();
  const hub = useMemo(() => visualHubFor(ipc), [ipc]);
  const hubState = useVisualHub(hub);
  const [visualOpen, setVisualOpen] = useState(false);
  const lock = useFaceLock(ipc);
  const [setup, setSetup] = useState<'first' | 'rerun' | null>(() => (needsOnboarding(pageStorage()) ? 'first' : null));
  const [settingsSection, setSettingsSection] = useState<SectionId>('keys');
  const [settingsRound, setSettingsRound] = useState(0);

  useEffect(() => watchBrainHealth(ipc), [ipc]);

  // The core shows real state: the chat machine, open approval questions, and the wake word event.
  // Hearing the wake word opens the microphone, as saying the name is meant to.
  const [approvals, setApprovals] = useState(0);
  const wake = useCallback(() => {
    if (jarvis.state.voice === 'off') jarvis.startVoice();
  }, [jarvis]);
  const { core, sub, wakeWord, wakeHeard } = useCoreState(jarvis.state, approvals, ipc, wake);
  const place = processingPlace(dashboard.brain.status === 'ready' ? dashboard.brain.value.provider : undefined);

  // The start-up checks: once per page load, never over the first-time setup or with reduced motion.
  const [booting, setBooting] = useState(() => bootEnabled() && !reducedMotion() && !needsOnboarding(pageStorage()));
  const endBoot = useCallback(() => setBooting(false), []);

  const openSettings = (section: SectionId = 'keys') => {
    setPage(null);
    setPastOpen(null);
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const closeSettings = () => {
    setSettingsOpen(false);
    if (setup) setSettingsRound((n) => n + 1);
  };

  // A new visual (asked by the brain or on the hub) brings the hub into the middle.
  useEffect(() => {
    if (hubState.requests > 0) setVisualOpen(true);
  }, [hubState.requests]);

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
      setVisualOpen((open) => !open || page !== null);
      return;
    }
    setPage(next);
  };
  const closePage = () => setPage(null);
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
  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
  useEffect(() => onUiCommand((command) => runCommandRef.current(command)), []);

  // Session chats are also in the chat file now: list each once.
  const sessionIds = new Set(jarvis.chats.map((c) => c.id).concat(jarvis.activeChatId));
  const earlier = Array.isArray(past) ? past.filter((c) => !sessionIds.has(c.id)) : past;

  const locked = lock.status === null || lock.status.locked;

  return (
    <>
    {lock.status?.locked && <LockScreen ipc={ipc} status={lock.status} onStatus={lock.apply} />}
    <div className="nx-app" hidden={locked} aria-hidden={locked || undefined}>
      <div className="nx-backdrop" aria-hidden="true" />
      {booting && !locked && (
        <BootSequence
          ipc={ipc}
          onDone={endBoot}
          brain={{ status: dashboard.brain.status, name: dashboard.brain.status === 'ready' ? `${providerName(dashboard.brain.value.provider)} · ${dashboard.brain.value.model.replace(/:latest$/, '')}` : undefined }}
          todos={dashboard.todos.status}
          tasks={dashboard.tasks.status}
          wakeWord={wakeWord}
          engine={jarvis.state.engine}
        />
      )}
      <a className="nx-skip" href="#nx-input">
        {t('app.skip')}
      </a>
      <TopBar
        onSettings={() => openSettings('keys')}
        onClassic={toClassic}
        switching={ui.switching}
        page={settingsOpen ? null : page ?? (visualOpen ? 'visual' : null)}
        onPage={openPage}
        status={<PrivacyStrip sub={sub} place={place} onMute={jarvis.stopVoice} />}
      />
      <div className="nx-body">
        <aside className="nx-left" aria-label={t('app.sideLabel')}>
          <TodoPanel todos={dashboard.todos} onRefresh={() => void dashboard.refreshTodos()} onComplete={(id) => void dashboard.completeTodo(id)} error={dashboard.todoError} onOpen={() => openPage('todos')} />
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
        </aside>
        {visualOpen ? <VisualHubView hub={hub} onClose={() => setVisualOpen(false)} /> : <Stage jarvis={jarvis} ipc={ipc} core={core} sub={sub} brain={dashboard.brain} tasks={dashboard.tasks} wakeWord={wakeWord} wakeHeard={wakeHeard} />}
        <ChatPanel
          jarvis={jarvis}
          onCommand={(text) => {
            const command = parseUiCommand(text);
            return command ? sendUiCommand(command) : false;
          }}
        />
      </div>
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
        onRerunSetup={() => {
          setSettingsOpen(false);
          setSetup('rerun');
        }}
        onClassic={toClassic}
        switching={ui.switching}
        switchError={ui.error}
        speakReplies={jarvis.speakReplies}
        onSpeakReplies={jarvis.setSpeakReplies}
      />
      {page === 'world' && <WorldPage ipc={ipc} onClose={closePage} onTalk={talkToJarvis} />}
      {page === 'notes' && <NotesPage ipc={ipc} fetchImpl={deps.fetchImpl} onClose={closePage} />}
      {page === 'todos' && <TodosPage ipc={ipc} fetchImpl={deps.fetchImpl} onClose={closePage} onChanged={() => void dashboard.refreshTodos()} />}
      {page === 'memory' && <MemoryPage ipc={ipc} onClose={() => setPage(null)} />}
      {page === 'skills' && <SkillsPage ipc={ipc} onClose={() => setPage(null)} />}
      {page === 'status' && <StatusPage ipc={ipc} onClose={closePage} onOpenSettings={(section) => openSettings(section)} />}
      {page === 'character' && <CharacterPage ipc={ipc} conversationLive={jarvis.state.connection === 'online'} onClose={() => setPage(null)} />}
      {pastOpen && (
        <PastChatView
          ipc={ipc}
          chat={pastOpen}
          onClose={() => setPastOpen(null)}
          onDeleted={() => {
            setPastOpen(null);
            void refreshPast();
          }}
        />
      )}
      {setup && (
        <Onboarding hidden={settingsOpen} ipc={ipc} rerun={setup === 'rerun'} settingsRound={settingsRound} onDone={() => setSetup(null)} onOpenSettings={(section) => openSettings(section)} />
      )}
      <ApprovalBanner ipc={ipc} onCount={setApprovals} />
      <ClipboardOffer ipc={ipc} />
    </div>
    </>
  );
}
