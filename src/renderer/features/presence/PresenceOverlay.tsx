import { useEffect, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { MiniOrb } from '../home/MiniOrb';
import { Icon } from '../../components/Icon';
import { presenceSend, type PresenceCommand, type PresenceFrame, type PresenceSnapshot, type PresenceState } from './protocol';

const REST: PresenceSnapshot = { phase: 'idle', working: false, asking: false, core: 'offline', voice: 'off', listenMode: 'conversation', holding: false, line: '' };
const command = (c: PresenceCommand) => presenceSend('presence:command', c);
/** The pointer left the notch: the card stays open this long, so it does not snap shut under a pointer that is only crossing it. */
const LEAVE_GRACE_MS = 1000;
/** A voice session starts, and again when its microphone opens: the card shows itself this long, then tucks. */
const VOICE_SHOW_MS = 4000;
/** The microphone mark shows the level with the gain the core visual gives it (components/Core.tsx). */
const MIC_GAIN = 2.2;
const QUIET: PresenceFrame = { ai: 0, mic: 0, rms: 0, airms: 0 };

/**
 * The floating window: a notch at the top of the screen. It is a slim tab with the state; under
 * the pointer it opens to the core and the state, with the microphone, stop, "open Jarvis" and a
 * small menu, and it tucks back a moment after the pointer has left, in the middle of a voice
 * conversation too. It opens by itself only when Jarvis needs the person (an approval question,
 * until it is answered) and for a few seconds when a voice session starts. "Stay open while
 * talking" in the menu brings back the card that stays open for the whole conversation.
 * While the microphone is on the tab always says so: its dot is a microphone, and the glow around
 * it is the real microphone level. The window is see-through and lets clicks pass, except over
 * the notch and its menu (it tells the main process which).
 */
export function PresenceOverlay({ ipc }: { ipc: IpcClient }) {
  const [snap, setSnap] = useState<PresenceSnapshot>(REST);
  const [prefs, setPrefs] = useState<PresenceState | null>(null);
  const [shown, setShown] = useState(false);
  /** The pointer is on the notch or its menu, or left it less than LEAVE_GRACE_MS ago. */
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState(false);
  /** The card is showing itself for a moment: a voice session has just started. */
  const [peek, setPeek] = useState(false);
  const frame = useRef<PresenceFrame>(QUIET);
  const pressed = useRef(0);
  const mark = useRef<HTMLSpanElement>(null);
  // Read by the handlers below between renders: is the window on screen, the voice of the last
  // snapshot, is the pointer on the notch right now, has it been there since this voice session
  // started, and the two timers.
  const live = useRef({ shown: false, voice: REST.voice, inside: false, met: false, leave: 0, peek: 0 });

  useEffect(() => {
    const l = live.current;
    // The microphone mark moves with the real level, without a render for every frame.
    const level = (mic: number) => mark.current?.style.setProperty('--mic', (Number.isFinite(mic) ? Math.min(1, Math.max(0, mic * MIC_GAIN)) : 0).toFixed(3));
    const show = (on: boolean) => {
      window.clearTimeout(l.peek);
      setPeek(on);
      if (on) l.peek = window.setTimeout(() => setPeek(false), VOICE_SHOW_MS);
    };
    const offs = [
      ipc.on('presence:snapshot', (s) => {
        const next = { ...REST, ...s };
        // A voice session starts, and again when its microphone opens: the card shows itself for a
        // few seconds, then tucks. Only while the window is on screen, and not once the pointer
        // has been on the notch in this session: the person has seen it, and from there the
        // pointer decides (a card that came back after they moved away would be the card that
        // cannot be hidden). The end of the voice ends the show.
        if (next.voice !== l.voice) {
          l.voice = next.voice;
          l.met = next.voice !== 'off' && (l.met || l.inside);
          show(l.shown && !l.met && next.voice !== 'off');
        }
        setSnap(next);
      }),
      ipc.on('presence:frame', (f) => {
        frame.current = f;
        level(f.mic);
      }),
      ipc.on('presence:state', (s) => setPrefs(s)),
      ipc.on('presence:visible', (v) => {
        l.shown = Boolean(v.visible);
        setShown(l.shown);
        if (l.shown) return;
        // Off screen: nothing stays open. A hidden window never hears the pointer leave, and gets
        // no more levels, so both are forgotten here (the main process forgets the pointer too).
        show(false);
        window.clearTimeout(l.leave);
        l.inside = false;
        setOver(false);
        setMenu(false);
        frame.current = QUIET;
        level(0);
      }),
    ];
    presenceSend('presence:overlay-ready');
    return () => {
      offs.forEach((off) => off());
      window.clearTimeout(l.peek);
    };
  }, [ipc]);

  // Clicks pass through the empty part of the window: say when the pointer is on the notch or menu.
  // The card itself stays open a moment longer than the pointer does, so it does not snap shut
  // under a pointer that is only crossing it (or the gap between the notch and its menu).
  useEffect(() => {
    const l = live.current;
    const set = (next: boolean) => {
      if (next === l.inside) return;
      l.inside = next;
      presenceSend('presence:hit', next);
      window.clearTimeout(l.leave);
      if (next) {
        // The pointer has come: from here it decides, and the short show is over.
        if (l.voice !== 'off') l.met = true;
        window.clearTimeout(l.peek);
        setPeek(false);
        setOver(true);
      } else {
        l.leave = window.setTimeout(() => setOver(false), LEAVE_GRACE_MS);
      }
    };
    // While the window is going off screen it is not the pointer's business any more.
    const move = (e: MouseEvent) => set(l.shown && Boolean((e.target as Element | null)?.closest?.('[data-hit]')));
    const leave = () => set(false);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseleave', leave);
    return () => {
      window.clearTimeout(l.leave);
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseleave', leave);
    };
  }, []);
  useEffect(() => {
    if (!over) setMenu(false);
  }, [over]);

  const voiceOn = snap.voice === 'on';
  const busy = snap.working || snap.asking || snap.core === 'speaking';
  const stayOpen = prefs?.prefs.stayOpen === true;
  // The voice being on, Jarvis speaking or working do not hold the card open: the pointer does, a
  // question that waits for the person does, and "Stay open while talking" does for those who ask.
  const open = over || menu || snap.asking || peek || (stayOpen && (voiceOn || busy || snap.phase === 'connecting'));
  const ptt = voiceOn && snap.listenMode === 'ptt';
  const state = t(`core.${snap.core}` as MessageKey);
  const micLabel = ptt ? t('voice.hold') : snap.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const setPref = async (patch: { enabled?: boolean; wallpaper?: boolean; stayOpen?: boolean }) => {
    const next = await ipc.invoke('presence:set-prefs', patch);
    if (next && 'prefs' in next) setPrefs(next);
  };
  const release = () => {
    if (ptt && pressed.current) command({ type: 'ptt', state: 'up', held: Date.now() - pressed.current });
    pressed.current = 0;
  };

  return (
    <div className="nx-pres" data-shown={shown ? 'true' : undefined} data-open={open ? 'true' : undefined} data-core={snap.core}>
      <div className="nx-pres-card" data-hit="">
        <div className="nx-pres-body" aria-hidden={!open}>
          <div className="nx-pres-orb">
            <MiniOrb state={snap.core} levels={() => ({ mic: frame.current.mic, bot: frame.current.ai })} label={state} />
          </div>
        </div>
        <p className="nx-pres-state" role="status">
          {/* The microphone is on: the dot is a microphone, in the slim tab too, in the words of the main window's privacy strip. */}
          <span ref={mark} className="nx-pres-dot" data-mic={voiceOn ? 'on' : undefined} role={voiceOn ? 'img' : undefined} aria-label={voiceOn ? t('privacy.micOn') : undefined} title={voiceOn ? t('privacy.micOnHint') : undefined} aria-hidden={voiceOn ? undefined : true}>
            {voiceOn && <Icon name="mic" size={12} />}
          </span>
          {state}
        </p>
        <div className="nx-pres-bar" aria-hidden={!open}>
          <button
            type="button"
            className="nx-pres-btn nx-pres-mic"
            data-on={voiceOn ? 'true' : undefined}
            data-holding={snap.holding ? 'true' : undefined}
            aria-label={micLabel}
            title={micLabel}
            disabled={snap.voice === 'starting'}
            onPointerDown={() => {
              if (!ptt) return;
              pressed.current = Date.now();
              command({ type: 'ptt', state: 'down', held: 0 });
            }}
            onPointerUp={release}
            onPointerLeave={release}
            onClick={() => {
              if (!ptt) command({ type: 'toggle' });
            }}
          >
            <Icon name={voiceOn ? 'mic' : 'micOff'} size={18} />
          </button>
          {ptt && (
            <button type="button" className="nx-pres-btn" aria-label={t('voice.stop')} title={t('voice.stop')} onClick={() => command({ type: 'toggle' })}>
              <Icon name="hangup" size={17} />
            </button>
          )}
          {busy && (
            <button type="button" className="nx-pres-btn nx-pres-stop" aria-label={t('composer.stop')} title={t('composer.stopHint')} onClick={() => command({ type: 'stop-work' })}>
              <Icon name="stop" size={15} />
            </button>
          )}
          <span className="nx-pres-gap" />
          <button type="button" className="nx-pres-btn" aria-label={t('pres.open')} title={t('pres.open')} onClick={() => presenceSend('presence:open-main')}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
            </svg>
          </button>
          <button type="button" className="nx-pres-btn" aria-label={t('pres.menu')} title={t('pres.menu')} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
        </div>
      </div>

      {menu && (
        <div className="nx-pres-menu" data-hit="" role="menu" aria-label={t('pres.menu')}>
          <div className="nx-pres-seg" role="group" aria-label={t('pres.listen')}>
            {(['conversation', 'ptt'] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={snap.listenMode === mode} disabled={voiceOn} title={voiceOn ? t('pres.listenLocked') : undefined} onClick={() => command({ type: 'listen', mode })}>
                {t(mode === 'ptt' ? 'pres.ptt' : 'pres.conversation')}
              </button>
            ))}
          </div>
          {prefs && (
            <button type="button" className="nx-pres-row" role="menuitemcheckbox" aria-checked={stayOpen} onClick={() => void setPref({ stayOpen: !stayOpen })}>
              <span>
                <b>{t('pres.stayOpen')}</b>
                <small>{t('pres.stayOpenHint')}</small>
              </span>
              <i className="nx-pres-switch" data-on={stayOpen ? 'true' : undefined} aria-hidden="true" />
            </button>
          )}
          {prefs?.supported.wallpaper && (
            <button type="button" className="nx-pres-row" role="menuitemcheckbox" aria-checked={prefs.prefs.wallpaper} onClick={() => void setPref({ wallpaper: !prefs.prefs.wallpaper })}>
              <span>
                <b>{t('pres.wallpaper')}</b>
                <small>{t('pres.wallpaperHint')}</small>
              </span>
              <i className="nx-pres-switch" data-on={prefs.prefs.wallpaper ? 'true' : undefined} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nx-pres-row"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              command({ type: 'settings' });
            }}
          >
            <span>
              <b>{t('pres.settings')}</b>
            </span>
            <small>{t('pres.settingsHint')}</small>
          </button>
          <button type="button" className="nx-pres-row" role="menuitem" onClick={() => void setPref({ enabled: false })}>
            <span>
              <b>{t('pres.off')}</b>
            </span>
            <small>{t('pres.offHint')}</small>
          </button>
        </div>
      )}
    </div>
  );
}
