import { Fragment, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Icon, type IconName } from '../../components/Icon';
import { keepTabInside, useFocusRescue } from '../../components/focusTrap';
import { useVoiceConfig } from './useVoiceConfig';
import { KeysSection } from './KeysSection';
import { BrainSection } from './BrainSection';
import { VoiceSection } from './VoiceSection';
import { SafetySection } from './SafetySection';
import { NotifySection } from './NotifySection';
import { StartupSection } from './StartupSection';
import { InterfaceSection } from './InterfaceSection';
import { AccountSection } from './AccountSection';
import { BillingSection } from './BillingSection';
import { bt } from '../billing/strings';
import { FaceLockSection } from '../facelock/FaceLockSection';
import { PeopleSection } from '../people/PeopleSection';
import { pt } from '../people/strings';
import { useIdentity } from '../people/useIdentity';
import { peopleShown } from '../people/logic';
import { AboutSection } from './AboutSection';
import { GestureSection } from './GestureSection';
import { PhoneSection } from './PhoneSection';
import { ProfileSection } from './ProfileSection';
import { MailSection } from '../mail/MailSection';
import { mx } from '../mail/strings';
import { ConnectorsSection } from '../connectors/ConnectorsSection';
import { cx } from '../connectors/strings';
import { HomeSection } from '../smarthome/HomeSection';
import { MapProviderSection } from '../geomap/MapProviderSection';
import { NotesFolderSection } from '../notesfolder/NotesFolderSection';
import { TeachSection } from '../teach/TeachSection';
import { hx } from '../smarthome/strings';
import { t } from '../../i18n';
import { AdvancedContext, advancedShown, setAdvancedShown } from './ui';
import '../../styles/polish-design-settings.css';

export type SectionId = 'keys' | 'brain' | 'memory' | 'voice' | 'safety' | 'facelock' | 'people' | 'notify' | 'startup' | 'interface' | 'teach' | 'gesture' | 'profile' | 'account' | 'mail' | 'home' | 'map' | 'connectors' | 'billing' | 'phone' | 'about';

export type SectionGroup = 'ai' | 'voice' | 'trust' | 'pc' | 'you' | 'links' | 'app';

/** The sections in the order the list shows them: grouped, each with its own sign. */
export const SECTIONS: readonly { id: SectionId; group: SectionGroup; icon: IconName; label: () => string; note: () => string }[] = [
  { id: 'keys', group: 'ai', icon: 'key', label: () => t('settings.nav.keys'), note: () => t('settings.nav.keysNote') },
  { id: 'brain', group: 'ai', icon: 'chip', label: () => t('settings.nav.brain'), note: () => t('settings.nav.brainNote') },
  { id: 'memory', group: 'ai', icon: 'memory', label: () => t('settings.nav.memory'), note: () => t('settings.nav.memoryNote') },
  { id: 'voice', group: 'voice', icon: 'mic', label: () => t('settings.nav.voice'), note: () => t('settings.nav.voiceNote') },
  { id: 'gesture', group: 'voice', icon: 'hand', label: () => t('settings.nav.gesture'), note: () => t('settings.nav.gestureNote') },
  { id: 'safety', group: 'trust', icon: 'shield', label: () => t('settings.nav.safety'), note: () => t('settings.nav.safetyNote') },
  { id: 'facelock', group: 'trust', icon: 'lock', label: () => t('settings.nav.facelock'), note: () => t('settings.nav.facelockNote') },
  { id: 'people', group: 'trust', icon: 'person', label: () => pt('people.nav'), note: () => pt('people.navNote') },
  { id: 'notify', group: 'pc', icon: 'bell', label: () => t('settings.nav.notify'), note: () => t('settings.nav.notifyNote') },
  { id: 'startup', group: 'pc', icon: 'power', label: () => t('settings.nav.startup'), note: () => t('settings.nav.startupNote') },
  { id: 'interface', group: 'pc', icon: 'sliders', label: () => t('settings.nav.interface'), note: () => t('settings.nav.interfaceNote') },
  { id: 'teach', group: 'pc', icon: 'skill', label: () => t('settings.nav.teach'), note: () => t('settings.nav.teachNote') },
  { id: 'profile', group: 'you', icon: 'person', label: () => t('settings.nav.profile'), note: () => t('settings.nav.profileNote') },
  { id: 'account', group: 'you', icon: 'cloud', label: () => t('settings.nav.account'), note: () => t('settings.nav.accountNote') },
  { id: 'billing', group: 'you', icon: 'card', label: () => bt('bill.setTitle'), note: () => bt('bill.navNote') },
  { id: 'mail', group: 'links', icon: 'mail', label: () => mx('mail.nav'), note: () => mx('mail.navNote') },
  { id: 'home', group: 'links', icon: 'home', label: () => hx('shome.nav'), note: () => hx('shome.navNote') },
  { id: 'map', group: 'links', icon: 'globe', label: () => t('geo.set.nav'), note: () => t('geo.set.navNote') },
  { id: 'connectors', group: 'links', icon: 'plug', label: () => cx('conn.nav'), note: () => cx('conn.navNote') },
  { id: 'phone', group: 'links', icon: 'phone', label: () => t('settings.nav.phone'), note: () => t('settings.nav.phoneNote') },
  { id: 'about', group: 'app', icon: 'info', label: () => t('settings.nav.about'), note: () => t('settings.nav.aboutNote') },
];

/** Always in the list (owner, 27 Dec 2026: fewer settings). The rest waits behind "Show advanced settings". */
const BASIC: ReadonlySet<SectionId> = new Set<SectionId>(['keys', 'voice', 'safety', 'people', 'interface', 'profile', 'account', 'mail', 'phone', 'about']);

const GROUP_LABEL: Record<SectionGroup, () => string> = {
  ai: () => t('settings.group.ai'),
  voice: () => t('settings.group.voice'),
  trust: () => t('settings.group.trust'),
  pc: () => t('settings.group.pc'),
  you: () => t('settings.group.you'),
  links: () => t('settings.group.links'),
  app: () => t('settings.group.app'),
};

export interface SettingsViewProps {
  ipc: IpcClient;
  open: boolean;
  onClose: () => void;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  onListenMode?: (mode: 'conversation' | 'ptt') => void;
  /** A conversation is open: engine settings then apply from the next one. */
  conversationLive: boolean;
  initialSection?: SectionId;
  /**
   * Goes up at every request for a section (the identity chip, show_screen): while Settings is open
   * each request goes to `initialSection`, also when it names the same section as the one before.
   */
  sectionAsk?: number;
  /** Settings → Interface → Run first-time setup again. */
  onRerunSetup?: () => void;
  /** Settings > About > Take the tour. */
  onTour?: () => void;
  /** Tests replace the request that carries feedback. */
  feedbackFetch?: import('./FeedbackGroup').FeedbackFetch;
}

const MAX_TRAIL = 20;
const sectionLabel = (id: SectionId): string => SECTIONS.find((s) => s.id === id)?.label() ?? '';

/** Settings as a full-height page over the app: sections on the left, one section at a time on the right. */
export function SettingsView(props: SettingsViewProps) {
  if (!props.open) return null;
  return <SettingsPage {...props} />;
}

function SettingsPage({ ipc, onClose, speakReplies, onSpeakReplies, onListenMode, conversationLive, initialSection = 'keys', sectionAsk = 0, onRerunSetup, onTour, feedbackFetch }: SettingsViewProps) {
  const [current, setCurrent] = useState<SectionId>(initialSection);
  // The sections opened before this one, newest last: Back goes to the one before (owner, 23 Dec 2026).
  const [trail, setTrail] = useState<SectionId[]>([]);
  const [advanced, setAdvanced] = useState(advancedShown);
  // The open section is always listed: links elsewhere in the app can open an advanced one.
  // Version 1: People is not shown at all unless its speaker-print model is on this PC, or it is already on.
  const identity = useIdentity(ipc);
  const people = peopleShown(identity.status);
  const peopleKnown = identity.status !== null;
  const listed = SECTIONS.filter((s) => (s.id === 'people' ? people : advanced || BASIC.has(s.id) || s.id === current));
  const currentRef = useRef(current);
  currentRef.current = current;
  const go = (id: SectionId) => {
    const from = currentRef.current;
    if (from === id) return;
    setTrail((list) => [...list.filter((s) => s !== id), from].slice(-MAX_TRAIL));
    setCurrent(id);
  };
  const back = () => {
    const to = trail[trail.length - 1];
    if (!to) return;
    setTrail(trail.slice(0, -1));
    setCurrent(to);
  };
  // Asked for a section while Settings is open (openSettings('voice'), 'people'): go there, also
  // when the user moved to another section since the same one was asked for last time.
  useEffect(() => go(initialSection), [initialSection, sectionAsk]);
  // Asked for People (a spoken "open People settings") where it is not shown: the first section instead.
  useEffect(() => {
    if (peopleKnown && !people && current === 'people') setCurrent('keys');
  }, [peopleKnown, people, current]);
  const voice = useVoiceConfig(ipc);
  const page = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const content = useRef<HTMLDivElement>(null);
  useFocusRescue(page);

  useEffect(() => {
    opener.current = document.activeElement;
    (page.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? page.current)?.focus();
    return () => {
      const back = opener.current as HTMLElement | null;
      if (back && back.isConnected) back.focus();
    };
  }, []);

  useEffect(() => {
    content.current?.scrollTo?.({ top: 0 });
    // The list scrolls at small windows: keep the open section's own entry in view.
    page.current?.querySelector<HTMLElement>('.nx-settings-tab[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowLeft' && e.altKey && trail.length) {
      e.preventDefault();
      back();
      return;
    }
    keepTabInside(e, page.current);
  };

  const onNavKey = (e: React.KeyboardEvent, index: number) => {
    const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = listed[(index + delta + listed.length) % listed.length];
    go(next.id);
    page.current?.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus();
  };

  return (
    <div className="nx-settings" role="dialog" aria-modal="true" aria-labelledby="nx-settings-title" ref={page} onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="nx-settings-head">
        <h2 id="nx-settings-title" className="nx-settings-title">
          <Icon name="gear" size={18} />
          {t('header.settings')}
        </h2>
        <div className="nx-settings-head-actions">
          {trail.length > 0 && (
            <button type="button" className="nx-btn nx-btn-ghost" onClick={back} title={t('settings.backTo', { name: sectionLabel(trail[trail.length - 1]) })}>
              <Icon name="back" size={16} />
              {t('common.back')}
            </button>
          )}
          <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
            <Icon name="close" size={16} />
            {t('common.close')}
          </button>
        </div>
      </div>
      <div className="nx-settings-body">
        <nav className="nx-settings-nav" aria-label={t('settings.nav.label')}>
          <ul>
            {listed.map((s, i) => (
              <Fragment key={s.id}>
                {advanced && (i === 0 || listed[i - 1].group !== s.group) && (
                  <li className="nx-settings-group" role="presentation">
                    {GROUP_LABEL[s.group]()}
                  </li>
                )}
                <li>
                  <button
                    type="button"
                    data-section={s.id}
                    aria-current={current === s.id ? 'page' : undefined}
                    className="nx-settings-tab"
                    title={s.note()}
                    onClick={() => go(s.id)}
                    onKeyDown={(e) => onNavKey(e, i)}
                  >
                    <Icon name={s.icon} size={16} />
                    <span className="nx-settings-tab-text">
                      <span className="nx-settings-tab-label">{s.label()}</span>
                      <span className="nx-settings-tab-note">{s.note()}</span>
                    </span>
                  </button>
                </li>
              </Fragment>
            ))}
          </ul>
          <button
            type="button"
            className="nx-btn nx-btn-ghost nx-settings-advanced"
            aria-pressed={advanced}
            onClick={() => {
              setAdvancedShown(!advanced);
              setAdvanced(!advanced);
            }}
          >
            {t('settings.advanced')}
          </button>
        </nav>
        <div className="nx-settings-content" ref={content}>
          <AdvancedContext.Provider value={advanced}>
          {current === 'keys' && <KeysSection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'brain' && <BrainSection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'memory' && <NotesFolderSection ipc={ipc} />}
          {current === 'voice' && (
            <VoiceSection ipc={ipc} voice={voice} conversationLive={conversationLive} speakReplies={speakReplies} onSpeakReplies={onSpeakReplies} onListenMode={onListenMode} />
          )}
          {current === 'safety' && <SafetySection ipc={ipc} voice={voice} conversationLive={conversationLive} />}
          {current === 'facelock' && <FaceLockSection ipc={ipc} />}
          {current === 'people' && people && <PeopleSection ipc={ipc} conversationLive={conversationLive} />}
          {current === 'notify' && <NotifySection ipc={ipc} />}
          {current === 'startup' && <StartupSection ipc={ipc} />}
          {current === 'interface' && <InterfaceSection ipc={ipc} onRerunSetup={onRerunSetup} />}
          {current === 'teach' && <TeachSection ipc={ipc} />}
          {current === 'gesture' && <GestureSection ipc={ipc} />}
          {current === 'profile' && <ProfileSection ipc={ipc} />}
          {current === 'account' && <AccountSection ipc={ipc} />}
          {current === 'mail' && <MailSection ipc={ipc} />}
          {current === 'connectors' && <ConnectorsSection ipc={ipc} />}
          {current === 'home' && <HomeSection ipc={ipc} />}
          {current === 'map' && <MapProviderSection ipc={ipc} />}
          {current === 'billing' && <BillingSection ipc={ipc} onAccount={() => go('account')} />}
          {current === 'phone' && <PhoneSection ipc={ipc} onAccount={() => go('account')} />}
          {current === 'about' && <AboutSection ipc={ipc} feedbackFetch={feedbackFetch} onTour={onTour} />}
          </AdvancedContext.Provider>
        </div>
      </div>
    </div>
  );
}
