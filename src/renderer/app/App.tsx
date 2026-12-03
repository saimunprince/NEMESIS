import { useCallback, useContext, useEffect, useState } from 'react';
import { t } from '../i18n';
import { TopBar, type PageId } from '../components/TopBar';
import { MemoryPage } from '../features/memory/MemoryPage';
import { SkillsPage } from '../features/skills/SkillsPage';
import { CharacterPage } from '../features/character/CharacterPage';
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

/**
 * The app shell, three zones:
 *   left    real data: open to-dos, background work, this session's and earlier chats
 *   top     pages over the shell: Memory, Skills, Character (and Settings)
 *   centre  the core, what Jarvis is doing, voice controls, system readouts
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

  const refreshPast = useCallback(async () => {
    const res = await loadPastChats(ipc);
    setPast(res.ok ? res.chats : t('history.earlierError'));
  }, [ipc]);
  useEffect(() => {
    void refreshPast();
  }, [refreshPast]);

  // One page at a time over the shell: opening one closes the others.
  const openPage = (next: PageId) => {
    setSettingsOpen(false);
    setPastOpen(null);
    setPage(next);
  };

  return (
    <div className="nx-app">
      <div className="nx-backdrop" aria-hidden="true" />
      <a className="nx-skip" href="#nx-input">
        {t('app.skip')}
      </a>
      <TopBar
        onSettings={() => {
          setPage(null);
          setPastOpen(null);
          setSettingsOpen(true);
        }}
        onClassic={toClassic}
        switching={ui.switching}
        page={settingsOpen ? null : page}
        onPage={openPage}
      />
      <div className="nx-body">
        <aside className="nx-left" aria-label={t('app.sideLabel')}>
          <TodoPanel todos={dashboard.todos} onRefresh={() => void dashboard.refreshTodos()} />
          <TasksPanel tasks={dashboard.tasks} />
          <Panel id="nx-history-title" title={t('history.panel')}>
            <HistoryRail
              chats={jarvis.chats}
              activeChatId={jarvis.activeChatId}
              currentMessages={jarvis.state.messages}
              onOpen={jarvis.openChat}
              past={past}
              onOpenPast={(chat) => {
                setPage(null);
                setSettingsOpen(false);
                setPastOpen(chat);
              }}
            />
          </Panel>
        </aside>
        <Stage jarvis={jarvis} brain={dashboard.brain} />
        <ChatPanel jarvis={jarvis} />
      </div>
      <SettingsView
        ipc={ipc}
        open={settingsOpen}
        conversationLive={jarvis.state.connection === 'online'}
        onListenMode={(mode) => {
          // An open conversation keeps the way it listens; the next one reads it again.
          if (jarvis.state.connection !== 'online') jarvis.setListenMode(mode);
        }}
        onClose={() => setSettingsOpen(false)}
        onClassic={toClassic}
        switching={ui.switching}
        switchError={ui.error}
        speakReplies={jarvis.speakReplies}
        onSpeakReplies={jarvis.setSpeakReplies}
      />
      {page === 'memory' && <MemoryPage ipc={ipc} onClose={() => setPage(null)} />}
      {page === 'skills' && <SkillsPage ipc={ipc} onClose={() => setPage(null)} />}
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
    </div>
  );
}
