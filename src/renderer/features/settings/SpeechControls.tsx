import { useState } from 'react';
import { t } from '../../i18n';
import type { ConfigPatch, SpeechMode } from '../../types/ipc';
import { errorText, savedNote } from './logic';
import { SaveStatus, Segmented, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

const SPEECH: readonly Choice<SpeechMode>[] = [
  { value: 'cloud', get label() { return t('voice.opt.cloud'); }, get hint() { return t('voice.opt.cloudHint'); } },
  { value: 'auto', get label() { return t('voice.opt.auto'); }, get hint() { return t('voice.opt.autoHint'); } },
  { value: 'offline', get label() { return t('voice.opt.offline'); }, get hint() { return t('voice.opt.offlineHint'); } },
];

const EARS: readonly Choice<'base' | 'small'>[] = [
  { value: 'base', get label() { return t('voice.opt.base'); }, get hint() { return t('voice.opt.baseHint'); } },
  { value: 'small', get label() { return t('voice.opt.small'); }, get hint() { return t('voice.opt.smallHint'); } },
];

/**
 * Voice without internet: the speech path (cloud / auto / offline) and the offline listening
 * model, saved with the voice settings. Used by Settings → Voice and by the profile panel.
 * Draws nothing until the settings have loaded (the caller shows loading or the error).
 */
export function SpeechControls({ voice, conversationLive }: { voice: VoiceConfigApi; conversationLive: boolean }) {
  const save = useSaveState();
  // The note shows under the control that saved, not always under the last one.
  const [which, setWhich] = useState<'speech' | 'offlineEars'>('speech');
  const config = voice.config;
  if (!config) return null;

  const apply = async (patch: ConfigPatch) => {
    setWhich('offlineEars' in patch ? 'offlineEars' : 'speech');
    save.saving();
    const result = await voice.save(patch);
    if (result.ok) save.saved(savedNote(conversationLive));
    else save.failed(errorText(result));
  };

  return (
    <>
      <Segmented label={t('voice.speech')} value={config.speech ?? 'cloud'} choices={SPEECH} onChange={(v) => void apply({ speech: v })} disabled={save.busy} />
      {which === 'speech' && <SaveStatus state={save.state} />}
      <hr className="nx-set-divider" />
      <Segmented label={t('voice.ears')} value={config.offlineEars ?? 'base'} choices={EARS} onChange={(v) => void apply({ offlineEars: v })} disabled={save.busy} />
      {which === 'offlineEars' && <SaveStatus state={save.state} />}
    </>
  );
}
