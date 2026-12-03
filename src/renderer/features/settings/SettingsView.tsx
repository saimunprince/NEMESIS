import { useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import { useVoiceConfig } from './useVoiceConfig';
import { KeysSection } from './KeysSection';
import { BrainSection } from './BrainSection';
import { VoiceSection } from './VoiceSection';
import { SafetySection } from './SafetySection';
import { NotifySection } from './NotifySection';
import { StartupSection } from './StartupSection';
import { InterfaceSection } from './InterfaceSection';
import { AccountSection } from './AccountSection';

export type SectionId = 'keys' | 'brain' | 'voice' | 'safety' | 'notify' | 'startup' | 'interface' | 'account';

export const SECTIONS: readonly { id: SectionId; label: string; note: string }[] = [
  { id: 'keys', label: 'AI keys', note: 'Gemini, Claude, OpenRouter' },
  { id: 'brain', label: 'AI brain', note: 'Main brain and spares' },
  { id: 'voice', label: 'Voice', note: 'Speech, listening, voice' },
  { id: 'safety', label: 'Safety', note: 'Approvals, clipboard' },
  { id: 'notify', label: 'Notifications', note: 'Quiet hours, alerts' },
  { id: 'startup', label: 'Startup', note: 'Start with Windows' },
  { id: 'interface', label: 'Interface', note: 'Classic or new, motion' },
  { id: 'account', label: 'Account', note: 'Sign in, sync' },
];

export interface SettingsViewProps {
  ipc: IpcClient;
  open: boolean;
  onClose: () => void;
  onClassic: () => void;
  switching: boolean;
  switchError: string | null;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  onListenMode?: (mode: 'conversation' | 'ptt') => void;
  /** A conversation is open: engine settings then apply from the next one. */
  conversationLive: boolean;
  initialSection?: SectionId;
}

/** Settings as a full-height page over the app: sections on the left, one section at a time on the right. */
export function SettingsView(props: SettingsViewProps) {
  if (!props.open) return null;
  return <SettingsPage {...props} />;
}

function SettingsPage({ ipc, onClose, onClassic, switching, switchError, speakReplies, onSpeakReplies, onListenMode, conversationLive, initialSection = 'keys' }: SettingsViewProps) {
  const [current, setCurrent] = useState<SectionId>(initialSection);
  const voice = useVoiceConfig(ipc);
  const page = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    page.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    return () => {
      const back = opener.current as HTMLElement | null;
      if (back && back.isConnected) back.focus();
    };
  }, []);

  useEffect(() => {
    content.current?.scrollTo?.({ top: 0 });
  }, [current]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !page.current) return;
    const items = [...page.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onNavKey = (e: React.KeyboardEvent, index: number) => {
    const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = SECTIONS[(index + delta + SECTIONS.length) % SECTIONS.length];
    setCurrent(next.id);
    page.current?.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus();
  };

  return (
    <div className="nx-settings" role="dialog" aria-modal="true" aria-labelledby="nx-settings-title" ref={page} onKeyDown={onKeyDown}>
      <div className="nx-settings-head">
        <h2 id="nx-settings-title" className="nx-settings-title">
          <Icon name="gear" size={18} />
          Settings
        </h2>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
          <Icon name="close" size={16} />
          Close
        </button>
      </div>
      <div className="nx-settings-body">
        <nav className="nx-settings-nav" aria-label="Settings sections">
          <ul>
            {SECTIONS.map((s, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  data-section={s.id}
                  aria-current={current === s.id ? 'page' : undefined}
                  className="nx-settings-tab"
                  onClick={() => setCurrent(s.id)}
                  onKeyDown={(e) => onNavKey(e, i)}
                >
                  <span className="nx-settings-tab-label">{s.label}</span>
                  <span className="nx-settings-tab-note">{s.note}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="nx-settings-content" ref={content}>
          {current === 'keys' && <KeysSection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'brain' && <BrainSection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'voice' && (
            <VoiceSection ipc={ipc} voice={voice} conversationLive={conversationLive} speakReplies={speakReplies} onSpeakReplies={onSpeakReplies} onListenMode={onListenMode} />
          )}
          {current === 'safety' && <SafetySection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'notify' && <NotifySection ipc={ipc} />}
          {current === 'startup' && <StartupSection ipc={ipc} />}
          {current === 'interface' && <InterfaceSection onClassic={onClassic} switching={switching} switchError={switchError} />}
          {current === 'account' && <AccountSection ipc={ipc} />}
        </div>
      </div>
    </div>
  );
}
