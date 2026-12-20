import { useEffect, useReducer, useRef, useState, type CSSProperties } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { MiniOrb } from '../home/MiniOrb';
import { Icon } from '../../components/Icon';
import { presenceSend, type PresenceCommand, type PresenceFrame, type PresencePlacement, type PresenceSnapshot, type PresenceState } from './protocol';
import { initialReplies, repliesReducer } from './replies';
import { ax } from '../area-select/strings';
import './presence-place.css';

const PLACE_KEYS: Record<PresencePlacement, MessageKey> = { top: 'pres.placeTop', corner: 'pres.placeCorner', mouse: 'pres.placeMouse' };
/** How often unpinned replies are checked for their time being up. */
const REPLY_TICK_MS = 1000;

const REST: PresenceSnapshot = { phase: 'idle', working: false, asking: false, core: 'offline', voice: 'off', listenMode: 'conversation', holding: false, line: '' };
const command = (c: PresenceCommand) => presenceSend('presence:command', c);
/** The pointer left the notch: the card stays open this long, so it does not snap shut under a pointer that is only crossing it. */
const LEAVE_GRACE_MS = 1000;
/** A voice session starts, and again when its microphone opens: the card shows itself this long, then tucks. */
const VOICE_SHOW_MS = 4000;
/** The microphone mark shows the level with the gain the core visual gives it (components/Core.tsx). */
const MIC_GAIN = 2.2;
const QUIET: PresenceFrame = { ai: 0, mic: 0, rms: 0, airms: 0 };
/** A choice of `n` with number `i` chosen (-1: none): the mark under the chosen one slides there (app.css). */
const segStyle = (n: number, i: number) => ({ '--n': n, '--i': Math.max(0, i), '--on': i < 0 ? 0 : 1 }) as CSSProperties;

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
  const live = useRef({ shown: false, voice: REST.voice, inside: false, reply: false, met: false, leave: 0, peek: 0, keep: false });
  // Roamies R12: replies under the orb (only sent here while "Show replies" is on).
  const [replies, dispatchReply] = useReducer(repliesReducer, initialReplies);
  const keepReplies = prefs?.prefs.keepReplies === true;
  live.current.keep = keepReplies;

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
        dispatchReply({ type: 'snapshot', reply: s.reply, shown: l.shown, at: Date.now() });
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
        dispatchReply({ type: 'hidden', keep: l.keep });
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
    // `reply`: the pointer is on a reply under the notch (R12). It takes clicks there, but the card
    // does not open for it, so the reply does not jump away from under the pointer.
    const set = (next: boolean, reply = false) => {
      if (next === l.inside && reply === l.reply) return;
      const was = l.inside;
      l.inside = next;
      l.reply = reply;
      if (next !== was) presenceSend('presence:hit', next);
      window.clearTimeout(l.leave);
      if (next && !reply) {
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
    const move = (e: MouseEvent) => {
      const hit = l.shown ? (e.target as Element | null)?.closest?.('[data-hit]') : null;
      set(Boolean(hit), hit?.getAttribute('data-hit') === 'reply');
    };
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
  // An unpinned reply goes when its time is up, but not from under the pointer that is reading it.
  const passing = !keepReplies && replies.list.some((r) => !r.pinned);
  useEffect(() => {
    if (!passing) return undefined;
    const timer = window.setInterval(() => {
      if (!live.current.inside) dispatchReply({ type: 'expire', now: Date.now(), keep: live.current.keep });
    }, REPLY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [passing]);

  const voiceOn = snap.voice === 'on';
  const busy = snap.working || snap.asking || snap.core === 'speaking';
  const stayOpen = prefs?.prefs.stayOpen === true;
  // The voice being on, Jarvis speaking or working do not hold the card open: the pointer does, a
  // question that waits for the person does, and "Stay open while talking" does for those who ask.
  const open = over || menu || snap.asking || peek || (stayOpen && (voiceOn || busy || snap.phase === 'connecting'));
  const ptt = voiceOn && snap.listenMode === 'ptt';
  // Roamies R2: "ask about an area" from the orb, offered only while that switch is on. It is read
  // again each time the card opens, so a switch changed in Settings shows the next time.
  const [areaOn, setAreaOn] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    let asked: Promise<unknown>;
    try { asked = Promise.resolve(ipc.invoke('ask-area:get')); } catch (err) { asked = Promise.reject(err); }
    asked
      .then((s) => { if (alive) setAreaOn(Boolean(s && typeof s === 'object' && (s as { ok?: unknown }).ok === true && (s as { on?: unknown }).on === true)); })
      .catch(() => { if (alive) setAreaOn(false); });
    return () => { alive = false; };
  }, [ipc, open]);
  // The main process answers 'off' or 'locked' when it will not open; nothing to show for those.
  const askArea = () => {
    try { void Promise.resolve(ipc.invoke('ask-area:open')).catch(() => undefined); } catch { /* the bridge is gone */ }
  };
  const state = t(`core.${snap.core}` as MessageKey);
  const micLabel = ptt ? t('voice.hold') : snap.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const place = prefs?.place;
  const placements = prefs?.supported.placements ?? [];
  const placement: PresencePlacement = prefs?.prefs.placement ?? 'top';
  const setPref = async (patch: { enabled?: boolean; wallpaper?: boolean; stayOpen?: boolean; placement?: PresencePlacement }) => {
    const next = await ipc.invoke('presence:set-prefs', patch);
    if (next && 'prefs' in next) setPrefs(next);
  };
  const release = () => {
    if (ptt && pressed.current) command({ type: 'ptt', state: 'up', held: Date.now() - pressed.current });
    pressed.current = 0;
  };

  return (
    <div
      className="nx-pres"
      data-shown={shown ? 'true' : undefined}
      data-open={open ? 'true' : undefined}
      data-core={snap.core}
      data-place={place && place.mode !== 'top' ? place.mode : undefined}
      data-anchor={place?.anchor === 'bottom' ? 'bottom' : undefined}
      data-align={place && place.align !== 'center' ? place.align : undefined}
    >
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
        {/* The microphone stands in the middle and never moves; what comes and goes (end voice, stop)
            does so beside the menu button, at the right edge. */}
        <div className="nx-pres-bar" aria-hidden={!open}>
          <div className="nx-pres-side">
            <button type="button" className="nx-pres-btn" aria-label={t('pres.open')} title={t('pres.open')} onClick={() => presenceSend('presence:open-main')}>
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
              </svg>
            </button>
            {areaOn && (
              <button type="button" className="nx-pres-btn" data-ask-area="" aria-label={ax('set.areaLabel')} title={ax('set.areaLabel')} onClick={askArea}>
                <Icon name="search" size={16} />
              </button>
            )}
          </div>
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
            <Icon name={voiceOn ? 'mic' : 'micOff'} size={19} />
          </button>
          <div className="nx-pres-side" data-end="">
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
            <button type="button" className="nx-pres-btn" data-active={menu ? 'true' : undefined} aria-label={t('pres.menu')} title={t('pres.menu')} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {!menu && replies.list.length > 0 && (
        <div className="nx-pres-replies">
          {replies.list.map((r) => (
            <section key={r.id} className="nx-pres-reply" data-hit="reply" data-pinned={r.pinned || keepReplies ? 'true' : undefined} aria-label={t('pres.reply')}>
              <p className="nx-pres-reply-text">{r.text}</p>
              <div className="nx-pres-reply-tools">
                {!keepReplies && (
                  <button
                    type="button"
                    className="nx-pres-reply-btn"
                    aria-pressed={r.pinned}
                    aria-label={r.pinned ? t('pres.replyUnpin') : t('pres.replyPin')}
                    title={r.pinned ? t('pres.replyUnpin') : t('pres.replyPin')}
                    onClick={() => dispatchReply({ type: 'pin', id: r.id, pinned: !r.pinned })}
                  >
                    <Icon name="pin" size={14} />
                  </button>
                )}
                <button type="button" className="nx-pres-reply-btn" aria-label={t('pres.replyClose')} title={t('pres.replyClose')} onClick={() => dispatchReply({ type: 'close', id: r.id })}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Always in the page, hidden while closed, so that it can fade out as well as in. */}
      <div className="nx-pres-menu" data-hit="" role="menu" aria-label={t('pres.menu')} hidden={!menu}>
        <div className="nx-pres-group">
          <span className="nx-pres-label" aria-hidden="true">{t('pres.listenLabel')}</span>
          <div className="nx-pres-seg" role="group" aria-label={t('pres.listen')} style={segStyle(2, snap.listenMode === 'ptt' ? 1 : 0)}>
            <i className="nx-pres-seg-thumb" aria-hidden="true" />
            {(['conversation', 'ptt'] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={snap.listenMode === mode} disabled={voiceOn} title={voiceOn ? t('pres.listenLocked') : undefined} onClick={() => command({ type: 'listen', mode })}>
                {t(mode === 'ptt' ? 'pres.ptt' : 'pres.conversation')}
              </button>
            ))}
          </div>
        </div>
        {placements.length > 1 && (
          <div className="nx-pres-group">
            <span className="nx-pres-label" aria-hidden="true">{t('pres.placeLabel')}</span>
            <div className="nx-pres-seg" data-n={placements.length} role="group" aria-label={t('pres.place')} style={segStyle(placements.length, placements.indexOf(placement))}>
              <i className="nx-pres-seg-thumb" aria-hidden="true" />
              {placements.map((p) => (
                <button key={p} type="button" aria-pressed={placement === p} onClick={() => void setPref({ placement: p })}>
                  {t(PLACE_KEYS[p])}
                </button>
              ))}
            </div>
          </div>
        )}
        {prefs && (
          <button type="button" className="nx-pres-row" role="menuitemcheckbox" aria-checked={stayOpen} onClick={() => void setPref({ stayOpen: !stayOpen })}>
            <span className="nx-pres-row-icon"><Icon name="pin" size={16} /></span>
            <span className="nx-pres-row-text">
              <b>{t('pres.stayOpen')}</b>
              <small>{t('pres.stayOpenHint')}</small>
            </span>
            <i className="nx-pres-switch" data-on={stayOpen ? 'true' : undefined} aria-hidden="true" />
          </button>
        )}
        {prefs?.supported.wallpaper && (
          <button type="button" className="nx-pres-row" role="menuitemcheckbox" aria-checked={prefs.prefs.wallpaper} onClick={() => void setPref({ wallpaper: !prefs.prefs.wallpaper })}>
            <span className="nx-pres-row-icon"><Icon name="visual" size={16} /></span>
            <span className="nx-pres-row-text">
              <b>{t('pres.wallpaper')}</b>
              <small>{t('pres.wallpaperHint')}</small>
            </span>
            <i className="nx-pres-switch" data-on={prefs.prefs.wallpaper ? 'true' : undefined} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="nx-pres-row"
          data-kind="link"
          role="menuitem"
          onClick={() => {
            setMenu(false);
            command({ type: 'settings' });
          }}
        >
          <span className="nx-pres-row-icon"><Icon name="sliders" size={16} /></span>
          <span className="nx-pres-row-text">
            <b>{t('pres.settings')}</b>
          </span>
          <small>{t('pres.settingsHint')}</small>
          <Icon name="chevRight" size={14} className="nx-pres-row-go" />
        </button>
        <div className="nx-pres-rule" role="separator" />
        <button type="button" className="nx-pres-row" data-kind="off" role="menuitem" onClick={() => void setPref({ enabled: false })}>
          <span className="nx-pres-row-icon"><Icon name="power" size={16} /></span>
          <span className="nx-pres-row-text">
            <b>{t('pres.off')}</b>
          </span>
          <small>{t('pres.offHint')}</small>
        </button>
      </div>
    </div>
  );
}
