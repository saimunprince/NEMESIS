import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch, PttFullState, SpeechMode } from '../../types/ipc';
import { errorText, savedNote } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import { AudioGroup } from './AudioGroup';
import { clapEnabled, setClapEnabled } from '../../services/clap';
import { RemindersGroup } from './RemindersGroup';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  onListenMode?: (mode: 'conversation' | 'ptt') => void;
}

const SPEECH: readonly Choice<SpeechMode>[] = [
  { value: 'cloud', get label() { return t('voice.opt.cloud'); }, get hint() { return t('voice.opt.cloudHint'); } },
  { value: 'auto', get label() { return t('voice.opt.auto'); }, get hint() { return t('voice.opt.autoHint'); } },
  { value: 'offline', get label() { return t('voice.opt.offline'); }, get hint() { return t('voice.opt.offlineHint'); } },
];

const EARS: readonly Choice<'base' | 'small'>[] = [
  { value: 'base', get label() { return t('voice.opt.base'); }, get hint() { return t('voice.opt.baseHint'); } },
  { value: 'small', get label() { return t('voice.opt.small'); }, get hint() { return t('voice.opt.smallHint'); } },
];

const VOICES: readonly Choice<'live' | 'tts'>[] = [
  { value: 'live', get label() { return t('voice.opt.live'); }, get hint() { return t('voice.opt.liveHint'); } },
  { value: 'tts', get label() { return t('voice.opt.tts'); }, get hint() { return t('voice.opt.ttsHint'); } },
];

const LISTEN: readonly Choice<'conversation' | 'ptt'>[] = [
  { value: 'conversation', get label() { return t('voice.opt.conversation'); }, get hint() { return t('voice.opt.conversationHint'); } },
  { value: 'ptt', get label() { return t('voice.opt.ptt'); }, get hint() { return t('voice.opt.pttHint'); } },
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

  const [clap, setClap] = useState(clapEnabled);
  const wakeSave = useSaveState();
  // undefined while asked, null when the answer was not a yes or no.
  const [wake, setWake] = useState<boolean | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void ipc.invoke('get-wake-word-enabled').then((res) => {
      if (alive) setWake(typeof res === 'boolean' ? res : null);
    });
    return () => {
      alive = false;
    };
  }, [ipc]);

  const setWakeWord = async (on: boolean) => {
    wakeSave.saving();
    const result = await ipc.invoke('set-wake-word-enabled', on);
    if (result && typeof result === 'object' && 'success' in result && result.success === true) {
      setWake(result.enabled === true);
      window.dispatchEvent(new Event('jarvis:wake-word'));
      wakeSave.saved(t('settings.savedNow'));
    } else wakeSave.failed(errorText(result));
  };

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
    <Section id="nx-set-voice" title={t('voice.title')} intro={t('voice.intro')}>
      {!config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what={t('load.voice')} />)}
      {config && (
        <Group title={t('voice.speechAndVoice')}>
          <Segmented label={t('voice.speech')} value={config.speech ?? 'cloud'} choices={SPEECH} onChange={(v) => void apply({ speech: v })} disabled={save.busy} />
          <hr className="nx-set-divider" />
          <Segmented label={t('voice.ears')} value={config.offlineEars ?? 'base'} choices={EARS} onChange={(v) => void apply({ offlineEars: v })} disabled={save.busy} />
          <hr className="nx-set-divider" />
          <Segmented label={t('voice.characterVoice')} value={config.voice ?? 'live'} choices={VOICES} onChange={(v) => void apply({ voice: v })} disabled={save.busy} />
          <SaveStatus state={save.state} />
        </Group>
      )}

      <Group title={t('voice.listening')}>
        {!ptt && !pttError && <Loading what={t('load.listening')} />}
        {pttError && !ptt && <LoadError text={pttError} onRetry={() => void loadPtt()} />}
        {ptt && (
          <>
            <Segmented label={t('voice.howListens')} value={ptt.mode} choices={LISTEN} onChange={(v) => void setListen({ mode: v })} disabled={listen.busy} />
            {ptt.supported?.shortcut !== false && (
              <div className="nx-set-inline nx-set-shortcut">
                <span className="nx-set-label">{t('voice.shortcut')}</span>
                <kbd className="nx-kbd">{ptt.shortcut?.label || ptt.defaultLabel || t('settings.keys.notSet')}</kbd>
                {ptt.defaultLabel && ptt.shortcut?.label !== ptt.defaultLabel && (
                  <button type="button" className="nx-btn nx-btn-small" onClick={() => void setListen({ shortcut: 'default' })} disabled={listen.busy}>
                    {t('voice.useDefault', { key: ptt.defaultLabel })}
                  </button>
                )}
              </div>
            )}
            <SaveStatus state={listen.state} />
          </>
        )}
      </Group>

      <Group title={t('wake.group')}>
        {wake === undefined ? null : wake === null ? <p className="nx-set-empty">{t('wake.unavailable')}</p> : <Toggle label={t('wake.label')} checked={wake} onChange={(on) => void setWakeWord(on)} disabled={wakeSave.busy} hint={t('wake.hint')} />}
        <SaveStatus state={wakeSave.state} />
        <hr className="nx-set-divider" />
        <Toggle label={t('clap.label')} checked={clap} onChange={(on) => { setClapEnabled(on); setClap(on); }} hint={t('clap.hint')} />
        {config && (
          <>
            <hr className="nx-set-divider" />
            <Toggle label={t('quiet.label')} checked={config.stayQuiet === true} onChange={(on) => void apply({ stayQuiet: on })} disabled={save.busy} hint={t('quiet.hint')} />
          </>
        )}
      </Group>

      <AudioGroup />

      <Group title={t('voice.typed')}>
        <Toggle label={t('voice.speakTyped')} checked={speakReplies} onChange={onSpeakReplies} hint={t('voice.speakTypedHint')} />
      </Group>

      <RemindersGroup ipc={ipc} />
    </Section>
  );
}
