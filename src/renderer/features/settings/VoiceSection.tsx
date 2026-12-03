import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch, PttFullState, SpeechMode } from '../../types/ipc';
import { errorText, savedNote } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  onListenMode?: (mode: 'conversation' | 'ptt') => void;
}

const SPEECH: readonly Choice<SpeechMode>[] = [
  { value: 'cloud', label: 'Cloud', hint: 'Best quality. Listening and the voice run on Google with your Gemini key.' },
  { value: 'auto', label: 'Auto', hint: 'Cloud while the internet works, this PC when it does not.' },
  { value: 'offline', label: 'Offline', hint: 'Listening and the voice run on this PC only. No internet needed for speech.' },
];

const EARS: readonly Choice<'base' | 'small'>[] = [
  { value: 'base', label: 'Base', hint: 'Faster, a little less accurate.' },
  { value: 'small', label: 'Small', hint: 'More accurate, slower on older PCs.' },
];

const VOICES: readonly Choice<'live' | 'tts'>[] = [
  { value: 'live', label: 'Live', hint: 'Quick replies; works well on a free key.' },
  { value: 'tts', label: 'Expressive', hint: 'A richer voice; a free key reaches its limit sooner.' },
];

const LISTEN: readonly Choice<'conversation' | 'ptt'>[] = [
  { value: 'conversation', label: 'Open mic', hint: 'Jarvis listens while voice is on and answers when you speak to it.' },
  { value: 'ptt', label: 'Push to talk', hint: 'Jarvis listens only while you hold the talk button or the shortcut.' },
];

/** Speech path, offline listening model, character voice, how Jarvis listens, spoken replies. */
export function VoiceSection({ ipc, voice, conversationLive, speakReplies, onSpeakReplies, onListenMode }: Props) {
  const save = useSaveState();
  const listen = useSaveState();
  const [ptt, setPtt] = useState<PttFullState | null>(null);
  const [pttError, setPttError] = useState<string | null>(null);

  const loadPtt = useCallback(async () => {
    setPttError(null);
    const state = await ipc.invoke('ptt:get-state');
    if (state && (state.mode === 'conversation' || state.mode === 'ptt')) setPtt(state);
    else setPttError(errorText(state));
  }, [ipc]);

  useEffect(() => {
    void loadPtt();
  }, [loadPtt]);

  const config = voice.config;

  const apply = async (patch: ConfigPatch) => {
    save.saving();
    const result = await voice.save(patch);
    if (result.ok) save.saved(savedNote(conversationLive));
    else save.failed(errorText(result));
  };

  const setListen = async (patch: { mode?: 'conversation' | 'ptt'; shortcut?: string }) => {
    listen.saving();
    const result = await ipc.invoke('ptt:set-prefs', patch);
    if (result && result.ok !== false && result.state) {
      setPtt(result.state);
      if (patch.mode) onListenMode?.(patch.mode);
      listen.saved(savedNote(conversationLive));
    } else {
      listen.failed(errorText(result));
      void loadPtt();
    }
  };

  return (
    <Section id="nx-set-voice" title="Voice" intro="How Jarvis hears you and how it sounds.">
      {!config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what="voice settings" />)}
      {config && (
        <Group title="Speech and voice">
          <Segmented label="Speech" value={config.speech ?? 'cloud'} choices={SPEECH} onChange={(v) => void apply({ speech: v })} disabled={save.busy} />
          <hr className="nx-set-divider" />
          <Segmented label="Offline listening model" value={config.offlineEars ?? 'base'} choices={EARS} onChange={(v) => void apply({ offlineEars: v })} disabled={save.busy} />
          <hr className="nx-set-divider" />
          <Segmented label="Character voice" value={config.voice ?? 'live'} choices={VOICES} onChange={(v) => void apply({ voice: v })} disabled={save.busy} />
          <SaveStatus state={save.state} />
        </Group>
      )}

      <Group title="Listening">
        {!ptt && !pttError && <Loading what="listening settings" />}
        {pttError && !ptt && <LoadError text={pttError} onRetry={() => void loadPtt()} />}
        {ptt && (
          <>
            <Segmented label="How Jarvis listens" value={ptt.mode} choices={LISTEN} onChange={(v) => void setListen({ mode: v })} disabled={listen.busy} />
            {ptt.supported?.shortcut !== false && (
              <div className="nx-set-inline nx-set-shortcut">
                <span className="nx-set-label">Talk shortcut</span>
                <kbd className="nx-kbd">{ptt.shortcut?.label || ptt.defaultLabel || 'Not set'}</kbd>
                {ptt.defaultLabel && ptt.shortcut?.label !== ptt.defaultLabel && (
                  <button type="button" className="nx-btn nx-btn-small" onClick={() => void setListen({ shortcut: 'default' })} disabled={listen.busy}>
                    Use default ({ptt.defaultLabel})
                  </button>
                )}
              </div>
            )}
            <SaveStatus state={listen.state} />
          </>
        )}
      </Group>

      <Group title="Typed messages">
        <Toggle label="Speak replies to typed messages" checked={speakReplies} onChange={onSpeakReplies} hint="When off, typed messages get text answers only. Voice conversations always speak." />
      </Group>
    </Section>
  );
}
