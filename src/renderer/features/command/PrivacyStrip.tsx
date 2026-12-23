import { t, type MessageKey } from '../../i18n';
import { Icon, type IconName } from '../../components/Icon';
import { InterpreterFlag } from '../assist/InterpreterFlag';
import type { Subsystems } from '../../state/coreState';
import { useCameraUses, type CameraUse } from '../../services/camera';
import { useMicUses, type MicUse } from '../../services/micUse';
import { ft, type FaceKey } from '../facelock/faceStrings';
import { pt, type PeopleKey } from '../people/strings';
import { useDesk } from '../lane/useDesk';
import { lx } from '../lane/strings';
import { ipc as sharedIpc } from '../../services/ipc';
import { useRoutineRunning } from '../../services/routines';
import { rx } from '../routines/strings';
import { lk } from '../camera/strings';
import { CameraLookPreview } from '../camera/CameraLookPreview';
import { MailFlag } from '../mail/MailFlag';
import { MeetingNotes } from '../meeting/MeetingNotes';
import { DocIndexFlag } from '../mydocs/DocIndexFlag';
import { HomeFlag } from '../smarthome/HomeFlag';
import { ImageFlag } from '../images/ImageFlag';
import { ConnectorFlag } from '../connectors/ConnectorFlag';
import { ChromeFlag } from '../chrome/ChromeFlag';
import { NotifReaderFlag } from '../notifreader/NotifReaderFlag';
import { useAreaSelecting } from '../area-select/useAreaSelecting';

/** Why this page itself has the camera on (services/camera.ts): one flag per reason. */
const CAMERA_FLAG: Record<Exclude<CameraUse, 'look'>, FaceKey> = {
  awareness: 'privacy.camAwareness',
  test: 'privacy.camTest',
  facelock: 'privacy.camFaceLock',
  'face-memory': 'privacy.camFacePhoto',
  identity: 'privacy.camIdentity',
};

/** Why this page itself has the microphone open outside a conversation (services/micUse.ts). */
const MIC_FLAG: Record<MicUse, PeopleKey> = {
  'voice-enrol': 'people.micFlag',
};

/**
 * One flag. Where the top bar is tight (a Bangla interface under 1400px, or the bar overflowing) only
 * the dot and the icon show; the label stays for screen readers and leads the tooltip.
 */
function Flag({ on, label, title, tone, icon }: { on: boolean; label: string; title: string; tone: 'live' | 'warn' | 'good'; icon?: IconName }) {
  return (
    <span className="nx-flag" data-on={on ? 'true' : undefined} data-tone={on ? tone : undefined} title={title ? `${label}: ${title}` : label}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {icon && <Icon name={icon} size={13} className="nx-flag-icon" />}
      <span className="nx-flag-text">{label}</span>
    </span>
  );
}

/**
 * Always on screen: is the microphone in the call (or open for the wake word, claps or a person's
 * voice sample), is the camera on (gesture control, an Awareness look, a camera test, a face scan),
 * is a tool reading the screen, and where the model runs. Each flag is a real state; none of them is hidden for looks.
 */
export function PrivacyStrip({ sub, place, onMute, clap = 'off', wake = false, camera = false }: { sub: Subsystems; place: 'local' | 'cloud' | null; onMute: () => void; clap?: 'off' | 'listening' | 'error'; wake?: boolean; camera?: boolean }) {
  const micOn = sub.mic !== 'off';
  const cameraUses = [...new Set(useCameraUses())];
  const micUses = [...new Set(useMicUses())];
  // A job of the classic work desk acts on this PC in the background: shown for as long as it runs.
  const { jobs } = useDesk();
  // Plan R2: the area selection window holds a picture of a screen while it is open.
  const areaOpen = useAreaSelecting();
  const screenOn = sub.vision || areaOpen || jobs.some((j) => j.screen === true);
  // A routine runs in the background (main process): shown for as long as it runs. It never uses the screen.
  const routine = useRoutineRunning(sharedIpc());
  return (
    <div className="nx-privacy" role="status" aria-label={t('privacy.label')}>
      {/* Meeting notes: the red "Recording meeting" badge + Stop for as long as it records; the offer / start card. */}
      <MeetingNotes />
      {!micOn && wake ? (
        // The wake word listener holds the microphone whenever it is switched on.
        <Flag on tone="warn" icon="mic" label={t('privacy.micWake')} title={t('privacy.micWakeHint')} />
      ) : !micOn && clap === 'listening' ? (
        <Flag on tone="warn" icon="mic" label={t('privacy.micClap')} title={t('privacy.micClapHint')} />
      ) : !micOn && micUses.length > 0 ? null : (
        // "Mic off" is not said while a job of this page has the microphone open: its own flag follows.
        <Flag on={micOn} tone="live" icon={micOn ? 'mic' : 'micOff'} label={micOn ? t('privacy.micOn') : t('privacy.micOff')} title={micOn ? t('privacy.micOnHint') : t('privacy.micOffHint')} />
      )}
      {/* A microphone this page opened itself for one job: shown from before it opens until after it is closed. */}
      {micUses.map((use) => (
        <Flag key={use} on tone="live" icon="mic" label={pt(MIC_FLAG[use])} title={pt('people.micFlagHint')} />
      ))}
      {/* Live interpreter: on only while the engine interprets; the mic flag stays on beside it. */}
      <InterpreterFlag />
      {/* Gesture control holds the camera from the moment it starts until it is off. */}
      {camera && <Flag on tone="warn" icon="hand" label={t('privacy.camGesture' as MessageKey)} title={t('privacy.camGestureHint' as MessageKey)} />}
      {/* A camera this page opened itself: shown from before it turns on until after it is off. */}
      {cameraUses.map((use) => (
        <Flag key={use} on tone="live" icon="visual" label={use === 'look' ? lk('look.flag') : ft(CAMERA_FLAG[use])} title={ft('privacy.camHint')} />
      ))}
      {jobs.length > 0 && <Flag on tone="warn" icon="desktop" label={lx('lane.flagJob')} title={lx('lane.flagJobHint')} />}
      {routine && <Flag on tone="warn" icon="clock" label={rx('routines.flag')} title={rx('routines.flagHint', { name: routine.name })} />}
      {/* Reading the user's mailbox or calendar at Google / Microsoft (main mail-calendar): only while it reads. */}
      <MailFlag />
      {/* Indexing the folders chosen in Settings → Brain → My documents (and where their text goes): only while it runs. */}
      <DocIndexFlag />
      {/* Talking to the user's Home Assistant (main home-assistant.js): only while a request runs. */}
      <HomeFlag />
      {/* A picture request (make_image / edit_image) on its way to Google: only while it runs. */}
      <ImageFlag />
      {/* A user-added connector on another computer is working (the request leaves this PC): only while it runs. */}
      <ConnectorFlag />
      {/* Jarvis holds a tab of the user's own signed-in Chrome (main chrome-control.js): site + Stop, only while it does. */}
      <ChromeFlag />
      {/* Reading the Windows notification centre (main notification-reader.js, opt-in): while it reads and a few seconds after. */}
      <NotifReaderFlag />
      <Flag on={screenOn} tone="warn" icon="desktop" label={screenOn ? t('privacy.screenOn') : t('privacy.screenOff')} title={t('privacy.screenHint')} />
      <Flag
        on={place !== null}
        tone={place === 'local' ? 'good' : 'warn'}
        icon={place === 'cloud' ? 'cloud' : 'chip'}
        label={place === 'local' ? t('cmd.local') : place === 'cloud' ? t('cmd.cloud') : t('cmd.unavailable')}
        title={place === 'cloud' ? t('cmd.cloudHint') : place === 'local' ? t('cmd.localHint') : ''}
      />
      {micOn && (
        <button type="button" className="nx-flag-btn" onClick={onMute} title={t('privacy.muteHint')} aria-label={t('privacy.mute')}>
          <Icon name="micOff" size={13} />
          <span>{t('privacy.mute')}</span>
        </button>
      )}
      {/* One photo the user asked for (look_at_camera / the camera button): the live preview, then the photo. */}
      <CameraLookPreview />
    </div>
  );
}
