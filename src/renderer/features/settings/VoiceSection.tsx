import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch, PttFullState } from '../../types/ipc';
import { errorText, PTT_CHOICES, pttChoiceId, pttProblem, savedNote, tx, wakePausedText, type PttChoice } from './logic';
import { watchWakeName } from './wakeName';
import { CharacterRow } from '../character/CharacterRow';
import '../../styles/settings-extra.css';
import { Advanced, Group, LoadError, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import { AudioGroup } from './AudioGroup';
import { clapEnabled, setClapEnabled } from '../../services/clap';
import { setWakeCommandEnabled, wakeCommandEnabled } from '../../services/wakeCommand';
import { RemindersGroup } from './RemindersGroup';
import { ContextRemindersGroup } from '../assist/ContextRemindersGroup';
import { FollowUpsGroup } from '../proactive/FollowUpsGroup';
import { SpeechControls } from './SpeechControls';
import { MeetingNotesGroup, SpeechLanguagesGroup } from './SpeechLanguages';
import { LaneSettings } from '../lane/LaneSettings';
import { AddonCard } from './AddonCard';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  onListenMode?: (mode: 'conversation' | 'ptt') => void;
}

const VOICES: readonly Choice<'live' | 'tts'>[] = [
  { value: 'live', get label() { return t('voice.opt.live'); }, get hint() { return t('voice.opt.liveHint'); } },
  { value: 'tts', get label() { return t('voice.opt.tts'); }, get hint() { return t('voice.opt.ttsHint'); } },
];

const LISTEN: readonly Choice<'conversation' | 'ptt'>[] = [
  { value: 'conversation', get label() { return t('voice.opt.conversation'); }, get hint() { return t('voice.opt.conversationHint'); } },
  { value: 'ptt', get label() { return t('voice.opt.ptt'); }, get hint() { return t('voice.opt.pttHint'); } },
];

/** What ptt:get-state also reports, beyond the typed fields. */
type PttMore = PttFullState & { shortcut?: { label?: string; code?: string; mods?: string[] }; defaultBlockedBy?: unknown; status?: { state?: string; error?: string | null } };

/** The four push-to-talk shortcuts as radio buttons; the chosen one is saved at once. */
function ShortcutChoice({ state, busy, onPick }: { state: PttMore; busy: boolean; onPick: (choice: PttChoice) => void }) {
  const current = pttChoiceId(state.shortcut);
  // On a keyboard where the key below Esc types a letter, that key is not offered.
  const choices = PTT_CHOICES.filter((c) => !(c.id === 'below-esc' && state.defaultBlockedBy));
  const problem = state.mode === 'ptt' ? pttProblem(state.status) : '';
  return (
    <fieldset className="nx-ptt" disabled={busy}>
      <legend className="nx-set-label">{tx('ptt.pick')}</legend>
      <div className="nx-ptt-list">
        {choices.map((c) => (
          <label key={c.id} className="nx-ptt-item" data-on={c.id === current ? 'true' : undefined}>
            <input type="radio" name="nx-ptt-shortcut" value={c.id} checked={c.id === current} onChange={() => onPick(c)} />
            <span className="nx-ptt-name">{c.name}</span>
            <span className="nx-ptt-hint">{c.hint}</span>
          </label>
        ))}
      </div>
      {problem && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {problem}
        </p>
      )}
      <p className="nx-set-hint">{tx('ptt.note')}</p>
    </fieldset>
  );
}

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
    // The main process reports every change (a shortcut another app holds, the helper starting).
    return (ipc.on as unknown as (channel: string, cb: (state: PttFullState) => void) => () => void)('ptt:state', (state) => {
      if (state && (state.mode === 'conversation' || state.mode === 'ptt')) setPtt(state);
    });
  }, [loadPtt, ipc]);

  const config = voice.config;

  const [clap, setClap] = useState(clapEnabled);
  const [wakeCommand, setWakeCommand] = useState(wakeCommandEnabled);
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

  // Main started or stopped the listener without this switch (the offline speech pack finished
  // downloading or was removed, Local-only was switched): the line under the switch follows at once.
  useEffect(
    () =>
      ipc.on('wake-word:state', (s) => {
        if (!s || typeof s !== 'object' || typeof s.enabled !== 'boolean') return;
        setWake(s.enabled);
        if (!s.enabled) return wakeSave.reset();
        const paused = wakePausedText(s.paused);
        if (paused) wakeSave.failed(paused);
        else if (s.running === true) wakeSave.saved(t('wake.listeningNow'));
      }),
    // wakeSave's setters are stable (useSaveState).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ipc],
  );

  // The character's own name also wakes Jarvis: hand it to the listener, and show which name it is.
  const [wakeName, setWakeName] = useState<string | null>(null);
  useEffect(() => watchWakeName(ipc, setWakeName), [ipc]);

  const setWakeWord = async (on: boolean) => {
    wakeSave.saving();
    const result = await ipc.invoke('set-wake-word-enabled', on);
    if (result && typeof result === 'object' && 'success' in result && result.success === true) {
      setWake(result.enabled === true);
      window.dispatchEvent(new Event('jarvis:wake-word'));
      const paused = wakePausedText(result.enabled === true ? result.paused : null);
      if (paused) wakeSave.failed(paused);
      else wakeSave.saved(t('settings.savedNow'));
    } else wakeSave.failed(errorText(result));
  };

  const apply = async (patch: ConfigPatch) => {
    save.saving();
    const result = await voice.save(patch);
    if (result.ok) save.saved(savedNote(conversationLive));
    else save.failed(errorText(result));
  };

  const setListen = async (patch: { mode?: 'conversation' | 'ptt'; shortcut?: string | { code: string; mods: string[] } }) => {
    listen.saving();
    // The channel also takes { code, mods } for the shortcut (push-to-talk.js); its type lists the word only.
    const result = await ipc.invoke('ptt:set-prefs', patch as { mode?: 'conversation' | 'ptt'; shortcut?: string });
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
      <LaneSettings ipc={ipc} config={config} />
      {!config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what={t('load.voice')} />)}
      {config && (
        <Group title={t('voice.speechAndVoice')}>
          <SpeechControls voice={voice} conversationLive={conversationLive} />
          <hr className="nx-set-divider" />
          <CharacterRow ipc={ipc} />
          <hr className="nx-set-divider" />
          <Segmented label={t('voice.characterVoice')} value={config.voice ?? 'live'} choices={VOICES} onChange={(v) => void apply({ voice: v })} disabled={save.busy} />
          <SaveStatus state={save.state} />
        </Group>
      )}
      {/* Offline speech is not in the installer (licence): downloaded here when the user agrees. */}
      <AddonCard ipc={ipc} id="offline-speech" />
      <AddonCard ipc={ipc} id="offline-ears-small" />
      {/* More speech languages (B8) and meeting notes (B7). */}
      <SpeechLanguagesGroup voice={voice} conversationLive={conversationLive} />
      <Advanced><MeetingNotesGroup ipc={ipc} /></Advanced>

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
            {ptt.supported?.shortcut !== false && (
              <ShortcutChoice state={ptt} busy={listen.busy} onPick={(choice) => void setListen({ shortcut: { code: choice.code, mods: [...choice.mods] } })} />
            )}
            <SaveStatus state={listen.state} />
          </>
        )}
      </Group>

      <Group title={t('wake.group')}>
        {wake === undefined ? null : wake === null ? <p className="nx-set-empty">{t('wake.unavailable')}</p> : <Toggle label={t('wake.label')} checked={wake} onChange={(on) => void setWakeWord(on)} disabled={wakeSave.busy} hint={t('wake.hint')} />}
        {/* Right under the wake word switch it belongs to (not under the switches that follow). */}
        <SaveStatus state={wakeSave.state} />
        {wake !== undefined && wake !== null && wakeName && (
          <p className="nx-set-hint" data-wake-name={wakeName}>
            {tx('wake.name', { name: wakeName })}
          </p>
        )}
        {wake === true && (
          <Toggle label={t('wake.commandLabel')} checked={wakeCommand} onChange={(on) => { setWakeCommandEnabled(on); setWakeCommand(on); }} hint={t('wake.commandHint')} fold />
        )}
        <hr className="nx-set-divider" />
        <Toggle label={t('clap.label')} checked={clap} onChange={(on) => { setClapEnabled(on); setClap(on); }} hint={t('clap.hint')} />
        {config && (
          <>
            <hr className="nx-set-divider" />
            <Toggle label={t('quiet.label')} checked={config.stayQuiet === true} onChange={(on) => void apply({ stayQuiet: on })} disabled={save.busy} hint={t('quiet.hint')} />
          </>
        )}
      </Group>

      <Advanced><AudioGroup /></Advanced>

      <Group title={t('voice.typed')}>
        <Toggle label={t('voice.speakTyped')} checked={speakReplies} onChange={onSpeakReplies} hint={t('voice.speakTypedHint')} />
      </Group>

      <Advanced>
      <RemindersGroup ipc={ipc} />
      <ContextRemindersGroup ipc={ipc} />
      <FollowUpsGroup ipc={ipc} />
      </Advanced>
    </Section>
  );
}
