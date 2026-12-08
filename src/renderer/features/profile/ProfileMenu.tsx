import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import type { SectionId } from '../settings/SettingsView';
import { AccountSection } from '../settings/AccountSection';
import { BrainSection } from '../settings/BrainSection';
import { LanguageControl } from '../settings/LanguageControl';
import { ProfileSection } from '../settings/ProfileSection';
import { SafetySection } from '../settings/SafetySection';
import { SpeechControls } from '../settings/SpeechControls';
import { Group, LoadError, Loading } from '../settings/ui';
import { useVoiceConfig } from '../settings/useVoiceConfig';
import { PROFILE_EVENT, approvedState, initialOf, photoUrl, profileFailed, savedName, type Approval } from './logic';
import '../../styles/profile.css';

/** What one read gave: still asking, no usable answer, or the value. */
type Read<T> = { kind: 'asking' } | { kind: 'none' } | { kind: 'ready'; value: T };
const ASKING = { kind: 'asking' } as const;
const NONE = { kind: 'none' } as const;

// 'auth-get-profile' and 'auth-get-stored' are on the preload's list but not in types/ipc.ts yet.
const ask = (ipc: IpcClient, channel: string): Promise<unknown> => (ipc.invoke as unknown as (c: string) => Promise<unknown>)(channel);

export interface ProfileMenuProps {
  ipc: IpcClient;
  /** Open Settings on one section. */
  onSettings: (section: SectionId) => void;
  /** Open the Status page (brain health, quiet hours, the security log). */
  onStatus: () => void;
  /** A conversation is open: engine settings then apply from the next one. */
  conversationLive: boolean;
  /** Settings is open: its Profile section is shown instead of a second copy of the same forms. */
  settingsOpen?: boolean;
  /** Switch to the classic interface (left out, the panel has no interface card). */
  onClassic?: () => void;
  switching?: boolean;
  switchError?: string | null;
  /**
   * BILLING SLOT: whatever is passed here (the billing feature's "Manage billing" button) is drawn
   * directly under the name and state header, where the classic panel has it. Nothing is drawn without it.
   */
  billing?: ReactNode;
}

/**
 * The profile button at the right of the top bar and its panel, as the classic interface has it:
 * the account picture (else the first letter of the saved name, else a plain person icon), the
 * name and the access state, then one card per group with the real controls. The cards are the
 * Settings sections themselves, so a value changed here is the value Settings and classic show.
 */
export function ProfileMenu({ ipc, onSettings, onStatus, conversationLive, settingsOpen = false, onClassic, switching = false, switchError = null, billing }: ProfileMenuProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState<Read<string>>(ASKING);
  const [photo, setPhoto] = useState('');
  const [approval, setApproval] = useState<Read<Approval>>(ASKING);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // The saved name and the account picture: read as the bar appears, and again when the profile is saved.
  const loadWho = useCallback(async () => {
    const [profile, account] = await Promise.all([ipc.invoke('load-user-profile'), ask(ipc, 'auth-get-profile')]);
    setName(profileFailed(profile) ? NONE : { kind: 'ready', value: savedName(profile) });
    setPhoto(photoUrl(account));
  }, [ipc]);

  useEffect(() => {
    void loadWho();
    const again = () => void loadWho();
    window.addEventListener(PROFILE_EVENT, again);
    return () => window.removeEventListener(PROFILE_EVENT, again);
  }, [loadWho]);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setApproval(ASKING);
    void loadWho();
    void ask(ipc, 'auth-get-stored').then((r) => {
      const state = approvedState(r);
      if (live) setApproval(state ? { kind: 'ready', value: state } : NONE);
    });
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      live = false;
      document.removeEventListener('mousedown', onDown);
    };
  }, [ipc, open, loadWho]);

  // Settings holds the same forms: never two copies on the page at once.
  useEffect(() => {
    if (settingsOpen) setOpen(false);
  }, [settingsOpen]);

  const known = name.kind === 'ready' ? name.value : '';
  const nameLine = name.kind === 'asking' ? t('desk.asking') : name.kind === 'none' ? t('cmd.unavailable') : known || t('prof.noName' as MessageKey);
  const approvalLine =
    approval.kind === 'asking'
      ? t('desk.asking')
      : approval.kind === 'none'
        ? t('cmd.unavailable')
        : approval.value === 'approved'
          ? t('prof.approved' as MessageKey)
          : t('prof.notApproved' as MessageKey);

  return (
    <div
      className="nx-prof"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={button}
        className="nx-prof-btn"
        aria-label={t('settings.nav.profile')}
        title={known ? `${t('settings.nav.profile')} · ${known}` : t('settings.nav.profile')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (settingsOpen ? onSettings('profile') : setOpen((o) => !o))}
      >
        <Avatar name={known} photo={photo} />
      </button>
      {open && (
        <div className="nx-prof-pop" role="dialog" aria-label={t('settings.nav.profile')}>
          <div className="nx-prof-head">
            <Avatar name={known} photo={photo} big />
            <div className="nx-prof-who">
              <strong className="nx-prof-name" data-empty={known ? undefined : 'true'}>
                {nameLine}
              </strong>
              <span className="nx-prof-state nx-micro" data-state={approval.kind === 'ready' ? approval.value : undefined}>
                {approval.kind === 'ready' && approval.value === 'approved' && <Icon name="check" size={12} />}
                {approvalLine}
              </span>
            </div>
          </div>
          {/* BILLING SLOT (see ProfileMenuProps.billing) */}
          {billing && <div className="nx-prof-billing">{billing}</div>}
          <Cards
            ipc={ipc}
            conversationLive={conversationLive}
            onClassic={onClassic}
            switching={switching}
            switchError={switchError}
            onStatus={() => {
              setOpen(false);
              onStatus();
            }}
          />
          <div className="nx-prof-foot">
            <button
              type="button"
              className="nx-btn nx-btn-ghost"
              data-prof="settings"
              onClick={() => {
                setOpen(false);
                onSettings('profile');
              }}
            >
              <Icon name="gear" size={15} />
              {t('header.settings')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The round mark: the account picture; without one (or when it does not load) the first letter of the name; without a name a person icon. */
function Avatar({ name, photo, big }: { name: string; photo: string; big?: boolean }) {
  const [failed, setFailed] = useState('');
  const initial = initialOf(name);
  const show = photo && failed !== photo ? photo : '';
  return (
    <span className="nx-prof-avatar" data-big={big ? 'true' : undefined} data-empty={initial || show ? undefined : 'true'} aria-hidden="true">
      {show ? <img src={show} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(show)} /> : initial || <Icon name="person" size={big ? 22 : 16} />}
    </span>
  );
}

/** The cards, in the order the classic panel has them. Mounted only while the panel is open, so each reads fresh. */
function Cards({ ipc, conversationLive, onStatus, onClassic, switching, switchError }: Pick<ProfileMenuProps, 'ipc' | 'conversationLive' | 'onStatus' | 'onClassic' | 'switching' | 'switchError'>) {
  // One copy of the voice settings for the safety, voice and brain cards.
  const voice = useVoiceConfig(ipc);
  return (
    <div className="nx-prof-cards">
      <ProfileSection ipc={ipc} />
      <Group title={t('iface.language')} hint={t('iface.languageHint')}>
        <LanguageControl ipc={ipc} />
      </Group>
      <Group title={t('nav.status')}>
        <p className="nx-set-hint">{t('prof.statusNote' as MessageKey)}</p>
        <button type="button" className="nx-btn" data-prof="status" onClick={onStatus}>
          <Icon name="pulse" size={15} />
          {t('prof.openStatus' as MessageKey)}
        </button>
      </Group>
      <SafetySection ipc={ipc} voice={voice} conversationLive={conversationLive} />
      <Group title={t('prof.voiceOffline' as MessageKey)}>
        {!voice.config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what={t('load.voice')} />)}
        <SpeechControls voice={voice} conversationLive={conversationLive} />
      </Group>
      <BrainSection ipc={ipc} voice={voice} conversationLive={conversationLive} />
      {onClassic && (
        <Group title={t('iface.title')} hint={t('iface.sameHint')}>
          <p className="nx-set-current">
            <span className="nx-micro">{t('iface.inUse')}</span> {t('iface.newUi')}
          </p>
          <button type="button" className="nx-btn" data-prof="classic" onClick={onClassic} disabled={switching}>
            {switching ? t('iface.switching') : t('iface.toClassic')}
          </button>
          {switchError && (
            <p className="nx-set-status" data-kind="error" role="alert">
              {t('iface.switchFailed', { error: switchError })}
            </p>
          )}
        </Group>
      )}
      <AccountSection ipc={ipc} />
    </div>
  );
}
