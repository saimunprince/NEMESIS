import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { ApprovalsMode } from '../../types/ipc';
import { errorText, savedNote } from './logic';
import { Advanced, Group, LoadError, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import { WebSafetyGroup } from '../websafety/WebSafetyGroup';
import { ChromeGroup } from '../chrome/ChromeGroup';
import { SitePermissionsGroup } from '../browser/SitePermissionsGroup';
import { BrowserDownloadsGroup, BrowserSettingsGroup } from '../browser/BrowserSettingsGroup';
import { BlockedCommandsGroup } from './BlockedCommandsGroup';
import { LocalOnlyGroup } from './LocalOnlyGroup';
import { MacPermissionsGroup } from './MacPermissionsGroup';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
}

/** Approvals (engine approval.py: full trust by default, or ask first), "Ask before irreversible actions" (only
 *  while asking first) and clipboard quick actions. */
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

  const setMode = async (mode: ApprovalsMode) => {
    approval.saving();
    const result = await voice.save({ approvals: mode });
    if (result.ok) approval.saved(savedNote(conversationLive));
    else approval.failed(errorText(result));
  };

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
      clip.saved(t('settings.savedNow'));
    } else clip.failed(errorText(result));
  };

  const config = voice.config;
  // An older main process sends no mode: the irreversible switch on means it was asking.
  const mode: ApprovalsMode = config?.approvals ?? (config?.askBeforeIrreversible === true ? 'ask' : 'full-trust');
  const modes: readonly Choice<ApprovalsMode>[] = [
    { value: 'full-trust', label: t('safety.trust'), hint: t('safety.trustHint') },
    { value: 'ask', label: t('safety.ask'), hint: t('safety.askHint') },
  ];
  return (
    <Section id="nx-set-safety" title={t('safety.title')} intro={t('safety.intro')}>
      <Group>
        {!config && (voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading />)}
        {config && (
          <>
            <Segmented label={t('safety.approvals')} value={mode} choices={modes} onChange={(v) => void setMode(v)} disabled={approval.busy} />
            {mode === 'ask' && (
              <Toggle
                label={t('safety.approval')}
                checked={config.askBeforeIrreversible === true}
                onChange={(on) => void setApproval(on)}
                disabled={approval.busy}
                hint={t('safety.approvalHint')}
              />
            )}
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
              label={t('safety.clip')}
              checked={clipOn}
              onChange={(on) => void setClip(on)}
              disabled={clip.busy}
              hint={t('safety.clipHint')}
            />
            <SaveStatus state={clip.state} />
          </>
        )}
      </Group>
      <LocalOnlyGroup ipc={ipc} conversationLive={conversationLive} />
      <MacPermissionsGroup ipc={ipc} />
      <Advanced>
      <BlockedCommandsGroup ipc={ipc} />
      <WebSafetyGroup ipc={ipc} />
      <BrowserSettingsGroup ipc={ipc} />
      <SitePermissionsGroup ipc={ipc} />
      <BrowserDownloadsGroup ipc={ipc} />
      <ChromeGroup ipc={ipc} />
      </Advanced>
    </Section>
  );
}
