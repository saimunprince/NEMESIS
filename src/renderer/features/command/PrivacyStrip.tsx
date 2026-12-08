import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { Subsystems } from '../../state/coreState';

function Flag({ on, label, title, tone }: { on: boolean; label: string; title: string; tone: 'live' | 'warn' | 'good' }) {
  return (
    <span className="nx-flag" data-on={on ? 'true' : undefined} data-tone={on ? tone : undefined} title={title}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * Always on screen: is the microphone in the call, is gesture control using the camera, is a tool
 * reading the screen, and where the model runs. Each flag is a real state; none of them is hidden for looks.
 */
export function PrivacyStrip({ sub, place, onMute, clap = 'off', wake = false, camera = false }: { sub: Subsystems; place: 'local' | 'cloud' | null; onMute: () => void; clap?: 'off' | 'listening' | 'error'; wake?: boolean; camera?: boolean }) {
  const micOn = sub.mic !== 'off';
  return (
    <div className="nx-privacy" role="status" aria-label={t('privacy.label')}>
      {!micOn && wake ? (
        // The wake word listener holds the microphone whenever it is switched on.
        <Flag on tone="warn" label={t('privacy.micWake')} title={t('privacy.micWakeHint')} />
      ) : !micOn && clap === 'listening' ? (
        <Flag on tone="warn" label={t('privacy.micClap')} title={t('privacy.micClapHint')} />
      ) : (
        <Flag on={micOn} tone="live" label={micOn ? t('privacy.micOn') : t('privacy.micOff')} title={micOn ? t('privacy.micOnHint') : t('privacy.micOffHint')} />
      )}
      {/* Gesture control holds the camera from the moment it starts until it is off. */}
      {camera && <Flag on tone="warn" label={t('privacy.camGesture' as MessageKey)} title={t('privacy.camGestureHint' as MessageKey)} />}
      <Flag on={sub.vision} tone="warn" label={sub.vision ? t('privacy.screenOn') : t('privacy.screenOff')} title={t('privacy.screenHint')} />
      <Flag
        on={place !== null}
        tone={place === 'local' ? 'good' : 'warn'}
        label={place === 'local' ? t('cmd.local') : place === 'cloud' ? t('cmd.cloud') : t('cmd.unavailable')}
        title={place === 'cloud' ? t('cmd.cloudHint') : place === 'local' ? t('cmd.localHint') : ''}
      />
      {micOn && (
        <button type="button" className="nx-flag-btn" onClick={onMute} title={t('privacy.muteHint')}>
          <Icon name="micOff" size={13} />
          <span>{t('privacy.mute')}</span>
        </button>
      )}
    </div>
  );
}
