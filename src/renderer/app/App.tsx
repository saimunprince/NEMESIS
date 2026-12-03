import { useContext, useState } from 'react';
import { t } from '../i18n';
import { TopBar } from '../components/TopBar';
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
 *   left    real data: open to-dos, background work, this session's chats
 *   centre  the core, what Jarvis is doing, voice controls, system readouts
 *   right   the conversation
 */
export function App() {
  const deps = useContext(SessionDepsContext);
  const jarvis = useJarvis();
  const dashboard = useDashboard(jarvis.state.engine, jarvis.state.connection);
  const ui = useUiSwitch(deps.ipc);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const toClassic = () => void ui.switchTo('classic');

  return (
    <div className="nx-app">
      <div className="nx-backdrop" aria-hidden="true" />
      <a className="nx-skip" href="#nx-input">
        {t('app.skip')}
      </a>
      <TopBar onSettings={() => setSettingsOpen(true)} onClassic={toClassic} switching={ui.switching} />
      <div className="nx-body">
        <aside className="nx-left" aria-label={t('app.sideLabel')}>
          <TodoPanel todos={dashboard.todos} onRefresh={() => void dashboard.refreshTodos()} />
          <TasksPanel tasks={dashboard.tasks} />
          <Panel id="nx-history-title" title={t('history.title')}>
            <HistoryRail chats={jarvis.chats} activeChatId={jarvis.activeChatId} currentMessages={jarvis.state.messages} onOpen={jarvis.openChat} />
          </Panel>
        </aside>
        <Stage jarvis={jarvis} brain={dashboard.brain} />
        <ChatPanel jarvis={jarvis} />
      </div>
      <SettingsView
        ipc={deps.ipc ?? sharedIpc()}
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
    </div>
  );
}
