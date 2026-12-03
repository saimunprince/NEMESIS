import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { errorText, savedNote } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
}

/** "Ask before irreversible actions" (engine approval) and clipboard quick actions. */
export function SafetySection({ ipc, voice, conversationLive }: Props) {
  const approval = useSaveState();
  const clip = useSaveState();
  const [clipOn, setClipOn] = useState<boolean | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);

  const loadClip = useCallback(async () => {
    setClipError(null);
    const result = await ipc.invoke('clipboard-actions:get');
    if (result && typeof result.enabled === 'boolean') setClipOn(result.enabled);
    else setClipError(errorText(result));
  }, [ipc]);

  useEffect(() => {
    void loadClip();
  }, [loadClip]);

  const setApproval = async (on: boolean) => {
    approval.saving();
    const result = await voice.save({ askBeforeIrreversible: on });
    if (result.ok) approval.saved(savedNote(conversationLive));
    else approval.failed(errorText(result));
  };

  const setClip = async (on: boolean) => {
    clip.saving();
    const result = await ipc.invoke('clipboard-actions:set', { enabled: on });
    if (result && result.success === true) {
      setClipOn(result.enabled === true);
      clip.saved('Saved. Works right away.');
    } else clip.failed(errorText(result));
  };

  const config = voice.config;
  return (
    <Section id="nx-set-safety" title="Safety" intro="How careful Jarvis is with things that cannot be undone.">
      <Group>
        {!config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading />)}
        {config && (
          <>
            <Toggle
              label="Ask before irreversible actions"
              checked={config.askBeforeIrreversible === true}
              onChange={(on) => void setApproval(on)}
              disabled={approval.busy}
              hint="Before Jarvis deletes, sends, buys or changes something that cannot be undone, it shows the action and waits for your OK."
            />
            <SaveStatus state={approval.state} />
          </>
        )}
      </Group>
      <Group>
        {clipOn === null && !clipError && <Loading />}
        {clipError && clipOn === null && <LoadError text={clipError} onRetry={() => void loadClip()} />}
        {clipOn !== null && (
          <>
            <Toggle
              label="Clipboard quick actions"
              checked={clipOn}
              onChange={(on) => void setClip(on)}
              disabled={clip.busy}
              hint="When you copy text while Jarvis is open, it offers quick actions like translate or summarise. Nothing is read while this is off."
            />
            <SaveStatus state={clip.state} />
          </>
        )}
      </Group>
    </Section>
  );
}
