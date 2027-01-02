import { useEffect, useRef } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { Jarvis } from '../../hooks/useJarvis';
import type { CoreState } from '../../state/coreState';
import { presenceSend, type PresenceReply, type PresenceSnapshot } from './protocol';

/** Audio levels go to the floating window this often while it is on screen. */
const FRAME_MS = 50;
/** A reply sent along is cut to this many characters (the main process cuts it again). */
const REPLY_MAX = 1200;

/**
 * Roamies R12: the reply the floating window may show. Only when the newest message is a finished
 * answer from the assistant; while it is still being written, or after the user's next line, none.
 */
export function lastReplyOf(messages: Jarvis['state']['messages'] | undefined): PresenceReply | undefined {
  const last = messages?.[messages.length - 1];
  if (!last || last.role !== 'assistant' || last.live) return undefined;
  const text = last.text.trim();
  return text ? { id: last.id, text: text.slice(0, REPLY_MAX) } : undefined;
}

/** The owner's newest finished line, for the cockpit link: "show my mail" also brings the window there. */
export function lastHeardOf(messages: Jarvis['state']['messages'] | undefined): PresenceReply | undefined {
  const last = [...(messages ?? [])].reverse().find((m) => m.role === 'user' && !m.live);
  const text = last?.text.trim();
  return last && text ? { id: last.id, text: text.slice(0, 300), at: last.at } : undefined;
}

export function snapshotOf(jarvis: Pick<Jarvis, 'state'>, core: CoreState, line: string, approvals: number): PresenceSnapshot {
  const s = jarvis.state;
  const reply = lastReplyOf(s.messages);
  const heard = s.voice === 'on' ? lastHeardOf(s.messages) : undefined;
  return {
    phase: s.voice === 'on' ? 'live' : s.voice === 'starting' || s.connection === 'connecting' || s.connection === 'starting' ? 'connecting' : 'idle',
    working: s.turn !== 'idle',
    asking: approvals > 0,
    core,
    voice: s.voice,
    listenMode: s.listenMode,
    holding: s.holding,
    line: line.slice(0, 160),
    ...(reply ? { reply } : {}),
    ...(heard ? { heard } : {}),
  };
}

/**
 * The main window's side of the floating window: says it is ready, sends a snapshot on every
 * change and the real audio levels while they are wanted, and carries out the commands.
 */
export function usePresenceHost(ipc: IpcClient, jarvis: Jarvis, core: CoreState, line: string, approvals: number, onSettings: () => void, locked = false): void {
  const live = useRef({ jarvis, onSettings, locked });
  live.current = { jarvis, onSettings, locked };

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const frames = (on: boolean) => {
      if (timer) clearInterval(timer);
      timer = null;
      if (!on) return;
      timer = setInterval(() => {
        const lv = live.current.jarvis.levels();
        presenceSend('presence:frame', { ai: lv.bot, mic: lv.mic, rms: lv.mic, airms: lv.bot });
      }, FRAME_MS);
    };
    const offConfig = ipc.on('presence:host-config', (config) => frames(Boolean(config.frames)));
    const offCommand = ipc.on('presence:command', (command) => {
      const { jarvis: j, onSettings: settings, locked: shut } = live.current;
      // Behind the lock screen the floating window can stop things, never start them.
      if (shut && command.type !== 'stop-work') return;
      const voiceOn = j.state.voice === 'on';
      if (command.type === 'toggle') {
        // Also while it is starting (a cold engine takes seconds): the second press calls it off.
        if (j.state.voice === 'off') j.startVoice({ by: 'Talk' });
        else j.stopVoice();
      } else if (command.type === 'stop-work') {
        j.stop();
      } else if (command.type === 'settings') {
        settings();
      } else if (command.type === 'ptt') {
        if (voiceOn && j.state.listenMode === 'ptt') j.talk(command.state === 'down');
      } else if (command.type === 'listen') {
        // An open conversation keeps the way it listens; the next one uses the new choice.
        if (j.state.connection !== 'online' && (command.mode === 'conversation' || command.mode === 'ptt')) j.setListenMode(command.mode);
      }
    });
    presenceSend('presence:host-ready', true);
    return () => {
      frames(false);
      offConfig();
      offCommand();
      presenceSend('presence:host-ready', false);
    };
  }, [ipc]);

  const s = jarvis.state;
  const reply = lastReplyOf(s.messages);
  const heard = s.voice === 'on' ? lastHeardOf(s.messages) : undefined;
  useEffect(() => {
    presenceSend('presence:snapshot', snapshotOf(jarvis, core, line, approvals));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.voice, s.connection, s.turn, s.listenMode, s.holding, core, line, approvals, reply?.id, reply?.text, heard?.id, heard?.text]);
}
